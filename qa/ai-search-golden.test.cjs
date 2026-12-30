'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pg_trgm } = require('@electric-sql/pglite/contrib/pg_trgm');
const discovery = require('../src/launch/discovery');
const { search } = require('../src/services/ai-search');

const price = level => ({ price_level: { status: 'reviewed', value: level, source_url: 'https://example.com/menu', observed_at: '2026-06-01' } });
const venues = [
  ['00000000-0000-4000-8000-000000000101', 'fenway-late-kitchen', 'Fenway Late Kitchen', 'restaurant', 'restaurant', 'American', 'Fenway', 'fenway', 'Plates and tacos until 2 AM.', ['late-night', 'casual'], ['tacos', 'food'], [], 1, price(1), true],
  ['00000000-0000-4000-8000-000000000102', 'fenway-steak', 'Fenway Steak Room', 'restaurant', 'restaurant', 'Steakhouse', 'Fenway', 'fenway', 'A formal steak room.', ['upscale'], ['steak'], [], 4, price(4), true],
  ['00000000-0000-4000-8000-000000000103', 'lansdowne-pub', 'Lansdowne Pub', 'pub', 'pub', 'American', 'Fenway', 'fenway', 'A pub a short walk from the ballpark.', ['lively'], ['pub'], [], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000104', 'fenway-sports', 'Fenway Sports Tap', 'bar', 'bar', null, 'Fenway', 'fenway', 'Screens for the game.', ['lively'], ['sports'], [], 2, price(2), false],
  ['00000000-0000-4000-8000-000000000105', 'south-end-candle', 'South End Candle', 'restaurant', 'restaurant', 'Italian', 'South End', 'south-end', 'A quiet dining room for long meals.', ['romantic', 'date-night'], ['pasta'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000106', 'south-end-diner', 'South End Diner', 'restaurant', 'restaurant', 'American', 'South End', 'south-end', 'Counter stools and plates.', ['casual'], ['diner'], [], 1, price(1), false],
  ['00000000-0000-4000-8000-000000000107', 'south-end-tap', 'South End Tap', 'bar', 'bar', null, 'South End', 'south-end', 'A neighborhood bar.', ['casual'], [], [], 2, price(2), false],
  ['00000000-0000-4000-8000-000000000108', 'skyline-roof', 'Skyline Roof Deck', 'bar', 'bar', 'American', 'Seaport', 'seaport', 'Harbor skyline from the roof deck.', ['lively'], ['views'], ['rooftop', 'terrace'], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000109', 'harbor-view', 'Harbor View Restaurant', 'restaurant', 'restaurant', 'Seafood', 'Seaport', 'seaport', 'Windows over the harbor.', ['date-night'], ['views', 'seafood'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000110', 'cambridge-patio-brunch', 'Cambridge Patio Brunch', 'cafe', 'cafe', 'American', 'Cambridge', 'cambridge', 'Weekend plates on the patio.', ['casual'], ['brunch'], ['patio', 'outdoor'], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000111', 'cambridge-indoor-brunch', 'Cambridge Indoor Brunch', 'cafe', 'cafe', 'American', 'Cambridge', 'cambridge', 'Brunch inside a small room.', ['casual'], ['brunch'], [], 2, price(2), false],
  ['00000000-0000-4000-8000-000000000112', 'cambridge-books', 'Cambridge Books Cafe', 'cafe', 'cafe', 'Coffee', 'Cambridge', 'cambridge', 'Coffee and quiet tables.', ['low-key'], ['espresso'], [], 1, price(1), true],
  ['00000000-0000-4000-8000-000000000113', 'lumen', 'Lumen Cocktail Room', 'cocktail_bar', 'cocktail bar', null, 'Back Bay', 'back-bay', 'A candlelit cocktail room with a long marble bar.', ['upscale', 'lively', 'date-night', 'late-night'], ['cocktails'], ['craft cocktails'], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000114', 'plain-cocktail', 'Plain Cocktail Counter', 'cocktail_bar', 'cocktail bar', null, 'Downtown', 'downtown', 'Cocktails.', [], [], [], null, {}, false],
  ['00000000-0000-4000-8000-000000000115', 'generic-bar', 'Generic Bar Boston', 'bar', 'bar', null, 'Downtown', 'downtown', 'Bar in Boston.', [], [], [], null, {}, false],
  ['00000000-0000-4000-8000-000000000116', 'lantern', 'Hidden Lantern Speakeasy', 'bar', 'bar', null, 'Downtown', 'downtown', 'A speakeasy behind an unmarked door.', ['intimate', 'date-night'], ['cocktails'], ['speakeasy'], null, {}, true],
  ['00000000-0000-4000-8000-000000000117', 'cocktail-den', 'The Cocktail Den', 'cocktail_bar', 'cocktail bar', null, 'South End', 'south-end', 'Stirred drinks.', ['date-night'], ['cocktails'], [], null, {}, true],
  ['00000000-0000-4000-8000-000000000118', 'north-end', 'North End Trattoria', 'restaurant', 'restaurant', 'Italian', 'North End', 'north-end', 'Family Italian plates.', ['romantic', 'date-night'], ['pasta'], [], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000119', 'carmine', 'Carmine Table', 'restaurant', 'restaurant', 'Italian', 'Back Bay', 'back-bay', 'A quiet Italian dining room.', ['date-night', 'low-key'], ['pasta'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000120', 'wool', 'Wool Coat Coffee', 'cafe', 'cafe', 'Coffee', 'Cambridge', 'cambridge', 'A small coffee shop.', ['low-key', 'casual'], ['espresso'], [], 1, price(1), true],
  ['00000000-0000-4000-8000-000000000121', 'midnight-tacos', 'Midnight Tacos', 'restaurant', 'restaurant', 'Mexican', 'South End', 'south-end', 'Late-night tacos.', ['late-night', 'casual'], ['tacos'], [], 1, price(1), false],
  ['00000000-0000-4000-8000-000000000122', 'brew', 'Patio Brew Works', 'brewery', 'brewery', 'American', 'Somerville', 'somerville', 'House ales and a sunny patio.', ['casual'], ['beer'], ['patio'], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000123', 'wine', 'Cellar Wine Bar', 'wine_bar', 'wine bar', null, 'South End', 'south-end', 'A short wine list.', ['date-night'], ['wine'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000124', 'allston-pizza', 'Allston Pizza Oven', 'restaurant', 'restaurant', 'Italian', 'Allston', 'allston', 'Slices and pies.', ['casual'], ['pizza'], [], 1, price(1), false],
  ['00000000-0000-4000-8000-000000000125', 'oyster', 'Waterfront Oyster', 'restaurant', 'restaurant', 'Seafood', 'Seaport', 'seaport', 'Oysters on the harbor.', ['date-night'], ['oyster', 'seafood'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000126', 'jazz-bar', 'Downtown Jazz Bar', 'bar', 'bar', null, 'Downtown', 'downtown', 'A room for live music and jazz.', ['lively'], ['jazz', 'live music'], [], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000127', 'beacon', 'Beacon Hill Bistro', 'restaurant', 'restaurant', 'French', 'Beacon Hill', 'beacon-hill', 'A small French dining room.', ['intimate'], ['bistro'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000128', 'eastie-tacos', 'East Boston Taqueria', 'restaurant', 'restaurant', 'Mexican', 'East Boston', 'east-boston', 'Tacos and salsas.', ['casual'], ['tacos'], [], 1, price(1), false],
  ['00000000-0000-4000-8000-000000000129', 'ramen', 'Somerville Ramen', 'restaurant', 'restaurant', 'Japanese', 'Somerville', 'somerville', 'Ramen bowls.', ['casual'], ['ramen'], [], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000130', 'siam', 'Siam Garden', 'restaurant', 'restaurant', 'Thai', 'Cambridge', 'cambridge', 'Thai curries.', ['casual'], ['thai'], [], 2, price(2), false],
  ['00000000-0000-4000-8000-000000000131', 'tandoor', 'Tandoor House', 'restaurant', 'restaurant', 'Indian', 'Cambridge', 'cambridge', 'Tandoor breads and curry.', ['casual'], ['indian'], [], 2, price(2), false],
  ['00000000-0000-4000-8000-000000000132', 'green', 'Green Stem', 'restaurant', 'restaurant', 'Vegan', 'South End', 'south-end', 'Vegetable plates.', ['casual'], ['vegan'], [], 2, price(2), true],
  ['00000000-0000-4000-8000-000000000133', 'club', 'The Grand Nightclub', 'nightlife', 'nightclub', null, 'Downtown', 'downtown', 'A dance floor.', ['lively'], ['club'], [], 3, price(3), true],
  ['00000000-0000-4000-8000-000000000134', 'back-bay-bar', 'Back Bay Lounge', 'lounge', 'lounge', null, 'Back Bay', 'back-bay', 'Low tables.', ['upscale'], [], [], 3, price(3), true]
];

const QUERIES = [
  ['cheap late night food near Fenway', 'Fenway Late Kitchen', row => row.neighborhood === 'Fenway'],
  ['romantic dinner in the South End', 'South End Candle', row => row.neighborhood === 'South End'],
  ['rooftop bar with a view', 'Skyline Roof Deck', row => true],
  ['brunch with outdoor seating Cambridge', 'Cambridge Patio Brunch', row => row.neighborhood === 'Cambridge'],
  ['trendy cocktail bar', 'Lumen Cocktail Room', row => /cocktail|speakeasy/i.test(row.name + ' ' + row.type)],
  ['coctail', 'Lumen Cocktail Room', row => /cocktail/i.test(row.name + ' ' + row.type)],
  ['italian in the north end', 'North End Trattoria', row => row.neighborhood === 'North End'],
  ['wine bar', 'Cellar Wine Bar', row => /wine/i.test(row.name + ' ' + row.type)],
  ['brewery with a patio', 'Patio Brew Works', row => /brew/i.test(row.name + ' ' + row.type)],
  ['speakeasy', 'Hidden Lantern Speakeasy', row => /speakeasy|lantern/i.test(row.name + ' ' + row.description)],
  ['ramen', 'Somerville Ramen', row => /ramen|japanese/i.test(row.name + ' ' + row.cuisine)],
  ['jazz bar', 'Downtown Jazz Bar', row => /jazz/i.test(row.name + ' ' + (row.tags || []).join(' '))],
  ['sports bar fenway', 'Fenway Sports Tap', row => row.neighborhood === 'Fenway'],
  ['oysters in the seaport', 'Waterfront Oyster', row => row.neighborhood === 'Seaport'],
  ['coffee in cambridge', 'Wool Coat Coffee', row => row.neighborhood === 'Cambridge'],
  ['pizza in allston', 'Allston Pizza Oven', row => row.neighborhood === 'Allston'],
  ['french dinner beacon hill', 'Beacon Hill Bistro', row => row.neighborhood === 'Beacon Hill'],
  ['cheap tacos', 'Midnight Tacos', row => /taco|mexican/i.test(row.name + ' ' + row.cuisine + ' ' + (row.tags || []).join(' '))],
  ['date night', 'Carmine Table', row => true],
  ['live music', 'Downtown Jazz Bar', row => /jazz|music/i.test(row.name + ' ' + (row.tags || []).join(' '))],
  ['seafood', 'Harbor View Restaurant', row => /seafood|oyster/i.test((row.cuisine || '') + ' ' + row.name)],
  ['fenway', 'Fenway Late Kitchen', row => row.neighborhood === 'Fenway'],
  ['south end', 'South End Candle', row => row.neighborhood === 'South End'],
  ['cambridge cafes', 'Cambridge Books Cafe', row => row.neighborhood === 'Cambridge'],
  ['late night', 'Fenway Late Kitchen', row => true],
  ['outdoor seating', 'Cambridge Patio Brunch', row => true],
  ['rooftop', 'Skyline Roof Deck', row => true],
  ['cocktail lounge', 'Lumen Cocktail Room', row => /cocktail|lounge|speakeasy/i.test(row.name + ' ' + row.type)],
  ['pub near fenway', 'Lansdowne Pub', row => row.neighborhood === 'Fenway'],
  ['somerville brewery', 'Patio Brew Works', row => row.neighborhood === 'Somerville'],
  ['east boston tacos', 'East Boston Taqueria', row => row.neighborhood === 'East Boston'],
  ['lumen', 'Lumen Cocktail Room', row => true],
  ['hidden lantern', 'Hidden Lantern Speakeasy', row => true],
  ['back bay italian', 'Carmine Table', row => row.neighborhood === 'Back Bay'],
  ['thai food cambridge', 'Siam Garden', row => /thai|siam/i.test(row.name + ' ' + row.cuisine)],
  ['indian curry', 'Tandoor House', row => /indian|tandoor/i.test(row.name + ' ' + row.cuisine)],
  ['vegan south end', 'Green Stem', row => row.neighborhood === 'South End'],
  ['nightclub downtown', 'The Grand Nightclub', row => /night|club/i.test(row.name + ' ' + row.type)],
  ['cozy coffee cambridge', 'Wool Coat Coffee', row => row.neighborhood === 'Cambridge'],
  ['steak in fenway', 'Fenway Steak Room', row => row.neighborhood === 'Fenway'],
  ['bars with a view', 'Skyline Roof Deck', row => true],
  ['open late fenway', 'Fenway Late Kitchen', row => row.neighborhood === 'Fenway'],
  ['affordable dinner cambridge', 'Siam Garden', row => row.neighborhood === 'Cambridge'],
  ['sushi', 'Somerville Ramen', row => /japanese|ramen/i.test(row.name + ' ' + row.cuisine)],
  ['patio somerville', 'Patio Brew Works', row => row.neighborhood === 'Somerville'],
  ['waterfront seafood', 'Waterfront Oyster', row => /sea|oyster|harbor/i.test(row.name + ' ' + (row.cuisine || ''))],
  ['lounge in the back bay', 'Back Bay Lounge', row => row.neighborhood === 'Back Bay'],
  ['mexican food', 'East Boston Taqueria', row => /mexican|taco/i.test(row.name + ' ' + (row.cuisine || '') + ' ' + (row.tags || []).join(' '))],
  ['dinner in the north end', 'North End Trattoria', row => row.neighborhood === 'North End'],
  ['cocktail bar south end', 'The Cocktail Den', row => row.neighborhood === 'South End']
];

function byName(name) { return venues.find(row => row[2] === name); }

async function database() {
  const db = new PGlite({ extensions: { pg_trgm } });
  let trgm = false;
  try { await db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm'); trgm = true; } catch (_) { trgm = false; }
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY, slug text, name text NOT NULL, type text, category text, cuisine text,
    neighborhood text, neighborhood_slug text, city text, state text, address text, description text, short_desc text,
    vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean DEFAULT true,
    business_status text, source text, field_provenance jsonb, price_level int, cover_image_url text, image_url text,
    lat numeric, lng numeric, hours_display text, hours_json jsonb, rating numeric, review_count int,
    has_real_photo boolean, google_photo_names jsonb)`);
  await db.exec(`CREATE TABLE events (
    id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text, venue_slug text,
    venue_neighborhood text, image_url text, date date, start_time text, end_time text, price text, is_featured boolean,
    created_at timestamptz, updated_at timestamptz, event_url text, source text, external_id text, source_url text,
    source_review_status text, source_reviewed_at timestamptz, lat numeric, lng numeric, attraction_key text, event_class text, is_active boolean)`);
  await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
  await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text)');
  for (const row of venues) {
    await db.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, state, address, description, short_desc, tags, vibe_tags, features, badges, is_active, source, field_provenance, price_level, has_real_photo, google_photo_names, image_url, rating, review_count)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Boston','MA','1 Test St',$9,$9,$10::jsonb,$11::jsonb,$12::jsonb,'[]'::jsonb,true,'qa',$13::jsonb,$14,$15,$16::jsonb,$17,$18,$19)`, [
      row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], JSON.stringify(row[10]), JSON.stringify(row[9]), JSON.stringify(row[11]),
      JSON.stringify(row[13] || {}), row[12], row[14] === true, row[14] ? JSON.stringify(['places/test/photos/one']) : '[]', row[14] ? 'https://example.com/' + row[1] + '.jpg' : null,
      row[14] ? 4.6 : 3.2, row[14] ? 80 : 4
    ]);
  }
  await db.query(`INSERT INTO events (id, title, description, category, venue_name, venue_neighborhood, date, start_time, is_active, source, source_url, source_review_status, source_reviewed_at, event_url)
    VALUES ('00000000-0000-4000-8000-000000000201', 'Fenway Jazz Night', '', 'concert', 'Lansdowne Pub', 'Fenway', CURRENT_DATE + 3, '20:00', true, 'official_venue', 'https://example.com/jazz', 'reviewed', now(), 'https://example.com/jazz')`);
  return { db, trgm };
}

async function ranked(db, q, trgm) {
  const built = discovery.build({ q }, 'all', { duplicate_of: false, duplicate_review: false, field_provenance: true }, { trgm });
  const rows = await db.query(`SELECT v.name, v.neighborhood, v.type, v.cuisine, v.description, v.tags FROM venues v WHERE ${built.where} ORDER BY ${built.order} LIMIT 8`, built.values);
  return rows.rows;
}

test('golden set of Greater Boston queries ranks real rows and invents nothing', async () => {
  const { db, trgm } = await database();
  assert.equal(trgm, true, 'pg_trgm is required for typo matching');
  const timings = [];
  const report = [];
  try {
    for (const [query, expected, accept] of QUERIES) {
      if (query === 'coctail' && !trgm) continue;
      const started = Date.now();
      const rows = await ranked(db, query, trgm);
      timings.push(Date.now() - started);
      if (!rows.length) { report.push('EMPTY ' + query); continue; }
      if (rows[0].name !== expected) report.push(query + ' top ' + rows[0].name + ' wanted ' + expected);
      else if (!accept(rows[0])) report.push(query + ' top rejected');
      else if (accept.toString().includes('neighborhood') && !rows.every(accept)) report.push(query + ' spilled ' + rows.map(row => row.name).join(', '));
      const endpointStarted = Date.now();
      const endpoint = await search(db, { q: query, limit: 8, allowLlm: false, trgm, schema: { duplicate_of: false, duplicate_review: false, field_provenance: true } });
      timings.push(Date.now() - endpointStarted);
      if (!endpoint.venues.length || endpoint.venues[0].name !== expected) report.push('endpoint ' + query + ' top ' + ((endpoint.venues[0] && endpoint.venues[0].name) || 'none'));
      for (const venue of endpoint.venues) {
        const source = byName(venue.name);
        assert.ok(source, 'unknown venue ' + venue.name);
        assert.equal(venue.neighborhood, source[6]);
        assert.equal(venue.romantic, undefined);
        assert.equal(venue.ai_vibe, undefined);
        if (Array.isArray(venue.vibe_tags)) {
          for (const tag of venue.vibe_tags) assert.ok(source[9].includes(tag), query + ' invented vibe ' + tag + ' on ' + venue.name);
        }
      }
      if (query === 'romantic dinner in the South End') {
        const diner = endpoint.venues.find(venue => venue.name === 'South End Diner');
        if (diner) assert.equal(JSON.stringify(diner.vibe_tags || []).includes('romantic'), false);
      }
      report.push(query + ' => ' + rows[0].name + ' (' + rows.length + ')');
    }
    const jazz = await search(db, { q: 'jazz near fenway', limit: 6, allowLlm: false, schema: { duplicate_of: false, duplicate_review: false } });
    assert.ok(jazz.events.some(event => event.title === 'Fenway Jazz Night'));
    assert.ok(jazz.neighborhoods.some(area => area.slug === 'fenway'));
    const nonsense = await ranked(db, 'zzzz blorple', trgm);
    assert.equal(nonsense.length, 0);
    const misses = report.filter(line => !line.includes(' => '));
    assert.deepEqual(misses, [], misses.join('\n'));
    timings.sort((a, b) => a - b);
    const p50 = timings[Math.floor(timings.length / 2)];
    const p95 = timings[Math.min(timings.length - 1, Math.ceil(timings.length * 0.95) - 1)];
    assert.ok(p50 < 250, 'fixture p50 ' + p50 + 'ms');
    console.log('[ai-search] fixture queries=' + report.length + ' p50=' + p50 + 'ms p95=' + p95 + 'ms trgm=' + trgm);
    console.log(report.join('\n'));
  } finally { await db.close(); }
});

test('search stays under a second on a production-sized directory', async () => {
  const { db, trgm } = await database();
  try {
    await db.exec(`INSERT INTO venues (id, name, type, category, neighborhood, neighborhood_slug, city, is_active, description)
      SELECT ('11111111-1111-4111-8111-' || lpad(to_hex(i), 12, '0'))::uuid, 'Bulk Bar ' || i, 'bar', 'bar', 'Downtown', 'downtown', 'Boston', true, 'A downtown bar'
      FROM generate_series(1, 7000) AS i`);
    const samples = [];
    for (const query of ['cheap late night food near Fenway', 'trendy cocktail bar', 'lumen', 'romantic dinner in the South End', 'brunch with outdoor seating Cambridge']) {
      for (let n = 0; n < 4; n++) {
        const started = Date.now();
        const rows = await ranked(db, query, trgm);
        samples.push(Date.now() - started);
        if (n === 0 && query === 'cheap late night food near Fenway') assert.equal(rows[0].name, 'Fenway Late Kitchen');
        if (n === 0 && query === 'trendy cocktail bar') assert.equal(rows[0].name, 'Lumen Cocktail Room');
      }
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length / 2)];
    console.log('[ai-search] 7000-row p50=' + p50 + 'ms max=' + samples[samples.length - 1] + 'ms');
    assert.ok(p50 < 800, 'production-sized p50 ' + p50 + 'ms');
  } finally { await db.close(); }
});

test('search migration is additive', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/037_ai_search_trgm.sql'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  assert.match(server, /037_/);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pg_trgm/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_venues_name_trgm/);
  assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bDROP\b/i);
});
