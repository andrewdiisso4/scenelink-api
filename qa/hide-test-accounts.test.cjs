'use strict';
// Migration 054: QA/E2E/test accounts are flagged and hidden from member-facing social surfaces.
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
const H = require('../src/launch/shared');
const graph = require('../src/launch/social-graph');
const people = require('../src/launch/people');
const posts = require('../src/launch/posts');

const migration = fs.readFileSync(path.join(__dirname, '../migrations/054_hide_test_accounts_20261216.sql'), 'utf8');

async function baseSchema(db) {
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
}

async function add(db, username, email, display, role = 'user') {
  return (await db.query('INSERT INTO users(email,username,display_name,role,discoverable,is_private) VALUES($1,$2,$3,$4,true,false) RETURNING *',
    [email, username, display, role])).rows[0];
}

test('migration 054 flags only identified test accounts, is idempotent, and deletes nothing', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await baseSchema(db);
  const flagged = [
    await add(db, 'qa9e_a_1782533348586', 'qa9e_a_1782533348586@scenelink.test', 'E2E A 1782533348586'),
    await add(db, 'qa9a_b_1782533130883', 'qa9a_b_1782533130883@scenelink.test', 'QA B 1782533130883'),
    await add(db, 'qa9a_n_c_17825301752', 'qa9a_n_c_17825301752@scenelinktest.dev', 'QA NewC 1782530175252'),
    await add(db, 'p_r26e4x', 'p_r26e4x@scenelinkqa.test', 'p_r26e4x'),
    await add(db, 'sl_5g_smoke_1779151259788', 'sl-5g-smoke-1779151259788@mailinator.com', 'sl-5g-smoke-1779151259788'),
    await add(db, 'qa_d5_a_1778821841', 'qa-d5-a-1778821841@scenelink.app', 'qa-d5-a-1778821841'),
    await add(db, 'sl_phase3_test_a', 'sl_phase3_test_a@scenelink.app', 'Phase 3 Test A'),
    await add(db, 'sl_mail_qa_20261209', 'owner+scenelink-launch-20261209@gmail.com', 'SceneLink Mail Test'),
    await add(db, 'sl_zoho_qa_20261209', 'owner+scenelink-zoho-recheck-20261209@gmail.com', 'SceneLink Mail Check'),
    await add(db, 'alice_qa_2026', 'phase3@scenelink.test', 'Alice QA', 'admin'),
  ];
  const kept = [
    await add(db, 'scenelink', 'admin@gmail.com', 'SceneLink Admin', 'admin'),
    await add(db, 'andrewdiisso4', 'andrew@gmail.com', 'andrew d'),
    await add(db, 'sharris15', 'simone@gmail.com', 'Simone'),
    await add(db, 'real_member', 'real@example.invalid', 'Real Member'),
    await add(db, 'qa_fan', 'qafan@gmail.com', 'QA Fan'),
    await add(db, 'reviewer', 'reviewer@scenelink.app', 'App Reviewer'),
  ];
  const before = (await db.query('SELECT count(*)::int n FROM users')).rows[0].n;
  await db.exec(migration);
  await db.exec(migration);
  const rows = (await db.query('SELECT id, is_test_account FROM users')).rows;
  const flag = new Map(rows.map(r => [r.id, r.is_test_account]));
  for (const u of flagged) assert.equal(flag.get(u.id), true, u.username + ' should be flagged');
  for (const u of kept) assert.equal(flag.get(u.id), false, u.username + ' must stay unflagged');
  assert.equal((await db.query('SELECT count(*)::int n FROM users')).rows[0].n, before, 'no rows deleted');
  assert.equal((await db.query("SELECT count(*)::int n FROM launch_schema_versions WHERE version='hide-test-accounts-2026-12-16'")).rows[0].n, 1);
  assert.doesNotMatch(migration, /\b(image_url|cover_image_url)\s*=/);
  assert.doesNotMatch(migration, /DELETE\s+FROM\s+users/i);
});

test('signup flag matches the QA harness domains only', () => {
  for (const e of ['qa9e_a_1@scenelink.test', 'x@scenelinktest.dev', 'x@SceneLink-QA.app', 'x@mailinator.com']) assert.equal(H.isTestSignupEmail(e), true, e);
  for (const e of ['maya@example.invalid', 'a@gmail.com', 'x@scenelink.app', '', null]) assert.equal(H.isTestSignupEmail(e), false, String(e));
});

test('flagged test accounts are hidden from suggestions, search, the feed and public profiles', async t => {
  const db = new PGlite(); let server;
  t.after(async () => { if (server) await new Promise(r => { server.closeAllConnections(); server.close(r); }); await db.close(); });
  await baseSchema(db);
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express(), router = express.Router(); app.use(express.json());
  for (const m of [people, posts, graph]) m.install({ router, pool, auth, write: (q, s, n) => n() });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function api(actor, route, expected = 200) {
    const r = await fetch(base + route, { headers: actor ? { Authorization: 'Bearer ' + actor.token } : {} });
    const j = await r.json(); assert.equal(r.status, expected, route + ': ' + JSON.stringify(j)); return j;
  }
  const member = await add(db, 'real_member', 'real@example.invalid', 'Real Member');
  const friend = await add(db, 'real_friend', 'friend@example.invalid', 'Real Friend');
  member.token = auth.generateToken(member);
  const e2e = await add(db, 'qa9e_a_1782533348586', 'qa9e_a_1782533348586@scenelink.test', 'E2E A 1782533348586');
  const mail = await add(db, 'sl_zoho_qa_20261209', 'owner+zoho@gmail.com', 'SceneLink Mail Check');

  // Before migration 054 the column does not exist and nothing breaks.
  assert.ok((await api(member, '/users/suggestions?limit=20')).suggestions.some(u => u.id === e2e.id));

  await db.exec(migration);
  await db.query("INSERT INTO posts(id,user_id,body,audience,is_public) VALUES($1,$2,'E2E test post','public',true)", [randomUUID(), e2e.id]);
  await db.query("INSERT INTO posts(id,user_id,body,audience,is_public) VALUES($1,$2,'Mail check','public',true)", [randomUUID(), mail.id]);
  await db.query("INSERT INTO posts(id,user_id,body,audience,is_public) VALUES($1,$2,'Hello Boston','public',true)", [randomUUID(), friend.id]);

  const sugg = (await api(member, '/users/suggestions?limit=20')).suggestions.map(u => u.id);
  assert.ok(sugg.includes(friend.id)); assert.ok(!sugg.includes(e2e.id)); assert.ok(!sugg.includes(mail.id));
  const fsugg = (await api(member, '/follows/suggestions?limit=20')).suggestions.map(u => u.id);
  assert.ok(fsugg.includes(friend.id)); assert.ok(!fsugg.includes(e2e.id)); assert.ok(!fsugg.includes(mail.id));
  for (const q of ['E2E', 'qa9e', 'Mail', 'sl_zoho']) assert.equal((await api(member, '/users/search?q=' + q)).results.length, 0, q);
  assert.equal((await api(member, '/users/search?q=Real')).results.some(u => u.id === friend.id), true);
  const uni = await api(member, '/search/universal?q=E2E').catch(() => null);
  if (uni) assert.equal((uni.users || []).length, 0);

  await api(member, '/users/' + e2e.id, 404);
  await api(member, '/users/' + mail.username, 404);
  await api(null, '/users/' + e2e.username, 404);
  assert.equal((await api(member, '/users/' + friend.id)).user.id, friend.id);

  const feed = await api(member, '/posts/feed');
  const authors = JSON.stringify(feed);
  assert.ok(authors.includes('Hello Boston'));
  assert.ok(!authors.includes('E2E test post')); assert.ok(!authors.includes('Mail check'));

  // A flagged account can still see itself.
  const self = { ...e2e, token: auth.generateToken(e2e) };
  assert.equal((await api(self, '/users/' + e2e.id)).user.id, e2e.id);
});
