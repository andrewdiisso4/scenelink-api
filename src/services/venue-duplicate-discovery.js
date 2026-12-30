'use strict';
const {availableVenueSQL} = require('./venue-helpers');
/** Discovery ONLY. Never use for saved references, direct details, events or writes.
 * to_jsonb keeps pre-017 schemas readable. Missing/invalid evidence fails visible.
 * A closed, missing, changed or itself-aliased canonical never hides this row.
 */
function visibleDiscoveryVenueSQL(alias = 'v') {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias) || alias === 'duplicate_canonical') throw new Error('Explicit safe outer venue alias required');
  const metadata=alias.toLowerCase()==='duplicate_metadata'?'duplicate_metadata_alt':'duplicate_metadata';
  const candidate=alias.toLowerCase()==='duplicate_candidate'?'duplicate_candidate_alt':'duplicate_candidate';
  const r=`(${metadata}.record->'duplicate_review')`;
  const identity=a=>`jsonb_build_object('name',${a}.name,'address',${a}.address,'city',${a}.city)`;
  // Without a target, the equality in the subquery cannot match. Keep that
  // common pre-017/null case out of the canonical scan. Materializing the
  // non-null target avoids repeatedly serializing the outer wide row when a
  // canonical is missing. Only the matched canonical needs JSON inspection.
  // Empty/malformed targets and every original validity check are preserved.
  return `((to_jsonb(${alias})->>'hidden_at') IS NULL AND (to_jsonb(${alias})->>'duplicate_of' IS NULL OR NOT EXISTS (
    WITH ${metadata} AS MATERIALIZED (SELECT to_jsonb(${alias}) AS record),
    ${candidate} AS MATERIALIZED (
      SELECT duplicate_canonical.* FROM venues duplicate_canonical
      WHERE duplicate_canonical.id::text = (SELECT record->>'duplicate_of' FROM ${metadata})
        AND duplicate_canonical.id <> ${alias}.id
        AND ${availableVenueSQL('duplicate_canonical')}
    )
    SELECT 1 FROM ${candidate} duplicate_canonical CROSS JOIN ${metadata}
    WHERE NULLIF(to_jsonb(duplicate_canonical)->>'duplicate_of','') IS NULL
      AND ${r}->>'status' = 'reviewed_duplicate'
      AND ${r}->>'canonical_id' = duplicate_canonical.id::text
      AND ${r}->'alias_identity' = ${identity(alias)}
      AND ${r}->'canonical_identity' = ${identity('duplicate_canonical')}
  )))`;
}

function assertDiscoveryAlias(alias) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias) || alias.toLowerCase() === 'duplicate_canonical') {
    throw new Error('Explicit safe outer venue alias required');
  }
  return alias;
}

/**
 * Same visibility rules as visibleDiscoveryVenueSQL once duplicate_of and
 * duplicate_review are real columns. Reads those columns directly so a map or
 * directory scan does not serialize the whole venue row with to_jsonb.
 * A null duplicate_of stays visible and does not open the canonical lookup.
 */
function visibleDiscoveryColumnSQL(alias = 'v') {
  alias = assertDiscoveryAlias(alias);
  const identity = a => `jsonb_build_object('name',${a}.name,'address',${a}.address,'city',${a}.city)`;
  const review = `${alias}.duplicate_review`;
  return `(${alias}.duplicate_of IS NULL OR NOT EXISTS (
    SELECT 1 FROM venues duplicate_canonical
    WHERE duplicate_canonical.id = ${alias}.duplicate_of
      AND duplicate_canonical.id <> ${alias}.id
      AND ${availableVenueSQL('duplicate_canonical')}
      AND duplicate_canonical.duplicate_of IS NULL
      AND ${review}->>'status' = 'reviewed_duplicate'
      AND ${review}->>'canonical_id' = duplicate_canonical.id::text
      AND ${review}->'alias_identity' = ${identity(alias)}
      AND ${review}->'canonical_identity' = ${identity('duplicate_canonical')}
  ))`;
}

/**
 * Hot path for /api/venues and /api/map/points.
 * schema null: caller has not looked at the catalog, so keep the pre-017 to_jsonb predicate.
 * schema without duplicate columns: to_jsonb(row)->>'duplicate_of' is NULL on every row,
 * which makes the legacy predicate identically TRUE. Skip that per-row serialization.
 * schema with both columns: use the column predicate.
 */
function visibleDiscoveryHotSQL(alias = 'v', schema = null) {
  assertDiscoveryAlias(alias);
  if (!schema) return visibleDiscoveryVenueSQL(alias);
  // A reversible hide (hidden_at) keeps the row and saved references; discovery skips it.
  const hidden = schema.hidden_at ? `${alias}.hidden_at IS NULL` : null;
  if (!schema.duplicate_of || !schema.duplicate_review) return hidden || 'TRUE';
  return hidden ? `(${hidden} AND ${visibleDiscoveryColumnSQL(alias)})` : visibleDiscoveryColumnSQL(alias);
}

/** One catalog lookup per request. Not cached: migration 017 can land while the process is up. */
async function discoverySchema(db) {
  const result = await db.query(`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'venues'
      AND column_name IN ('duplicate_of', 'duplicate_review', 'field_provenance', 'hidden_at', 'photo_credit', 'admin_photo')
      AND table_schema NOT IN ('pg_catalog', 'information_schema')`);
  const names = new Set((result.rows || []).map(row => row.column_name).filter(Boolean));
  return {
    duplicate_of: names.has('duplicate_of'),
    duplicate_review: names.has('duplicate_review'),
    field_provenance: names.has('field_provenance'),
    hidden_at: names.has('hidden_at'),
    photo_credit: names.has('photo_credit'),
    admin_photo: names.has('admin_photo'),
  };
}

/**
 * Direct venue pages and saved-link lookups. Hidden rows stay unreachable, but a
 * reviewed duplicate alias remains readable so old IDs, slugs, favorites and
 * plans keep working. Discovery lists still use visibleDiscoveryHotSQL.
 */
function directReadableVenueSQL(alias = 'v', schema = null) {
  assertDiscoveryAlias(alias);
  if (!schema) return `((to_jsonb(${alias})->>'hidden_at') IS NULL)`;
  return schema.hidden_at ? `${alias}.hidden_at IS NULL` : 'TRUE';
}

module.exports={visibleDiscoveryVenueSQL, visibleDiscoveryColumnSQL, visibleDiscoveryHotSQL, discoverySchema, directReadableVenueSQL};
