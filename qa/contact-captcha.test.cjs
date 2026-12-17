'use strict';
// Self-hosted ALTCHA proof-of-work check on the contact form: challenge, verification, expiry, replay, fail-closed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.EMAIL_PROVIDER = 'disabled';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'contact-captcha-test-secret-0123456789abcdef';
const KEY = 'contact-captcha-test-key-0123456789abcdef';
const captcha = require('../src/services/contact-captcha');
const pool = require('../src/config/database');
const stored = [];
pool.query = async (sql, params) => {
  if (/CREATE TABLE IF NOT EXISTS contact_messages/.test(sql)) return { rows: [] };
  if (/INSERT INTO contact_messages/.test(sql)) { stored.push(params); return { rows: [{ id: 'abcdef12-3456-4789-8abc-def012345678', created_at: new Date() }] }; }
  throw new Error('unexpected query: ' + sql);
};
const mailer = require('../src/services/mailer');
mailer.sendMail = async () => ({ ok: true });
const contact = require('../src/routes/contact');
let server, base;
before(async () => {
  const app = express(); app.use(express.json()); app.use('/api/contact', contact);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise(r => server.close(r)));
const env = { CONTACT_CAPTCHA_HMAC_KEY: KEY };
const body = extra => JSON.stringify({ name: 'Casey Member', email: 'casey@example.invalid', topic: 'general', message: 'Hello from a real person.', form_started_at: Date.now() - 60000, ...extra });
const post = extra => fetch(base + '/api/contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body(extra) }).then(async r => ({ status: r.status, data: await r.json() }));

test('challenge is signed, solvable and verifies exactly once', () => {
  const ch = captcha.createChallenge({ env, maxNumber: 3000 });
  assert.equal(ch.algorithm, 'SHA-256');
  assert.match(ch.salt, /\?expires=\d+$/);
  assert.match(ch.signature, /^[0-9a-f]{64}$/);
  const solution = captcha.solveForTests(ch);
  assert.ok(solution);
  assert.deepEqual(captcha.verifySolution(solution, { env }), { ok: true });
  assert.deepEqual(captcha.verifySolution(solution, { env }), { ok: false, reason: 'replayed' });
});

test('wrong number, forged signature, other key, malformed and expired solutions are rejected', () => {
  const ch = captcha.createChallenge({ env, maxNumber: 3000 });
  const good = JSON.parse(Buffer.from(captcha.solveForTests(ch), 'base64').toString());
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64');
  assert.equal(captcha.verifySolution(enc({ ...good, number: good.number + 1 }), { env }).reason, 'work');
  assert.equal(captcha.verifySolution(enc({ ...good, signature: 'a'.repeat(64) }), { env }).reason, 'signature');
  assert.equal(captcha.verifySolution(enc(good), { env: { CONTACT_CAPTCHA_HMAC_KEY: 'another-key-0123456789abcdef' } }).reason, 'signature');
  assert.equal(captcha.verifySolution('not-base64-json', { env }).reason, 'malformed');
  assert.equal(captcha.verifySolution('', { env }).reason, 'missing');
  assert.equal(captcha.verifySolution(enc(good), { env, now: Date.now() + (captcha.TTL_SECONDS + 5) * 1000 }).reason, 'expired');
});

test('without CONTACT_CAPTCHA_HMAC_KEY the check fails closed', async () => {
  delete process.env.CONTACT_CAPTCHA_HMAC_KEY;
  assert.equal(captcha.isConfigured(), false);
  assert.throws(() => captcha.createChallenge(), /not configured/);
  const ch = await fetch(base + '/api/contact/challenge');
  assert.equal(ch.status, 503);
  const r = await post({ altcha: 'anything' });
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'CAPTCHA_UNAVAILABLE');
  assert.match(r.data.error, /info@scenelink\.app/);
  assert.equal(stored.length, 0);
});

test('contact endpoint: challenge -> solve -> submit stores once; missing or replayed solutions are refused', async () => {
  process.env.CONTACT_CAPTCHA_HMAC_KEY = KEY;
  const res = await fetch(base + '/api/contact/challenge');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const ch = await res.json();
  const solution = captcha.solveForTests(ch);
  const before = stored.length;
  const missing = await post({});
  assert.equal(missing.status, 400);
  assert.equal(missing.data.field, 'altcha');
  const ok = await post({ altcha: solution });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.equal(stored.length, before + 1);
  const replay = await post({ altcha: solution });
  assert.equal(replay.status, 400);
  assert.match(replay.data.error, /expired/);
  assert.equal(stored.length, before + 1);
  // The honeypot still short-circuits silently before the spam check.
  const bot = await post({ company_website: 'http://spam.example', altcha: '' });
  assert.equal(bot.status, 200);
  assert.equal(stored.length, before + 1);
});

test('contact page self-hosts the ALTCHA widget and worker (no CDN) and wires it into the form', () => {
  const root = path.join(__dirname, '../web/frontend');
  const html = fs.readFileSync(path.join(root, 'contact.html'), 'utf8');
  assert.match(html, /<altcha-widget[^>]*challengeurl="\/api\/contact\/challenge"/);
  assert.match(html, /workerurl="\/vendor\/altcha\/worker\.js"/);
  assert.match(html, /src="\/vendor\/altcha\/altcha\.umd\.js/);
  assert.doesNotMatch(html, /cdn\.jsdelivr|unpkg\.com\/altcha|altcha\.org\/js/);
  for (const f of ['altcha.umd.js', 'worker.js', 'altcha.css', 'LICENSE.txt']) assert.ok(fs.existsSync(path.join(root, 'vendor/altcha', f)), f);
  const js = fs.readFileSync(path.join(root, 'js/contact-page.js'), 'utf8');
  assert.match(js, /altcha/);
});
