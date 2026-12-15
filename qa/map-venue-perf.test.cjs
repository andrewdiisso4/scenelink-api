'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');
const discoveryMod = require('../src/services/venue-duplicate-discovery');

const HARBOR = '11111111-1111-4111-8111-111111111111';
const ALIAS = '22222222-2222-4222-8222-222222222222';
const ALPHA = '33333333-3333-4333-8333-333333333333';
const ZEBRA = '44444444-4444-4444-8444-444444444444';
const KEPT = '55555555-5555-4555-8555-555555555555';
const LOOSE = '66666666-6666-4666-8666-666666666666';
const INACTIVE = '77777777-7777-4777-8777-777777777777';

function planText(result) {
  return result.rows.map(row => row['QUERY PLAN'] || row['query plan'] || JSON.stringify(row)).join('\n');
}

test('hot discovery SQL skips to_jsonb unless the schema is still unknown', () => {
  assert.equal(discoveryMod.visibleDiscoveryHotSQL('v', null).startsWith("((to_jsonb(v)->>'hidden_at') IS NULL AND (to_jsonb(v)->>'duplicate_of' IS NULL"), true);
  assert.equal(discoveryMod.visibleDiscoveryHotSQL('v', {duplicate_of: false, duplicate_review: false}), 'TRUE');
  const column = discoveryMod.visibleDiscoveryColumnSQL('v');
  assert.equal(column.includes('to_jsonb('), false);
  assert.equal(column.includes('v.duplicate_of IS NULL'), true);
  assert.throws(() => discoveryMod.visibleDiscoveryColumnSQL('v;drop'), /alias/i);
});

test('migration 035 is registered, idempotent, and does not rewrite venues', async () => {
  const root = path.resolve(__dirname, '..');
  const sql = fs.readFileSync(path.join(root, 'migrations/035_map_venue_perf_indexes.sql'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  assert.match(server, /035_/);
  assert.match(sql, /idx_venues_discovery_name/);
  assert.match(sql, /idx_venues_map_points/);
  assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bINSERT INTO venues\b/i);

  const source = server;
  const start = source.indexOf('async function applySqlMigrations()');
  const end = source.indexOf('// ==================== DATABASE INIT', start);
  const submitted = [];
  const context = {
    fs, path, __dirname: path.join(root, 'src'), process: {env: {}},
    pool: {query: async text => { submitted.push(text); return {rows: []}; }},
    console: {log() {}, error() {}},
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.run=applySqlMigrations;', context);
  await context.run();
  assert.equal(submitted.includes(sql), true);
  assert.equal(submitted.includes(fs.readFileSync(path.join(root, 'migrations/017_venue_fact_reviews.sql'), 'utf8')), false);

  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE launch_schema_versions (version text PRIMARY KEY);
      CREATE TABLE venues (
        id uuid PRIMARY KEY,
        slug text,
        name text NOT NULL,
        type text,
        category text,
        cuisine text,
        neighborhood text,
        lat numeric,
        lng numeric,
        buzz_score numeric,
        is_active boolean,
        description text
      );
      INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, lat, lng, buzz_score, is_active, description)
      VALUES ('${HARBOR}', 'harbor', 'Harbor Bar', 'bar', 'bar', 'seafood', 'Seaport', 42.351, -71.045, 3, true, '${'wide '.repeat(40)}');`);
    const before = (await db.query('SELECT id, slug, name, neighborhood, lat, lng, description FROM venues')).rows;
    await db.exec(sql);
    await db.exec(sql);
    assert.deepEqual((await db.query('SELECT id, slug, name, neighborhood, lat, lng, description FROM venues')).rows, before);
    const indexes = (await db.query(`SELECT indexname FROM pg_indexes
      WHERE indexname IN ('idx_venues_discovery_name','idx_venues_map_points') ORDER BY indexname`)).rows.map(row => row.indexname);
    assert.deepEqual(indexes, ['idx_venues_discovery_name', 'idx_venues_map_points']);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM launch_schema_versions WHERE version='map-venue-perf-2026-12-12'")).rows[0].n, 1);
  } finally {
    await db.close();
  }
});

test('GET /api/venues and /api/map/points keep their shape and avoid a per-row to_jsonb scan', async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = previousSecret && previousSecret.length >= 32
    ? previousSecret
    : 'test-only-jwt-secret-map-venue-perf-32b';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const db = new PGlite();
  const queries = [];
  const adapter = {
    async query(sql, params) {
      queries.push({sql, params});
      return db.query(sql, params);
    },
  };
  const dbPath = require.resolve('../src/config/database');
  const previousDb = require.cache[dbPath];
  require.cache[dbPath] = {id: dbPath, filename: dbPath, loaded: true, exports: adapter};
  const mapPath = require.resolve('../src/routes/map');
  const previousMap = require.cache[mapPath];
  delete require.cache[mapPath];
  try {
    await db.exec(`
      CREATE TABLE venues (
        id uuid PRIMARY KEY,
        slug text,
        name text NOT NULL,
        type text,
        category text,
        cuisine text,
        neighborhood text,
        neighborhood_slug text,
        city text,
        state text,
        address text,
        price_level integer,
        price_label text,
        field_provenance jsonb NOT NULL DEFAULT '{}',
        source text,
        enriched_at timestamptz,
        last_enriched_at timestamptz,
        needs_manual_review boolean,
        lat numeric,
        lng numeric,
        website text,
        has_real_photo boolean,
        reservation_url text,
        opentable_url text,
        resy_url text,
        reservation_live boolean,
        reservation_provider text,
        trending boolean,
        featured boolean,
        spotlight boolean,
        google_photo_names jsonb NOT NULL DEFAULT '[]',
        photo_source text,
        google_place_id text,
        image_url text,
        hours_json jsonb,
        hours_display text,
        is_active boolean NOT NULL DEFAULT true,
        business_status text,
        duplicate_of uuid,
        duplicate_review jsonb NOT NULL DEFAULT '{}',
        buzz_score numeric,
        rating numeric,
        description text,
        vibe text,
        vibe_tags jsonb,
        tags jsonb
      );
      CREATE TABLE events (
        id uuid PRIMARY KEY,
        is_active boolean,
        source_review_status text,
        source_reviewed_at timestamptz,
        source text,
        source_url text,
        date date,
        venue_id uuid,
        lat numeric,
        lng numeric,
        title text,
        category text,
        venue_name text,
        venue_slug text,
        venue_neighborhood text,
        start_time text,
        end_time text,
        price text,
        event_url text,
        image_url text,
        attraction_key text,
        event_class text
      );
      CREATE TABLE launch_schema_versions (version text PRIMARY KEY);
    `);
    const review = JSON.stringify({
      status: 'reviewed_duplicate',
      canonical_id: HARBOR,
      alias_identity: {name: 'Alias Cafe', address: '9 Test St', city: 'Boston'},
      canonical_identity: {name: 'Harbor Bar', address: '1 Harbor', city: 'Boston'},
    });
    const insert = `INSERT INTO venues (
      id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, address,
      lat, lng, is_active, duplicate_of, duplicate_review, buzz_score, description
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17)`;
    const wide = 'stored-only '.repeat(80);
    await db.query(insert, [HARBOR, 'harbor-bar', 'Harbor Bar', 'bar', 'bar', 'seafood', 'Seaport', null, 'Boston', '1 Harbor', 42.351, -71.045, true, null, '{}', 4, wide]);
    await db.query(insert, [ALIAS, 'alias-cafe', 'Alias Cafe', 'cafe', 'cafe', 'coffee', 'Seaport', null, 'Boston', '9 Test St', 42.352, -71.044, true, HARBOR, review, 9, wide]);
    await db.query(insert, [ALPHA, 'alpha-cafe', 'Alpha Cafe', 'cafe', 'cafe', 'coffee', 'Back Bay', null, 'Boston', '2 Bay', 42.351, -71.081, true, null, '{}', 1, wide]);
    await db.query(insert, [ZEBRA, 'zebra-room', 'Zebra Room', 'restaurant', 'restaurant', 'american', 'Elsewhere', null, 'Boston', '9 Far', 41, -70, true, null, '{}', 2, wide]);
    await db.query(insert, [KEPT, 'kept-hall', 'Kept Hall', 'restaurant', 'restaurant', 'american', 'Beacon Hill', 'beacon-hill', 'Boston', '3 Hill', 42.3647, -71.0542, true, null, '{}', 3, wide]);
    await db.query(insert, [LOOSE, 'loose-cafe', 'Loose Cafe', 'cafe', 'cafe', 'coffee', 'North End', null, 'Boston', '4 End', 42.3647, -71.054, true, HARBOR, '{}', 0, wide]);
    await db.query(insert, [INACTIVE, 'inactive-inn', 'Inactive Inn', 'bar', 'bar', 'seafood', 'Seaport', null, 'Boston', '5 Closed', 42.351, -71.046, false, null, '{}', 8, wide]);
    const before = (await db.query('SELECT id, name, neighborhood_slug, lat, lng, description FROM venues ORDER BY id')).rows;
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/035_map_venue_perf_indexes.sql'), 'utf8'));
    assert.deepEqual((await db.query('SELECT id, name, neighborhood_slug, lat, lng, description FROM venues ORDER BY id')).rows, before);

    const legacy = discoveryMod.visibleDiscoveryVenueSQL('v');
    const column = discoveryMod.visibleDiscoveryColumnSQL('v');
    const compared = (await db.query(`SELECT v.id, (${legacy}) AS legacy, (${column}) AS column_sql FROM venues v ORDER BY v.id`)).rows;
    for (const row of compared) assert.equal(row.column_sql, row.legacy, row.id);
    assert.equal(compared.find(row => row.id === ALIAS).column_sql, false);
    assert.equal(compared.find(row => row.id === LOOSE).column_sql, true);
    assert.equal(compared.find(row => row.id === HARBOR).column_sql, true);

    const router = express.Router();
    require('../src/launch/discovery').install({
      router,
      pool: adapter,
      auth: {optionalAuth: (_req, _res, next) => next()},
    });
    const map = require('../src/routes/map');
    const app = express();
    app.use('/api', router);
    app.use('/api/map', map);
    const server = await new Promise(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function get(url) {
      const response = await fetch(origin + url);
      return {status: response.status, cache: response.headers.get('cache-control'), body: await response.json()};
    }
    try {
      const page = await get('/api/venues?limit=1&offset=1');
      assert.equal(page.status, 200);
      assert.match(page.cache, /public/);
      assert.match(page.cache, /max-age=/);
      assert.equal(page.body.view, 'card');
      assert.equal(page.body.selection_basis, 'catalog_not_live_availability');
      assert.equal(page.body.total, 5);
      assert.equal(page.body.limit, 1);
      assert.equal(page.body.offset, 1);
      assert.equal(page.body.has_more, true);
      assert.equal(page.body.venues.length, 1);
      assert.equal(page.body.venues[0].slug, 'harbor-bar');
      assert.equal(page.body.venues[0].rating, null);
      assert.equal(page.body.venues[0].neighborhood, 'Seaport');
      assert.equal(Object.hasOwn(page.body.venues[0], 'description'), false);
      assert.equal(JSON.stringify(page.body).includes('stored-only'), false);

      const seaport = await get('/api/venues?neighborhood=seaport');
      assert.equal(seaport.status, 200);
      assert.deepEqual(seaport.body.venues.map(venue => venue.slug), ['harbor-bar']);
      assert.equal(seaport.body.neighborhood_resolved, 'seaport');
      const badOffset = await get('/api/venues?offset=-1');
      assert.equal(badOffset.status, 400);

      const points = await get('/api/map/points?kinds=venue');
      assert.equal(points.status, 200);
      assert.match(points.cache, /public/);
      assert.match(points.cache, /max-age=/);
      assert.equal(points.body.coverage.venues.total, 5);
      assert.equal(points.body.coverage.venues.with_coords, 5);
      assert.equal(points.body.coverage.events.total, 0);
      assert.deepEqual(points.body.filters.kinds, ['venue']);
      const slugs = points.body.venues.map(venue => venue.slug).sort();
      assert.deepEqual(slugs, ['alpha-cafe', 'harbor-bar', 'kept-hall', 'loose-cafe', 'zebra-room']);
      const harbor = points.body.venues.find(venue => venue.slug === 'harbor-bar');
      assert.equal(harbor.kind, 'venue');
      assert.equal(harbor.rating, null);
      assert.equal(harbor.neighborhood_slug, null);
      assert.equal(typeof harbor.lat, 'number');
      assert.equal(typeof harbor.lng, 'number');
      assert.equal(harbor.url, '/venues/harbor-bar');
      assert.equal(Object.hasOwn(harbor, 'description'), false);
      assert.equal(points.body.counts_by_category.venues, 5);
      assert.equal(points.body.total, 5);
      const seaportPoints = await get('/api/map/points?kinds=venue&neighborhood=seaport');
      assert.deepEqual(seaportPoints.body.venues.map(venue => venue.slug), ['harbor-bar']);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    const listSql = queries.find(query => query.sql.includes('ORDER BY lower(v.name)') && query.sql.includes('AS field_provenance'));
    const mapSql = queries.find(query => query.sql.includes('ORDER BY v.buzz_score'));
    assert.ok(listSql, 'directory query was captured');
    assert.ok(mapSql, 'map query was captured');
    for (const query of [listSql, mapSql]) {
      assert.equal(/to_jsonb\s*\(/i.test(query.sql), false, query.sql.slice(0, 180));
      assert.match(query.sql, /duplicate_of IS NULL/);
    }
    assert.match(listSql.sql, /v\.field_provenance/);
    assert.doesNotMatch(mapSql.sql, /attending_count/);
    assert.doesNotMatch(mapSql.sql, /v\.description/);

    await db.exec('SET enable_seqscan = off');
    const listPlan = planText(await db.query('EXPLAIN (FORMAT TEXT) ' + listSql.sql, listSql.params));
    const mapPlan = planText(await db.query('EXPLAIN (FORMAT TEXT) ' + mapSql.sql, mapSql.params));
    assert.match(listPlan, /idx_venues_discovery_name/);
    assert.match(mapPlan, /idx_venues_map_points/);
    assert.doesNotMatch(listPlan + mapPlan, /to_jsonb/i);
    assert.deepEqual((await db.query('SELECT id, neighborhood_slug, lat, lng FROM venues ORDER BY id')).rows,
      before.map(row => ({id: row.id, neighborhood_slug: row.neighborhood_slug, lat: row.lat, lng: row.lng})));
  } finally {
    if (previousDb) require.cache[dbPath] = previousDb; else delete require.cache[dbPath];
    if (previousMap) require.cache[mapPath] = previousMap; else delete require.cache[mapPath];
    await db.close();
  }
});
