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

test('tier scores interpolate inside Beli-style bands and taste match is symmetric', () => {
  assert.equal(graph.tierScore('loved', 0, 1), 10);
  assert.deepEqual([0, 1, 2].map(i => graph.tierScore('loved', i, 3)), [10, 8.4, 6.7]);
  assert.deepEqual([0, 1].map(i => graph.tierScore('fine', i, 2)), [6.6, 3.4]);
  assert.equal(graph.tierScore('disliked', 3, 4), 0);
  assert.equal(graph.tasteMatch([[8, 8], [7, 7]]), null, 'needs three shared places');
  assert.equal(graph.tasteMatch([[8, 8], [7, 7], [5, 5]]), 100);
  assert.equal(graph.tasteMatch([[10, 0], [0, 10], [10, 0]]), -100);
  assert.equal(graph.tasteMatch([[9, 8], [6, 7], [3, 4]]), graph.tasteMatch([[8, 9], [7, 6], [4, 3]]));
});

test('migration 025 is additive and idempotent', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()';
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid()); CREATE TABLE venues(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TABLE launch_schema_versions(version text PRIMARY KEY, applied_at timestamptz DEFAULT now());
    INSERT INTO users DEFAULT VALUES; INSERT INTO venues DEFAULT VALUES;`);
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/025_social_graph.sql'), 'utf8');
  const statements = sql.replace(/--.*$/gm, '').replace(/ON DELETE (CASCADE|SET NULL)/g, '');
  assert.doesNotMatch(statements, /\b(DROP|DELETE|TRUNCATE|UPDATE)\b|ALTER TABLE (users|venues|posts|checkins)/i, 'no destructive or rewriting statements');
  await db.exec(sql); await db.exec(sql);
  const v = await db.query("SELECT count(*)::int AS n FROM launch_schema_versions WHERE version='social-graph-2026-12-09'");
  assert.equal(v.rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 1);
  const u = (await db.query('SELECT id FROM users')).rows[0].id, ven = (await db.query('SELECT id FROM venues')).rows[0].id;
  await assert.rejects(db.query("INSERT INTO user_follows(follower_id,followee_id) VALUES($1,$1)", [u]));
  await assert.rejects(db.query("INSERT INTO venue_rankings(user_id,venue_id,tier,position,score) VALUES($1,$2,'meh',0,5)", [u, ven]));
  await assert.rejects(db.query("INSERT INTO tonight_statuses(user_id) VALUES($1)", [u]), 'a status needs a venue or note');
  const defaults = (await db.query("SELECT table_name,column_default FROM information_schema.columns WHERE column_name='audience' AND table_name IN ('venue_rankings','tonight_statuses') ORDER BY table_name")).rows;
  assert.deepEqual(defaults.map(r => [r.table_name, r.column_default]), [['tonight_statuses', "'friends'::text"], ['venue_rankings', "'public'::text"]], 'rankings default public; statuses stay friends');
  await db.query('INSERT INTO venue_rankings(user_id,venue_id,tier,position,score) VALUES($1,$2,\'loved\',0,10)', [u, ven]);
  assert.equal((await db.query('SELECT audience FROM venue_rankings')).rows[0].audience, 'public');
});

test('follow graph, rankings, taste match and statuses respect privacy over real HTTP', async t => {
  const db = new PGlite(); let server;
  t.after(async () => { if (server) await new Promise(r => { server.closeAllConnections(); server.close(r); }); await db.close(); });
  await db.exec(`
    CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, username text UNIQUE, display_name text, avatar_url text,
      neighborhood text, city text, bio text, created_at timestamptz DEFAULT NOW(), is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'friends',
      discoverable boolean DEFAULT true, social_links jsonb DEFAULT '[]', show_achievements boolean DEFAULT false, is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false, role text DEFAULT 'user', auth_version int DEFAULT 0, email_verified_at timestamptz DEFAULT NOW(), verified_email text,
      saved_visibility text NOT NULL DEFAULT 'private', visits_visibility text NOT NULL DEFAULT 'public');
    CREATE TABLE friendships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid, requester_id uuid, status text,
      created_at timestamptz DEFAULT NOW(), updated_at timestamptz DEFAULT NOW(), UNIQUE(user_a_id,user_b_id));
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid, reason text, created_at timestamptz DEFAULT NOW(), UNIQUE(blocker_id,blocked_id));
    CREATE TABLE user_mutes (muter_id uuid, muted_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (muter_id, muted_id));
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, ref_type text, ref_id uuid, data jsonb);
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE venues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, slug text, neighborhood text, category text, type text, cuisine text, is_active boolean DEFAULT true, business_status text);
    CREATE TABLE checkins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, note text, audience text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, body text, venue_id uuid, image_url text, thumb_url text, audience text, is_public boolean,
      ref_type text, ref_id uuid, like_count int DEFAULT 0, comment_count int DEFAULT 0, created_at timestamptz DEFAULT NOW());
    CREATE TABLE lists(id uuid PRIMARY KEY, user_id uuid, is_public boolean DEFAULT false); CREATE TABLE list_members(list_id uuid, user_id uuid, status text, responded_at timestamptz);
    CREATE TABLE plans(id uuid PRIMARY KEY, user_id uuid); CREATE TABLE plan_invites(plan_id uuid, invitee_id uuid, status text);
    CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()';
    CREATE TABLE launch_schema_versions(version text PRIMARY KEY, applied_at timestamptz DEFAULT now());`);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/025_social_graph.sql'), 'utf8'));
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express(), router = express.Router(); app.use(express.json());
  for (const m of [people, graph]) m.install({ router, pool, auth, write: (q, s, n) => n() }); app.use('/api', router);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function account(label, priv = false) {
    const id = randomUUID(), email = id + '@example.invalid';
    const user = (await db.query('INSERT INTO users(id,email,verified_email,username,display_name,is_private) VALUES($1,$2,$2,$3,$4,$5) RETURNING *', [id, email, 'fx_' + label, 'Fictional ' + label, priv])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const j = await r.json(); assert.equal(r.status, expected, method + ' ' + route + ': ' + JSON.stringify(j)); return j;
  }
  const V = [];
  for (const n of ['Alpha', 'Bravo', 'Charlie', 'Delta']) V.push((await db.query("INSERT INTO venues(name,slug,neighborhood) VALUES($1,lower($1),'Fictional Square') RETURNING id", [n])).rows[0].id);
  const a = await account('a'), b = await account('b'), c = await account('c', true);

  await t.test('public follow is immediate; private follow needs approval and only then grants profile access', async () => {
    assert.equal((await api(a, 'POST', '/follows/' + b.id, undefined, 201)).status, 'accepted');
    assert.equal((await api(a, 'POST', '/follows/' + b.id)).already, true);
    assert.equal((await api(a, 'POST', '/follows/' + c.id, undefined, 201)).status, 'pending');
    assert.equal((await api(a, 'GET', '/users/' + c.id)).can_view, false);
    await api(a, 'GET', '/follows/' + c.id + '/followers', undefined, 403);
    assert.equal((await api(c, 'GET', '/follows/requests')).requests[0].id, a.id);
    await api(c, 'POST', '/follows/requests/' + a.id + '/accept');
    assert.equal((await api(a, 'GET', '/users/' + c.id)).can_view, true);
    assert.equal((await api(b, 'GET', '/users/' + c.id)).can_view, false);
    const n = await db.query("SELECT type FROM notifications WHERE user_id=$1 ORDER BY type", [a.id]);
    assert.deepEqual(n.rows.map(r => r.type), ['follow_accepted']);
    await api(a, 'POST', '/follows/' + a.id, undefined, 400);
  });
  await t.test('rankings insert by comparison position and rescore the tier', async () => {
    const put = (u, v, tier, position, expected_count, extra = {}) => api(u, 'PUT', '/rankings', { venue_id: v, tier, position, expected_count, audience: 'public', ...extra }, extra.status || 201);
    await put(a, V[0], 'loved', 0, 0); await put(a, V[1], 'loved', 1, 1);
    const mid = await put(a, V[2], 'loved', 1, 2); assert.equal(Number(mid.ranking.score), 8.4); assert.equal(mid.ranking.overall_rank, 2);
    await api(a, 'PUT', '/rankings', { venue_id: V[3], tier: 'fine', position: 0, expected_count: 4 }, 409);
    const list = await api(a, 'GET', '/rankings/mine/loved');
    assert.deepEqual(list.rankings.map(r => Number(r.score)), [10, 8.4, 6.7]);
    await put(a, V[3], 'disliked', 0, 0, { audience: 'private' });
    assert.equal((await api(b, 'GET', '/rankings/user/' + a.id)).rankings.length, 3, 'private ranking hidden');
    assert.equal((await api(a, 'GET', '/rankings/user/me')).rankings.length, 4);
    await api(a, 'DELETE', '/rankings/' + V[1]);
    assert.deepEqual((await api(a, 'GET', '/rankings/mine/loved')).rankings.map(r => Number(r.score)), [10, 6.7]);
  });
  await t.test('new rankings default to public; re-ranking keeps a chosen audience; private items and private accounts still restrict', async () => {
    const e = await account('e'), viewer = await account('viewer'), hidden = await account('hidden', true);
    const rank = (u, v, extra = {}, status = 201) => api(u, 'PUT', '/rankings', { venue_id: v, tier: 'loved', position: 0, expected_count: 0, ...extra }, status);
    const created = await rank(e, V[0]); assert.equal(created.ranking.audience, 'public', 'API default is public');
    const seen = (await api(viewer, 'GET', '/rankings/user/' + e.username)).rankings; assert.equal(seen.length, 1); assert.equal(seen[0].audience, 'public');
    await rank(e, V[0], { audience: 'friends' }, 200);
    const reranked = await rank(e, V[0], {}, 200); assert.equal(reranked.ranking.audience, 'friends', 're-rank without audience keeps the chosen audience');
    assert.equal((await api(viewer, 'GET', '/rankings/user/' + e.username)).rankings.length, 0, 'per-item friends audience still restricts');
    await rank(e, V[0], { audience: 'private' }, 200);
    assert.equal((await api(viewer, 'GET', '/rankings/user/' + e.username)).rankings.length, 0);
    const back = await rank(e, V[0], { audience: 'public' }, 200); assert.equal(back.ranking.audience, 'public');
    await rank(e, V[0], { audience: 'everyone' }, 400);
    const priv = await rank(hidden, V[1]); assert.equal(priv.ranking.audience, 'public');
    assert.equal((await api(viewer, 'GET', '/rankings/user/' + hidden.username)).private, true, 'private account hides even public rankings');
    await api(viewer, 'POST', '/follows/' + hidden.id, {}, 201);
    assert.equal((await api(viewer, 'GET', '/rankings/user/' + hidden.username)).private, true, 'pending follow request grants nothing');
  });
  await t.test('taste match needs three visible shared rankings', async () => {
    for (const [i, v] of [V[0], V[2]].entries()) await api(b, 'PUT', '/rankings', { venue_id: v, tier: 'loved', position: i, expected_count: i, audience: 'public' }, 201);
    assert.equal((await api(a, 'GET', '/rankings/match/' + b.id)).match.score, null);
    await api(a, 'PUT', '/rankings', { venue_id: V[1], tier: 'fine', position: 0, expected_count: 0, audience: 'public' }, 201);
    await api(b, 'PUT', '/rankings', { venue_id: V[1], tier: 'fine', position: 0, expected_count: 0, audience: 'public' }, 201);
    const m = (await api(a, 'GET', '/rankings/match/' + b.id)).match; assert.equal(m.common, 3); assert.equal(m.score, 100);
  });
  await t.test('out-tonight statuses honor audience, replace, and expire', async () => {
    await api(b, 'POST', '/statuses', { venue_id: V[0], note: 'Fictional plan', audience: 'public' }, 201);
    assert.equal((await api(a, 'GET', '/statuses')).statuses.filter(s => s.user_id === b.id).length, 1);
    await api(b, 'POST', '/statuses', { note: 'Friends only', audience: 'friends' }, 201);
    assert.equal((await api(a, 'GET', '/statuses')).statuses.filter(s => s.user_id === b.id).length, 0);
    await api(b, 'POST', '/statuses', {}, 400);
    await db.query("UPDATE tonight_statuses SET created_at=NOW()-interval '2 days', expires_at=NOW()-interval '1 day' WHERE user_id=$1", [b.id]);
    assert.equal((await api(b, 'GET', '/statuses')).mine, null);
  });
  await t.test('summary and suggestions stay permission-filtered; block ends follows', async () => {
    const s = await api(b, 'GET', '/profiles/' + a.username + '/summary');
    assert.equal(s.following_count, 2); assert.equal(s.ranking_count, 3); assert.equal(s.taste_match.score, 100);
    const hidden = await api(b, 'GET', '/profiles/' + c.id + '/summary'); assert.equal(hidden.can_view, false); assert.equal(hidden.top_rankings, undefined); assert.equal(hidden.follower_count, null); assert.equal(hidden.following_count, null);
    const d = await account('d');
    const sug = (await api(d, 'GET', '/follows/suggestions')).suggestions;
    assert(!sug.some(x => x.id === c.id), 'private accounts are not suggested');
    await api(c, 'POST', '/users/' + a.id + '/block', {}, 201);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM user_follows WHERE $1 IN (follower_id,followee_id) AND $2 IN (follower_id,followee_id)', [a.id, c.id])).rows[0].n, 0);
    await api(a, 'POST', '/follows/' + c.id, undefined, 404);
  });
});
