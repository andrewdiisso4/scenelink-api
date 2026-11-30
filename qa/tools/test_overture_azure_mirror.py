import io
import unittest

import overture_azure_mirror as mirror


class FakeResponse(io.BytesIO):
    def __init__(self, body=b'PAR1test', status=206, etag='"0x8DF4597A8D2268C"', **headers):
        super().__init__(body)
        self.status = status
        self.headers = {'ETag': etag, 'Content-Range': 'bytes 0-7/100', **headers}


class AzureMirrorGuards(unittest.TestCase):
    def test_only_exact_official_asset_path(self):
        release = '2026-11-18.0'
        prefix = mirror.AZURE + f'release/{release}/theme=places/type=place/'
        url = prefix + 'part-00004-c000.zstd.parquet'
        self.assertEqual(mirror.checked_asset({'azure': {'href': url, 'file:size': 100}}, release), (url, 100))
        for bad in [url.replace('https:', 'http:'), url + '?token=1', url + '#test',
                    url.replace(release, '2026-10-21.0'), prefix + '../part-c000.zstd.parquet',
                    url.replace('azure', 'evil').replace('overturemapswestus2', 'other')]:
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, 'asset URL or size'):
                mirror.checked_asset({'azure': {'href': bad, 'file:size': 100}}, release)

    def test_read_uses_exact_range_and_conditional_etag(self):
        def opener(url, headers):
            self.assertEqual(url, 'https://example.invalid/fixture')
            self.assertEqual(headers, {'Range': 'bytes=0-7', 'If-Match': '"0x8DF4597A8D2268C"'})
            return FakeResponse()
        self.assertEqual(mirror.range_bytes('https://example.invalid/fixture', 100, 0, 7,
                                           '"0x8DF4597A8D2268C"', opener), (b'PAR1test', '"0x8DF4597A8D2268C"'))

    def test_refuses_unbounded_drift_and_bad_bodies(self):
        for opts in [
            {'status': 200}, {'etag': 'W/"0x8DF4597A8D2268C"'}, {'etag': '"0x8DF4597A8D2268D"'},
            {'Content-Range': 'bytes 0-7/101'}, {'Content-Encoding': 'gzip'},
            {'body': b'PAR1'}, {'body': b'PAR1extra'},
        ]:
            with self.subTest(opts=opts), self.assertRaisesRegex(ValueError, 'range'):
                mirror.range_bytes('fixture', 100, 0, 7, '"0x8DF4597A8D2268C"',
                                   lambda url, headers: FakeResponse(**opts))
        with self.assertRaisesRegex(ValueError, 'bounds'):
            mirror.range_bytes('fixture', 100, 0, 100)
        with self.assertRaisesRegex(ValueError, 'redirect'):
            mirror.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://elsewhere')

    def test_row_group_spatial_and_byte_limits(self):
        from types import SimpleNamespace as box
        def group(bounds, start=8, compressed=90):
            cols = [box(path_in_schema='bbox.' + n, statistics=box(min=lo, max=hi, has_min_max=True),
                        data_page_offset=start, dictionary_page_offset=None,
                        total_compressed_size=compressed, file_path='')
                    for n, (lo, hi) in bounds.items()]
            return box(num_columns=len(cols), column=cols.__getitem__)

        local = dict(xmin=(-71.3, -71.0), xmax=(-71.3, -71.0), ymin=(42.2, 42.4), ymax=(42.2, 42.4))
        outside = {**local, 'xmax': (-75, -74)}
        groups = [group(outside), group(local)]
        parquet = box(num_row_groups=2, metadata=box(row_group=groups.__getitem__))
        bounds = (-71.3, 42.18, -70.88, 42.5)
        self.assertEqual(mirror.plan_groups(parquet, bounds, 100, 100), ([(1, 8, 97)], 10))
        with self.assertRaisesRegex(ValueError, 'budget'):
            mirror.plan_groups(parquet, bounds, 100, 89)
        groups[1] = group(local, start=10, compressed=91)
        with self.assertRaisesRegex(ValueError, 'layout'):
            mirror.plan_groups(parquet, bounds, 100, 100)
        groups[1] = group({k: v for k, v in local.items() if k != 'xmin'})
        with self.assertRaisesRegex(ValueError, 'statistics'):
            mirror.plan_groups(parquet, bounds, 100, 100)
