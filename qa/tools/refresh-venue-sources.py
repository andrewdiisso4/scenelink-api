#!/usr/bin/env python3
"""Acquire a Boston venue review snapshot. Never writes to SceneLink or publishes."""
import argparse
from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import urllib.parse
import urllib.request
import uuid

BBOX = (-71.3, 42.18, -70.88, 42.5)
CITY = 'https://data.boston.gov/api/3/action/'
DATASET = 'active-food-establishment-licenses'
RESOURCE = 'f1e13724-284d-478c-b8bc-ef042aa5b70b'
FIELDS = ('_id', 'businessname', 'dbaname', 'address', 'city', 'state', 'zip',
          'licstatus', 'licensecat', 'descript', 'license_add_dt_tm',
          'property_id', 'latitude', 'longitude')
MAX_CITY = 20000
MAX_OVERTURE = 250000
MAX_BYTES = 256 * 1024 * 1024
MIN_CITY = 1000
MIN_OVERTURE = 10000


class SameHostRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if (target.scheme, target.netloc, target.path) != (
                'https', 'data.boston.gov', urllib.parse.urlsplit(req.full_url).path):
            raise ValueError('Unexpected City source redirect')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def city_get(action, **params):
    request = urllib.request.Request(CITY + action + '?' + urllib.parse.urlencode(params),
                                     headers={'User-Agent': 'SceneLink Venue Review/1.0',
                                              'Accept': 'application/json'})
    with urllib.request.build_opener(SameHostRedirect()).open(request, timeout=25) as response:
        raw = response.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError('City response too large')
    envelope = json.loads(raw)
    if envelope.get('success') is not True or not isinstance(envelope.get('result'), dict):
        raise ValueError('Invalid City response')
    return envelope['result']


def city_stamp(get):
    p = get('package_show', id=DATASET)
    if p.get('name') != DATASET or p.get('license_id') != 'odc-pddl':
        raise ValueError('City dataset or license changed; review before fetching')
    resources = [r for r in p.get('resources', []) if r.get('id') == RESOURCE]
    if len(resources) != 1 or resources[0].get('datastore_active') is not True:
        raise ValueError('City datastore resource changed; review before fetching')
    modified = resources[0].get('last_modified')
    if not isinstance(modified, str) or not modified.strip():
        raise ValueError('City resource version unavailable')
    return modified


def city_snapshot(get=city_get):
    stamp = city_stamp(get)
    offset, total, rows = 0, None, []
    while total is None or offset < total:
        page = get('datastore_search', resource_id=RESOURCE, limit=1000, offset=offset,
                   sort='_id asc', fields=','.join(FIELDS), include_total='true')
        if (page.get('resource_id') != RESOURCE or page.get('total_was_estimated')
                or type(page.get('total')) is not int
                or not MIN_CITY <= page['total'] <= MAX_CITY
                or (total is not None and total != page['total'])):
            raise ValueError('City snapshot size, resource or consistency check failed')
        total = page['total']
        page_rows = page.get('records')
        if not isinstance(page_rows, list) or not page_rows or len(page_rows) > 1000:
            raise ValueError('Incomplete City page')
        rows.extend(page_rows)
        offset += len(page_rows)
        if offset > total:
            raise ValueError('City page exceeds exact total')
    if city_stamp(get) != stamp:
        raise ValueError('City datastore changed during fetch; retry with a fresh snapshot')
    return rows, total, stamp


def write_city(rows, total, stamp, directory):
    if type(total) is not int or not MIN_CITY <= total == len(rows) <= MAX_CITY:
        raise ValueError('City snapshot is partial or outside the safety bounds')
    if not isinstance(stamp, str) or not stamp.strip():
        raise ValueError('Missing City source version')
    ids = set()
    path = directory / 'active-food-current.jsonl'
    with path.open('x', encoding='utf-8') as output:
        for row in rows:
            if not isinstance(row, dict) or set(row) != set(FIELDS):
                raise ValueError('Unexpected City columns; no ambiguous schema or personal fields retained')
            if type(row['_id']) is not int or row['_id'] <= 0 or row['_id'] in ids:
                raise ValueError('Duplicate or invalid City extract row ID')
            ids.add(row['_id'])
            output.write(json.dumps(row, ensure_ascii=False, allow_nan=False) + '\n')
    return {'resource_id': RESOURCE, 'dataset_url': 'https://data.boston.gov/dataset/' + DATASET,
            'license_id': 'odc-pddl', 'last_modified': stamp, 'record_count': total,
            'included_fields': FIELDS, 'sha256': file_hash(path)['sha256'],
            'notes': 'Active food permits corroborate identity only; no hours or open status inferred.'}


def file_hash(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return {'path': path.name, 'bytes': path.stat().st_size, 'sha256': h.hexdigest()}


def normalize_overture_duplicates(path):
    """Collapse exact canonical JSON duplicates; same GERS ID disagreement is fatal."""
    if not 0 < path.stat().st_size <= MAX_BYTES:
        raise ValueError('Overture extract is empty or too large')
    source_artifact=file_hash(path)
    work=path.with_name(path.name+'.normalize')
    seen, raw_count = {}, 0
    try:
        with path.open('rb') as source, work.open('xb') as target:
            while raw:=source.readline(1024 * 1024 + 1):
                raw_count+=1
                if len(raw)>1024*1024 or raw_count>MAX_OVERTURE:
                    raise ValueError('Overture extract exceeds row limits')
                feature=json.loads(raw.lstrip(b'\x1e'))
                ident=feature.get('id') if isinstance(feature,dict) else None
                if not isinstance(ident,str) or str(uuid.UUID(ident))!=ident:
                    raise ValueError('Invalid Overture identity')
                canonical=json.dumps(feature,sort_keys=True,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode()
                digest=hashlib.sha256(canonical).digest()
                if ident in seen:
                    if seen[ident]!=digest:
                        raise ValueError('Conflicting records for one Overture identity')
                    continue
                seen[ident]=digest
                target.write(raw if raw.endswith(b'\n') else raw+b'\n')
        work.replace(path)
        return {'input_sha256':source_artifact['sha256'],'input_bytes':source_artifact['bytes'],
                'input_records':raw_count,'identical_duplicates_collapsed':raw_count-len(seen)}
    finally:
        work.unlink(missing_ok=True)


def inspect_overture(path):
    if not 0 < path.stat().st_size <= MAX_BYTES:
        raise ValueError('Overture extract is empty or too large')
    ids, outside = set(), 0
    with path.open(encoding='utf-8') as f:
        for line in f:
            if len(line) > 1024 * 1024 or len(ids) >= MAX_OVERTURE:
                raise ValueError('Overture extract exceeds row limits')
            feat = json.loads(line.lstrip('\x1e'))
            ident = feat.get('id')
            geo = feat.get('geometry') or {}
            prop = feat.get('properties')
            if (feat.get('type') != 'Feature' or geo.get('type') != 'Point'
                    or not isinstance(prop, dict) or not isinstance(ident, str)
                    or str(uuid.UUID(ident)) != ident or ident in ids):
                raise ValueError('Invalid or duplicate Overture feature')
            ids.add(ident)
            xy = geo.get('coordinates')
            if (not isinstance(xy, list) or len(xy) != 2 or
                    any(type(v) not in (float, int) for v in xy) or
                    not (-180 <= xy[0] <= 180 and -90 <= xy[1] <= 90)):
                raise ValueError('Invalid Overture point')
            x, y = xy
            excess = max(BBOX[0] - x, x - BBOX[2], BBOX[1] - y, y - BBOX[3])
            if excess > 0.00001:
                raise ValueError('Overture point outside the regional envelope')
            outside += int(excess > 0)
    if len(ids) < MIN_OVERTURE:
        raise ValueError('Incomplete or out-of-scope Overture extract')
    return len(ids), outside


def acquire_overture(cli, release, path):
    exe = cli.resolve(strict=True)
    if not exe.is_file():
        raise ValueError('Install the official Overture CLI first')
    safe = {k: v for k, v in os.environ.items()
            if k in ('PATH', 'LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
                     'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE')}
    version = subprocess.run([str(exe), '--version'], env=safe, check=True,
                             capture_output=True, text=True, timeout=20).stdout.strip()
    if not re.fullmatch(r'overturemaps, version [0-9]+\.[0-9]+\.[0-9]+', version):
        raise ValueError('Unsupported or unidentified Overture client')
    subprocess.run([str(exe), 'download', '--bbox=' + ','.join(map(str, BBOX)),
                    '-f', 'geojsonseq', '--type=place',
                    '--release=' + release, '--output=' + str(path)],
                   env=safe, check=True, timeout=600, stdout=subprocess.DEVNULL)
    return version


def write_review_snapshot(args):
    if not re.fullmatch(r'20[0-9]{2}-[0-9]{2}-[0-9]{2}\.[0-9]+', args.release):
        raise ValueError('An explicit Overture release is required; no latest fallback')
    datetime.strptime(args.release.split('.')[0], '%Y-%m-%d')
    if args.out.exists() or args.out.is_symlink():
        raise ValueError('Use a new output directory')
    os.umask(0o077)
    args.out.mkdir(mode=0o700)
    try:
        source = args.out / f'overture-boston-{args.release}.geojsonseq'
        if args.replay:
            existing = args.replay
            meta = json.loads((existing / 'extract-metadata.json').read_text())
            if meta['release'] != args.release or tuple(meta['bbox_west_south_east_north']) != BBOX:
                raise ValueError('Captured Overture release or scope mismatch')
            entry, = [i for i in meta['outputs'] if i['path'].endswith('.geojsonseq')]
            old = existing / Path(entry['path']).name
            if file_hash(old) != entry:
                raise ValueError('Captured Overture hash mismatch')
            shutil.copyfile(old, source)
            citymeta = json.loads((existing / 'active-food-current-metadata.json').read_text())
            cityfile = existing / 'active-food-current.jsonl'
            if (file_hash(cityfile)['sha256'] != citymeta['sha256'] or
                    citymeta['resource_id'] != RESOURCE or citymeta['license_id'] != 'odc-pddl'):
                raise ValueError('Captured City metadata or hash mismatch')
            with cityfile.open(encoding='utf-8') as f:
                rows = [json.loads(line) for line in f]
            total, stamp = citymeta['record_count'], citymeta['last_modified']
            provenance = meta.copy()
        else:
            rows, total, stamp = city_snapshot()
            if args.azure:
                from overture_azure_mirror import acquire
                provenance = acquire(args.release, BBOX, source)
            else:
                provenance = {
                    'source': 'Overture Maps public Places via official client',
                    'source_root': f's3://overturemaps-us-west-2/release/{args.release}/theme=places/type=place/',
                    'transport': 's3',
                    'client': acquire_overture(args.cli, args.release, source),
                }
        if getattr(args, 'normalize_duplicates', False):
            provenance['duplicate_normalization'] = normalize_overture_duplicates(source)
        count, outside = inspect_overture(source)
        city = write_city(rows, total, stamp, args.out)
        now = datetime.now(UTC).isoformat()
        overture = {**provenance, 'release': args.release, 'bbox_west_south_east_north': BBOX,
                    'record_count': count, 'bbox_edge_records': outside,
                    'outputs': [file_hash(source)],
                    'retrieved_at_utc': meta['retrieved_at_utc'] if args.replay else now}
        city['retrieved_at'] = citymeta['retrieved_at'] if args.replay else now
        for name, value in [('extract-metadata.json', overture), ('active-food-current-metadata.json', city)]:
            (args.out / name).write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
        receipt = {'mode': 'verified_snapshot_replay' if args.replay else 'free_source_fetch',
                   'release': args.release, 'regional_source_rows': count, 'city_permit_rows': total,
                   'license_review_required': True, 'identity_review_required': True,
                   'production_import_ready': False, 'production_writes': False,
                   'live_rows_added': 0, 'generated_at_utc': now}
        (args.out / 'refresh-receipt.json').write_text(json.dumps(receipt, indent=2) + '\n', encoding='utf-8')
        return receipt
    except BaseException:
        shutil.rmtree(args.out)
        raise


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--release', required=True)
    p.add_argument('--out', type=Path, required=True)
    choice = p.add_mutually_exclusive_group(required=True)
    choice.add_argument('--cli', type=Path)
    choice.add_argument('--azure', action='store_true', help='Read the same release from the official Azure mirror')
    choice.add_argument('--replay', type=Path)
    print(json.dumps(write_review_snapshot(p.parse_args()), indent=2))


if __name__ == '__main__':
    main()
