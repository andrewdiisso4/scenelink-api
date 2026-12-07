# SceneLink signed-in verification canary

This QA-only overlay composes the reviewed product release with the existing
gate and mail controls. This document does not pin a product commit or establish
which revision is deployed. Never merge or deploy the overlay to production.
It composes a narrow verification adapter in the isolated startup process; the
ordinary mailer remains disabled for welcome, recovery, newsletter, support and
admin. This is evidence only about account-verification mail on a synthetic
test instance, not production email or full release readiness.

- Before arming, compare the exact full QA commit in the approved deployment
  receipt, the selected Render deployment's source commit, and the running
  `/__acceptance/status` `sourceCommit` (derived from `RENDER_GIT_COMMIT`). They
  must agree. Record the reviewed product source and CI evidence from that
  composition's receipt as well. A branch name, old PR reference, this file's
  presence or a successful health check does not identify the deployed build.
- Target is the existing private PR55-named Render QA service with exact checked
  revision, its dedicated fictional-only QA database, one service instance and
  auto-deploy off. Check the deployed overlay SHA and the gated QA status; use an
  exact SHA deploy if staging this overlay, not Deploy latest or a proxy to prod.
- Stage default-off first; check access, exact revision and all provider flags.
  Use only a disposable QA account whose email is the exact allowlisted
  `info@scenelink.app` mailbox. If this address is restored as an alias to a
  monitored inbox, confirm actual delivery to that inbox before arming; the
  account and envelope recipient still remain `info@scenelink.app`. A different
  recipient requires a separately reviewed guard/test change, not an environment
  substitution. Obtain fresh short-lived, send-only credentials restricted to the
  verified SceneLink sender domain through the approved secret route. Never
  reuse a production key, enter one in chat, or store it in the repository.
- With the existing gate unlocked, read `GET /__acceptance/mail-readiness` before
  choosing a run ID. This private diagnostic uses a bounded, read-only database
  transaction and returns only target/marker checks, ledger presence/count/times,
  the fixed recipient's account counts, and verification-token counts/times. It
  creates no tables, changes no records and cannot send. Missing tables have
  unknown (`null`) counts; an absent ledger is valid before the first arm. A
  mismatched or incomplete target returns unavailable without reading accounts
  or ledger rows. Reconcile any prior claim with its approval/provider receipt.
  Require exactly one matching account and one eligible password account; do
  not reset a verified account or retry a spent attempt under a new run ID.
  Token counts cover the database's 60-second/five-per-hour limits, not the
  process-local ten-request-per-hour limiter. This is diagnostic evidence, not
  a claim that sending or inbox delivery is ready. If staging only a credential,
  also set `ACCEPTANCE_RESEND_MODE=off`; a lone key is invalid partial config.
- Set the `ACCEPTANCE_RESEND_` variables MODE (`one-verification`), RECIPIENT
  (the single preapproved SceneLink mailbox), UNTIL (UTC, at most one hour),
  RUN (new unpredictable 32 lowercase hex characters), and KEY on this exact
  QA service. The variables are removed from process environment at startup.
  A successful durable claim precedes the only provider call. Ambiguous or
  failed attempts count and must never be replayed with a new run ID.
- Record exactly one attempt, real inbox receipt, one gated confirmation, replay
  rejection, and fresh login plus protected local write/readback. Confirm that
  the previous verified session can no longer write; verify no other mail type
  or model was used. Keep logs redacted and never surface a token or inbox link.
- Revoke the temporary key, remove all canary variables using Render's Save and
  deploy on this exact revision, and verify mail is off. Never use Restart
  service to apply disarmed config. The single-run ledger stays in the QA DB,
  contains only the run ID and claim time, and is not a prod migration.
