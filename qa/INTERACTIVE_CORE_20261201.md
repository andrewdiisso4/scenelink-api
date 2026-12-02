# Interactive core candidate — December 1, 2026

## Decision and source boundary

This candidate improves Explore, Events, Nightlife, Tonight’s Picks and My Lists. It is a paired API/frontend candidate for review; this document does not record promotion to hosted QA or production.

| Item | Recorded value |
| --- | --- |
| Exact base | [PR80](https://github.com/andrewdiisso4/scenelink-api/pull/80), `6a1c8148a0d15300d10cf2fb7b4f011bccc0a896` |
| Reconciled parallel product work | [PR84](https://github.com/andrewdiisso4/scenelink-api/pull/84), `34409c6f925eadbe1f89f93712c854567edcfa59`, retained as a merge parent alongside this interactive candidate's history |
| Working branch | `assist/interactive-core-20261201` |
| Asset/cache tag | `connected-20261201-interactive` |
| Integration status at this handoff | Backend, full frontend and canonical social checks below passed; exact-source native CI is recorded in the candidate PR |
| Rollout contract | Accept the chosen exact source, then deploy its matching backend before its frontend through the existing paired rollout |

Do not treat a UI preview, a passing fixture test, or the addition of a provider endpoint as completion of a live-provider or release gate. Preserve the earlier accepted evidence at its recorded source and scope.

## Implemented product changes

| Page | Reviewable behavior |
| --- | --- |
| **Explore** | A clearer discovery workspace, applied-filter chips and individual removal/reset. Cuisine, Vibe, Price and Features share the canonical directory query, with venue type and neighborhood as context. Listed features are matched case-insensitively, with every selected feature required across the full directory, up to six selections. Map/list selection, location consent, area search, pagination and unavailable states remain explicit. Account saves/list actions use connected controllers. A separately labeled simulated conversation can suggest filters for deliberate application. |
| **Events** | An Eastern-time date browser, category/search/date filters, date-grouped agenda and shareable route state. Calendar keyboard navigation supports day/week/month movement; explicit moves and selections survive result readback. Unsubmitted filter drafts survive delayed responses. Markers/counts describe **loaded reviewed events**, not complete calendar coverage. Paging advances by received rows, excludes unreviewed/duplicate listings and retains cards on retry. Private/public SceneLink RSVP choices, removal, saved history, past-event restrictions and reviewed external-source checks remain intact. Venue list and private-plan paths are available without implying admission. |
| **Nightlife** | Category-specific guidance, visible applied selections and reset, including searched map bounds. The four filter groups include listed features. Cards offer distinct Details, Save, Add to list and Private plan actions. Categories come from listed types rather than guesses from names. Existing delayed-map, search-race, paging and Nearby behavior is retained; selection/panning respects reduced motion. |
| **Tonight’s Picks** | Meal, drinks, music and dancing starting points drive server-side directory filters. Type, cuisine, neighborhood, vibe, price and features search beyond the first loaded batch. All loaded matching venues are displayed rather than truncating each category to six. “Why this fits” uses known venue fields. URL/back state, obsolete-response rejection and same-offset next-page retries are supported. Obsolete browser-only saved/plan state is removed; connected saves and real list/private-plan routes replace it. The planning choices dialog supports keyboard containment, Escape and focus return. |
| **My Lists** | Collections have account-derived counts, search, access filters, sorting and grid/list presentation. Search/sort explicitly cover loaded collections, with pagination available for the remainder. Four templates prepare empty private drafts; choosing a template does not create a list or invite anyone. Available venue images and honest fallbacks replace invented covers. Connected creation/readback, membership permissions, invitation generations, owner editing, visits, Want to Try and account-change clearing remain the authority. Guest rendering does not show the private collection controls. |

Shared interaction styles provide visible focus, touch-sized actions and reduced-motion treatment. The old map-popup enhancer is reduced to a compatibility adapter so that legacy local persistence, inferred ratings and DOM replacement do not override the canonical page/account controllers. Events, Tonight and My Lists explicitly own their search fields; the older generic autocomplete cannot wrap them or redirect Enter away from the page's filtering flow.

The combined candidate preserves Veylo's parallel PR84 work: larger keyboard-operable map targets and selected-marker state, a completed zero-result query handed to live Concierge as an unsent draft, Boston Tomorrow/date-only-clear shortcuts, validated canonical event venue links, Unicode-normalized collection matching, Profile-owned friendship decisions and honest social sidebar labels. The Home North End Italian shortcut uses the real cuisine/neighborhood facets. These are reconciled with the new workspace controls and provider-backed proof contracts; the older fallback stars and energy estimates are not reintroduced.

## Provider and assistant boundaries

### Google ratings

The rating service is **default off**. It requires both server-side settings:

```text
GOOGLE_PLACE_RATINGS_ENABLED=true
GOOGLE_PLACES_API_KEY=<privately provisioned provider key>
```

`ACCEPTANCE_MODE=isolated-synthetic` keeps it disabled even if those settings are present. Do not put a key in frontend configuration, this report, logs or a PR.

The browser receives a capability, not cached imported stars. A user-triggered request to `/api/venues/:identifier/google-rating` loads the provider result. Before display, the service requires the exact linked Google place ID plus an exact match after normalization of the venue name, street address, locality and state. Missing/mismatched identity or unsupported attribution fails closed. No fuzzy result or legacy aggregate substitutes for a failed lookup.

The service writes no Google ratings to the database and does not cache them. The standalone opaque modal isolates the rating from the non-Google map, validates the response, shows the Google Maps source link and required third-party attribution, and provides failure/retry behavior. No real Google lookup or configured-origin provider acceptance is established by the fixture tests.

Implementation: [provider service](../src/services/google-place-ratings.js), [API route](../src/launch/provider-ratings.js), [shared display](../web/frontend/js/sl-venue-proof.js).

### Booking and event links

Venue booking controls use the canonical `booking.status === 'external_link'` contract and a safe external destination. Event ticket links additionally require the exact reviewed event source. A link does not establish available inventory, a ticket purchase, a table booking or an external confirmation. SceneLink RSVPs and private plans remain saved intent. No automatic reservation or payment is submitted by these controls.

### Simulated conversation and live Concierge

The Explore conversation preview explicitly identifies its responses as **simulated**. It uses a local interpreter; it does not contact a model or confirm current availability. Suggested filters affect directory results only after **Apply suggested filters**. Unsupported exclusions/removals request clarification rather than silently applying the opposite intent. **Ask live Concierge** is a separate handoff to the existing Concierge path and its own consent/provider boundaries. Neither path fabricates friend attendance, trending activity, ratings or bookings.

## Verified candidate checks

These counts are scoped checkpoints, not additive totals. Earlier checkpoints retain their stated scope; the draft PR records the final combined source, tree and native CI result. The generated manifest belongs to the commit containing it. Passing local checks does not establish hosted deployment acceptance.

| Check | Recorded result | Scope and limit |
| --- | --- | --- |
| Backend aggregate, coordinator run | **388 passed / 389 total; 1 existing skip; 0 failures** | Backend regression evidence. The skip is not a newly accepted live-provider journey. |
| Nightlife/Tonight focused checkpoint | **40/40 passed** | `night-out-workspace`, the matching Nightlife discovery regressions, matching Concierge entry cases, and both complete local route initializations. Includes 10 new tests for server filters, paging/retry, obsolete responses, account readback/switching, raw proof capabilities and planning-dialog keyboard behavior. |
| Events review-fix checkpoint | **23/23 passed** | `events-workspace.test.cjs` and `event-history.test.cjs`; includes three added regressions for same-month navigation/readback focus, new-date selection, and unfinished filter drafts. |
| Complete frontend aggregate after PR84 reconciliation | **990/990 passed; 0 failed/skipped** | `node --test --test-concurrency=2 frontend-tests/*.test.cjs` from `web/`. Bounded process concurrency preserves the full test set. Duration 97.64 seconds. This checkpoint precedes the final modal-history and shared-preview visibility corrections; their focused checks and the final native CI result are recorded separately. |
| My Lists review-fix checkpoint | **65/65 passed** | Seven held-response regressions cover initial loading and collection/invitation pagination after refresh, including stale error/finally handlers and request ownership. |
| Search ownership checkpoint | **9/9 passed** | Three real page markups/controllers in both initialization orders, delayed scans, page Enter behavior, universal search preservation and unmarked legacy autocomplete. |
| Canonical social regression | **40/40 passed** | `npm run test:social` from `web/`; account and social DOM regression, not hosted acceptance. |
| Public-flow browser review | **Five pages inspected in desktop Chromium** | Disposable preview only. Exact observed paths and limitations are recorded below. |
| Native milestone before PR84 reconciliation | **13/13 CI jobs passed** | Interactive source `16130fc5a72fddb9bbf115426c6b73d95e5cd9c7`, [run 46808414639](https://github.com/andrewdiisso4/scenelink-api/actions/runs/46808414639). Includes 972 frontend checks, 40 social checks, all 13 account/social browser stages, subsequent search/Concierge and mobile owner journeys, and native PostgreSQL gates. This preserves the two corrected mobile failures below; the reconciled product and QA composition require their own runs. |
| Generated frontend assets | **483/483 SHA-256 entries match** | Reproducible build epoch `1796183909` (`2026-12-02T03:58:29Z`, December 1 at 10:58:29 p.m. Eastern), release tag above. Manifest SHA-256: `0450e9da28b727d38af256b8780b63dfcf5b4ef763f2fd81217c6040cbd071f4`. |

The focused Nightlife/Tonight command used `--test-name-pattern='Tonight|Nightlife|nightlife|tonight'` against `night-out-workspace.test.cjs`, `discovery-dom.test.cjs`, `concierge-entry.test.cjs` and `full-route-dom.test.cjs`. The Events command was `node --test frontend-tests/events-workspace.test.cjs frontend-tests/event-history.test.cjs`, from `web/`. Syntax and scoped whitespace checks passed at those checkpoints. These were not additional production writes or provider calls.

The first complete frontend run had 969 passes and two design-contract failures. The final revision restored the concise mobile map-search placeholder and updated the stylesheet-order assertion to permit only the five explicit workspace extensions after the single shared theme. Browser zoom, focus, contrast and touch-size checks remain in force. The initial complete rerun passed 971/971; the later reconciled aggregate above passed 990/990. The failures were not skipped. Final backend/QA syntax and staged whitespace checks passed.

The first native Chromium run ([46807076774](https://github.com/andrewdiisso4/scenelink-api/actions/runs/46807076774)) caught a real 320-pixel Explore list regression. The fixed-height shell, larger hero and toolbar left a 26.625-pixel inner results scroll area. Its delayed legacy sticky heading overlapped the 44-pixel Save action. The mobile list correction makes the toolbar and results scroll together, keeps the list at natural height and returns that heading to normal flow. The existing 13-point Save hit test, including edge points and the 320/390/430-pixel viewports, is unchanged. The candidate PR records the corrected source's native rerun; the first failure is retained here rather than counted as acceptance. The 17 related design checks passed after the correction.

The second native run ([46807913583](https://github.com/andrewdiisso4/scenelink-api/actions/runs/46807913583)) passed all 12 non-browser jobs and exposed an additional map-preview visibility defect. A closed preview used opacity/translation but still intercepted taps after the parent scrolled. Closed previews now use hidden visibility with pointer events disabled; active List mode removes the preview entirely, even if a retained or late map selection exists. A real-controller/computed-style regression failed before this correction and passed afterward. The 18 workspace/save-route checks and 23 focused Explore discovery checks passed. The same hidden-preview defect was confirmed in Nightlife. Both guards now live in the shared discovery stylesheet; Explore keeps its separate mobile scrolling correction. The Nightlife real-controller/computed-style case failed before the move and passes with the existing Explore case afterward. The unchanged native browser gate remains the authoritative check of actual touch geometry; its final result belongs to the exact source recorded in the PR.

The final Events modal-history correction passed 29/29 focused checks. Two added regressions use the real venue-detail module with actual Back/Forward navigation; unchanged event query parameters preserve row/calendar identity, unfinished drafts, selection and opener focus with no extra Events request. Genuine filter history still reloads the changed route. Both shared map-preview visibility cases passed.

The My Lists first-load empty-state and stale-pagination-after-refresh findings are fixed. Search/filter/view changes retain the loading state until the initial response. Refresh invalidates older collection and invitation pages immediately; stale success, error and cleanup handlers cannot change the new index or release a newer request's controls. Calendar navigation and unsent Events drafts, simulated-chat negation/additive features, first-empty Explore sidebar recovery, case-insensitive preset toggles and search-controller ownership also have focused regression coverage.

### Browser observations

The coordinator used the managed local preview at its returned `http://127.0.0.1:4173/` address with the persistent fictional-data banner. The final rebuilt Tonight search was rechecked after bundle regeneration. No real account, provider or production database was used.

- **Explore:** inspected the hero, real result list, four filter groups and explicit map fallback. In the labeled simulated chat, “Japanese dinner in Cambridge” produced suggested filters. Applying them navigated to `/explore.html?neighborhood=Cambridge&type=restaurant&cuisine=japanese` and showed exactly the matching fictional QA Sakura Table.
- **Nightlife:** Music venues selected `/nightlife.html?type=music` and one matching fictional QA Lantern Jazz. View details opened the canonical venue detail modal; closing restored focus. The map was intentionally unavailable in this isolated preview.
- **Tonight’s Picks:** Music selected one matching venue. The planning dialog offered the existing private plan, My Lists and editable Concierge paths. After the rebuilt search-ownership fix, typing Cambridge and pressing Enter stayed on `/tonight?q=Cambridge`, showed two matching venues, and retained a full-width search control.
- **Events:** selecting December 2 showed the matching fictional comedy event; ArrowRight moved focus to December 3 and Enter changed the route to `/events.html?date=2026-12-03`, with the matching fictional food event in the agenda.
- **My Lists:** inspected the signed-out entry and sign-in call to action. Private collection controls were absent. The signed-in collection, collaboration and race behavior above is automated DOM/API evidence; no signed-in browser claim is made.

After PR84 reconciliation, the coordinator also followed the Home North End Italian link into the canonical cuisine/neighborhood filters, handed “quiet jazz in Cambridge” from a completed zero-result search to an unsent live-Concierge draft, selected Events Tomorrow with the December 2 result, and opened the event’s canonical QA Nightcap details. Closing that modal exposed an unnecessary Events reload on hash-only history changes. After the correction and rebuild, the coordinator repeated the journey with the unfinished text “draft to keep”: closing the modal returned focus to the original Venue details link, retained that exact draft and kept the one-event agenda without a reload. Real filter Back/Forward handling remains separately covered.

These desktop checks do not establish mobile hardware behavior, third-party map tile operation, provider callbacks, real Google stars, booking inventory or hosted acceptance.

## Local preview and existing QA gate

[INTERACTIVE_PREVIEW.md](INTERACTIVE_PREVIEW.md) describes the disposable local preview. It serves the real API/frontend against a new in-memory PGlite database with explicitly fictional users, venues and events. Its documented fixture summary is 9 active venues, 8 events, 3 lists and 3 consumer users. A restart discards that preview’s changes. The fixture review/provenance flags are not factual review of real venues.

Outbound server HTTP, SMTP, models/providers, OAuth, real Google ratings, uploads/imports and service-worker caching are disabled in this preview; external browser navigation is prevented. Unavailable third-party map tiles exercise the fallback. Local signed-in tests and any fixture-account browser work remain local evidence, separately identified from the public browser flow and hosted acceptance.

The [existing hosted acceptance gate](acceptance/README.md) remains a separate origin/database with fictional fixtures. Its outer secure gate cookie does **not** grant consumer, owner or administrator permissions; normal application authentication is still required. Startup binding, role separation, same-origin restrictions, provider/mail fences and `no-store` responses remain in force. Its service-worker and API-cookie overlays mean it cannot establish production-equivalent caching, real OAuth, SMTP, uploads or device acceptance. Do not use a frontend preview backed by the live API for signed-in test writes.

## Verified deployment baseline

Read-only Render checks were performed **December 1, 2026, 10:26–10:27 p.m. Eastern** (**December 2, 03:26–03:27 UTC**), in workspace `tea-d7aoksma2pns73dv3iog`. Both services were unsuspended with auto-deploy off. This handoff records that observation; it does not claim a later recheck.

| Environment | Service | Live source | Live deploy |
| --- | --- | --- | --- |
| Production | `srv-d7aspskvjg8s73emqoo0` | `13b27539764f42736e4cdd5f40bdf9d9d3026302` | `dep-dc54h8ff3r2c73dge3m0` |
| Isolated QA | `srv-dc554oc9v7es7397jsu0` | `63853f0cb6d26b667fcdffb27ae74a64d519dcaf` | `dep-dc6rlos0916s7393rotg` |

The production deploy became live November 28 at `03:21:34Z`. The QA deploy became live November 30 at `18:05:59Z` (1:05:59 p.m. Eastern). Neither source is this new interactive candidate. The QA source is the separate PR81 overlay; the product base for this work is the PR80 SHA above. A production frontend source was not freshly checked during this specific Render readback.

A later read-only check at December 1, approximately 11:12–11:13 p.m. Eastern confirmed the Netlify site's current published deploy is `6b0a485514836baa8584383c`, ready and locked at `13b27539764f42736e4cdd5f40bdf9d9d3026302`. Render's current production deploy still reports that same source. The QA branch subsequently advanced to `93060ebca98d7c4c5a0b83cefb23ed04d32fbcb4`, representing newer PR84 product work with the existing gate; the earlier QA row above remains a timestamped baseline, not a claim about the latest QA deployment. Preserve and reconcile that newer work before any refreshed QA rollout.

## Publication reconciliation

Read-only production database reconciliation used `dpg-d7aolt6a2pns738u851g-a`. The original pilot receipt is still present and valid; it has not been replaced by the later operations.

| Publication | Stored receipt | Recorded UTC time | Eastern time | Newly changed venues |
| --- | --- | --- | --- | --- |
| Original reviewed pilot | `029161e5-80f3-4b38-b8dc-e39a74a362f6` | `2026-11-30T23:43:19.338163Z` | Nov. 30, 6:43:19 p.m. | **3:** Comfort Kitchen, Antico Forno, The Square Root |
| Later Veylo operation | `7b589c97-1152-4cf4-9f05-13826da5f5e8` | `2026-12-01T20:11:38Z` | Dec. 1, 3:11:38 p.m. | **1:** Lenox Sophia |
| Later Veylo operation | `7e2ee6a9-855f-4584-9456-e5d0eb8aa11f` | `2026-12-01T22:46:54Z` | Dec. 1, 5:46:54 p.m. | **1:** Green Haus Cafe |
| Later Veylo operation | `f1b02a0e-aad4-4710-90e4-25d9272c3b68` | `2026-12-02T01:29:23Z` | Dec. 1, 8:29:23 p.m. | **2:** Irish Village, Charlie’s Pizza & Cafe |

For the original receipt, `changed=3`, `newly_changed=3`, three audit rows and `replayed=false` were confirmed. Its migration 021 marker was present. All three current venue rows matched their recorded audit after-states; the source rows matched their audit source snapshots. PR78’s receipt-document follow-up is `06d26b2d482cab2156c3437de65890445a5ff7b5`, recording executed source `ff7b5e4`.

All three later receipts also recorded `replayed=false`; their 1 + 1 + 2 changes explain the four additional active rows. At the same December 1 readback:

- Catalog: **1,730 total / 1,637 active / 93 inactive**.
- Intake batch `ce0019ce-9458-482e-8cf5-e4e150f6086f`: **20 rows / 7 active / 13 inactive**.
- All seven active batch rows had reviewed fields `address`, `name`, `website` and `needs_manual_review=false`.

Keep the original **3 active / 17 inactive** pilot result as a historical receipt; use **7 / 13** for the current reconciled batch. The remaining 13 are not accepted for publication by this document. No records were changed during the reconciliation, and the previously recorded six public-endpoint checks were not rerun without evidence of endpoint drift.

## Remaining release evidence

| Gate | Evidence still required outside this interface candidate |
| --- | --- |
| Signed-in hosted journeys | Complete the deployed consumer and collaboration flows through the existing gate at the chosen exact source, including permissions, persistence/readback, account changes and retries. |
| Verification, welcome and recovery email | Actual inbox receipt, correct links, token replay behavior and session consequences. Configured production SMTP alone does not establish delivery. |
| Photo provider and cleanup | Real upload, ownership lookup, deletion, moderation and retry evidence, plus operation/monitoring of the cleanup worker. Keep any bounded provider receipt distinct from continuous worker acceptance. |
| Google and Apple sign-in | Configured-origin authorization and session evidence. The base includes default-off Apple lifecycle work; actual authorization/revocation, worker operation and the documented notification/native-device limitations remain separate. See [Apple operations](../docs/apple-authorization-operations.md). The new Google **rating** endpoint does not establish Google **sign-in** acceptance. |
| Reviewed venue publication | Preserve the exact completed receipts above. Any further intake/publication needs its own reviewed proposal and fresh preview/apply/readback; do not activate the remaining batch as part of a UI rollout. |
| Physical-device acceptance | Complete the [real-device acceptance record](PHYSICAL_DEVICE_ACCEPTANCE_INTERACTIVE_20261201.md) for the intended mobile browsers, including keyboard, touch clearance, focus, safe areas and provider redirects. Every device result remains NOT RUN; desktop Chromium/DOM checks are not a substitute. |
| Production release | Final exact-source CI and accepted core, applicable migration/backup/restore and cache/update evidence, paired backend-first rollout, and post-deploy readback. The last verified production source remains `13b2753`. |

Use the draft PR's exact head for subsequent native CI and hosted acceptance. Promote only the source actually accepted; retain the provider-disabled and fixture-only limits of each test environment in the release record. This change does not deploy, enable a provider flag, apply optional migrations or activate additional venues.
