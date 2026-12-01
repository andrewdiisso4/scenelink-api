#!/usr/bin/env python3
"""Discover published Overture releases or compare a bounded set of reviewed place IDs."""
import argparse
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import uuid

from overture_azure_mirror import STAC, open_public

CATALOG = STAC + 'catalog.json'
RELEASE = re.compile(r'(20[0-9]{2}-[0-9]{2}-[0-9]{2})\.([0-9]{1,3})')
MAX_SNAPSHOT = 256 * 1024 * 1024
MAX_LINE = 1024 * 1024
BBOX = [-71.3, 42.18, -70.88, 42.5]
FIELDS = ('names', 'addresses', 'operating_status', 'basic_category', 'taxonomy',
          'websites', 'confidence', 'version')
PROVENANCE = ('property', 'dataset', 'license', 'provider', 'resource', 'version',
              'record_id', 'update_time', 'confidence', 'between')


def release_key(value):
    match = RELEASE.fullmatch(value)
    if not match:
        raise ValueError('Invalid pinned release')
    return date.fromisoformat(match[1]), int(match[2])


def published_releases(document):
    if document.get('type') != 'Catalog' or document.get('id') != 'Overture Releases':
        raise ValueError('Unexpected Overture root catalog')
    links = document.get('links')
    if not isinstance(links, list) or len(links) > 128:
        raise ValueError('Unexpected Overture release links')
    exact = re.compile(re.escape(STAC) + r'(20[0-9-]+\.[0-9]{1,3})/catalog\.json')
    found = []
    for link in links:
        if link.get('rel') != 'child':
            continue
        match = exact.fullmatch(link.get('href', ''))
        if not match:
            raise ValueError('Unexpected child URL in official Overture catalog')
        release_key(match[1])
        found.append(match[1])
    if not found or len(set(found)) != len(found) or document.get('latest') != max(found, key=release_key):
        raise ValueError('No consistent latest release in official Overture catalog')
    return sorted(found, key=release_key)


def discover(pinned):
    release_key(pinned)
    with open_public(CATALOG) as response:
        raw = response.read(2 * 1024 * 1024 + 1)
        if response.status != 200 or not 0 < len(raw) <= 2 * 1024 * 1024:
            raise ValueError('Invalid Overture catalog response')
    releases = published_releases(json.loads(raw))
    return {'pinned_release': pinned, 'published_releases': releases,
            'newer_candidates': [r for r in releases if release_key(r) > release_key(pinned)],
            'pinned_in_catalog': pinned in releases, 'stac_sha256': hashlib.sha256(raw).hexdigest(),
            'selector_changed': False, 'production_writes': False}


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def fingerprint(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def normalized_feature(feature):
    props = feature['properties']
    sources = props['sources']
    if not isinstance(sources, list) or not sources or not isinstance(props.get('confidence'), (int, float)):
        raise ValueError('Missing source or confidence for a selected Overture record')
    # Sort source objects so list order alone is not a change. Keep only hashes in the report.
    projected = [canonical({k: s.get(k) for k in PROVENANCE}) for s in sources]
    return {**{k: fingerprint(props.get(k)) for k in FIELDS},
            'geometry': fingerprint(feature['geometry']), 'sources': fingerprint(sorted(projected))}


def selected_snapshot(directory, selected):
    meta = json.loads((directory / 'extract-metadata.json').read_text())
    release = meta['release']
    release_key(release)
    name = f'overture-boston-{release}.geojsonseq'
    artifact, = [v for v in meta['outputs'] if v['path'] == name]
    snap = directory / name
    if meta['bbox_west_south_east_north'] != BBOX or not 0 < snap.stat().st_size == artifact['bytes'] <= MAX_SNAPSHOT:
        raise ValueError('Snapshot scope or length mismatch')
    digest, features, count = hashlib.sha256(), {}, 0
    with snap.open('rb') as file:
        while raw := file.readline(MAX_LINE + 1):
            if len(raw) > MAX_LINE or count >= 250_000:
                raise ValueError('Snapshot row limit exceeded')
            count += 1
            digest.update(raw)
            feature = json.loads(raw.lstrip(b'\x1e'))
            key = feature['id']
            if key not in selected:
                continue
            if key in features:
                raise ValueError('Duplicate selected Overture identity')
            features[key] = normalized_feature(feature)
    if digest.hexdigest() != artifact['sha256'] or count != meta['record_count']:
        raise ValueError('Snapshot digest or count mismatch')
    return release, features


def compare_features(before, after, selected, ledger):
    report = []
    for key in sorted(selected):
        known = key in ledger
        old, new = before.get(key), after.get(key)
        changes = []
        if old is None and new is None:
            state = 'absent_from_both_extracts_review_identity'
        elif new is None:
            state = 'missing_from_extract_review_identity'
        elif old is None:
            state = 'reappeared_or_new_coverage_review_existing_ledger' if known else 'new_coverage_review'
        else:
            changes = sorted(k for k in new if new[k] != old[k])
            substantive = set(changes) - {'version'}
            if not changes:
                state = 'same'
            elif not substantive:
                state = 'provider_version_review'
            elif substantive <= {'sources', 'confidence'}:
                state = 'provenance_review'
            else:
                state = 'venue_fields_review'
        report.append({'external_id': key, 'state': state, 'existing_ledger': known,
                       'changed_fields': changes, 'closure_inferred': False, 'publication_ready': False})
    return report


def id_set(values):
    if not isinstance(values, list) or len(values) > 5000:
        raise ValueError('Use at most 5000 explicit Overture IDs')
    unique = set(values)
    if len(unique) != len(values) or any(not isinstance(v, str) or str(uuid.UUID(v)) != v for v in values):
        raise ValueError('Expected unique canonical Overture UUIDs')
    return unique


def delta(args):
    selected = id_set(json.loads(args.selection.read_text()))
    if not selected:
        raise ValueError('Use a nonempty reviewed selection')
    ledger = id_set(json.loads(args.known_ids.read_text())) if args.known_ids else set()
    if not ledger <= selected:
        raise ValueError('Confirmed ledger IDs must be a subset of the selected identities')
    before_release, before = selected_snapshot(args.before, selected)
    after_release, after = selected_snapshot(args.after, selected)
    if release_key(before_release) >= release_key(after_release):
        raise ValueError('The after snapshot must be a newer official release')
    return {'before_release': before_release, 'after_release': after_release,
            'scope': 'selected_ids_review_only', 'selected_count': len(selected),
            'records': compare_features(before, after, selected, ledger),
            'production_writes': False}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest='command', required=True)
    discovery = sub.add_parser('discover')
    discovery.add_argument('--pinned', required=True)
    changes = sub.add_parser('compare')
    for name in ('before', 'after', 'selection'):
        changes.add_argument('--' + name, type=Path, required=True)
    changes.add_argument('--known-ids', type=Path, help='Verified current source-ledger IDs among the selection')
    args = p.parse_args()
    print(json.dumps(discover(args.pinned) if args.command == 'discover' else delta(args), indent=2))


if __name__ == '__main__':
    main()
