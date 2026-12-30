'use strict';
// sort=curated: default Explore / Nightlife browse order across the whole catalog.
// City of Boston (incl. its neighborhoods) first, then photo quality; Google photos never rank first.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const discovery = require('../src/launch/discovery');

async function venueTable(db) {
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
    neighborhood text, neighborhood_slug text, city text, state text, address text,
    price_level int, price_label text, field_provenance jsonb, source text,
    enriched_at timestamptz, last_enriched_at timestamptz, needs_manual_review boolean,
    lat numeric, lng numeric, website text, has_real_photo boolean,
    reservation_url text, opentable_url text, resy_url text, reservation_live boolean, reservation_provider text,
    trending boolean, featured boolean, spotlight boolean, google_photo_names jsonb, photo_source text, photo_credit jsonb,
    google_place_id text, image_url text, image_urls jsonb, cover_image_url text, hours_json jsonb, hours_display text,
    description text, short_desc text, tags jsonb, features jsonb, badges jsonb, vibe text, vibe_tags jsonb,
    zip_code text, phone text, cover_charge text, dress_code text, google_maps_url text,
    updated_at timestamptz, is_claimed boolean, data_attribution text,
    is_active boolean DEFAULT true, business_status text, rating numeric, review_count int
  )`);
}

// Fictional QA rows only.
const rows = [
  ['a1', 'Zed Boston Credited', 'Boston', 'venue_website'],
  ['a2', 'Alpha Dedham Credited', 'Dedham', 'wikimedia_commons'],
  ['a3', 'Beta Boston Mapillary', 'Boston', 'mapillary'],
  ['a4', 'Aaron Boston Google', 'Boston', 'google_live'],
  ['a5', 'Aardvark Boston No Photo', 'Boston', null],
  ['a6', 'Gamma Cambridge Mapillary', 'Cambridge', 'mapillary'],
  ['a7', 'Delta Dorchester Credited', 'Dorchester', 'flickr_cc'],
  ['a8', 'Epsilon Quincy Google', 'Quincy', 'google_live'],
  ['a9', 'Eta Somerville No Photo', 'Somerville', null],
];

function routes(pool) {
  const map = new Map();
  discovery.install({ router: { get(path, ...handlers) { map.set(path, handlers.at(-1)); } }, pool, auth: { optionalAuth: (_q, _s, next) => next() } });
  return map;
}
async function call(map, path, query) {
  let status = 200, body;
  const res = { setHeader() {}, status(code) { status = code; return this; }, json(value) { body = value; } };
  await map.get(path)({ query, params: {} }, res, error => { throw error; });
  return { status, body };
}

test('sort=curated orders Boston credited, Boston Mapillary, other credited, other Mapillary, then Google, then no photo', async () => {
  const db = new PGlite();
  try {
    await venueTable(db);
    for (const [id, name, city, source] of rows) {
      await db.query(`INSERT INTO venues (id, slug, name, type, city, is_active, photo_source) VALUES ($1, $2, $3, 'bar', $4, true, $5)`,
        ['00000000-0000-4000-8000-0000000000' + id, 'qa-' + id, name, city, source]);
    }
    const map = routes(db);
    const curated = await call(map, '/venues', { sort: 'curated', limit: '50' });
    assert.equal(curated.status, 200, curated.body && curated.body.error);
    assert.equal(curated.body.sort_applied, 'curated');
    assert.deepEqual(curated.body.venues.map(v => v.name), [
      'Delta Dorchester Credited', 'Zed Boston Credited',
      'Beta Boston Mapillary',
      'Alpha Dedham Credited',
      'Gamma Cambridge Mapillary',
      'Aaron Boston Google', 'Epsilon Quincy Google',
      'Aardvark Boston No Photo', 'Eta Somerville No Photo',
    ]);
    const night = await call(map, '/venues/nightlife', { sort: 'curated', limit: '2', offset: '4' });
    assert.equal(night.status, 200);
    assert.deepEqual(night.body.venues.map(v => v.name), ['Gamma Cambridge Mapillary', 'Aaron Boston Google'], 'pagination continues the curated order');
    const byName = await call(map, '/venues', { limit: '1' });
    assert.equal(byName.body.sort_applied, 'name');
    assert.equal(byName.body.venues[0].name, 'Aardvark Boston No Photo', 'default without sort stays name order');
    const bad = await call(map, '/venues', { sort: 'bogus' });
    assert.equal(bad.status, 400);
  } finally { await db.close(); }
});

test('sort=curated binds every parameter it adds, also with filters and a text query', async () => {
  const db = new PGlite();
  try {
    await venueTable(db);
    const seen = [];
    const pool = { async query(sql, params = []) {
      const used = new Set([...String(sql).matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
      const max = used.size ? Math.max(...used) : 0;
      assert.equal(params.length, max, 'parameter count matches placeholders');
      for (let i = 1; i <= max; i++) assert.ok(used.has(i), 'parameter $' + i + ' is referenced');
      seen.push(sql);
      return db.query(sql, params);
    } };
    const map = routes(pool);
    for (const query of [{ sort: 'curated' }, { sort: 'curated', type: 'bar' }, { sort: 'curated', q: 'boston' }, { sort: 'curated', open_now: '1' }]) {
      const r = await call(map, '/venues', query);
      assert.equal(r.status, 200, r.body && r.body.error);
    }
    assert.ok(seen.some(sql => /ORDER BY CASE WHEN/.test(sql)));
  } finally { await db.close(); }
});
