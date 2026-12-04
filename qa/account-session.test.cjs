'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const {PGlite} = require('@electric-sql/pglite');
const {makeAuth} = require('../src/launch/session');
const sessions = require('../src/launch/account-sessions');

test('account session revocation uses current locked authority and real persisted token state', async t => {
  // Actual middleware, handlers, signed fictional JWTs and PostgreSQL queries.
  // The optional native path requires a fresh explicitly allowed local database.
  // No external host, production database, account or provider is accepted.
  let nativePool, db;
  if (process.env.ACCOUNT_SESSION_TEST_DATABASE_URL) {
    const target = new URL(process.env.ACCOUNT_SESSION_TEST_DATABASE_URL);
    if (!['postgres:','postgresql:'].includes(target.protocol) || !['127.0.0.1','localhost','[::1]'].includes(target.hostname) ||
        !['/scenelink_test_account_sessions','/scenelink_test_ci'].includes(target.pathname) || target.search || target.hash ||
        process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT !== 'yes') throw Error('Native account-session tests require an explicitly allowed fresh local fixture database');
    const {Pool} = require('pg');nativePool = new Pool({connectionString:target.href,max:4,connectionTimeoutMillis:3000});
    db = {query:(sql,values)=>nativePool.query(sql,values),exec:sql=>nativePool.query(sql),close:()=>nativePool.end()};
  } else db = await PGlite.create();
  t.after(() => db.close());
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='public'")).rows[0].n),0,'Fixture schema must start empty');
  await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY,email text,role text DEFAULT 'user',auth_version int NOT NULL DEFAULT 0,
    is_active boolean DEFAULT true,is_suspended boolean DEFAULT false,is_private boolean DEFAULT true,
    allow_messages text DEFAULT 'friends',email_verified_at timestamptz,verified_email text,updated_at timestamptz);
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY,user_id uuid REFERENCES users(id) ON DELETE CASCADE,expires_at timestamptz);`);
  let beforeTransaction, failVersionUpdate = false;
  const run = (connection, sql, values) => {
    if (failVersionUpdate && sql.startsWith('UPDATE users SET auth_version')) throw Error('Fictional persistence failure');
    return connection.query(sql, values);
  };
  const query = (sql, values) => run(db, sql, values);
  const pool = {query, connect:async () => {
    if (beforeTransaction) { const step = beforeTransaction; beforeTransaction = null; await step(); }
    if (nativePool) { const client = await nativePool.connect(); return {query:(sql,values)=>run(client,sql,values),release:()=>client.release()}; }
    return {query, release(){}};
  }};
  const auth = makeAuth({jwt, pool, secret:randomBytes(48).toString('hex')});
  const router = express.Router(); sessions.install({router, pool, auth, write:(_req,_res,next) => next()});
  router.get('/auth/me', auth.requireAuth, (req,res) => res.json({user:req.user}));
  const app = express(); app.use(express.json()); app.use('/api', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function account(verified = true) {
    const id = randomUUID(), email = id + '@example.invalid';
    const user = (await db.query('INSERT INTO users(id,email,email_verified_at,verified_email) VALUES($1,$2,$3,$4) RETURNING *', [id,email,verified?new Date():null,verified?email:null])).rows[0];
    return {...user, token:auth.generateToken(user), second:auth.generateToken(user)};
  }
  async function call(route, token, status = 200) {
    const response = await fetch(origin + '/api/auth/' + route, {method:route==='me'?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}), 'Content-Type':'application/json'}, ...(route==='me'?{}:{body:'{}'})});
    const body = await response.json(); assert.equal(response.status,status,route+': '+JSON.stringify(body));
    assert.match(response.headers.get('cache-control'),/no-store/); return body;
  }
  const version = async id => (await db.query('SELECT auth_version FROM users WHERE id=$1',[id])).rows[0]?.auth_version;

  await t.test('single-session logout revokes only its token, including for an unverified owner', async () => {
    const user = await account(false);
    assert.deepEqual(await call('logout',user.token),{ok:true,revoked:true});
    assert.equal((await call('me',user.token,401)).code,'AUTH_SESSION_INVALID'); await call('logout',user.token,401); await call('me',user.second);
    assert.equal(await version(user.id),0);
    const rows = (await db.query('SELECT token_hash FROM auth_revocations WHERE user_id=$1',[user.id])).rows;
    assert.equal(rows.length,1); assert.equal(rows[0].token_hash,createHash('sha256').update(user.token).digest('hex'));
  });
  await t.test('all-session logout revokes both bearer sessions, permits a freshly issued session and preserves another account', async () => {
    const user = await account(false), other = await account();
    assert.deepEqual(await call('logout-all',user.token),{ok:true,revoked_all:true});
    await call('me',user.token,401); await call('me',user.second,401); await call('me',other.token);
    assert.equal(await version(user.id),1);assert.equal(await version(other.id),0);
    await call('me',auth.generateToken({...user,auth_version:1}));
  });
  await t.test('a stale request already past middleware cannot revoke a fresh session after version rotation', async () => {
    const user = await account();
    beforeTransaction = () => db.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[user.id]);
    assert.equal((await call('logout-all',user.token,401)).code,'AUTH_SESSION_INVALID');
    assert.equal(await version(user.id),1); await call('me',auth.generateToken({...user,auth_version:1}));
  });
  await t.test('a separately revoked token waiting to revoke all sessions cannot affect another active session', async () => {
    const user = await account();
    beforeTransaction = () => db.query("INSERT INTO auth_revocations(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 day')",[createHash('sha256').update(user.token).digest('hex'),user.id]);
    await call('logout-all',user.token,401);assert.equal(await version(user.id),0);await call('me',user.second);
  });
  for (const change of ['suspended','deleted']) await t.test('account '+change+' before transaction does not produce a false revocation receipt', async () => {
    const user = await account();
    beforeTransaction = () => change==='suspended'?db.query('UPDATE users SET is_suspended=true WHERE id=$1',[user.id]):db.query('DELETE FROM users WHERE id=$1',[user.id]);
    const result = await call('logout',user.token,401);assert.equal(result.revoked,undefined);
    assert.equal((await db.query('SELECT token_hash FROM auth_revocations WHERE user_id=$1',[user.id])).rows.length,0);
  });
  await t.test('persistence failure leaves both sessions active and reports no success', async () => {
    const user = await account(); failVersionUpdate = true;
    try {const result = await call('logout-all',user.token,500);assert.equal(result.revoked_all,undefined);} finally {failVersionUpdate = false;}
    assert.equal(await version(user.id),0);await call('me',user.token);await call('me',user.second);
  });
  await t.test('unauthenticated and malformed bearer requests cannot revoke any account', async () => {
    const user = await account();await call('logout-all',null,401);await call('logout-all','not-a-real-session',401);await call('me',user.token);
  });
  if (nativePool) await t.test('native row-lock contention rechecks a stale logout-all after a concurrent version change commits', async () => {
    const user = await account(), client = await nativePool.connect();
    let pending;
    try {
      await client.query('BEGIN');await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[user.id]);
      pending = call('logout-all',user.token,401);
      // Confirm that the handler is actually blocked in its SELECT FOR UPDATE.
      // Only an aggregate lock count is inspected; all data is fictional.
      let waiting = false;
      for (let attempt=0;attempt<100;attempt++) {
        const r = await nativePool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT id,auth_version,is_active,is_suspended FROM users%FOR UPDATE'");
        if (r.rows[0].n > 0) { waiting = true; break; }
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(waiting,true,'The handler must contend for the existing account lock');
      await client.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[user.id]);await client.query('COMMIT');
      assert.equal((await pending).code,'AUTH_SESSION_INVALID');assert.equal(await version(user.id),1);
      await call('me',auth.generateToken({...user,auth_version:1}));
    } finally {await client.query('ROLLBACK');client.release();if(pending)await pending.catch(()=>{});}
  });
});
