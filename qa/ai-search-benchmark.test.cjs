'use strict';
// Production-sized timings on real Postgres. Skips when no loopback test database
// is configured, so the regression job still passes without Postgres.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client, Pool } = require('pg');
const discovery = require('../src/launch/discovery');
const { search, searchIndexed } = require('../src/services/ai-search');

const QUERIES = ['sushi', 'coctail bar', 'romantic dinner in the South End', 'live music tonight', 'trendy cocktail bar', 'cheap late night food near Fenway', 'rooftop bar'];

function connectionString() {
  const fromEnv = process.env.TEST_DATABASE_URL;
  if (fromEnv && process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT === 'yes') return fromEnv;
  return '';
}

test('directory search p95 stays under a second on 7000 Postgres rows', async t => {
  const url = connectionString();
  let target;
  try { target = url ? new URL(url) : null; } catch (_) { target = null; }
  if (!target || !['127.0.0.1', '[::1]'].includes(target.hostname) || !/^\/scenelink_test_[a-z0-9_]+$/.test(target.pathname)) {
    t.skip('Set TEST_DATABASE_URL to a loopback scenelink_test_* database to run the Postgres benchmark');
    return;
  }
  const own = 'scenelink_test_searchbench';
  const admin = new Client({ connectionString: url.replace(target.pathname, '/postgres') });
  try {
    await admin.connect();
    await admin.query('DROP DATABASE IF EXISTS ' + own);
    await admin.query('CREATE DATABASE ' + own);
  } catch (err) {
    t.skip('Could not create the benchmark database: ' + err.message);
    return;
  } finally { await admin.end().catch(() => {}); }
  const bench = new Pool({ connectionString: url.replace(target.pathname, '/' + own), max: 4 });
  try {
    await bench.query('SET jit = off');
    await bench.query(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, state text, address text,
      description text, short_desc text, vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb,
      is_active boolean, business_status text, lat numeric, lng numeric, google_photo_names jsonb,
      price_level int, field_provenance jsonb, has_real_photo boolean, image_url text, cover_image_url text,
      rating numeric, review_count int, hours_json jsonb, hours_display text, source text
    )`);
    await bench.query(`CREATE TABLE events (
      id uuid PRIMARY KEY, title text, description text, category text, venue_name text, venue_neighborhood text,
      date date, start_time text, is_active boolean, source text, source_url text, source_review_status text,
      source_reviewed_at timestamptz, event_url text
    )`);
    await bench.query(`CREATE TABLE users (id uuid PRIMARY KEY)`);
    await bench.query(`CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text)`);
    await bench.query(fs.readFileSync(path.join(__dirname, '../migrations/038_ai_search_fts.sql'), 'utf8'));
    await bench.query(`
      INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, address, description, short_desc, vibe, tags, vibe_tags, features, badges, is_active, lat, lng, google_photo_names)
      SELECT gen_random_uuid(), 'v' || g,
        (ARRAY['Harbor House','Life Alive','Alive & Kicking Lobsters','Lamplighter','The Plough and Stars','Warren Towers Dining Hall','Lumen Cocktail Room','Generic Bar'])[1 + (g % 8)] || ' ' || g,
        (ARRAY['restaurant','bar','pub','cocktail_bar','cafe'])[1 + (g % 5)],
        (ARRAY['restaurant','bar','pub','cocktail bar','cafe'])[1 + (g % 5)],
        (ARRAY['American','Italian','Japanese','Mexican',NULL])[1 + (g % 5)],
        (ARRAY['Fenway','South End','Cambridge','Back Bay','Seaport'])[1 + (g % 5)],
        (ARRAY['fenway','south-end','cambridge','back-bay','seaport'])[1 + (g % 5)],
        'Boston', g || ' Example St',
        'A fictional venue description about food, drinks, and the neighborhood. ' || repeat('detail ', 40),
        'Short line', (ARRAY['casual','lively','romantic'])[1 + (g % 3)],
        '["food"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, true, 42.3, -71.1, '[]'::jsonb
      FROM generate_series(1, 7000) g`);
    await bench.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, description, is_active, tags, vibe_tags, features, badges, google_photo_names)
      VALUES
        ('11111111-1111-4111-8111-111111111111','lumen','Lumen Cocktail Room','cocktail_bar','cocktail bar',NULL,'Back Bay','back-bay','Boston','Cocktails',true,'["cocktails"]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','life','Life Alive','cafe','cafe','American','Cambridge','cambridge','Boston','Juice',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('33333333-3333-4333-8333-333333333333','jazz','Downtown Jazz Bar','bar','bar',NULL,'Downtown','downtown','Boston','A room for live music and jazz',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    await bench.query('ANALYZE venues');
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: false };
    const indexed = await searchIndexed(bench);
    const samples = [];
    for (const q of QUERIES) {
      const built = discovery.build({ q, limit: '8' }, 'all', schema, { trgm: true, vector: indexed.venue });
      const explain = await bench.query(`EXPLAIN (ANALYZE, FORMAT TEXT) SELECT COUNT(*)::int AS total FROM venues v WHERE ${built.where}`, built.countValues);
      const plan = explain.rows.map(row => row['QUERY PLAN']).join('\n');
      if (!/South End|Fenway/.test(q)) assert.match(plan, /search_tsv/, q + ' did not read the stored search vector\n' + plan);
      const executed = /Execution Time: ([0-9.]+)/.exec(plan);
      assert.ok(executed && Number(executed[1]) < 200, q + ' count ' + (executed && executed[1]) + 'ms');
      for (let n = 0; n < 3; n++) {
        const started = Date.now();
        await bench.query(`SELECT COUNT(*)::int AS total FROM venues v WHERE ${built.where}`, built.countValues);
        await bench.query(`SELECT v.id FROM venues v WHERE ${built.where} ORDER BY ${built.order} LIMIT 8`, built.values);
        samples.push(Date.now() - started);
      }
      const found = await search({ query: (sql, params) => bench.query(sql, params) }, { q, allowLlm: false, schema, trgm: true, limit: 8 });
      if (q === 'coctail bar') assert.ok(found.venues.some(row => row.name === 'Lumen Cocktail Room'));
      if (q === 'live music tonight') assert.equal(found.venues.some(row => row.name === 'Life Alive'), false);
      if (q === 'cheap late night food near Fenway') assert.equal(found.events.length, 0);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
    console.log('[ai-search] postgres 7000-row count+rank p95=' + p95 + 'ms max=' + samples[samples.length - 1] + 'ms');
    assert.ok(p95 < 1000, 'p95 ' + p95 + 'ms');
  } finally {
    await bench.end();
  }
});
