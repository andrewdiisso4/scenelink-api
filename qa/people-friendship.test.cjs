'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const people = require('../src/launch/people');

test('canonical friendship routes preserve consent, message permissions and search privacy', async t => {
  // Actual HTTP handlers, JWT/database authentication and SQL on fictional rows.
  // PGlite has one backend; this test does not establish native lock concurrency.
  const db = new PGlite(); let server;
  t.after(async () => { if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); await db.close(); });
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, username text UNIQUE, display_name text,
      avatar_url text, neighborhood text, city text, bio text, created_at timestamptz DEFAULT NOW(),
      is_private boolean NOT NULL DEFAULT true, allow_messages text DEFAULT 'friends', discoverable boolean DEFAULT true,
      social_links jsonb DEFAULT '[]', show_achievements boolean DEFAULT false, is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false, role text DEFAULT 'user', auth_version int DEFAULT 0,
      email_verified_at timestamptz DEFAULT NOW(), verified_email text
    );
    CREATE TABLE friendships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid REFERENCES users, user_b_id uuid REFERENCES users,
      requester_id uuid REFERENCES users, status text CHECK(status IN ('pending','accepted','declined','blocked')),
      created_at timestamptz DEFAULT NOW(), updated_at timestamptz DEFAULT NOW(),
      CHECK(user_a_id < user_b_id), UNIQUE(user_a_id,user_b_id)
    );
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),blocker_id uuid REFERENCES users,blocked_id uuid REFERENCES users,reason text,created_at timestamptz DEFAULT NOW(),UNIQUE(blocker_id,blocked_id));
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,actor_id uuid,type text,ref_type text,ref_id uuid,data jsonb);
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY,expires_at timestamptz);
    CREATE TABLE lists(id uuid PRIMARY KEY,user_id uuid,is_public boolean DEFAULT false);
    CREATE TABLE list_members(list_id uuid,user_id uuid,status text,responded_at timestamptz);
    CREATE TABLE posts(id uuid PRIMARY KEY,user_id uuid,audience text,is_public boolean,ref_type text,ref_id uuid);
    CREATE TABLE plans(id uuid PRIMARY KEY,user_id uuid);
    CREATE TABLE plan_invites(plan_id uuid,invitee_id uuid,status text);
  `);
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express(), router = express.Router(); app.use(express.json());
  people.install({ router, pool, auth, write: (req, res, next) => next() }); app.use('/api', router);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function account(label) {
    const id = randomUUID(), email = id + '@example.invalid';
    const user = (await db.query(`INSERT INTO users(id,email,verified_email,username,display_name,bio,city)
      VALUES($1,$2,$2,$3,$4,'Fictional private biography','Fictional private city') RETURNING *`, [id, email, 'fixture_' + label, 'Fictional ' + label])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json(); assert.equal(response.status, expected, method + ' ' + route + ': ' + JSON.stringify(result));
    assert.match(response.headers.get('cache-control'), /no-store/); return result;
  }
  const search = (actor, q) => api(actor, 'GET', '/users/search?q=' + encodeURIComponent(q));
  const request = (actor, target) => api(actor, 'POST', '/friends/request', { user_id: target.id });
  async function relationFixtures(label, count, times = []) {
    const rows = Array.from({ length: count }, (_, i) => ({
      id: randomUUID(), user_id: randomUUID(), username: 'fixture_' + label + '_' + String(i).padStart(3, '0'),
      created_at: times[i] || '2026-12-01T12:00:00.' + String(i + 1).padStart(6, '0') + 'Z'
    }));
    await db.query(`INSERT INTO users(id,email,verified_email,username,display_name)
      SELECT x.user_id,x.user_id::text||'@example.invalid',x.user_id::text||'@example.invalid',x.username,'Fictional '||x.username
      FROM jsonb_to_recordset($1::jsonb) AS x(user_id uuid,username text)`, [JSON.stringify(rows)]);
    return rows;
  }
  async function seedPending(actor, label, count, direction = 'incoming', times) {
    const rows = await relationFixtures(label, count, times);
    await db.query(`INSERT INTO friendships(id,user_a_id,user_b_id,requester_id,status,created_at)
      SELECT x.id,LEAST($2::uuid,x.user_id),GREATEST($2::uuid,x.user_id),CASE WHEN $3='outgoing' THEN $2::uuid ELSE x.user_id END,'pending',x.created_at
      FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,user_id uuid,created_at timestamptz)`, [JSON.stringify(rows), actor.id, direction]);
    return rows;
  }
  async function seedBlocks(actor, label, count, times) {
    const rows = await relationFixtures(label, count, times);
    await db.query(`INSERT INTO user_blocks(id,blocker_id,blocked_id,created_at)
      SELECT x.id,$2,x.user_id,x.created_at FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,user_id uuid,created_at timestamptz)`, [JSON.stringify(rows), actor.id]);
    return rows;
  }
  const newest = rows => [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const decodeCursor = value => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  const encodeCursor = value => Buffer.from(JSON.stringify(value)).toString('base64url');

  await t.test('message capability agrees across profile, search and accepted roster for every privacy choice', async () => {
    const a = await account('capability_viewer'), b = await account('capability_peer');
    for (const status of [null, 'pending', 'accepted']) {
      if (status === 'pending') await request(a, b);
      if (status === 'accepted') { const pending = (await api(b, 'GET', '/friends/pending')).incoming[0]; await api(b, 'POST', '/friends/accept', { friendship_id: pending.friendship_id }); }
      for (const allow of ['none', 'friends', 'everyone']) {
        await db.query('UPDATE users SET allow_messages=$2 WHERE id=$1', [b.id, allow]);
        const expected = allow === 'everyone' || allow === 'friends' && status === 'accepted';
        assert.equal((await api(a, 'GET', '/users/' + b.id)).can_message, expected);
        const found = (await search(a, b.username)).results[0];
        assert.equal(found.can_message, expected, 'Search must expose the derived capability for ' + status + '/' + allow);
        assert.equal(found.allow_messages, undefined, 'Raw settings stay private');
        if (status === 'accepted') {
          const friend = (await api(a, 'GET', '/friends')).friends[0];
          assert.equal(friend.can_message, expected, 'Accepted friendship cannot override messages=none'); assert.equal(friend.allow_messages, undefined);
        }
      }
    }
  });
  await t.test('request and mutual request stay pending until the recipient accepts; retries do not duplicate notifications', async () => {
    const a = await account('consent_sender'), b = await account('consent_recipient'), stranger = await account('consent_stranger');
    const sent = await api(a, 'POST', '/friends/request', { user_id: b.id, requester_id: b.id, status: 'accepted' });
    assert.equal(sent.status, 'pending'); assert.equal(sent.direction, 'outgoing');
    const repeat = await request(a, b), mutual = await request(b, a);
    assert.equal(repeat.friendship_id, sent.friendship_id); assert.equal(mutual.friendship_id, sent.friendship_id); assert.equal(mutual.status, 'pending'); assert.equal(mutual.direction, 'incoming');
    assert.equal((await db.query("SELECT count(*)::int n FROM notifications WHERE ref_id=$1 AND type='friend_request'", [sent.friendship_id])).rows[0].n, 1);
    await api(a, 'POST', '/friends/accept', { friendship_id: sent.friendship_id }, 403);
    await api(a, 'POST', '/friends/decline', { friendship_id: sent.friendship_id }, 403);
    await api(stranger, 'POST', '/friends/accept', { friendship_id: sent.friendship_id }, 404);
    await api(b, 'DELETE', '/friends/' + a.id, undefined, 404);
    assert.equal((await api(a, 'GET', '/users/' + b.id)).can_view, false);
    const accepted = await api(b, 'POST', '/friends/accept', { friendship_id: sent.friendship_id }); assert.equal(accepted.status, 'accepted');
    await api(b, 'POST', '/friends/accept', { friendship_id: sent.friendship_id });
    assert.equal((await db.query("SELECT count(*)::int n FROM notifications WHERE ref_id=$1 AND type='friend_accepted'", [sent.friendship_id])).rows[0].n, 1);
    assert.equal((await api(a, 'GET', '/users/' + b.id)).can_view, true);
    assert.equal((await api(a, 'GET', '/friends')).friends[0].id, b.id);
    assert.deepEqual(await api(b, 'DELETE', '/friends/' + a.id), { removed: true, user_id: a.id });
    const after = await api(a, 'GET', '/users/' + b.id); assert.equal(after.can_view, false); assert.equal(after.can_message, false); assert.equal(after.user.bio, null); assert.equal(after.user.friend_count, null);
  });
  await t.test('only senders cancel; declines are idempotent and enforce the resend cooldown', async () => {
    const a = await account('cancel_sender'), b = await account('cancel_recipient');
    const sent = await request(a, b); assert.equal((await api(b, 'GET', '/friends/pending')).incoming[0].friendship_id, sent.friendship_id);
    await api(a, 'DELETE', '/friends/' + b.id); assert.deepEqual((await api(b, 'GET', '/friends/pending')).incoming, []);
    await api(b, 'POST', '/friends/accept', { friendship_id: sent.friendship_id }, 404);
    const next = await request(a, b); assert.notEqual(next.friendship_id, sent.friendship_id);
    const declined = await api(b, 'POST', '/friends/decline', { friendship_id: next.friendship_id }); assert.equal(declined.status, 'declined');
    await api(b, 'POST', '/friends/decline', { friendship_id: next.friendship_id });
    await api(b, 'POST', '/friends/accept', { friendship_id: next.friendship_id }, 409);
    await api(a, 'POST', '/friends/request', { user_id: b.id }, 429); await api(b, 'POST', '/friends/request', { user_id: a.id }, 429);
    assert.equal((await db.query('SELECT status FROM friendships WHERE id=$1', [next.friendship_id])).rows[0].status, 'declined');
  });
  await t.test('private discovery is exact-handle opt-in and both-direction blocking revokes visibility and shared lists', async () => {
    const a = await account('privacy_viewer'), b = await account('private_peer');
    await api(null, 'GET', '/users/search?q=fixture', undefined, 401);
    assert(!(await search(a, 'Fictional private')).results.some(u => u.id === b.id));
    const found = (await search(a, '@' + b.username)).results[0]; assert.equal(found.id, b.id);
    for (const key of ['email', 'bio', 'city', 'allow_messages']) assert.equal(found[key], undefined);
    assert.deepEqual((await search(a, '%%')).results, []);
    await db.query('UPDATE users SET discoverable=false WHERE id=$1', [b.id]); assert.equal((await search(a, b.username)).results.length, 0);
    const sent = await request(a, b); await api(b, 'POST', '/friends/accept', { friendship_id: sent.friendship_id });
    assert.equal((await search(a, b.username)).results[0].id, b.id);
    const list = randomUUID(); await db.query('INSERT INTO lists(id,user_id) VALUES($1,$2)', [list, a.id]); await db.query("INSERT INTO list_members VALUES($1,$2,'accepted',NULL)", [list, b.id]);
    await db.query('UPDATE users SET is_suspended=true WHERE id=$1', [b.id]); assert.equal((await search(a, b.username)).results.length, 0); assert.deepEqual((await api(a, 'GET', '/friends')).friends, []); await api(a, 'GET', '/users/' + b.id, undefined, 404);
    await db.query('UPDATE users SET is_suspended=false,discoverable=true WHERE id=$1', [b.id]);
    const blocked = await api(a, 'POST', '/users/' + b.id + '/block', {}, 201); assert.equal(blocked.success, true); assert.equal(blocked.blocked_id, b.id);
    assert.equal((await db.query('SELECT status FROM list_members WHERE list_id=$1', [list])).rows[0].status, 'removed');
    assert.equal((await db.query('SELECT count(*)::int n FROM notifications WHERE (user_id=$1 AND actor_id=$2) OR (user_id=$2 AND actor_id=$1)', [a.id, b.id])).rows[0].n, 0);
    for (const [actor, target] of [[a, b], [b, a]]) {
      assert.equal((await search(actor, target.username)).results.length, 0); await api(actor, 'GET', '/users/' + target.id, undefined, 404);
      await api(actor, 'POST', '/friends/request', { user_id: target.id }, 404); assert.deepEqual((await api(actor, 'GET', '/friends')).friends, []);
    }
    await api(b, 'POST', '/friends/accept', { friendship_id: sent.friendship_id }, 404);
    await api(b, 'POST', '/users/' + a.id + '/block', {}, 201); await api(a, 'DELETE', '/users/' + b.id + '/block');
    await api(a, 'GET', '/users/' + b.id, undefined, 404);
    await api(b, 'DELETE', '/users/' + a.id + '/block');
    const after = await api(a, 'GET', '/users/' + b.id); assert.equal(after.friendship_status.status, 'declined'); assert.equal(after.can_view, false); assert.equal(after.can_message, false);
    assert.equal((await db.query('SELECT status FROM list_members WHERE list_id=$1', [list])).rows[0].status, 'removed');
  });

  await t.test('pending cursor pages reach beyond the legacy cap and separate incoming from outgoing', async () => {
    const actor = await account('pending_pages'), incoming = await seedPending(actor, 'pending_bulk', 507);
    const outgoing = await seedPending(actor, 'outgoing_bulk', 3, 'outgoing');
    const legacy = await api(actor, 'GET', '/friends/pending');
    assert.deepEqual(Object.keys(legacy).sort(), ['incoming', 'outgoing']);
    assert.equal(legacy.incoming.length + legacy.outgoing.length, 500);
    let page = await api(actor, 'GET', '/friends/pending?direction=incoming');
    assert.equal(page.incoming.length, 50, 'A direction opts into the default bounded page');
    assert.deepEqual(Object.keys(page).sort(), ['direction', 'has_more', 'incoming', 'next_cursor', 'outgoing']);
    const firstCursor = decodeCursor(page.next_cursor);
    assert.equal(firstCursor.s, 'pending:' + actor.id + ':incoming'); assert.equal(firstCursor.k, 'friendship');
    assert.match(firstCursor.t, /\.\d{6}Z$/);
    const seen = [];
    for (let n = 0; n < 10; n++) {
      assert.equal(page.direction, 'incoming'); assert.deepEqual(page.outgoing, []);
      for (const row of page.incoming) { assert.equal(row.direction, 'incoming'); assert.equal(row.cursor_at, undefined); assert.equal(row.cursor_id, undefined); }
      seen.push(...page.incoming.map(row => row.friendship_id));
      if (!page.has_more) break;
      assert.equal(typeof page.next_cursor, 'string');
      page = await api(actor, 'GET', '/friends/pending?direction=incoming&limit=100&cursor=' + encodeURIComponent(page.next_cursor));
    }
    assert.equal(page.has_more, false); assert.equal(page.next_cursor, null);
    assert.deepEqual(seen, newest(incoming).map(row => row.id)); assert.equal(new Set(seen).size, 507);
    const sent = await api(actor, 'GET', '/friends/pending?direction=outgoing&limit=100');
    assert.deepEqual(sent.incoming, []); assert.equal(sent.direction, 'outgoing');
    assert.deepEqual(sent.outgoing.map(row => row.friendship_id), newest(outgoing).map(row => row.id));
    assert.equal(sent.has_more, false); assert.equal(sent.next_cursor, null);
  });

  await t.test('blocked cursor pages reach older rows while no-query callers retain the legacy response', async () => {
    const actor = await account('blocked_pages'), rows = await seedBlocks(actor, 'blocked_bulk', 207);
    const legacy = await api(actor, 'GET', '/users/blocked');
    assert.deepEqual(Object.keys(legacy), ['blocked']); assert.equal(legacy.blocked.length, 200);
    let page = await api(actor, 'GET', '/users/blocked?limit=50');
    assert.deepEqual(Object.keys(page).sort(), ['blocked', 'has_more', 'next_cursor']);
    assert.equal(page.blocked.length, 50);
    const cursor = decodeCursor(page.next_cursor);
    assert.equal(cursor.s, 'blocked:' + actor.id); assert.equal(cursor.k, 'block');
    assert.equal(cursor.i, newest(rows)[49].id); assert.notEqual(cursor.i, page.blocked[49].id);
    const seen = page.blocked.map(row => row.id);
    page = await api(actor, 'GET', '/users/blocked?cursor=' + encodeURIComponent(page.next_cursor));
    assert.equal(page.blocked.length, 50, 'Cursor-only continuation uses the default page limit');
    for (let n = 0; n < 10; n++) {
      for (const row of page.blocked) { assert.equal(row.cursor_at, undefined); assert.equal(row.cursor_id, undefined); }
      seen.push(...page.blocked.map(row => row.id));
      if (!page.has_more) break;
      page = await api(actor, 'GET', '/users/blocked?limit=100&cursor=' + encodeURIComponent(page.next_cursor));
    }
    assert.equal(page.has_more, false); assert.equal(page.next_cursor, null);
    assert.deepEqual(seen, newest(rows).map(row => row.user_id)); assert.equal(new Set(seen).size, 207);
  });

  await t.test('pending keysets preserve microseconds and ties after acceptance, cancellation and newer inserts', async () => {
    const actor = await account('pending_changes');
    const times = ['123451', '123452', '123456', '123456', '123456'].map(fraction => '2026-12-01T12:00:00.' + fraction + 'Z');
    const expected = newest(await seedPending(actor, 'pending_changes_in', 5, 'incoming', times));
    const first = await api(actor, 'GET', '/friends/pending?direction=incoming&limit=2');
    assert.deepEqual(first.incoming.map(row => row.friendship_id), expected.slice(0, 2).map(row => row.id));
    assert.equal(decodeCursor(first.next_cursor).t, '2026-12-01T12:00:00.123456Z');
    for (const row of first.incoming) await api(actor, 'POST', '/friends/accept', { friendship_id: row.friendship_id });
    await seedPending(actor, 'pending_newer', 1, 'incoming', ['2026-12-02T12:00:00.000001Z']);
    const second = await api(actor, 'GET', '/friends/pending?direction=incoming&limit=2&cursor=' + encodeURIComponent(first.next_cursor));
    assert.deepEqual(second.incoming.map(row => row.friendship_id), expected.slice(2, 4).map(row => row.id));
    const last = await api(actor, 'GET', '/friends/pending?direction=incoming&limit=2&cursor=' + encodeURIComponent(second.next_cursor));
    assert.deepEqual(last.incoming.map(row => row.friendship_id), [expected[4].id]); assert.equal(last.has_more, false); assert.equal(last.next_cursor, null);
    const outgoing = newest(await seedPending(actor, 'pending_changes_out', 4, 'outgoing'));
    const sent = await api(actor, 'GET', '/friends/pending?direction=outgoing&limit=2');
    for (const row of sent.outgoing) await api(actor, 'DELETE', '/friends/' + row.other_user_id);
    const rest = await api(actor, 'GET', '/friends/pending?direction=outgoing&limit=2&cursor=' + encodeURIComponent(sent.next_cursor));
    assert.deepEqual(rest.outgoing.map(row => row.friendship_id), outgoing.slice(2).map(row => row.id));
    assert.equal(rest.has_more, false); assert.equal(rest.next_cursor, null);
  });

  await t.test('block keysets use block IDs for ties and continue after the boundary row is unblocked', async () => {
    const actor = await account('block_changes');
    const rows = await seedBlocks(actor, 'block_changes', 5, Array(5).fill('2026-12-01T12:00:00.654321Z'));
    // Make block-ID DESC intentionally disagree with the legacy user-ID ASC tie order.
    rows.sort((a, b) => a.user_id.localeCompare(b.user_id));
    const ids = Array.from({ length: rows.length }, () => randomUUID()).sort();
    rows.forEach((row, index) => { row.id = ids[index]; });
    await db.query(`UPDATE user_blocks b SET id=x.id FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,user_id uuid)
      WHERE b.blocker_id=$2 AND b.blocked_id=x.user_id`, [JSON.stringify(rows), actor.id]);
    const expected = newest(rows), legacy = await api(actor, 'GET', '/users/blocked');
    assert.deepEqual(legacy.blocked.map(row => row.id), rows.map(row => row.user_id));
    const first = await api(actor, 'GET', '/users/blocked?limit=2');
    assert.deepEqual(first.blocked.map(row => row.id), expected.slice(0, 2).map(row => row.user_id));
    assert.equal(decodeCursor(first.next_cursor).t, '2026-12-01T12:00:00.654321Z');
    for (const row of first.blocked) await api(actor, 'DELETE', '/users/' + row.id + '/block');
    await seedBlocks(actor, 'block_changes_newer', 1, ['2026-12-02T12:00:00.000001Z']);
    const second = await api(actor, 'GET', '/users/blocked?limit=2&cursor=' + encodeURIComponent(first.next_cursor));
    assert.deepEqual(second.blocked.map(row => row.id), expected.slice(2, 4).map(row => row.user_id));
    const last = await api(actor, 'GET', '/users/blocked?limit=2&cursor=' + encodeURIComponent(second.next_cursor));
    assert.deepEqual(last.blocked.map(row => row.id), [expected[4].user_id]); assert.equal(last.has_more, false); assert.equal(last.next_cursor, null);
  });

  await t.test('pending pages retain both-direction block, account-status and fixture privacy filters', async () => {
    const actor = await account('pending_privacy'), other = await account('pending_private_other');
    const rows = await seedPending(actor, 'pending_private', 6);
    await db.query('UPDATE users SET is_active=false WHERE id=$1', [rows[0].user_id]);
    await db.query('UPDATE users SET is_suspended=true WHERE id=$1', [rows[1].user_id]);
    await db.query("UPDATE users SET email='demo@scenelink.app' WHERE id=$1", [rows[2].user_id]);
    await db.query('INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2),($3,$1)', [actor.id, rows[3].user_id, rows[4].user_id]);
    await db.query('UPDATE users SET discoverable=false,is_private=true WHERE id=$1', [rows[5].user_id]);
    const visible = await api(actor, 'GET', '/friends/pending?direction=incoming&limit=1');
    assert.deepEqual(visible.incoming.map(row => row.other_user_id), [rows[5].user_id]);
    assert.equal(visible.has_more, false); assert.equal(visible.next_cursor, null);
    assert.deepEqual((await api(other, 'GET', '/friends/pending?direction=incoming&limit=1')), { incoming: [], outgoing: [], direction: 'incoming', has_more: false, next_cursor: null });
    assert.deepEqual((await api(other, 'GET', '/users/blocked?limit=1')), { blocked: [], has_more: false, next_cursor: null });
  });

  await t.test('pagination validates direction, scalar limits, cursor types and actor/direction/relation scopes', async () => {
    const actor = await account('cursor_owner'), other = await account('cursor_other');
    await seedPending(actor, 'cursor_pending', 3); await seedBlocks(actor, 'cursor_blocked', 3);
    const pending = (await api(actor, 'GET', '/friends/pending?direction=incoming&limit=1')).next_cursor;
    const blocked = (await api(actor, 'GET', '/users/blocked?limit=1')).next_cursor;
    await api(null, 'GET', '/friends/pending?direction=incoming&limit=1', undefined, 401);
    await api(null, 'GET', '/users/blocked?limit=1', undefined, 401);
    for (const route of ['/friends/pending?direction=outgoing&cursor=' + pending, '/users/blocked?cursor=' + pending, '/friends/pending?direction=incoming&cursor=' + blocked]) {
      assert.equal((await api(actor, 'GET', route, undefined, 400)).code, 'INVALID_CURSOR');
    }
    for (const route of ['/friends/pending?direction=incoming&cursor=' + pending, '/users/blocked?cursor=' + blocked]) {
      assert.equal((await api(other, 'GET', route, undefined, 400)).code, 'INVALID_CURSOR');
    }
    for (const query of ['limit=1', 'cursor=' + pending, 'direction=', 'direction=all', 'direction=Incoming', 'direction=incoming&direction=outgoing', 'direction[]=incoming']) {
      await api(actor, 'GET', '/friends/pending?' + query, undefined, 400);
    }
    for (const path of ['/friends/pending?direction=incoming&', '/users/blocked?']) {
      for (const query of ['limit=', 'limit=0', 'limit=101', 'limit=-1', 'limit=1.5', 'limit=1e2', 'limit=2&limit=2', 'limit[]=2']) {
        await api(actor, 'GET', path + query, undefined, 400);
      }
      for (const query of ['cursor=', 'cursor=%25', 'cursor[]=x', 'cursor=x&cursor=y', 'cursor=' + 'a'.repeat(1001)]) {
        assert.equal((await api(actor, 'GET', path + query, undefined, 400)).code, 'INVALID_CURSOR');
      }
    }
    for (const [path, value, wrongKind] of [
      ['/friends/pending?direction=incoming&cursor=', pending, 'block'],
      ['/users/blocked?cursor=', blocked, 'friendship']
    ]) {
      const valid = decodeCursor(value);
      for (const change of [{ v: 2 }, { i: 'not-a-uuid' }, { k: wrongKind }, { k: 'post' }, { k: null }, { t: '2026-02-30T12:00:00.123456Z' }, { t: '0000-01-01T12:00:00Z' }, { t: '2026-12-01T24:00:00Z' }, { t: '2026-12-01T12:00:00.1234567Z' }, { t: 123456 }]) {
        const error = await api(actor, 'GET', path + encodeCursor({ ...valid, ...change }), undefined, 400);
        assert.equal(error.code, 'INVALID_CURSOR');
      }
      for (const invalid of [null, [], 'text', { ...valid, s: 'another-scope' }]) {
        assert.equal((await api(actor, 'GET', path + encodeCursor(invalid), undefined, 400)).code, 'INVALID_CURSOR');
      }
    }
  });

  await t.test('accepted friends and people search advance next_offset by the returned raw rows only', async () => {
    const actor = await account('offset_owner'), rows = await seedPending(actor, 'offset_results', 5);
    await db.query("UPDATE friendships SET status='accepted' WHERE id=ANY($1::uuid[])", [rows.map(row => row.id)]);
    for (const [path, key] of [['/friends?', 'friends'], ['/users/search?q=fixture_offset_results&', 'results']]) {
      const first = await api(actor, 'GET', path + 'limit=2&offset=1');
      assert.equal(first[key].length, 2); assert.equal(first.offset, 1); assert.equal(first.next_offset, 3); assert.equal(first.has_more, true);
      const last = await api(actor, 'GET', path + 'limit=2&offset=4');
      assert.equal(last[key].length, 1); assert.equal(last.next_offset, 5); assert.equal(last.has_more, false);
      const empty = await api(actor, 'GET', path + 'limit=2&offset=99');
      assert.deepEqual(empty[key], []); assert.equal(empty.next_offset, 99); assert.equal(empty.has_more, false);
    }
    assert.deepEqual(await api(actor, 'GET', '/users/search?q=x&offset=7'), { results: [], has_more: false, offset: 7, next_offset: 7 });
  });
});
