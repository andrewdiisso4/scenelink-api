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
