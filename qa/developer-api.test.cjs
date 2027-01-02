'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, randomBytes} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');
const keys = require('../src/services/developer-keys');

test('developer keys are hashed, shown once, and revoked', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE developer_api_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid, business_user_id uuid, name text, key_prefix text, key_hash text UNIQUE,
    last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz DEFAULT now()
  )`);
  const owner = {kind: 'user', id: randomUUID()};
  const created = await keys.createKey(db, owner, 'Catalog partner');
  assert.match(created.key, /^slk_[0-9a-f]+$/);
  const stored = await db.query('SELECT key_hash, key_prefix FROM developer_api_keys');
  assert.equal(stored.rows[0].key_hash, keys.hashKey(created.key));
  assert.notEqual(stored.rows[0].key_hash, created.key);
  assert.equal(stored.rows[0].key_prefix, created.key.slice(0, 12));
  const listed = await keys.listKeys(db, owner);
  assert.equal(listed[0].prefix, created.record.prefix);
  assert.equal(listed[0].key, undefined);
  const authed = await keys.authenticateKey(db, created.key);
  assert.equal(authed.id, created.record.id);
  await keys.revokeKey(db, owner, created.record.id);
  assert.equal(await keys.authenticateKey(db, created.key), null);
});

test('public API requires a key, rate-limits, and never leaks private fields', async t => {
  keys.resetRateLimits();
  const db = new PGlite();
  t.after(() => db.close());
  const venueId = randomUUID(), hiddenId = randomUUID(), eventId = randomUUID();
  await db.exec(`
    CREATE TABLE venues(
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text, neighborhood text, city text,
      address text, lat numeric, lng numeric, description text, phone text, website text, email text, hours_display text,
      image_url text, cover_image_url text, price_level int, price_label text, is_active boolean, business_status text,
      reservation_url text, opentable_url text, resy_url text, google_place_id text, needs_manual_review boolean,
      review_reasons text, field_provenance jsonb, hidden_at timestamptz
    );
    CREATE TABLE events(
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text, venue_slug text,
      venue_neighborhood text, image_url text, date date, start_time text, end_time text, price text, event_url text,
      source text, source_url text, source_review_status text, source_reviewed_at timestamptz, is_active boolean,
      event_class text
    );
    CREATE TABLE users(id uuid PRIMARY KEY, email text, display_name text, role text, is_active boolean, is_suspended boolean, is_private boolean, allow_messages boolean, email_verified_at timestamptz, verified_email text, auth_version int);
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE business_users(id uuid PRIMARY KEY, email text, status text, auth_version int);
    CREATE TABLE business_auth_revocations(token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE developer_api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid, business_user_id uuid, name text, key_prefix text, key_hash text UNIQUE,
      last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz DEFAULT now()
    );
  `);
  await db.query(`INSERT INTO venues(id,slug,name,type,neighborhood,city,address,email,phone,website,is_active,google_place_id,needs_manual_review,review_reasons)
    VALUES ($1,'harbor','Harbor Room','bar','Seaport','Boston','1 Harbor St','secret@venue.test','555-0100','https://harbor.example','t','ChIJsecret',true,'internal note')`, [venueId]);
  await db.query(`INSERT INTO venues(id,slug,name,type,is_active,hidden_at) VALUES ($1,'hidden','Hidden Room','bar',true,now())`, [hiddenId]);
  await db.query(`INSERT INTO events(id,title,venue_id,venue_name,date,is_active,source,source_url,source_review_status,source_reviewed_at)
    VALUES ($1,'Harbor Jazz',$2,'Harbor Room', CURRENT_DATE + 2, true, 'official_venue', 'https://harbor.example/jazz', 'reviewed', now())`, [eventId, venueId]);

  function substitute(path, exports) {
    const id = require.resolve(path), old = require.cache[id];
    require.cache[id] = {id, filename: id, loaded: true, exports};
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }
  substitute('../src/config/database', {query: db.query.bind(db), connect: async () => ({query: db.query.bind(db), release() {}})});
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  t.after(() => { if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret; });

  const userId = randomUUID();
  await db.query("INSERT INTO users(id,email,display_name,role,is_active,auth_version,email_verified_at,verified_email) VALUES ($1,'dev@example.test','Dev','user',true,0,now(),'dev@example.test')", [userId]);
  const auth = require('../src/middleware/auth');
  const userToken = auth.generateToken({id: userId, role: 'user', auth_version: 0});

  const app = express();
  app.use(express.json());
  app.use('/api/developer', require('../src/routes/developer-keys'));
  app.use('/api/v1/public', require('../src/routes/public-api'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://127.0.0.1:' + server.address().port;

  const created = await fetch(base + '/api/developer/keys', {
    method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + userToken},
    body: JSON.stringify({name: 'Docs'}),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const raw = createdBody.key;
  assert.match(raw, /^slk_/);

  const missing = await fetch(base + '/api/v1/public/venues');
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error.code, 'missing_api_key');

  const listed = await fetch(base + '/api/v1/public/venues', {headers: {'X-Api-Key': raw}});
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get('ratelimit-limit'), '60');
  const listedBody = await listed.json();
  assert.equal(listedBody.data.length, 1);
  assert.equal(listedBody.data[0].id, venueId);
  const dumped = JSON.stringify(listedBody);
  for (const leak of ['secret@venue.test', 'ChIJsecret', 'internal note', 'needs_manual_review', 'google_place_id', 'review_reasons']) {
    assert.equal(dumped.includes(leak), false, leak);
  }

  const detail = await fetch(base + '/api/v1/public/venues/' + venueId, {headers: {'X-Api-Key': raw}});
  const detailBody = await detail.json();
  assert.equal(detail.status, 200);
  assert.equal(detailBody.data.email, undefined);
  assert.equal(JSON.stringify(detailBody).includes('secret@venue.test'), false);

  assert.equal((await fetch(base + '/api/v1/public/venues/' + hiddenId, {headers: {'X-Api-Key': raw}})).status, 404);
  const events = await fetch(base + '/api/v1/public/events', {headers: {Authorization: 'Bearer ' + raw}});
  assert.equal(events.status, 200);
  assert.equal((await events.json()).data[0].id, eventId);
  assert.equal((await fetch(base + '/api/v1/public/areas', {headers: {'X-Api-Key': raw}})).status, 200);
  assert.equal((await fetch(base + '/api/v1/public/categories', {headers: {'X-Api-Key': raw}})).status, 200);
  assert.equal((await fetch(base + '/api/v1/public/concierge', {headers: {'X-Api-Key': raw}})).status, 404);

  let last;
  for (let i = 0; i < 61; i++) {
    last = await fetch(base + '/api/v1/public/categories', {headers: {'X-Api-Key': raw}});
  }
  assert.equal(last.status, 429);
  assert.equal((await last.json()).error.code, 'rate_limited');
  assert.ok(last.headers.get('retry-after'));

  await fetch(base + '/api/developer/keys/' + createdBody.record.id, {method: 'DELETE', headers: {Authorization: 'Bearer ' + userToken}});
  keys.resetRateLimits();
  assert.equal((await fetch(base + '/api/v1/public/venues', {headers: {'X-Api-Key': raw}})).status, 401);
});
