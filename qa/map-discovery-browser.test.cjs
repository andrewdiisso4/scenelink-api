'use strict';
// Browser coverage for map neighborhood discovery and the venue ↔ map return.
// Desktop 1440×900 and mobile 390×844. Skips when Chrome or playwright-core is absent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const {renderVenuePage} = require('../src/services/venue-html');

let chromium = null;
try { ({chromium} = require('playwright-core')); } catch (_) { chromium = null; }

const root = path.resolve(__dirname, '../web/frontend');
const chrome = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/chrome'].find(p => fs.existsSync(p));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.map': 'application/json'};

const NEIGHBORHOODS = [
  {slug: 'south-end', name: 'South End', is_featured: true, sort_order: 1, aliases: ['Southie'], has_page: true, center: {lat: 42.341, lng: -71.071}, bbox: {sw_lat: 42.33, sw_lng: -71.08, ne_lat: 42.35, ne_lng: -71.06}, counts: {venues: 44}},
  {slug: 'back-bay', name: 'Back Bay', is_featured: true, sort_order: 2, aliases: [], has_page: true, center: {lat: 42.35, lng: -71.08}, bbox: {sw_lat: 42.34, sw_lng: -71.09, ne_lat: 42.36, ne_lng: -71.07}, counts: {venues: 12}},
  {slug: 'empty-lot', name: 'Empty Lot', is_featured: true, sort_order: 3, aliases: [], has_page: false, center: {lat: 42.30, lng: -71.05}, bbox: {sw_lat: 42.29, sw_lng: -71.06, ne_lat: 42.31, ne_lng: -71.04}, counts: {venues: 0}},
];
function detail(slug) {
  const n = NEIGHBORHOODS.find(item => item.slug === slug);
  if (!n) return {found: false, slug, message: 'No SceneLink neighborhood matches that name.'};
  const b = n.bbox;
  return {found: true, ...n, geojson: {type: 'Polygon', coordinates: [[[b.sw_lng, b.sw_lat], [b.ne_lng, b.sw_lat], [b.ne_lng, b.ne_lat], [b.sw_lng, b.ne_lat], [b.sw_lng, b.sw_lat]]]}};
}
const VENUES = [
  {kind: 'venue', id: 'v1', slug: 'photo-bar', name: 'Photo Bar', type: 'bar', category: 'bars', cuisine: 'American', neighborhood: 'South End', lat: 42.341, lng: -71.071, open_now_status: 'open', thumbnail_url: 'https://cdn.example.test/photo-bar.jpg', rating: 4.8, review_count: 120, url: '/venues/photo-bar'},
  {kind: 'venue', id: 'v2', slug: 'plain-cafe', name: 'Plain Cafe', type: 'cafe', category: 'cafes', neighborhood: 'South End', lat: 42.344, lng: -71.068, open_now_status: 'closed', thumbnail_url: '/api/photo?name=places/x/photos/y', rating: 3.2, review_count: 80, url: '/venues/plain-cafe'},
];
function points(url) {
  const q = new URL(url, 'http://local').searchParams;
  const neighborhood = q.get('neighborhood');
  const venues = neighborhood && neighborhood !== 'south-end' && neighborhood !== 'South End' ? [] : VENUES;
  const resolved = neighborhood === 'south-end' || neighborhood === 'South End' ? NEIGHBORHOODS[0] : neighborhood === 'back-bay' ? NEIGHBORHOODS[1] : null;
  return {
    venues, events: [],
    coverage: {venues: {total: 2, with_coords: 2, without_coords: 0}, events: {total: 0, with_coords: 0, without_coords: 0}},
    neighborhood_unrecognized: !!neighborhood && !resolved,
    neighborhood_resolved: resolved ? {slug: resolved.slug, name: resolved.name, bbox: resolved.bbox, center: resolved.center} : null,
    total: venues.length,
  };
}

function startServer() {
  const venueHtml = renderVenuePage({id: 'v1', slug: 'photo-bar', name: 'Photo Bar', type: 'bar', neighborhood: 'South End', city: 'Boston', open_now_status: 'open'});
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body, type) => { res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'}); res.end(body); };
    if (url.pathname === '/api/neighborhoods/resolve') {
      const lng = Number(url.searchParams.get('lng'));
      const hit = Number.isFinite(lng) && lng < -71.09 ? NEIGHBORHOODS[1] : NEIGHBORHOODS[0];
      return send(200, JSON.stringify({neighborhood: {slug: hit.slug, name: hit.name, has_page: true}}), 'application/json');
    }
    if (url.pathname === '/api/neighborhoods') return send(200, JSON.stringify({neighborhoods: NEIGHBORHOODS}), 'application/json');
    const slug = /^\/api\/neighborhoods\/([a-z0-9-]+)$/.exec(url.pathname);
    if (slug) return send(200, JSON.stringify(detail(slug[1])), 'application/json');
    if (url.pathname === '/api/map/points') return send(200, JSON.stringify(points(url.pathname + url.search)), 'application/json');
    if (url.pathname === '/venues/photo-bar') return send(200, venueHtml, 'text/html; charset=utf-8');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/map') pathname = '/map.html';
    const file = path.normalize(path.join(root, pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, 'missing ' + pathname, 'text/plain');
    send(200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({server, origin: 'http://127.0.0.1:' + server.address().port})));
}

async function fulfillLeaflet(route) {
  const leafletDir = process.env.LEAFLET_DIR || '/tmp/leaflet';
  const css = route.request().url().includes('.css');
  const file = path.join(leafletDir, css ? 'leaflet.css' : 'leaflet.js');
  if (!fs.existsSync(file)) return route.continue();
  return route.fulfill({status: 200, contentType: css ? 'text/css' : 'text/javascript', body: fs.readFileSync(file)});
}

async function exercise(page, viewport) {
  const mobile = viewport.width < 700;
  const pointCalls = [];
  const resolveCalls = [];
  page.on('request', req => {
    const url = req.url();
    if (url.includes('/api/map/points')) pointCalls.push(url);
    if (url.includes('/api/neighborhoods/resolve')) resolveCalls.push(url);
  });
  await page.route('**/unpkg.com/**', fulfillLeaflet);
  await page.route('**://tile.openstreetmap.org/**', route => route.fulfill({status: 200, contentType: 'image/png', body: PNG}));
  await page.route('**://*.basemaps.cartocdn.com/**', route => route.fulfill({status: 200, contentType: 'image/png', body: PNG}));
  await page.route('https://cdn.example.test/**', route => route.fulfill({status: 200, contentType: 'image/png', body: PNG}));
  await page.goto('/map', {waitUntil: 'domcontentloaded'});
  await page.waitForSelector('.leaflet-container', {timeout: 20000});
  await page.waitForFunction(() => {
    const chips = document.getElementById('slmHoodChips');
    return chips && /South End/.test(chips.textContent) && /44/.test(chips.textContent) && !/Empty Lot/.test(chips.textContent);
  });
  assert.equal(await page.locator('#slmSearchMove').isChecked(), !mobile);
  // The shared site header owns navigation on the map page: primary links on
  // desktop, a menu button that opens the slide-out menu on phones.
  const shown = sel => page.locator(sel).first().evaluate(el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0; });
  if (mobile) {
    assert.equal(await shown('#slHeader .slh-nav'), false);
    assert.equal(await shown('#slHeader [data-slh-menu]'), true);
    await page.locator('#slHeader [data-slh-menu]').click();
    await page.waitForSelector('#slhDrawer.is-open');
    assert.equal(await page.locator('#slHeader [data-slh-menu]').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('slhDrawer').hidden);
  } else {
    assert.equal(await shown('#slHeader .slh-nav'), true);
    assert.equal(await shown('#slHeader [data-slh-menu]'), false);
    assert.equal(await page.locator('#slHeader .slh-links a[href="/map"]').getAttribute('aria-current'), 'page');
  }
  await page.waitForFunction(() => window.SLMapExplorer && window.SLMapExplorer.map && window.SLMapExplorer.map());
  await page.evaluate(() => window.SLMapExplorer.map().setZoom(11));
  await page.waitForFunction(() => {
    const bubbles = [...document.querySelectorAll('.slm-bubble')].map(el => el.textContent);
    return bubbles.some(text => text.includes('South End') && text.includes('44')) && bubbles.some(text => text.includes('Back Bay')) && !bubbles.some(text => text.includes('Empty Lot'));
  });
  await page.evaluate(() => { window.__slMapDocument = 1; });
  await page.locator('#slmHoodChips [data-slm-hood="south-end"]').click();
  await page.waitForFunction(() => /neighborhood=south-end/.test(location.search) && document.getElementById('slmCanvas').getAttribute('data-neighborhood-boundary') === 'south-end');
  await page.waitForSelector('path.slm-boundary, .slm-boundary');
  await page.locator('#slmHoodChips [data-slm-hood="back-bay"]').click();
  await page.waitForFunction(() => /neighborhood=back-bay/.test(location.search) && document.getElementById('slmCanvas').getAttribute('data-neighborhood-boundary') === 'back-bay');
  await page.locator('#slmHoodChips [data-slm-hood="south-end"]').click();
  await page.waitForFunction(() => /neighborhood=south-end/.test(location.search));
  assert.equal(await page.evaluate(() => window.__slMapDocument), 1, 'neighborhood switches stay on this map document');
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), 1);
  await page.waitForSelector('#slmList img.slm-thumb[src="https://cdn.example.test/photo-bar.jpg"]');
  const listHtml = await page.locator('#slmList').innerHTML();
  const listText = await page.locator('#slmList').innerText();
  assert.match(listHtml, /slm-thumb--empty/);
  assert.doesNotMatch(listHtml, /\/api\/photo|slm-rate/);
  assert.doesNotMatch(listText, /4\.8|3\.2/);
  await page.locator('[data-slm-focus="venue:v1"]').hover();
  await page.waitForSelector('.slm-marker--hot');
  await page.locator('[data-slm-focus="venue:v1"]').click();
  await page.waitForSelector('#slmPreview:not([hidden])');
  const previewText = await page.locator('#slmPreview').innerText();
  assert.match(previewText, /Photo Bar/);
  assert.match(previewText, /open now/i);
  assert.match(previewText, /South End/);
  assert.match(previewText, /Full details/);
  assert.doesNotMatch(previewText, /4\.8|3\.2/);
  await page.locator('#slmPreviewClose').click();
  await page.waitForFunction(() => document.getElementById('slmPreview').hidden);
  await page.locator('[data-slm-focus="venue:v1"]').click();
  const details = page.locator('#slmPreview .slm-preview-details');
  const href = await details.getAttribute('href');
  assert.match(decodeURIComponent(href), /\/map\?/);
  assert.match(decodeURIComponent(href), /neighborhood=south-end/);
  await details.click();
  await page.waitForURL(/\/venues\/photo-bar/);
  await page.goBack();
  await page.waitForURL(/\/map\?/);
  assert.match(decodeURIComponent(page.url()), /neighborhood=south-end/);
  await page.goForward();
  await page.waitForSelector('#slvBackMap:not([hidden])');
  const back = page.locator('#slvBackMap');
  assert.equal(await back.innerText(), '← Back to map');
  const backHref = await back.getAttribute('href');
  assert.match(backHref, /^\/map\?/);
  assert.doesNotMatch(backHref, /^https?:/);
  assert.match(decodeURIComponent(backHref), /neighborhood=south-end/);
  await back.click();
  await page.waitForURL(/\/map\?/);
  assert.match(decodeURIComponent(page.url()), /neighborhood=south-end/);
  assert.match(page.url(), /focus=venue/);
  await page.waitForFunction(() => /Viewing/.test(document.getElementById('slmViewing').textContent || '') && !document.getElementById('slmViewing').hidden);
  if (await page.locator('#slmPreview').evaluate(el => !el.hidden)) await page.locator('#slmPreviewClose').click();
  const seen = resolveCalls.length;
  const canvas = await page.locator('#slmCanvas').boundingBox();
  const startX = canvas.x + canvas.width / 2;
  const startY = canvas.y + canvas.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 140, startY - 50, {steps: 8});
  await page.mouse.up();
  async function panMap() {
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 140, startY - 50, {steps: 8});
    await page.mouse.up();
  }
  async function viewportFollowed() {
    try {
      if (mobile) {
        await page.waitForSelector('#slmArea:not([hidden])', {timeout: 8000});
        await page.locator('#slmArea').click();
      }
      await page.waitForFunction(() => /bbox=/.test(location.search), null, {timeout: 8000});
      const until = Date.now() + 4000;
      while (!pointCalls.some(url => url.includes('bbox=')) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
      return pointCalls.some(url => url.includes('bbox='));
    } catch (_) {
      return false;
    }
  }
  if (!(await viewportFollowed())) {
    await panMap();
    assert.ok(await viewportFollowed(), 'map points follow the viewport');
  }
  const deadline = Date.now() + 2000;
  while (resolveCalls.length <= seen && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(resolveCalls.length > seen, 'panning asks which neighborhood is in view');
}

test('map discovery and venue return at desktop and mobile', {timeout: 120000}, async t => {
  if (!chromium || !chrome) {
    t.skip('Chrome and playwright-core are required for the browser pass');
    return;
  }
  const {server, origin} = await startServer();
  const browser = await chromium.launch({executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  t.after(async () => { await browser.close(); server.close(); });
  const errors = [];
  for (const viewport of [{width: 1440, height: 900}, {width: 390, height: 844}]) {
    const context = await browser.newContext({viewport, baseURL: origin});
    const page = await context.newPage();
    page.on('pageerror', err => errors.push(viewport.width + ' ' + err.message));
    try {
      await exercise(page, viewport);
    } catch (err) {
      const note = errors.length ? '\npage errors: ' + errors.join(' | ') : '';
      err.message += ' [' + viewport.width + 'x' + viewport.height + ']' + note;
      throw err;
    }
    await page.close();
  }
});
