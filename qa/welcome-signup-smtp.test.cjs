'use strict';
// Signup welcome goes out through the existing Microsoft 365 SMTP transport.
// Nodemailer is stubbed. No socket, no Resend call, and no real inbox.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {once} = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const {PGlite} = require('@electric-sql/pglite');
const nodemailer = require('nodemailer');
const {makeAuth} = require('../src/launch/session');
const identity = require('../src/launch/identity');
const {enqueue, createDispatcher} = require('../src/services/welcome');

const root = path.join(__dirname, '..');
const saved = {};
for (const key of ['EMAIL_PROVIDER','SMTP_HOST','SMTP_PORT','SMTP_SECURE','SMTP_USER','SMTP_PASS','FROM_EMAIL','FROM_NAME','REPLY_TO_EMAIL','SUPPORT_EMAIL','APP_BASE_URL','SIGNUP_MAIL_TRANSPORT','RESEND_SIGNUP_API_KEY','RESEND_SIGNUP_WELCOME_NOT_BEFORE','ACCEPTANCE_MODE','NODE_ENV']) {
  saved[key] = process.env[key];
}

function restoreEnv() {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete require.cache[require.resolve('../src/services/mailer')];
  delete require.cache[require.resolve('../src/services/resend-signup')];
}

test('missing SMTP warns and skips without throwing', () => {
  const script = `process.env.EMAIL_PROVIDER='disabled';
    for (const key of ['SMTP_HOST','SMTP_USER','SMTP_PASS','SIGNUP_MAIL_TRANSPORT','RESEND_SIGNUP_API_KEY']) delete process.env[key];
    const mailer = require('./src/services/mailer');
    mailer.sendMail({to:'fictional@example.invalid', subject:'Welcome to SceneLink', text:'offline'}).then(result => {
      if (result.ok !== false || result.skipped !== true || result.reason !== 'mailer-not-ready') process.exitCode = 1;
    }).catch(() => { process.exitCode = 1; });`;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: root, encoding: 'utf8',
    env: {PATH: process.env.PATH, NODE_ENV: 'test'},
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /SMTP is not configured/);
  assert.doesNotMatch(result.stdout + result.stderr, /api\.resend\.com/);
});

test('signup sends one Office 365 welcome and still succeeds when SMTP fails', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.EMAIL_PROVIDER = 'godaddy-m365';
  process.env.SMTP_HOST = 'smtp.office365.com';
  process.env.SMTP_PORT = '587';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'info@scenelink.app';
  process.env.SMTP_PASS = 'synthetic-not-a-secret';
  process.env.FROM_EMAIL = 'info@scenelink.app';
  process.env.FROM_NAME = 'SceneLink';
  process.env.REPLY_TO_EMAIL = 'info@scenelink.app';
  process.env.SUPPORT_EMAIL = 'info@scenelink.app';
  process.env.APP_BASE_URL = 'https://scenelink.app';
  delete process.env.SIGNUP_MAIL_TRANSPORT;
  delete process.env.RESEND_SIGNUP_API_KEY;
  delete process.env.RESEND_SIGNUP_WELCOME_NOT_BEFORE;
  delete process.env.ACCEPTANCE_MODE;

  const sent = [];
  let transportOptions = null;
  let fail = false;
  const original = nodemailer.createTransport;
  nodemailer.createTransport = (options) => {
    transportOptions = options;
    return {sendMail: async (message) => {
      sent.push(message);
      if (fail) {
        const error = new Error('smtp rejected before accept');
        error.responseCode = 550;
        throw error;
      }
      const recipient = message.to && message.to.address ? message.to.address : message.to;
      return {accepted: [recipient], messageId: 'offline-smtp'};
    }};
  };
  t.after(() => { nodemailer.createTransport = original; restoreEnv(); });

  delete require.cache[require.resolve('../src/services/mailer')];
  delete require.cache[require.resolve('../src/services/resend-signup')];
  const mailer = require('../src/services/mailer');
  assert.equal(transportOptions.host, 'smtp.office365.com');
  assert.equal(transportOptions.port, 587);
  assert.equal(transportOptions.secure, false);
  assert.equal(transportOptions.requireTLS, true);
  assert.equal(transportOptions.auth.user, 'info@scenelink.app');
  assert.equal(mailer.isReady(), true);
  assert.equal(mailer.isReadyFor('signup-welcome'), true);

  const template = mailer.welcomeEmail({display_name: 'Casey <Preview>', email_verified: false});
  assert.equal(template.subject, 'Welcome to SceneLink');
  assert.equal(template.replyTo, 'info@scenelink.app');
  for (const part of [template.text, template.html]) {
    assert.match(part, /Discover Boston restaurants, bars, and nightlife/);
    assert.match(part, /Ask AI Concierge for venue ideas/);
    assert.match(part, /Save venues to lists/);
    assert.match(part, /https:\/\/scenelink\.app\/my-lists/);
    assert.match(part, /Account preferences/);
  }
  assert.match(template.html, /#e3bc54/i);
  assert.match(template.html, /SceneLink/);
  assert.doesNotMatch(template.text + template.html, /1,600|real-time data|powered by/i);
  assert.doesNotMatch(template.html, /Casey/);

  const reset = mailer.passwordResetEmail({name: 'Casey', resetUrl: 'https://scenelink.app/reset-password.html#token=abc'});
  assert.match(reset.text, /https:\/\/scenelink\.app\/reset-password\.html#token=abc/);
  assert.match(reset.html, /Reset password/);
  const verify = mailer.verificationEmail({verifyUrl: 'https://scenelink.app/verify-email.html#token=abc'});
  assert.match(verify.text, /^Confirm your email[\s\S]*https:\/\/scenelink\.app\/verify-email\.html#token=abc/);
  assert.match(verify.html, /Verify email/);
  assert.equal(verify.replyTo, 'info@scenelink.app');

  const db = new PGlite();
  await db.waitReady;
  t.after(() => db.close());
  await db.exec(`CREATE TABLE users(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, password_hash text,
    username text UNIQUE, display_name text, avatar_url text, bio text DEFAULT '', neighborhood text DEFAULT '',
    city text DEFAULT 'Boston', role text DEFAULT 'user', created_at timestamptz NOT NULL DEFAULT now(),
    is_private boolean NOT NULL DEFAULT false, allow_messages text NOT NULL DEFAULT 'everyone',
    profile_revision integer NOT NULL DEFAULT 1, social_links jsonb NOT NULL DEFAULT '[]'::jsonb,
    discoverable boolean NOT NULL DEFAULT true, show_achievements boolean NOT NULL DEFAULT false,
    share_read_receipts boolean NOT NULL DEFAULT false,
    saved_visibility text NOT NULL DEFAULT 'private', visits_visibility text NOT NULL DEFAULT 'public',
    auth_version integer NOT NULL DEFAULT 0,
    is_active boolean DEFAULT true, is_suspended boolean DEFAULT false,
    email_verified_at timestamptz, verified_email text);
    CREATE TABLE launch_schema_versions(version text PRIMARY KEY);`);
  await db.exec(fs.readFileSync(path.join(root, 'migrations/014_signup_welcome_email.sql'), 'utf8'));
  const pool = {
    query: (sql, args) => args ? db.query(sql, args) : db.query(sql),
    async connect() { return {query: (sql, args) => pool.query(sql, args), release() {}}; },
  };
  const dispatcher = createDispatcher({pool, mailer, logger: {warn() {}}, sendTimeoutMs: 1000});
  t.after(() => dispatcher.stop());
  const auth = makeAuth({jwt, pool, secret: 'isolated-welcome-test-secret-not-for-production-use'});
  const app = express();
  app.use(express.json());
  const router = express.Router();
  identity.install({
    router, pool, auth, write: (req, res, next) => next(), authLimit: (req, res, next) => next(),
    resetLimit: (req, res, next) => next(), bcrypt, mailer,
    welcome: {enqueue, kick() {}},
  });
  app.use('/api', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  async function signup(body) {
    return fetch(base + '/api/auth/signup', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    });
  }
  const created = await signup({
    email: 'fictional-welcome@example.invalid', username: 'welcome_smtp',
    display_name: 'Casey <Preview>', password: 'Isolated welcome password',
  });
  assert.equal(created.status, 201);
  assert.equal(sent.length, 0);
  await dispatcher.drain();
  await dispatcher.drain();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from, '"SceneLink" <info@scenelink.app>');
  assert.equal(sent[0].replyTo, 'info@scenelink.app');
  assert.equal(sent[0].subject, 'Welcome to SceneLink');
  assert.equal(sent[0].to.address, 'fictional-welcome@example.invalid');
  assert.match(sent[0].html, /Ask AI Concierge for venue ideas/);
  assert.match(sent[0].text, /Save venues to lists/);
  const queued = await db.query('SELECT status FROM signup_welcome_emails');
  assert.equal(queued.rows[0].status, 'accepted');

  const duplicate = await signup({
    email: 'fictional-welcome@example.invalid', username: 'welcome_smtp',
    display_name: 'Casey', password: 'Isolated welcome password',
  });
  assert.equal(duplicate.status, 409);
  await dispatcher.drain();
  assert.equal(sent.length, 1);

  fail = true;
  const second = await signup({
    email: 'fictional-welcome-two@example.invalid', username: 'welcome_smtp_two',
    display_name: 'Other', password: 'Isolated welcome password',
  });
  assert.equal(second.status, 201);
  await dispatcher.drain();
  assert.equal(sent.length, 2);
  const jobs = await db.query('SELECT status FROM signup_welcome_emails ORDER BY created_at');
  assert.deepEqual(jobs.rows.map(row => row.status), ['accepted', 'unknown']);

  const resetSent = await mailer.sendMail({to: 'fictional-welcome@example.invalid', ...reset, retry: false, privateLog: true});
  const verifySent = await mailer.sendMail({to: 'fictional-welcome@example.invalid', ...verify, retry: false, privateLog: true});
  assert.equal(resetSent.ok, false);
  assert.equal(verifySent.ok, false);
  assert.equal(sent.length, 4);
  assert.match(sent[2].text, /reset-password\.html#token=abc/);
  assert.match(sent[3].text, /verify-email\.html#token=abc/);
  assert.match(sent[2].from, /info@scenelink\.app/);
});
