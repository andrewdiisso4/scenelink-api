# Remaining mail and account acceptance

This runbook was checked against product source
`2131dcd28de3afd0a65020fa0e15ce632c810cff` and the protected QA composition
`a0ffd549c8a246f742ccfb0df767d96ce491c7e5`. These are inspection baselines, not
instructions to deploy either revision. For every live run, record and compare
the approved release receipt, actual deployment revision and running source
identifier. Later code changes require the corresponding reviewed CI evidence.

The intended mail arrangement is a monitored Zoho `support@scenelink.app` inbox,
a restored `info@scenelink.app` alias delivering to that inbox, and Resend SMTP
for application transactions. This document does not establish that any of them
has been provisioned or configured. It changes no provider, DNS, credential,
hosting setting, account or mail guard, and authorizes no bulk mail.

## 1. Provisioning and private inputs

Use the selected providers' current setup screens and verified domain records.
Do not guess SMTP endpoints, copy a personal mailbox into configuration, or
assume that an outgoing service also provides an inbox.

| Item | Required value or evidence | Handling |
| --- | --- | --- |
| Human inbox | Working `support@scenelink.app`, with an assigned operator who can receive and reply | Mailbox/admin sign-in through its secure interface; no passwords or recovery codes in chat, code or receipts |
| Compatibility alias | `info@scenelink.app` delivers to the monitored inbox | Confirm actual receipt; an alias shown in a console alone is insufficient |
| Domain setup | Authorized DNS access and provider-confirmed receiving/sending configuration | Inspect the existing records before applying the provider's exact reviewed changes |
| SMTP connection | Provider-issued host, port, TLS requirements, login and credential | Store credentials only in the approved hosting secret interface; never in the repository |
| Visible sender | An explicitly selected `FROM_EMAIL` permitted by the outgoing provider; `FROM_NAME` is a separate display name | An SMTP login may not be an email address; do not rely on the legacy login-to-From fallback |
| Public replies | `SUPPORT_EMAIL=support@scenelink.app` after the inbox works | The application uses this as the default Reply-To and in mail support copy |
| Team notifications | Reviewed `CONTACT_FORWARD_TO`, or its support default | This is a private forwarding destination, not a public configuration endpoint |
| Link origin | Exact approved HTTPS `APP_BASE_URL` served by the same application/database that issues the token | A valid-looking link to another environment is not an acceptance result |
| QA access | Existing gate credential and disposable test-account credentials | Keep separate from production and provider credentials; do not reset existing fixtures to obtain access |
| Verification canary credential | Fresh short-lived send-only Resend API credential restricted to the approved sender domain | Separate from the selected production SMTP configuration; use the existing secure secret route |

The compatibility alias lets existing public `info@` links remain usable without
an immediate frontend rebuild. It does not change an account's registered email:
confirming a link sent to an `info@` account verifies that account, not a different
account registered as `support@`. Each real account still requires its own proof;
do not mark the existing account population verified in bulk.

See [mail identity configuration](mail-identity-configuration.md) for current
defaults and validation. Runtime support settings do not rewrite static contact
copy. Other published role addresses, including careers and legal, require a
working destination or a separately reviewed content change.

## 2. Check the welcome queue immediately before enabling SMTP

The normal web process starts the welcome dispatcher, and signup schedules it.
Enabling SMTP therefore affects eligible pending welcome jobs as well as future
signups. This behavior predates this release. An earlier zero-job observation is
not a substitute for a fresh check at activation time.

Use the already verified intended database through the approved read-only
connection. Confirm database identity and table presence first:

```sql
SELECT current_database() AS database_name,
       to_regclass('public.signup_welcome_emails') IS NOT NULL AS welcome_queue_exists;
```

Only after confirming the intended target and schema, obtain aggregate counts:

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SELECT COUNT(*)::bigint AS total_jobs,
       COUNT(*) FILTER (WHERE status = 'pending')::bigint AS pending_jobs,
       COUNT(*) FILTER (WHERE status = 'sending')::bigint AS sending_jobs,
       COUNT(*) FILTER (WHERE status = 'unknown')::bigint AS unknown_jobs,
       COUNT(*) FILTER (WHERE status = 'accepted')::bigint AS accepted_jobs,
       COUNT(*) FILTER (WHERE status = 'cancelled')::bigint AS cancelled_jobs
FROM public.signup_welcome_emails;
COMMIT;
```

Record only the target confirmation, time and counts. Do not retrieve recipient
addresses, hashes, account IDs, bodies or tokens. If pending work exists, resolve
its intended delivery scope before activation. Do not delete jobs, reset
`sending`/`unknown` jobs, or call the production/shared-QA dispatcher as a test.

`RESEND_SIGNUP_WELCOME_NOT_BEFORE` belongs to the optional Resend **HTTP** signup
transport. It is not a cutoff for ordinary SMTP. Configuring Resend SMTP does
not automatically select that optional HTTP transport. Confirm the intended
transport selection so welcome mail is tested through the actual launch path.

## 3. Reuse the existing exact-recipient verification canary

The current QA overlay can be used unchanged once the restored `info@` alias is
working. It accepts only that literal recipient, the existing QA
service/database/origin, a fixed verification message, and one durably claimed
provider attempt. Do not substitute `support@` in its environment variable:
the existing guard correctly rejects a different recipient.

Follow `qa/acceptance/VERIFICATION_CANARY.md` from the reviewed QA source and
check the actual deployment receipt before arming. The existing variables are
`ACCEPTANCE_RESEND_MODE`, `ACCEPTANCE_RESEND_RECIPIENT`,
`ACCEPTANCE_RESEND_UNTIL`, `ACCEPTANCE_RESEND_RUN` and
`ACCEPTANCE_RESEND_KEY`. The mode is `one-verification`, expiry is at most one
hour, and the run ID is newly generated 32-character lowercase hex. These are
activation inputs, not values to prefill or commit during preparation.

1. Unlock the intended QA environment and check its source and disabled provider
   status. Use a disposable, controlled account registered as `info@`; leave
   existing fixture identities and content unchanged.
2. While signed in as that account, request verification through the normal
   account banner. The canonical route is `POST /api/auth/verification/request`.
   It derives the recipient from the authenticated account, not a supplied email.
3. Record provider acceptance separately from actual arrival in the monitored
   inbox. Inspect the recipient, sender, subject and destination origin without
   saving the token-bearing link or raw message to the repository.
4. Open the actual inbox link. The QA verification landing remains token-free on
   the network; confirmation still needs the same-origin access gate. Confirm
   once and check that reuse fails.
5. Sign in again. Check that `/api/auth/me` reports the account as verified and
   the prior session is rejected. Save one existing fictional venue, reload,
   then check a fresh server read and another sign-in/reload. A changed button or
   localStorage entry alone is not persistence evidence.
6. Revoke the temporary key, remove the canary variables using Save and deploy
   on the exact approved QA revision, and verify mail is off. Do not use Restart
   to apply changed environment values. Keep the durable attempt ledger intact.

A failed or ambiguous attempt is spent; do not retry it under another run ID.
The canary's fixed sender is `SceneLink QA <verify@mail.scenelink.app>`. It uses
the Resend HTTP API, so its success proves the guarded verification journey and
inbox path, not production SMTP, welcome, recovery or the entire user population.

## 4. Remaining SMTP acceptance needs a concrete isolated target

There is no live SMTP acceptance operator supplied by this runbook. Provision
and review the exact target before implementing or arming one. The existing
QA overlay must remain unchanged during this preparation:

- SMTP credentials are removed and the ordinary mailer is disabled.
- Every forgot-password path returns an explicit unavailable response.
- Welcome sending is unavailable; existing fixture queue rows are not a test
  delivery list.
- Only `/verify-email.html` has the public cross-site inbox landing exception.
  A cross-site `/reset-password.html` navigation is rejected by the gate.

Those restrictions are intentional isolation, not a production recovery defect.
Do not bypass them by directly minting a token in another database, pointing a
synthetic link at the hosted QA origin, or claiming that pasting a URL into an
already unlocked page proves an actual inbox-click journey.

The smallest future live test target needs an approved isolated HTTPS origin,
its own database with no unrelated accounts or welcome jobs, the reviewed product
source, one controlled recipient, and temporary provider credentials. Tokens
must be issued and consumed by that same application/database. A separate
review is required for any new live sender or reset-landing capability; changing
the shared QA mail guards is not part of this preparation.

Any proposed test harness must have a preparation mode that performs zero
provider requests and zero writes, plus offline injected-transport tests. A
database identity/schema/occupancy check may use a read-only transaction. Before
live use, it must bind the exact source, target, recipient and SMTP identity;
claim a durable attempt before sending; cap each approved purpose to one
attempt; redact secrets and links; and refuse automatic retries after an
ambiguous outcome. It must not be mounted in the production server or start a
dispatcher against a shared queue.

### Required SMTP checks after that target is approved

| Purpose | Action and evidence |
| --- | --- |
| Welcome | Create the controlled account through canonical signup; observe one durable queue job and one permitted SMTP attempt. Inspect actual inbox HTML, plain text, blocked-image behavior, support Reply-To and useful links. The welcome must not claim to verify the account. Another login must not create or send another welcome. |
| Verification | Request and receive the real verification email through the selected SMTP path. Follow its actual link, confirm once, reject reuse, sign in again and repeat protected-save/readback checks. The existing HTTP canary does not replace this SMTP transport check. |
| Recovery | Request recovery for the same controlled account. Receive the real message and follow its actual reset link to the same isolated origin/database. Confirm HTML and plain text preserve the complete fragment-bearing link. Set a new test password, reject token reuse and the old password, verify prior sessions are rejected, then sign in with the new password and confirm the saved venue remains. |

Verification links currently last 24 hours; reset links last one hour. Do not
wait for those windows in a live test or alter real token rows to manufacture
expiry evidence; expiry and concurrency faults are covered by isolated tests.
The recovery endpoint's generic HTTP 202 response intentionally avoids account
enumeration and does not establish delivery. Mailer readiness also does not
establish SMTP authentication, sender permission, provider acceptance or arrival.

Contact-form forwarding and an operator's reply to the submitting address need
a separate bounded support check. A stored contact message or the current
`email_confirmation` readiness field does not prove that the team received it.
Do not expand a verification/welcome/recovery budget into campaigns, newsletters
or unrelated notifications.

## 5. Receipt and launch scope

Record the actual product/frontend/QA source identifiers, environment label,
test time, CI reference, transport used, attempt counts, safe response outcomes,
queue status categories, observed inbox arrival and completed account actions.
Use test-role labels instead of user IDs. Keep passwords, provider keys, cookies,
JWTs, raw mail, recipient/account hashes and token-bearing links out of committed
evidence. A browser screenshot must not expose those values.

Keep these conclusions separate:

| Evidence | What it establishes |
| --- | --- |
| Offline MIME, route and native-database tests | Template correctness and controlled account/session/queue behavior |
| Provider/SMTP acceptance | The provider accepted that attempt; not inbox arrival |
| Observed inbox message | Delivery to the controlled mailbox; not successful confirmation or recovery |
| Confirmation/reset followed by fresh sign-in | The tested account completed that flow and earlier credentials/sessions were rejected as expected |
| Fresh server read plus reload/sign-in | The tested saved data persisted for the current account |

Email/password signup, verification, recovery, saved-data persistence and a
working support route are core account launch requirements. Welcome delivery is
part of the advertised signup experience and needs its own honest evidence.
Google/Apple sign-in, uploaded-photo cleanup, AI and other providers retain
separate acceptance gates if enabled; they are not prerequisites for testing the
email/password path. Native signing, physical-device behavior and App Store
submission checks are separate from this web/mail runbook. Do not report any
untested enabled feature as complete.
