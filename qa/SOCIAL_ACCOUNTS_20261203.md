# Social and account candidate — December 3, 2026

## Scope and source

The user confirmed the priority: real social connections and account flows while Veylo continues his parallel work. This candidate extends the accepted interactive product source, retaining its Explore, Events, Nightlife, Tonight and My Lists behavior.

| Item | Value |
| --- | --- |
| Product base | [PR86](https://github.com/andrewdiisso4/scenelink-api/pull/86), `3562bc47576b02220414a639296d85e52b933f3c` |
| Working branch | `assist/social-account-completion-20261203` |
| Shared asset revision | `connected-20261203-social` |
| Existing isolated QA source at start | [PR87](https://github.com/andrewdiisso4/scenelink-api/pull/87), `cd9555bac3e3840cfb496693959dde36956cb739` |
| Parallel work checked | [PR85](https://github.com/andrewdiisso4/scenelink-api/pull/85), `4aa52ca1922dec188e84e92f24dd2e94210f3092`, confined to the Boston source-refresh scheduler and its documentation/tests |
| Paired rollout requirement | Accept the chosen exact source, then deploy the corresponding backend before its frontend |

This document records implementation and bounded verification. The product PR and separate QA-composition PR record their exact commits, trees and native CI outcomes. A fixture result does not establish real-provider operation, physical-device acceptance or a production rollout.

## People and friendships

Incoming and sent friend requests have independent pagination, loading states and retry controls. Blocked-account management is also paginated. Older records remain reachable beyond the earlier 500-request and 200-block limits.

The new opt-in routes use relation timestamps and IDs as keyset boundaries:

| Route | Response and continuation |
| --- | --- |
| `GET /api/friends/pending?direction=incoming&limit=50` | `incoming`, empty `outgoing`, `direction`, `has_more`, `next_cursor` |
| `GET /api/friends/pending?direction=outgoing&limit=50` | `outgoing`, empty `incoming`, `direction`, `has_more`, `next_cursor` |
| `GET /api/users/blocked?limit=50` | `blocked`, `has_more`, `next_cursor` |
| Existing friends and people-search offset routes | Add `next_offset` based on selected server rows, so client deduplication cannot repeat a previous offset |

Cursors retain PostgreSQL microseconds and are scoped to the authenticated actor, relation kind and request direction. Continuation does not depend on the boundary row still existing. Strict validation rejects malformed, ambiguous, mismatched and impossible-date cursors before SQL execution. No-query legacy consumers retain their existing response shapes. There is no schema migration.

The profile controller preserves confirmed rows while a refresh fails. Separate request versions and account ownership guards discard delayed responses after refreshes, mutations or account changes. Confirmed accept, decline, cancel, remove and unblock operations invalidate earlier reads before refreshing. Controls for the same person remain locked throughout the operation, including newly rendered copies. An older account's completion cannot release a newer account's controls.

Keyboard pagination moves to the first newly loaded member, or back to the retry action when a page fails, provided the user has not moved focus elsewhere. Unblocking returns focus to a visible control in Settings. Blocked names do not link to profiles that the block makes unavailable. Readable labels, 44-pixel action targets and reduced-motion behavior remain in place.

## Messaging

The effective canonical message API already persists direct threads, messages, edits, deletions and read positions. This candidate strengthens the client around that contract rather than adding a second message store.

- Send, edit and deletion acknowledgements must identify the expected message, conversation and sender, include a valid revision, and confirm the requested outcome. Replayed sends may legitimately return a subsequently edited or deleted version of the original persisted message.
- A network timeout or server failure leaves a send **unconfirmed**. Retry retains the original submission ID and body, allowing the backend to return the stored result without a duplicate message or notification.
- Blocking requires the exact peer acknowledgement. It invalidates affected inbox and history responses, clears inaccessible cached content, and preserves another conversation and its unsent draft if the user navigated there meanwhile.
- A permission refusal updates the composer immediately. Confirmed history and retry context remain available as allowed by the server.
- Cross-tab account clearing removes private thread contents and drafts immediately. Returning from browser history restarts one poller and refreshes persisted changes.
- Background refreshes preserve unchanged message nodes and keyboard focus. Message body text is 16 pixels, supporting text is at least 14 pixels, and actions retain touch-sized targets.

The service continues to use visible-page polling. This change does not add presence, typing indicators, attachments, push notifications, a group-message creation flow or end-to-end encryption. Existing capability disclosures remain authoritative.

## Sessions, sign-in and account deletion

Protected API clients share the central authentication policy. A rejected current bearer clears the canonical account and legacy caches, broadcasts the account change, and lets private screens clear promptly. Responses belonging to a previous account or an observed A-to-B-to-A session change cannot invalidate the current session. The canonical connected and social request wrappers also reject obsolete successful response bodies before returning them to the current controller.

A failed password or provider proof is different from a revoked bearer. Credential-proof routes require the server's explicit `AUTH_SESSION_INVALID` code before clearing an existing session. An ordinary protected 401 remains compatible with earlier servers, including an unreadable error body. Forbidden, rate-limit and service-failure responses do not imply that a valid account was signed out.

**Sign out everywhere** is available in account settings. It requires an explicit server acknowledgement, suppresses duplicate submissions, keeps failures retryable and preserves a newer completed sign-in. Its backend transaction locks the account and rechecks version, activity, expiry and token revocation before changing the account-wide authentication version. A request that passed middleware before password reset, deletion or another revocation cannot revoke a later session while waiting for the account lock.

Account deletion keeps the existing deliberate confirmation, current password or recent provider proof, transactional deletion, session consequences and provider-cleanup receipt. The completion receipt must remain visible if a background read detects the deletion first, while a genuine replacement account remains protected from the older operation. Pending media cleanup and manual Apple authorization instructions remain explicit; they are not converted into a provider-success claim.

The active report dialog now belongs to the account session that opened it. Account replacement, logout, cross-tab clearing and server invalidation dismiss it and wipe private inputs. An older submission cannot display a toast, alter a replacement dialog, release its scroll lock or submit through detached controls. Redundant same-account events preserve the current draft. The report fix was independently checked with real auth/API/controller code and held responses.

## Verification record

Local focused and aggregate checks are recorded here before source publication. Exact-source native CI must also pass on both the product and QA composition. The workflow adds a dedicated PostgreSQL 18.3 account-session job to the existing gates, bringing the required job count to fourteen.

The new persisted-route tests use actual Express handlers, signed fictional JWTs and SQL. Pagination cases traverse 507 incoming requests and 207 blocked accounts, cover tied timestamps and microseconds, and continue after acceptance, cancellation, unblocking and newer inserts. Messaging cases exercise stored-thread reuse, retries, revisions, unread positions, opt-in receipts, bilateral blocks, privacy and deleted-account behavior. Native account-session testing additionally observes real row-lock contention before checking that a stale revocation cannot affect a newer session.

| Check | Result and scope |
| --- | --- |
| Complete frontend suite | **1,127/1,127 passed**, no skips, against the regenerated assets |
| Complete backend test files | **410 passed, one existing environment-specific skip, zero failures**; the skipped native database-guard scenario remains a CI gate |
| Canonical social suite | **40/40 passed** |
| Native PostgreSQL 18.3 account sessions | **10/10 passed**, including real row-lock contention; disposable database removed afterward |
| New profile pagination suite | **15/15 passed**; existing profile suite **97/97 passed** |
| Messaging controller | **50/50 passed**, including exact acknowledgements, retry and replay outcomes |
| Reporting ownership | **12/12 passed**, plus independent held-response scenarios |
| Syntax and whitespace | `npm run check`, native-browser syntax and `git diff --check` passed |
| Generated frontend manifest | **483 entries**, every content digest verified; SHA-256 `9f1b0a9ef9097ba503c28cecc4ff9e0f42789ac88d4be65ff33497576c7c287e` |

The first aggregate frontend run exposed two fixture failures: unsupported background header endpoints were returning 401 and correctly clearing the fictional session before Save. The fixture now provides explicit authenticated summary/count responses, returns 404 for unsupported routes and asserts that the member remains signed in before interaction. All save, readback, reload, removal and retry assertions remain intact. The final complete suite above passed. Assets were finalized reproducibly with `SOURCE_DATE_EPOCH=1796350418`.

### Browser evidence

The coordinator used the managed disposable preview described in [INTERACTIVE_PREVIEW.md](INTERACTIVE_PREVIEW.md). Its fictional-data banner was visible, and the application used its actual API against a fresh in-memory PGlite database. The preview has no production data, provider calls or mail delivery.

The normal login form accepted the documented fictional member credentials. The Friends screen read back the seeded accepted friendship. Following Message opened an explicit conversation-confirmation screen; continuing created a persisted thread. A clearly labeled disposable QA message was sent through the real composer and remained in both the inbox preview and the thread after a full page reload. The message layout and profile privacy controls were inspected in desktop Chromium. This is local evidence, not the signed-in hosted acceptance gate or physical-device acceptance.

After shared-bundle regeneration, the coordinator opened the new **Sign out everywhere** control in Privacy & settings, accepted its explicit confirmation, observed disabled pending controls and the signed-out home screen, then signed in again through the normal password form. The original conversation and saved message remained available under that fresh session. The added native Chromium CI stage is designed to verify two independent sessions, exact server acknowledgement, persisted authentication-version change, rejected old credentials and the unaffected third account. Its exact-source result must be recorded after CI runs.

The user subsequently requested removal of the test preview and emphasized real venues, accounts, maps, photos and AI search. The coordinator stopped the managed local preview and closed both localhost tabs. The fictional preview is not the delivered product. Existing hosted synthetic acceptance also does not establish operation with real records or providers. Follow-up integration work must address those requirements directly; it must not merely remove disclosure labels or substitute seeded content.

## Operational boundaries

Fresh read-only source checks at approximately December 3, 8:44–8:47 p.m. Eastern found production unchanged at `13b27539764f42736e4cdd5f40bdf9d9d3026302`. Render production was live on `dep-dc54h8ff3r2c73dge3m0`; Netlify's published ready deployment was `6b0a485514836baa8584383c`, locked at the same source. The isolated QA deployment was `dep-dc7q0767bikc73eldg50` at the PR87 source above. Both Render services had auto-deploy off.

The separate QA composition must preserve the inherited gate, origin/database binding, normal application role checks, mail/provider fences, no-store behavior and twelve earlier overlay files plus the PR87 audit document. Its configured branch must advance with a guarded non-forced update only after exact-source checks. A QA deployment is not permission to promote production or to enable provider flags.

| Remaining evidence | Completion requirement |
| --- | --- |
| Signed-in hosted consumer and collaboration journeys | Complete the existing gated environment at the exact accepted source, including persistence, permissions, retries and account changes |
| Verification, welcome and recovery email | Actual inbox receipt, links, replay behavior and resulting sessions; configured SMTP alone is insufficient |
| Google and Apple sign-in | Configured-origin callbacks and session behavior using the real providers |
| Apple authorization lifecycle | Real authorization/revocation and worker operation; preserve the default-off implementation and documented manual/pending cases |
| Photo provider and cleanup worker | Actual upload, ownership, moderation, deletion, retries and monitored cleanup operation |
| Physical devices | Actual intended mobile browsers, including keyboard, touch, safe areas and redirects; Chromium viewport tests do not substitute |
| Production rollout | Accepted source, required operational gates, paired backend/frontend deployment and readback |

This candidate does not change venue publication, run intake or install Veylo's refresh scheduler. The earlier seven published rows and thirteen still-inactive rows remain governed by their own reviewed receipts and publication procedure. It does not change production, rotate secrets, loosen the QA gate or claim that the application has reached feature parity with any competing platform.
