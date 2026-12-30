# Owner setup for this directory release

This change does not deploy, does not write production venue rows, and does not import listings. Deploy the Render API before the matching Netlify build, the same paired order as `RELEASE_CHECKLIST.md`.

## What ships

- `/careers` and `/careers.html` redirect to `/about` with HTTP 301. The Careers page is deleted.
- Press no longer offers downloads that were never sent. Media mail is `info@scenelink.app`.
- `/venues/<slug>` is HTML from the API, with title, description, canonical, Open Graph, and schema.org JSON-LD. Netlify proxies it to Render. Unverified facts stay visible and labeled, and they are left out of JSON-LD.
- `/sitemap.xml` is a sitemap index. Static pages and neighborhood routes are in `/sitemap-pages.xml`. Active venue URLs are generated at `/sitemap-venues.xml` by the API.
- Neighborhood routes: `/neighborhoods/back-bay`, `north-end`, `seaport`, `south-end`, `cambridge`, `fenway`, `beacon-hill`, `downtown`.
- Explore and Nightlife can filter `open_now=1`. A venue is included only when stored hours say it is open in `America/New_York`. Missing or unreadable hours are unknown, not open.
- Venue enrichment writes a reviewable JSON diff and, only when explicitly asked, rows in `venue_enrichment_batches` / `venue_enrichment_fields`. It does not update `venues`.

## Venue enrichment

The command reads a JSON file you export. It does not connect to the production database.

```sh
node src/operations/venue-enrichment.cjs report --input venues.json --out missing.json
node src/operations/venue-enrichment.cjs stage --input venues.json --fixtures provider-fixtures.json --out diff.json
node src/operations/venue-enrichment.cjs stage --input venues.json --live --out diff.json
```

`--live` calls a provider only when its key is set. A missing key skips that provider. Name mismatches are dropped. The diff does not copy ratings.

Optional environment variables for `--live`:

- `GOOGLE_PLACES_API_KEY` — already used by `/api/photo`. Places API (New) Text Search.
- `YELP_API_KEY` — Yelp Fusion bearer token.
- `FOURSQUARE_API_KEY` — Foursquare Places API v3 key.

To load a diff into staging tables, apply migration `migrations/020_venue_enrichment_staging.sql` on a localhost database named `scenelink_staging_*`, `scenelink_import_*`, or `scenelink_test_*`, then:

```sh
NODE_ENV=development SCENELINK_ALLOW_ENRICHMENT_STAGING=yes \
STAGING_DATABASE_URL=postgresql://USER@127.0.0.1:5432/scenelink_staging_review \
node src/operations/venue-enrichment.cjs write-staging --diff diff.json
```

The API process also applies migration 020 on startup. That creates empty tables. It does not call providers and it does not change venue rows. Publishing a reviewed field still requires the existing reviewed-fact flow (`field_provenance` with `status: "reviewed"`). Until that happens, the site labels the field unverified.

A field is verified in the UI only when that reviewed provenance still matches the stored value.

## Promoted placement

No charge is created unless all of these are set:

- `STRIPE_SECRET_KEY`
- `STRIPE_PROMOTED_PRICE_ID` — a one-time Stripe Price
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_SUCCESS_URL` and `STRIPE_CANCEL_URL` — both `https` URLs

`GET /api/business/promotion-billing` reports whether that set is complete.

`POST /api/business/promotion-checkout` with a business session and `{ "venue_id": "<owned venue uuid>" }` opens a Stripe Checkout session. `POST /api/business/stripe-webhook` verifies the Stripe signature. A paid `checkout.session.completed` event marks that owned, claimed venue `featured`. It does not create a subscription and it does not turn the flag off when a period ends. Leave the variables unset until you want that behavior.

## Welcome email

Signup already queues one welcome in the same database transaction as the new account, then a background worker sends it. Login does not send another. A failed send does not fail signup. The worker uses the SMTP transport already configured on `scenelink-api-prod`: `EMAIL_PROVIDER=godaddy-m365`, host `smtp.office365.com`, port `587`, authenticated mailbox `info@scenelink.app`. Do not set `SIGNUP_MAIL_TRANSPORT=resend` on that service. That switch turns welcome mail off SMTP.

Required for welcome, email verification, and password reset:

- `EMAIL_PROVIDER` — `godaddy-m365` for the current Microsoft 365 mailbox
- `SMTP_HOST` — `smtp.office365.com`
- `SMTP_PORT` — `587` (or `465`). Port `25` is blocked on Render.
- `SMTP_SECURE` — `false` on port 587, so STARTTLS is used. `true` only for port 465.
- `SMTP_USER` — `info@scenelink.app`
- `SMTP_PASS` — the mailbox password or app password. Render only. Never commit it.
- `FROM_EMAIL` — `info@scenelink.app`. Microsoft 365 rejects a From address the mailbox is not allowed to send as. `SMTP_FROM` is used only when `FROM_EMAIL` is empty.
- `FROM_NAME` — `SceneLink`
- `REPLY_TO_EMAIL` — mailbox that should receive replies. Falls back to `SUPPORT_EMAIL`, then `info@scenelink.app`.
- `SUPPORT_EMAIL` — `info@scenelink.app`
- `APP_BASE_URL` — `https://scenelink.app`

With those SMTP values missing, the process logs `[mailer] SMTP is not configured` and skips the send. Signup still returns success. The welcome row stays `pending` until SMTP is available. A send whose outcome is uncertain stays `unknown` and is not sent again.

Verification and password reset use this same SMTP transport. They are not sent through the optional Resend signup switch. Password reset includes the link in the plain-text part. Verification is HTML plus plain text; the link is the first URL in the text part.

### Sender DNS for scenelink.app

Checked against public DNS on 2026-12-09. Nameservers are NS1 (`dns1.p07.nsone.net` and `dns2` through `dns4`). Do not add a second SPF or DMARC record.

- MX is Zoho: `10 mx.zoho.com`, `20 mx2.zoho.com`, `50 mx3.zoho.com`. Inbound mail is not Microsoft 365.
- SPF on `scenelink.app` is one TXT: `v=spf1 include:zohomail.com include:secureserver.net -all`. It does not include `spf.protection.outlook.com`. Mail the API sends through `smtp.office365.com` will fail SPF until that include is merged into this same record. Keep the Zoho and GoDaddy includes if those services still send. The replacement is one TXT: `v=spf1 include:zohomail.com include:secureserver.net include:spf.protection.outlook.com -all`.
- DKIM: no TXT or CNAME was published at `zoho._domainkey`, `selector1._domainkey`, `selector2._domainkey`, `k1._domainkey`, `s1._domainkey`, or `s2._domainkey`. Turn on DKIM for the Office 365 mailbox and publish the CNAME records that dashboard shows. Selector names come from that page, not from this doc.
- DMARC on `_dmarc.scenelink.app` is `v=DMARC1; p=none`. It has no aggregate mailbox. Add `rua=mailto:info@scenelink.app` only after that mailbox exists. Leave `p=none` until SPF and DKIM both pass for a real welcome; then `quarantine` or `reject` is a later change.

Office 365 SMTP also requires SMTP AUTH to stay enabled for `info@scenelink.app`. The API log line `mailer ready` means the SMTP settings were loaded. It does not mean a message was accepted.

## AI concierge

Chat still works with no model key. It searches the venue directory and does not invent a reply.

To answer with the model, set both of these on the API service. Do not put the key in the frontend or in git.

- `CONCIERGE_LLM_ENABLED=true`
- `OPENAI_API_KEY` — server-only key for the existing OpenAI Responses API

Optional:

- `OPENAI_MODEL` — defaults to `gpt-4o-mini`
- `OPENAI_BASE_URL` — an OpenAI-compatible Responses host, without a trailing path. The API posts to `{OPENAI_BASE_URL}/responses`.
- `OPENAI_TIMEOUT_MS` — defaults to `12000`

The model can call venue search only. A recommendation is returned only when that search returned the venue. Neighborhood, category, price, hours, vibe, and tags come from the stored row. Missing values are described as not listed. `is_open_now` stays null. If the key is missing, the flag is off, or the provider errors or times out, the same directory search answers and the response says the assistant was not used.

The older allowlist (`CONCIERGE_AI_PILOT_ENABLED` and `CONCIERGE_AI_PILOT_USER_IDS`) is unchanged. Leave it unset for the public directory-backed concierge.

## Deploy

1. Do not run imports or `write-staging` against production.
2. Deploy this API commit to the production Render service (`scenelink-api-prod`) with auto-deploy still off. Confirm `/api/health` and that migration 020 applied.
3. Publish the matching Netlify build of `web/frontend` for site `scenelink`, branch `main`, only after that API is serving `/venues/<slug>` and `/sitemap-venues.xml`.
4. Check `/careers` redirects to `/about`, a known venue URL returns HTML, a neighborhood page loads directory results or an empty state, and Explore open-now does not spin on “Loading…”.
