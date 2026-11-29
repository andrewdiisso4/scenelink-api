# Real discovery actions — November 29, 2026

## Source and concrete defect

This contribution starts from exact [PR66](https://github.com/andrewdiisso4/scenelink-api/pull/66), `d74aaf6852825a745c40c69ff1a0f34d27c47f4f`. The production source remains `13b27539764f42736e4cdd5f40bdf9d9d3026302`; the isolated QA source is PR67 `b1abb6990bd866b5f8cb30d66b38fc1dde10db03`. This document does not record a deployment or live account write.

The Explore list-card heart lacked the canonical action attributes. A legacy capture handler in `product-evolution.js` intercepted it, opened invented lists such as “Date Night Spots,” and displayed success without authentication or an API write. A delayed helper in `production-pass.js` could add another Save button with the same fake path. The renderer also read a browser-only saved-venue key; stale data could misrepresent saved state, and malformed JSON could interrupt rendering.

The defect was reproduced against both the PR66 and exact production HTML/script composition using isolated synthetic responses. No production account was mutated. This distinguishes a reachable product defect from the deliberately fictional fixtures used for safe testing.

## Implemented correction

- Explore list and selected-map-card saves use the existing `SLVenueActions` contract, authenticated favorites API, and server readback.
- A guest is asked to sign in. A successful write alone does not display confirmed success: the current favorites must be read back.
- A failed readback remains an error. Retry reconciles the same intended choice rather than creating a second write or toggling it accidentally.
- Reload, removal, account changes, and map/list rendering use account-backed state. Old browser-only markers are neither imported nor treated as saved records.
- The legacy simulation file remains as an inert compatibility asset for old HTML references. Other production-pass presentation behavior is preserved, and delayed helpers cannot install a second fake Save handler.
- Native mobile acceptance also exposed a visible heart whose tap could be intercepted: the bounded flex list shrank its card grid and clipped controls. The list's header, nearby controls and card grid now retain their natural height within the existing scroller. Acceptance uses ordinary clicks and records the failing guest page and hit-test geometry if the problem returns.
- Shared assets use revision `connected-20261129-real-saves`, generated with `SOURCE_DATE_EPOCH=1795982433`.

This change adds no API endpoint, schema migration, email send, provider activation, or venue publication.

## Verification

The new full-route regression executes all local scripts referenced by the actual Explore page, including delayed visual helpers. It covers guest authentication, malformed/stale local markers, write/readback ordering, failed readback and retry, reload, removal, sign-out, and map/list synchronization. These tests use explicitly fictional responses.

Native Chromium acceptance adds a real API/PostgreSQL stage: guest Save opens sign-in without a write; a signed-in member saves a venue; one favorites row persists; a full reload restores its state; explicit removal deletes the row. The browser receipt includes the changed script hashes and a mobile saved-state screenshot. External providers remain disabled in this isolated test.

The pull request records the final exact source commit, tree, CI run, counts, receipt, and screenshots. A prior branch's green checks do not certify this change.

## Current real-data and provider observations

Read-only public requests on November 29 at approximately 19:53 UTC returned:

| Endpoint | Observed result |
| --- | --- |
| [Production health](https://scenelink.app/api/health) | Production environment, database connected, 1,710 total venue rows |
| [Public venue directory](https://scenelink.app/api/venues?limit=1) | 1,622 public entries; `selection_basis: catalog_not_live_availability` |
| [Current events](https://scenelink.app/api/events?limit=1) | Zero public events |
| [Media capability](https://scenelink.app/api/media/capability) | Uploads disabled, provider null |
| [Frontend release marker](https://scenelink.app/version.json) | `connected-20261128-owner-integrity`; migration 019 contract |

Bounded reads of the documented production database were consistent with these counts: 1,710 venues, 1,630 active flags, 1,622 active/not-closed, and zero audited intake batches/source-ledger rows. Among active flags, 387 addresses are missing, 49 rows need manual review, and none has structured hours. All 63 stored events are manual, unreviewed, and dated April–May 2026; none is current. Stored Google photo references exist for 756 active rows, while 874 have no primary photo reference. References alone do not prove rendering, association, attribution or reuse permission. These are aggregate observations, not a claim that every listing is verified.

The reviewed-publication operator and three-venue proposal are a separate branch, `assist/reviewed-venue-publication-20261129`, based on PR65. That work must not be folded into this fix or described as live before an exact target-bound intake/publication execution and readback.

## Release boundary

Existing QA67 contains the saved-itinerary copy and its private QA wrapper; it does not contain this change or PR66. Preserve its restricted environment. No QA-only adapter belongs in production.

Real welcome/verification/recovery inbox delivery, Google/Apple acceptance, provider-backed uploads and cleanup, and a frozen candidate's hosted two-account acceptance remain separate gates. Current provider flags, isolated fixtures and successful route tests do not establish those outcomes. Production promotion and real venue publication are not claimed here.
