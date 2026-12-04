import contextlib
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import scheduled_venue_refresh as job

def uid(i): return str(job.prepare.uuid.UUID(int=i))
def row(i,n=0,changed=False):
    return {'identity':job.review.fingerprint(i),'fingerprint':job.review.fingerprint([i,changed]),'city_permit_match_count':n}

class ScheduleGuard(unittest.TestCase):
    def test_prime_and_no_change_never_requeue(self):
        records={uid(1):row(1)}
        self.assertEqual(job.holds_and_queue(None,records,set(),set())[0],[])
        self.assertEqual(job.holds_and_queue(records,records,set(),set())[0],[])
    def test_queues_safe_deduped_change_labels_not_closures(self):
        old={uid(1):row(1),uid(2):row(2),uid(3):row(3)}
        after={uid(2):row(2,1),uid(3):row(3),uid(4):row(4),uid(5):row(4),uid(6):row(6),uid(7):row(7),uid(8):row(8)}
        q,stats=job.holds_and_queue(old,after,{uid(7)},{row(8)['identity']})
        self.assertEqual([x['status'] for x in q],['not_in_current_scope','modified','possible_duplicate','possible_duplicate','new_unreviewed','possible_duplicate'])
        self.assertEqual(stats['known_source_identity'],1)
        self.assertTrue(q[1]['city_permit_corroboration'])
        self.assertEqual(q,job.holds_and_queue(old,after,{uid(7)},{row(8)['identity']})[0])
        self.assertTrue(all(set(x)=={'source_id','review_key','status','city_permit_corroboration'} for x in q))
    def test_replacement_id_with_previous_only_identity_stays_in_review(self):
        old={uid(1):row(1)}
        current={uid(2):row(1,changed=True)}
        for hashes in (set(),{row(1)['identity']}):
            q,stats=job.holds_and_queue(old,current,set(),hashes)
            self.assertEqual([(x['source_id'],x['status']) for x in q],
                             [(uid(1),'not_in_current_scope'),(uid(2),'possible_duplicate')])
            self.assertEqual(stats['new_unreviewed'],0)
            self.assertEqual(stats['possible_duplicate'],1)
        self.assertEqual(job.holds_and_queue(current,current,set(),set())[0],[])

    def test_stable_id_edit_and_new_source_with_former_identity(self):
        old={uid(1):row(1)}
        current={uid(1):row(8),uid(2):row(1)}
        q,_=job.holds_and_queue(old,current,set(),set())
        self.assertEqual([x['status'] for x in q],['modified','possible_duplicate'])

    def test_changed_name_or_street_can_escape_exact_identity_match(self):
        old={uid(1):row('original normalized name and street')}
        current={uid(2):row('changed normalized name or street')}
        q,_=job.holds_and_queue(old,current,set(),set())
        self.assertEqual([x['status'] for x in q],['not_in_current_scope','new_unreviewed'])
        self.assertEqual(set(q[1]),{'source_id','review_key','status','city_permit_corroboration'})

    def test_return_after_gap_and_replacement_are_never_new(self):
        first={uid(1):row(1),uid(2):row(2)}
        middle={uid(2):row(2)}
        history=job.extend_history(middle,job.extend_history(first))
        after={uid(1):row(8),uid(2):row(2),uid(3):row(1),uid(4):row(4)}
        q,stats=job.holds_and_queue(middle,after,set(),set(),history)
        self.assertEqual([(x['source_id'],x['status']) for x in q],
                         [(uid(1),'possible_duplicate'),(uid(3),'possible_duplicate'),(uid(4),'new_unreviewed')])
        self.assertEqual(stats['new_unreviewed'],1)

    def test_v1_state_upgrades_and_rejects_noncanonical_or_incomplete_history(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'state.json'
            rows={uid(1):row(1)}
            v={'version':1,'release':'2026-11-18.0','entries':rows,'scope_sha256':'a'*64,'mapping_sha256':'b'*64}
            path.write_text(json.dumps(v))
            valid=job.state_file(path)['history']
            self.assertEqual(valid,job.extend_history(rows))
            v.update(version=2,history=valid)
            path.write_text(json.dumps(v))
            self.assertEqual(job.state_file(path)['history'],valid)
            for forged in ({'source_ids':[uid(4)],'identity_hashes':valid['identity_hashes']},
                           {'source_ids':[uid(1),uid(1)],'identity_hashes':valid['identity_hashes']},
                           {**valid,'name':'must not persist'}):
                v.update(history=forged)
                path.write_text(json.dumps(v))
                with self.assertRaises(ValueError): job.state_file(path)

    def test_history_cap_refuses_to_silently_forget_prior_identity(self):
        with patch.object(job,'MAX_HISTORY',1):
            with self.assertRaisesRegex(ValueError,'exceeded cap'):
                job.extend_history({uid(2):row(2)},job.extend_history({uid(1):row(1)}))

    def test_queue_cap_fails_rather_than_advancing_and_losing_matches(self):
        with self.assertRaisesRegex(ValueError,'exceeded cap'):
            job.holds_and_queue({}, {uid(i):row(i) for i in range(1,job.MAX_QUEUE+2)},set(),set())
    def test_acquired_exact_duplicate_collapses_and_conflicting_record_never_replaces_original(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'source.geojsonseq'
            x={'id':uid(1),'properties':{'names':{'primary':'Synthetic'}}}
            y={'properties':x['properties'],'id':x['id']}
            p.write_text(json.dumps(x)+'\n'+json.dumps(y)+'\n')
            result=job.acquire.normalize_overture_duplicates(p)
            self.assertEqual((result['input_records'],result['identical_duplicates_collapsed']),(2,1))
            self.assertEqual(len(p.read_text().splitlines()),1)
            y['properties']={'names':{'primary':'Different synthetic'}}
            raw=json.dumps(x)+'\n'+json.dumps(y)+'\n'
            p.write_text(raw)
            with self.assertRaisesRegex(ValueError,'Conflicting'):
                job.acquire.normalize_overture_duplicates(p)
            self.assertEqual(p.read_text(),raw)
            self.assertEqual(list(Path(d).iterdir()),[p])

    def test_ledger_rejects_raw_contact_or_duplicate_ids(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'ledger.json'
            for x in [dict(source_ids=[uid(1),uid(1)],identity_hashes=[]),dict(source_ids=[],identity_hashes=[],email='not stored')]:
                p.write_text(json.dumps(x))
                with self.assertRaises(ValueError): job.id_lists(p)
    def test_failed_acquisition_leaves_no_partial_state_and_no_raw_diagnostic(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d); b=p/'boundary.json'; b.write_text('{}'); out=p/'future'
            with patch.object(job.prepare,'prepare_boundary',return_value=None),patch.object(job.acquire,'write_review_snapshot',side_effect=ValueError('must not print raw data')):
                err=StringIO()
                with contextlib.redirect_stderr(err),patch('sys.argv',['refresh','--release','2026-11-18.0','--boundary',str(b),'--out',str(out)]):
                    self.assertEqual(job.main(),2)
            self.assertFalse(out.exists()); self.assertEqual(list(p.iterdir()),[b]); self.assertNotIn('raw data',err.getvalue())

    def test_source_license_review_count_explains_dropped_eligible_place(self):
        import argparse

        def feature(i, sources):
            return {'id':uid(i),'geometry':{'type':'Point','coordinates':[-71.06,42.36]},
                    'properties':{'basic_category':'restaurant','operating_status':'open',
                                  'confidence':0.95,'names':{'primary':f'Synthetic Restaurant {i}'},
                                  'addresses':[{'freeform':f'{i} Main St','country':'US','region':'MA','locality':'Boston'}],
                                  'sources':sources}}

        valid=[{'dataset':'Foursquare','license':'Apache-2.0'}]
        unknown=[{'dataset':'Foursquare','license':'unmapped-fixture-license'}]
        with tempfile.TemporaryDirectory() as d:
            p=Path(d); boundary=p/'scope.json'; boundary.write_text('{}')
            candidates=[]
            def snapshot_for(args):
                args.out.mkdir()
                (args.out/'active-food-current.jsonl').write_text('')
                (args.out/f'overture-boston-{args.release}.geojsonseq').write_text(
                    ''.join(json.dumps(f)+'\n' for f in candidates))
                (args.out/'extract-metadata.json').write_text(json.dumps(
                    {'duplicate_normalization':{'identical_duplicates_collapsed':0}}))
                return {'mode':'synthetic_test','city_permit_rows':0}

            def refresh(out, previous=None):
                return job.run(argparse.Namespace(release='2026-11-18.0',boundary=boundary,
                               out=p/out,previous_state=previous,known_identities=None,replay=p))

            with patch.object(job.prepare,'prepare_boundary',return_value=None), \
                 patch.object(job.prepare,'in_city',return_value=True), \
                 patch.object(job.acquire,'write_review_snapshot',side_effect=snapshot_for):
                candidates.extend([feature(1,valid),feature(2,valid)])
                initial=refresh('first')
                self.assertEqual(initial['eligible_source_records'],2)
                self.assertEqual(initial['source_license_mapping_review'],0)
                for index, changed in enumerate((unknown, [], [{}])):
                    with self.subTest(sources=changed):
                        candidates[:]=[feature(1,changed),feature(2,valid)]
                        out='later'+str(index)
                        summary=refresh(out,p/'first'/'next-state.private.json')
                        self.assertEqual(summary['source_license_mapping_review'],1)
                        self.assertEqual(summary['eligible_source_records'],1)
                        self.assertEqual(summary['changes']['not_in_current_scope'],1)
                        self.assertEqual(summary['queue_rows'],1)
                        self.assertFalse(summary['catalog_mutations'])
                        self.assertFalse(summary['production_writes'])
                        self.assertFalse(summary['publication_ready'])
                        queue=json.loads((p/out/'review-queue.private.json').read_text())
                        self.assertEqual([(r['source_id'],r['status']) for r in queue],
                                         [(uid(1),'not_in_current_scope')])
                        self.assertNotIn('unmapped-fixture-license',json.dumps(summary))
