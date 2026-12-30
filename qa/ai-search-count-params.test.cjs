'use strict';
// Postgres rejects a bound parameter the statement never references (42P18).
// PGlite accepts that, which is how the venues count query shipped. This
// wrapper applies the real rule, then runs the count and the ranked select.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const discovery = require('../src/launch/discovery');
const { parseQuery, textClause, eventRecall } = require('../src/services/ai-search');

function placeholders(sql) {
  return [...String(sql).matchAll(/\$(\d+)/g)].map(match => Number(match[1]));
}
function assertBound(sql, params, label) {
  const used = placeholders(sql);
  const max = used.length ? Math.max(...used) : 0;
  const present = new Set(used);
  assert.equal((params || []).length, max, label + ' parameter count');
  for (let i = 1; i <= max; i++) assert.equal(present.has(i), true, label + ' never references $' + i);
}

function strict(db) {
  return {
    async query(sql, params = []) {
      const used = placeholders(sql);
      const max = used.length ? Math.max(...used) : 0;
      const present = new Set(used);
      if ((params || []).length !== max || [...Array(max)].some((_, index) => !present.has(index + 1))) {
        const missing = [...Array(max)].map((_, index) => index + 1).find(index => !present.has(index));
        const err = new Error('could not determine data type of parameter $' + (missing || max));
        err.code = '42P18';
        throw err;
      }
      return db.query(sql, params);
    }
  };
}

async function venueTable(db) {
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
  await db.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, city, is_active, description, tags, vibe_tags, features)
    VALUES
      ('00000000-0000-4000-8000-0000000000a1', 'test-harbor-pine', 'Harbor & Pine', 'restaurant', 'restaurant', 'Italian', 'South Boston', 'Boston', true, 'Fictional QA venue only', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb),
      ('00000000-0000-4000-8000-0000000000a2', 'test-harbor-pine-annex', 'Harbor & Pine Annex', 'restaurant', 'restaurant', 'Italian', 'South Boston', 'Boston', true, 'Fictional QA venue only', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`);
}

test('venue count parameters are exactly the WHERE placeholders, including & and LIKE specials', async () => {
  const schema = { duplicate_of: false, duplicate_review: false, field_provenance: true };
  for (const q of ['Harbor & Pine', 'Harbor% _ Test', 'cheap late night food near Fenway', 'rooftop bar with a view']) {
    const built = discovery.build({ q, limit: '1' }, 'all', schema, { trgm: true });
    assertBound(built.where, built.countValues, q + ' count');
    assertBound(built.where + ' ORDER BY ' + built.order, built.values, q + ' rank');
    assert.ok(built.values.length >= built.countValues.length, q);
    const values = [];
    const add = value => { values.push(value); return '$' + values.length; };
    const clause = textClause(parseQuery(q), add, { trgm: false });
    const where = ['TRUE', clause.where, ...clause.filters].filter(Boolean).join(' AND ');
    assertBound(where + ' ORDER BY (' + clause.score.join(' + ') + ')', values, q + ' shared clause');
    const events = [];
    const bind = value => { events.push(value); return '$' + events.length; };
    const recall = eventRecall(parseQuery(q), bind);
    const eventSql = [recall.sql, recall.neighborhoodSql].filter(Boolean).join(' AND ') || 'TRUE';
    assertBound(eventSql, events, q + ' events');
  }
  const literal = discovery.build({ q: 'Harbor% _ Test' }, 'all', schema, { trgm: false });
  assert.ok(literal.values.includes('%harbor\\%%'));
  assert.ok(literal.countValues.includes('%harbor\\%%'));

  const db = new PGlite();
  try {
    await venueTable(db);
    const pool = strict(db);
    const routes = new Map();
    discovery.install({ router: { get(path, ...handlers) { routes.set(path, handlers.at(-1)); } }, pool, auth: { optionalAuth: (_q, _s, next) => next() } });
    let status = 200, body;
    const res = {
      setHeader() {},
      status(code) { status = code; return this; },
      json(value) { body = value; }
    };
    await routes.get('/venues')({ query: { q: 'Harbor & Pine', limit: '1' }, params: {} }, res, error => { throw error; });
    assert.equal(status, 200, body && body.error);
    assert.equal(body.total, 2);
    assert.equal(body.venues[0].name, 'Harbor & Pine');
    assert.equal(body.has_more, true);
    assert.equal(body.venues[0].name.includes('&'), true);
    await db.query(`INSERT INTO venues (id, slug, name, type, description, is_active, business_status, tags, vibe_tags, features)
      VALUES ('00000000-0000-4000-8000-0000000000a3', 'closed-qa', 'Closed QA', 'restaurant', 'Fictional QA venue only', true, 'CLOSED_TEMPORARILY', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`);
    status = 200; body = null;
    await routes.get('/venues')({ query: { q: 'Closed QA' }, params: {} }, res, error => { throw error; });
    assert.equal(status, 200, body && body.error);
    assert.equal(body.total, 0);
    await db.query(`INSERT INTO venues (id, slug, name, type, neighborhood, city, address, is_active, description, tags, vibe_tags, features)
      VALUES ('00000000-0000-4000-8000-0000000000a4', 'quincy-row', 'Harbor Annex', 'restaurant', 'South Boston', 'Quincy', '120 Fictional Wharf Road', true, 'Fictional QA venue only', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`);
    status = 200; body = null;
    await routes.get('/venues')({ query: { q: 'Quincy' }, params: {} }, res, error => { throw error; });
    assert.equal(status, 200, body && body.error);
    assert.equal(body.total, 1);
    assert.equal(body.venues[0].city, 'Quincy');
    status = 200; body = null;
    await routes.get('/venues')({ query: { q: 'Fictional Wharf' }, params: {} }, res, error => { throw error; });
    assert.equal(status, 200, body && body.error);
    assert.equal(body.venues.some(row => row.id === '00000000-0000-4000-8000-0000000000a4'), true);
  } finally { await db.close(); }
});
