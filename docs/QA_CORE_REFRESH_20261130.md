# Existing private QA refresh for the combined core

This is a QA-only source composition. Never merge this overlay into the product
or deploy it to production. The product baseline is PR #80 commit
`6a1c8148a0d15300d10cf2fb7b4f011bccc0a896`, tree
`b0b93554e03c846b7478c8e5f044becdce6a3b54`. The runtime overlay is copied
unchanged from deployed PR #74 commit
`4bfe124fc16700b8e28fb4a534ff6a85f964f847`, whose original product parent was
`2e62304154cde04be5ddcd5e96ce291e1fc3ddbd`.

All application, frontend, migrations, dependency manifests, and workflow bytes
remain identical to PR #80. Only acceptance controls/tests and runbooks differ.
The older `PAIRED_PRIVATE_ACCEPTANCE_20261129.md` describes the original pairing;
this document identifies the current product baseline. No deploy, remote write,
environment edit, secret access, provider request, or hosted database mutation
was performed while preparing this composition.

## Existing service evidence

Read-only Render service/deploy/log inspection on November 30, 2026 established:

| Setting | Observed value |
| --- | --- |
| Workspace | `tea-d7aoksma2pns73dv3iog` |
| Service | `srv-dc554oc9v7es7397jsu0` |
| Name | `scenelink-release-qa-20261123-pr55-sf75` |
| Origin | `https://scenelink-release-qa-20261123-pr55-sf75.onrender.com` |
| Database host | `dpg-dc554b49v7es7397imug-a` |
| Database name | `scenelink_release_qa_20261123_pr55` |
| Configured branch | `qa/profile-social-pr55-20261128` |
| Build command | `npm ci --omit=dev --ignore-scripts` |
| Start command | `node qa/acceptance/start.cjs` |
| Health path | `/__acceptance/health` |
| Automatic deploys | Off |
| Instances | One |
| Current live deploy | `dep-dc6a02l6e07s73d9k1b0` |
| Current live source | `4bfe124fc16700b8e28fb4a534ff6a85f964f847` |

The 17:23:37 UTC database startup log confirmed the dedicated host and database
above without exposing connection credentials. The 17:23:39 UTC startup log reported fictional data only, other providers
disabled, and verification mail off for that source. The configured branch's
observed tip was `e39d388befcf2b7870d0f75df82411ffb1071c36`, which is not the
live source or this refresh. Do not use **Deploy latest commit** or the connector's
generic deploy trigger: that trigger cannot specify a commit.

The existing configuration contract uses `NODE_ENV`, `NODE_VERSION`,
`ACCEPTANCE_MODE`, `ACCEPTANCE_ENVIRONMENT_ID`, `DATABASE_URL`,
`ACCEPTANCE_DB_HOST`, `ACCEPTANCE_DB_NAME`, `JWT_SECRET`,
`ACCEPTANCE_ACCESS_SECRET`, and `ACCEPTANCE_FIXTURE_PASSWORD`, plus Render's
`RENDER_SERVICE_NAME`, `RENDER_SERVICE_ID`, `RENDER_EXTERNAL_URL`,
`RENDER_GIT_COMMIT`, and listening `PORT`. These names come from the launcher
and existing Blueprint; no live secret-value inventory was requested. Preserve
the existing bindings and independently generated gate/account credentials.
The optional `ACCEPTANCE_RESEND_MODE`, `ACCEPTANCE_RESEND_KEY`,
`ACCEPTANCE_RESEND_UNTIL`, `ACCEPTANCE_RESEND_RUN`, and
`ACCEPTANCE_RESEND_RECIPIENT` remain disarmed. This refresh does not authorize a
mail send or require new credentials.

## Refresh path

1. Publish this reviewed QA tree on a separate QA branch and record its resulting
   full commit SHA. Verify that all non-overlay bytes still match the product
   baseline above. Require the existing CI workflow to pass on that exact tree.
2. On the **existing** service's Render Deploys page, select **Manual Deploy →
   Deploy a specific commit** and supply that published QA SHA. This route can
   deploy a commit from the linked repository without changing the configured
   branch. Keep automatic deployment off. Do not create or apply a Blueprint,
   replace database bindings, change env values, or use a production frontend.
   [Render's exact-commit deploy documentation](https://render.com/docs/deploys#deploying-a-specific-commit)
   describes this route.
3. Confirm the resulting live deployment's source SHA, `/__acceptance/health`,
   and the sanitized startup scope. Through the existing outer gate, verify
   `/__acceptance/status` reports the same SHA, `fictional-only`,
   `disabled-not-tested` for mail/model, and disabled imports/service workers.
   Never bypass the gate or expose its credential to inspect status.
4. Repeat the signed-in consumer, friendship, private-plan invite/accept/vote,
   logout/reopen, and business-location journeys through that origin. Fixture
   edits and deleted accounts persist across restart; do not reseed or reset
   passwords to make a journey pass. Record the actual source and observed
   outcomes. Physical-device and real-provider acceptance remain separate.

## Isolation and validation

The existing guard validates the dedicated service/origin, database host/name,
and durable environment marker, refuses `.env`, strips external credentials and
`RUN_ALL_SQL_MIGRATIONS`, and fences outbound HTTP. The same gate enforces its
cookie, same-origin writes, no-store responses, and restrictive CSP. The public
verification landing contains no account data; confirmation still requires the
gate. Its inherited one-attempt mail exception remains default-off.

Local validation passed 15/15 wrapper/mail-boundary tests and all seven native
PostgreSQL 18.3 host smoke groups, including real gate/API routing, account role
boundaries, explicit private-plan invitation and voting, logout/reopen, persisted
edits after restart, and rejection of foreign database markers. A further native
readback confirmed ordinary startup creates neither migration 022 nor 023
tables. The existing prefix guard removes Apple lifecycle/worker configuration
and Cloudinary configuration. Both new cleanup workers remain explicit CLI
operations and are not started by this web launcher.

These checks used only local fictional fixtures with no external provider
requests. They do not establish hosted acceptance of this new source. Real
email, Google/Apple, media upload/cleanup, public venue publication, worker
operation, production rollout, and physical-device acceptance are still open.
