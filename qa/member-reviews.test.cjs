'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const notifications = require('../src/launch/notifications');
const discover = require('../src/launch/discover-feed');
const reviews = require('../src/launch/reviews');

test('member reviews stay genuine: one per venue, editable, empty until real rows exist', async t => {
  const db = new PGlite();
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await db.close();
  });
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY, email text, username text, display_name text, avatar_url text,
      is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'friends',
      is_active boolean NOT NULL DEFAULT true, is_suspended boolean NOT NULL DEFAULT false,
      role text DEFAULT 'user', auth_version int DEFAULT 0,
      email_verified_at timestamptz, verified_email text
    );
    CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, neighborhood text, neighborhood_slug text,
      is_active boolean DEFAULT true, business_status text, rating numeric, review_count int
    );
    CREATE TABLE reviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid,
      rating numeric, content text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE friendships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid,
      requester_id uuid, status text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE user_follows (
      follower_id uuid, followee_id uuid, status text DEFAULT 'accepted', PRIMARY KEY (follower_id, followee_id)
    );
    CREATE TABLE user_blocks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE user_mutes (
      muter_id uuid, muted_id uuid, created_at timestamptz DEFAULT now(), PRIMARY KEY (muter_id, muted_id)
    );
    CREATE TABLE content_reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid, target_type text, target_id uuid,
      reason text, status text DEFAULT 'open'
    );
    CREATE TABLE auth_revocations (token_hash text PRIMARY KEY, user_id uuid, expires_at timestamptz);
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, ref_type text, ref_id uuid, data jsonb, read_at timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE media_assets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid, url text, thumb_url text, kind text
    );
    CREATE TABLE business_users (
      id uuid PRIMARY KEY, email text, password_hash text, venue_name text, venue_id uuid,
      status text, auth_version int DEFAULT 0, tier text DEFAULT 'starter'
    );
    CREATE TABLE business_venues (business_user_id uuid, venue_id uuid, UNIQUE(business_user_id, venue_id));
    CREATE TABLE business_auth_revocations (token_hash text PRIMARY KEY, business_user_id uuid, expires_at timestamptz);
  `);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/032_discover_badges_reviews.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/059_member_reviews_owner_responses.sql'), 'utf8'));

  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const secret = randomBytes(48).toString('hex');
  const auth = makeAuth({ jwt, pool, secret });
  const app = express();
  const router = express.Router();
  app.use(express.json());
  const write = (req, res, next) => next();
  notifications.install({ router, pool, auth, write });
  discover.install({ router, pool, auth, write });
  reviews.install({ router, pool, auth, write });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';

  async function member(label) {
    const id = randomUUID();
    const email = label + '@example.invalid';
    await db.query(`INSERT INTO users (id, email, username, display_name, email_verified_at, verified_email)
      VALUES ($1,$2,$3,$4,now(),$2)`, [id, email, label, label]);
    const user = (await db.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const response = await fetch(base + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    const result = text ? JSON.parse(text) : {};
    assert.equal(response.status, expected, method + ' ' + route + ' ' + text.slice(0, 220));
    return result;
  }

  const venue = randomUUID();
  await db.query(`INSERT INTO venues (id, slug, name, rating, review_count) VALUES ($1,'harbor-room','Harbor Room',4.8,120)`, [venue]);
  const author = await member('author');
  const stranger = await member('stranger');

  const empty = await api(null, 'GET', '/reviews?venue_id=' + venue);
  assert.deepEqual(empty.reviews, []);
  assert.equal(empty.summary.count, 0);
  assert.equal(empty.summary.community_rating, null);
  assert.equal(empty.summary.source, 'member_reviews');
  const catalog = (await db.query('SELECT rating, review_count FROM venues WHERE id=$1', [venue])).rows[0];
  assert.equal(Number(catalog.rating), 4.8);
  assert.equal(Number(catalog.review_count), 120);

  await api(author, 'POST', '/reviews', { venue_id: venue, rating: 5, content: 'short' }, 400);
  await api(author, 'POST', '/reviews', {
    venue_id: venue, rating: 5, content: 'The roast chicken and the room were worth the wait.',
    photo_urls: ['https://images.example.test/not-owned.jpg']
  }, 400);

  const photo = 'https://res.cloudinary.com/demo/image/upload/scenelink/review.webp';
  await db.query(`INSERT INTO media_assets(owner_id, url, kind) VALUES ($1,$2,'review')`, [author.id, photo]);
  const created = await api(author, 'POST', '/reviews', {
    venue_id: venue, rating: 5, content: 'The roast chicken and the room were worth the wait.',
    photo_urls: [photo], visit_date: '2026-12-12', standout_dishes: ['roast chicken']
  }, 201);
  assert.equal(created.review.photo_urls[0], photo);

  await api(author, 'POST', '/reviews', { venue_id: venue, rating: 3, content: 'Trying to post a duplicate review.' }, 409);

  const listed = await api(author, 'GET', '/reviews?venue_id=' + venue);
  assert.equal(listed.summary.count, 1);
  assert.equal(Number(listed.summary.community_rating), 5);
  assert.equal(listed.reviews[0].mine, true);
  assert.deepEqual(listed.reviews[0].photo_urls, [photo]);
  const publicList = await api(null, 'GET', '/reviews?venue_id=' + venue);
  assert.equal(publicList.reviews[0].mine, false);

  const edited = await api(author, 'PATCH', '/reviews/' + created.review.id, {
    rating: 4, content: 'The chicken was excellent; the room was loud after nine.'
  });
  assert.equal(Number(edited.review.rating), 4);
  await api(stranger, 'PATCH', '/reviews/' + created.review.id, { rating: 1 }, 404);
  await api(stranger, 'DELETE', '/reviews/' + created.review.id, undefined, 404);

  const afterEdit = (await db.query('SELECT rating, review_count FROM venues WHERE id=$1', [venue])).rows[0];
  assert.equal(Number(afterEdit.rating), 4.8);
  assert.equal(Number(afterEdit.review_count), 120);

  await api(author, 'DELETE', '/reviews/' + created.review.id);
  const gone = await api(null, 'GET', '/reviews?venue_id=' + venue);
  assert.equal(gone.summary.count, 0);
  assert.deepEqual(gone.reviews, []);
});

test('only the approved owner of that venue can publish a review response', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const venueId = randomUUID(), otherVenue = randomUUID(), reviewId = randomUUID();
  await db.exec(`
    CREATE TABLE venues(id uuid PRIMARY KEY, name text);
    CREATE TABLE users(id uuid PRIMARY KEY, display_name text, username text, is_active boolean DEFAULT true, is_suspended boolean DEFAULT false, email text);
    CREATE TABLE reviews(id uuid PRIMARY KEY, user_id uuid, venue_id uuid, rating numeric, content text, created_at timestamptz DEFAULT now());
    CREATE TABLE business_users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, password_hash text, venue_name text,
      venue_id uuid, status text, auth_version int DEFAULT 0, tier text DEFAULT 'starter'
    );
    CREATE TABLE business_venues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_user_id uuid, venue_id uuid, UNIQUE(business_user_id, venue_id));
    CREATE TABLE business_auth_revocations (token_hash text PRIMARY KEY, business_user_id uuid, expires_at timestamptz);
  `);
  function substitute(mod, exports) {
    const id = require.resolve(mod), old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }
  substitute('../src/config/database', { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) });
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  t.after(() => { if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret; });
  const business = require('../src/routes/business');
  await business.initialize();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/059_member_reviews_owner_responses.sql'), 'utf8'));
  await db.query('INSERT INTO venues(id,name) VALUES ($1,$2),($3,$4)', [venueId, 'Harbor Room', otherVenue, 'Other Room']);
  const author = randomUUID();
  await db.query(`INSERT INTO users(id, display_name, username, email) VALUES ($1,'Avery','avery','avery@example.invalid')`, [author]);
  await db.query(`INSERT INTO reviews(id, user_id, venue_id, rating, content) VALUES ($1,$2,$3,5,'A real member note about dinner.')`, [reviewId, author, venueId]);

  const ownerId = randomUUID(), otherOwner = randomUUID(), pendingId = randomUUID();
  await db.query(`INSERT INTO business_users(id,email,password_hash,venue_name,venue_id,status) VALUES
    ($1,'owner@example.invalid','x','Harbor Room',$2,'active'),
    ($3,'other@example.invalid','x','Other Room',$4,'active'),
    ($5,'pending@example.invalid','x','Harbor Room',$2,'pending')`,
    [ownerId, venueId, otherOwner, otherVenue, pendingId]);
  await db.query('INSERT INTO business_venues(business_user_id, venue_id) VALUES ($1,$2),($3,$4)', [ownerId, venueId, otherOwner, otherVenue]);

  const auth = makeAuth({ jwt, pool: { query: db.query.bind(db) }, secret: process.env.JWT_SECRET });
  const app = express();
  app.use(express.json());
  app.use('/api/business', business);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

  async function call(token, method, route, body, expected) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/business' + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await response.json();
    assert.equal(response.status, expected, method + ' ' + route + ' ' + JSON.stringify(data).slice(0, 200));
    return data;
  }

  const ownerToken = auth.generateBusinessToken({ id: ownerId, auth_version: 0 });
  const otherToken = auth.generateBusinessToken({ id: otherOwner, auth_version: 0 });
  const pendingToken = auth.generateBusinessToken({ id: pendingId, auth_version: 0 });

  await call(null, 'POST', '/reviews/' + reviewId + '/response', { content: 'Thanks for visiting us.' }, 401);
  await call(pendingToken, 'POST', '/reviews/' + reviewId + '/response', { content: 'Thanks for visiting us.' }, 401);
  await call(otherToken, 'POST', '/reviews/' + reviewId + '/response?venue_id=' + otherVenue, { content: 'Thanks for visiting us.' }, 404);
  const saved = await call(ownerToken, 'POST', '/reviews/' + reviewId + '/response?venue_id=' + venueId, { content: 'Thanks for visiting Harbor Room.' }, 201);
  assert.equal(saved.response.content, 'Thanks for visiting Harbor Room.');
  const listed = await call(ownerToken, 'GET', '/reviews?venue_id=' + venueId, undefined, 200);
  assert.equal(listed.reviews[0].owner_response.content, 'Thanks for visiting Harbor Room.');
  await call(ownerToken, 'DELETE', '/reviews/' + reviewId + '/response?venue_id=' + venueId, undefined, 200);
});
