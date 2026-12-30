'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const areas = require('../src/services/concierge-areas');
const { parseNeighborhoods } = require('../src/services/concierge-constraints');
const { fts, hay, DISCOVERY_HAY } = require('../src/services/venue-search-sql');
const { SEARCH_FTS, SEARCH_HAY } = require('../src/services/concierge-tools');

test('concierge search uses indexed text, not a per-row to_jsonb scan', () => {
  assert.equal(SEARCH_FTS, fts('v'));
  assert.equal(SEARCH_HAY, hay('v'));
  assert.doesNotMatch(SEARCH_FTS + SEARCH_HAY + DISCOVERY_HAY, /to_jsonb/);
  const sql = fs.readFileSync(require.resolve('../migrations/031_concierge_fts_indexes.sql'), 'utf8');
  const server = fs.readFileSync(require.resolve('../src/server'), 'utf8');
  assert.match(server, /031_/);
  for (const name of ['idx_venues_concierge_fts', 'idx_venues_concierge_hay_trgm', 'idx_venues_discovery_hay_trgm', 'idx_venues_neighborhood_trgm', 'idx_venues_category_trgm', 'pg_trgm']) {
    assert.match(sql, new RegExp(name));
  }
  assert.ok(sql.includes(hay('venues').replaceAll('venues.', '')));
  assert.ok(sql.includes(fts('venues').replaceAll('venues.', '')));
  assert.ok(sql.includes(DISCOVERY_HAY.replaceAll('v.', '')));
});

test('all curated neighborhoods and aliases parse, with a database cache and a safe fallback', async () => {
  const before = areas.status();
  assert.equal(before.source, 'catalog');
  assert.ok(before.count >= 52);
  assert.deepEqual(parseNeighborhoods('dinner in Watertown'), ['Watertown']);
  assert.deepEqual(parseNeighborhoods('bars in West Roxbury'), ['West Roxbury']);
  assert.deepEqual(parseNeighborhoods('coffee in Coolidge Corner'), ['Brookline']);
  assert.deepEqual(parseNeighborhoods('pizza in Kendall Square'), ['Kendall Square']);
  assert.deepEqual(parseNeighborhoods('restaurants near Quincy Market'), []);
  try {
    const loaded = await areas.refresh({ query: async () => ({ rows: [{ name: 'Testville', aliases: ['Test Town'] }] }) });
    assert.equal(loaded.source, 'database');
    assert.equal(loaded.count, 1);
    assert.deepEqual(parseNeighborhoods('lunch in Test Town'), ['Testville']);
    const again = await areas.refresh({ query: async () => { throw new Error('db down'); } });
    assert.equal(again.source, 'database', 'a fresh database lexicon is kept until the TTL');
    const stale = areas.status();
    assert.equal(stale.source, 'database');
  } finally {
    areas.useCatalog();
  }
  assert.equal(areas.status().source, 'catalog');
  assert.deepEqual(parseNeighborhoods('lunch in Test Town'), []);
  assert.deepEqual(parseNeighborhoods('dinner in Chelsea'), ['Chelsea']);
  const down = await areas.refresh({ query: async () => { throw new Error('db down'); } });
  assert.equal(down.source, 'catalog');
  areas.useCatalog();
});
