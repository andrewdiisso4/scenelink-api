#!/usr/bin/env python3
"""Extract Greater Boston food & drink places from Overture Maps (CDLA-Permissive-2.0) to NDJSON.

Anonymous, read-only S3 access; no account or key. Requires `pip install pyarrow`.
Usage: python3 src/operations/fetch-overture-places.py --release 2026-11-18.0 --out /tmp/overture-boston.ndjson
Attribution required wherever the data is shown: "(c) Overture Maps Foundation".
"""
import argparse, json
import pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as pfs

BBOX = (-71.33, 42.18, -70.92, 42.50)  # W, S, E, N around the 22 coverage towns
KEEP = ('restaurant', 'bar', 'pub', 'cafe', 'coffee', 'bakery', 'brewery', 'brewpub', 'winery', 'distillery', 'dessert', 'ice_cream',
        'night', 'dance_club', 'lounge', 'music_venue', 'jazz', 'comedy', 'tea', 'donut', 'bagel', 'patisserie', 'gelato', 'chocolat',
        'frozen_yogurt', 'diner', 'bistro', 'steakhouse', 'pizza', 'taproom', 'speakeasy', 'karaoke', 'juice', 'smoothie', 'deli', 'sandwich')

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--release', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    fs = pfs.S3FileSystem(anonymous=True, region='us-west-2')
    d = ds.dataset(f'overturemaps-us-west-2/release/{a.release}/theme=places/type=place/', filesystem=fs, format='parquet')
    w, s, e, n = BBOX
    f = (pc.field('bbox', 'xmin') > w) & (pc.field('bbox', 'xmin') < e) & (pc.field('bbox', 'ymin') > s) & (pc.field('bbox', 'ymin') < n)
    cols = [c for c in ['id', 'names', 'taxonomy', 'basic_category', 'categories', 'confidence', 'websites', 'phones', 'addresses', 'operating_status', 'brand', 'bbox'] if c in d.schema.names]
    kept = 0
    with open(a.out, 'w') as out:
        for row in d.to_table(columns=cols, filter=f).to_pylist():
            tx = row.get('taxonomy') or {}
            cat = str(tx.get('primary') or row.get('basic_category') or '')
            if not any(k in cat for k in KEEP):
                continue
            b = row.pop('bbox')
            row['lng'] = (b['xmin'] + b['xmax']) / 2
            row['lat'] = (b['ymin'] + b['ymax']) / 2
            out.write(json.dumps(row, default=str) + '\n')
            kept += 1
    print(json.dumps({'release': a.release, 'kept': kept, 'out': a.out}))

if __name__ == '__main__':
    main()
