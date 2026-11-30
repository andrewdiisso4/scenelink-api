# Production venue publication operation — November 30, 2026

## Scope and current state

This package isolates the reviewed publication operator from [PR #70](https://github.com/andrewdiisso4/scenelink-api/pull/70) on the current production source `13b27539764f42736e4cdd5f40bdf9d9d3026302`. It adds no application route, startup migration, frontend asset, provider activation or deployment change. The publication operator, migration, proposal and native acceptance runner are copied without modification from `07e1aeeb0988687183236538a78bba4e1ea53de3`.

**The 20-row inactive intake is complete. Do not rerun it as a prerequisite. The three-row public publication is still pending.** The original packet README and publication runbook describe the state when they were prepared; this dated operation record supplies the subsequent evidence without changing their frozen bytes.

| Observation | Evidence |
| --- | --- |
| Recovery before the inactive intake | PR #70's dated receipt records the November 30 03:42 UTC Render logical export, archive SHA-256 `7e15da79533c590e73dc70d2eb2b25a3adf9eadc02ea074e64f450d1ce25fbf7`, restored twice to isolated PostgreSQL 18.3. Full table digests and reference/JSON columns matched. This is an existing operational receipt; this package did not repeat the restoration. Reconcile its continued applicability before the next mutation. |
| Audited intake | Batch `ce0019ce-9458-482e-8cf5-e4e150f6086f`, created November 30 03:56:06 UTC, source `overture`, input 20, inserted 20, skipped 0. |
| Independent November 30 read-only database check | 1,730 total venue rows, 1,630 active, 100 inactive. The batch has 20 source-ledger rows, all 20 inactive. These are database counts, not a public API catalog-count claim. |
| Publication schema | No `venue_publication_operations` table was present in that check. Migration 021 and the three-row publication have not been executed by this package. |
| Native publication source evidence | [CI run 46305605137](https://github.com/andrewdiisso4/scenelink-api/actions/runs/46305605137) passed all 11 jobs, including `postgres (venue-publication)`, on PR #70's reviewed tree. Validation of this narrower production-based package is recorded separately below. |

The proposed public facts are only **name, street address and official website** for Comfort Kitchen, Antico Forno and The Square Root. Their original November 29 source observations were independently rechecked on November 30 at [Comfort Kitchen](https://www.comfortkitchenbos.com/), [Antico Forno](https://anticofornoboston.com/contact-us/) and [The Square Root](https://squarerootrozzie.com/). The exact proposal bytes and observation dates remain unchanged. Hours, telephone, photos and photo rights, ratings, popularity, prices, events, booking and availability are outside this operation.

A further read-only preflight on database `scenelink`, PostgreSQL `180003`, confirmed the following exact stored identities. For all three, the source snapshot and venue snapshot matched the audited intake; website was null, `is_active:false`, and `needs_manual_review:true`. The publication table and explicit schema-version receipt were both absent. This did not produce a publication preview or authorize a digest.

| Venue | Persisted venue UUID | Overture identity |
| --- | --- | --- |
| Comfort Kitchen | `f4f29aa9-cd26-4d5c-a4c2-089c1ba85eda` | `ff66a46c-9e8c-4d41-be95-6ae5349a14b4` |
| Antico Forno | `2f1f2f00-09cd-44b9-9d8b-acfd0d42ed4f` | `c18f54fc-6249-4ff3-b5e5-dbb752cf9f9f` |
| The Square Root | `f54f8348-8add-4ee8-b350-1432456a54a5` | `58ae1d64-1381-4f39-ab48-1200e3000378` |

## Frozen inputs and compatibility

| Input | Reviewed identity |
| --- | --- |
| Production base | `13b27539764f42736e4cdd5f40bdf9d9d3026302` |
| Publication source | `07e1aeeb0988687183236538a78bba4e1ea53de3` |
| Proposal | `data/venue-publication/boston-20261129/publication-proposal.json` |
| Proposal SHA-256 | `1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45` |
| Existing intake packet | `data/venue-intake/boston-20261120` |
| Intake manifest SHA-256 | `cbc0d3e4c93748d8feef25ad496e01125494eba15c8c3034e5080cf0aef6b008` |

The full intake packet and the publication operator's repository dependencies are byte-identical between the production base and the reviewed source. `src/operations/inactive-venue-intake.cjs`, `src/services/venue-helpers.js` and `src/services/venue-facts.js` retain Git blob SHAs `b53cb522172edd4dd4fac73cc4e5d71b9223d49c`, `ed46dbdc9e2efe317168bcdae8ba1096249b1504` and `8e7ea1f4f89fe4bb54adb6da806f374dcc56d986` respectively. The original intake operator also depends on existing packet-validation code; no existing file is replaced by this package.

From the package root, verify the supplied file manifest and run the existing offline validator:

```sh
sha256sum --check qa/PUBLICATION_OPERATION_20261130.sha256

node src/operations/reviewed-venue-publication.cjs validate \
  --proposal data/venue-publication/boston-20261129/publication-proposal.json \
  --proposal-sha 1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45 \
  --intake-packet data/venue-intake/boston-20261120
```

Expected: three records, `database_accessed:false`, `publication_ready:false`. This proves byte identity and format only.

## Access and preflight

Use the existing authorized production execution mechanism and independently verified target. The read-only Render database connector can perform the following inspections but cannot run migration or apply. Do not substitute a startup command, deployment environment change or unrestricted HTTP route for the missing execution capability.

Provide `PUBLICATION_DATABASE_URL` through the authorized secret mechanism. The operator requires an explicit PostgreSQL hostname, port, role and database, with no query or fragment overrides. It does not read `.env` or fall back to `DATABASE_URL`. Keep `PUBLICATION_TLS_MODE=verify-full` for the remote target. The earlier operation used Render's independently verified external hostname because the internal endpoint did not support full certificate verification. Do not print or record the credential, use it as a command-line argument, or disable TLS verification.

The following preflight is read-only and can be run through the existing database connector. Confirm the intended database and role, the exact three inactive source identities, the batch receipt, and the current publication-schema state. A changed observation requires review; it is not permission to rewrite the checked packet or overwrite venue rows.

```sql
SELECT current_database() AS database, current_user AS role,
       current_setting('server_version_num') AS server_version,
       to_regclass('public.venue_publication_operations') AS publication_table;

SELECT id, source, input_count, inserted_count, skipped_count, created_at,
       source_report->>'operator_kind' AS operator_kind,
       source_report->>'packet_sha256' AS packet_sha256
FROM public.venue_import_batches
WHERE id = 'ce0019ce-9458-482e-8cf5-e4e150f6086f';

SELECT s.external_id, s.venue_id, s.import_batch_id,
       v.name, v.address, v.website, v.is_active, v.needs_manual_review,
       to_jsonb(v)->'field_provenance' AS field_provenance
FROM public.venue_source_records s
JOIN public.venues v ON v.id = s.venue_id
WHERE s.source = 'overture'
  AND s.external_id IN (
    'ff66a46c-9e8c-4d41-be95-6ae5349a14b4',
    'c18f54fc-6249-4ff3-b5e5-dbb752cf9f9f',
    '58ae1d64-1381-4f39-ab48-1200e3000378'
  )
ORDER BY s.external_id;

SELECT version FROM public.launch_schema_versions
WHERE version = 'reviewed-venue-publication-2026-11-29';
```

Expected before migration/publication: exactly three matched rows, all from the named intake batch, inactive and awaiting review. The publication table and migration receipt are absent. If either already exists, inspect its schema and receipts before proceeding; an earlier operation may have completed since this record.

**A true publication preview is not possible before migration 021.** `preview()` checks the four required ordinary tables, constraints, supported fields and the explicit migration receipt before it creates a plan. Missing schema produces `UNSAFE_SCHEMA`. The preflight above is an observation, not a digest-bound preview. Do not create a pretend digest from the three selected rows or temporarily alter the operator's schema check.

## Deliberate migration

Review the existing recovery evidence and the exact additive SQL before mutation. Execute only `migrations/021_reviewed_venue_publication.sql` with the existing controlled PostgreSQL migration connection to the confirmed target. The file owns its transaction, five-second lock timeout and thirty-second statement timeout. Do not run application startup or all historical migrations to obtain this table.

When the authorized execution environment already provides `psql` and target-bound PostgreSQL environment credentials, the standard command is:

```sh
PGSSLMODE=verify-full psql -X --no-password \
  --set=ON_ERROR_STOP=1 \
  --file=migrations/021_reviewed_venue_publication.sql
```

This command intentionally contains no connection string. Verify that the existing `PGHOST`, `PGPORT`, `PGDATABASE` and `PGUSER` connection resolves to the same target as the operator before using it; do not rely on local-client defaults. If this supported connection is not available, the migration remains pending. No new migration runner is introduced by this package.

Read back the table and `launch_schema_versions` receipt. The migration should not change any venue's visibility. Record the migration separately from publication; neither implies the other.

## Fresh target-bound preview, inspection and apply

After migration, run the frozen operator using the already-provided verified `PUBLICATION_DATABASE_URL`:

```sh
node src/operations/reviewed-venue-publication.cjs preview \
  --proposal data/venue-publication/boston-20261129/publication-proposal.json \
  --proposal-sha 1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45 \
  --intake-packet data/venue-intake/boston-20261120
```

Keep the complete preview in a controlled record, not a public PR. Inspect all three outcomes, source identities, actual target fingerprint, schema/catalog fingerprints, before-state and exact changes. Confirm that only the reviewed identity/website fields and visibility/review flags change, and that all unknown claims remain unknown. The operator independently checks the persisted intake snapshots and current duplicate reconciliation. Record the exact `plan_sha256`; no existing intake preview digest applies to publication.

Only after that current plan is reviewed, run:

```sh
node src/operations/reviewed-venue-publication.cjs apply \
  --proposal data/venue-publication/boston-20261129/publication-proposal.json \
  --proposal-sha 1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45 \
  --intake-packet data/venue-intake/boston-20261120 \
  --plan-sha REVIEWED_CURRENT_PUBLICATION_PREVIEW_SHA256 \
  --operator ACCOUNTABLE_OPERATOR_IDENTITY
```

The two uppercase values are review-time placeholders, not runnable defaults. `PLAN_CHANGED` requires a new preview and another inspection; do not silently substitute a new digest. Timeout, unknown output or a lost response requires checking stored receipts before retry. Exact replay returns the original receipt with `newly_changed:0`; it does not recertify current facts.

## Independent readback and completion

Retain the returned operation UUID and independently query its receipt by proposal hash. This query contains no user data:

```sql
SELECT id, action, proposal_sha256, plan_sha256, target_fingerprint,
       operator, created_at,
       receipt->>'changed' AS changed,
       receipt->>'newly_changed' AS newly_changed,
       receipt->'venue_ids' AS venue_ids,
       jsonb_array_length(records) AS audit_record_count
FROM public.venue_publication_operations
WHERE proposal_sha256 =
  '1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45';

SELECT s.external_id, s.venue_id, v.name, v.address, v.website,
       v.is_active, v.needs_manual_review, v.field_provenance
FROM public.venue_source_records s
JOIN public.venues v ON v.id = s.venue_id
WHERE s.import_batch_id = 'ce0019ce-9458-482e-8cf5-e4e150f6086f'
ORDER BY s.external_id;

SELECT count(*) AS batch_rows,
       count(*) FILTER (WHERE v.is_active) AS active_batch_rows,
       count(*) FILTER (WHERE NOT v.is_active) AS inactive_batch_rows
FROM public.venue_source_records s
JOIN public.venues v ON v.id = s.venue_id
WHERE s.import_batch_id = 'ce0019ce-9458-482e-8cf5-e4e150f6086f';
```

Expected for a new successful operation: one publication receipt for this proposal, three audited changes, the same 20 intake rows, three active and seventeen inactive. Match the three returned venue IDs to the inspected preview. Confirm consumer detail/list readback through the existing public `/api/venues` routes: those three IDs are visible, `reviewed_fields` contains exactly `address`, `name`, `website`, and there are no invented hours, ratings or booking claims. Record actual URLs, status codes and returned fields; a database flag alone does not establish the deployed consumer experience.

The operator verifies unselected venue rows and all intake provenance remain unchanged inside the transaction. Independently reconcile fresh catalog totals against the preflight, accounting for any documented concurrent ordinary activity. Do not assume that every database-active venue appears in the public API.

For any subsequent withdrawal, use the reviewed withdrawal workflow in `qa/REVIEWED_VENUE_PUBLICATION.md` with the actual publication receipt and a separately reviewed exact-source proposal. Do not delete records, bypass the admin activation restriction, or restore an old database merely to hide a published listing.

## Package validation

The exact-file manifest excludes this mutable operation note so evidence can be added without changing the frozen operator/proposal identity. Preparation and test results do not mean the migration, preview, apply or public readback occurred. The native test runner uses fictional fixtures in a fresh literal-loopback PostgreSQL 18+ database and must never receive production connection data.

Completed for this production-based package on November 30:

- All seven imported files match the reviewed PR #70 bytes; all 28 inherited packet/dependency files match both production and PR #70. The supplied 35-file SHA-256 manifest passes.
- Exact proposal offline validation passes: three rows, `database_accessed:false`, `publication_ready:false`.
- Syntax and whitespace checks pass.
- Existing admin publication regressions pass **6/6**, preserving direct-activation denial and supported withdrawals/flags.
- The unchanged `qa/reviewed-venue-publication-native.cjs` passes on a fresh native PostgreSQL **18.3** loopback database using this production-based application. Its six acceptance groups cover exact bytes and target/migration guards; stale catalog/schema/source/identity rejection; full rollback after a later-row or audit failure; exact selected publication with public API evidence and preserved private references/unknown fields; audited withdrawal and delayed replay; and actual concurrent writer/retry locks. The disposable database is removed afterward. All fixtures are fictional; this is not live publication.

The native test's supported invocation, after independently provisioning its empty disposable database, is:

```sh
SCENELINK_TEST_ALLOW_SCHEMA_INIT=yes \
TEST_DATABASE_URL=postgresql://LOCAL_TEST_ROLE@127.0.0.1:LOCAL_TEST_PORT/scenelink_test_venue_publication \
node --unhandled-rejections=strict qa/reviewed-venue-publication-native.cjs
```
