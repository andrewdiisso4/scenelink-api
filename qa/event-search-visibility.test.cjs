'use strict';
// A bare event name must match every word. Unpublished rows stay out of
// events, universal search, the map, ai-search, and concierge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const discovery = require('../src/launch/discovery');
const events = require('../src/launch/events');
const { PUBLIC_EVENT } = events;
const { parseQuery, eventRecall, search } = require('../src/services/ai-search');
const { queryConciergeEvents } = require('../src/services/concierge-event-search');
const { EVENT_TODAY_SQL } = require('../src/services/event-calendar');

const HIDDEN = ['Hidden Inactive Fixture', 'Hidden Draft Fixture', 'Hidden Pending Fixture'];

function titles(rows) {
  return (rows || []).map(row => row.title);
}
function assertHidden(found, label) {
  for (const title of HIDDEN) assert.equal(found.includes(title), false, label + ' leaked ' + title);
}

async function database() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
    neighborhood text, neighborhood_slug text, city text, state text, address text,
    price_level int, price_label text, field_provenance jsonb, source text,
    enriched_at timestamptz, last_enriched_at timestamptz, needs_manual_review boolean,
    lat numeric, lng numeric, website text, has_real_photo boolean,
    reservation_url text, opentable_url text, resy_url text, reservation_live boolean, reservation_provider text,
    trending boolean, featured boolean, spotlight boolean, google_photo_names jsonb, photo_source text,
    google_place_id text, image_url text, image_urls jsonb, cover_image_url text, hours_json jsonb, hours_display text,
    description text, short_desc text, tags jsonb, features jsonb, badges jsonb, vibe text, vibe_tags jsonb,
    zip_code text, phone text, cover_charge text, dress_code text, google_maps_url text,
    updated_at timestamptz, is_claimed boolean, data_attribution text,
    is_active boolean DEFAULT true, business_status text, rating numeric, review_count int
  )`);
  await db.exec(`CREATE TABLE events (
    id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text, venue_slug text,
    venue_neighborhood text, image_url text, date date, start_time text, end_time text, price text, is_featured boolean,
    created_at timestamptz, updated_at timestamptz, event_url text, source text, external_id text, source_url text,
    source_review_status text, source_reviewed_at timestamptz, lat numeric, lng numeric, attraction_key text, event_class text, is_active boolean
  )`);
  await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
  await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)');
  await db.query(`INSERT INTO venues (id, slug, name, type, neighborhood, city, is_active, lat, lng, description, tags, vibe_tags, features, google_photo_names)
    VALUES ('00000000-0000-4000-8000-0000000000a1', 'harbor-pine', 'Harbor & Pine', 'restaurant', 'South Boston', 'Boston', true, 42.34, -71.04, 'Fictional QA venue only', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`);
  const reviewed = `true, 'official_venue', 'https://example.com/isolated-qa-event', 'reviewed', now()`;
  await db.exec(`
    INSERT INTO events (id, title, description, venue_id, date, is_active, source, source_url, source_review_status, source_reviewed_at, lat, lng)
    VALUES
      ('00000000-0000-4000-8000-0000000000e1', 'Fictional QA Event', 'Fictional event only in isolated local database', '00000000-0000-4000-8000-0000000000a1', ${EVENT_TODAY_SQL} + 3, ${reviewed}, 42.34, -71.04),
      ('00000000-0000-4000-8000-0000000000e2', 'Hidden Inactive Fixture', 'staged inactive', NULL, ${EVENT_TODAY_SQL} + 3, false, 'official_venue', 'https://example.com/inactive', 'reviewed', now(), 42.35, -71.05),
      ('00000000-0000-4000-8000-0000000000e3', 'Hidden Draft Fixture', 'draft', NULL, ${EVENT_TODAY_SQL} + 3, true, 'official_venue', 'https://example.com/draft', 'draft', NULL, 42.35, -71.05),
      ('00000000-0000-4000-8000-0000000000e4', 'Hidden Pending Fixture', 'pending review', NULL, ${EVENT_TODAY_SQL} + 3, true, 'ticketmaster', 'https://example.com/pending', NULL, NULL, 42.35, -71.05),
      ('00000000-0000-4000-8000-0000000000e5', 'Fenway Jazz Night', 'live music', NULL, ${EVENT_TODAY_SQL} + 3, ${reviewed}, 42.35, -71.09)
  `);
  await db.query(`UPDATE events SET venue_neighborhood = 'Fenway' WHERE id = '00000000-0000-4000-8000-0000000000e5'`);
  return db;
}

function routesFor(db) {
  const routes = new Map();
  const router = {
    get(path, ...handlers) { routes.set(path, handlers.at(-1)); },
    put() {},
    delete() {}
  };
  const auth = { optionalAuth: (_q, _s, next) => next(), requireAuth: (_q, _s, next) => next() };
  events.install({ router, pool: db, auth, write: (_q, _s, next) => next() });
  discovery.install({ router, pool: db, auth });
  return routes;
}

async function get(routes, path, query) {
  let status = 200, body;
  const res = { setHeader() {}, status(code) { status = code; return this; }, json(value) { body = value; } };
  await routes.get(path)({ query, params: {}, user: null }, res, error => { throw error; });
  assert.equal(status, 200, body && body.error);
  return body;
}

async function mapTitles(db, q) {
  const values = [];
  const bind = value => { values.push(value); return '$' + values.length; };
  const where = [PUBLIC_EVENT(), `e.date >= ${EVENT_TODAY_SQL}`];
  const recall = eventRecall(parseQuery(q), bind);
  if (recall.sql) where.push(recall.sql);
  else if (recall.neighborhoodSql) where.push(recall.neighborhoodSql);
  else if (!recall.tonight) where.push('FALSE');
  const result = await db.query(`SELECT e.title FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE ${where.join(' AND ')}`, values);
  return titles(result.rows);
}

test('unpublished events stay hidden and a bare event name matches every word', async () => {
  const root = path.join(__dirname, '..');
  for (const file of ['src/launch/events.js', 'src/launch/discovery.js', 'src/routes/map.js', 'src/services/ai-search.js', 'src/services/concierge-event-search.js', 'src/services/concierge-tools.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(source, /PUBLIC_EVENT\(/, file);
  }
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const literal = eventRecall(parseQuery('Fictional Staging Only Fixture'), add);
  assert.match(literal.sql, / AND /);
  assert.equal(literal.sql.includes(' OR '), false);
  assert.deepEqual(values, ['%fictional%', '%staging%', '%fixture%']);

  const db = await database();
  try {
    const routes = routesFor(db);
    const queries = ['Fictional Staging Only Fixture', 'Hidden Inactive Fixture', 'Hidden Draft Fixture', 'Hidden Pending Fixture'];
    for (const q of queries) {
      const listed = titles((await get(routes, '/events', { q })).events);
      const universal = titles((await get(routes, '/search/universal', { q })).events);
      const shared = titles((await search(db, { q, allowLlm: false, schema: { duplicate_of: false, duplicate_review: false, field_provenance: true }, trgm: false })).events);
      const map = await mapTitles(db, q);
      for (const [label, found] of [['events', listed], ['universal', universal], ['ai-search', shared], ['map', map]]) {
        assert.deepEqual(found, [], label + ' ' + q);
        assertHidden(found, label + ' ' + q);
      }
    }
    const named = titles((await get(routes, '/events', { q: 'Fictional QA' })).events);
    assert.deepEqual(named, ['Fictional QA Event']);
    const jazz = titles((await get(routes, '/events', { q: 'jazz fenway' })).events);
    assert.deepEqual(jazz, ['Fenway Jazz Night']);
    const visible = titles(await queryConciergeEvents(db, {}, 20));
    assert.deepEqual(visible.sort(), ['Fenway Jazz Night', 'Fictional QA Event']);
    assertHidden(visible, 'concierge');
  } finally {
    await db.close();
  }
});
