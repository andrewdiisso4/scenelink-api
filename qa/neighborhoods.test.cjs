'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const N = require('../src/services/neighborhoods');
const { labelDiff } = N;

function noRating(value, pathName = '$') {
  if (!value || typeof value !== 'object') return;
  if (Object.prototype.hasOwnProperty.call(value, 'rating') && value.rating != null) {
    assert.fail(`${pathName}.rating is ${value.rating}`);
  }
  for (const [key, child] of Object.entries(value)) noRating(child, pathName + '.' + key);
}

test('spatial assignment uses curated names and retires generic Boston', () => {
  assert.equal(N.assignNeighborhood(42.3647, -71.0542).slug, 'north-end');
  assert.equal(N.assignNeighborhood(42.351, -71.045).name, 'Seaport');
  assert.equal(N.assignNeighborhood(42.3625, -71.086).slug, 'kendall-square');
  assert.equal(N.assignNeighborhood(42.3736, -71.099).slug, 'inman-square');
  assert.equal(N.assignNeighborhood(42.3884, -71.1191).slug, 'north-cambridge');
  assert.equal(N.assignNeighborhood(41, -70), null);
  assert.equal(N.list().some(n => n.slug === 'boston' || n.name === 'Boston'), false);
  const southie = N.expand(['southie']);
  assert.deepEqual(southie.slugs, ['south-boston']);
  assert.equal(N.expand(['Boston']).recognized, false);
  assert.ok(N.expand(['Cambridge']).slugs.includes('kendall-square'));
  assert.equal(N.expand(['Kendall']).slugs[0], 'kendall-square');
  const boundaries = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/neighborhoods/boundaries.geojson'), 'utf8'));
  assert.ok(boundaries.features.length >= 40);
  assert.equal(boundaries.features.some(f => f.properties.name === 'Boston'), false);
});

test('dry-run label diff reports contested Seaport, Beacon Hill, Downtown and Cambridge changes', () => {
  const report = labelDiff([
    { id: '1', name: 'Waterfront', neighborhood: 'Boston', lat: 42.351, lng: -71.045 },
    { id: '2', name: 'Hill', neighborhood: 'Beacon Hill', lat: 42.3555, lng: -71.06 },
    { id: '3', name: 'Same', neighborhood: 'North End', lat: 42.3647, lng: -71.0542 },
    { id: '4', name: 'Square', neighborhood: 'Cambridge', lat: 42.3736, lng: -71.119 },
    { id: '5', name: 'Outside', neighborhood: 'Boston', lat: 41, lng: -70 },
  ]);
  assert.equal(report.mode, undefined);
  assert.equal(report.changes.find(row => row.id === '1').after, 'Seaport');
  assert.equal(report.changes.find(row => row.id === '2').before, 'Beacon Hill');
  assert.equal(report.changes.find(row => row.id === '2').after, 'Downtown');
  assert.equal(report.changes.find(row => row.id === '3'), undefined);
  assert.equal(report.changes.find(row => row.id === '4').after, 'Harvard Square');
  assert.equal(report.changes.find(row => row.id === '5').after, '(unassigned)');
  assert.ok(report.contested.seaport.some(row => row.id === '1'));
  assert.ok(report.contested.beacon_hill.some(row => row.id === '2'));
  assert.ok(report.contested.downtown.some(row => row.id === '2'));
  assert.ok(report.contested.cambridge.some(row => row.id === '4'));
  noRating(report);
});

test('neighborhood counts match across the directory, venue list, and map', async () => {
  process.env.JWT_SECRET = 'test-only-jwt-secret-neighborhoods-0123456789';
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE venues (
        id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
        neighborhood text, neighborhood_slug text, city text, address text,
        lat numeric, lng numeric, is_active boolean DEFAULT true, business_status text, buzz_score numeric,
        hours_json jsonb, hours_display text, has_real_photo boolean, price_level integer,
        price_label text, updated_at timestamptz DEFAULT now(), image_url text, rating numeric
      );
      CREATE TABLE events (
        id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid,
        venue_name text, venue_slug text, venue_neighborhood text, neighborhood_slug text,
        image_url text, date date, start_time text, end_time text, price text,
        is_featured boolean DEFAULT false, is_active boolean DEFAULT true,
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        event_url text, source text, external_id text, source_url text,
        source_review_status text, source_reviewed_at timestamptz,
        lat numeric, lng numeric, attraction_key text, event_class text
      );
    `);
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/030_neighborhoods.sql'), 'utf8'));
    await N.seed(db);
    const hours = JSON.stringify({ periods: [0, 1, 2, 3, 4, 5, 6].map(day => ({ open: { day, hour: 0, minute: 0 }, close: { day, hour: 23, minute: 59 } })) });
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, lat, lng, is_active, has_real_photo, hours_json, rating, image_url)
      VALUES
      ('11111111-1111-4111-8111-111111111111','harbor','Harbor Bar','bar','bar','Seaport','seaport','Boston',42.351,-71.045,true,true,$1::jsonb,4.9,'https://images.scenelink.app/fixtures/harbor.jpg'),
      ('22222222-2222-4222-8222-222222222222','oyster','Oyster','restaurant','restaurant','Seaport','seaport','Boston',42.352,-71.044,true,true,null,4.2,'https://images.scenelink.app/fixtures/oyster.jpg'),
      ('33333333-3333-4333-8333-333333333333','bay','Bay Cafe','cafe','cafe','Back Bay','back-bay','Boston',42.351,-71.081,true,false,null,null,null),
      ('44444444-4444-4444-8444-444444444444','southie','Southie Text','restaurant','restaurant','South Boston',null,'Boston',42.337,-71.047,true,false,null,5,null),
      ('55555555-5555-4555-8555-555555555555','generic','Generic Boston','restaurant','restaurant','Boston',null,'Boston',42.351,-71.046,true,false,null,3.3,null)`, [hours]);
    const dbPath = require.resolve('../src/config/database');
    const previous = require.cache[dbPath];
    const adapter = { query: (sql, params) => db.query(sql, params) };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: adapter };
    for (const mod of ['../src/routes/neighborhoods', '../src/routes/map']) delete require.cache[require.resolve(mod)];
    const neighborhoods = require('../src/routes/neighborhoods');
    const map = require('../src/routes/map');
    neighborhoods.clearDirectoryCache();
    const app = express();
    app.use('/api/neighborhoods', neighborhoods);
    app.use('/api/map', map);
    const server = app.listen(0);
    const get = async url => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + url);
      return { status: response.status, body: await response.json() };
    };
    try {
      const list = await get('/api/neighborhoods');
      const seaport = list.body.neighborhoods.find(n => n.slug === 'seaport');
      const backBay = list.body.neighborhoods.find(n => n.slug === 'back-bay');
      const southBoston = list.body.neighborhoods.find(n => n.slug === 'south-boston');
      assert.equal(seaport.counts.venues, 2);
      assert.equal(seaport.counts.bars, 1);
      assert.equal(seaport.counts.restaurants, 1);
      assert.equal(seaport.counts.with_photo, 2);
      assert.equal(seaport.counts.open_now, 1);
      assert.equal(seaport.region, 'waterfront');
      assert.equal(seaport.region_label, 'Waterfront & Harbor');
      assert.deepEqual(seaport.preview_photos, ['https://images.scenelink.app/fixtures/harbor.jpg', 'https://images.scenelink.app/fixtures/oyster.jpg']);
      assert.equal(seaport.hero_photo_url, seaport.preview_photos[0]);
      assert.equal(backBay.hero_photo_url, null);
      assert.deepEqual(backBay.preview_photos, []);
      assert.deepEqual(seaport.top_categories.map(row => row.key), ['restaurant', 'bar']);
      const somerville = list.body.neighborhoods.find(n => n.slug === 'somerville');
      assert.equal(somerville.has_page, true);
      assert.equal(somerville.url, '/neighborhoods/somerville');
      assert.equal(somerville.region, 'cambridge-somerville');
      assert.equal(list.body.totals.neighborhoods, list.body.neighborhoods.length);
      assert.equal(list.body.totals.venues, 5);
      assert.ok(list.body.totals.with_venues >= 3);
      assert.equal(list.body.regions[0].id, 'all');
      assert.equal(backBay.counts.venues, 1);
      assert.equal(southBoston.counts.venues, 1);
      assert.equal(list.body.neighborhoods.some(n => n.slug === 'boston' || n.name === 'Boston'), false);
      const venues = await get('/api/neighborhoods/seaport/venues');
      const mapPoints = await get('/api/map/points?kinds=venue&neighborhood=seaport');
      const bySouthie = await get('/api/neighborhoods/south-boston/venues?neighborhood=ignored');
      const byAlias = await get('/api/map/points?kinds=venue&neighborhood=southie');
      const unknown = await get('/api/neighborhoods/not-a-real-neighborhood');
      const generic = await get('/api/neighborhoods/resolve?q=Boston');
      const resolved = await get('/api/neighborhoods/resolve?lat=42.351&lng=-71.045');
      assert.equal(venues.status, 200);
      assert.equal(venues.body.total, seaport.counts.venues);
      assert.equal(mapPoints.status, 200);
      assert.equal(mapPoints.body.venues.length, seaport.counts.venues);
      assert.equal(mapPoints.body.counts_by_category.venues, seaport.counts.venues);
      assert.equal(mapPoints.body.neighborhood_resolved.slug, 'seaport');
      assert.ok(mapPoints.body.neighborhood_bbox);
      assert.equal(byAlias.body.venues.length, southBoston.counts.venues);
      assert.equal(bySouthie.body.total, 1);
      assert.equal(unknown.status, 200);
      assert.equal(unknown.body.found, false);
      assert.equal(generic.body.matches.length, 0);
      assert.equal(resolved.body.neighborhood.slug, 'seaport');
      for (const body of [list.body, venues.body, mapPoints.body, unknown.body, resolved.body]) noRating(body);
      assert.equal(venues.body.venues.every(v => v.rating == null), true);
      assert.equal(venues.body.venues.find(v => v.slug === 'harbor').thumbnail_url, 'https://images.scenelink.app/fixtures/harbor.jpg');
      const barsOnly = await get('/api/neighborhoods/seaport/venues?category=bar');
      const badCategory = await get('/api/neighborhoods/seaport/venues?category=not-a-group');
      assert.equal(barsOnly.body.total, 1);
      assert.equal(barsOnly.body.venues[0].slug, 'harbor');
      assert.equal(badCategory.status, 400);
    } finally {
      await new Promise(resolve => server.close(resolve));
      if (previous) require.cache[dbPath] = previous; else delete require.cache[dbPath];
      for (const mod of ['../src/routes/neighborhoods', '../src/routes/map']) delete require.cache[require.resolve(mod)];
    }
  } finally { await db.close(); }
});
