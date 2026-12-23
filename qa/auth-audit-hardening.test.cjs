'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const identity = require('../src/launch/identity');
const H = require('../src/launch/shared');

test('signup returns clear 409 codes for duplicate email vs username, and logout-all revokes all sessions', async t => {
  const db = new PGlite();
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await db.close();
  });

  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text UNIQUE NOT NULL,
      password_hash text,
      username text UNIQUE NOT NULL,
      display_name text,
      avatar_url text,
      bio text DEFAULT '',
      neighborhood text DEFAULT '',
      city text DEFAULT 'Boston',
      role text DEFAULT 'user',
      created_at timestamptz DEFAULT NOW(),
      updated_at timestamptz DEFAULT NOW(),
      is_private boolean NOT NULL DEFAULT false,
      allow_messages text DEFAULT 'everyone',
      discoverable boolean DEFAULT true,
      show_achievements boolean DEFAULT false,
      share_read_receipts boolean DEFAULT false,
      saved_visibility text NOT NULL DEFAULT 'private',
      visits_visibility text NOT NULL DEFAULT 'public',
      social_links jsonb DEFAULT '[]',
      profile_revision int NOT NULL DEFAULT 1,
      is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false,
      is_test_account boolean DEFAULT false,
      auth_version int DEFAULT 0,
      email_verified_at timestamptz,
      verified_email text,
      oauth_provider text,
      oauth_id text,
      reset_token text,
      reset_token_expires timestamptz
    );
    CREATE UNIQUE INDEX idx_users_username_lower ON users (LOWER(username));
    CREATE TABLE auth_revocations (token_hash text PRIMARY KEY, user_id uuid, expires_at timestamptz);
  `);

  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const noop = (req, res, next) => next();
  const welcome = { enqueue: async () => {}, kick: () => {} };
  const mailer = { isReady: () => false };

  router.post('/auth/logout-all', auth.requireAuth, H.noStore, H.wrap(async (req, res) => {
    await pool.query('UPDATE users SET auth_version=auth_version+1,updated_at=NOW() WHERE id=$1', [req.user.id]);
    res.json({ ok: true, revoked_all: true });
  }));
  identity.install({ router, pool, auth, write: noop, authLimit: noop, resetLimit: noop, bcrypt, mailer, welcome });
  app.use('/api', router);

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';

  const post = async (route, body, token) => {
    const res = await fetch(base + route, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: JSON.stringify(body || {}),
    });
    return { status: res.status, body: await res.json() };
  };

  // 1. Fresh signup succeeds
  const first = await post('/auth/signup', {
    email: 'Alice@Example.Invalid',
    password: 'strong-password-123',
    username: 'alice_boston',
    display_name: 'Alice',
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.user.email, 'alice@example.invalid');
  assert.ok(first.body.token);

  // 2. Duplicate email (case-insensitive) returns 409 EMAIL_TAKEN
  const dupEmail = await post('/auth/signup', {
    email: 'ALICE@example.invalid',
    password: 'another-password-123',
    username: 'alice_other',
    display_name: 'Alice 2',
  });
  assert.equal(dupEmail.status, 409);
  assert.equal(dupEmail.body.code, 'EMAIL_TAKEN');
  assert.match(dupEmail.body.error, /email already exists/i);

  // 3. Duplicate username (case-insensitive) returns 409 USERNAME_TAKEN
  const dupUser = await post('/auth/signup', {
    email: 'bob@example.invalid',
    password: 'another-password-123',
    username: 'ALICE_BOSTON',
    display_name: 'Bob',
  });
  assert.equal(dupUser.status, 409);
  assert.equal(dupUser.body.code, 'USERNAME_TAKEN');
  assert.match(dupUser.body.error, /username is already taken/i);

  // 4. Second login gives a second active token; logout-all revokes BOTH tokens
  const secondLogin = await post('/auth/login', {
    email: 'alice@example.invalid',
    password: 'strong-password-123',
  });
  assert.equal(secondLogin.status, 200);
  const token1 = first.body.token;
  const token2 = secondLogin.body.token;

  const logoutAll = await post('/auth/logout-all', {}, token1);
  assert.equal(logoutAll.status, 200);
  assert.equal(logoutAll.body.revoked_all, true);

  for (const tok of [token1, token2]) {
    const me = await fetch(base + '/auth/me', { headers: { Authorization: 'Bearer ' + tok } });
    assert.equal(me.status, 401);
  }
});

test('oauth and business login hardening checks', () => {
  const oauthSrc = fs.readFileSync(path.resolve(__dirname, '../src/routes/oauth.js'), 'utf8');
  assert.ok(oauthSrc.includes('let appleJwksClient = null;'));
  assert.ok(oauthSrc.includes("APPLE_CLIENT_ID.split(',')"));
  assert.ok(oauthSrc.includes("email = String(email || '').trim().toLowerCase()"));
  assert.ok(oauthSrc.includes('makeUniqueOAuthUsername'));

  const bizSrc = fs.readFileSync(path.resolve(__dirname, '../src/routes/business.js'), 'utf8');
  assert.ok(bizSrc.includes("router.post('/login', authLimiter, H.noStore"));
  assert.ok(!bizSrc.includes("error: 'Login failed', detail: err.message"));
});
