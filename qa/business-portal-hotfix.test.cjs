'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID, randomBytes} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');
const entitlements = require('../src/business/entitlements');
const {upgradeInterestEmail} = require('../src/business/upgrade-email');

const SENTINEL = 'INTERNAL_PROVENANCE_BLOB';

test('canonical plans map every legacy alias and keep unknown tiers on free caps', () => {
  const expected = {
    starter: 'free', free: 'free',
    pro: 'business', professional: 'business', business: 'business',
    enterprise: 'group', group: 'group',
  };
  for (const [alias, id] of Object.entries(expected)) {
    assert.equal(entitlements.planId(alias), id, alias);
    assert.equal(entitlements.planId(alias.toUpperCase()), id, alias);
  }
  assert.deepEqual(entitlements.describe('starter'), {id: 'free', label: 'Free', venues: 1, photos: 10, paid: false});
  assert.deepEqual(entitlements.describe('professional'), {id: 'business', label: 'Business', venues: 1, photos: 50, paid: true});
  assert.deepEqual(entitlements.describe('enterprise'), {id: 'group', label: 'Hospitality Group', venues: 25, photos: 99, paid: true});
  assert.equal(entitlements.venueCap('group'), 25);
  assert.equal(entitlements.photoCap('free'), 10);
  assert.deepEqual(entitlements.describe('enterprise-please'), entitlements.describe(null));
  assert.equal(entitlements.CLAIM_TIER, 'starter');
  const sandbox = {window: {}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/frontend/js/sl-entitlements.js'), 'utf8'), sandbox);
  for (const tier of [...Object.keys(expected), 'nope', '']) {
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.SLEntitlements.describe(tier))), entitlements.describe(tier), tier);
  }
});

test('upgrade-interest email escapes every user-supplied field', () => {
  const mail = upgradeInterestEmail({
    email: 'owner@example.test',
    venueName: 'Cafe\r\nBcc: evil@example.test <script>alert(1)</script>',
    desiredTier: '"><img src=x onerror=alert(1)>',
    message: `Tom's <b>cafe</b> & "bar"`,
  });
  assert.equal(mail.to, 'info@scenelink.app');
  assert.doesNotMatch(mail.subject, /[\r\n]/);
  assert.doesNotMatch(mail.html, /<script|<img|<b>/);
  assert.match(mail.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(mail.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(mail.html, /Tom&#39;s &lt;b&gt;cafe&lt;\/b&gt; &amp; &quot;bar&quot;/);
  assert.match(mail.html, /mailto:owner@example\.test/);
});

test('friendly business paths are served by Express and Netlify', async () => {
  const serverSource = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  assert.match(serverSource, /require\('\.\/routes\/business-pages'\)/);
  const redirects = fs.readFileSync(path.join(__dirname, '../web/frontend/_redirects'), 'utf8');
  const lines = redirects.split('\n').filter(line => line.trim() && !line.trim().startsWith('#'));
  const catchAll = lines.findIndex(line => line.startsWith('/* '));
  for (const route of ['/for-business', '/business/login', '/pricing', '/claim']) {
    const found = lines.findIndex(line => line.startsWith(route + ' '));
    assert(found > -1 && found < catchAll, route);
    assert.match(lines[found], /\/business\.html\s+200$/);
  }
  const app = express();
  app.use(require('../src/routes/business-pages'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (const route of ['/for-business', '/business/login', '/pricing', '/claim']) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + route);
      const html = await response.text();
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get('content-type'), /html/);
      assert.match(html, /Claim Your Venue/);
      assert.match(html, /id="bzClaimTier"/);
    }
  } finally {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
  }
});

test('business claim, search, health, upgrade mail, and venue edits stay inside the hotfix rules', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY,
    slug text,
    name text,
    type text,
    neighborhood text,
    address text,
    description text,
    phone text,
    website text,
    reservation_url text,
    opentable_url text,
    resy_url text,
    cover_image_url text,
    image_url text,
    price_level int,
    price_label text,
    lat double precision,
    lng double precision,
    hours_display text,
    is_active boolean,
    is_claimed boolean,
    updated_at timestamptz,
    field_provenance jsonb,
    source text,
    duplicate_of uuid
  )`);
  const listingId = randomUUID();
  const literalId = randomUUID();
  const closedId = randomUUID();
  const neighborhoodId = randomUUID();
  const plainId = randomUUID();
  const provenanceId = randomUUID();
  await db.query(`INSERT INTO venues(id, slug, name, type, neighborhood, address, is_active, field_provenance, source, duplicate_of) VALUES
    ($1, 'owner-listing', 'Owner Listing', 'restaurant', 'Seaport', '1 Test St', true, '{}', 'curated', null),
    ($2, 'percent-cafe', '100%_Cafe', 'restaurant', 'Seaport', '2 Test St', true, '{}', 'curated', null),
    ($3, 'percent-closed', '100%_Cafe Closed', 'restaurant', 'Seaport', '3 Test St', false, '{}', 'curated', null),
    ($4, 'neighborhood-match', 'Neighborhood Match', 'bar', '100%_Cafe', '4 Test St', true, '{}', 'curated', null),
    ($5, 'percent-place', 'Percent Place', 'cafe', 'Back Bay', '5 Test St', true, '{}', 'curated', null),
    ($6, 'provenance-cafe', 'Provenance Cafe', 'restaurant', 'North End', '6 Test St', true, $7::jsonb, $8, $1)`,
    [listingId, literalId, closedId, neighborhoodId, plainId, provenanceId, JSON.stringify({note: SENTINEL}), SENTINEL]);

  const sent = [];
  let notify = () => {};
  function substitute(modulePath, exports) {
    const id = require.resolve(modulePath);
    const old = require.cache[id];
    require.cache[id] = {id, filename: id, loaded: true, exports};
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }
  substitute('../src/config/database', {query: db.query.bind(db), connect: async () => ({query: db.query.bind(db), release() {}})});
  substitute('../src/services/mailer', {
    CONTACT_FORWARD_TO: 'info@scenelink.app',
    isReady: () => true,
    passwordResetEmail: () => ({}),
    sendMail: async message => { sent.push(message); notify(); return {ok: true}; },
  });
  const routePath = require.resolve('../src/routes/business');
  delete require.cache[routePath];
  t.after(() => { delete require.cache[routePath]; });
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  t.after(() => { if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret; });

  const router = require('../src/routes/business');
  await router.initialize();
  await db.exec(`ALTER TABLE business_users ADD COLUMN auth_version int NOT NULL DEFAULT 0;
    CREATE TABLE business_auth_revocations(token_hash text PRIMARY KEY, business_user_id uuid, expires_at timestamptz);
    CREATE TABLE business_upgrade_interest (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_user_id uuid,
      email text NOT NULL,
      venue_name text,
      desired_tier text,
      message text,
      status text DEFAULT 'new',
      created_at timestamptz DEFAULT now()
    )`);
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/business', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://127.0.0.1:' + server.address().port;

  async function api(urlPath, method = 'GET', body, token, headers = {}) {
    const response = await fetch(base + urlPath, {
      method,
      headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {}), ...headers},
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    return {status: response.status, data};
  }

  for (const tier of ['enterprise', 'group', 'professional']) {
    const claim = await api('/api/business/claim', 'POST', {
      venue_name: 'Owner Listing',
      email: tier + '@example.test',
      password: 'fixture password',
      tier,
    });
    assert.equal(claim.status, 202, JSON.stringify(claim.data));
    assert.equal(claim.data.user.tier, 'starter');
    assert.equal(claim.data.user.plan, 'free');
    assert.equal(claim.data.user.entitlements.venues, 1);
    assert.equal(claim.data.user.entitlements.photos, 10);
    assert.equal(claim.data.user.entitlements.paid, false);
    const stored = await db.query('SELECT tier FROM business_users WHERE email=$1', [tier + '@example.test']);
    assert.equal(stored.rows[0].tier, 'starter');
  }

  const health = await api('/api/business/health');
  assert.deepEqual(health.data, {ok: true});
  assert.equal(health.status, 200);
  assert.equal(JSON.stringify(health.data).includes('accounts'), false);
  const accounts = await db.query('SELECT COUNT(*)::int AS n FROM business_users');
  assert.equal(accounts.rows[0].n, 3);
  assert.equal(JSON.stringify(health.data).includes(String(accounts.rows[0].n)), false);

  const literal = await api('/api/business/venues/search?q=' + encodeURIComponent('100%_C'));
  assert.equal(literal.status, 200);
  assert.deepEqual(literal.data.venues.map(row => row.slug).sort(), ['neighborhood-match', 'percent-cafe']);
  assert.equal(literal.data.venues.some(row => row.slug === 'percent-closed'), false);
  const wildcard = await api('/api/business/venues/search?q=' + encodeURIComponent('%_'));
  assert.deepEqual(wildcard.data.venues.map(row => row.slug).sort(), ['neighborhood-match', 'percent-cafe']);
  assert.equal(wildcard.data.venues.some(row => row.slug === 'percent-place'), false);
  const hidden = await api('/api/business/venues/search?q=Closed');
  assert.deepEqual(hidden.data.venues, []);
  const provenance = await api('/api/business/venues/search?q=Provenance');
  assert.equal(provenance.data.venues.length, 1);
  assert.equal(provenance.data.venues[0].name, 'Provenance Cafe');
  assert.equal(JSON.stringify(provenance.data).includes(SENTINEL), false);
  assert.equal(Object.hasOwn(provenance.data.venues[0], 'field_provenance'), false);
  assert.equal(Object.hasOwn(provenance.data.venues[0], 'source'), false);
  assert.equal(Object.hasOwn(provenance.data.venues[0], 'duplicate_of'), false);

  const mailed = new Promise(resolve => { notify = resolve; });
  const interest = await api('/api/business/upgrade-interest', 'POST', {
    email: 'owner@example.test',
    venue_name: 'Cafe\r\nBcc: evil@example.test <script>alert(1)</script>',
    desired_tier: '"><img src=x onerror=alert(1)>',
    message: `Tom's <b>cafe</b> & "bar"`,
  });
  assert.equal(interest.status, 200, JSON.stringify(interest.data));
  await mailed;
  assert.equal(sent[0].to, 'info@scenelink.app');
  assert.doesNotMatch(sent[0].html, /<script|<img|<b>/);
  assert.match(sent[0].html, /&lt;script/);
  assert.match(sent[0].html, /&amp;/);
  assert.match(sent[0].html, /&#39;/);
  assert.match(sent[0].html, /&quot;/);
  assert.doesNotMatch(sent[0].subject, /[\r\n]/);

  await db.query("UPDATE business_users SET status='active' WHERE email='enterprise@example.test'");
  const login = await api('/api/business/login', 'POST', {email: 'enterprise@example.test', password: 'fixture password'});
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const token = login.data.token;
  const venuePath = '/api/business/venue';

  const emptyName = await api(venuePath, 'PATCH', {name: '   ', expected_active_venue_id: listingId}, token);
  assert.equal(emptyName.status, 400);
  assert.equal((await db.query('SELECT name FROM venues WHERE id=$1', [listingId])).rows[0].name, 'Owner Listing');

  for (const [field, value] of [
    ['website', 'javascript:alert(1)'],
    ['instagram', 'javascript:alert(1)'],
    ['reservation_url', 'ftp://files.example.test/menu'],
    ['cover_image_url', 'data:text/html,hi'],
    ['image_url', 'https://user:pass@cdn.example.test/a.jpg'],
  ]) {
    const rejected = await api(venuePath, 'PATCH', {[field]: value, expected_active_venue_id: listingId}, token);
    assert.equal(rejected.status, 400, field + ' ' + JSON.stringify(rejected.data));
  }
  assert.equal((await db.query('SELECT website, reservation_url, cover_image_url, image_url FROM venues WHERE id=$1', [listingId])).rows[0].website, null);

  for (const [field, value] of [['price_level', 5], ['price_level', 'nope'], ['lat', 91], ['lng', 181], ['lat', -91]]) {
    const rejected = await api(venuePath, 'PATCH', {[field]: value, expected_active_venue_id: listingId}, token);
    assert.equal(rejected.status, 400, field + '=' + value);
  }

  const saved = await api(venuePath, 'PATCH', {
    name: 'Owner Listing Updated',
    description: '',
    website: '',
    reservation_url: 'https://reserve.example.test/owner',
    cover_image_url: 'http://cdn.example.test/photo.jpg',
    price_level: 3,
    lat: 42.35,
    lng: -71.06,
    instagram: 'https://instagram.com/ownerlisting',
    expected_active_venue_id: listingId,
  }, token);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const row = (await db.query('SELECT name, description, website, reservation_url, cover_image_url, price_level, lat, lng FROM venues WHERE id=$1', [listingId])).rows[0];
  assert.equal(row.name, 'Owner Listing Updated');
  assert.equal(row.description, null);
  assert.equal(row.website, null);
  assert.equal(row.reservation_url, 'https://reserve.example.test/owner');
  assert.equal(row.cover_image_url, 'http://cdn.example.test/photo.jpg');
  assert.equal(Number(row.price_level), 3);
  assert.equal(Number(row.lat), 42.35);
  assert.equal(Number(row.lng), -71.06);
  assert.equal(JSON.stringify(saved.data).includes('instagram.com'), false);

  const limiter = require('../src/middleware/rateLimits').businessSearchLimiter;
  limiter.resetKey('127.0.0.1');
  limiter.resetKey('::ffff:127.0.0.1');
  let blocked = null;
  for (let i = 0; i < 40; i++) {
    const response = await api('/api/business/venues/search?q=zz', 'GET', null, null, {'X-Nf-Client-Connection-Ip': '203.0.113.' + (i % 20)});
    if (response.status === 429) { blocked = response; break; }
    assert.equal(response.status, 200);
  }
  assert.equal(blocked && blocked.status, 429);
  assert.match(blocked.data.error, /venue searches/i);
  assert.equal(JSON.stringify(blocked.data).includes('203.0.113'), false);

  await db.exec('DROP TABLE venues CASCADE');
  const broken = await api('/api/business/venues/search?q=Cafe');
  assert.equal(broken.status, 429);
  limiter.resetKey('127.0.0.1');
  limiter.resetKey('::ffff:127.0.0.1');
  const leaked = await api('/api/business/venues/search?q=Cafe');
  assert.equal(leaked.status, 500);
  assert.deepEqual(leaked.data, {error: 'Venue search is unavailable'});
});
