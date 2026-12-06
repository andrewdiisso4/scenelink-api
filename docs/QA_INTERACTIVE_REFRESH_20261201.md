# Isolated QA refresh — interactive core, December 1, 2026

## Composition, not deployment acceptance

This QA-only composition preserves Veylo’s currently hosted PR84 work and the
existing PR81 isolation overlay while adding the resolved interactive product.
It must not be merged into the product branch or deployed to production.

| Source | Required identity |
| --- | --- |
| Resolved product | **`3562bc47576b02220414a639296d85e52b933f3c`** — frozen combined product in PR86 |
| Shared product base | PR80 `6a1c8148a0d15300d10cf2fb7b4f011bccc0a896` |
| Preserved PR84 product | `34409c6f925eadbe1f89f93712c854567edcfa59` |
| First parent of new QA commit | Current QA `93060ebca98d7c4c5a0b83cefb23ed04d32fbcb4` |
| Second parent of new QA commit | The resolved product SHA above |

Require the QA tree to equal the resolved product tree except for the twelve
unchanged overlay paths below and this audit document,
`docs/QA_INTERACTIVE_REFRESH_20261201.md`. Preserve both histories and the actual
PR84 behaviors; ancestry alone does not prove their retention. The resulting
QA SHA, its tree, CI checkout and deployment receipt are recorded after that
commit exists. **No new QA CI result or deployment is claimed by this note.**

## Unchanged overlay

These twelve paths are byte-identical between PR81 `63853f0cb6d26b667fcdffb27ae74a64d519dcaf`
and current QA `93060eb`; carry their current QA bytes without runtime changes:

```text
docs/PAIRED_PRIVATE_ACCEPTANCE_20261129.md
docs/QA_CORE_REFRESH_20261130.md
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

The earlier runbooks retain their historical source references. This document
identifies the new product composition. The guard, fixture seeder, browser
bootstrap, production migrations and workflow receive no QA-specific change.

## Existing target and binding

Read-only service/deploy/branch checks on December 1 at **11:16:46 p.m. Eastern**
(December 2, **04:16:46 UTC**) confirmed the following baseline:

| Setting | Preserve |
| --- | --- |
| Workspace | `tea-d7aoksma2pns73dv3iog` |
| Service | `srv-dc554oc9v7es7397jsu0` |
| Origin | `https://scenelink-release-qa-20261123-pr55-sf75.onrender.com` |
| Configured branch | `qa/profile-social-pr55-20261128` |
| Branch head / live source | `93060ebca98d7c4c5a0b83cefb23ed04d32fbcb4` |
| Live deploy | `dep-dc7p40uk1f9s73aqddng`, live December 2 at `03:36:02.054076Z` |
| Build / start | `npm ci --omit=dev --ignore-scripts` / `node qa/acceptance/start.cjs` |
| Health path | `/__acceptance/health` |
| Auto-deploy / instances | Off / one |
| Mode / environment ID | `isolated-synthetic` / `scenelink-release-qa-20261123` |
| Documented dedicated database binding | Host `dpg-dc554b49v7es7397imug-a`; database `scenelink_release_qa_20261123_pr55` |

Preserve the existing `DATABASE_URL` binding, JWT secret, gate secret and fixture
password. No secret values are included or required in this receipt. The
launcher validates the database/origin and durable marker, binds to Render’s
`PORT` on `0.0.0.0`, and seeds only an unseeded approved fixture environment.
Restarts preserve edits, account deletions and password changes; do not reseed
or reset credentials to make a journey pass. No Blueprint, service, database,
environment-group or billing change is part of this refresh.

## Provider and gate boundaries

Keep external HTTP, model calls, Google/Apple sign-in, real Google ratings,
photo providers, imports, ordinary SMTP and service-worker caching disabled.
The guard strips provider configuration; the new rating endpoint also refuses
isolated-synthetic mode. Neither cleanup worker is started by this launcher.
The inherited verification canary remains **disarmed**: do not add or enable
`ACCEPTANCE_RESEND_*` values. This refresh establishes no real inbox, provider,
worker or physical-device acceptance.

The outer gate remains separate from consumer/business/admin authentication.
Keep its secure signed cookie, same-origin writes, restrictive CSP and
`private, no-store` responses. The public verification landing contains no
fixture data; confirmation still requires the gate.

## Required exact-source release receipt

1. Freeze the resolved product and resulting two-parent QA commit. Verify that
   their only differences are the twelve overlay paths and this document.
2. Require all **13 existing CI jobs** for the final QA composition, including
   all three browser journeys. Record the actual checkout SHA and tree. A PR
   run can check a synthetic merge commit; prove tree equality with the QA
   source, or use `workflow_dispatch` on its frozen ref. Earlier PR84/PR86 passes
   do not accept a newly composed QA tree.
3. Re-read the configured branch immediately before a guarded fast-forward.
   Require the expected old head and retained ancestry. If it advanced,
   reconcile the newer work; do not force-update or replace it. The Render MCP
   trigger selects the configured branch and has no commit argument. With
   auto-deploy still off, trigger only after the branch equals the tested QA SHA.
4. Record the new deploy ID, exact source, terminal `live` status, sanitized
   startup scope and health response. A successful trigger is not a live deploy.
5. Through genuine secure browser login, record gated `/__acceptance/status`
   source and disabled-provider scope, then the affected signed-in consumer,
   collaboration and owner journeys. Gate credentials must not appear in
   source, logs, URLs, screenshots or this receipt.

`/__acceptance/health` is an **ungated readiness check** with a database probe.
It does not prove gate access, application sign-in, permissions or persistence.
Protected status confirms source/scope only after valid gate access; it does
not replace the signed-in journeys. Local fixture/CI/browser-width evidence
does not establish hosted acceptance or physical-device behavior. The host
smoke does not itself assert absence of optional migration 022/023 tables;
retain any such schema readback as a separately scoped observation.

## Production boundary

The last confirmed paired production source remains
`13b27539764f42736e4cdd5f40bdf9d9d3026302` (**`13b2753`**). This QA refresh neither
promotes the interactive candidate nor changes production backend, frontend,
venue publication or provider configuration. Production rollout requires its
own accepted exact source and paired backend/frontend receipt.
