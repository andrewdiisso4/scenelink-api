'use strict';
// Real local Chromium headers -> unchanged production CORS and account routes.
// Only storage, mail and telemetry are substituted. No database/provider is used.
// Invoke explicitly after installing the pinned browser runtime in account_browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const express = require('express');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const frontend = path.resolve(__dirname, '../web/frontend');
const linkToken = 'c'.repeat(64); // Fictional; no corresponding stored token exists.
const password = 'fictional-origin-test-password';
const fixtureCsp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'";

test('account mail POSTs retain their trusted origin without revealing the referring page', { timeout: 60000 }, async t => {
  const browser = await chromium.launch({
    ...(process.env.SCENELINK_CHROMIUM ? { executablePath: process.env.SCENELINK_CHROMIUM } : {}),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  const host = express(), requests = [], queries = [], unexpectedQueries = [];
  let productionApp, redirectPath, redirectHits = 0, mailCalls = 0;
  host.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', fixtureCsp);
    const observed = {
      path: req.path, url: req.url, method: req.method,
      origin: req.headers.origin, referrer: req.headers.referer,
      cookie: req.headers.cookie, mode: req.headers['sec-fetch-mode'],
      authorized: Boolean(req.headers.authorization)
    };
    requests.push(observed);
    // Observe only the real handler's safe error fields. The banner uses status
    // and deliberately leaves its response body unread; CDP body reads can hang.
    const json = res.json;
    res.json = function(body) {
      observed.reply = {status:this.statusCode,code:body?.code,error:body?.error};
      return json.call(this,body);
    };
    if (req.path === '/__forbidden-mail-redirect') { redirectHits++; return res.sendStatus(418); }
    if (redirectPath && req.path === redirectPath) return res.redirect(307, '/__forbidden-mail-redirect');
    next();
  });
  host.get('/__mail-origin-fixture', (req, res) => res.type('html').send(
    '<!doctype html><meta name="referrer" content="no-referrer"><title>Fictional mail-origin fixture</title>' +
    '<script src="/js/sl-verification-banner.js"></script><main>Fictional unverified account</main>'
  ));
  host.get('/__opaque-mail-origin-fixture', (req, res) => res.set({
    // A genuine opaque document supplies the negative control independently of
    // engine-specific Fetch handling of no-referrer. No Origin header is forged.
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; form-action " + origin +
      "/api/auth/verification/confirm; base-uri 'none'; sandbox allow-scripts allow-forms",
    'Referrer-Policy': 'no-referrer'
  }).type('html').send('<!doctype html><title>Opaque origin control</title>' +
    '<form method="post" action="' + origin + '/api/auth/verification/confirm">' +
    '<input type="hidden" name="control" value="opaque-origin"><button id="opaqueSubmit">Submit local control</button></form>'));
  host.use((req, res, next) => req.path.startsWith('/api/') ? productionApp(req, res, next) : next());
  host.use(express.static(frontend, { setHeaders(res) { res.setHeader('Referrer-Policy', 'no-referrer'); } }));
  const server = host.listen(0, '127.0.0.1');
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const oldEnv = { NODE_ENV: process.env.NODE_ENV, JWT_SECRET: process.env.JWT_SECRET, CORS_ORIGINS: process.env.CORS_ORIGINS };
  Object.assign(process.env, { NODE_ENV: 'production', JWT_SECRET: randomBytes(48).toString('hex'), CORS_ORIGINS: origin });
  t.after(() => { for (const [key, value] of Object.entries(oldEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  function substitute(name, exports) {
    const id = require.resolve(name), old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }
  const user = { id: randomUUID(), email: 'mail-origin-fixture@example.invalid', role: 'user', auth_version: 0, email_verified_at: null, verified_email: null };
  async function query(sql) {
    const statement = sql.trim(); queries.push(statement);
    // The real server eagerly installs event/analytics tables at import. These are
    // acknowledged only in memory; no DB driver, socket, schema or data is opened.
    if (/^CREATE TABLE IF NOT EXISTS (?:analytics_events|events)\s*\(/.test(statement) ||
        /^CREATE INDEX IF NOT EXISTS (?:idx_ae_(?:event|session|user|created)|events_(?:date|featured)_idx) ON /.test(statement)) return { rows: [] };
    if (['BEGIN', 'COMMIT', 'ROLLBACK', "SET LOCAL statement_timeout = '8000ms'"].includes(statement)) return { rows: [] };
    if (/FROM users u WHERE u.id=\$1/.test(statement)) return { rows: [user] };
    if (/FROM users u JOIN email_verification_tokens/.test(statement)) return { rows: [] };
    if (/^UPDATE (?:users|business_users) SET password_hash=/.test(statement)) return { rows: [], rowCount: 0 };
    unexpectedQueries.push(statement); throw new Error('Unexpected database operation in mail-origin fixture');
  }
  substitute('dotenv', { config() {} }); // Never load workspace credentials.
  substitute('../src/config/database', { query, connect: async () => ({ query, release() {} }) });
  substitute('../src/services/mailer', { isReady: () => false, sendMail: async () => { mailCalls++; throw new Error('Mail is forbidden in this fixture'); } });
  substitute('../src/sentry', { init() {}, attachRequestHandlers() {}, attachErrorHandler() {} });
  productionApp = require('../src/server'); // CORS, JSON parsing, auth and account routes stay real.
  const sessionToken = require('../src/middleware/auth').generateToken(user);
  await nextTurn();
  assert.equal(unexpectedQueries.length, 0, 'only expected in-memory startup operations');

  const context = await browser.newContext({ serviceWorkers: 'block' }), blocked = [];
  context.setDefaultTimeout(5000);
  // Keep observation passive: no request routing or browser header overrides.
  // CSP fences all page egress to the local fixture.
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== origin && !['data:','blob:'].includes(url.protocol)) blocked.push(url.origin);
  });
  await context.addCookies([{ name: 'fictional_cookie', value: 'must-not-reach-account-post', url: origin }]);
  await context.addInitScript(({ id, token }) => {
    window.SLAuth = { user: () => ({ id, email_verified: false }), getToken: () => token };
    window.__mailOriginPolicyViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.__mailOriginPolicyViolations.push(event.effectiveDirective));
  }, { id: user.id, token: sessionToken });
  async function closePage(page) {
    assert.deepEqual(await page.evaluate(()=>window.__mailOriginPolicyViolations),[], 'no unexpected page egress or CSP violation');
    await page.close();
  }

  await t.test('legacy no-referrer fetch: record native engine behavior without disclosing the page', async subtest => {
    const page = await context.newPage(), start = requests.length;
    await page.goto(origin + '/__mail-origin-fixture?private=origin-control#private-fragment');
    const before = queries.length;
    const status = await page.evaluate(async token => (await fetch('/api/auth/verification/confirm', {
      method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token })
    })).status, linkToken);
    const posted = requests.slice(start).filter(row => row.path === '/api/auth/verification/confirm' && row.method === 'POST');
    assert.equal(posted.length, 1);
    const observed = posted[0];
    assert.equal(observed.referrer, undefined); assert.equal(observed.cookie, undefined);
    assert.equal(observed.mode, 'same-origin'); assert.equal(observed.authorized, false);
    assert.equal(observed.url, '/api/auth/verification/confirm');
    // Chromium 151 retains its initiator here, unlike Fetch's no-referrer rule.
    // Report that fact separately; the opaque-form control below must be null.
    assert([origin, 'null'].includes(observed.origin), 'only the local or opaque origin is possible');
    assert.equal(status, observed.origin === 'null' ? 500 : 400);
    if (observed.origin === 'null') assert.equal(queries.length, before, 'CORS rejects opaque origins before account access');
    else assert(queries.slice(before).some(sql => sql.includes('FROM users u JOIN email_verification_tokens')),
      'the retained local origin reaches the real absent-token check');
    subtest.diagnostic('Chromium ' + browser.version() + ' legacy no-referrer Fetch Origin=' + observed.origin + '; status=' + status);
    await closePage(page);
  });

  await t.test('opaque-origin native form: unchanged production CORS rejects literal null before account access', async () => {
    const page = await context.newPage(), start = requests.length;
    await page.goto(origin + '/__opaque-mail-origin-fixture?private=control#private-fragment');
    assert.equal(await page.evaluate(() => window.origin), 'null', 'the source document has an opaque security origin');
    const before = queries.length;
    const pending = page.waitForResponse(response => response.url() === origin + '/api/auth/verification/confirm' && response.request().method() === 'POST');
    await page.locator('#opaqueSubmit').click();
    const response = await pending;
    const posted = requests.slice(start).filter(row => row.path === '/api/auth/verification/confirm' && row.method === 'POST');
    assert.equal(posted.length, 1, 'one native form submission');
    assert.equal(posted[0].origin, 'null', 'the browser serializes the sandboxed document origin');
    assert.equal(posted[0].url, '/api/auth/verification/confirm', 'no control data is placed in the URL');
    assert.equal(posted[0].referrer, undefined); assert.equal(posted[0].mode, 'navigate');
    assert.equal(posted[0].authorized, false);
    assert.equal(response.status(), 500, 'literal null remains outside the real production CORS allowlist');
    assert.equal(queries.length, before, 'the rejected form never reaches any account query');
    await closePage(page);
  });

  for (const [pageName, endpoint] of [
    ['verify-email', '/api/auth/verification/confirm'],
    ['reset-password', '/api/auth/reset-password'],
    ['business-reset-password', '/api/business/reset-password'],
    ['__mail-origin-fixture', '/api/auth/verification/request']
  ]) {
    await t.test(pageName + ': native POST reaches the real account handler with only origin referrer', async () => {
      const page = await context.newPage(), start = requests.length;
      const banner = pageName === '__mail-origin-fixture';
      const pagePath = '/' + pageName + (banner ? '?private=banner-page#private-fragment' : '.html#token=' + linkToken);
      await page.goto(origin + pagePath);
      if (!banner) {
        assert.equal(page.url(), origin + '/' + pageName + '.html', 'token is scrubbed before interaction');
        assert.equal(await page.locator('meta[name=referrer]').getAttribute('content'), 'no-referrer');
      }
      assert.equal(requests.slice(start).filter(row => row.path.startsWith('/api/')).length, 0, 'opening a link never submits it');
      for (const row of requests.slice(start)) {
        assert(!row.url.includes(linkToken), 'token never enters a requested URL');
        if (/^\/(?:js|css|images)\//.test(row.path)) assert.equal(row.referrer, undefined, 'page resources retain no-referrer');
      }
      if (!banner && pageName !== 'verify-email') {
        await page.locator('#newPassword').fill(password); await page.locator('#confirmPassword').fill(password);
      }
      const responseReady = page.waitForResponse(response => response.url() === origin + endpoint && response.request().method() === 'POST');
      await page.locator(banner ? '#slVerificationBanner button' : pageName === 'verify-email' ? '#verifySubmit' : '#resetSubmit').click();
      const response = await responseReady;
      const posted = requests.slice(start).filter(row => row.path === endpoint);
      assert.equal(posted.length, 1, 'one explicit operation');
      const observed = posted[0];
      assert.equal(observed.method, 'POST'); assert.equal(observed.mode, 'same-origin');
      assert.equal(observed.origin, origin, 'canonical controller must preserve its trusted Origin');
      assert.equal(observed.referrer, origin + '/', 'no page path, query or fragment is disclosed');
      assert.equal(observed.cookie, undefined, 'cookies remain omitted');
      assert.equal(observed.authorized, banner, 'only the signed-in banner sends its session');
      assert.equal(response.status(), banner ? 503 : 400, 'real handler rejects unconfigured mail or absent fictional token');
      if (banner) {
        assert.equal(observed.reply.status,503);
        assert.equal(observed.reply.code,'VERIFICATION_UNAVAILABLE');
        await page.waitForFunction(()=>document.querySelector('#slVerificationBanner [role=status]')?.textContent.includes('temporarily unavailable'));
      } else assert.match((await response.json()).error, /Invalid or expired/);
      assert.equal((await response.allHeaders())['access-control-allow-origin'], origin);
      await closePage(page);
    });
  }

  await t.test('confirmation still refuses redirects instead of forwarding its token', async () => {
    const page = await context.newPage();
    await page.goto(origin + '/verify-email.html#token=' + linkToken);
    redirectPath = '/api/auth/verification/confirm';
    await page.locator('#verifySubmit').click();
    await page.waitForFunction(() => document.querySelector('#verifyStatus').dataset.kind === 'error');
    assert.equal(redirectHits, 0); redirectPath = undefined;
    await closePage(page);
  });
  assert.equal(unexpectedQueries.length, 0);
  assert.equal(mailCalls, 0, 'no email is sent');
  assert.deepEqual(blocked, [], 'the browser attempted no external request');
});
