# Real discovery, venue pages and launch integration

## Purpose and source

This change completes the requested source implementation for real venue search, full venue pages, photos, reviews, event RSVPs and consistent business/AI navigation. It builds on the social and account candidate at `8998384fc1ab465504528501c4ad8a86778f9a94` (PR #88), whose exact tree passed all fourteen release jobs. The existing interactive candidate and Veylo's PR #84 composition remain in its ancestry.

The user authorized launch assistance and subsequently required real venues and accounts, removal of the temporary preview, real AI search, full venue pages, community reviews, removal of the Netlify badge, and corrected footer/business navigation. Automated tests continue to use disposable, clearly identified fixtures. They are not a public product preview or evidence of real-provider acceptance.

The local temporary Sites preview was stopped and its browser tabs were closed. The existing private acceptance environment retains its gate, provider fences and truthful fixture disclosure.

## Production baseline observed December 3, 2026, Eastern

The production API and frontend still reported source `13b27539764f42736e4cdd5f40bdf9d9d3026302` when this work began. A fresh read of `main` confirmed the same source. The chosen candidate is a descendant of that commit.

Read-only production catalog queries returned 1,730 total venues: 1,637 active and 93 inactive. The `saved-itinerary-rooms-2026-11-29` schema marker and `saved_itinerary_room_copies` table were absent. Migration 020 is selected by the candidate's normal startup migration list. Optional media and Apple lifecycle tables remain absent; their migrations and providers are not enabled by this source change.

The live Explore map loaded real OpenStreetMap tiles. Searching Atlantic Fish returned its real public record and matching pin. Its stored Google photo reference returned 404. Existing production credentials include OpenAI, Google Places and SMTP configuration; credential presence is not a delivery or provider-operation result. The production media capability was disabled.

### Reviewed venue publication and fresh public readback

The original twenty-record inactive intake and bounded three-venue publication are complete. The [dated PR #78 operation receipt](https://github.com/andrewdiisso4/scenelink-api/blob/06d26b2d482cab2156c3437de65890445a5ff7b5/qa/PUBLICATION_OPERATION_20261130.md) records recovery reconciliation, deliberate migration 021, the exact fresh preview/apply and six public readbacks for Comfort Kitchen, Antico Forno and The Square Root. Its final dated execution record supersedes older preparation-time statements. Do not rerun those completed mutations.

Later reviewed receipts published Lenox Sophia, Green Haus Cafe, Irish Village and Charlie's Pizza & Cafe. Read-only reconciliation records seven active and thirteen inactive venues in that original batch. At December 3, **10:56:26–10:56:30 p.m. Eastern** (December 4, **03:56:26–03:56:30 UTC**), all eight public HTTPS detail/list checks for those later four passed. Each list returned exactly one expected persisted UUID. Detail and list responses matched the stored name, address, website and field provenance, with `reviewed_fields` exactly `address`, `name`, `website` and manual-review flags cleared.

The responses preserved truthful unknowns: hours, phone, prices, ratings, review counts and open-now were null; no real photo or reservation confirmation was claimed; booking remained unavailable. This verifies live publication and field scope, not fresh operating-hours, photo-provider or booking acceptance. The exact URLs, timestamps, IDs and observed response fields are retained in [the current public readback receipt](evidence/reviewed-venue-readback-20261203.json). No new import, activation or publication occurred during these checks.

The separate 435 preliminary candidates and recurring-refresh scheduler remain a later review/operation lane. PR #85 does not install a running schedule or establish an applied 435-row packet. Preserve its complete eleven-file dependency contribution and require source-specific offline tests plus a protected-host online acquisition receipt before enabling that optional schedule.

The exact PR #85 head `624c600f9566a37081e57dec38369fca3a5b0ea3`, tree `ae17948377de2406dec9abdb422c3bb76ab30f6c`, passed **44/44 offline Python checks** on December 3: twelve scheduler, four Azure mirror, five release-review, seven source-refresh and sixteen preparer tests. All eleven operator paths stayed hash-identical in the detached checkout. The isolated process denied network, database and child-process operations; none was attempted. The [source-hash and test receipt](evidence/pr85-offline-624c600-20261203.json) records this local result. The earlier generic connected-release CI did not run the four new operator modules; a live acquisition and installed monitored schedule remain unaccepted.

### Netlify badge: completed live configuration change

The production page contained the edge-injected `/.netlify/scripts/hud?variant=public` script and `nl-badge-frame`. There was no matching source-code footer to remove. After the user selected Google sign-in, the project setting **Show the badge on this project** was switched off and saved on the existing SceneLink Netlify project. The settings readback said **The badge is not shown on this project**. A refreshed production page had neither the badge iframe nor the injected script. This did not publish a different source or change the hosting plan.

### Business access: verified existing route and restored navigation

The production `/business` page and its Business Login form remained available. The standard consumer navigation omitted an easy business entry. This candidate restores Business login links to `/business#business-access` and implements that fragment as an entry to the existing owner sign-in form. It also repairs footer list markup, removes Careers and Press & Media navigation, removes Beta from the Plan Builder label, and aligns AI venue-search links on `/explore?ai=1`.

## Implemented behavior

### Real AI venue search

Explore's simulated filter helper is replaced by explicit, server-side model requests. The request uses the existing server credential and requires `VENUE_AI_SEARCH_ENABLED=true`; it stays off by default and is fenced out of isolated acceptance environments, including databases with an acceptance marker.

The first bounded OpenAI Responses request interprets a natural-language query into a strict schema drawn from the current eligible catalog. Parameterized SQL applies manual filters and interpreted constraints. The second bounded request ranks only the selected candidate IDs. The server rereads selected records after model completion, so the response contains current public venue data, not model-authored names, photos, addresses, ratings or booking claims.

Unsupported requests produce a clarification state. Provider errors produce an unavailable state and an ordinary directory-search continuation. Neither path is presented as a successful AI answer. Search context contains only the prior interpreted public preferences and bounded excluded venue IDs; it does not transmit account profiles, messages or private lists.

The route has per-client, per-account and per-process request limits, a four-request concurrency bound, two provider calls without retries, output/input byte limits and a request deadline. Per-process limits must be revisited before scaling beyond the current single production instance.

### Map and search consistency

Directory map data is paginated independently of the first 100 list rows, with a bounded 2,000-record map limit, progress/partial/error states and explicit retry. AI pins and cards use the same validated ranked result set. Selected map venues outside the current list batch remain selectable without corrupting list pagination.

Map tile failures and venue-source failures have separate states. Retained marker identities preserve keyboard focus. Switching query, filters, account or page invalidates obsolete AI and directory responses. A pending directory debounce cannot overwrite a newly started AI search. Provider photo references and stock-image sources are not used as uncredited OpenStreetMap-card photos.

### Full venue pages and real photos

`/venue?venue=<UUID>` is the shareable full venue route, with an explicit hosting rewrite. Explore cards and map-selected detail links reach that route. The page contains venue information, source-aware ratings, external reservation links, personal saves/list/planning actions, upcoming reviewed events and community reviews. The old shared detail overlay remains compatible and links to the full page.

`/api/venues/:id/photos` obtains fresh Place Details and photo media for each request. Stored photo names supply only a place-ID lookup hint. The provider's current place ID, name, street, city and state must match the venue before a photo is returned. Current author attributions and source links are displayed with the photo. Expired references, missing photos, identity mismatches and untrusted media destinations fail without borrowing another venue's image.

Photos appear on a map-free venue page or `/venue-photos?venue=<UUID>`. The viewer does not persist provider references or media URLs. It clears image and credits on load failure, account-independent navigation and teardown. A shrinking provider gallery resets the retry to the first current image. Network and body-read deadlines remain bounded even if a transport ignores cancellation.

Provider availability in a venue record means that a connection is configured and can be requested; the actual image becomes visible only after a successful fresh response and image load. No claim is made that every catalog venue has photos.

### Reviews and account ownership

Signed-in, verified users can submit ratings and review text through the existing persisted review API. Keyboard-accessible radio controls replace the old pointer-only stars. The frontend retains one client-generated review ID and frozen payload across an uncertain response, and validates the exact persisted receipt before reporting success.

The server rechecks the author's current session, activity and verified email under the account lock before writing. An exact retry returns the committed receipt; another payload or author cannot reuse the same ID or obtain another author's record. A venue lock preserves the existing aggregate update integrity. This uses existing schema and preserves older clients and multiple authored reviews.

The matching venue's review list refreshes after a confirmed submission. Reviews remain subject to the canonical privacy, blocking, suspension and hidden-content rules. Account changes and browser history restoration cannot revive an earlier account's review data, drafts or Save success state. Community review ratings remain distinct from separately attributed Google ratings.

#### PR #89 review reconciliation

Concurrent [PR #89](https://github.com/andrewdiisso4/scenelink-api/pull/89), exact head `a22321d6d1652a0db3d9cb29f3f08b92b49ee057`, was compared with the initially published PR90 source `c53cded212f4f04c2973d2b6971fdde63722de04`. PR89 contains runtime/test commit `ede56844a66dded6ab20304cc06a91c7c5869b8d` and a checksum refresh, both above the same PR88 base `8998384fc1ab465504528501c4ad8a86778f9a94`.

The reconciliation preserves PR89's matching-visible-venue refresh, latest-read ordering, duplicate-submit protection when changing ratings, and protection for a different venue's draft. It also carries forward the additional behavior identified in comparison: an exact persisted receipt can refresh its own still-visible venue after its original dialog closes or is replaced. The original account token, account ID and account-session generation must still match. A stale account, mismatched receipt or unconfirmed response cannot emit that refresh.

Only the currently owned submission attempt can close a dialog, show a success toast or update its controls. A late receipt leaves a replacement draft and its scroll lock untouched. Original and retry responses share one client ID, and a per-dialog receipt set emits at most one refresh for that review even when responses arrive in either order. The existing keyboard controls, exact receipt validation and server idempotency remain the integrated contract.

Targeted post-reconciliation verification passed 29 review-modal checks; the combined review, report, venue-detail, full-page and photo suites passed 90 checks. The backend review-integrity and fixture-policy suites passed 18 checks. The added integration cases execute the actual API client, review modal and venue-detail controller with held fictional responses, covering an older successful or failed read, a closed/replaced same-account draft, a different visible venue and both retry-response orders. Independent read-only review found no blocking ownership issue. These results do not establish live review/provider acceptance. After regeneration, the complete composed frontend suite passed **1,239/1,239**. Fresh exact-source native CI remains required.

### User-upload moderation and cleanup

A launch review found that the canonical Cloudinary adapter reported missing or empty moderation as `not_reported` but nevertheless treated it as approved. Once an operator enabled uploads, that could attach an image without an explicit moderation approval. The adapter now approves only a valid, nonempty set of explicitly approved moderation results. Ownership verification still succeeds for an otherwise valid unapproved upload, preserving the immutable asset ID needed for durable cleanup.

Real HTTP/JWT/SQL regressions cover missing, empty, pending, rejected, unknown and partly approved outcomes for both avatar and post images. Each returns HTTP 202 with cleanup pending, without an asset URL, media attachment, avatar change or profile-revision change. Missing/empty outcomes also exercise a failed deletion, durable retry and completed cleanup of the exact immutable asset. A later explicitly approved upload remains attached when the earlier unreported upload is removed. The focused adapter, attachment, provider-acceptance and cleanup-operator suites passed **68/68** with injected provider replies.

This correction does not enable uploads or establish real provider acceptance. The current hosted route queues removal of an initially unapproved upload; it does not later promote asynchronous moderation results. Actual preset registration, approved/rejected/pending behavior, delivery restrictions and monitored cleanup must be accepted before enabling uploads. See the [media operation runbook](../docs/media-cleanup-operations.md). No migration, provider configuration, rollout flag, worker schedule or existing asset is changed.

### Venue events, RSVP and reservations

The venue page reads paginated upcoming events from the existing reviewed-source route. Going, Interested, public/private audience and RSVP removal use the real account-backed endpoints. Success requires a matching acknowledgement and fresh event readback. An uncertain write offers a read-only status check before another write.

SceneLink RSVP records attendance interest. A reservation or ticket link opens the listed external provider, where the user chooses a date/party size and obtains confirmation. This change does not add provider inventory or claim that a save, plan or RSVP confirms a booking.

## Verification

The final frontend manifest, exact-source CI result and release readbacks are recorded in the release PR once the source is frozen. The following pre-publication aggregate results belong to the initial PR90 source, before the separately recorded PR89 reconciliation:

- Backend regression aggregate: 450 passed, zero failed, one existing native-only skip.
- Full frontend regression: 1,229 passed, zero failed. Canonical social contract: 40 passed. Syntax and whitespace checks passed.
- The CI browser job clears historical generated screenshots and JSON before runtime setup, so an early failure cannot upload an earlier success receipt under the new source identity.
- Real AI route/service and adjacent boundaries: 32 checks passed, using actual Express, JWT and SQL with injected model responses.
- Google photo/rating service and HTTP boundaries: 24 checks passed, using injected provider responses.
- Full venue, photo, review, event and account-switch DOM tests execute the shipped controllers and real markup, including stale replies, safe retries, private data clearing and keyboard controls.
- A fifteenth native account-browser stage now exercises a full venue page, keyboard rating, review POST receipt, PostgreSQL readback, reload and 320/390/820px layouts. Native lock-contention and the composed browser run remain required before accepting this source.
- No live provider response, screenshot from an emulated viewport, or synthetic fixture is substituted for physical-device or configured-origin acceptance.

The connected inbox contained historical plain delivery-test messages from November 8. The targeted search found no matching current welcome, verification or recovery message. Those historical receipts do not establish token links, replay behavior, session consequences or delivery from the chosen release.

### Initial native CI infrastructure result

Run `47260365120` on initial PR #90 passed thirteen jobs. The account-browser job stopped in the system-package installation step when slow Ubuntu 26.04 mirror downloads exceeded its five-minute setup limit; no browser journey ran. Its early evidence cleanup left only the README for artifact upload, with no historical success receipt. The composed candidate pins the browser job to the supported Ubuntu 24.04 runner and allows ten bounded minutes for setup while retaining the twenty-minute job limit, pinned Playwright runtime and every acceptance assertion. A new complete fourteen-job pass is still required.

The next product and matching QA compositions each passed all fifteen native account/social/full-venue stages, including the new keyboard review and PostgreSQL readback. The strengthened discovery check then exposed an actual initialization race: the early deferred assistant script opened its deep link while the document was interactive, before the later auth bundle installed guest generation zero. Its already-started capability reply was correctly rejected under the changed generation, but left the dialog blank and submission enabled. The diagnostic verified a real HTTP 200 with the exact disabled fixture payload before identifying that UI mismatch.

The assistant now waits for DOMContentLoaded (or a late-load fallback) before opening the deep link and shows a checking state with submission disabled. Only initial auth installation with the same token and no prior AI request/history can start a fresh capability GET owned by the new generation; it does not consume the discarded response. Real account changes, same-token revocation, A-to-B-to-A and storage clearing retain their resets and strict POST ownership. Seven added regressions use the actual auth core and deferred initialization order, including held response bodies, failed checks and superseded rechecks. The focused assistant suite passes 29/29. Independent review and six additional real-controller probes found no blocking ownership issue. After regeneration, the full frontend suite passed **1,246/1,246**, and all 489 generated asset hashes matched. Navigation, exact availability status, zero automatic submissions, focus and geometry assertions remain in the native gate; full exact-source CI is still required.

### Full CI baseline after browser corrections

Product source `233e2b0d6e686193cd9c97165367e25b42d64e0b` passed all fourteen jobs in [run 47265813779](https://github.com/andrewdiisso4/scenelink-api/actions/runs/47265813779). Matching private QA source `61c1c0b5124b4c535b937b253fbb71fed55a8f7e` passed all fourteen jobs in [run 47265901064](https://github.com/andrewdiisso4/scenelink-api/actions/runs/47265901064). The full account, discovery and interactive browser journeys passed. The second-session revocation test now completes real auth revalidation and its existing exact old-token HTTP 401 receipt before the explicit reload, preserving every revocation, database-count and fresh-sign-in assertion.

These results establish the corrected AI initialization and browser sequence on those exact sources. The subsequent moderation correction above requires a new full fourteen-job pass on both final product and QA compositions before hosted deployment. The final PR receipts bind those runs to their actual checkout trees.

## Paired rollout and outstanding launch evidence

The core rollout must accept one exact source, deploy its backend first, verify startup/health and the saved-itinerary schema, then publish the matching frontend artifact and verify version/cache/readback. Optional migrations 022/023 remain separate; do not use `RUN_ALL_SQL_MIGRATIONS=true` as a shortcut. Preserve the existing reviewed venue publication and intake receipts.

Veylo's refreshed operator branch was observed at `624c600f9566a37081e57dec38369fca3a5b0ea3` in PR #85. Its five-file scheduler increment depends on an eleven-file cumulative operator contribution, including the Overture release/mirror and source-refresh helpers. None of those eleven paths overlap this product release. Preserve that complete dependency lineage and its Python checks when accepting the separate operator workflow; this UI/API release does not install the scheduler or publish additional venue records.

| Observation | Evidence still needed beyond source/CI |
| --- | --- |
| Hosted consumer and collaboration journeys | Run the chosen source through the existing gated hosted acceptance journeys and record exact source/readback. |
| Production AI and Google data | Enable only the accepted integration configuration; observe a real bounded request, source identity, attribution, failure/retry and matching map/list behavior. |
| Verification, welcome and recovery | Current inbox receipts, correct links, one-use/replay outcomes and session consequences. |
| User-upload photo provider | Actual storage credentials/configuration, ownership, moderation, upload/delete/retry acceptance and monitored cleanup worker operation. |
| Google/Apple sign-in | Configured-origin sign-in and session behavior; Apple lifecycle configuration, operational revocation and remaining notification/native state work. |
| Reviewed venue publication | The original inactive intake and bounded publication are complete, including fresh public readback for the four later published venues. Further candidates require their own reviewed packet and fresh preview/apply/readback; the optional recurring scheduler remains separate. |
| Physical devices | Actual intended mobile-browser devices; desktop Chromium viewport checks are not this evidence. |
| Production release | Matching backend/frontend source, migration receipt, health, cache/version/readback and post-deploy monitoring. |

This document distinguishes implemented behavior, automated verification, live configuration changes and still-open acceptance evidence. It is not a claim that all launch observations are closed.
