'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const X = require('../src/services/venue-expansion');
const CLI = require('../src/operations/venue-expansion.cjs');

const osm = (id, tags, lat, lon) => X.normalizeOsm({type: 'node', id, lat, lon, tags});
const ov = (id, primary, name, lat, lng, extra = {}) => X.normalizeOverture({id, names: {primary: name}, taxonomy: {primary, hierarchy: []}, lat, lng, confidence: 0.95, operating_status: 'open', ...extra});

test('category mapping: OSM tags and Overture taxonomy map to SceneLink types; non-venues are skipped', () => {
  assert.equal(X.mapOsmCategory({amenity: 'restaurant', cuisine: 'italian'}).type, 'restaurant');
  assert.equal(X.mapOsmCategory({amenity: 'restaurant', cuisine: 'italian'}).cuisine, 'Italian');
  assert.equal(X.mapOsmCategory({amenity: 'bar', name: 'The Wine Room'}).type, 'wine_bar');
  assert.equal(X.mapOsmCategory({amenity: 'bar', bar: 'cocktail'}).type, 'cocktail_bar');
  assert.equal(X.mapOsmCategory({amenity: 'pub'}).type, 'pub');
  assert.equal(X.mapOsmCategory({amenity: 'nightclub'}).type, 'nightclub');
  assert.equal(X.mapOsmCategory({amenity: 'ice_cream'}).type, 'dessert');
  assert.equal(X.mapOsmCategory({shop: 'bakery'}).type, 'bakery');
  assert.equal(X.mapOsmCategory({craft: 'brewery'}).type, 'brewery');
  assert.deepEqual(X.mapOsmCategory({amenity: 'bar', rooftop: 'yes', live_music: 'yes'}).tags.sort(), ['live_music', 'rooftop']);
  assert.equal(X.mapOsmCategory({amenity: 'bank'}), null);
  assert.equal(X.mapOvertureCategory({taxonomy: {primary: 'coffee_shop'}}).type, 'cafe');
  assert.equal(X.mapOvertureCategory({taxonomy: {primary: 'cocktail_bar'}}).type, 'cocktail_bar');
  assert.equal(X.mapOvertureCategory({taxonomy: {primary: 'dance_club'}}).type, 'nightclub');
  assert.equal(X.mapOvertureCategory({taxonomy: {primary: 'italian_restaurant'}}).cuisine, 'Italian');
  assert.equal(X.mapOvertureCategory({taxonomy: {primary: 'deli'}}).type, 'restaurant');
  for (const skip of ['shipping_or_delivery_service', 'courier_and_delivery_service', 'grocery_store', 'food_truck', 'music_school'])
    assert.equal(X.mapOvertureCategory({taxonomy: {primary: skip}}), null, skip);
  assert.ok(X.SCENELINK_TYPES.every(t => typeof t === 'string'));
});

test('dedupe: same venue across OSM + Overture merges; nearby different venues and same-name far venues stay separate', () => {
  const a = osm(1, {name: "Neptune Oyster", amenity: 'restaurant', 'addr:housenumber': '63', 'addr:street': 'Salem Street', phone: '(617) 742-3474'}, 42.36340, -71.05613);
  const b = ov('ov-1', 'seafood_restaurant', 'Neptune Oyster Bar', 42.36345, -71.05620, {phones: ['+16177423474'], websites: ['https://neptuneoyster.com']});
  const c = ov('ov-2', 'pizza_restaurant', 'Regina Pizzeria', 42.36350, -71.05600);
  const d = ov('ov-3', 'coffee_shop', 'Neptune Oyster', 42.39000, -71.10000);
  const lic = X.normalizeBostonLicense({businessname: 'NEPTUNE OYSTER', dbaname: '', latitude: '42.3634', longitude: '-71.0561', licstatus: 'Active', property_id: '9', address: '63 Salem St'});
  assert.ok(X.isSameVenue(a, b));
  assert.ok(!X.isSameVenue(a, c));
  assert.ok(!X.isSameVenue(a, d));
  const merged = X.clusterCandidates([b, c, d, a, lic]);
  assert.equal(merged.length, 3);
  const neptune = merged.find(m => m.name === 'Neptune Oyster');
  assert.deepEqual(neptune.sources.map(s => s.source).sort(), ['openstreetmap', 'overture']);
  assert.equal(neptune.website, 'https://neptuneoyster.com/');
  assert.equal(neptune.phone, '+1-617-742-3474');
  assert.equal(neptune.license_active, true);
  // Order independence
  assert.deepEqual(X.clusterCandidates([a, lic, d, c, b]).map(m => m.key).sort(), merged.map(m => m.key).sort());
  // Same place ID always wins; different place IDs never merge.
  assert.ok(X.isSameVenue({...c, google_place_id: 'ChIJabcdefghij'}, {...d, google_place_id: 'ChIJabcdefghij'}));
  assert.ok(!X.isSameVenue({...a, google_place_id: 'ChIJabcdefghij'}, {...b, google_place_id: 'ChIJzzzzzzzzzz'}));
});

test('areas + quality gate: coverage towns, Boston neighborhoods, closed/chain/single-source rules', () => {
  const cambridge = X.assignArea(42.3736, -71.1190);
  assert.equal(cambridge.city, 'Cambridge');
  assert.equal(cambridge.neighborhood, 'Harvard Square');
  assert.equal(cambridge.neighborhood_slug, 'harvard-square');
  assert.equal(X.assignArea(42.3647, -71.0542).city, 'Boston');
  assert.equal(X.assignArea(42.3647, -71.0542).neighborhood, 'North End');
  assert.equal(X.assignArea(42.3647, -71.0542).neighborhood_slug, 'north-end');
  assert.equal(X.assignArea(42.351, -71.045).neighborhood_slug, 'seaport');
  assert.equal(X.assignArea(41.0, -70.0), null);
  const base = {type: 'restaurant', tags: [], area: {city: 'Boston', neighborhood: 'North End'}, sources: [{source: 'openstreetmap'}], source: 'openstreetmap', name: 'X', address: '1 Main St', website: 'https://x.example'};
  assert.equal(X.qualityDecision(base), 'publish');
  assert.equal(X.qualityDecision({...base, closed: true}), 'reject:closed');
  assert.equal(X.qualityDecision({...base, area: null}), 'reject:outside_coverage');
  assert.equal(X.qualityDecision({...base, chain: true}), 'reject:chain');
  assert.equal(X.qualityDecision({...base, chain: true}, {includeChains: true}), 'publish');
  assert.equal(X.qualityDecision({...base, website: null}), 'review');
  assert.equal(X.qualityDecision({...base, type: 'music', source: 'overture', sources: [{source: 'overture'}], confidence: 0.99}), 'review');
  assert.equal(X.qualityDecision({...base, name: 'Acme Development Inc', source: 'overture', sources: [{source: 'overture'}], confidence: 0.99}), 'review');
  assert.equal(X.isChain({name: "Dunkin'"}), true);
  assert.ok(X.discoveryTiles(2000).length > 50);
});

test('budget cap: charged before every call, hard stop at N requests or $X, key never exposed', async () => {
  const b = new X.Budget({maxRequests: 3, maxUsd: 0.04});
  b.charge('text_search_ids_only'); b.charge('place_details_pro'); b.charge('place_details_pro');
  assert.throws(() => b.charge('text_search_ids_only'), X.BudgetExceededError);
  const usd = new X.Budget({maxRequests: 100, maxUsd: 0.05});
  usd.charge('place_details_pro'); usd.charge('place_details_pro');
  assert.throws(() => usd.charge('place_details_pro'), /spend cap/);
  assert.equal(usd.requests, 2);
  let fetches = 0;
  const fetchImpl = async () => { fetches++; return {ok: true, json: async () => ({places: [{id: 'ChIJ_test_place_1'}]})}; };
  const client = new X.GooglePlacesClient({apiKey: 'secret-test-key', budget: new X.Budget({maxRequests: 2, maxUsd: 0}), limiter: async () => {}, fetchImpl});
  assert.deepEqual((await client.textSearchIds({textQuery: 'a', lat: 42.36, lng: -71.05})).ids, ['ChIJ_test_place_1']);
  await client.textSearchIds({textQuery: 'b', lat: 42.36, lng: -71.05});
  await assert.rejects(client.textSearchIds({textQuery: 'c', lat: 42.36, lng: -71.05}), X.BudgetExceededError);
  await assert.rejects(client.verifyMatch('ChIJ_test_place_1', {name: 'a', lat: 42.36, lng: -71.05}), X.BudgetExceededError);
  assert.equal(fetches, 2);
  assert.ok(!JSON.stringify(client).includes('secret-test-key'));
  assert.ok(!Object.keys(client).includes('key'));
  const stub = new X.GooglePlacesClient({budget: new X.Budget({maxRequests: 5, maxUsd: 1}), fetchImpl: () => { throw new Error('must not fetch'); }});
  assert.deepEqual((await stub.textSearchIds({textQuery: 'a', lat: 1, lng: 1})).ids, []);
  assert.equal(stub.stubbed, 1);
  const est = X.estimate({newVenues: 5000, existingToMatch: 1000, monthlyPhotoViews: 50000, monthlyNewVenues: 100});
  assert.equal(est.one_time.calls.place_details_pro, 6000);
  assert.equal(est.one_time.list_usd, 102);
  assert.equal(est.one_time.with_free_tier_usd, 17);
});

test('CLI guards: dry-run is local-only; apply needs explicit owner approval flags', () => {
  const env = {DATABASE_URL: 'postgresql://u@db.internal.render.com:5432/prod'};
  assert.throws(() => CLI.assertMode({_: ['plan'], 'dry-run': true}, env), /local database/);
  assert.throws(() => CLI.assertMode({_: ['plan'], 'dry-run': true}, {DATABASE_URL: 'postgresql://u@localhost/x', RENDER: 'true'}), /production host/);
  assert.equal(CLI.assertMode({_: ['plan'], 'dry-run': true}, {DATABASE_URL: 'postgresql://u@127.0.0.1:5432/x'}).mode, 'plan');
  assert.ok(CLI.isLocalDatabase('postgresql:///x?host=/tmp'));
  assert.throws(() => CLI.assertMode({_: ['apply']}, env), /confirm-production/);
  assert.throws(() => CLI.assertMode({_: ['apply'], 'confirm-production': CLI.APPLY_CONFIRMATION}, env), /VENUE_EXPANSION_APPROVED/);
  assert.throws(() => CLI.assertMode({_: ['apply'], 'confirm-production': CLI.APPLY_CONFIRMATION}, {...env, VENUE_EXPANSION_APPROVED: 'yes'}), /max-new/);
  assert.throws(() => CLI.assertMode({_: ['apply'], 'confirm-production': CLI.APPLY_CONFIRMATION, 'max-new': '10', 'google-match': true}, {...env, VENUE_EXPANSION_APPROVED: 'yes'}), /max-requests/);
  assert.deepEqual(CLI.parseCsv('a,b\n"x, y",2\n'), [{a: 'x, y', b: '2'}]);
});

test('idempotent upserts: rerun inserts nothing, existing venues only get NULL fields filled', async () => {
  const {PGlite} = require('@electric-sql/pglite'); const db = await PGlite.create();
  try {
    await db.exec(`CREATE TABLE venues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug varchar(255) UNIQUE NOT NULL, name varchar(255) NOT NULL, type varchar(50), category varchar(50), cuisine varchar(100),
      address varchar(500), neighborhood varchar(100), neighborhood_slug text, city varchar(100), state varchar(10), zip_code varchar(20), lat numeric(10,6), lng numeric(10,6), phone varchar(30), website varchar(500),
      hours_display varchar(255), tags jsonb DEFAULT '[]', source varchar(50) DEFAULT 'curated', is_active boolean DEFAULT true, needs_manual_review boolean DEFAULT false, price_level integer DEFAULT 2,
      rating numeric(3,2) DEFAULT 0, review_count integer DEFAULT 0, google_place_id varchar(255), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());`);
    const sql = fs.readFileSync(path.join(__dirname, '../migrations/029_venue_expansion.sql'), 'utf8');
    await db.exec(sql); await db.exec(sql); // migration is re-runnable
    const pool = {query: (q, v) => db.query(q, v)};
    const curated = (await db.query(`INSERT INTO venues (slug, name, type, lat, lng, phone, website) VALUES ('curated-1', 'Curated Spot', 'bar', 42.3634, -71.0561, NULL, 'https://curated.example/') RETURNING *`)).rows[0];
    const v = X.clusterCandidates([osm(77, {name: 'Fresh Spot', amenity: 'cafe', 'addr:housenumber': '5', 'addr:street': 'Main St', website: 'https://fresh.example', opening_hours: 'Mo-Fr 07:00-15:00'}, 42.3736, -71.1190)])[0];
    v.area = X.assignArea(v.lat, v.lng); v.google_place_id = 'ChIJ_fresh_place_1';
    const one = await X.upsertVenue(pool, v, {runId: null});
    assert.equal(one.outcome, 'inserted');
    const two = await X.upsertVenue(pool, v, {runId: null});
    assert.equal(two.outcome, 'unchanged');
    assert.equal(two.venueId, one.venueId);
    const row = (await db.query('SELECT * FROM venues WHERE id = $1', [one.venueId])).rows[0];
    assert.equal(row.rating, null); assert.equal(row.price_level, null); assert.equal(row.review_count, null);
    assert.equal(row.photo_source, 'google_live'); assert.equal(row.google_place_id, 'ChIJ_fresh_place_1');
    assert.equal(row.source, 'openstreetmap'); assert.equal(row.source_id, 'node/77'); assert.equal(row.city, 'Cambridge');
    assert.equal(row.data_attribution[0].license, 'ODbL-1.0');
    const link = X.clusterCandidates([ov('ov-9', 'bar', 'Curated Spot', 42.36341, -71.05611, {phones: ['617-555-0100'], websites: ['https://other.example']})])[0];
    link.area = X.assignArea(link.lat, link.lng);
    const existing = {...curated};
    assert.equal((await X.upsertVenue(pool, link, {existing})).outcome, 'updated');
    assert.equal((await X.upsertVenue(pool, link, {existing})).outcome, 'linked');
    const after = (await db.query('SELECT phone, website FROM venues WHERE id = $1', [curated.id])).rows[0];
    assert.equal(after.phone, '+1-617-555-0100');
    assert.equal(after.website, 'https://curated.example/');
    assert.equal(Number((await db.query('SELECT count(*) FROM venues')).rows[0].count), 2);
    assert.equal(Number((await db.query('SELECT count(*) FROM venue_source_links')).rows[0].count), 2);
  } finally { await db.close(); }
});

test('photo attribution route validates the place id and never works without the server key', async () => {
  const express = require('express'); const app = express(); app.use('/api/photo', require('../src/routes/photo_proxy'));
  const saved = process.env.GOOGLE_PLACES_API_KEY; delete process.env.GOOGLE_PLACES_API_KEY;
  const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const get = p => new Promise((resolve, reject) => http.get({host: '127.0.0.1', port: server.address().port, path: p}, res => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  try {
    assert.equal(await get('/api/photo/attribution?place=bad%20id'), 400);
    assert.equal(await get('/api/photo/attribution?place=ChIJ_valid_place_id'), 503);
    assert.equal(await get('/api/photo?name=places/ChIJ_valid_place_id/photos/latest'), 503);
  } finally { server.close(); if (saved !== undefined) process.env.GOOGLE_PLACES_API_KEY = saved; }
});

test('bundled OSM and Boston licence files match the offline --osm-file and --boston-file parsers', () => {
  const osm = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/venue-expansion/osm-2026-12-09-greater-boston.json'), 'utf8'));
  assert.equal(Array.isArray(osm.elements) && osm.elements.length, 8217);
  const uk = osm.elements.find(el => Number(el.lat) > 51);
  const ukNorm = X.normalizeOsm(uk);
  assert.ok(ukNorm);
  assert.equal(X.assignArea(ukNorm.lat, ukNorm.lng), null);
  const boston = osm.elements.find(el => Number(el.lat) > 42.3 && Number(el.lat) < 42.4 && Number(el.lon) < -71 && el.tags && el.tags.amenity === 'restaurant' && el.tags.name);
  const bostonNorm = X.normalizeOsm(boston);
  assert.ok(bostonNorm);
  assert.ok(X.assignArea(bostonNorm.lat, bostonNorm.lng).neighborhood_slug);
  const rows = CLI.parseCsv(fs.readFileSync(path.join(__dirname, '../data/venue-expansion/boston-food-2026-12-09.csv'), 'utf8'));
  assert.equal(rows[0].businessname.includes('100 Federal'), true);
  assert.equal(rows.filter(row => { const n = X.normalizeBostonLicense(row); return n && n.active; }).length, 3157);
});
