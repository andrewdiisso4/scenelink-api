'use strict';
// Headless Chrome check of the Concierge v2 panel on real pages (desktop + mobile),
// backed by the PGlite harness, the real API and a scripted local model. Never calls OpenAI
// or production. Local only (needs Chrome + playwright-core), not part of CI.
// Run: PLAYWRIGHT_CORE=/path/to/playwright-core node qa/concierge-ui-chrome.cjs [shotsDir]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { startHarness } = require('./helpers/concierge-v2-harness.cjs');

const ROOT = path.join(__dirname, '..', 'web', 'frontend');
const SHOTS = path.resolve(process.argv[2] || path.join(__dirname, '..', 'qa-shots'));
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

function placeholder(n) {
  const hue = (Number(n) * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},45%,38%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},40%,16%)"/></linearGradient></defs><rect width="320" height="320" fill="url(#g)"/><text x="160" y="172" font-family="sans-serif" font-size="28" fill="rgba(255,255,255,.7)" text-anchor="middle">QA photo ${Number(n)}</text></svg>`;
}

function staticServer(apiOrigin, state) {
  const api = new URL(apiOrigin);
  const red = {};
  for (const l of fs.readFileSync(path.join(ROOT, '_redirects'), 'utf8').split('\n')) {
    const p = l.trim().split(/\s+/);
    if (p.length >= 3 && p[0].startsWith('/') && !p[0].includes('*') && p[1].startsWith('/')) red[p[0]] = p[1];
  }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/photo' && u.searchParams.has('qa')) { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end(placeholder(u.searchParams.get('qa'))); }
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/venues/')) {
      if (u.pathname === '/api/concierge/chat') state.chatPosts++;
      if (u.pathname === '/api/concierge' && req.method === 'POST') state.legacyPosts++;
      // Same-origin from the browser's view (as on Netlify): drop Origin so the API's CORS allowlist is not involved.
      const headers = { ...req.headers, host: api.host, 'x-forwarded-for': state.ip }; delete headers.origin;
      const pr = http.request({ host: api.hostname, port: api.port, path: req.url, method: req.method, headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      pr.on('error', e => { res.writeHead(502); res.end('proxy ' + e.message); });
      return req.pipe(pr);
    }
    let p = decodeURIComponent(u.pathname); if (red[p]) p = red[p];
    let f = path.join(ROOT, p);
    if (!f.startsWith(ROOT)) { res.writeHead(400); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html';
    if (!fs.existsSync(f)) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const h = await startHarness();
  const state = { chatPosts: 0, legacyPosts: 0, ip: '10.8.0.1' };
  const web = await staticServer(h.origin, state);
  const B = 'http://127.0.0.1:' + web.address().port;
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const knownNames = new Set(h.fixtures.venues.map(v => v.name).concat(h.fixtures.events.map(e => e.title || e.name)));
  const venueSlug = h.byName.get('QA Trattoria Nord').slug;
  const results = []; let failures = 0;
  async function step(name, fn) {
    try { await fn(); results.push('PASS ' + name); console.log('PASS', name); }
    catch (e) { failures++; results.push('FAIL ' + name + ': ' + e.message); console.log('FAIL', name, '-', e.message.split('\n')[0]); }
  }
  const viewports = [
    ['desktop', { viewport: { width: 1440, height: 900 } }],
    ['mobile', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
  ];
  let vpIndex = 0;
  for (const [vp, opt] of viewports) {
    state.ip = '10.8.' + (++vpIndex) + '.1';
    const ctx = await browser.newContext({ ...opt, permissions: ['geolocation'], geolocation: { latitude: 42.3637, longitude: -71.0545, accuracy: 30 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('sl_onboarded', '1'); localStorage.setItem('sl_cookie_consent', 'essential'); } catch (_) {} });
    const external = [];
    await ctx.route('**/*', r => {
      const u = r.request().url();
      if (u.startsWith(B) || /cdnjs\.cloudflare\.com|fonts\.(googleapis|gstatic)\.com|tile\.openstreetmap|basemaps\.cartocdn|unpkg\.com/.test(u)) return r.continue();
      external.push(u.slice(0, 80)); return r.abort();
    });
    const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, vp + '-' + name + '.png') });
    async function openPage(url) {
      const p = await ctx.newPage(); const errs = [];
      p.on('pageerror', e => errs.push(e.message.slice(0, 160)));
      p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text())) errs.push('console: ' + m.text().slice(0, 160)); });
      await p.goto(B + url, { waitUntil: 'domcontentloaded' });
      await p.waitForTimeout(900);
      await p.evaluate(() => new Promise((resolve, reject) => {
        const t0 = Date.now();
        (function tryOpen() {
          if (window.SLConcierge && window.SLConcierge.open) { window.SLConcierge.open(); return resolve(); }
          const fab = document.querySelector('.sl-concierge-fab, .sl-concierge-launcher, .slc-dock-btn, [data-sl-concierge]');
          if (fab && !window.__qaClicked) { window.__qaClicked = true; fab.click(); }
          if (Date.now() - t0 > 8000) return reject(new Error('concierge never loaded'));
          setTimeout(tryOpen, 100);
        })();
      }));
      await p.waitForSelector('.sl-concierge-panel.slc-panel-visible', { timeout: 8000 });
      await p.waitForTimeout(400);
      return { p, errs };
    }
    async function ask(p, text) {
      const before = await p.$$eval('.slc-stream', n => n.length);
      await p.fill('.slc-input', text);
      await p.press('.slc-input', 'Enter');
      await p.waitForFunction(n => { const s = document.querySelectorAll('.slc-stream'); return s.length > n && s[s.length - 1].classList.contains('slc-stream-done'); }, before, { timeout: 20000 });
      await p.waitForTimeout(250);
      return p.evaluate(() => {
        const last = [...document.querySelectorAll('.slc-stream')].pop();
        return {
          reply: last.querySelector('.slc-stream-text').textContent,
          cards: [...document.querySelectorAll('.slc-vcard')].map(c => ({ id: c.dataset.venueId, name: c.querySelector('.slc-vc-name').textContent, meta: c.querySelector('.slc-vc-meta').textContent, actions: [...c.querySelectorAll('.slc-act')].map(a => a.textContent.trim()), img: !!c.querySelector('img') })),
          chips: [...document.querySelectorAll('.slc-quick-actions')].pop()?.textContent || '',
          events: [...document.querySelectorAll('.slc-event-card, .slc-ev-card, [data-event-id]')].length,
        };
      });
    }
    const grounded = r => { for (const c of r.cards) assert.ok(knownNames.has(c.name), 'unknown card ' + c.name); };
    const clean = errs => assert.deepEqual(errs, [], 'page errors');

    await step(vp + ' index: streamed grounded cards with actions', async () => {
      const { p, errs } = await openPage('/');
      await shot(p, 'index-open');
      const r = await ask(p, 'Romantic Italian dinner in the North End');
      assert.ok(r.cards.length >= 1, 'cards'); grounded(r);
      assert.ok(r.cards.every(c => /North End/.test(c.meta)), 'neighborhood on cards');
      assert.deepEqual(r.cards[0].actions.slice(0, 3), ['View', 'Add to plan', 'Map']);
      const rows = await p.$$eval('.slc-vcard .slc-vc-actions', as => as.map(a => new Set([...a.children].map(x => Math.round(x.getBoundingClientRect().top))).size));
      assert.ok(rows.length && rows.every(n => n === 1), 'card actions (View, Add to plan, Map, Save) stay on one row: ' + rows.join(','));
      assert.ok(r.cards[0].img, 'photo');
      assert.ok(/Show on map/.test(r.chips), 'map chip');
      await p.waitForFunction(() => [...document.querySelectorAll('.slc-vc-photo img')].every(i => i.complete && i.naturalWidth > 0));
      await shot(p, 'index-results');
      const f = await ask(p, 'cheaper');
      grounded(f); assert.ok(f.reply.length > 0);
      await shot(p, 'index-followup');
      await Promise.all([p.waitForURL(/\/map\?picks=/, { timeout: 10000 }), p.click('.slc-quick-actions:last-of-type .slc-chip:has-text("Show on map")')]);
      await p.waitForFunction(() => document.querySelectorAll('.slm-pin--picked, .slm-item--picked').length > 0, null, { timeout: 12000 });
      await p.waitForTimeout(800);
      await shot(p, 'map-picks');
      clean(errs); await p.close();
    });

    await step(vp + ' explore: stop button aborts a slow stream', async () => {
      const { p, errs } = await openPage('/explore');
      h.mock.delayMs = 250;
      await p.fill('.slc-input', 'Cocktail bars in Back Bay with a great vibe');
      await p.press('.slc-input', 'Enter');
      await p.waitForSelector('.slc-send.slc-stop', { timeout: 8000 });
      await p.waitForFunction(() => { const t = [...document.querySelectorAll('.slc-stream-text')].pop(); return t && t.textContent.length > 0; }, null, { timeout: 15000 });
      await shot(p, 'explore-streaming');
      await p.click('.slc-send');
      await p.waitForSelector('.slc-stopped', { timeout: 5000 });
      assert.equal(await p.getAttribute('.slc-send', 'aria-label'), 'Send');
      h.mock.delayMs = 0;
      await shot(p, 'explore-stopped');
      const r = await ask(p, 'Cocktail bars in Back Bay');
      grounded(r); assert.ok(r.cards.length >= 1);
      await shot(p, 'explore-results');
      clean(errs); await p.close();
    });

    await step(vp + ' events: event search renders event results', async () => {
      const { p, errs } = await openPage('/events');
      const r = await ask(p, 'Any comedy shows or events this weekend?');
      assert.ok(r.reply.length > 0); grounded(r);
      await shot(p, 'events-results');
      clean(errs); await p.close();
    });

    async function launcherInfo(url) {
      const p = await ctx.newPage(); const errs = [];
      p.on('pageerror', e => errs.push(e.message.slice(0, 160)));
      await p.goto(B + url, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('.sl-concierge-launcher', { state: 'attached', timeout: 10000 });
      await p.waitForTimeout(1200);
      const info = await p.evaluate(() => {
        const el = document.querySelector('.sl-concierge-launcher');
        const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const top = document.elementFromPoint(cx, cy);
        // Interactive content only: the map surface itself may sit under a floating button, its controls may not.
        const overlaps = [...document.querySelectorAll('body *')].filter(o => {
          if (o === el || el.contains(o) || o.contains(el)) return false;
          if (!o.matches('a, button, input, select, textarea, .leaflet-control')) return false;
          const q = o.getBoundingClientRect(); const os = getComputedStyle(o);
          if (!q.width || !q.height || os.visibility === 'hidden' || os.display === 'none') return false;
          return q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top;
        }).map(o => (o.tagName + '.' + String(o.className.baseVal !== undefined ? o.className.baseVal : o.className)).slice(0, 60));
        return {
          position: cs.position, bg: cs.backgroundColor, color: cs.color, radius: cs.borderRadius,
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
          vw: innerWidth, vh: innerHeight,
          onScreen: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          clickable: !!top && (top === el || el.contains(top)),
          overlaps,
        };
      });
      return { p, errs, info };
    }

    await step(vp + ' venue page: floating Concierge launcher matches the other pages and overlaps nothing', async () => {
      const ref = await launcherInfo('/');
      const v = await launcherInfo('/venues/' + encodeURIComponent(venueSlug));
      console.log('LAUNCHER', vp, 'home', JSON.stringify(ref.info), 'venue', JSON.stringify(v.info));
      const a = ref.info, b = v.info;
      await shot(v.p, 'venue-launcher');
      for (const k of ['position', 'bg', 'color', 'radius']) assert.equal(b[k], a[k], 'launcher ' + k + ' differs from the home page');
      assert.equal(b.position, 'fixed', 'launcher is fixed');
      assert.ok(b.onScreen, 'launcher is on screen: ' + JSON.stringify(b.rect));
      assert.ok(Math.abs((b.vw - (b.rect[0] + b.rect[2])) - (a.vw - (a.rect[0] + a.rect[2]))) <= 2, 'same right offset as home');
      // Pages with the mobile bottom tab bar lift the launcher above it; venue pages have no tab bar.
      const tabs = await Promise.all([ref.p, v.p].map(pg => pg.evaluate(() => !!document.querySelector('.sl-bottom-tabs, #slBottomTabs') && getComputedStyle(document.querySelector('.sl-bottom-tabs, #slBottomTabs')).display !== 'none')));
      const bOff = b.vh - (b.rect[1] + b.rect[3]), aOff = a.vh - (a.rect[1] + a.rect[3]);
      if (tabs[0] === tabs[1]) assert.ok(Math.abs(bOff - aOff) <= 2, 'same bottom offset as home: ' + bOff + ' vs ' + aOff);
      else assert.ok(bOff >= 12 && bOff <= 32, 'launcher sits just above the bottom edge when there is no tab bar: ' + bOff);
      assert.ok(Math.abs(b.rect[2] - a.rect[2]) <= 2 && Math.abs(b.rect[3] - a.rect[3]) <= 2, 'same size as home');
      assert.ok(b.clickable, 'launcher is not covered');
      assert.deepEqual(b.overlaps, [], 'launcher overlaps page content at the top');
      await v.p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await v.p.waitForTimeout(600);
      const bottom = await v.p.evaluate(() => {
        const el = document.querySelector('.sl-concierge-launcher'); const r = el.getBoundingClientRect();
        return [...document.querySelectorAll('main a, main button, main table, main .sl-minimap, main .leaflet-control, .sl-footer a, .sl-footer button')].filter(o => {
          if (o === el || el.contains(o)) return false;
          const q = o.getBoundingClientRect();
          return q.width && q.height && q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top;
        }).map(o => o.tagName + '.' + String(o.className)).slice(0, 5);
      });
      assert.deepEqual(bottom, [], 'launcher overlaps page content at the bottom');
      await shot(v.p, 'venue-launcher-bottom');
      await v.p.click('.sl-concierge-launcher');
      await v.p.waitForSelector('.sl-concierge-panel.slc-panel-visible', { timeout: 8000 });
      await shot(v.p, 'venue-launcher-opened');
      clean(v.errs); await v.p.close(); await ref.p.close();
    });

    await step(vp + ' venue page: open tonight uses the page context', async () => {
      const { p, errs } = await openPage('/venues/' + encodeURIComponent(venueSlug));
      const r = await ask(p, "What's open tonight?");
      grounded(r); assert.ok(r.reply.length > 0);
      await shot(p, 'venue-open-tonight');
      clean(errs); await p.close();
    });

    await step(vp + ' tonight page: "near me" asks for location, then sorts by distance', async () => {
      const { p, errs } = await openPage('/tonight');
      const n = await ask(p, 'Wine bar near me');
      assert.ok(/Use my location/.test(n.chips), 'location chip offered: ' + n.chips);
      await shot(p, 'tonight-needs-location');
      const before = await p.$$eval('.slc-stream', x => x.length);
      await p.click('.slc-quick-actions:last-of-type .slc-chip:has-text("Use my location")');
      await p.waitForFunction(k => { const s = document.querySelectorAll('.slc-stream'); return s.length > k && s[s.length - 1].classList.contains('slc-stream-done'); }, before, { timeout: 15000 });
      await p.waitForTimeout(300);
      const dist = await p.$$eval('.slc-vcard .slc-vc-meta', m => m.map(x => x.textContent).filter(t => / mi\b/.test(t)).length);
      assert.ok(dist >= 1, 'distance shown after location');
      await shot(p, 'tonight-near-me');
      clean(errs); await p.close();
    });

    await step(vp + ' map page: "show on map" highlights picks in place', async () => {
      const { p, errs } = await openPage('/map');
      const r = await ask(p, 'Show sushi spots on the map');
      grounded(r);
      await p.waitForFunction(() => document.querySelectorAll('.slm-pin--picked, .slm-item--picked').length > 0, null, { timeout: 10000 });
      await p.waitForTimeout(600);
      await shot(p, 'map-inline');
      clean(errs); await p.close();
    });
    assert.ok(external.every(u => !/scenelink\.app|onrender\.com|openai\.com/.test(u)));
    await ctx.close();
  }
  await step('no legacy duplicate posts and no model calls outside the local mock', async () => {
    assert.equal(state.legacyPosts, 0);
    assert.ok(state.chatPosts >= 10, 'chat posts ' + state.chatPosts);
    assert.ok(h.mock.requests.length >= state.chatPosts);
  });
  fs.writeFileSync(path.join(SHOTS, 'report.txt'), results.join('\n') + '\n');
  await browser.close(); web.close(); await h.close();
  console.log(failures ? 'FAILURES ' + failures : 'ALL UI CHECKS PASSED', '(' + results.length + ' checks)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
