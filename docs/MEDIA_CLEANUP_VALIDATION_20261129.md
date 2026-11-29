# Durable media cleanup candidate: validation receipt

Date: 2026-11-29. Scope: separate default-off implementation on `assist/durable-media-cleanup-20261129`, based on exact PR69 commit `aaa991ec9096feb647daafeec22a79b9d1575d26`. The candidate is not combined core72/QA73 acceptance, a deployment, a live database migration, or real Cloudinary acceptance.

## What changed

| Area | Candidate changes |
| --- | --- |
| Durable storage | Additive migration022 records generated upload intent, owner binding, provider proof, verified immutable asset identity and one noncascading cleanup job per intent. Deletion receipts record pending/manual counts. |
| Provider boundary | Fixed Cloudinary API host, signed server upload/destroy, generated public ID and ownership context, strict receipt validation, bounded JSON response, request timeout, sanitized failures and immutable-ID-only destruction. |
| Upload and attach | Intent commits before provider work. Verified receipt commits separately. Attachment rechecks account/session/profile and commits atomically. True failures queue compensation; a lost acknowledgement after an actual COMMIT cannot cancel a committed attachment. |
| Account/profile lifecycle | Deletion queues obligations inside the account transaction before cascades. Avatar replacement/removal queues owned retired objects. Legacy URLs remain manual review, without URL-derived deletion authority. Pre-media historical receipt schemas remain supported. |
| Restart/retry | Bounded operator, claim with SKIP LOCKED, expiring/fenced/renewed lease, bounded retry/backoff, safe configuration resumption, expired-upload and orphan recovery. |
| Honest completion | Uncertain uploads retain obligations after early absence or reconciled destruction. Immutable-ID changes block. Known settled cleanup purges object identifiers only after origin acknowledgement. UI retains pending/manual deletion status and explains moderation compensation. |
| Release packaging | Regenerated normal bundles, execution references, service worker, metadata and complete asset manifest; matching cache tests updated. Added one native CI matrix entry. |

The default web startup migration selector deliberately does **not** apply022. Both media rollout flags remain off by default. The worker is an explicit operator command; no automatic worker loop, provider credential, external send or remote configuration is introduced.

## Final test results

| Verification | Exact command or harness | Result |
| --- | --- | --- |
| Backend regression | `node --test --test-concurrency=2 qa/*.test.cjs qa/*.test.mjs` | 358 passed, 0 failed, 1 explicitly optional native guard skipped; 359 total |
| Frontend regression on regenerated assets | `npm test --prefix web` | 882 passed, 0 failed |
| Canonical social contracts | `npm run test:social --prefix web` | 40 passed |
| Native lifecycle | `node --unhandled-rejections=strict qa/media-cleanup-native.cjs` on a fresh empty PostgreSQL 18.3 loopback fixture with explicit test opt-in | 22 passed, 0 failed; zero external requests |
| Focused media/account/profile/UI contracts | Adapter, operator, media-attachment, account-deletion, profile-contract, account-recovery-dom, social-upload and profile-social files | 209 passed before the final historical-compatibility adjustment; final full suites above include that adjustment |
| Syntax and whitespace | `npm run check`; `git diff --check` | Passed |

The skipped backend case is the existing whole-database native isolation guard, which requires its separately supplied native fixture. It is not a skipped media cleanup case. All 22 media cleanup tests execute in the dedicated native harness.

The first broad local backend attempt exposed dependency resolution from the separate worktree and a real compatibility regression in the historical receipt fixture. The helper was corrected to inspect optional media tables and safely extract absent legacy avatar fields; the fixture was not weakened. Temporary local dependency links matched the exact backend/frontend package manifests and lockfiles, and were removed after testing. The bounded-concurrency final backend run passed. The full frontend log includes existing visual-refresh DOM teardown diagnostics; all 882 test assertions passed. This receipt makes no real-browser or physical-device claim.

### Native evidence

The native fixture creates an empty PostgreSQL 18.3 cluster/database, applies the supported launch schema and 022 twice, and then exercises actual routes/SQL and multiple database connections. It refuses arbitrary/nonempty targets. The local reproducibility wrapper was `/workspace/scratch/e956f1026ad6/run_media_cleanup_native_qa.py`; it stopped and removed the disposable cluster after completion. CI runs the same Node harness through the `media-cleanup` matrix entry.

Native assertions cover:

- Default-off capability even with configured fixture credentials; disabled worker performs no DB/provider work.
- Durable proof before upload; exactly one atomic attachment and revision update.
- Attachment failure rollback and compensating job, plus verified receipt survival.
- Account deletion rollback restoring user, asset, receipt and job state together.
- Actual COMMIT followed by injected acknowledgement loss: attachment/avatar intact, no cleanup or destruction; later explicit deletion still cleans up.
- URL-only legacy avatar/posts requiring manual review and never authorizing destruction.
- Account deletion during provider work, rejecting late attachment while preserving and eventually completing a known-owned obligation.
- Attachment-before-deletion ordering verified with `pg_blocking_pids` on real concurrent row locks.
- Avatar replacement/removal preserving post media and other users' assets.
- Concurrent workers producing one live lease; database row locks remain available during provider I/O.
- Expired lease reclamation; stale completion and late lookup result/absence cannot acknowledge or destroy newer work.
- Retry/backoff, sanitized provider failure, configuration blocking, and target/cloud-bound configuration resumption.
- Early absence remaining pending, late owned completion reconciliation, and immutable asset-ID changes blocking.
- Expired upload/owner-orphan recovery without starvation; job survival after user/media cascades.
- Identifier purge after a settled origin destruction acknowledgement and preservation of minimal operational/deletion receipts.

All provider uploads, lookups and destroy acknowledgements in these tests are injected fixtures. They prove request construction and local contracts, not actual provider behavior.

## Source and evidence identity

`docs/media-cleanup-source-sha256.json` records all 62 changed/new candidate paths at freeze, excluding itself and this validation receipt to avoid self-reference. Unchanged files remain at the exact base. The source manifest SHA-256 is:

```text
ab76380351c8e2e098d6eae6130a18994b3b7bc0930c9841a50639d9dd55c722
```

Core file hashes:

| File | SHA-256 |
| --- | --- |
| `src/services/media-lifecycle.js` | `770090444fb16eee1412a007690d9fb2def2c3f7d2ac6388437681c889883047` |
| `src/services/cloudinary-media.js` | `8c765c49ec3938b0fb9dad523894aec198914c3cc8ff7138e0751c070a6306f8` |
| `src/operations/media-cleanup.cjs` | `56061b794e8ff5d214dbd80f64af79b9059cca853a81bdb6592d25e8e653c529` |
| `migrations/022_durable_media_cleanup.sql` | `bd622582e6cf551529be7534d699bfed41b5be022868f5a6a93dcdace968078b` |

Frontend revision: `connected-20261129-media-cleanup`, generated with `SOURCE_DATE_EPOCH=1795986139`. The complete 476-file frontend manifest SHA-256 is `fa92a3670855ce506eeeb2fe236e77b4e7f34dc5ef54fa128ea65e784479a7e5`.

Local test transcripts, retained for review:

| Transcript | SHA-256 |
| --- | --- |
| `/workspace/scratch/e956f1026ad6/media-cleanup-backend-final-20261129.log` | `bf521530f6d9a08c40ee3b98e1a759c9c390b6dae8c94e3f225c64d4c7431c93` |
| `/workspace/scratch/e956f1026ad6/media-cleanup-frontend-20261129.log` | `8e7efc080309386f531ee5ceac23f99a23f28a72d6fafdfdc518e8af1abc7807` |
| `/workspace/scratch/e956f1026ad6/media-cleanup-native-20261129.log` | `e9e3847012c5d5f7da3afa586e69608a5b220aeeb0e3c6e6e9d0b65c99484a23` |

## Remaining gates

The [operator contract](media-cleanup-operations.md) defines real-provider acceptance and the deliberately unresolved cases. A permanently lost successful upload response cannot be settled by an arbitrary wait or repeated 404s. Current legacy counts cannot reconstruct historical overwritten/deleted URLs or establish ownership. Worker scheduling, monitored backlog/blocked work, real upload/lookup/destroy, moderation and preset behavior, cache propagation and backup retention need separate operational evidence. No public post-sign-out cleanup status endpoint is implemented. Apple automatic revocation remains separate unfinished work.

The official [Cloudinary upload API](https://cloudinary.com/documentation/image_upload_api_reference#destroy_by_asset_id) provides an `asset_id` destroy example at `/v1_1/demo/image/destroy`; the adapter uses that documented image endpoint. Origin `ok`/`not found` acknowledgement with requested invalidation does not mean CDN propagation or backup expiry has completed. The official [Admin API](https://cloudinary.com/documentation/admin_api) documents context-enabled resource lookup, and [signature documentation](https://cloudinary.com/documentation/authentication_signatures) covers signed requests. These sources support the chosen contract, not a claim of live acceptance.

This worktree has not been committed, pushed, merged or deployed by the implementing agent. Root review/publication and exact-commit CI remain the next handoff steps.
