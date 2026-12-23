'use strict';
// "Delete my account" end to end on the full current schema (every migration), with the
// member owning plans, RSVPs, saved venues, lists, messages, loyalty history and more.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { pg_trgm } = require('@electric-sql/pglite/contrib/pg_trgm');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const identity = require('../src/launch/identity');
const { makeAuth } = require('../src/launch/session');

test('Delete my account completes on the full schema and removes the member rows without FK violations', async t => {
  const db = await PGlite.create({ extensions: { uuid_ossp, pg_trgm, pgcrypto } });
  t.after(() => db.close());
  const root = path.resolve(__dirname, '..');
  await db.exec(fs.readFileSync(path.join(root, 'src/config/schema.sql'), 'utf8'));
  for (const dir of ['migrations', 'src/migrations']) {
    for (const file of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.sql')).sort()) {
      await db.exec(fs.readFileSync(path.join(root, dir, file), 'utf8'));
    }
  }
  const pool = { query: (sql, values) => db.query(sql, values), connect: async () => ({ query: (sql, values) => db.query(sql, values), release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const next = (_q, _s, pass) => pass();
  const router = express.Router();
  identity.install({ router, pool, auth, write: next, authLimit: next, resetLimit: next, bcrypt, mailer: { isReady: () => false } });
  const app = express(); app.use(express.json()); app.use('/api', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(method, route, body, token) {
    const response = await fetch(origin + '/api' + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  }

  const password = 'Fictional password for deletion 123';
  const hash = await bcrypt.hash(password, 4);
  async function account(name) {
    const id = randomUUID();
    const row = (await db.query(`INSERT INTO users(id,email,username,password_hash,email_verified_at,verified_email) VALUES ($1,$2::text,$3,$4,NOW(),$2::text) RETURNING *`, [id, name + '-' + id.slice(0, 8) + '@example.invalid', name + '_' + id.slice(0, 8), hash])).rows[0];
    return { ...row, token: auth.generateToken(row) };
  }
  const owner = await account('qaowner'), friend = await account('qafriend');
  const venue = (await db.query(`INSERT INTO venues(slug,name,type,address,lat,lng,is_active) VALUES ('qa-carmelinas','Carmelinas','restaurant','307 Hanover St',42.36,-71.05,true) RETURNING id`)).rows[0].id;

  await db.query('INSERT INTO favorites(user_id,venue_id) VALUES ($1,$2)', [owner.id, venue]);
  await db.query("INSERT INTO lists(user_id,name) VALUES ($1,'QA list')", [owner.id]);
  await db.query('INSERT INTO reviews(user_id,venue_id,rating,content) VALUES ($1,$2,5,$3)', [owner.id, venue, 'Fictional review']);
  const room = (await db.query(`INSERT INTO launch_rooms(id,owner_id,name,event_date,owner_rsvp_status) VALUES (gen_random_uuid(),$1,'QA private plan','2099-01-01','maybe') RETURNING id`, [owner.id])).rows[0].id;
  await db.query("INSERT INTO launch_room_members(room_id,user_id,status,invited_by) VALUES ($1,$2,'accepted',$2),($1,$3,'accepted',$2)", [room, owner.id, friend.id]);
  await db.query('INSERT INTO launch_room_options(room_id,venue_id,proposed_by,position) VALUES ($1,$2,$3,1)', [room, venue, owner.id]);
  await db.query("INSERT INTO launch_room_votes(room_id,venue_id,user_id,choice) VALUES ($1,$2,$3,'maybe')", [room, venue, owner.id]);
  const friendRoom = (await db.query("INSERT INTO launch_rooms(id,owner_id,name) VALUES (gen_random_uuid(),$1,'Friend plan') RETURNING id", [friend.id])).rows[0].id;
  await db.query("INSERT INTO launch_room_members(room_id,user_id,status,invited_by) VALUES ($1,$2,'accepted',$3)", [friendRoom, owner.id, friend.id]);
  await db.query('INSERT INTO launch_room_options(room_id,venue_id,proposed_by,position) VALUES ($1,$2,$3,1)', [friendRoom, venue, owner.id]);
  await db.query("INSERT INTO launch_room_votes(room_id,venue_id,user_id,choice) VALUES ($1,$2,$3,'yes')", [friendRoom, venue, owner.id]);
  await db.query("SELECT loyalty_post_entry($1,'qa-1','signup_bonus',10,10,'test',null,'{}'::jsonb)", [owner.id]);
  await db.query("SELECT loyalty_post_entry($1,'qa-2','bonus',5,5,'test',null,'{}'::jsonb)", [owner.id]);
  await db.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES (LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),$1,'accepted')", [owner.id, friend.id]);
  await db.query("INSERT INTO posts(user_id,body) VALUES ($1,'Fictional post')", [owner.id]);
  const convo = (await db.query('INSERT INTO conversations(id,created_by) VALUES (gen_random_uuid(),$1) RETURNING id', [owner.id]).catch(async () => db.query('INSERT INTO conversations(created_by) VALUES ($1) RETURNING id', [owner.id]))).rows[0].id;
  await db.query('INSERT INTO conversation_participants(conversation_id,user_id) VALUES ($1,$2),($1,$3)', [convo, owner.id, friend.id]);
  await db.query("INSERT INTO messages(conversation_id,sender_id,content) VALUES ($1,$2,'Fictional message')", [convo, owner.id]).catch(async e => {
    await db.query("INSERT INTO messages(conversation_id,sender_id,body) VALUES ($1,$2,'Fictional message')", [convo, owner.id]);
  });
  await db.query("INSERT INTO notifications(user_id,actor_id,type) VALUES ($1,$2,'friend_request')", [friend.id, owner.id]).catch(() => {});

  const requirements = await api('GET', '/auth/account/deletion', undefined, owner.token);
  assert.equal(requirements.status, 200);
  assert.equal(requirements.data.confirmation.method, 'password');
  assert.equal((await api('DELETE', '/auth/account', { password: 'wrong password' }, owner.token)).status, 400);
  assert.equal((await db.query('SELECT 1 FROM users WHERE id=$1', [owner.id])).rows.length, 1, 'wrong password keeps the account');

  const deleted = await api('DELETE', '/auth/account', { password, confirmation: 'DELETE' }, owner.token);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  assert.equal(deleted.data.deleted, true);

  const count = async (sql, values) => Number((await db.query(sql, values)).rows[0].n);
  assert.equal(await count('SELECT count(*)::int n FROM users WHERE id=$1', [owner.id]), 0);
  for (const [table, column] of [['favorites', 'user_id'], ['lists', 'user_id'], ['reviews', 'user_id'], ['posts', 'user_id'],
    ['launch_rooms', 'owner_id'], ['launch_room_members', 'user_id'], ['launch_room_votes', 'user_id'], ['messages', 'sender_id'],
    ['loyalty_point_ledger', 'user_id'], ['loyalty_accounts', 'user_id'], ['conversation_participants', 'user_id']]) {
    assert.equal(await count(`SELECT count(*)::int n FROM ${table} WHERE ${column}=$1`, [owner.id]), 0, table + ' rows removed');
  }
  assert.equal(await count('SELECT count(*)::int n FROM friendships WHERE user_a_id=$1 OR user_b_id=$1', [owner.id]), 0);
  assert.equal(await count('SELECT count(*)::int n FROM notifications WHERE actor_id=$1', [owner.id]), 0);
  assert.equal(await count('SELECT count(*)::int n FROM user_deletions WHERE user_id=$1', [owner.id]), 1, 'deletion receipt recorded');
  // The friend's own plan survives; the deleted member's proposal stays, unattributed.
  assert.equal(await count('SELECT count(*)::int n FROM launch_rooms WHERE id=$1', [friendRoom]), 1);
  assert.equal(await count('SELECT count(*)::int n FROM launch_room_options WHERE room_id=$1 AND proposed_by IS NULL', [friendRoom]), 1);
  assert.equal(await count('SELECT count(*)::int n FROM users WHERE id=$1', [friend.id]), 1);

  assert.equal((await api('GET', '/auth/me', undefined, owner.token)).status, 401, 'old session no longer works');
  const login = await api('POST', '/auth/login', { email: owner.email, password });
  assert.equal(login.status, 401, 'deleted account cannot sign in again');
});
