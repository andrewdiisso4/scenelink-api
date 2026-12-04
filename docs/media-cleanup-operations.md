# Durable media cleanup: review and operator contract

Candidate date: 2026-11-29. This is code-only implementation and fixture evidence. No Cloudinary credentials, provider requests, live database migration, deployment setting, or worker schedule was changed during its preparation.

This separate contribution is based on PR69, exact commit `aaa991ec9096feb647daafeec22a79b9d1575d26`, on `assist/durable-media-cleanup-20261129`. It does not include or claim acceptance of the separately integrated core PR72/QA73, saved-copy, mobile, or publication candidates. Its normal frontend finalizer uses cache revision `connected-20261129-media-cleanup` and reproducible `SOURCE_DATE_EPOCH=1795986139`; integration into a later source requires normal asset regeneration again.

## Scope and enablement

The canonical upload path persists a generated Cloudinary upload intent before making its network request. Only a response from the fixed Cloudinary API, with matching generated public ID, cloud, resource/delivery type, intent ID, random ownership proof and immutable asset ID, can establish ownership. Client URLs, legacy `media_assets` rows, and prefixes do not authorize destruction. Upload and lookup responses have a 64 KiB body bound and a 25-second request deadline; provider errors are reduced to fixed categories. Destruction signs the verified immutable `asset_id`, with `invalidate=true`.

The existing launch schema must be installed before explicitly applying `migrations/022_durable_media_cleanup.sql`. The migration is intentionally **not** in automatic web startup. It adds the intent/cleanup tables, a nullable media-record reference, and two deletion-receipt counts. It does not adopt legacy URLs or send provider requests. Verify the exact branch/schema and the project's backup and restore requirements before a live migration. No live migration is authorized by this runbook alone.

`/api/media/capability` stays disabled unless all these conditions hold:

| Condition | Purpose |
| --- | --- |
| `MEDIA_UPLOADS_ENABLED=true` | Explicit upload rollout decision |
| `MEDIA_CLEANUP_ENABLED=true` | Cleanup operation has been reviewed and provisioned |
| Valid `CLOUDINARY_URL` and `CLOUDINARY_UPLOAD_PRESET` | Approved product environment and signed preset |
| Migration022 marker and tables | Durable intent/receipt/job storage before provider work |

Flags are evidence of operator intent, not evidence that a scheduled worker, provider permissions or moderation setup actually works. Real staging acceptance and a functioning worker schedule/monitor remain release gates. The web server does not run a background cleanup loop. Disabling new uploads must not abandon already queued cleanup obligations; keep their reviewed worker available.

### Moderation attachment policy

An upload may attach only when its valid provider receipt contains a nonempty moderation array and every reported result is explicitly `approved`. Missing or empty moderation remains `not_reported` and is not approval. Pending, rejected, mixed or unknown outcomes also cannot attach. The valid immutable ownership receipt is still recorded, so the existing HTTP 202 response can truthfully report `cleanup_pending:true` without returning an asset URL, and the worker can remove the owned upload. No avatar, profile revision or post-image record changes on this path.

The hosted upload route does not wait for a later moderation result or accept a moderation webhook: it queues removal of any initially unapproved upload. The separate provider-acceptance operator can observe a pending fixture becoming approved, but never attaches it. Real asynchronous moderation can therefore remain incompatible with immediate hosted attachment until a separately reviewed completion workflow is implemented. An explicit new upload creates its own intent; cleanup of the earlier upload must not affect a later approved attachment.

The signed preset must actually apply the reviewed moderation service in the intended Cloudinary product environment, with the required add-on registration. Cloudinary's [preset documentation](https://cloudinary.com/documentation/dam_admin_upload_presets#addons) warns that selecting an automatic moderation add-on without registration can produce approved assets by default. An explicit approval field does not establish that this configuration was accepted. The configuration owner must demonstrate the intended approved/rejected/pending outcomes before enabling uploads. Provider delivery restrictions also require review: the [moderation documentation](https://cloudinary.com/documentation/moderate_assets#moderating_assets_on_upload) states that assets marked for moderation may remain deliverable by default. This application's attachment decision does not configure Cloudinary delivery access. This correction changes no rollout flags, preset, credentials, worker schedule or existing assets.

## Supported bounded commands

Run the reviewed checkout in a prepared environment without a repository or current-directory `.env` file. The command never loads `.env` or falls back to the application `DATABASE_URL`. Supply `MEDIA_CLEANUP_DATABASE_URL` through the approved secret mechanism, with explicit host, port, user and database and no query/fragment overrides. TLS defaults to certificate verification; `MEDIA_CLEANUP_TLS_MODE=disable` is accepted only for literal-loopback test databases.

```sh
node src/operations/media-cleanup.cjs status
node src/operations/media-cleanup.cjs run 20
node src/operations/media-cleanup.cjs resume-configuration 20
```

`status` prints only grouped counts, fixed failure categories and the oldest creation time. `run` and `resume-configuration` require `MEDIA_CLEANUP_ENABLED=true` and the approved Cloudinary configuration. Their optional batch limit is 1–100, default 20. Do not pass credentials as shell arguments or place them in a transcript.

`run` recovers expired upload intents or owner-orphaned intents that have no job, then claims due cleanup work with `FOR UPDATE SKIP LOCKED`. Its 90-second lease is renewed and fenced immediately before destructive I/O. All database transactions are committed before provider I/O. A stopped worker's expired lease can be reclaimed; stale completions cannot overwrite a new lease. Duplicate provider destruction is safe only for the same verified immutable ID and is still recorded as complete only after an accepted response.

Transient failures retry from 30 seconds up to one hour. A bounded batch stops when no due work exists. It does not sleep or retry indefinitely within a process. A successful CLI exit means the batch/report ran; inspect its aggregate result and queue status for pending or blocked work.

`resume-configuration` only releases blocked `configuration_missing` jobs whose recorded cloud matches the selected configuration. It locks/rechecks bounded candidates and never resumes `ownership_mismatch` jobs, settles uncertain uploads, changes recorded IDs, or destroys an object. After correcting configuration, run it explicitly and inspect the next bounded batch. There is no generic “mark complete” or caller-supplied object deletion command.

## Completion and unresolved work

| Observed outcome | Durable result |
| --- | --- |
| Valid upload response, eligible account and successful attachment | One attached media record; provider receipt retained in its intent |
| Session/account changes, revision conflict, moderation or true attachment rollback | Compensating job; no new attachment |
| Attachment COMMIT succeeds but acknowledgement is lost | Attached image remains; compensation cannot cancel it; UI asks the user to inspect the saved profile before retrying |
| Account deletion or owned avatar replacement/removal | Job queues atomically with local change; user/media cascades cannot erase the obligation |
| Upload timeout/crash and lookup returns 404 | Pending `upload_outcome_unknown`; generated identifier/proof retained |
| Late owned object found after uncertain upload | Verify ownership and destroy that immutable ID; keep reconciling because the original request may still complete |
| Original upload success is durably observed and destroy returns `ok` or `not found` | Complete; remove owner, public ID, proof and immutable asset ID from intent |
| Wrong cloud/proof or immutable asset identity changes | Block for reviewed ownership reconciliation; never adopt the new identifier automatically |
| Legacy/unverified media | Manual review count; never a destroy job |

Cloudinary's public contract does not establish a maximum late upload-completion delay. This implementation therefore cannot automatically settle a permanently lost upload response merely by waiting or counting absent lookups. Retaining those jobs is deliberate. A future manual/provider settlement workflow needs its own evidence and review; direct SQL completion is not part of this operator contract.

Deletion receipt counts describe obligations observed at the local deletion commit. They do not update to prove provider completion. The UI retains pending/manual instructions after logout. A public status endpoint, receipt-token access and progress subscription are out of scope. Existing historical receipt retention policy is unchanged.

Legacy counts include current untracked avatar/post URLs and legacy media records, without copying their raw URLs into destruction jobs or receipts. Counts cannot reconstruct older overwritten URLs, establish ownership, or complete an inventory. Review authorized provider inventory and trusted historical upload evidence separately; do not delete by filename prefix or URL resemblance.

## Required real-provider acceptance

The bounded [staging provider acceptance operator](media-provider-acceptance.md) now supplies a read-only preparation/status and explicitly armed fixture cycle for signed upload, ownership lookup, moderation observation, scoped destruction and absence readback. Its development tests use injected responses; live provider operation and the hosted/account/device journeys below remain acceptance gates. The operator does not configure or schedule a worker.

Before enabling uploads, the configuration owner must demonstrate on an approved staging product environment:

1. Signed upload returns the expected immutable ID, exact public ID and ownership context; the preset honors `overwrite=false`, WebP output and the reviewed moderation behavior.
2. Authorized Admin API lookup returns the expected context and respects the chosen cloud; an unowned fixture is refused without any destruction.
3. Avatar attachment/readback, replacement and account deletion create the expected durable receipts and cleanup jobs.
4. The bounded worker destroys only the owned fixture's immutable ID; outage/retry and worker restart retain and resolve obligations correctly.
5. Invalidation, provider backup configuration and retention are reviewed. API deletion is not a claim that every cache or backup has already expired.
6. A named operator monitors backlog age, repeated failures and blocked categories, with a reviewed escalation/retention procedure for uncertain and historical assets. No service schedule or alarm is created by this code.

Primary contracts: [Cloudinary upload and destroy API](https://cloudinary.com/documentation/image_upload_api_reference), [Admin API resource lookup](https://cloudinary.com/documentation/admin_api), and [request signatures](https://cloudinary.com/documentation/authentication_signatures). Real API acceptance is still required even though fixture requests match these documented interfaces.

## Reproducible fixture verification

Backend unit/embedded tests include `qa/cloudinary-media.test.cjs`, `qa/media-attachment.test.cjs`, `qa/media-cleanup-operator.test.cjs`, `qa/account-deletion.test.cjs` and `qa/profile-contract.test.cjs`. Frontend regressions cover `account-recovery-dom`, `social-upload` and `profile-social`.

Run `qa/media-cleanup-native.cjs` against a fresh, empty PostgreSQL18+ database with an explicit literal-loopback URL, explicit port, database name `scenelink_test_media_cleanup` (or the CI-only `scenelink_test_ci`), and `SCENELINK_TEST_ALLOW_SCHEMA_INIT=yes`. The harness refuses other/nonempty targets, initializes fixture schema, explicitly applies022 twice, uses fictional users, and rejects external fetches. Provider responses and destruction acknowledgements are injected. The CI `media-cleanup` matrix job runs this suite on PostgreSQL18.3.

The native suite proves real lock ordering, upload/delete concurrency, atomic rollback and lost-COMMIT behavior, one current cleanup lease, expired/stale lease fencing, retry/backoff, target/cloud-bound configuration resumption, uncertain/late upload handling and identifier purge. It cannot prove live Cloudinary, CDN/backup behavior or an installed production worker.
