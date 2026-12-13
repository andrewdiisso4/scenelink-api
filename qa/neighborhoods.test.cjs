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
        price_label text, updated_at timestamptz DEFAULT now(), image_url text, rating numeric,
        featured boolean DEFAULT false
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
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, lat, lng, is_active, has_real_photo, image_url, featured)
      VALUES
      ('66666666-6666-4666-8666-666666666666','lab-cafe','Lab Cafe','cafe','cafe','Boston',null,'Cambridge',42.3625,-71.086,true,true,'https://images.scenelink.app/fixtures/lab.jpg',false),
      ('77777777-7777-4777-8777-777777777777','square-lab','Square Lab','cafe','cafe','Beacon Hill','beacon-hill','Boston',42.3625,-71.086,true,true,'https://images.scenelink.app/fixtures/square-lab.jpg',false),
      ('88888888-8888-4888-8888-888888888888','central-hall','Central Hall','bar','bar',null,null,'Cambridge',42.3624,-71.1034,true,true,'https://images.scenelink.app/fixtures/central.jpg',false),
      ('99999999-9999-4999-8999-999999999999','west-room','West Room','restaurant','restaurant',null,null,'Boston',42.3651,-71.06545,true,true,'https://images.scenelink.app/fixtures/west.jpg',false),
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','alpha-featured','Alpha Featured','restaurant','restaurant','Downtown','downtown','Boston',null,null,true,true,'https://res.cloudinary.com/scenelink/image/upload/c_fill,w_2400/alpha.jpg',true),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','beta-featured','Beta Featured','bar','bar','Downtown','downtown','Boston',null,null,true,true,'/api/photo?name=places/ChIJdowntownbeta1/photos/betaPHOTO1&w=600',true),
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','wide-cafe','Wide Cafe','cafe','cafe','Downtown','downtown','Boston',null,null,true,true,'https://res.cloudinary.com/scenelink/image/upload/c_fill,w_1800/wide.jpg',false),
      ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','mid-cafe','Mid Cafe','cafe','cafe','Downtown','downtown','Boston',null,null,true,true,'https://res.cloudinary.com/scenelink/image/upload/c_fill,w_900/mid.jpg',false),
      ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','narrow-cafe','Narrow Cafe','cafe','cafe','Downtown','downtown','Boston',null,null,true,true,'https://res.cloudinary.com/scenelink/image/upload/c_fill,w_320/narrow.jpg',false),
      ('ffffffff-ffff-4fff-8fff-ffffffffffff','plain-cafe','Plain Cafe','cafe','cafe','Downtown','downtown','Boston',null,null,true,true,'https://images.scenelink.app/fixtures/plain.jpg',false),
      ('12121212-1212-4121-8121-121212121212','proxy-room','Proxy Room','bar','bar','Downtown','downtown','Boston',null,null,true,true,'/api/photo?name=places/ChIJdowntownproxy1/photos/proxyPHOTO1&w=1400',false),
      ('13131313-1313-4131-8131-131313131313','small-proxy','Small Proxy','bar','bar','Downtown','downtown','Boston',null,null,true,true,'/api/photo?name=places/ChIJdowntownsmall1/photos/smallPHOTO1&w=400',false),
      ('14141414-1414-4141-8141-141414141414','stock-unsplash','Stock Unsplash','bar','bar','Downtown','downtown','Boston',null,null,true,false,'https://images.unsplash.com/photo-123',false),
      ('15151515-1515-4151-8151-151515151515','stock-pexels','Stock Pexels','bar','bar','Downtown','downtown','Boston',null,null,true,false,'https://images.pexels.com/photos/1/photo.jpg',false),
      ('16161616-1616-4161-8161-161616161616','stock-placeholder','Stock Placeholder','bar','bar','Downtown','downtown','Boston',null,null,true,false,'https://cdn.example.com/placeholder-venue.jpg',false),
      ('17171717-1717-4171-8171-171717171717','fenway-hall','Fenway Hall','restaurant','restaurant','Fenway','fenway','Boston',null,null,true,true,'https://images.scenelink.app/fixtures/fenway.jpg',false),
      ('18181818-1818-4181-8181-181818181818','lost-photo','Lost Photo','restaurant','restaurant','Boston',null,'Boston',41,-70,true,true,'https://images.scenelink.app/fixtures/lost.jpg',false)`);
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
      assert.deepEqual(seaport.preview_photos, [
        {url: 'https://images.scenelink.app/fixtures/harbor.jpg', venue_name: 'Harbor Bar', venue_slug: 'harbor'},
        {url: 'https://images.scenelink.app/fixtures/oyster.jpg', venue_name: 'Oyster', venue_slug: 'oyster'},
      ]);
      assert.equal(seaport.hero_mode, 'photo');
      assert.equal(seaport.hero_photo_url, seaport.preview_photos[0].url);
      assert.match(seaport.silhouette, /^M/);
      assert.equal(backBay.hero_photo_url, null);
      assert.equal(backBay.hero_mode, 'map');
      assert.deepEqual(backBay.preview_photos, []);
      const slugsOf = area => (area.preview_photos || []).map(photo => photo.venue_slug);
      const kendall = list.body.neighborhoods.find(n => n.slug === 'kendall-square');
      const central = list.body.neighborhoods.find(n => n.slug === 'central-square');
      const cambridge = list.body.neighborhoods.find(n => n.slug === 'cambridge');
      const harvard = list.body.neighborhoods.find(n => n.slug === 'harvard-square');
      const westEnd = list.body.neighborhoods.find(n => n.slug === 'west-end');
      const fenway = list.body.neighborhoods.find(n => n.slug === 'fenway');
      const downtown = list.body.neighborhoods.find(n => n.slug === 'downtown');
      const beacon = list.body.neighborhoods.find(n => n.slug === 'beacon-hill');
      assert.deepEqual(slugsOf(kendall), ['lab-cafe', 'square-lab']);
      assert.deepEqual(slugsOf(central), ['central-hall']);
      assert.deepEqual(slugsOf(cambridge), ['central-hall', 'lab-cafe', 'square-lab']);
      assert.equal(cambridge.hero_mode, 'photo');
      assert.deepEqual(slugsOf(harvard), []);
      assert.equal(harvard.hero_mode, 'map');
      assert.deepEqual(slugsOf(beacon), []);
      assert.equal(beacon.hero_mode, 'map');
      assert.deepEqual(slugsOf(westEnd), ['west-room']);
      assert.equal(westEnd.preview_photos[0].venue_name, 'West Room');
      assert.equal(westEnd.preview_photos[0].url, 'https://images.scenelink.app/fixtures/west.jpg');
      assert.equal(fenway.hero_mode, 'photo');
      assert.equal(fenway.preview_photos[0].venue_slug, 'fenway-hall');
      assert.deepEqual(slugsOf(downtown), ['alpha-featured', 'beta-featured', 'wide-cafe', 'mid-cafe', 'narrow-cafe', 'plain-cafe']);
      assert.equal(downtown.hero_mode, 'photo');
      assert.equal(downtown.hero_photo_url, 'https://res.cloudinary.com/scenelink/image/upload/c_fill,w_2400/alpha.jpg');
      assert.ok(downtown.preview_photos.every(photo => photo.url && photo.venue_name && photo.venue_slug));
      const everyPhoto = list.body.neighborhoods.flatMap(n => n.preview_photos || []);
      assert.equal(everyPhoto.some(photo => /unsplash\.com|pexels\.com|placeholder-/i.test(photo.url)), false);
      assert.equal(everyPhoto.some(photo => photo.venue_slug === 'lost-photo' || photo.url.includes('lost.jpg')), false);
      assert.deepEqual(seaport.top_categories.map(row => row.key), ['restaurant', 'bar']);
      const somerville = list.body.neighborhoods.find(n => n.slug === 'somerville');
      assert.equal(somerville.has_page, true);
      assert.equal(somerville.url, '/neighborhoods/somerville');
      assert.equal(somerville.region, 'cambridge-somerville');
      assert.equal(list.body.totals.neighborhoods, list.body.neighborhoods.length);
      assert.equal(list.body.totals.venues, 20);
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
      const harborPoint = mapPoints.body.venues.find(v => v.slug === 'harbor');
      assert.equal(harborPoint.slug, 'harbor');
      assert.equal(harborPoint.url, '/venues/harbor');
      assert.equal(harborPoint.thumbnail_url, 'https://images.scenelink.app/fixtures/harbor.jpg');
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
