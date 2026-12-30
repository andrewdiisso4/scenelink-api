'use strict';
// Read-time venue de-duplication for discovery lists (browse, search, map, neighborhoods).
//
// Imports from different sources created two rows for one place, e.g. "Carmelina's"
// (source osm, address "North End, Boston, MA") and "Carmelina's" (source openstreetmap,
// address "307 Hanover St") at identical coordinates. Discovery lists show only the
// fuller row. Nothing is deleted or rewritten: the other row still opens by direct
// link, and saved venues, lists and plans that point at it keep working.
//
// Two visible rows are treated as the same place when ALL hold:
//   * same normalized name (case, accents, punctuation and a leading "the" ignored),
//   * both have coordinates and are within SAME_PLACE_METERS of each other,
//   * their street numbers do not conflict (equal, or at least one has no street number).
// Different branches of a chain (same name, different street numbers or far apart)
// stay separate.
//
// The surviving row is the fuller one, in this order:
//   street address > coordinates > photo > count of filled details,
// then the lowest id as a stable tie-break.
//
// How: one cheap query fetches the visible rows whose normalized name is shared by
// more than one row, the pairs are compared in JavaScript, and the resulting loser
// ids are inlined into the list query as "v.id <> ALL (ARRAY[...]::uuid[])". Doing the
// pair comparison in SQL made the planner nested-loop the candidates (seconds per
// request on the full catalog); the loser set is cached briefly per pool instead.
const { availableVenueSQL } = require('./venue-helpers');
const { visibleDiscoveryHotSQL } = require('./venue-duplicate-discovery');

const SAME_PLACE_METERS = 200;
const LAT_WINDOW = 0.0022;
const LNG_WINDOW = 0.0035;
const SAME_ADDRESS_METERS = 2000;
const CACHE_MS = 60000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertAlias(alias) {
  if (typeof alias !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(alias) || /^dup_/.test(alias)) throw new Error('Explicit safe venue alias required');
}

function nameKey(name) {
  const folded = String(name || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  return folded.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
}
function streetNumber(address) {
  const m = /^([0-9]+)/.exec(String(address || '').trim());
  return m ? m[1] : null;
}
function present(value) {
  return String(value == null ? '' : value).trim() !== '';
}
function hasCoords(row) {
  return row.lat != null && row.lng != null && Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lng));
}
function completeness(row) {
  return (streetNumber(row.address) ? 1000 : 0) + (hasCoords(row) ? 500 : 0) +
    (row.has_real_photo === true ? 50 : 0) +
    (present(row.address) ? 1 : 0) + (present(row.hours_display) ? 1 : 0) + (present(row.neighborhood) ? 1 : 0);
}
function distanceMeters(a, b) {
  const rad = d => d * Math.PI / 180;
  const la = Number(a.lat), lb = Number(b.lat);
  const h = Math.sin(rad(lb - la) / 2) ** 2 + Math.cos(rad(la)) * Math.cos(rad(lb)) * Math.sin(rad(Number(b.lng) - Number(a.lng)) / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}
function better(full, thin) {
  const a = completeness(full), b = completeness(thin);
  return a > b || (a === b && String(full.id) < String(thin.id));
}
// Street part of an address: leading number plus street name, with abbreviations
// spelled out and anything after a comma (unit, city, state, zip) dropped.
const STREET_WORDS = { st: 'street', str: 'street', ave: 'avenue', av: 'avenue', rd: 'road', blvd: 'boulevard', pl: 'place', plz: 'plaza', sq: 'square', hwy: 'highway', pkwy: 'parkway', ter: 'terrace', ctr: 'center', n: 'north', s: 'south', e: 'east', w: 'west' };
function streetKey(address) {
  const text = String(address || '').split(',')[0].normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  const m = /^\s*([0-9]+)[a-z]?\s+(.+)$/.exec(text);
  if (!m) return null;
  const words = m[2].replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map(w => STREET_WORDS[w] || w);
  return words.length ? m[1] + ' ' + words.join(' ') : null;
}
function sameStreetAddress(a, b) {
  const k1 = streetKey(a.address), k2 = streetKey(b.address);
  if (!k1 || !k2) return false;
  // "20b district ave" vs "20 district avenue": compare the number without its letter.
  return k1 === k2 || k1.replace(/^([0-9]+)[a-z]? /, '$1 ') === k2.replace(/^([0-9]+)[a-z]? /, '$1 ');
}
// Same place: within 200 m with non-conflicting street numbers, OR the same street
// address (number and street name) with pins no more than 2 km apart. Source geocodes
// for one address can differ by several hundred metres (e.g. Abbott's Frozen Custard,
// 934 Great Plain Avenue, pinned 301 m apart by openstreetmap and overture).
function samePlace(thin, full) {
  if (!hasCoords(thin) || !hasCoords(full)) return false;
  const dist = distanceMeters(thin, full);
  if (dist <= SAME_ADDRESS_METERS && sameStreetAddress(thin, full)) return true;
  if (Math.abs(Number(full.lat) - Number(thin.lat)) > LAT_WINDOW) return false;
  if (Math.abs(Number(full.lng) - Number(thin.lng)) > LNG_WINDOW) return false;
  const s1 = streetNumber(full.address), s2 = streetNumber(thin.address);
  if (s1 && s2 && s1 !== s2) return false;
  return dist <= SAME_PLACE_METERS;
}

/** Ids of rows that a fuller visible row for the same place outranks. */
function findDuplicateLoserIds(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.name_key != null ? row.name_key : nameKey(row.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const losers = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const thin of group) {
      if (group.some(full => full !== thin && String(full.id) !== String(thin.id) && samePlace(thin, full) && better(full, thin))) losers.push(String(thin.id));
    }
  }
  return losers;
}

function candidatesSQL(schema) {
  const visible = a => availableVenueSQL(a) + ' AND ' + visibleDiscoveryHotSQL(a, schema);
  return 'SELECT dup_source.id, dup_source.name, dup_source.address, dup_source.lat, dup_source.lng,' +
    ' dup_source.neighborhood, dup_source.hours_display, dup_source.has_real_photo FROM venues dup_source WHERE ' + visible('dup_source');
}

const cache = new WeakMap();
function schemaKey(schema) {
  if (!schema) return 'none';
  return ['duplicate_of', 'duplicate_review', 'hidden_at'].map(k => (schema[k] ? '1' : '0')).join('');
}

async function duplicateLoserIds(db, schema = null) {
  let bySchema = cache.get(db);
  if (!bySchema) { bySchema = new Map(); cache.set(db, bySchema); }
  const key = schemaKey(schema);
  const hit = bySchema.get(key);
  if (hit && (hit.pending || Date.now() - hit.at < CACHE_MS)) return hit.promise;
  const entry = { at: Date.now(), pending: true };
  entry.promise = db.query(candidatesSQL(schema)).then(result => {
    const rows = result.rows || [];
    const counts = new Map();
    for (const row of rows) { const k = nameKey(row.name); row.name_key = k; if (k) counts.set(k, (counts.get(k) || 0) + 1); }
    const ids = findDuplicateLoserIds(rows.filter(row => counts.get(row.name_key) > 1)).filter(id => UUID.test(id));
    entry.pending = false; entry.at = Date.now();
    return ids;
  }, error => { bySchema.delete(key); throw error; });
  bySchema.set(key, entry);
  return entry.promise;
}

/**
 * SQL predicate that is TRUE for a discovery row unless a fuller visible row for the
 * same place exists. Apply to list/search/map queries only, never to direct detail
 * lookups or saved references.
 */
async function uniqueDiscoveryVenueSQL(db, alias = 'v', schema = null) {
  assertAlias(alias);
  let ids = [];
  try { ids = await duplicateLoserIds(db, schema); }
  catch (error) {
    // Fail open: a dedupe lookup problem must not take discovery lists down.
    console.error('[discovery-dedupe] skipped:', error.message);
    return 'TRUE';
  }
  if (!ids.length) return 'TRUE';
  return alias + '.id <> ALL (ARRAY[' + ids.map(id => "'" + id + "'").join(',') + ']::uuid[])';
}

module.exports = { uniqueDiscoveryVenueSQL, findDuplicateLoserIds, duplicateLoserIds, nameKey, SAME_PLACE_METERS, assertAlias };
