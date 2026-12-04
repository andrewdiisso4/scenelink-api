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

## Scheduler-ready, review-only change queue (not installed)

The public-source links above are the automatic feed inputs: official pinned
Overture Azure byte ranges and the municipal CKAN active-license resource.
The new `scheduled_venue_refresh.py` wraps the same acquisition and replay
guards. It evaluates the operator-verified Boston boundary and checked-in
taxonomy; checks provider license, confidence, canonical street, explicit source
status and identity; and fingerprints source records plus matching active
permit identities. A permit is corroboration, not live opening proof.

    /trusted/venv/bin/python -I qa/tools/scheduled_venue_refresh.py \
      --release 2026-11-18.0 --boundary /private/reviewed-boston-boundary.geojson \
      --out /private/refresh/run-first

Initial run primes, adding no candidate records. This does not replace,
consume, or track the earlier **435 reviewed intake candidates**; keep their
existing digest-bound packet and reconciliation/readback as a separate lane.
Nothing in this job reads, updates or overwrites its approval artifact or DB.
Identical duplicate GERS rows collapse only after original-source hash
validation; conflicting records sharing a GERS ID stop the refresh. The private
source metadata records pre-normalization SHA-256 and counts. On further runs pass
`--previous-state /private/refresh/run-first/next-state.private.json`.
Use `--replay` for verified captures without external downloads.
Use `--known-identities` for a protected ledger JSON with exactly two keys:
`source_ids` contains public GERS IDs already reviewed/in use;
`identity_hashes` contains SHA-256 from canonical JSON of the normalized
`[name_key(name), address_key(address)]` pair (normalizers are in
`prepare-real-venues.py`). Keep this ledger private and refresh it after
reviewed inactive intake/publication changes. Matching known source IDs never
become new leads, probable same identity across IDs goes to duplicate review,
and missing IDs go to identity review instead of inferring closure. Public-name
fuzzy matching and live catalog completeness are not established by this
approximation. Exact and possible duplicate rows still require human review.

Queue and state files are owner-only, with public source IDs, hashes and
aggregate/boolean indicators, but no contact, customer, coordinates or raw
catalog fields. The hashes are not a guarantee of anonymization; do not publish
them. Only `summary.json` is suitable for wider sharing. Source copies are
discarded on success/failure. If changes exceed 250, the run refuses instead
of exhausting the queue or silently dropping changes; review and split the
batch before advancing. Do not hand this output to any importer. It is not an
intake, publication, activation, or external photo workflow.

For a persistent owner-controlled Linux scheduler, prepare mode-0700
state and mode-0600 ledger, then first run the reusable wrapper manually:

    /bin/bash --noprofile --norc /trusted/checked-out-default/qa/tools/run_owned_venue_refresh.sh \
      /trusted/venv/bin/python /trusted/checked-out-default 2026-11-18.0 \
      /private/refresh-state /private/reviewed-boston-boundary.geojson /private/identity-ledger.json

Weekly proposed schedule: `17 13 * * 1` (UTC). Run the same absolute command
only from a protected, reviewed default-branch checkout, never a pull request
head or fork. The wrapper avoids overlap with flock and only promotes private
state after the queue and full report have been written. Pin the reviewed release in
the scheduler; release discovery only notifies of newer candidates, and never
advances it. Operator owns retention: remove old run directories after review
according to the source policies; retain the latest comparison baseline. Do not
store the state or ledger in Git or a public job artifact. Ephemeral GitHub
runners without trusted private state cannot do this safely. A possible GitHub
alternative is a separately reviewed default-branch schedule protected by exact
repository/ref/event checks using a vetted private state backend; do not enable
PR workflows, secret-bearing pull_request_target, or wide write permissions.
No schedule is presently installed by this patch.

Offline CI:

    python3 -m unittest discover -s qa/tools -p 'test_*venue_refresh.py'
    python3 -m unittest discover -s qa/tools -p 'test_refresh_venue_sources.py'

This adds zero live venues. Before releasing queued records, use the separate
digest-bound inactive intake and authorized public publication, with live
source/identity checks and deliberate approval.
