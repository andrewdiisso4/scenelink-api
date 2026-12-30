'use strict';
// Production-sized timings on real Postgres. Skips when no loopback test database
// is configured, so the regression job still passes without Postgres.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client, Pool } = require('pg');
const discovery = require('../src/launch/discovery');
const { search, searchIndexed, parseQuery, eventRecall, textClause } = require('../src/services/ai-search');
const { visibleDiscoveryVenueSQL } = require('../src/services/venue-duplicate-discovery');
const { availableVenueSQL } = require('../src/services/venue-helpers');

const QUERIES = ['sushi', 'coctail', 'trendy cocktail bar', 'rooftop bar in seaport', 'date night in the south end', 'cheap late night food near fenway', 'cheap food near the south end', 'sushi near the north end', 'rooftop near back bay', 'live music', 'things to do this weekend', 'Celtics'];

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
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text,
      venue_slug text, venue_neighborhood text, date date, start_time text, end_time text, price text,
      is_featured boolean, image_url text, is_active boolean, source text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, event_url text, external_id text,
      attraction_key text, event_class text, lat numeric, lng numeric, created_at timestamptz, updated_at timestamptz
    )`);
    await bench.query(`CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)`);
    await bench.query(`CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)`);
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
    await bench.query(`INSERT INTO events (id, title, description, category, venue_name, venue_neighborhood, date, is_active, source, source_url, source_review_status, source_reviewed_at, event_url)
      VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Weekend Symphony','A jazz concert','concert','Symphony Hall','Fenway', CURRENT_DATE + 3, true, 'official_venue','https://example.com/a','reviewed', now(), 'https://example.com/a'),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Alive Juice Class','Wellness','wellness','Life Alive','Cambridge', CURRENT_DATE + 3, true, 'official_venue','https://example.com/b','reviewed', now(), 'https://example.com/b')`);
    await bench.query(`ALTER TABLE venues ADD COLUMN IF NOT EXISTS duplicate_review jsonb`);
    await bench.query(`UPDATE venues SET description = description || $1, duplicate_review = '{"status":"clean"}'::jsonb`, [' ' + 'wide '.repeat(80)]);
    await bench.query('CREATE INDEX idx_venues_neighborhood_slug ON venues (neighborhood_slug)');
    await bench.query('ANALYZE venues');
    const legacy = `SELECT count(*)::int AS n FROM venues v WHERE ${availableVenueSQL('v')} AND ${visibleDiscoveryVenueSQL('v')}`;
    const legacyPlan = await bench.query('EXPLAIN (ANALYZE, FORMAT TEXT) ' + legacy);
    const legacyTime = /Execution Time: ([0-9.]+)/.exec(legacyPlan.rows.map(row => row['QUERY PLAN']).join('\n'));
    console.log('[ai-search] neighborhood to_jsonb scan ' + (legacyTime && legacyTime[1]) + 'ms');
    console.log(legacyPlan.rows.map(row => row['QUERY PLAN']).join('\n'));
    const bucketPlan = await bench.query(`EXPLAIN (ANALYZE, FORMAT TEXT) SELECT v.neighborhood_slug, lower(btrim(COALESCE(v.neighborhood,''))) AS label, count(*)::int AS n
      FROM venues v WHERE ${availableVenueSQL('v')} AND (v.neighborhood_slug IS NOT NULL OR btrim(COALESCE(v.neighborhood,'')) <> '') GROUP BY 1, 2`);
    console.log('[ai-search] countBuckets plan');
    console.log(bucketPlan.rows.map(row => row['QUERY PLAN']).join('\n'));
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: false };
    const searchSamples = [];
    for (const q of QUERIES) {
      const started = Date.now();
      const found = await search(bench, { q, allowLlm: false, schema, trgm: true, limit: 8 });
      const took = Date.now() - started;
      searchSamples.push(took);
      console.log('[ai-search] ' + q + ' ' + took + 'ms venues=' + found.venues.length + ' events=' + found.events.length);
      const cap = q === 'cheap late night food near fenway' || q === 'things to do this weekend' ? 300 : 800;
      assert.ok(took <= cap, q + ' cold llm=0 took ' + took + 'ms');
      if (q === 'things to do this weekend') assert.ok(found.venues.length > 0);
      if (q === 'live music') {
        assert.equal(found.venues.some(row => row.name === 'Life Alive'), false);
        assert.ok(found.events.some(event => event.title === 'Weekend Symphony'));
        assert.equal(found.events.some(event => event.title === 'Alive Juice Class'), false);
      }
    }
    const fenwayRepeats = [];
    for (let n = 0; n < 5; n++) {
      const started = Date.now();
      await search(bench, { q: 'cheap late night food near fenway', allowLlm: false, schema, trgm: true, limit: 3 + n });
      fenwayRepeats.push(Date.now() - started);
    }
    console.log('[ai-search] fenway fresh repeats ' + fenwayRepeats.join(',') + 'ms');
    assert.ok(Math.max(...fenwayRepeats) <= 300, 'fenway repeats ' + fenwayRepeats.join(','));
    searchSamples.sort((a, b) => a - b);
    const searchP95 = searchSamples[Math.ceil(searchSamples.length * 0.95) - 1];
    const fenway = parseQuery('cheap late night food near fenway');
    const fenwayValues = [];
    const addFenway = value => { fenwayValues.push(value); return '$' + fenwayValues.length; };
    const fenwayText = textClause(fenway, addFenway, { vector: 'v.search_tsv', phrases: false });
    const fenwayWhere = [availableVenueSQL('v'), ...fenwayText.filters];
    const fenwayOrder = '(' + fenwayText.score.join(' + ') + ') DESC';
    const fenwayPlan = await bench.query('EXPLAIN (ANALYZE, FORMAT TEXT) SELECT v.id FROM venues v WHERE ' + fenwayWhere.join(' AND ') + ' ORDER BY ' + fenwayOrder + ' LIMIT 24', fenwayValues);
    const fenwaySqlPlan = fenwayPlan.rows.map(row => row['QUERY PLAN']).join('\n');
    const fenwayTime = /Execution Time: ([0-9.]+)/.exec(fenwaySqlPlan);
    console.log('[ai-search] fenway ranked ' + (fenwayTime && fenwayTime[1]) + 'ms slug=' + (fenwaySqlPlan.includes("'{fenway}'") ? 'fenway-only' : 'broad'));
    assert.ok(fenwayTime && Number(fenwayTime[1]) < 400, 'fenway ranked query ' + (fenwayTime && fenwayTime[1]) + 'ms');
    assert.doesNotMatch(fenwaySqlPlan, /to_jsonb\(v\)/);
    assert.match(fenwaySqlPlan, /'\{fenway\}'/);
    assert.doesNotMatch(fenwaySqlPlan, /back-bay|beacon-hill|south-end/);
    console.log('[ai-search] cold search() llm off p95=' + searchP95 + 'ms max=' + searchSamples[searchSamples.length - 1] + 'ms');
    assert.ok(searchP95 < 1000, 'cold search p95 ' + searchP95 + 'ms');
    const live = parseQuery('live music');
    const liveValues = [];
    const addLive = value => { liveValues.push(value); return '$' + liveValues.length; };
    const liveRecall = eventRecall(live, addLive, { vector: 'e.search_tsv' });
    const livePlan = await bench.query('EXPLAIN (ANALYZE, FORMAT TEXT) SELECT e.id FROM events e WHERE e.is_active IS TRUE AND ' + liveRecall.sql, liveValues);
    console.log('[ai-search] live music events plan');
    console.log(livePlan.rows.map(row => row['QUERY PLAN']).join('\n'));
    const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
    process.env.CONCIERGE_LLM_ENABLED = 'true';
    process.env.OPENAI_API_KEY = 'test-only-not-a-key';
    try {
      const llmStarted = Date.now();
      const withModel = await search(bench, {
        q: 'please find me a place for oysters and a view tonight',
        allowLlm: true,
        schema,
        trgm: true,
        transport: async () => {
          await new Promise(resolve => setTimeout(resolve, 400));
          return { output_text: JSON.stringify({ neighborhoods: [], cuisines: [], venue_type: null, vibes: [], features: [], price_max: null, open: null, keywords: ['oysters'] }) };
        }
      });
      const llmTook = Date.now() - llmStarted;
      console.log('[ai-search] search with a 400ms model parse ' + llmTook + 'ms source=' + withModel.parsed.source);
      assert.equal(withModel.parsed.source, 'llm');
      assert.equal(withModel.llm_parse_used, true);
      assert.ok(llmTook < 2000, 'llm search ' + llmTook + 'ms');
      const hungStarted = Date.now();
      const hung = await search(bench, {
        q: 'looking for a quiet corner serving oysters tonight please',
        allowLlm: true,
        schema,
        trgm: true,
        timeoutMs: 1500,
        transport: (_body, signal) => new Promise((_resolve, reject) => {
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (signal.aborted) fail();
          else signal.addEventListener('abort', fail, { once: true });
        })
      });
      const hungTook = Date.now() - hungStarted;
      console.log('[ai-search] hung model falls back in ' + hungTook + 'ms source=' + hung.parsed.source);
      assert.equal(hung.llm_parse_used, false);
      assert.equal(hung.parsed.source, 'rules');
      assert.ok(hungTook < 2200, 'timeout search ' + hungTook + 'ms');
    } finally {
      if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
      if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
    }
    const indexed = await searchIndexed(bench);
    const samples = [];
    for (const q of QUERIES) {
      const built = discovery.build({ q, limit: '8' }, 'all', schema, { trgm: true, vector: indexed.venue });
      const explain = await bench.query(`EXPLAIN (ANALYZE, FORMAT TEXT) SELECT COUNT(*)::int AS total FROM venues v WHERE ${built.where}`, built.countValues);
      const plan = explain.rows.map(row => row['QUERY PLAN']).join('\n');
      if (!/south end|fenway|north end|back bay|seaport|weekend/i.test(q)) assert.match(plan, /search_tsv/, q + ' did not read the stored search vector\n' + plan);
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
