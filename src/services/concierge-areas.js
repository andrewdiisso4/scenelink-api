'use strict';

// Neighborhood phrases for concierge intent parsing.
// The neighborhoods table is the source of truth (all curated Greater Boston
// areas and aliases). A copy of the shipped boundary catalog is the fallback
// when that table cannot be read. Results stay in memory until the TTL expires.

const TTL_MS = 10 * 60 * 1000;

// Last resort if the boundary catalog cannot be read. Matches the previous
// fixed list so a missing data file does not make location parsing throw.
const STATIC_ROWS = [
  { name: 'Allston', aliases: [] },
  { name: 'Back Bay', aliases: [] },
  { name: 'Beacon Hill', aliases: [] },
  { name: 'Brighton', aliases: [] },
  { name: 'Brookline', aliases: [] },
  { name: 'Cambridge', aliases: ['Kendall Square', 'Harvard Square', 'Central Square'] },
  { name: 'Charlestown', aliases: [] },
  { name: 'Chinatown', aliases: [] },
  { name: 'Dorchester', aliases: [] },
  { name: 'Downtown', aliases: ['Theater District', 'Theatre District', 'Financial District'] },
  { name: 'East Boston', aliases: ['Eastie'] },
  { name: 'Fenway', aliases: [] },
  { name: 'Fort Point', aliases: [] },
  { name: 'Hyde Park', aliases: [] },
  { name: 'Jamaica Plain', aliases: [] },
  { name: 'Mattapan', aliases: [] },
  { name: 'Mission Hill', aliases: [] },
  { name: 'North End', aliases: [] },
  { name: 'Quincy', aliases: [] },
  { name: 'Roslindale', aliases: [] },
  { name: 'Roxbury', aliases: [] },
  { name: 'Seaport', aliases: [] },
  { name: 'Somerville', aliases: ['Davis Square', 'Union Square'] },
  { name: 'South Boston', aliases: ['Southie'] },
  { name: 'South End', aliases: [] },
  { name: 'West End', aliases: [] }
];

function aliasList(value) {
  if (Array.isArray(value)) return value;
  return [];
}

function indexRows(rows) {
  const map = new Map();
  const list = Array.isArray(rows) ? rows : [];
  for (const row of list) {
    const name = String(row && row.name || '').replace(/\s+/g, ' ').trim();
    if (!name || name.toLowerCase() === 'boston') continue;
    map.set(name.toLowerCase(), name);
  }
  for (const row of list) {
    const name = String(row && row.name || '').replace(/\s+/g, ' ').trim();
    if (!name || name.toLowerCase() === 'boston') continue;
    for (const alias of aliasList(row.aliases)) {
      const key = String(alias || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (!key || key === 'boston' || map.has(key)) continue;
      map.set(key, name);
    }
  }
  map.set('boston', 'Boston');
  const pairs = [...map.entries()].sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  return { map, pairs, count: list.filter(row => String(row && row.name || '').trim() && String(row.name).trim().toLowerCase() !== 'boston').length };
}

function loadCatalog() {
  try {
    const rows = require('./neighborhoods').list();
    if (rows && rows.length) {
      const terms = indexRows(rows);
      return { terms, source: 'catalog', count: terms.count, at: 0 };
    }
  } catch (_) {}
  const terms = indexRows(STATIC_ROWS);
  return { terms, source: 'static', count: terms.count, at: 0 };
}

let state = loadCatalog();

function status() {
  return {
    source: state.source,
    count: state.count,
    loaded_at: state.at ? new Date(state.at).toISOString() : null,
    ttl_ms: TTL_MS
  };
}

function pairs() {
  return state.terms.pairs;
}

function hasPhrase(value) {
  const key = String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return key ? state.terms.map.has(key) : false;
}

function useCatalog() {
  state = loadCatalog();
  return status();
}

async function refresh(pool) {
  if (state.source === 'database' && Date.now() - state.at < TTL_MS) return status();
  if (pool && typeof pool.query === 'function') {
    try {
      const result = await pool.query('SELECT name, aliases FROM neighborhoods');
      const rows = result && Array.isArray(result.rows) ? result.rows : [];
      if (rows.length) {
        const terms = indexRows(rows);
        state = { terms, source: 'database', count: terms.count, at: Date.now() };
        return status();
      }
    } catch (_) {}
  }
  const fallback = loadCatalog();
  state = { ...fallback, at: Date.now() };
  return status();
}

module.exports = { TTL_MS, status, pairs, hasPhrase, refresh, useCatalog };
