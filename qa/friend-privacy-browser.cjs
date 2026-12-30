'use strict';
// Two real browser contexts against the isolated acceptance host.
// Fictional fixtures only. Never targets production.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { Pool } = require('pg');

const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const playwright = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence/friend-privacy');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const MEMBER = { id: 'b532045e-1a5f-4d78-950a-4daa0c801002', email: 'qa.member@example.invalid', username: 'qa_member' };
const ADMIN = { id: 'b532045e-1a5f-4d78-950a-4daa0c801001', email: 'qa.admin@example.invalid', username: 'qa_admin' };
const VENUE = 'b532045e-1a5f-4d78-950a-4daa0c802001';

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function waitUntil(fn, label, timeoutMs = 8000) {
  for (let i = 0; i < Math.ceil(timeoutMs / 50); i++) {
    if (await fn()) return;
    await delay(50);
  }
  throw Error('Timed out: ' + label);
}

(async () => {
  const database = new URL(process.env.TEST_DATABASE_URL || '');
  assert.equal(database.hostname, '127.0.0.1');
  assert.match(database.pathname, /^\/scenelink_release_qa_20261123/);
  const pool = new Pool({ connectionString: database.href });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n, 0);

  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const accessSecret = crypto.randomBytes(32).toString('hex');
  const password = crypto.randomBytes(24).toString('base64url');
  const env = {
    ...process.env, NODE_ENV: 'test', DATABASE_URL: database.href, PORT: String(port),
    ACCEPTANCE_MODE: 'isolated-synthetic', ACCEPTANCE_ENVIRONMENT_ID: 'scenelink-release-qa-20261123',
    ACCEPTANCE_DB_NAME: database.pathname.slice(1), ACCEPTANCE_DB_HOST: '127.0.0.1', ACCEPTANCE_PUBLIC_ORIGIN: origin,
    ACCEPTANCE_ACCESS_SECRET: accessSecret, ACCEPTANCE_FIXTURE_PASSWORD: password,
    JWT_SECRET: crypto.randomBytes(48).toString('hex'), RENDER_GIT_COMMIT: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  };
  for (const key of Object.keys(env)) if (/^(SMTP_|OPENAI_|GOOGLE_|APPLE_|APNS_|FCM_|CLOUDINARY_|SENTRY_|TICKETMASTER_|RESEND_)/.test(key) || key === 'ADMIN_SECRET') delete env[key];

  const app = spawn(process.execPath, ['qa/acceptance/start.cjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let appLog = '';
  for (const stream of [app.stdout, app.stderr]) stream.on('data', b => { appLog = (appLog + b.toString()).slice(-8000); });
  await waitUntil(async () => {
    if (app.exitCode !== null) throw Error('Isolated app exited: ' + appLog);
    try { return (await fetch(origin + '/__acceptance/health')).ok; } catch { return false; }
  }, 'isolated health', 40000);

  fs.mkdirSync(OUT, { recursive: true });
  const browserName = process.env.SCENELINK_BROWSER || 'chromium';
  const browser = await playwright[browserName].launch({ headless: true, args: browserName === 'chromium' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const errors = [];
  const steps = [];

  async function context(viewport = { width: 1280, height: 900 }) {
    const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      return route.abort('blockedbyclient');
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(origin + '/profile.html');
    await p.locator('#access-secret').fill(accessSecret);
    await p.getByRole('button', { name: 'Unlock test environment' }).click();
    await p.waitForFunction(() => !!window.SLAuthUI, null, { timeout: 20000 });
    return { ctx, p };
  }
  async function login(p, email) {
    await p.evaluate(() => window.SLAuthUI.open('login'));
    await p.locator('.sl-auth-overlay.open').waitFor();
    await p.locator('#slLoginEmail').fill(email);
    await p.locator('#slLoginPassword').fill(password);
    await p.locator('#slLoginForm .sl-auth-submit').click();
    await p.waitForFunction(() => window.SLAuth?.isAuthed() === true);
    await p.locator('#slSocialProfile .slsp-hero h1').waitFor();
  }
  async function api(page, method, route, body) {
    return page.evaluate(async ({ method, route, body }) => {
      const token = window.SLAuth.token();
      const response = await fetch('/api' + route, {
        method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    }, { method, route, body });
  }
  async function shot(p, name) {
    await p.screenshot({ path: path.join(OUT, name + '.png'), fullPage: false, animations: 'disabled' });
  }

  const a = await context();
  const b = await context();
  try {
    await login(a.p, MEMBER.email);
    await login(b.p, ADMIN.email);
    steps.push('signed in two separate accounts');

    await a.p.locator('#slspTabFriends').click();
    await a.p.locator('#slspSearchInput').fill(ADMIN.username);
    await a.p.locator('#slspSearchForm [type=submit]').click();
    await a.p.locator('#slspSearchResults .slsp-person').waitFor();
    await a.p.locator('#slspSearchResults [data-action=request]').click();
    await waitUntil(async () => (await pool.query("SELECT 1 FROM friendships WHERE status='pending' AND requester_id=$1", [MEMBER.id])).rows.length === 1, 'pending request');
    await b.p.reload();
    await b.p.locator('#slSocialProfile .slsp-hero h1').waitFor();
    await b.p.locator('#slspTabFriends').click();
    await b.p.locator('#slspRequests [data-action=accept]').waitFor();
    await b.p.locator('#slspRequests [data-action=accept]').click();
    await waitUntil(async () => (await pool.query("SELECT 1 FROM friendships WHERE status='accepted' AND user_a_id=LEAST($1::uuid,$2::uuid)", [MEMBER.id, ADMIN.id])).rows.length === 1, 'accepted friendship');
    await a.p.reload();
    await a.p.locator('#slSocialProfile').waitFor();
    if (await a.p.locator('#slspTabFriends').isVisible()) await a.p.locator('#slspTabFriends').click();
    await a.p.getByText('QA Admin').first().waitFor();
    const friendsA = await api(a.p, 'GET', '/friends');
    const friendsB = await api(b.p, 'GET', '/friends');
    assert.equal(friendsA.data.friends.some(row => row.id === ADMIN.id), true);
    assert.equal(friendsB.data.friends.some(row => row.id === MEMBER.id), true);
    steps.push('search, request, accept, reload, both sides friends');

    const convo = await api(a.p, 'POST', '/conversations', { user_id: ADMIN.id });
    assert.equal(convo.status < 300, true, JSON.stringify(convo));
    const cid = convo.data.conversation?.id || convo.data.id;
    const sent = await api(a.p, 'POST', '/conversations/' + cid + '/messages', { body: 'See you in the South End.' });
    assert.equal(sent.status < 300, true, JSON.stringify(sent));
    const inbox = await api(b.p, 'GET', '/conversations');
    assert.equal((inbox.data.conversations || []).some(row => row.id === cid), true);
    steps.push('direct message delivered');

    const post = await api(a.p, 'POST', '/posts', { body: 'Harbor Table was excellent tonight.', audience: 'public' });
    assert.equal(post.status, 201, JSON.stringify(post));
    const postId = post.data.post.id;
    await api(b.p, 'POST', '/posts/' + postId + '/comments', { body: 'Saving this for Friday.' });
    await api(a.p, 'POST', '/reviews', { venue_id: VENUE, rating: 5, content: 'A real member review from the isolated test.' });

    const plan = await api(a.p, 'POST', '/rooms', { name: 'Friday fictional plan' });
    assert.equal(plan.status < 300, true, JSON.stringify(plan));
    const roomId = plan.data.room?.id || plan.data.id;
    if (roomId) {
      await api(a.p, 'POST', '/rooms/' + roomId + '/invitations', { user_id: ADMIN.id });
    }
    steps.push('created post, comment, review, and plan invite');

    await a.p.goto(origin + '/profile?u=' + ADMIN.id);
    await a.p.locator('#slSocialProfile [data-action=block]').waitFor();
    a.p.on('dialog', dialog => dialog.accept());
    await a.p.locator('#slSocialProfile [data-action=block]').click();
    await waitUntil(async () => (await pool.query('SELECT 1 FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2', [MEMBER.id, ADMIN.id])).rows.length === 1, 'block persisted');
    await a.p.reload();
    await b.p.reload();

    const searchA = await api(a.p, 'GET', '/users/search?q=' + ADMIN.username);
    const searchB = await api(b.p, 'GET', '/users/search?q=' + MEMBER.username);
    assert.equal((searchA.data.results || []).some(row => row.id === ADMIN.id), false, 'blocker search hides blocked member');
    assert.equal((searchB.data.results || []).some(row => row.id === MEMBER.id), false, 'blocked search hides blocker');
    assert.equal((await api(a.p, 'GET', '/users/' + ADMIN.id)).status, 404);
    assert.equal((await api(b.p, 'GET', '/users/' + MEMBER.id)).status, 404);
    assert.equal((await api(a.p, 'GET', '/friends')).data.friends.some(row => row.id === ADMIN.id), false);
    assert.equal((await api(b.p, 'GET', '/friends')).data.friends.some(row => row.id === MEMBER.id), false);
    const feedB = await api(b.p, 'GET', '/posts/feed');
    assert.equal((feedB.data.items || feedB.data.posts || []).some(item => item.id === postId), false, 'blocked feed hides posts');
    const commentsB = await api(b.p, 'GET', '/posts/' + postId + '/comments');
    assert.equal(commentsB.status === 404 || (commentsB.data.comments || []).length === 0, true);
    const reviewsA = await api(a.p, 'GET', '/reviews?venue_id=' + VENUE);
    const reviewsB = await api(b.p, 'GET', '/reviews?venue_id=' + VENUE);
    assert.equal((reviewsA.data.reviews || []).some(row => row.user_id === MEMBER.id), true, 'author still sees own review');
    assert.equal((reviewsB.data.reviews || []).some(row => row.user_id === MEMBER.id), false, 'blocked viewer cannot see review');
    const notesA = await api(a.p, 'GET', '/notifications');
    const notesB = await api(b.p, 'GET', '/notifications');
    assert.equal((notesA.data.notifications || []).some(row => row.actor_id === ADMIN.id), false);
    assert.equal((notesB.data.notifications || []).some(row => row.actor_id === MEMBER.id), false);
    const dm = await api(a.p, 'POST', '/conversations/' + cid + '/messages', { body: 'This should not send.' });
    assert.equal(dm.status >= 400, true, 'blocked DM must fail');
    if (roomId) {
      const roomB = await api(b.p, 'GET', '/rooms/' + roomId);
      assert.equal(roomB.status === 404 || !(roomB.data.room?.members || roomB.data.members || []).some(m => m.id === MEMBER.id), true);
    }
    steps.push('block hides search, profiles, friends, feed, comments, reviews, notifications, DMs, plans');

    await a.p.goto(origin + '/profile#settings');
    await a.p.locator('#slspBlocked [data-action=unblock]').waitFor();
    await shot(a.p, browserName + '-blocked-settings');
    await a.p.setViewportSize({ width: 390, height: 844 });
    await shot(a.p, browserName + '-blocked-settings-mobile');
    await a.p.setViewportSize({ width: 768, height: 1024 });
    await shot(a.p, browserName + '-blocked-settings-tablet');

    await api(a.p, 'DELETE', '/users/' + ADMIN.id + '/block');
    await a.p.reload();
    await b.p.reload();
    assert.equal((await api(a.p, 'GET', '/users/' + ADMIN.id)).status, 200);
    assert.equal((await api(a.p, 'GET', '/friends')).data.friends.some(row => row.id === ADMIN.id), false, 'unblock does not restore friendship');
    const again = await api(a.p, 'POST', '/friends/request', { user_id: ADMIN.id });
    assert.equal(again.status < 300, true, JSON.stringify(again));
    steps.push('unblock restores profile visibility without silently restoring friendship');

    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(OUT, browserName + '-receipt.json'), JSON.stringify({ browser: browserName, steps, errors }, null, 2) + '\n');
    console.log('[friend-privacy] ' + steps.length + ' stages passed in ' + browserName);
  } catch (error) {
    try { await a.p.screenshot({ path: path.join(OUT, browserName + '-failure.png'), fullPage: true }); } catch (_) {}
    console.error('[friend-privacy] FAILED: ' + error.stack);
    process.exitCode = 1;
  } finally {
    await browser.close();
    if (app.exitCode === null) { app.kill('SIGTERM'); await Promise.race([new Promise(resolve => app.once('exit', resolve)), delay(5000)]); if (app.exitCode === null) app.kill('SIGKILL'); }
    await pool.end();
  }
})().catch(error => { console.error(error); process.exit(1); });
