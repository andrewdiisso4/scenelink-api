import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).with_name('refresh-venue-sources.py')
spec = importlib.util.spec_from_file_location('refresh_venue_sources', path)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def row(i, **extra):
    return dict(dict.fromkeys(m.FIELDS), _id=i, **extra)


class RefreshGuards(unittest.TestCase):
    def fake_city(self, license_id='odc-pddl', drift=False, total=2, repeated=False):
        offsets, calls = [], 0
        def get(action, **params):
            nonlocal calls
            if action == 'package_show':
                calls += 1
                return {'name': m.DATASET, 'license_id': license_id,
                        'resources': [{'id': m.RESOURCE, 'datastore_active': True,
                                       'last_modified': 'v2' if drift and calls > 1 else 'v1'}]}
            self.assertEqual(params['fields'].split(','), list(m.FIELDS))
            self.assertEqual(params['sort'], '_id asc')
            offset = params['offset']
            offsets.append(offset)
            return {'resource_id': m.RESOURCE,
                    'total': total + int(repeated and offset > 0), 'records': [row(offset + 1)]}
        return get, offsets

    def test_city_paginates_and_checks_resource(self):
        get, offsets = self.fake_city()
        with patch.object(m, 'MIN_CITY', 1):
            rows, total, stamp = m.city_snapshot(get)
        self.assertEqual((offsets, [r['_id'] for r in rows], total, stamp), ([0, 1], [1, 2], 2, 'v1'))

    def test_city_refuses_license_drift(self):
        with self.assertRaisesRegex(ValueError, 'license changed'):
            m.city_snapshot(self.fake_city(license_id='other')[0])

    def test_city_refuses_mutation_or_total_drift(self):
        with patch.object(m, 'MIN_CITY', 1):
            for kwargs in ({'drift': True}, {'repeated': True}):
                with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                    m.city_snapshot(self.fake_city(**kwargs)[0])

    def test_city_refuses_unexpected_fields_and_dupes(self):
        with patch.object(m, 'MIN_CITY', 1):
            for entries in ([row(1, applicant_name='private')], [row(1), row(1)]):
                with self.subTest(entries=len(entries)), tempfile.TemporaryDirectory() as d:
                    with self.assertRaises(ValueError):
                        m.write_city(entries, len(entries), 'v', Path(d))

    def test_overture_tolerates_rounding_but_not_scope_drift(self):
        sample = {'type': 'Feature', 'id': '7b94ac7c-9072-468c-ab22-17001fc5454e',
                  'geometry': {'type': 'Point', 'coordinates': [-71.300003, 42.2]}, 'properties': {}}
        with tempfile.TemporaryDirectory() as d, patch.object(m, 'MIN_OVERTURE', 1):
            src = Path(d) / 'x'
            src.write_text(json.dumps(sample) + '\n')
            self.assertEqual(m.inspect_overture(src), (1, 1))
            src.write_text((json.dumps(sample) + '\n') * 2)
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                m.inspect_overture(src)
            sample['geometry']['coordinates'][0] = -71.31
            src.write_text(json.dumps(sample) + '\n')
            with self.assertRaisesRegex(ValueError, 'outside'):
                m.inspect_overture(src)

    def test_replay_wrong_release_leaves_no_ready_folder(self):
        with tempfile.TemporaryDirectory() as d:
            base = Path(d)
            (base / 'extract-metadata.json').write_text(json.dumps({'release': '2026-10-21.0'}))
            args = m.argparse.Namespace(release='2026-11-18.0', out=base / 'out', replay=base)
            with self.assertRaisesRegex(ValueError, 'scope mismatch'):
                m.write_review_snapshot(args)
            self.assertFalse(args.out.exists())


    def test_replay_preserves_provenance_and_acquisition_time(self):
        with tempfile.TemporaryDirectory() as d, patch.object(m, 'MIN_OVERTURE', 1), patch.object(m, 'MIN_CITY', 1):
            base = Path(d)
            release = '2026-11-18.0'
            old = base / 'capture'
            old.mkdir()
            path = old / f'overture-boston-{release}.geojsonseq'
            path.write_text(json.dumps({
                'type': 'Feature', 'id': '7b94ac7c-9072-468c-ab22-17001fc5454e',
                'geometry': {'type': 'Point', 'coordinates': [-71.1, 42.3]}, 'properties': {},
            }) + '\n')
            observed = '2026-11-30T12:00:00+00:00'
            meta = {'release': release, 'bbox_west_south_east_north': m.BBOX,
                    'outputs': [m.file_hash(path)], 'transport': 'azure',
                    'source_objects': [{'etag': '0x8DF4597A8D2268C'}],
                    'retrieved_at_utc': observed}
            (old / 'extract-metadata.json').write_text(json.dumps(meta))
            city = {**m.write_city([row(1)], 1, 'v1', old), 'retrieved_at': observed}
            (old / 'active-food-current-metadata.json').write_text(json.dumps(city))
            args = m.argparse.Namespace(release=release, out=base / 'out', replay=old)
            with patch.object(m, 'city_snapshot', side_effect=AssertionError('Replay must stay offline')):
                result = m.write_review_snapshot(args)
            replay = json.loads((args.out / 'extract-metadata.json').read_text())
            self.assertEqual(replay['source_objects'], meta['source_objects'])
            self.assertEqual(replay['outputs'], meta['outputs'])
            self.assertEqual(replay['retrieved_at_utc'], observed)
            self.assertEqual(replay['transport'], 'azure')
            self.assertFalse(result['production_writes'])
            self.assertEqual(result['mode'], 'verified_snapshot_replay')


if __name__ == '__main__':
    unittest.main()
