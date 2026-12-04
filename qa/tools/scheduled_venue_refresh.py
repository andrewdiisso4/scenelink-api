#!/usr/bin/env python3
"""Acquisition + unreviewed change queue only; never opens a database."""
import argparse
import collections
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import overture_release_review as review
MAPPING = HERE.parent.parent/'data/venue-intake/boston-20261120/evidence/taxonomy-mapping-review.json'
SHA = re.compile(r'[0-9a-f]{64}')
ID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
MAX_QUEUE = 250
MAX_STATE = 30_000
MAX_HISTORY = 60_000

def load_script(name):
    spec = importlib.util.spec_from_file_location(name, HERE/(name+'.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

acquire = load_script('refresh-venue-sources')
prepare = load_script('prepare-real-venues')

def bounded_json(path, limit):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError('Input missing, unsafe or oversized')
    return json.loads(path.read_text())

def city_index(path):
    out=collections.defaultdict(set)
    for row in prepare.lines(path):
        if row.get('licstatus')!='Active':
            continue
        place=prepare.address_key(row.get('address'))
        if not place:
            continue
        stamp=prepare.city_identity(row)
        for name in {prepare.name_key(row.get('businessname')),prepare.name_key(row.get('dbaname'))}-{''}:
            out[(name,place)].add(stamp)
    return out

def source_state(directory, release, boundary, mapping):
    matches=city_index(directory/'active-food-current.jsonl')
    features={}
    provenance_rejections=0
    seen=set()
    for f in prepare.lines(directory/f'overture-boston-{release}.geojsonseq'):
        if f['id'] in seen:
            raise ValueError('Duplicate Overture identity in normalized snapshot')
        seen.add(f['id'])
        p=f['properties']
        target,_=prepare.classify(p,mapping)
        if not target or p.get('operating_status')!='open' or not .8 <= (prepare.as_number(p.get('confidence')) or 0)<=1:
            continue
        xy=f['geometry']['coordinates']
        if not prepare.in_city(xy[0],xy[1],boundary):
            continue
        name=prepare.name_key((p.get('names') or {}).get('primary'))
        addresses={(prepare.address_key(a.get('freeform')),prepare.norm(a.get('locality'))) for a in (p.get('addresses') or [])
                   if isinstance(a,dict) and a.get('country')=='US' and a.get('region') in ('MA','US-MA')
                   and a.get('freeform') and a.get('locality')}
        if not name or len(addresses)!=1:
            continue
        address,_=next(iter(addresses))
        if not address:
            continue
        # Count only otherwise eligible records, one per source ID, never
        # reporting the source strings, and never relaxing qualification.
        sources=p.get('sources')
        if not isinstance(sources,list) or not sources or any(
            not isinstance(source,dict) or not isinstance(source.get('dataset'),str)
            or not source.get('license')
            or prepare.DATASET_LICENSES.get(source['dataset']) != source['license']
            for source in sources
        ):
            provenance_rejections+=1
            continue
        key=review.fingerprint([name,address])
        supports=sorted(matches.get((name,address),()))
        features[f['id']]={'identity':key,'fingerprint':review.fingerprint([review.normalized_feature(f),supports]),
                           'city_permit_match_count':len(supports)}
        if len(features)>MAX_STATE:
            raise ValueError('Qualified source state exceeded cap')
    if not features:
        raise ValueError('No eligible features; do not advance the review baseline')
    return features,provenance_rejections

def state_file(path):
    v=bounded_json(path,16*1024*1024)
    if not isinstance(v,dict) or type(v.get('version')) is not int or v['version'] not in (1,2) or not isinstance(v.get('entries'),dict) or not 0 < len(v['entries'])<=MAX_STATE:
        raise ValueError('Invalid previous state')
    review.release_key(v['release'])
    for id,x in v['entries'].items():
        if not ID.fullmatch(id) or set(x)!={'identity','fingerprint','city_permit_match_count'} or not all(isinstance(x[k],str) and SHA.fullmatch(x[k]) for k in ('identity','fingerprint')) or type(x['city_permit_match_count']) is not int or not 0<=x['city_permit_match_count']<=acquire.MAX_CITY:
            raise ValueError('Invalid state entry')
    if not all(isinstance(v.get(k),str) and SHA.fullmatch(v[k]) for k in ('scope_sha256','mapping_sha256')):
        raise ValueError('Missing scope pin')
    if v['version']==1:
        if 'history' in v:
            raise ValueError('Unexpected history in v1 state')
        v['history']=extend_history(v['entries'])
    else:
        h=v.get('history')
        if not isinstance(h,dict) or set(h)!={'source_ids','identity_hashes'}:
            raise ValueError('Missing private source history')
        for key,pattern in (('source_ids',ID),('identity_hashes',SHA)):
            values=h[key]
            if (not isinstance(values,list) or not 0<len(values)<=MAX_HISTORY
                    or any(not isinstance(x,str) or not pattern.fullmatch(x) for x in values)
                    or values!=sorted(set(values))):
                raise ValueError('Invalid private source history')
        if h!=extend_history(v['entries'],h):
            raise ValueError('Private source history omits current entries')
    return v

def extend_history(entries, previous=None):
    # Seen once means keep it as review evidence across future scoped snapshots.
    # Exact hashes are not proof of the same business or permission to publish.
    previous=previous or {}
    ids=set(previous.get('source_ids',()))|entries.keys()
    hashes=set(previous.get('identity_hashes',()))|{x['identity'] for x in entries.values()}
    if max(len(ids),len(hashes))>MAX_HISTORY:
        raise ValueError('Private source history exceeded cap; previous state retained')
    return {'source_ids':sorted(ids),'identity_hashes':sorted(hashes)}

def holds_and_queue(old, current, known_ids, known_identities, history=None):
    if old is None:
        return [],{'primed':len(current),'new_unreviewed':0,'modified':0,'not_in_current_scope':0,'possible_duplicate':0}
    stats=collections.Counter(primed=0,new_unreviewed=0,modified=0,not_in_current_scope=0,possible_duplicate=0,known_source_identity=0)
    counts=collections.Counter(x['identity'] for x in current.values())
    # Upstream IDs can change on a split/merge with no successor map.
    # Previous-only hashes are review evidence, not a match or closure.
    history=history or {}
    previous_ids=old.keys()|set(history.get('source_ids',()))
    previous_identities={x['identity'] for x in old.values()}|set(history.get('identity_hashes',()))
    queue=[]
    for id in sorted(set(old)|set(current)):
        before,after=old.get(id),current.get(id)
        if before==after:
            continue
        if after is None:
            status='not_in_current_scope' # never infer closure.
        elif id in known_ids:
            status='known_source_identity'
        elif (counts[after['identity']]>1 or after['identity'] in known_identities
              or (before is None and (id in previous_ids or after['identity'] in previous_identities))):
            status='possible_duplicate'
        elif before is None:
            status='new_unreviewed'
        else:
            status='modified'
        stats[status]+=1
        if status!='known_source_identity' or before is not None:
            # ID is a public source ID; no name, address, coordinates or City row identifiers.
            queue.append({'source_id':id,'review_key':review.fingerprint([id,status,before,after]),'status':status,
                          'city_permit_corroboration':bool(after and after['city_permit_match_count'])})
    if len(queue)>MAX_QUEUE:
        raise ValueError('Change review queue exceeded cap; previous state retained')
    return queue,dict(stats)

def id_lists(path):
    if path is None:
        return set(),set()
    v=bounded_json(path,4*1024*1024)
    if set(v)!={'source_ids','identity_hashes'}:
        raise ValueError('Unexpected identity ledger shape')
    result=[]
    for key,pattern in [('source_ids',ID),('identity_hashes',SHA)]:
        a=v[key]
        if not isinstance(a,list) or len(a)>MAX_STATE or any(not isinstance(x,str) or not pattern.fullmatch(x) for x in a) or len(set(a))!=len(a):
            raise ValueError('Invalid identity ledger')
        result.append(set(a))
    return result

def write_json(path, value):
    with path.open('x',encoding='utf-8') as f:
        json.dump(value,f,sort_keys=True,separators=(',', ':'))
        f.write('\n')

def run(args):
    os.umask(0o077)
    if args.out.exists() or args.out.is_symlink():
        raise ValueError('Use a new output directory')
    scope=bounded_json(args.boundary,4*1024*1024)
    boundary=prepare.prepare_boundary(scope)
    pins={'scope_sha256':prepare.digest(args.boundary),'mapping_sha256':prepare.digest(MAPPING)}
    previous=state_file(args.previous_state) if args.previous_state else None
    if previous and (any(previous[k]!=v for k,v in pins.items()) or review.release_key(args.release)<review.release_key(previous['release'])):
        raise ValueError('Previous scope, taxonomy or release pin is incompatible')
    known_ids,known_identities=id_lists(args.known_identities)
    temp=Path(tempfile.mkdtemp(prefix='.venue-refresh-',dir=args.out.parent))
    try:
        snapshot=temp/'raw'
        receipt=acquire.write_review_snapshot(argparse.Namespace(release=args.release,out=snapshot,azure=not args.replay,
                                                                 replay=args.replay,cli=None,normalize_duplicates=True))
        entries,provenance_rejections=source_state(snapshot,args.release,boundary,bounded_json(MAPPING,256*1024))
        previous_history=previous['history'] if previous else None
        queue,stats=holds_and_queue(previous['entries'] if previous else None,entries,known_ids,known_identities,previous_history)
        history=extend_history(entries,previous_history)
        out=temp/'final';out.mkdir(mode=0o700)
        write_json(out/'next-state.private.json',{'version':2,'release':args.release,'entries':entries,'history':history,**pins})
        write_json(out/'review-queue.private.json',queue)
        report={'release':args.release,'source_mode':receipt['mode'],'eligible_source_records':len(entries),
                'source_license_mapping_review':provenance_rejections,
                'city_permit_rows':receipt['city_permit_rows'],'queue_rows':len(queue),'changes':stats,
                'identical_provider_duplicates_collapsed':bounded_json(snapshot/'extract-metadata.json',4*1024*1024)['duplicate_normalization']['identical_duplicates_collapsed'],
                'catalog_identity_ledger_used':args.known_identities is not None,
                'catalog_mutations':False,'production_writes':False,'publication_ready':False}
        write_json(out/'summary.json',report)
        # No state advances before acquisition, diff and all output writes succeed.
        out.rename(args.out)
        return report
    finally:
        shutil.rmtree(temp)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('release','boundary','out'):
        p.add_argument('--'+key,required=True,type=str if key=='release' else Path)
    for key in ('previous-state','known-identities','replay'):
        p.add_argument('--'+key,type=Path)
    args=p.parse_args()
    try:
        print(json.dumps(run(args),sort_keys=True))
    except (ValueError, KeyError, TypeError, OSError, RuntimeError):
        print('Refresh refused; no baseline advanced. Check the protected input/source settings.',file=sys.stderr)
        return 2
    return 0

if __name__=='__main__':
    sys.exit(main())
