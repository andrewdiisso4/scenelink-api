# Integrated consumer, owner and media candidate

This product candidate combines exact PR71 `2e62304154cde04be5ddcd5e96ce291e1fc3ddbd`
with the separately reviewed media contribution PR75
`fec84759fb69112c43aaf0b3cd20c1f5b4e27881`. It preserves the stronger saved-copy
and new-account browser coverage from PR72
`62ed55c4dd331e0051378d358e8ca32742e97b77`. It includes no QA74 wrapper changes,
venue-publication operator, production migration, provider activation or deployment.
Existing hosted acceptance on QA74 remains a separate activity and source.

## Composition

- Preserve real account-backed Explore saves, private shortlists, saved-itinerary
  copies, mobile Save clearance and the Concierge focus correction from PR71.
- Preserve PR71's owner-row locking and explicit displayed-location contract for
  photo/promotion changes. The generated owner-controller cache key still includes
  the content hash of `sl-business-app.js`; it is not reduced to a shared tag.
- Add PR75's durable upload intent, immutable provider receipt, atomic attachment,
  deletion obligations, fenced cleanup worker and pending/manual deletion status.
  The media implementation files remain byte-identical to the reviewed PR75 source.
- Issue one integrated frontend revision, `connected-20261129-integrated-media`.
  Regenerate named bundles, execution references, service worker, version metadata
  and the complete 476-file asset manifest from the combined canonical sources.
  The reproducible generation input is `SOURCE_DATE_EPOCH=1795989600`.

The 40 merge conflicts were confined to generated assets, the finalizer and cache
assertions. Application runtime changes did not conflict. Core/owner application
files were checked against PR71, and media backend/operator/migration files were
checked against PR75 after composition.

## Database and provider boundaries

The paired API must install required migration020 before serving this frontend.
Migration022 remains **optional, explicit and excluded from normal startup**.
Version metadata retains `required_migration:020_saved_itinerary_rooms.sql`, adds
`optional_media_migration:022_durable_media_cleanup.sql`, and records
`media_uploads_enabled_by_default:false`.

Both media rollout flags remain disabled by default. Neither source composition
nor the presence of provider credentials enables uploads, starts a worker or
proves provider cleanup. Follow `docs/media-cleanup-operations.md` before any
separate media rollout. Real upload/lookup/destruction, moderation, monitored
worker operation, historical ownership, cache propagation and backup retention
remain operational gates. Apple revocation remains separate.

## Browser coverage retained

The combined harness has 13 stages and records 45 source-file hashes. It retains
all five mobile Save observations and their 13 hit points each, both owner source
contracts, the main directory-shortlist collaboration flow, and fresh signup
followed by logout, same-credential login and reload.

The saved-itinerary stage checks the real rendered preview, two unique eligible
venues, exclusion of an unavailable stop, no copied notes/time/people, no write
from preview, exact source-row preservation, one created room/receipt, reload and
reopen without another POST, and server/UI denial to a historical member. Only
after those checks does it explicitly invite that friend, require acceptance and
persist a vote. Inviting/voting must still preserve the original source snapshot.

This restores the union of prior coverage; it does not treat either earlier
branch's passing browser run as acceptance of this combined artifact.

## Local verification

Executed on the combined working tree with Node24.22.3 and native PostgreSQL18.3:

| Check | Result |
| --- | --- |
| Backend `node --test --test-concurrency=2 qa/*.test.cjs qa/*.test.mjs` | 358 passed, zero failed, one existing optional whole-database isolation guard skipped; 359 total |
| Frontend `npm test --prefix web` | 889 passed, zero failed/skipped |
| Canonical social `npm run test:social --prefix web` | 40 passed |
| Native API `qa/connected-launch-integration.cjs` | 115 real loopback HTTP/PostgreSQL groups passed, including private planning, owner changes and account lifecycle |
| Native media `qa/media-cleanup-native.cjs` | 22 passed, zero failed/skipped; zero external requests; injected provider fixtures only |
| Syntax and whitespace | `npm run check`, final browser-harness `node --check`, and `git diff --check` passed |
| Generated assets | All 476 manifest hashes matched; content-derived owner cache key and required020/optional022 metadata verified |

Backend/frontend package and lockfile bytes matched the existing dependency
installation used for the local run. Native runs created fresh isolated loopback
clusters and stopped/removed them afterward. No existing database or real provider
was used. The original PR75 validation document and source manifest remain
historical evidence for PR75, not a new integration manifest.

The final browser harness passed syntax/manual review but has not executed locally:
this workspace has no Playwright installation or usable Chromium binary. The
exact published combined commit must pass all 11 connected-release jobs, including
the native media matrix and regenerated browser receipt/artifact. Hosted consumer,
owner, provider, inbox and physical-device acceptance remain separate evidence.
