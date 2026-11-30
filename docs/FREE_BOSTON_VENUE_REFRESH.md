# Repeatable free Boston venue review feed

Use Overture Maps Places as the bulk source for restaurants, bars, cafés and
nightlife, and Analyze Boston's Active Food Establishment Licenses as supporting
evidence for matching a business to an address. This does not use Google Places,
paid API calls, or production credentials. Overture is a public release feed
rather than a live business-hours API. Boston's dataset does not cover every
venue and an active permit does not prove that a venue is open to the public.

Sources: [Overture Places](https://docs.overturemaps.org/guides/places/),
[attribution](https://docs.overturemaps.org/attribution/),
[official Python client](https://docs.overturemaps.org/getting-data/overturemaps-py/),
and [Analyze Boston](https://data.boston.gov/dataset/active-food-establishment-licenses).
Do not use the public OpenStreetMap Nominatim server for neighborhood-scale POI
downloads. Review source-specific attribution and license changes each release.

## Run in a review-only workspace

With the official Overture client installed in an isolated environment and the
official STAC/S3 and Boston datastore endpoints reachable:

    python3 qa/tools/refresh-venue-sources.py --release 2026-11-18.0 \
      --cli /trusted/venv/bin/overturemaps --out /private/new-review-directory

If AWS S3 is unavailable, explicitly select Overture's official Azure mirror.
Use an isolated environment with the versions checked in
`qa/tools/requirements-venue-mirror.txt`. This needs no Azure account or key.

    /trusted/venv/bin/python qa/tools/refresh-venue-sources.py --release 2026-11-18.0 \
      --azure --out /private/new-review-directory

The Azure path looks up the official, release-pinned STAC index and only reads
bounded byte ranges of the intersecting Parquet row groups. It rejects redirects,
changed object versions, invalid ranges, oversized data and partial responses.
The manifest records the index hash, exact object URLs and ETags. Replay retains
the original acquisition time and source provenance.

Set the release explicitly; never silently use a newer release after a failure.
The fixed bounding box is a coarse source filter, not the Boston city boundary.
The refresh neither imports nor publishes rows. City metadata is checked before and
after pagination; the data must come from the same official resource and only the
business columns are retained. Overture coordinates, regional scope, UUIDs and
extract size are checked. Each completed acquisition writes hashed manifests;
a failure removes the incomplete snapshot.

Offline mode uses the same checks with exact captured source hashes:

    python3 qa/tools/refresh-venue-sources.py --release 2026-11-18.0 \
      --replay /private/captured-sources --out /private/new-review-directory

The resulting extract and its two metadata files are compatible with
`qa/tools/prepare-real-venues.py`. Use a fresh catalog identity export, reviewed
taxonomy and municipal boundary, inherited hold registry, current license/notice
evidence, and explicitly selected candidate IDs as that tool requires. Then
review possible duplicates, ambiguous locations, non-public uses and closure
signals. Small approved packets go through the existing digest-bound inactive
intake, then separately through the audited publication gate. Neither this
script nor its manifests can publish. No photos, ratings, live hours, events,
availability, or reservations are established by either feed.

## Validation on November 29 Eastern

- Six focused guards passed.
- Exact preserved Overture snapshot: 127,405 unique regional source features;
  exact City snapshot: 3,355 business-only permit rows.
- The existing preparer accepted the new snapshot output and staged 455
  candidate rows for review; 13 selected records were held. These are not
  additional public listings. The replay used the captured catalog, not a fresh
  live catalog.
- A fresh City fetch completed its source/pagination verification. The end-to-end
  live refresh stopped because this runner could not resolve Overture's official
  S3 hostname. It removed the unfinished snapshot. No live scheduled refresh,
  storage change, publication or production database change is implied.

## Check the next release without changing the pinned input

    python3 qa/tools/overture_release_review.py discover --pinned 2026-11-18.0

Discovery checks the official STAC catalog, not a planned date or a guessed
future URL. It does not select, download or promote the next release. The
[published schedule and retention policy](https://docs.overturemaps.org/release-calendar/)
describe quarterly breaking-change windows and a maximum 60-day upstream
snapshot window. Recheck schema, regional scope, field mapping and licenses before
advancing the explicit pin. Compare before the previous release ages out; do not
accumulate raw snapshots indefinitely.

    python3 qa/tools/overture_release_review.py compare \
      --before /private/pinned-capture --after /private/new-capture \
      --selection /private/reviewed-gers-ids.json \
      --known-ids /private/verified-ledger-gers-ids.json

Both optional ledger input and required selection are plain JSON arrays of exact
GERS IDs; ledger IDs must be a subset of selection. The report identifies field,
source-attribution or confidence changes from the two verified full snapshots.
It returns change labels, not raw source or contact values. Missing source IDs
go to identity review and do not imply a venue is closed. A resurfacing ID that
still exists in SceneLink's source ledger must not be treated as a fresh insert.
Use the [Overture changelog](https://docs.overturemaps.org/gers/changelog/) to
prioritize large lists, not as the authority for provenance or confidence.
