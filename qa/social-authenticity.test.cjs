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
const graph = require('../src/launch/social-graph');
const people = require('../src/launch/people');
const posts = require('../src/launch/posts');
const notifications = require('../src/launch/notifications');

test('fixture accounts stay out of other people\'s social surfaces, and a visit matches its ranking', async t => {
  const db = new PGlite(); let server;
  t.after(async () => { if (server) await new Promise(r => { server.closeAllConnections(); server.close(r); }); await db.close(); });
  await db.exec(`
    CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, username text UNIQUE, display_name text, avatar_url text,
      neighborhood text, city text, bio text, created_at timestamptz DEFAULT NOW(), is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'friends',
      discoverable boolean DEFAULT true, social_links jsonb DEFAULT '[]', show_achievements boolean DEFAULT false, is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false, role text DEFAULT 'user', auth_version int DEFAULT 0, email_verified_at timestamptz DEFAULT NOW(), verified_email text,
      profile_revision int DEFAULT 1, saved_visibility text NOT NULL DEFAULT 'private', visits_visibility text NOT NULL DEFAULT 'public');
    CREATE TABLE friendships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid, requester_id uuid, status text,
      created_at timestamptz DEFAULT NOW(), updated_at timestamptz DEFAULT NOW(), UNIQUE(user_a_id,user_b_id));
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid, reason text, created_at timestamptz DEFAULT NOW(), UNIQUE(blocker_id,blocked_id));
    CREATE TABLE user_mutes (muter_id uuid, muted_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (muter_id, muted_id));
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, ref_type text, ref_id uuid, data jsonb, read_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE venues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, slug text, neighborhood text, category text, type text, cuisine text, is_active boolean DEFAULT true, business_status text);
    CREATE TABLE checkins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, note text, audience text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, content text, rating numeric, created_at timestamptz DEFAULT NOW());
    CREATE TABLE posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, body text, venue_id uuid, image_url text, thumb_url text, audience text, is_public boolean,
      ref_type text, ref_id uuid, like_count int DEFAULT 0, comment_count int DEFAULT 0, created_at timestamptz DEFAULT NOW());
    CREATE TABLE post_likes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid, user_id uuid, UNIQUE(post_id,user_id));
    CREATE TABLE post_comments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid, user_id uuid, body text, parent_id uuid, revision integer NOT NULL DEFAULT 1, edited_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE comment_likes (comment_id uuid, user_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (comment_id, user_id));
    CREATE TABLE lists(id uuid PRIMARY KEY, user_id uuid, is_public boolean DEFAULT false);
    CREATE TABLE list_members(list_id uuid, user_id uuid, status text, responded_at timestamptz, created_at timestamptz DEFAULT NOW(), invitation_id uuid);
    CREATE TABLE favorites(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, created_at timestamptz DEFAULT NOW());
    CREATE TABLE plans(id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE plan_invites(plan_id uuid, invitee_id uuid, status text);
    CREATE TABLE conversations(id uuid PRIMARY KEY, is_group boolean DEFAULT false);
    CREATE TABLE conversation_participants(conversation_id uuid, user_id uuid, last_read_at timestamptz, last_read_message_id uuid, left_at timestamptz);
    CREATE TABLE messages(id uuid PRIMARY KEY, conversation_id uuid, sender_id uuid, deleted_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE launch_rooms(id uuid PRIMARY KEY, owner_id uuid, name text, selected_venue_id uuid, state text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE launch_room_members(room_id uuid, user_id uuid, status text, created_at timestamptz DEFAULT NOW());
    CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()';
    CREATE TABLE launch_schema_versions(version text PRIMARY KEY, applied_at timestamptz DEFAULT now());
  `);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/025_social_graph.sql'), 'utf8'));
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express(), router = express.Router(); app.use(express.json());
  for (const m of [people, posts, graph, notifications]) m.install({ router, pool, auth, write: (q, s, n) => n() });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function account(label, email) {
    const id = randomUUID();
    const address = email || (id + '@example.invalid');
    const user = (await db.query(`INSERT INTO users(id,email,verified_email,username,display_name,is_private,discoverable)
      VALUES($1,$2,$2,$3,$4,false,true) RETURNING *`, [id, address, 'fx_' + label, 'Fictional ' + label])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const j = await r.json(); assert.equal(r.status, expected, method + ' ' + route + ': ' + JSON.stringify(j)); return j;
  }
  const venue = (await db.query("INSERT INTO venues(name,slug,neighborhood,is_active) VALUES('Fictional Hall','fictional-hall','Fictional Square',true) RETURNING id")).rows[0].id;
  const other = (await db.query("INSERT INTO venues(name,slug,neighborhood,is_active) VALUES('Other Hall','other-hall','Fictional Square',true) RETURNING id")).rows[0].id;
  const member = await account('member');
  const demo = await account('demo', 'demo@scenelink.app');
  const reviewer = await account('reviewer', 'Reviewer@SceneLink.app');
  const companion = await account('companion', 'reviewer-friend@scenelink.app');
  const seeded = await account('seeded', 'seed_reviewer_9@scenelink.app');
  const postId = randomUUID();
  await db.query("INSERT INTO posts(id,user_id,body,audience,is_public) VALUES($1,$2,'Fixture night','public',true)", [postId, demo.id]);
  await db.query("INSERT INTO reviews(user_id,venue_id,content,rating) VALUES($1,$2,'Real note',4)", [member.id, venue]);
  await db.query('INSERT INTO checkins(user_id,venue_id,note,audience) VALUES($1,$2,$3,$4)', [member.id, other, 'Earlier private visit', 'private']);
  await db.query('INSERT INTO checkins(user_id,venue_id,note,audience) VALUES($1,$2,$3,$4)', [member.id, other, 'Earlier friends visit', 'friends']);
  await db.query("UPDATE checkins SET created_at = NOW() - interval '2 days' WHERE user_id=$1", [member.id]);
  await db.query("INSERT INTO checkins(user_id,venue_id,audience) VALUES($1,$2,'public')", [demo.id, venue]);

  await t.test('suggestions, search and the feed omit demo, reviewer and seed accounts', async () => {
    for (const route of ['/users/suggestions?limit=20', '/follows/suggestions?limit=20']) {
      const ids = (await api(member, 'GET', route)).suggestions.map(u => u.id);
      for (const fixture of [demo, reviewer, companion, seeded]) assert.equal(ids.includes(fixture.id), false, route);
    }
    assert.equal((await api(member, 'GET', '/users/search?q=demo')).results.length, 0);
    assert.equal((await api(member, 'GET', '/users/' + demo.id, undefined, 404)).error, 'User unavailable');
    const feed = await api(member, 'GET', '/posts/feed');
    assert.equal(feed.items.some(x => x.user_id === demo.id), false);
    assert.equal((await api(null, 'GET', '/posts/feed')).items.some(x => x.id === postId), false);
    const own = await api(demo, 'GET', '/posts/feed');
    assert.equal(own.items.some(x => x.id === postId), true, 'a fixture account can still see its own post');
    const stats = await api(null, 'GET', '/checkins/tonight-stats');
    assert.equal(stats.peopleOut, 0, 'a fixture account public visit is not a live going count');
    assert.equal(stats.basis, 'shared_checkins');
  });

  await t.test('summary counts are real rows, including zero and a saved review', async () => {
    const empty = await notifications.summary(pool, reviewer.id);
    assert.equal(empty.checkins, 0); assert.equal(empty.reviews, 0);
    const mine = await notifications.summary(pool, member.id);
    const stored = (await db.query('SELECT count(*)::int AS n FROM checkins WHERE user_id=$1', [member.id])).rows[0].n;
    assert.equal(mine.checkins, stored); assert.equal(mine.reviews, 1); assert.ok(mine.checkins >= 2);
  });

  await t.test('a new visit must use the ranking audience, and re-ranking realigns earlier visits', async () => {
    await api(member, 'PUT', '/rankings', { venue_id: venue, tier: 'loved', position: 0, expected_count: 0, audience: 'public' }, 201);
    await api(member, 'POST', '/checkins', { venue_id: venue, client_id: randomUUID(), audience: 'friends', note: 'Too narrow' }, 409);
    const visit = randomUUID();
    const saved = await api(member, 'POST', '/checkins', { venue_id: venue, client_id: visit, audience: 'public', note: 'Matched' }, 201);
    assert.equal(saved.checkin.audience, 'public');
    const aligned = await api(member, 'PUT', '/rankings', { venue_id: other, tier: 'fine', position: 0, expected_count: 0, audience: 'private' }, 201);
    assert.equal(aligned.ranking.audience, 'private');
    const visits = await db.query('SELECT audience FROM checkins WHERE user_id=$1 AND venue_id=$2 ORDER BY note', [member.id, other]);
    assert.deepEqual(visits.rows.map(r => r.audience), ['private', 'private']);
    const untouched = await db.query('SELECT audience FROM checkins WHERE id=$1', [visit]);
    assert.equal(untouched.rows[0].audience, 'public', 'another place keeps its own audience');
    await api(member, 'POST', '/checkins', { venue_id: other, client_id: randomUUID(), audience: 'public' }, 409);
    const again = await api(member, 'POST', '/checkins', { venue_id: other, client_id: randomUUID(), audience: 'private' }, 201);
    assert.equal(again.checkin.audience, 'private');
  });
});
