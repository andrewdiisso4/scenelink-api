# SceneLink signed-in verification canary

This QA-only overlay now targets the exact PR #80 integrated product build, commit
`6a1c8148a0d15300d10cf2fb7b4f011bccc0a896`, retaining the deployed PR #74
gate and mail controls. See `docs/QA_CORE_REFRESH_20261130.md`. It changes no application source,
built frontend or production migration. Never merge or deploy it to production.
It composes a narrow verification adapter in the isolated startup process; the
ordinary mailer remains disabled for welcome, recovery, newsletter, support and
admin. This is evidence only about account-verification mail on a synthetic
test instance, not production email or full release readiness.

- Target is the existing private PR55-named Render QA service with exact checked
  revision, its dedicated fictional-only QA database, one service instance and
  auto-deploy off. Check the deployed overlay SHA and the gated QA status; use an
  exact SHA deploy if staging this overlay, not Deploy latest or a proxy to prod.
- Stage default-off first; check access, exact revision and all provider flags.
  Use only a disposable QA account whose email is the previously nominated
  mailbox. Obtain fresh short-lived, send-only credentials restricted to the
  verified SceneLink sender domain through the approved secret route. Never
  reuse a production key, enter one in chat, or store it in the repository.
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
