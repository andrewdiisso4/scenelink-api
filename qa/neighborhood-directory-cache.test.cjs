'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');
const N = require('../src/services/neighborhoods');
const licensed = require('../web/frontend/images/venues/licensed-photos.json');

const HARBOR = '11111111-1111-4111-8111-111111111111';
const ALIAS = '22222222-2222-4222-8222-222222222222';
const PROXY = '33333333-3333-4333-8333-333333333333';
const LIVE = '44444444-4444-4444-8444-444444444444';
const EXTRA = '55555555-5555-4555-8555-555555555555';
const LATER = '66666666-6666-4666-8666-666666666666';
const ALLEY = 'db32c169-e07a-4de5-bae0-63ae59a4eaf7';
const LIST_KEYS = ['directory_loaded_at', 'neighborhoods', 'regions', 'totals'];
const TOTAL_KEYS = ['neighborhoods', 'venues', 'with_venues'];
const AREA_KEYS = ['aliases', 'bbox', 'blurb', 'center', 'city', 'counts', 'has_page', 'hero_mode', 'hero_photo_url', 'is_featured', 'kind', 'license', 'name', 'parent_slug', 'photo_credits', 'preview_photos', 'region', 'region_label', 'silhouette', 'slug', 'sort_order', 'source', 'source_url', 'top_categories', 'url'];
const DETAIL_KEYS = [...AREA_KEYS, 'directory_loaded_at', 'directory_updated_at', 'facets', 'featured_events_tonight', 'found', 'geojson', 'top_cuisines', 'top_types'].sort();
const COUNT_KEYS = ['bars', 'cafes', 'events_tonight', 'events_upcoming', 'nightlife', 'open_now', 'restaurants', 'venues', 'with_photo'];
const PHOTO_KEYS = ['url', 'venue_name', 'venue_slug'];
const CREDIT_KEYS = ['author', 'license', 'source', 'url'];

function sorted(value) { return Object.keys(value).sort(); }
function noRating(value, pathName = '$') {
  if (!value || typeof value !== 'object') return;
  if (Object.prototype.hasOwnProperty.call(value, 'rating') && value.rating != null) assert.fail(pathName + '.rating is set');
  for (const [key, child] of Object.entries(value)) noRating(child, pathName + '.' + key);
}
async function waitFor(fn, ms = 2000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('timed out waiting for directory state');
}

test('cold neighborhood directory is single-flight, serves stale data, and keeps its shape', async () => {
  process.env.JWT_SECRET = 'test-only-jwt-secret-neighborhood-cache-0123456789';
  const db = new PGlite();
  let releaseHold = () => {};
  let hold = null;
  let failDirectory = false;
  let venueQueries = 0;
  const adapter = {
    async query(sql, params) {
      if (typeof sql === 'string' && sql.includes('-- directory-venues')) {
        venueQueries += 1;
        if (failDirectory) {
          const err = new Error('directory refresh failed');
          err.code = '57014';
          throw err;
        }
        if (hold) await hold;
      }
      return db.query(sql, params);
    },
  };
  const dbPath = require.resolve('../src/config/database');
  const previous = require.cache[dbPath];
  require.cache[dbPath] = {id: dbPath, filename: dbPath, loaded: true, exports: adapter};
  delete require.cache[require.resolve('../src/routes/neighborhoods')];
  const neighborhoods = require('../src/routes/neighborhoods');
  const app = express();
  app.use('/api/neighborhoods', neighborhoods);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({error: 'failed'});
  });
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function get(url) {
    const response = await fetch(origin + url);
    return {status: response.status, cache: response.headers.get('cache-control'), body: await response.json()};
  }
  try {
    await db.exec(`
      CREATE TABLE venues (
        id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
        neighborhood text, neighborhood_slug text, city text, address text,
        lat numeric, lng numeric, is_active boolean DEFAULT true, business_status text,
        hours_json jsonb, hours_display text, has_real_photo boolean, price_level integer,
        updated_at timestamptz DEFAULT now(), image_url text, cover_image_url text,
        featured boolean DEFAULT false, google_photo_names jsonb, google_place_id text,
        photo_source text, duplicate_of uuid, duplicate_review jsonb NOT NULL DEFAULT '{}'
      );
      CREATE TABLE events (
        id uuid PRIMARY KEY, title text, category text, venue_id uuid, venue_name text,
        venue_neighborhood text, neighborhood_slug text, date date, start_time text, end_time text,
        is_active boolean, source text, source_url text, source_review_status text,
        source_reviewed_at timestamptz, attraction_key text, event_class text
      );
    `);
    const alley = licensed[ALLEY];
    const review = JSON.stringify({
      status: 'reviewed_duplicate',
      canonical_id: HARBOR,
      alias_identity: {name: 'Alias Cafe', address: '9 Test St', city: 'Boston'},
      canonical_identity: {name: 'Harbor Bar', address: '1 Harbor', city: 'Boston'},
    });
    await db.query(`INSERT INTO venues (
        id, slug, name, type, category, neighborhood, neighborhood_slug, city, address, lat, lng,
        is_active, has_real_photo, image_url, google_photo_names, google_place_id, photo_source,
        duplicate_of, duplicate_review
      ) VALUES
      ($1,'harbor','Harbor Bar','bar','bar','Seaport','seaport','Boston','1 Harbor',42.351,-71.045,true,true,'https://images.scenelink.app/fixtures/harbor.jpg',NULL,NULL,NULL,NULL,'{}'),
      ($2,'alias-cafe','Alias Cafe','cafe','cafe','Seaport','seaport','Boston','9 Test St',42.352,-71.044,true,true,'https://images.scenelink.app/fixtures/alias.jpg',NULL,NULL,NULL,$1,$6::jsonb),
      ($3,'proxy-only','Proxy Only','bar','bar','Downtown','downtown','Boston','2 Downtown',NULL,NULL,true,true,NULL,$7::jsonb,NULL,NULL,NULL,'{}'),
      ($4,'live-only','Live Only','cafe','cafe','Back Bay','back-bay','Boston','3 Bay',NULL,NULL,true,true,NULL,NULL,$8,'google_live',NULL,'{}'),
      ($5,'alley','The Alley Bar','bar','bar','Beacon Hill','beacon-hill',$9,$10,$11,$12,true,false,NULL,NULL,NULL,NULL,NULL,'{}')
    `, [HARBOR, ALIAS, PROXY, LIVE, ALLEY, review, JSON.stringify(['places/ChIJdowntownproxy9/photos/proxyPHOTO9']), 'ChIJbackbaylive1', alley.city, alley.address, alley.lat, alley.lng]);
    neighborhoods.clearDirectoryCache();
    hold = new Promise(resolve => { releaseHold = resolve; });
    const pending = Promise.all([
      get('/api/neighborhoods'),
      get('/api/neighborhoods'),
      get('/api/neighborhoods'),
      get('/api/neighborhoods/downtown'),
    ]);
    await waitFor(() => neighborhoods.directoryBuildCount() === 1 && venueQueries === 1);
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(neighborhoods.directoryBuildCount(), 1);
    assert.equal(venueQueries, 1);
    releaseHold();
    hold = null;
    const [list, second, third, detail] = await pending;
    assert.equal(list.status, 200);
    assert.equal(second.status, 200);
    assert.equal(third.status, 200);
    assert.equal(detail.status, 200);
    assert.match(list.cache, /public/);
    assert.match(list.cache, /max-age=300/);
    assert.equal(list.body.directory_loaded_at, second.body.directory_loaded_at);
    assert.equal(list.body.directory_loaded_at, third.body.directory_loaded_at);
    assert.equal(list.body.totals.venues, 4);
    assert.deepEqual(sorted(list.body), LIST_KEYS);
    assert.deepEqual(sorted(list.body.totals), TOTAL_KEYS);
    assert.equal(list.body.regions[0].id, 'all');
    const seaport = list.body.neighborhoods.find(area => area.slug === 'seaport');
    const downtown = list.body.neighborhoods.find(area => area.slug === 'downtown');
    const beacon = list.body.neighborhoods.find(area => area.slug === 'beacon-hill');
    const backBay = list.body.neighborhoods.find(area => area.slug === 'back-bay');
    for (const area of list.body.neighborhoods) assert.deepEqual(sorted(area), AREA_KEYS);
    assert.deepEqual(sorted(seaport.counts), COUNT_KEYS);
    assert.equal(seaport.counts.venues, 1);
    assert.equal(seaport.hero_mode, 'photo');
    assert.deepEqual(seaport.preview_photos, [
      {url: 'https://images.scenelink.app/fixtures/harbor.jpg', venue_name: 'Harbor Bar', venue_slug: 'harbor'},
    ]);
    assert.deepEqual(sorted(seaport.preview_photos[0]), PHOTO_KEYS);
    assert.deepEqual(beacon.preview_photos, []);
    assert.equal(beacon.hero_mode, 'map');
    assert.deepEqual(downtown.preview_photos.map(photo => photo.venue_slug), ['alley', 'proxy-only']);
    assert.equal(downtown.hero_mode, 'photo');
    assert.equal(downtown.hero_photo_url, alley.url);
    assert.equal(downtown.preview_photos[0].url, alley.url);
    assert.equal(downtown.preview_photos[1].url, '/api/photo?name=places/ChIJdowntownproxy9/photos/proxyPHOTO9&w=600');
    assert.ok(downtown.photo_credits.some(credit => credit.url === alley.url));
    assert.deepEqual(sorted(downtown.photo_credits.find(credit => credit.url === alley.url)), CREDIT_KEYS);
    assert.deepEqual(backBay.preview_photos, [
      {url: '/api/photo?name=places/ChIJbackbaylive1/photos/latest&w=600', venue_name: 'Live Only', venue_slug: 'live-only'},
    ]);
    assert.equal(backBay.hero_mode, 'photo');
    assert.deepEqual(sorted(detail.body), DETAIL_KEYS);
    assert.equal(detail.body.found, true);
    assert.deepEqual(sorted(detail.body.facets), ['cuisines', 'price_levels', 'vibes']);
    assert.equal(detail.body.hero_mode, 'photo');
    assert.ok(detail.body.preview_photos.length > 0);
    noRating(list.body);
    noRating(detail.body);

    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, is_active)
      VALUES ($1,'extra-cafe','Extra Cafe','cafe','cafe','Somerville','somerville','Somerville',true)`, [EXTRA]);
    hold = new Promise(resolve => { releaseHold = resolve; });
    neighborhoods.expireDirectoryCache();
    const stalePending = get('/api/neighborhoods');
    const stale = await Promise.race([
      stalePending.then(body => ({body})),
      new Promise(resolve => setTimeout(() => resolve({timeout: true}), 500)),
    ]);
    assert.equal(stale.timeout, undefined);
    assert.equal(stale.body.status, 200);
    assert.equal(stale.body.body.totals.venues, 4);
    assert.equal(stale.body.body.directory_loaded_at, list.body.directory_loaded_at);
    const idle = neighborhoods.whenDirectoryIdle();
    releaseHold();
    hold = null;
    await idle;
    const refreshed = await get('/api/neighborhoods');
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.totals.venues, 5);
    assert.notEqual(refreshed.body.directory_loaded_at, list.body.directory_loaded_at);
    assert.deepEqual(sorted(refreshed.body.neighborhoods[0]), AREA_KEYS);

    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, is_active)
      VALUES ($1,'later-cafe','Later Cafe','cafe','cafe','Somerville','somerville','Somerville',true)`, [LATER]);
    const buildsBeforeFailure = neighborhoods.directoryBuildCount();
    failDirectory = true;
    neighborhoods.expireDirectoryCache();
    const failed = await get('/api/neighborhoods');
    assert.equal(failed.status, 200);
    assert.equal(failed.body.totals.venues, 5);
    await waitFor(() => neighborhoods.directoryBuildCount() === buildsBeforeFailure + 1);
    await neighborhoods.whenDirectoryIdle();
    const still = await get('/api/neighborhoods');
    assert.equal(still.status, 200);
    assert.equal(still.body.totals.venues, 5);
    assert.equal(still.body.directory_loaded_at, refreshed.body.directory_loaded_at);
    assert.equal(neighborhoods.directoryBuildCount(), buildsBeforeFailure + 1);
  } finally {
    releaseHold();
    await new Promise(resolve => server.close(resolve));
    if (previous) require.cache[dbPath] = previous; else delete require.cache[dbPath];
    delete require.cache[require.resolve('../src/routes/neighborhoods')];
    await db.close();
  }
});

test('production-sized neighborhood directory builds from narrow queries', async (t) => {
  const db = new PGlite();
  const seen = [];
  const adapter = {
    async query(sql, params) {
      const result = await db.query(sql, params);
      seen.push({sql: String(sql), rows: result.rows.length});
      return result;
    },
  };
  const dbPath = require.resolve('../src/config/database');
  const previous = require.cache[dbPath];
  require.cache[dbPath] = {id: dbPath, filename: dbPath, loaded: true, exports: adapter};
  delete require.cache[require.resolve('../src/routes/neighborhoods')];
  const neighborhoods = require('../src/routes/neighborhoods');
  try {
    await db.exec(`
      CREATE TABLE venues (
        id uuid PRIMARY KEY, slug text, name text NOT NULL, type text, category text, cuisine text,
        address text, neighborhood text, neighborhood_slug text, city text, state text,
        lat numeric, lng numeric, description text, short_desc text, hours_json jsonb, hours_display text,
        image_url text, image_urls jsonb DEFAULT '[]', cover_image_url text, tags jsonb DEFAULT '[]',
        badges jsonb DEFAULT '[]', features jsonb DEFAULT '[]', vibe text, vibe_tags jsonb DEFAULT '[]',
        highlight text, featured boolean DEFAULT false, is_active boolean DEFAULT true, business_status text,
        google_place_id text, google_photo_names jsonb DEFAULT '[]', has_real_photo boolean DEFAULT false,
        photo_source text, field_provenance jsonb NOT NULL DEFAULT '{}', duplicate_of uuid,
        duplicate_review jsonb NOT NULL DEFAULT '{}', data_attribution jsonb DEFAULT '[]',
        review_reasons jsonb DEFAULT '[]', price_level integer, updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE events (
        id uuid PRIMARY KEY, title text, category text, venue_id uuid, venue_name text,
        venue_neighborhood text, neighborhood_slug text, date date, start_time text, end_time text,
        is_active boolean, source text, source_url text, source_review_status text,
        source_reviewed_at timestamptz, attraction_key text, event_class text
      );
    `);
    await db.exec(`
      INSERT INTO venues (
        id, slug, name, type, category, cuisine, address, neighborhood, city, state,
        description, short_desc, hours_json, hours_display, image_url, image_urls, cover_image_url,
        tags, features, vibe, vibe_tags, highlight, featured, is_active, business_status,
        google_place_id, google_photo_names, has_real_photo, photo_source, field_provenance,
        data_attribution, price_level
      )
      SELECT
        md5(i::text)::uuid,
        'fictional-' || i,
        'Fictional Venue ' || i,
        (ARRAY['restaurant','cafe','bar','nightclub','pub'])[1 + (i % 5)],
        (ARRAY['restaurant','cafe','bar','nightlife','pub'])[1 + (i % 5)],
        (ARRAY['Italian','American','Seafood','Coffee',NULL])[1 + (i % 5)],
        i || ' Test Street',
        'Synthetic',
        'Boston',
        'MA',
        repeat(md5('description' || i), 32),
        repeat(md5('short' || i), 4),
        jsonb_build_object('periods', jsonb_build_array(jsonb_build_object('open', jsonb_build_object('day', 1, 'hour', 11, 'minute', 0), 'close', jsonb_build_object('day', 1, 'hour', 22, 'minute', 0))), 'source', repeat(md5('hours' || i), 16)),
        'Synthetic hours',
        CASE WHEN i <= 1857 THEN 'https://images.scenelink.app/fixtures/' || md5('photo' || i) || '.jpg' ELSE NULL END,
        CASE WHEN i <= 1857 THEN (
          SELECT jsonb_agg('https://example.invalid/photo/' || md5((i * 10 + j)::text) || repeat(md5('media' || j), 8))
          FROM generate_series(1, 8) j
        ) ELSE '[]'::jsonb END,
        CASE WHEN i <= 400 THEN 'https://images.scenelink.app/fixtures/cover-' || i || '.jpg' ELSE NULL END,
        '["fictional","benchmark"]'::jsonb,
        '["synthetic"]'::jsonb,
        CASE WHEN i % 4 = 0 THEN 'lively' ELSE NULL END,
        CASE WHEN i % 4 = 0 THEN '["lively","date-night"]'::jsonb ELSE '[]'::jsonb END,
        repeat(md5('highlight' || i), 4),
        i % 50 = 0,
        true,
        NULL,
        CASE WHEN i <= 1857 THEN 'ChIJ' || md5('place' || i) ELSE NULL END,
        CASE WHEN i <= 1857 THEN jsonb_build_array('places/ChIJ' || md5('place' || i) || '/photos/' || repeat(md5('gphoto' || i), 6)) ELSE '[]'::jsonb END,
        i <= 1857,
        CASE WHEN i <= 200 THEN 'google_live' ELSE NULL END,
        jsonb_build_object('license', 'fictional-test-only', 'evidence', repeat(md5('source' || i), 48)),
        jsonb_build_array(jsonb_build_object('source', 'fictional', 'note', repeat(md5('attr' || i), 8))),
        1 + (i % 4)
      FROM generate_series(1, 7000) i
    `);
    const centers = N.list();
    await db.query(`
      WITH numbered AS (SELECT id, row_number() OVER (ORDER BY id) AS n FROM venues)
      UPDATE venues v
      SET neighborhood_slug = ($1::text[])[(n % ${centers.length}) + 1],
          lat = ($2::float8[])[(n % ${centers.length}) + 1] + ((n % 7) - 3) * 0.0008,
          lng = ($3::float8[])[(n % ${centers.length}) + 1] + ((n % 5) - 2) * 0.0008
      FROM numbered
      WHERE v.id = numbered.id AND numbered.n % 10 <> 0
    `, [centers.map(area => area.slug), centers.map(area => area.center.lat), centers.map(area => area.center.lng)]);
    neighborhoods.clearDirectoryCache();
    seen.length = 0;
    const started = Date.now();
    const directory = await neighborhoods.loadDirectory(adapter);
    const elapsed = Date.now() - started;
    t.diagnostic('cold directory build ' + elapsed + 'ms, rows ' + directory.rows.length);
    assert.ok(elapsed < 5000, 'cold directory build took ' + elapsed + 'ms');
    assert.equal(directory.rows.length, 7000);
    assert.equal(neighborhoods.directoryBuildCount(), 1);
    assert.ok([...directory.photoIndex.values()].some(list => list.length > 0));
    const directorySql = seen.filter(query => query.sql.includes('-- directory-'));
    assert.equal(directorySql.length, 3);
    for (const query of seen) assert.equal(query.sql.includes('to_jsonb('), false, query.sql.slice(0, 120));
    const photos = directorySql.find(query => query.sql.includes('-- directory-photos'));
    const venues = directorySql.find(query => query.sql.includes('-- directory-venues'));
    assert.ok(photos);
    assert.ok(venues);
    assert.match(photos.sql, /duplicate_of IS NULL/);
    assert.match(venues.sql, /v\.vibe/);
    assert.equal(venues.rows, 7000);
    assert.equal(photos.rows, 1857);
    const after = seen.length;
    await neighborhoods.loadDirectory(adapter);
    assert.equal(seen.length, after);
    assert.equal(await neighborhoods.warmDirectory(adapter), true);
    assert.equal(neighborhoods.directoryBuildCount(), 1);
  } finally {
    if (previous) require.cache[dbPath] = previous; else delete require.cache[dbPath];
    delete require.cache[require.resolve('../src/routes/neighborhoods')];
    await db.close();
  }
});
