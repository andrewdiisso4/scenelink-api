'use strict';
// Mobile admin portal at 390x844: overview counts, taps, refresh, drawer, timeout state, concierge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

let chromium = null;
try { ({ chromium } = require('playwright-core')); } catch (_) { chromium = null; }
const chrome = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].find(p => fs.existsSync(p));
const root = path.resolve(__dirname, '../web/frontend');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

function startServer(state) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store' }); res.end(body); };
    if (url.pathname.startsWith('/api/')) {
      state.calls.push(req.method + ' ' + url.pathname);
      if (url.pathname === '/api/auth/me' || url.pathname === '/api/auth/refresh') return send(200, JSON.stringify({ user: { id: 'admin-1', username: 'admin', role: 'admin', email: 'admin@example.invalid' } }));
      if (url.pathname === '/api/admin/venues/summary') return send(200, JSON.stringify({ total: 7073 }));
      if (url.pathname === '/api/admin/stats') return send(200, JSON.stringify({ users: { total: 125, this_week: 2, today: 0 }, venues: { total: 7073, active: 6980, featured: 41, trending: 73 }, plans: 11, checkins: 12, reviews: 0, favorites: 25 }));
      if (url.pathname === '/api/admin/data-quality') {
        const delay = state.qualityDelay || 0;
        return setTimeout(() => {
          if (res.writableEnded || req.destroyed) return;
          send(200, JSON.stringify({ total: 7073, visible: 6400, hidden: 12, inactive: 93, duplicates: 0, no_photo_visible: 100, missing_website_visible: 50, photo_sources_visible: [{ source: 'stored_or_none', n: 4000 }, { source: 'venue_website', n: 2400 }] }));
        }, delay);
      }
      if (url.pathname === '/api/admin/contacts') return send(200, JSON.stringify({ total: 0, contacts: [] }));
      if (url.pathname === '/api/admin/venues/list') return send(200, JSON.stringify({ venues: [], total: 0 }));
      if (url.pathname.startsWith('/api/admin/')) return send(200, JSON.stringify({ items: [], notes: [], claims: [], imports: [], titles: [], users: [], total: 0 }));
      return send(200, JSON.stringify({}));
    }
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/admin') pathname = '/admin.html';
    const file = path.normalize(path.join(root, pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, 'missing', 'text/plain');
    send(200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, origin: 'http://127.0.0.1:' + server.address().port })));
}

test('iPhone admin overview loads counts, navigates, refreshes, and hides the broken concierge button', { skip: !chromium || !chrome }, async () => {
  const state = { calls: [], qualityDelay: 0 };
  const { server, origin } = await startServer(state);
  const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.addInitScript(() => { localStorage.setItem('sl_jwt_token', 'test-admin-token'); });
    await page.goto(origin + '/admin', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('stat-visible') && document.getElementById('stat-visible').textContent.includes('6,400'), null, { timeout: 15000 });
    assert.equal((await page.textContent('#stat-hidden')).trim(), '12');
    assert.equal((await page.textContent('#stat-no-photo')).trim(), '100');
    assert.equal((await page.textContent('#stat-no-web')).trim(), '50');
    assert.match(await page.textContent('#sourcesTbody'), /Venue website/);
    assert.equal(await page.locator('.sl-concierge-fab').count(), 0);

    const refreshBox = await page.locator('#refreshBtn').boundingBox();
    const menuBox = await page.locator('.mobile-menu-btn').boundingBox();
    assert.ok(Math.abs(refreshBox.y - menuBox.y) < 20, 'Refresh stays on the mobile toolbar row');
    const view = await page.locator('#apViewSiteMobile').boundingBox();
    const brand = await page.locator('.ap-brand--compact').boundingBox();
    assert.ok(view.x >= brand.x + brand.width - 1, 'View site does not overlap the admin mark');
    assert.ok(refreshBox.x >= view.x + view.width - 1, 'Refresh does not overlap View site');

    await page.tap('.mobile-menu-btn');
    await page.waitForFunction(() => document.getElementById('adminSidebar').classList.contains('open'));
    await page.tap('.sidebar-nav a[data-section="venues"]');
    await page.waitForFunction(() => document.getElementById('pageTitle').textContent.trim() === 'Venues');
    assert.equal(await page.evaluate(() => document.getElementById('adminSidebar').classList.contains('open')), false);

    await page.evaluate(() => window.SLAdminPortal.goto('overview'));
    for (const [goto, title] of [['csv-import', 'CSV Import'], ['moderation', 'Moderation'], ['claims', 'Venue Claims'], ['data-quality', 'Data Quality'], ['notes', 'Shift Notes']]) {
      await page.evaluate(() => window.SLAdminPortal.goto('overview'));
      const button = page.locator('[data-goto="' + goto + '"]');
      await button.scrollIntoViewIfNeeded();
      await button.tap();
      await page.waitForFunction(t => document.getElementById('pageTitle').textContent.trim() === t, title);
    }

    await page.evaluate(() => { window.SLAdminPortal.goto('overview'); window.scrollTo(0, 0); });
    await page.waitForFunction(() => document.getElementById('pageTitle').textContent.trim() === 'Overview');
    const before = state.calls.filter(c => c.includes('/admin/data-quality')).length;
    await page.locator('#refreshBtn').scrollIntoViewIfNeeded();
    await page.tap('#refreshBtn');
    await page.waitForTimeout(800);
    const after = state.calls.filter(c => c.includes('/admin/data-quality')).length;
    assert.ok(after > before, 'Refresh reloads overview data');

    state.qualityDelay = 20000;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /timed out/.test(document.getElementById('sourcesTbody').textContent), null, { timeout: 20000 });
    assert.equal((await page.textContent('#stat-visible')).trim(), '—');
    assert.match(await page.textContent('#stat-visible + .stat-sub, #statsGrid .stat-card:nth-child(2) .stat-sub'), /Unavailable/);
    assert.equal(await page.locator('#overviewRetryBtn').count(), 1);
    const toastPe = await page.evaluate(() => { const t = document.querySelector('#toastStack .toast'); return t ? getComputedStyle(t).pointerEvents : 'missing'; });
    assert.equal(toastPe, 'none');
    await page.locator('[data-goto="moderation"]').scrollIntoViewIfNeeded();
    await page.tap('[data-goto="moderation"]');
    await page.waitForFunction(() => document.getElementById('pageTitle').textContent.trim() === 'Moderation');
  } finally {
    await browser.close();
    server.close();
  }
});
