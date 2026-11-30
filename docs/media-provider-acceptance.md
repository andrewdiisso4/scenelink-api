# Media provider acceptance operator

This operator makes the outstanding Cloudinary observation executable on an approved, **dedicated staging database and staging product environment**. It has not been run against a real provider during development. Its native regression suite uses PostgreSQL and injected provider responses; that is not real Cloudinary acceptance.

The bounded cycle creates one generated 128×128 checkerboard, saves a durable upload intent before network work, uploads through the existing signed adapter, checks the Admin API ownership lookup, refuses a lookup with the wrong ownership proof, records the returned moderation category, queues cleanup, runs one worker job scoped to that generated intent, and checks provider absence after acknowledged destruction. It never accepts a caller file, URL, asset identifier, user identifier, or deletion target.

It deliberately leaves the image unattached. Signed-in avatar upload/readback, replacement, account deletion, mobile upload, CDN/backup retention and a deployed worker schedule remain separate acceptance observations. The existing native lifecycle suite covers transactions and races; this operator does not claim those hosted journeys passed.

## Prepare the isolated target

Use a checkout with no repository or working-directory `.env`. Supply secrets through the approved environment mechanism, never shell arguments, checked-in files or chat. The operator never loads `.env` and never falls back to application `DATABASE_URL` or `CLOUDINARY_URL`.

| Environment variable | Required value or purpose |
| --- | --- |
| `MEDIA_ACCEPTANCE_DATABASE_URL` | Explicit PostgreSQL host, port, user and database; no URL query/fragment overrides. Database name must be `scenelink_media_acceptance_` followed by 1–32 lowercase letters, numbers or underscores, and must not contain a `prod` or `production` name component. |
| `MEDIA_ACCEPTANCE_TLS_MODE` | Defaults to `verify-full`. `disable` is accepted only for a literal-loopback fixture database. |
| `MEDIA_ACCEPTANCE_CLOUDINARY_URL` | Reviewed **staging** Cloudinary credentials. |
| `MEDIA_ACCEPTANCE_UPLOAD_PRESET` | Reviewed staging signed upload preset. |
| `MEDIA_ACCEPTANCE_EXPECTED_CLOUD` | Independently verified staging cloud name; must match the selected credentials. |
| `MEDIA_ACCEPTANCE_PRODUCTION_CLOUD` | Independently verified production cloud name, used as an explicit exclusion. It must differ from staging. Naming/acknowledgement does not establish ownership; the configuration owner must verify these bindings. |

The target must already contain the reviewed application schema and explicit migration022. This operator never installs a migration, creates a database or changes provider settings. `run` refuses any existing application rows, including prior acceptance receipts and jobs; only `launch_schema_versions` rows are allowed. Use a fresh dedicated target for a new cycle. Never clear unresolved cleanup work to make another run eligible.

```sh
node src/operations/media-provider-acceptance.cjs prepare
```

`prepare` uses a read-only database transaction, performs **zero provider requests and zero writes**, checks the database identity/schema/empty state and emits sanitized target, provider and source SHA-256 fingerprints. The provider fingerprint binds the cloud, API key identity, preset and production-cloud exclusion, without printing their values. Review the actual selected configurations through their approved management surfaces; the hashes do not prove a cloud is staging.

## Run one owned fixture

After reviewing that concrete preparation result, set these non-secret environment values exactly:

| Environment variable | Value |
| --- | --- |
| `MEDIA_ACCEPTANCE_CONFIRM` | `owned-fixture-in-isolated-staging` |
| `MEDIA_ACCEPTANCE_TARGET_SHA256` | `target_sha256` from the reviewed preparation |
| `MEDIA_ACCEPTANCE_PROVIDER_SHA256` | `provider_sha256` from the reviewed preparation |
| `MEDIA_ACCEPTANCE_SOURCE_SHA256` | `source_sha256` from the reviewed preparation |

```sh
node src/operations/media-provider-acceptance.cjs run
node src/operations/media-provider-acceptance.cjs status
```

An omitted command does nothing. Unarmed `run` refuses before opening a database connection. `status` needs only the dedicated database configuration; it is read-only and never uses provider credentials. It reports state/category counts, age, attempts, due jobs, expired leases and unqueued intents, without URLs, object IDs, ownership proofs, account identifiers or secrets.

The result receipt identifies whether the transport was live or injected. A completed `run` exits `0` only when its bounded checks passed; incomplete observations exit `2`, and invocation/configuration failures exit `1`. Save the sanitized JSON receipt with the release evidence. Never save environment values alongside it.

The receipt preserves `upload_moderation` separately from the authoritative `lookup_moderation` and a bounded observation history. An initially pending upload may pass only after an owned lookup explicitly reports approval. The operator repeats only pending lookups: at most four total owned observations, two seconds between attempts, and no new attempt after a 15-second observation window. An in-flight request retains the adapter's separate 25-second deadline. Each lookup rechecks ownership context and the same immutable asset ID. Time passing never establishes approval.

Missing or empty metadata is `not_reported`; rejected, unknown, malformed or still-pending outcomes leave acceptance incomplete. An initially rejected/unreported/unknown upload cannot become accepted through this cycle. Every outcome still proceeds to the same scoped cleanup. No image is attached, regardless of moderation result.

These bounds are an acceptance sampling window, not a provider completion guarantee. Manual moderation or slower processing may remain incomplete. Cloudinary documents moderation as [asynchronous processing](https://cloudinary.com/documentation/upload_parameters_processing#requesting_asynchronous_uploads), and its [Amazon Rekognition image moderation](https://cloudinary.com/documentation/aws_rekognition_ai_moderation_addon) requires at least 80×80 pixels; the generated 128×128 fixture meets that dimension floor. The operator makes no changes to the preset or moderation service.

The [single-resource Admin API](https://cloudinary.com/documentation/admin_api#get_details_of_a_single_resource_by_public_id) supplies the owned lookup. [Upload API destruction by asset ID](https://cloudinary.com/documentation/image_upload_api_reference#destroy_by_asset_id) documents the immutable ID and signed `invalidate=true` operation; [signature generation](https://cloudinary.com/documentation/authentication_signatures) documents the sorted parameters and SHA-256 signature. These primary contracts were checked November 30, 2026; actual staging operation remains necessary.

## Interrupted or incomplete runs

Each provider request uses the existing fixed-origin adapter, request deadline and response-size bound. Cleanup is limited to this invocation's generated intent through validated bound SQL filters. An unrelated queue row cannot be claimed or recovered by this run, even if it arrives after preparation.

Failure preserves the durable intent, receipt and cleanup job. The generated account is removed only together with queued obligations in a transaction. If that acknowledgement fails, status reports retained or unqueued state; existing worker recovery handles expired unattached intents and orphaned owners. The operator does not truncate evidence, erase failed jobs, forge provider settlement, change immutable IDs, or force uncertain uploads complete.

Use the existing [cleanup operator](media-cleanup-operations.md) against this same reviewed dedicated database and staging provider to process delayed retries and inspect aggregate state. Map the approved dedicated database binding into `MEDIA_CLEANUP_DATABASE_URL` and its TLS mode, and supply the existing cleanup enablement/provider variables through the secret mechanism. Do not repurpose a production worker environment. Configuration blocks require the documented explicit resumption; ownership mismatches require review. A lost upload response remains `upload_outcome_unknown` even after an absent lookup or an owned object is destroyed. Preserve it until a separately reviewed provider settlement procedure exists.

The receipt establishes only this fixture's provider cycle. It does not establish continuous worker operation, retry resolution after a real provider outage, cache invalidation everywhere, backup deletion, existing/historical photo ownership, app account authentication, or physical-device behavior.

## Reproducible verification

```sh
node --test qa/media-provider-acceptance.test.cjs qa/cloudinary-media.test.cjs qa/media-cleanup-operator.test.cjs
node qa/media-provider-acceptance-native.cjs
```

The native command requires `SCENELINK_TEST_ALLOW_SCHEMA_INIT=yes` and an explicit `SCENELINK_TEST_DATABASE_URL` (or `TEST_DATABASE_URL`) pointing to a **fresh, empty, literal-loopback PostgreSQL18+** database named `scenelink_media_acceptance_native` or `scenelink_media_acceptance_ci`. This fixture-only test initializes schema, uses fictional provider responses, blocks external fetches, and verifies preparation, refusal, cleanup scope, moderation, retry and permanently uncertain outcomes. It does not read live provider credentials.
