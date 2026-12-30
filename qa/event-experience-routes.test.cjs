'use strict';
// Calendar download, nearby listed places, and friends-going visibility.
// Friends appear only for accepted friends with a public going RSVP, and never
// across a block. Fictional rows only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const events = require('../src/launch/events');
const { EVENT_TODAY_SQL } = require('../src/services/event-calendar');

const EVENT = '00000000-0000-4000-8000-0000000000e1';
const ME = '00000000-0000-4000-8000-0000000000a1';
const FRIEND = '00000000-0000-4000-8000-0000000000a2';
const BLOCKED = '00000000-0000-4000-8000-0000000000a3';
const STRANGER = '00000000-0000-4000-8000-0000000000a4';
const VENUE = '00000000-0000-4000-8000-0000000000b1';
const NEAR = '00000000-0000-4000-8000-0000000000b2';

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, neighborhood text,
      neighborhood_slug text, city text, lat numeric, lng numeric, is_active boolean DEFAULT true,
      business_status text, image_url text, cover_image_url text, photo_source text, google_photo_names jsonb,
      google_place_id text, admin_photo jsonb, photo_credit jsonb
    );
    CREATE TABLE events (
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text, venue_slug text,
      venue_neighborhood text, image_url text, date date, start_time text, end_time text, price text, is_featured boolean,
      created_at timestamptz, updated_at timestamptz, event_url text, source text, external_id text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, lat numeric, lng numeric, attraction_key text, event_class text, is_active boolean
    );
    CREATE TABLE users (
      id uuid PRIMARY KEY, email text, username text, display_name text, avatar_url text,
      is_active boolean DEFAULT true, is_suspended boolean DEFAULT false, is_private boolean DEFAULT false
    );
    CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int);
    CREATE TABLE friendships (user_a_id uuid, user_b_id uuid, status text);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid);
  `);
  await db.query(`INSERT INTO venues (id, slug, name, type, neighborhood, city, lat, lng, is_active)
    VALUES ($1,'fictional-arena','Fictional Arena','entertainment','West End','Boston',42.3663,-71.0622,true),
           ($2,'near-bar','Near Bar','bar','West End','Boston',42.3665,-71.0620,true)`, [VENUE, NEAR]);
  await db.query(`INSERT INTO events (id, title, category, venue_id, venue_name, date, start_time, is_active, source, source_url, event_url, source_review_status, source_reviewed_at, lat, lng)
    VALUES ($1,'Fictional Hockey Night','sports',$2,'Fictional Arena', ${EVENT_TODAY_SQL} + 1, '19:00:00', true, 'official_venue',
      'https://example.com/isolated-qa-event','https://example.com/isolated-qa-event','reviewed', now(), 42.3663,-71.0622)`, [EVENT, VENUE]);
  await db.query(`INSERT INTO users (id, email, username, display_name) VALUES
    ($1,'me@example.invalid','me_user','Me'),
    ($2,'friend@example.invalid','friend_user','Fran Friend'),
    ($3,'blocked@example.invalid','blocked_user','Blocked Friend'),
    ($4,'stranger@example.invalid','stranger_user','Stranger')`, [ME, FRIEND, BLOCKED, STRANGER]);
  await db.query(`INSERT INTO friendships (user_a_id, user_b_id, status) VALUES
    (LEAST($1::uuid,$2::uuid), GREATEST($1::uuid,$2::uuid), 'accepted'),
    (LEAST($1::uuid,$3::uuid), GREATEST($1::uuid,$3::uuid), 'accepted')`, [ME, FRIEND, BLOCKED]);
  await db.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1,$2)`, [ME, BLOCKED]);
  await db.query(`INSERT INTO event_rsvps (event_id, user_id, status, audience, revision) VALUES
    ($1,$2,'going','public',1), ($1,$3,'going','public',1), ($1,$4,'going','private',1), ($1,$5,'going','public',1)`,
    [EVENT, FRIEND, BLOCKED, ME, STRANGER]);
  return db;
}

function routesFor(db) {
  const routes = new Map();
  const router = { get(path, ...handlers) { routes.set(path, handlers.at(-1)); }, put() {}, delete() {} };
  const auth = { optionalAuth: (_q, _s, next) => next(), requireAuth: (_q, _s, next) => next() };
  events.install({ router, pool: db, auth, write: (_q, _s, next) => next() });
  return routes;
}

async function call(routes, path, { params = {}, user = null } = {}) {
  let status = 200, body, headers = {};
  const res = {
    setHeader(k, v) { headers[k] = v; },
    status(code) { status = code; return this; },
    json(value) { body = value; },
    send(value) { body = value; },
  };
  await routes.get(path)({ query: {}, params, user }, res, error => { throw error; });
  return { status, body, headers };
}

test('event calendar, nearby places, and friends going respect stored facts and privacy', async () => {
  const db = await database();
  try {
    const routes = routesFor(db);
    const ics = await call(routes, '/events/:eventId/calendar.ics', { params: { eventId: EVENT } });
    assert.equal(ics.status, 200);
    assert.match(String(ics.body), /BEGIN:VCALENDAR/);
    assert.match(String(ics.body), /Fictional Hockey Night/);
    assert.match(ics.headers['Content-Type'], /text\/calendar/);

    const nearby = await call(routes, '/events/:eventId/nearby', { params: { eventId: EVENT } });
    assert.equal(nearby.status, 200);
    assert.equal(nearby.body.located, true);
    assert.ok(nearby.body.venues.some(v => v.slug === 'near-bar'));
    assert.ok(nearby.body.venues.every(v => v.url && v.url.startsWith('/venues/')));

    const guest = await call(routes, '/events/:eventId', { params: { eventId: EVENT } });
    assert.deepEqual(guest.body.event.friends_going, []);

    const mine = await call(routes, '/events/:eventId', { params: { eventId: EVENT }, user: { id: ME } });
    assert.deepEqual(mine.body.event.friends_going.map(f => f.username), ['friend_user']);
    assert.equal(mine.body.event.friends_going.some(f => f.username === 'blocked_user'), false);
    assert.equal(mine.body.event.friends_going.some(f => f.username === 'stranger_user'), false);
  } finally {
    await db.close();
  }
});
