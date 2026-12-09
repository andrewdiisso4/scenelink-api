# Isolated QA refresh for the SceneLink launch candidate

## Exact composition

This is the QA-only composition of the real discovery, venue, account and social release in PR #90. It is not a production source and must not be merged into the product branch.

| Identity | Value |
| --- | --- |
| Product source | `c877a954f21263588774724f727b7edbf61843b0` |
| Product tree | `87a9ccaee5556138809de395176c483d338ac66e` |
| Existing hosted QA | `cd9555bac3e3840cfb496693959dde36956cb739` |
| First parent | `61c1c0b5124b4c535b937b253fbb71fed55a8f7e` (previous QA composition) |
| Second parent | The exact product source above |
| Prior hosted deploy | `dep-dc7q0767bikc73eldg50` |

The resulting QA tree equals that product tree except for the thirteen unchanged paths below and this document. Their existing QA blob identities are preserved. Earlier runbooks retain their historical references; this document identifies the current composition. The final QA commit/tree, actual CI checkout/tree and deployment receipt are recorded in the QA PR after those objects exist.

```text
docs/PAIRED_PRIVATE_ACCEPTANCE_20261129.md
docs/QA_CORE_REFRESH_20261130.md
docs/QA_INTERACTIVE_REFRESH_20261201.md
qa/acceptance/VERIFICATION_CANARY.md
qa/acceptance/gate.cjs
qa/acceptance/native-smoke.cjs
qa/acceptance/resend-verification.cjs
qa/acceptance/start.cjs
qa/acceptance/test-request.cjs
qa/acceptance/verification-landing.cjs
qa/acceptance/verification-mail-scope.cjs
qa/acceptance/verification-mail-scope.test.cjs
qa/verification-mail-host.test.cjs
```

The product guard, browser bootstrap, fixtures, server, migrations and workflow retain their product bytes. The existing static extension resolver serves the new `/venue` and `/venue-photos` pages. Both load the acceptance `/env.js` overlay before request clients. No new fixture, password reset, reseed or account replacement is included.

## Existing target

Fresh read-only checks on December 3, 2026, Eastern confirmed the prior source/deploy above and these settings:

| Setting | Preserve |
| --- | --- |
| Workspace | `tea-d7aoksma2pns73dv3iog` |
| Service | `srv-dc554oc9v7es7397jsu0` |
| Origin | `https://scenelink-release-qa-20261123-pr55-sf75.onrender.com` |
| Configured branch | `qa/profile-social-pr55-20261128` |
| Build / start | `npm ci --omit=dev --ignore-scripts` / `node qa/acceptance/start.cjs` |
| Health path | `/__acceptance/health` |
| Auto-deploy / instances | Off / one |
| Environment | `scenelink-release-qa-20261123`, `isolated-synthetic` |
| Dedicated database | Host `dpg-dc554b49v7es7397imug-a`, database `scenelink_release_qa_20261123_pr55` |

Preserve the existing database binding, JWT secret, access secret and fixture password without reading or reproducing secret values in evidence. Browser sign-in uses the secure credential mechanism. Startup must validate the dedicated database/origin and durable marker; completed fixtures and their mutations remain intact. No service, database, billing or environment group is created or replaced.

## Acceptance boundaries

External HTTP/model/provider calls, Google/Apple sign-in, real ratings/photos, uploads, ordinary SMTP, imports and service-worker caching stay disabled. The inherited verification canary remains disarmed; no `ACCEPTANCE_RESEND_*` configuration is added. No media or Apple cleanup worker starts here. Real credentials, inbox receipts, production provider operation and actual-device behavior require separate acceptance.

The outer gate remains distinct from consumer, business and admin sign-in. Preserve its signed secure cookie, same-origin writes, restrictive CSP and private no-store responses. An ungated health response proves readiness only. Gated status proves the served source and scope only. Neither establishes a signed-in application journey.

## Required receipt and deployment order

1. Require all fourteen connected-release jobs on this exact QA composition. Verify the actual checkout commit and tree; a synthetic PR merge is accepted only when its tree equals the frozen QA tree. The product source also needs its own complete fourteen-job pass.
2. Re-read the configured branch before advancing it. Guard a fast-forward from the expected old QA source above to the accepted two-parent QA commit. If the branch advances, preserve and reconcile that work rather than forcing over it.
3. With auto-deploy still off, trigger the existing service only after its configured branch equals the accepted QA source. Record the returned deployment ID, terminal live status, exact source, health and sanitized startup scope. A trigger is not a completed deployment.
4. Through genuine gated browser access, record `/__acceptance/status` for the same source. Complete consumer sign-in, profile/save/private list, friend request/accept, send/receive messaging, private plan invitation/vote/decision, blocking/unblocking and owner sign-in/role boundaries with exact acknowledgements and reload readbacks. Existing state is not proof of a new transition; use distinct run labels and preserve account identities.
5. Exercise the new full venue page, keyboard review and matching review readback, restored Business login, real-AI disclosure and separate Plan with Concierge entry. Do not represent disabled provider responses as real-provider acceptance.

The first PR90 run stopped during slow system package downloads. Pinning the browser job to supported Ubuntu 24.04 resolved that setup failure. The next run exposed an obsolete test expectation that Ask AI opened the planner; the exact product source above updates the journey to verify the real AI disclosure and the separate planner entry while preserving favorites/persistence assertions. Both earlier runs passed the other thirteen jobs. The following product and QA runs each passed all fifteen account/social/full-venue browser stages but stopped on the disabled-AI discovery status locator. The revised gate captured the successful disabled capability response and identified an actual early-deferred-script auth initialization race. The product now waits for DOMContentLoaded, disables submission during capability checks, and issues a new owned GET only for initial unchanged-token auth installation. Actual account switching and stale POST ownership remain enforced. Twenty-nine focused tests, six independent real-controller probes and the regenerated 1,246-test frontend aggregate pass; all 489 asset hashes match. The exact native capability/status/submission assertion remains unchanged. No incomplete run accepts this new source. The product also records eight successful current public readbacks for the later four published venues and forty-four exact-source offline PR85 tests; neither receipt enables an importer or scheduler.

The subsequent native run exposed a second-session response-body timing issue in the test: its explicit reload could retire a matching real 401 response before CDP finished reading the body. The gate now revalidates through the real auth client, awaits the existing old-token 401 code, then reloads. Exact logout-all acknowledgements, DB version/write counts, cross-session rejection and fresh sign-in checks remain intact. This test-only revision requires a new full CI pass.

The corrected browser baseline passed all fourteen product jobs (run47265813779, source233e2b0d) and all fourteen QA jobs (run47265901064, source61c1c0b). The subsequent exact product above also requires an explicit nonempty moderation approval before attaching user-uploaded photos. Missing/empty moderation retains verified ownership for durable cleanup and cannot attach; sixty-eight focused injected-provider tests passed. Hosted asynchronous moderation completion remains unimplemented. Upload flags and optional migrations remain off, and no real-provider acceptance is implied. Both final compositions require fresh full CI after this correction.

## Production boundary

Paired production was last confirmed at `13b27539764f42736e4cdd5f40bdf9d9d3026302`. This QA refresh changes no production source, venue publication or provider configuration. Production promotion requires accepted source and hosted journeys, backend-first migration/health readback, then a matching frontend artifact/version/cache readback. Optional migrations 022/023 remain separate; do not enable the all-migrations switch.
