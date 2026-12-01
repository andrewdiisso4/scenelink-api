import hashlib
import json
from pathlib import Path
import tempfile
import unittest

import overture_release_review as review

KEYS = [f'00000000-0000-4000-8000-0000000000{i:02d}' for i in range(1, 5)]


def feature(k, dataset='fixture', license='CC0', confidence=.9):
    return {'id':k, 'properties':{'sources':[{'dataset':dataset, 'license':license}],
                                   'confidence':confidence, 'names':{'primary':'Fixture Café'}},
            'geometry':{'type':'Point','coordinates':[-71.03,42.35]}}


class ReleaseReviewTests(unittest.TestCase):
    def test_discovery_orders_patch_numerically_and_ignores_nonchild(self):
        built = ['2026-11-18.10', '2026-11-18.2']
        d = {'type':'Catalog','id':'Overture Releases','latest':built[0],
             'links':[{'rel':'child','href':review.STAC+x+'/catalog.json'} for x in built] +
                     [{'rel':'alternate','href':'https://example.invalid/unrelated'}]}
        self.assertEqual(review.published_releases(d), built[::-1])
        d['latest'] = '2026-12-16.0'
        with self.assertRaisesRegex(ValueError, 'consistent'):
            review.published_releases(d)
        d['links'][0]['href'] = 'https://example.invalid/2026-11-18.10/catalog.json'
        with self.assertRaisesRegex(ValueError, 'child URL'):
            review.published_releases(d)

    def test_source_only_missing_and_restored_ledger_are_separate(self):
        a,b,c,d = KEYS
        norm = review.normalized_feature
        before = {a:norm(feature(a)), b:norm(feature(b)), d:norm(feature(d))}
        after = {a:norm(feature(a, dataset='new-fixture')), c:norm(feature(c)), d:norm(feature(d, confidence=.8))}
        rows = {x['external_id']: x for x in review.compare_features(before,after,set(KEYS),{b,c})}
        self.assertEqual(rows[a]['state'],'provenance_review')
        self.assertEqual(rows[a]['changed_fields'],['sources'])
        self.assertEqual(rows[b]['state'],'missing_from_extract_review_identity')
        self.assertEqual(rows[c]['state'],'reappeared_or_new_coverage_review_existing_ledger')
        self.assertEqual(rows[d]['changed_fields'],['confidence'])
        self.assertTrue(all(not x['closure_inferred'] and not x['publication_ready'] for x in rows.values()))

    def test_complete_snapshots_report_every_selected_id_including_double_absences(self):
        from argparse import Namespace

        def snapshot(directory, release, keys):
            directory.mkdir()
            name = f'overture-boston-{release}.geojsonseq'
            raw = ''.join('\x1e' + json.dumps(feature(k)) + '\n' for k in keys).encode()
            (directory / name).write_bytes(raw)
            (directory / 'extract-metadata.json').write_text(json.dumps({
                'release': release, 'bbox_west_south_east_north': review.BBOX,
                'record_count': len(keys),
                'outputs': [{'path': name, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}],
            }))

        a, b, c, d = KEYS
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            snapshot(root / 'before', '2026-11-18.0', [a])
            snapshot(root / 'after', '2026-12-16.0', [a, d])
            selected, ledger = root / 'selected.json', root / 'ledger.json'
            selected.write_text(json.dumps([d, c, a, b]))
            ledger.write_text(json.dumps([b]))
            report = review.delta(Namespace(before=root / 'before', after=root / 'after',
                                            selection=selected, known_ids=ledger))
        rows = report['records']
        self.assertEqual(report['selected_count'], len(rows))
        self.assertEqual([row['external_id'] for row in rows], KEYS)
        self.assertEqual([row['state'] for row in rows], [
            'same', 'absent_from_both_extracts_review_identity',
            'absent_from_both_extracts_review_identity', 'new_coverage_review',
        ])
        self.assertEqual([row['existing_ledger'] for row in rows], [False, True, False, False])
        self.assertTrue(all(not row['changed_fields'] for row in rows))
        self.assertTrue(all(not row['closure_inferred'] and not row['publication_ready'] for row in rows))
        self.assertFalse(report['production_writes'])

    def test_full_feature_values_are_not_emitted_and_source_order_is_ignored(self):
        a = feature(KEYS[0])
        a['properties']['sources'].append({'dataset':'second'})
        expected = review.normalized_feature(a)
        a['properties']['sources'].reverse()
        self.assertEqual(review.normalized_feature(a), expected)
        self.assertNotIn('Fixture', json.dumps(expected))
        a['properties']['sources'][0]['license'] = 'CDLA'
        self.assertNotEqual(review.normalized_feature(a)['sources'],expected['sources'])

    def test_requires_snapshot_digest_count_and_scope(self):
        with tempfile.TemporaryDirectory() as t:
            d = Path(t)
            release = '2026-11-18.0'
            name = f'overture-boston-{release}.geojsonseq'
            raw = ('\x1e'+json.dumps(feature(KEYS[0]))+'\n').encode()
            (d/name).write_bytes(raw)
            meta = {'release':release,'outputs':[{'path':name,'bytes':len(raw),
                    'sha256':hashlib.sha256(raw).hexdigest()}],
                    'bbox_west_south_east_north':review.BBOX,'record_count':1}
            m = d/'extract-metadata.json'
            m.write_text(json.dumps(meta))
            self.assertEqual(list(review.selected_snapshot(d,{KEYS[0]})[1]),KEYS[:1])
            meta['record_count'] += 1
            m.write_text(json.dumps(meta))
            with self.assertRaisesRegex(ValueError, 'digest or count'):
                review.selected_snapshot(d,{KEYS[0]})
