"""Read a pinned Overture Places snapshot from the official Azure mirror."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import re
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
from urllib.request import HTTPRedirectHandler, Request, build_opener

MB = 1024 * 1024
STAC = 'https://stac.overturemaps.org/'
AZURE = 'https://overturemapswestus2.blob.core.windows.net/'
MAX_SHARDS = 8
MAX_ROWGROUP_BYTES = 32 * MB
MAX_TOTAL_BYTES = 120 * MB
MAX_OBJECT = 2_000_000_000
AZURE_ETAG = re.compile(r'(?:0x[0-9A-F]{8,32}|"0x[0-9A-F]{8,32}")')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError('Unexpected Overture redirect')


def open_public(url, headers=None):
    return build_opener(NoRedirect()).open(Request(url, headers={
        'Accept-Encoding': 'identity', 'User-Agent': 'SceneLink Venue Review/1.0',
        **(headers or {}),
    }), timeout=35)


def identity(response):
    return response.headers.get('Content-Encoding', 'identity').lower() == 'identity'


def checked_asset(asset, release):
    azure = asset['azure']
    url, size = azure['href'], azure['file:size']
    prefix = AZURE + f'release/{release}/theme=places/type=place/'
    if (not isinstance(url, str) or
            not re.fullmatch(re.escape(prefix) + r'part-[a-z0-9-]+\.zstd\.parquet', url)
            or type(size) is not int or not 16 <= size <= MAX_OBJECT):
        raise ValueError('Unexpected Overture STAC asset URL or size')
    return url, size


def range_bytes(url, size, first, last, tag=None, opener=open_public):
    if not 0 <= first <= last < size <= MAX_OBJECT or last - first + 1 > MAX_ROWGROUP_BYTES:
        raise ValueError('Overture byte range exceeds bounds')
    headers = {'Range': f'bytes={first}-{last}'}
    if tag is not None:
        headers['If-Match'] = tag
    with opener(url, headers) as response:
        new_tag = response.headers.get('ETag', '')
        expected = f'bytes {first}-{last}/{size}'
        if (response.status != 206 or not identity(response) or
                response.headers.get('Content-Range') != expected or
                not AZURE_ETAG.fullmatch(new_tag) or (tag is not None and tag != new_tag)):
            raise ValueError('Overture range response or version mismatch')
        payload = response.read(last - first + 2)
        if len(payload) != last - first + 1:
            raise ValueError('Wrong Overture range body length')
    return payload, new_tag


def plan_groups(parquet, bbox, footer_at, budget):
    west, south, east, north = bbox
    names = {'bbox.xmin', 'bbox.ymin', 'bbox.xmax', 'bbox.ymax'}
    plan = []
    if not 0 < parquet.num_row_groups <= 5000:
        raise ValueError('Overture row group count out of bounds')
    for number in range(parquet.num_row_groups):
        group = parquet.metadata.row_group(number)
        cols = [group.column(j) for j in range(group.num_columns)]
        box = {c.path_in_schema: c.statistics for c in cols if c.path_in_schema in names}
        if box.keys() != names or any(not v or not v.has_min_max for v in box.values()):
            raise ValueError('Missing Overture spatial row group statistics')
        if (box['bbox.xmin'].min >= east or box['bbox.xmax'].max <= west or
                box['bbox.ymin'].min >= north or box['bbox.ymax'].max <= south):
            continue
        starts, ends = [], []
        for c in cols:
            offset = min(v for v in (c.data_page_offset, c.dictionary_page_offset)
                         if v is not None and v > 0)
            if c.file_path or not 8 <= offset < offset + c.total_compressed_size <= footer_at:
                raise ValueError('Unexpected Overture column layout')
            starts.append(offset)
            ends.append(offset + c.total_compressed_size - 1)
        first, last = min(starts), max(ends)
        used = last - first + 1
        budget -= used
        if used > MAX_ROWGROUP_BYTES or budget < 0 or len(plan) >= 128:
            raise ValueError('Overture row group budget exceeded')
        plan.append((number, first, last))
    return plan, budget


def acquire(release, bbox, path):
    import importlib.metadata
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    from overturemaps.core import geoarrow_schema_adapter
    from overturemaps.writers import copy, get_writer

    index_url = STAC + release + '/collections.parquet'
    with open_public(index_url) as response:
        if response.status != 200 or not identity(response):
            raise ValueError('Unexpected Overture STAC response')
        raw_index = response.read(32 * MB + 1)
    if not 0 < len(raw_index) <= 32 * MB:
        raise ValueError('Overture STAC byte limit exceeded')
    west, south, east, north = bbox
    intersects = ((pc.field('bbox', 'xmin') < east) & (pc.field('bbox', 'xmax') > west) &
                  (pc.field('bbox', 'ymin') < north) & (pc.field('bbox', 'ymax') > south))
    with pq.ParquetFile(pa.BufferReader(raw_index)) as index:
        if not 0 < index.metadata.num_rows <= 500_000:
            raise ValueError('Overture STAC record limit exceeded')
        table = index.read(columns=['collection', 'type', 'bbox', 'assets'], use_threads=False)
    table = table.filter((pc.field('collection') == 'place') & (pc.field('type') == 'Feature') & intersects)
    assets = sorted(checked_asset(a, release) for a in table['assets'].to_pylist())
    if not 0 < len(assets) <= MAX_SHARDS or len({a[0] for a in assets}) != len(assets):
        raise ValueError('Missing, excessive or repeated regional Overture assets')

    sources, budget = [], MAX_TOTAL_BYTES
    with TemporaryDirectory(prefix='overture-', dir=path.parent) as temp:
        shards = []
        for i, (url, size) in enumerate(assets):
            magic, tag = range_bytes(url, size, 0, 7)
            trailer, _ = range_bytes(url, size, size - 8, size - 1, tag)
            footer_len, closing = struct.unpack('<I4s', trailer)
            if magic[:4] != b'PAR1' or closing != b'PAR1' or not 0 < footer_len < min(16 * MB, size - 16):
                raise ValueError('Unexpected Overture Parquet footer')
            footer_at = size - footer_len - 8
            budget -= footer_len + 24
            if budget < 0:
                raise ValueError('Overture footer budget exceeded')
            footer, _ = range_bytes(url, size, footer_at, size - 1, tag)
            sparse = Path(temp) / f'{i}.parquet'
            with sparse.open('wb') as file:
                file.write(magic)
                file.seek(footer_at)
                file.write(footer)
            with pq.ParquetFile(sparse) as parquet:
                plan, budget = plan_groups(parquet, bbox, footer_at, budget)
                schema = geoarrow_schema_adapter(parquet.schema_arrow)
            if shards and not schema.equals(shards[0][2], check_metadata=True):
                raise ValueError('Overture regional schemas disagree')
            def fetch(pair):
                _, first, last = pair
                return first, range_bytes(url, size, first, last, tag)[0]
            with sparse.open('r+b') as file, ThreadPoolExecutor(max_workers=4) as pool:
                # Submit at most four requests at a time to bound outstanding bytes.
                for left in range(0, len(plan), 4):
                    for first, payload in pool.map(fetch, plan[left:left + 4]):
                        file.seek(first)
                        file.write(payload)
            shards.append((sparse, [number for number, _, _ in plan], schema))
            sources.append({'url': url, 'etag': tag, 'object_bytes': size,
                            'row_groups': len(plan)})
        def batches():
            count = 0
            for sparse, groups, _ in shards:
                with pq.ParquetFile(sparse, pre_buffer=False) as parquet:
                    for raw in parquet.iter_batches(row_groups=groups, batch_size=16_384):
                        batch = raw.filter(intersects)
                        if batch.num_rows:
                            count += batch.num_rows
                            if count > 250_000:
                                raise ValueError('Overture output count exceeds limit')
                            yield batch
        with pa.RecordBatchReader.from_batches(shards[0][2], batches()) as reader:
            with get_writer('geojsonseq', str(path), schema=shards[0][2]) as writer:
                copy(reader, writer)
    return {
        'source': 'Overture Maps public Places via official Azure mirror',
        'source_root': AZURE + f'release/{release}/theme=places/type=place/',
        'transport': 'azure', 'stac_url': index_url, 'stac_sha256': sha256(raw_index).hexdigest(),
        'source_objects': sources,
        'client': f"PyArrow {pa.__version__} and overturemaps {importlib.metadata.version('overturemaps')}",
    }
