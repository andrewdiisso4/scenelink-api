# Reviewed venue publication operator

## Purpose and boundary

`src/operations/reviewed-venue-publication.cjs` is a standalone operator for a small, explicitly reviewed set of **previously inactive** venues created by the bounded intake operator. It preserves venue IDs, source ledger entries, intake receipts and private references. It can publish only reviewed name, street address and website facts, and it can later withdraw an exact subset from a recorded publication. The generic admin HTTP route still rejects `is_active:true`; this change adds no web activation route, background job, provider fetch, seed or startup publication.

The initial Boston proposal is `data/venue-publication/boston-20261129/publication-proposal.json`. It is prepared only: no real intake, live target preview or publication has been performed by this change. Its source notes explicitly hold hours, phone, photos, pricing, popularity, events and booking/availability claims as unknown.

## Controls enforced in code

| Stage | Enforced behavior |
| --- | --- |
| Offline validation | Exact proposal SHA-256; bounded strict format; exact inactive-packet manifest and file hashes; 1–20 unique Overture identities; canonical staged identity; only name/address/website evidence; public canonical HTTPS URLs on the same proposed official host; valid nonfuture observation dates; immutable loaded objects. No database or network request. |
| Target selection | `PUBLICATION_DATABASE_URL` is mandatory. There is no `DATABASE_URL` fallback or application `.env` load. Require explicit PostgreSQL host, port, role and database, no URL query/fragment overrides. TLS verifies remote certificates; TLS disable is allowed only on literal loopback. The pool must match this validated target without connection overrides. |
| Preview | Read-only repeatable-read transaction. Check migration 021, ordinary non-RLS tables, identity/receipt/reference constraints, supported field types and absence of enabled custom triggers. Bind schema, complete venue/source/intake catalog, actual database/server/role identity, proposal and exact selected before-state into the preview digest. |
| Initial publication | Require the original source-ledger mapping, exact intake packet, intake receipt and both source/venue snapshots. Current row must be unchanged, inactive and awaiting review. Migration 021's addition of empty provenance is the only accepted snapshot normalization. Reconcile again with current intake duplicate/alias detection. Official observations must be at most 30 days old. |
| Apply | Require reviewed preview digest and operator identity. Lock the venue, source, intake and publication tables against ordinary writers, recompute the plan, then update only selected IDs and the allowed fields/flags. Verify returned rows against the exact mask and verify every unselected venue, source record and intake receipt stayed unchanged. Write before/after audit and stable receipt in the same transaction. Any failure rolls everything back. |
| Retry | Unique proposal and preview receipts make the same operation idempotent. A retry returns the original receipt with `replayed:true`, `newly_changed:0`, `current_state_recertified:false`. It does not recertify current facts or reactivate a later withdrawn venue. |
| Withdrawal | Require the original publication receipt on the same target and exact source identities from that receipt. Bind current before-state in a new preview. Change only visibility/review flags and audit metadata; preserve facts, evidence, IDs and saves. Record original receipt, reason, operator and before/after rows. |

These checks validate reviewed inputs and safe application. They cannot establish that an official website is truthful or substitute for an operator's source review. Database administrators can alter underlying audit data; receipts are internally validated audit records, not an external signed ledger. Preview output contains venue/provider evidence and should stay in the controlled release record.

## Preparation and validation

From the repository root:

```sh
node src/operations/reviewed-venue-publication.cjs validate \
  --proposal data/venue-publication/boston-20261129/publication-proposal.json \
  --proposal-sha 1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45 \
  --intake-packet data/venue-intake/boston-20261120
```

`database_accessed:false` and `publication_ready:false` are intentional. Validation proves only the prepared packet's shape and exact identity. It does not imply that inactive intake has happened or that any target is ready.

The original intake packet must first have been applied through `src/operations/inactive-venue-intake.cjs` on the chosen target. See `qa/INACTIVE_VENUE_INTAKE.md` for its distinct preview/apply workflow. A fresh publication preview refuses source-less legacy venues, changed staging rows, source-ledger drift, duplicate identities and stale evidence; resolve those issues through data review rather than overriding the checks.

## Deliberate target migration, preview and apply

Migration `migrations/021_reviewed_venue_publication.sql` adds empty `field_provenance` if needed and the `venue_publication_operations` audit table. It creates no venues and changes no visibility. It is intentionally **not** in the normal startup migration selection. Review and run it explicitly with the normal controlled migration process on the chosen target before preview. Do not turn on all historical migrations as a shortcut.

Provide `PUBLICATION_DATABASE_URL` through the authorized secret mechanism; never paste a database URL into tracked docs or logs. `PUBLICATION_TLS_MODE` defaults to `verify-full`. For the fresh literal-loopback native fixture only, use `disable`.

The following are command templates; none has been executed on a live target for this change:

```sh
node src/operations/reviewed-venue-publication.cjs preview \
  --proposal PATH_TO_REVIEWED_PROPOSAL \
  --proposal-sha REVIEWED_PROPOSAL_SHA256 \
  --intake-packet PATH_TO_EXACT_INTAKE_PACKET

node src/operations/reviewed-venue-publication.cjs apply \
  --proposal PATH_TO_REVIEWED_PROPOSAL \
  --proposal-sha REVIEWED_PROPOSAL_SHA256 \
  --intake-packet PATH_TO_EXACT_INTAKE_PACKET \
  --plan-sha REVIEWED_PREVIEW_SHA256 \
  --operator ACCOUNTABLE_OPERATOR_IDENTITY
```

Inspect target identity, record count, each exact source identity, before-state, allowed `changes`, freshness and preservation of unknown claims before applying. Keep the complete preview and returned operation ID in the release record. Catalog or schema drift invalidates the plan. Generate and inspect a new preview rather than automatically substituting a fresh digest. Locks have a five-second acquisition timeout and statements have a thirty-second timeout; an operator timeout is not a reason to weaken locking.

The stored public field provenance uses `{status:"reviewed", value, source_url, observed_at}` for exactly name, address and website. Initial publication preserves the staged name and address byte-for-byte. A rename, relocation, geocode correction, other fact review or republishing a withdrawn record requires a separately reviewed workflow; this operator deliberately has no force switch for those operations.

## Audited withdrawal

Prepare a new strict JSON proposal using the actual publication receipt returned by apply:

```json
{
  "version": 1,
  "scope": "reviewed_venue_publication",
  "preparation_status": "prepared_not_applied",
  "action": "withdraw",
  "publication_receipt_id": "REPLACE_WITH_ACTUAL_PUBLICATION_UUID",
  "rows": [
    {
      "source": "overture",
      "external_id": "REPLACE_WITH_EXACT_PUBLISHED_SOURCE_ID",
      "reason": "Specific reason for removing this listing from discovery"
    }
  ]
}
```

Hash and review those exact bytes, then use the same validate/preview/apply commands **without** `--intake-packet`. The original publication audit resolves the permitted records. Withdrawal hides them and marks `reviewed_publication_withdrawn`; it does not delete records, detach favorites, revert subsequent fact corrections or erase evidence. The receipt replay behavior prevents a delayed publication retry from undoing this withdrawal.

## Native acceptance

`qa/reviewed-venue-publication-native.cjs` requires PostgreSQL 18+, an empty fresh literal-loopback database named `scenelink_test_venue_publication` or `scenelink_test_ci`, and `SCENELINK_TEST_ALLOW_SCHEMA_INIT=yes`. It refuses a repository `.env`, disables external services/demo seeding, initializes the complete application schema, performs real inactive intake before migration 021, then applies migration 021 explicitly. All venue/user/evidence fixtures are fictional and remain in that disposable database.

```sh
SCENELINK_TEST_ALLOW_SCHEMA_INIT=yes \
TEST_DATABASE_URL=postgresql://LOCAL_TEST_ROLE@127.0.0.1:LOCAL_TEST_PORT/scenelink_test_venue_publication \
node --unhandled-rejections=strict qa/reviewed-venue-publication-native.cjs
```

The native suite covers stale catalog/schema/withdrawal previews; changed intake facts and source provenance; new duplicate identity and stale observations; rollback after a later row failure and after the audit insert fails; exact target changes and unknown-field preservation; existing user/favorite reference preservation; public API visibility and field evidence; ordinary-writer races; concurrent retries; withdrawal; and delayed replay after withdrawal. CI runs this as a separate `venue-publication` matrix suite on PostgreSQL 18.3.

Also run `node --test qa/admin-venue-publication.test.cjs` to retain the existing HTTP activation denial. None of this local testing is a production migration, import, publication, venue partnership approval, live-hours verification or launch-readiness result.
