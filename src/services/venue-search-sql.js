'use strict';

// Search expressions shared with migrations/031_concierge_fts_indexes.sql.
// concat_ws is STABLE in this Postgres, so indexes use immutable || and an
// explicit regconfig. The alias-stripped text must match the migration.

function joined(alias, columns) {
  return columns.map(column => {
    if (column.endsWith('::text')) return `COALESCE(${alias}.${column.slice(0, -6)}::text, '')`;
    return `COALESCE(${alias}.${column}, '')`;
  }).join(` || ' ' || `);
}

const CONCIERGE_FTS_COLUMNS = ['name', 'cuisine', 'category', 'type', 'short_desc', 'description', 'vibe', 'tags::text'];
const CONCIERGE_HAY_COLUMNS = ['name', 'cuisine', 'category', 'type', 'short_desc', 'vibe', 'tags::text'];
const DISCOVERY_COLUMNS = ['name', 'type', 'category', 'cuisine', 'neighborhood', 'city', 'state', 'address', 'description', 'vibe', 'vibe_tags::text', 'tags::text'];

function fts(alias) {
  return `to_tsvector('simple'::regconfig, ${joined(alias, CONCIERGE_FTS_COLUMNS)})`;
}

function hay(alias) {
  return `lower(${joined(alias, CONCIERGE_HAY_COLUMNS)})`;
}

function discoveryHay(alias = 'v') {
  return joined(alias, DISCOVERY_COLUMNS);
}

const DISCOVERY_HAY = discoveryHay('v');

// vibe_tags, features, and badges are jsonb in schema.sql / migration 009.
// ::text is valid for jsonb, text[], and text, so a search still runs when a
// column's concrete type differs. This expression is optional for planners;
// queries stay correct without the profile trigram index.
function profileText(alias = 'v') {
  const cols = ['vibe_tags', 'features', 'badges', 'tags', 'vibe'];
  const blob = cols.map(column => `COALESCE(${alias}.${column}::text, '')`).join(` || ' ' || `);
  return `lower(regexp_replace(${blob}, '[^a-zA-Z0-9]+', ' ', 'g'))`;
}

module.exports = { fts, hay, discoveryHay, DISCOVERY_HAY, profileText };
