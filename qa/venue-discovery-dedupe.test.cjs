'use strict';
// Discovery lists show one row per place. Live example: "Carmelina's" appeared twice in
// search, once with address "North End, Boston, MA" and once with "307 Hanover St".
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const discovery = require('../src/launch/discovery');
const { assertAlias } = require('../src/services/venue-discovery-dedupe');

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

const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
async function venue(db, n, fields) {
  const row = { slug: 'qa-' + n, type: 'restaurant', city: 'Boston', neighborhood: 'North End', is_active: true, has_real_photo: true, ...fields };
  const cols = Object.keys(row);
  await db.query(`INSERT INTO venues (id, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => '$' + (i + 2)).join(',')})`, [uuid(n), ...cols.map(c => row[c])]);
}

function routes(pool) {
  const map = new Map();
  discovery.install({ router: { get(path, ...handlers) { map.set(path, handlers.at(-1)); } }, pool, auth: { optionalAuth: (_q, _s, next) => next() } });
  return map;
}
async function call(map, path, query = {}, params = {}) {
  let status = 200, body;
  const res = { setHeader() {}, status(code) { status = code; return this; }, json(value) { body = value; return this; } };
  await map.get(path)({ query, params }, res, error => { if (error) { status = error.status || 500; body = { error: error.message }; } });
  return { status, body };
}

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await venueTable(db);
  // Carmelina's as served live: the osm row has only a neighborhood label as its address.
  await venue(db, 1, { slug: 'carmelinas-2430572067', name: "Carmelina's", address: 'North End, Boston, MA', lat: 42.363873, lng: -71.054173, source: 'osm' });
  await venue(db, 2, { slug: 'carmelinas-3z9y8', name: "Carmelina's", address: '307 Hanover St', lat: 42.363873, lng: -71.054173, source: 'openstreetmap' });
  // Same place, both with a street address, spelled differently, 58 m apart.
  await venue(db, 3, { name: 'Neptune Oyster', address: '63 Salem Street', lat: 42.36374, lng: -71.0558 });
  await venue(db, 4, { name: 'Neptune Oyster', address: '63 Salem St, Boston, MA 02113', lat: 42.363243, lng: -71.056003 });
  // Chain branches: same name and neighborhood, different street numbers.
  await venue(db, 5, { name: 'Caffe Nero', neighborhood: 'Back Bay', address: '205 Newbury Street', lat: 42.3510, lng: -71.0800 });
  await venue(db, 6, { name: 'Caffe Nero', neighborhood: 'Back Bay', address: '103 Newbury Street', lat: 42.3520, lng: -71.0790 });
  // Same name, far apart, one without a street address: not the same place.
  await venue(db, 7, { name: 'Bon Me', neighborhood: 'Cambridge', city: 'Cambridge', address: '1350 Massachusetts Avenue', lat: 42.3700, lng: -71.0800 });
  await venue(db, 8, { name: 'Bon Me', neighborhood: 'Cambridge', city: 'Cambridge', address: 'Cambridge, Boston, MA', lat: 42.3450, lng: -71.0800 });
  // Accent and leading "The" differences still match.
  await venue(db, 9, { name: 'Caff\u00e8 Vittoria', address: null, lat: 42.36406, lng: -71.05574 });
  await venue(db, 10, { name: 'The Caffe Vittoria', address: '290-296 Hanover St', lat: 42.36406, lng: -71.05574 });
  return { db, map: routes(db) };
}

test("venue search lists Carmelina's once, keeping the row with the street address", async t => {
  const { map } = await fixture(t);
  const r = await call(map, '/venues', { search: 'Carmelina', limit: '50' });
  assert.equal(r.status, 200, r.body && r.body.error);
  assert.deepEqual(r.body.venues.map(v => v.address), ['307 Hanover St']);
  assert.equal(r.body.total, 1, 'total counts the de-duplicated list');
});

test('universal search lists a duplicated venue once', async t => {
  const { map } = await fixture(t);
  const r = await call(map, '/search/universal', { q: 'Carmelina' });
  assert.equal(r.status, 200, r.body && r.body.error);
  assert.deepEqual(r.body.venues.map(v => v.address), ['307 Hanover St']);
});

test('map and browse lists drop thinner duplicates but keep chains and distant same-name venues', async t => {
  const { map } = await fixture(t);
  const r = await call(map, '/venues/map', { limit: '100' });
  assert.equal(r.status, 200, r.body && r.body.error);
  const names = r.body.venues.map(v => v.name + ' | ' + v.address).sort();
  assert.deepEqual(names, [
    'Bon Me | 1350 Massachusetts Avenue',
    'Bon Me | Cambridge, Boston, MA',
    'Caffe Nero | 103 Newbury Street',
    'Caffe Nero | 205 Newbury Street',
    "Carmelina's | 307 Hanover St",
    'Neptune Oyster | 63 Salem Street',
    'The Caffe Vittoria | 290-296 Hanover St',
  ].sort());
  assert.equal(r.body.total, 7);
});

test('the hidden duplicate still opens by direct link, so saved venues keep working', async t => {
  const { map } = await fixture(t);
  const bySlug = await call(map, '/venues/slug/:slug', {}, { slug: 'carmelinas-2430572067' });
  assert.equal(bySlug.status, 200, bySlug.body && bySlug.body.error);
  const byId = await call(map, '/venues/:identifier', {}, { identifier: uuid(1) });
  assert.equal(byId.status, 200, byId.body && byId.body.error);
});

test('a closed fuller row does not hide its visible twin', async t => {
  const { db, map } = await fixture(t);
  await db.query('UPDATE venues SET is_active = false WHERE id = $1', [uuid(2)]);
  const r = await call(map, '/venues', { search: 'Carmelina', limit: '50' });
  assert.deepEqual(r.body.venues.map(v => v.slug), ['carmelinas-2430572067']);
});

test('dedupe predicate rejects unsafe aliases', () => {
  assert.throws(() => assertAlias('v; DROP TABLE venues'));
  assert.throws(() => assertAlias('dup_thin_row'));
});

test('same street address counts as one place even when source pins are a few hundred metres apart', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await venueTable(db);
  // Live rows: Abbott's Frozen Custard, 934 Great Plain Avenue, pinned 301 m apart by two sources.
  await venue(db, 21, { name: "Abbott's Frozen Custard", neighborhood: 'Needham', city: 'Needham', address: '934 Great Plain Avenue', lat: 42.280150, lng: -71.235050, source: 'openstreetmap' });
  await venue(db, 22, { name: "Abbott's Frozen Custard", neighborhood: 'Needham', city: 'Needham', address: '934 Great Plain Ave, Needham, MA', lat: 42.282772, lng: -71.234165, source: 'overture', has_real_photo: false });
  // Same name and street number but a different street: separate places.
  await venue(db, 23, { name: 'Caffe Nero', address: '100 Causeway St', lat: 42.3660, lng: -71.0620 });
  await venue(db, 24, { name: 'Caffe Nero', address: '100 Cambridgeside Place', lat: 42.368280, lng: -71.076213 });
  const r = await call(routes(db), '/venues/map', { limit: '100' });
  assert.equal(r.status, 200, r.body && r.body.error);
  assert.deepEqual(r.body.venues.map(v => v.name + ' | ' + v.address).sort(), [
    "Abbott's Frozen Custard | 934 Great Plain Avenue",
    'Caffe Nero | 100 Cambridgeside Place',
    'Caffe Nero | 100 Causeway St',
  ]);
});

test('natural-language search lists a duplicated venue once', async t => {
  const { db } = await fixture(t);
  const { search } = require('../src/services/ai-search');
  const r = await search(db, { q: 'Carmelina', allowLlm: false, limit: 8 });
  assert.deepEqual(r.venues.map(v => v.address), ['307 Hanover St']);
});
