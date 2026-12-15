'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { createConciergeTools } = require('../src/services/concierge-tools');
const { reviewedPriceColumnSQL } = require('../src/services/venue-facts');
const { visibleDiscoveryHotSQL } = require('../src/services/venue-duplicate-discovery');

test('reviewed price SQL reads the provenance column and a schema without duplicate columns stays visible', () => {
  const sql = reviewedPriceColumnSQL('v');
  assert.doesNotMatch(sql, /to_jsonb/);
  assert.ok(sql.includes("field_provenance->'price_level'") && sql.includes("->>'status'='reviewed'"));
  assert.equal(visibleDiscoveryHotSQL('v', { duplicate_of: false, duplicate_review: false }), 'TRUE');
  assert.doesNotMatch(visibleDiscoveryHotSQL('v', { duplicate_of: true, duplicate_review: true }), /to_jsonb/);
});

async function emptyVenueDb() {
  const db = await PGlite.create();
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY,
    slug text, name text NOT NULL, type text, category text, cuisine text,
    neighborhood text, neighborhood_slug text, city text, address text,
    description text, short_desc text, vibe text, tags jsonb, vibe_tags jsonb,
    features jsonb, badges jsonb, is_active boolean DEFAULT true, business_status text,
    source text, field_provenance jsonb NOT NULL DEFAULT '{}'::jsonb, price_level int,
    cover_image_url text, image_url text, image_urls jsonb,
    reservation_url text, opentable_url text, resy_url text, website text,
    lat numeric, lng numeric, hours_display text, hours_json jsonb,
    rating numeric, review_count int, has_real_photo boolean, google_photo_names jsonb
  )`);
  return db;
}

function watch(db) {
  const seen = [];
  const query = db.query.bind(db);
  db.query = async (sql, values) => {
    seen.push(typeof sql === 'string' ? sql : String(sql && sql.text || ''));
    return query(sql, values);
  };
  return seen;
}

async function insertVenue(db, row) {
  await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, is_active, price_level, field_provenance, review_count)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'Boston',true,$8,$9::jsonb,$10)`, row);
}

test('a schema without duplicate columns skips an empty reviewed-price pass and does not emit to_jsonb', async () => {
  const db = await emptyVenueDb();
  const seen = watch(db);
  await insertVenue(db, ['10000000-0000-4000-8000-000000000001', 'cheap-wine', 'Cheap Wine Bar', 'wine_bar', 'Wine Bar', 'South End', 'south-end', 1, '{}', 4]);
  await insertVenue(db, ['10000000-0000-4000-8000-000000000002', 'pricey-wine', 'Pricey Wine Bar', 'wine_bar', 'Wine Bar', 'South End', 'south-end', 4, '{}', 40]);
  const tools = createConciergeTools({ pool: db, now: () => new Date('2026-12-15T18:00:00Z') });
  seen.length = 0;
  const found = await tools.searchVenues({ query_text: 'wine bar in the South End', neighborhoods: ['South End'], venue_type: 'wine_bar', price_max: 2 });
  assert.match(found.note, /confirmed/i);
  assert.doesNotMatch(found.note, /price_level|neighborhood_slug/);
  assert.equal(found.cards[0].name, 'Cheap Wine Bar');
  assert.equal(found.cards[0].price_level, 1);
  assert.ok(found.cards.some(card => card.name === 'Pricey Wine Bar'));
  const venueSql = seen.filter(sql => /from venues/i.test(sql));
  assert.ok(venueSql.length >= 1);
  for (const sql of venueSql) {
    assert.doesNotMatch(sql, /to_jsonb/i, sql.slice(0, 200));
    assert.doesNotMatch(sql, /\bduplicate_of\b/, sql.slice(0, 200));
  }
  const priceStages = seen.filter(sql => /LIMIT 24/.test(sql) && /field_provenance->'price_level'/.test(sql));
  assert.equal(priceStages.length, 0);

  seen.length = 0;
  const pending = tools.searchVenues({ query_text: 'wine bar in the South End', neighborhoods: ['South End'], venue_type: 'wine_bar', price_max: 2 });
  const joined = tools.searchVenues({ query_text: 'a different ask', neighborhoods: ['North End'], price_max: 1 });
  const [first, second] = await Promise.all([pending, joined]);
  assert.equal(second, first);
  assert.equal(seen.filter(sql => /SELECT 1 AS ok/.test(sql)).length, 1);

  const fact = JSON.stringify({ price_level: { status: 'reviewed', value: 1, source_url: 'https://example.com/menu', observed_at: '2026-01-15' } });
  await insertVenue(db, ['10000000-0000-4000-8000-000000000003', 'downtown-reviewed', 'Downtown Reviewed', 'restaurant', 'Restaurant', 'Downtown', 'downtown', 1, fact, 12]);
  seen.length = 0;
  const priced = await tools.searchVenues({ query_text: 'dinner', neighborhoods: ['South End'], price_max: 2 });
  for (const sql of seen.filter(sql => /from venues/i.test(sql))) assert.doesNotMatch(sql, /to_jsonb/i, sql.slice(0, 200));
  const stages = seen.filter(sql => /LIMIT 24/.test(sql) && /field_provenance->'price_level'/.test(sql));
  assert.ok(stages.length >= 1, seen.map(sql => sql.slice(0, 80)).join('\n'));
  for (const sql of stages) assert.match(sql, /neighborhood_slug/);
  assert.ok(Array.isArray(priced.cards));
  await db.close();
});
