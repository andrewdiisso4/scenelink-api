# Greater Boston venue expansion (migration 029)

Status: built and dry-run locally on 2026-12-09. **Nothing has been written to production.**
The production run needs Andrew's explicit approval (see "Production run").

## 1. Current production data (public API, read-only, 2026-12-09)

1,629 public venues (1,625 with coordinates). Sources: OpenStreetMap 1,598, curated 24, Overture 7.

| Type | Count | | Field | Coverage |
|---|---|---|---|---|
| restaurant | 933 | | photo (Google proxy) | 45.9% |
| cafe | 390 | | hours | 44.4% |
| bar | 249 | | website | 44.0% |
| music | 28 | | phone | 41.7% |
| club / nightclub | 23 | | address | 76.3% |
| entertainment / lounge | 6 | | price | 0% (unverified prices are hidden) |
| | | | rating | 0% (no stored ratings are shown) |

By city: Boston 1,068 (+ ~80 more labelled East Boston/Dorchester/Allston/etc.), Cambridge 190, Somerville 128,
Brookline 59, Arlington 41, Medford 24, Watertown 7, Chelsea 7, Quincy 4, Everett 3, Newton 1, Waltham 0,
Malden 2, Revere 0. 169 venues have no neighbourhood.

* Duplicates: 187 same-name pairs within 150 m (mostly the same OSM place imported twice as `osm` and `openstreetmap`).
* Closed signals: 20 public venues match a record that OpenStreetMap/Overture mark closed (e.g. Menton, Ashmont Grill,
  Nix's Mate, Finch, Blackjack Pasta Bar). They are listed by the plan report for human review; nothing is deactivated automatically.
* 252 public venues are not confirmed by any open source today (review candidates, not deletions).
* Gaps: Newton, Quincy, Waltham, Malden, Revere, Everett, Dedham, Needham, Braintree, Lexington, Melrose, Milton,
  Winthrop are almost empty; Dorchester, Roxbury, Mattapan, Hyde Park, Roslindale, West Roxbury, Brighton are thin.

## 2. Sources and terms

| Source | Use | Licence / terms | Stored? |
|---|---|---|---|
| OpenStreetMap (Overpass) | venue facts, hours | ODbL 1.0, attribute "© OpenStreetMap contributors" | yes |
| Overture Maps Places (2026-11-18.0) | venue facts, closed status, confidence | CDLA-Permissive-2.0 (Meta/Microsoft/Foursquare contributions), attribute "© Overture Maps Foundation" | yes |
| City of Boston Active Food Establishment Licences | corroboration only | ODC-PDDL (public domain) | match flag only |
| Google Places API (New) | place ID match; live photos at render time | Google Maps Platform ToS 3.2.3 + Places policies | **place ID only** |
| Foursquare OS Places | optional future source | Apache-2.0, now needs a free Places Portal account/token | not used yet |
| Cambridge open data | optional future corroboration | public | not used yet |
| Yelp Fusion | **not used** | display-only, no storage beyond 24 h, attribution | no |
| OpenTable / Resy / Beli / Yelp pages | **not used, never scraped** | ToS prohibit scraping | no |

### Google Places: what may and may not be stored
* **Place IDs may be stored indefinitely** (caching exemption). We store `google_place_id` and when it was checked.
* Latitude/longitude from Places may be cached for **30 days only**; Places coordinates must not be used for
  point-in-polygon analysis. We therefore take coordinates and neighbourhoods from open data only.
* Names, addresses, ratings, review counts, hours, phone, website, price level and **photo resource names must not be
  stored** (they expire anyway). None are written by this pipeline. The optional Pro verification response is used in
  memory to confirm a match and is discarded.
* Photos must be fetched through the API at display time and shown with the author attribution and a link to the
  photo on Google Maps (thumbnails may omit it if a larger attributed view is one tap away — the venue page).
* Places content shown without a Google map needs the Google Maps attribution. Note: Google's policy also says Places
  results displayed *on a map* should be on a Google Map. Our Leaflet/OSM map preview cards show Google photo
  thumbnails; to be strictly compliant, either drop the thumbnail from map preview cards or move maps to Google tiles.
  This is a product decision for Andrew; it is flagged, not changed.
* The existing `/api/photo` proxy keeps a 12-hour in-memory map of place ID → current photo name to avoid a lookup per
  request. It is not persisted, but it is a cache of Google content; set `FRESH_TTL_MS` lower or remove it if counsel prefers.

### Compliant photo design (implemented)
* Venue stores only `google_place_id` + `photo_source = 'google_live'`.
* Card/map thumbnail URL: `/api/photo?name=places/<place_id>/photos/latest&w=600`. The proxy resolves the current
  first photo with Place Details **IDs Only** (`fields=photos` — no charge) and streams the media
  (Place Details Photos SKU, $7 / 1,000 after 1,000 free per month). Key stays server-side.
* Venue page shows "Photo: <author> · Google Maps · View on Google Maps" from `/api/photo/attribution?place=<id>`
  (same free IDs-Only call; nothing stored).
* Owner-uploaded and SceneLink-community photos go to Cloudinary (`CLOUDINARY_URL`, preset `scenelink_signed`) and are
  ours to store under the site terms. Prefer them over Google photos where present.
* Venue pages show "Venue data: © OpenStreetMap contributors · © Overture Maps Foundation" from `data_attribution`.

## 3. Pipeline

* `src/services/venue-expansion.js` — normalisers (OSM, Overture, Boston licences), category mapping to SceneLink
  types, town + Boston-neighbourhood assignment (Census TIGER towns, Analyze Boston BPDA neighbourhoods; polygons in
  `data/venue-expansion/greater-boston-areas.json`), cross-source dedupe (source id, place ID, name similarity + distance,
  phone, website host), quality gate, idempotent upsert, Google IDs-only client, budget cap, rate limiter, estimator.
* `src/operations/venue-expansion.cjs` — operator CLI (`plan`, `plan --dry-run`, `apply`), resumable in 100-venue
  transactions, every Google call charged against `--max-requests` / `--max-usd` **before** it is made.
* `src/operations/fetch-overture-places.py` — refreshes the Overture snapshot (anonymous S3, needs `pyarrow`).
* `data/venue-expansion/overture-2026-11-18.0-greater-boston.ndjson` — the reviewed Overture extract (10,308 food &
  drink places inside the 22 towns, stored fields only).
* Migration `029_venue_expansion.sql` — `venues.source_id` (+ unique `(source, source_id)`), `photo_source`,
  `data_attribution`, `google_place_id_checked_at`, `venue_source_links`, `venue_expansion_runs`,
  `venue_google_candidates` (place IDs only), lat/lng and lower(name) trigram indexes.

Quality gate: reject closed (any source), outside the 22 towns, chains (fast-food/coffee chains; `--include-chains` to
keep), quick-bite listings with no details. Publish when ≥2 open sources agree, or a Boston active licence matches, or
an Overture record has confidence ≥ 0.8 plus website/phone, or an OSM record has an address plus website/phone/hours.
Single-source nightclubs/music/lounges and business-entity names (Inc, LLC, Development…) go to the review queue.
Existing venues: sources are linked and only NULL address/phone/website/hours/cuisine are filled; curated values are
never overwritten. Ratings, review counts and price levels are left NULL — never invented.

## 4. Dry-run result (local Postgres, production venue list loaded from the public API)

* Inputs: 8,217 OSM, 10,308 Overture (14,408 before category filter), 3,157 active Boston licences.
* 11,280 distinct places after dedupe; 1,403 matched existing venues; 623 rejected as closed; 1,091 chains.
* **5,384 new public venues** → **7,013 public venues** after the run. 2,240 more in a review queue.
* New by type: restaurant 3,944 · cafe 455 · bakery 336 · dessert 233 · bar 199 · pub 108 · cocktail bar 52 ·
  brewery 25 · wine bar 18 · nightclub 8 · music 7 · lounge 2 · entertainment 2 (nightlife mostly sits in review:
  102 nightclubs, 178 music venues, 70 lounges).
* New by city: Boston 2,897 · Cambridge 479 · Quincy 285 · Newton 261 · Somerville 248 · Brookline 210 · Waltham 206 ·
  Malden 172 · Everett 163 · Revere 140 · Medford 124 · Braintree 119 · Watertown 109 · Chelsea 98 · Dedham 91 ·
  Arlington 86 · Lexington 73 · Needham 66 · Melrose 60 · Belmont 51 · Winthrop 50 · Milton 26.
* New-venue field coverage: address 99%, website 92%, phone 91%, hours 13% (open data rarely has hours; Google hours
  cannot be stored).
* Idempotency: a second run inserted 0 and updated 0. A run stopped by the budget cap resumed with `--resume <run-id>`
  and finished with the same totals.
* Scale check with 7,013 venues (jit=off): venue list 0.29 s, explore 0.29 s, search 0.03–0.05 s, map viewport 0.36 s,
  full-city map 0.93 s (6,000 pins, 388 KB gzipped; clustered client-side, `venues_truncated` tells the UI to zoom).

## 5. Cost (Google list prices checked 2026-12-09)

| Item | Calls | List price | Expected bill |
|---|---|---|---|
| Match: Text Search Essentials IDs Only | ≤ 7,013 | $0 (unlimited free) | $0 |
| Verify: Place Details Pro (transient) | ≤ 7,013 | $17 / 1k → $119 | ≈ $34 after the 5,000 free/month (≈ $0 if split across two calendar months) |
| Optional grid discovery (IDs Only, 2,108 tiles × 5 types) | ≈ 17k | $0 | $0 |
| **One-time total** | ≈ 14k | ≤ $119 | **≈ $20–35** |
| Monthly refresh (new venues, IDs refresh) | ~150 Pro + ~600 IDs | ~$3 | $0 (free tier) |
| Photos (render time) | per photo view | $7 / 1k after 1k free | 10k views ≈ $63 · 50k ≈ $343 · 100k ≈ $693 / month |

Runtime: ≈ 47 min at 5 QPS for matching + verification, plus ~3 min for Overpass/Boston downloads and writes.

## 6. Production run (requires Andrew's approval)

Prerequisites: this branch is merged into the release and deployed (migration 029 runs on boot), and a current
Render Postgres backup/export exists. Then run a Render one-off job on `scenelink-api-prod`:

Public Overpass is not reachable from Render. The reviewed snapshots are already in the repo, so the job does not download them:

```
VENUE_EXPANSION_APPROVED=yes node src/operations/venue-expansion.cjs apply \
  --confirm-production venue-expansion-029 \
  --osm-file data/venue-expansion/osm-2026-12-09-greater-boston.json \
  --boston-file data/venue-expansion/boston-food-2026-12-09.csv \
  --overture-file data/venue-expansion/overture-2026-11-18.0-greater-boston.ndjson \
  --google-match --google-verify \
  --max-new 5600 --max-requests 14100 --max-usd 120 --qps 5
```

Migration 030 and server boot seed the curated neighborhood layer first. The apply path upserts that layer again before inserting venues, and each new venue gets `neighborhood_slug` from the point-in-polygon assignment. This command does not relabel existing venues. Review `node src/operations/neighborhoods-build.cjs backfill --dry-run` before any backfill.

The job prints the report JSON (counts per type/city, outcomes, Google calls and spend). If it stops at a cap it rolls
back the open batch and prints the run id; re-run with `--resume <run-id>` after approval. To publish without Google
(no photos for new venues, $0), omit `--google-match --google-verify --max-requests --max-usd`.
