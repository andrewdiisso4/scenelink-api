# Mail identity and transport configuration

This preparation centralizes existing identity settings. It does not select a
new inbox or provider, provision an address, change DNS or credentials, enable
mail, or alter the isolated QA recipient guard. No real email is sent by the
offline tests.

## Address roles

| Setting | Purpose | Existing default |
| --- | --- | --- |
| `SUPPORT_EMAIL` | Public support address in templates and the default Reply-To for SMTP and optional signup Resend mail. Use a working, monitored inbox. | `info@scenelink.app` |
| `CONTACT_FORWARD_TO` | Private destination for contact and business-interest notifications. It need not be the public support address. | `SUPPORT_EMAIL` |
| `FROM_EMAIL` | Visible SMTP sender permitted by the outgoing provider. | `SMTP_USER`, then `info@scenelink.app` |
| `FROM_NAME` | SMTP sender display name, encoded separately from its mailbox. | `SceneLink` |
| `SMTP_USER` / `SMTP_PASS` | Outgoing transport login and credential. An API-style login is not a mailbox. | No new default |

Set `FROM_EMAIL` explicitly when the SMTP login is not an email address. Changing
the sender does not change the support inbox, and changing support does not
change SMTP authentication. These compatibility defaults do not establish that
the old inbox still exists. A replacement must be chosen and checked separately.

## Reply behavior

- SMTP messages without an explicit `replyTo` now use `SUPPORT_EMAIL`, including
  verification, recovery, newsletter confirmation and contact acknowledgments.
- Contact and sales notifications retain their explicit customer Reply-To, so
  an operator's reply goes back to the person who submitted the message.
- Optional Resend signup mail uses the same configured support/default or an
  explicit Reply-To. Its sender stays `SceneLink <hello@mail.scenelink.app>`;
  `FROM_EMAIL` and `FROM_NAME` do not override that fixed sender.

Effective From and Reply-To values must be single plain mailbox strings, not
comma/semicolon lists, display-name forms, address groups or control characters.
Use `FROM_NAME` for the SMTP display name. Surrounding ordinary spaces on a
mailbox are trimmed. A malformed effective identity returns
`{ok:false,error:'Mail identity is invalid'}` before transport/provider access;
it is not silently replaced with another address.

Identity validation is performed when sending, not by throwing during startup.
`isReady()` and purpose-specific readiness still describe the existing transport
configuration; they do not prove identity validity, delivery or a working inbox.
Recipient routing and `CONTACT_FORWARD_TO` retain their existing behavior. This
patch does not introduce a new general recipient policy.

## Transport and acceptance boundaries

SMTP selection still uses the existing `EMAIL_PROVIDER`, `SMTP_HOST`,
`SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER` and `SMTP_PASS` settings. Setting only mail
identity cannot enable a transport. Invalid identity cannot cause fallback from
selected Resend to SMTP.

The optional Resend transport remains limited to `signup-welcome` and
`newsletter-confirm`, with its existing key, welcome cutoff, single-recipient
check and no-retry behavior. Verification and password recovery remain on the
configured SMTP path. The QA overlay remains disabled except for its separately
approved, exact one-inbox verification canary.

When an inbox is selected, separately update the site's hardcoded contact copy
and controller sources, regenerate their bundled assets/cache references, and
review the QA canary's exact recipient literal and rejection tests. Runtime
`SUPPORT_EMAIL` does not rewrite the static website. This backend preparation
changes none of those assets or gates.

Before claiming readiness, verify permitted sender configuration and actual
inbox arrival, Reply-To behavior, confirmation/recovery links and contact-form
forwarding on the approved environment. SMTP/provider acceptance and stored
contact-form receipt are separate from inbox delivery. Keep credentials and
token-bearing links out of logs and reports.

## Offline verification

`qa/mail-identity.test.cjs` compiles SMTP MIME with Nodemailer's in-memory
transport and injects Resend responses. It covers independent sender/login,
default and explicit Reply-To, existing fallbacks, malformed identity rejection,
unchanged readiness, fixed sender/purpose restrictions and disabled transports.
It is not real-provider or inbox evidence.
