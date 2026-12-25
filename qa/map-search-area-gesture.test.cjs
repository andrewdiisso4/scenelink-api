'use strict';
// Isolated browser coverage: a user drag must count even while the map-core resize guard
// (map.__slmcProgrammatic) is still set, and layout-only resizes must not count as a pan.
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


const DESKTOP = {width: 1440, height: 900};
const MOBILE = {width: 390, height: 844};

async function openMap(browser, origin, viewport, errors) {
  const context = await browser.newContext({viewport, baseURL: origin});
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(viewport.width + ' ' + err.message));
  await page.route('**/unpkg.com/**', fulfillLeaflet);
  await page.route('**://tile.openstreetmap.org/**', route => route.fulfill({status: 200, contentType: 'image/png', body: PNG}));
  await page.route('**://*.basemaps.cartocdn.com/**', route => route.fulfill({status: 200, contentType: 'image/png', body: PNG}));
  await page.route('https://cdn.example.test/**', route => route.fulfill({status: 200, contentType: 'image/png', body: PNG}));
  await page.goto('/map?neighborhood=south-end', {waitUntil: 'domcontentloaded'});
  await page.waitForSelector('.leaflet-container', {timeout: 20000});
  await page.waitForFunction(() => window.SLMapExplorer && window.SLMapExplorer.map && window.SLMapExplorer.map());
  await page.waitForSelector('#slmList [data-slm-focus="venue:v1"]');
  return {context, page};
}

// Open a venue preview, follow it to the venue page, and come back with "Back to map".
async function visitVenueAndReturn(page) {
  await page.locator('[data-slm-focus="venue:v1"]').click();
  await page.waitForSelector('#slmPreview:not([hidden])');
  await page.locator('#slmPreview .slm-preview-details').click();
  await page.waitForURL(/\/venues\/photo-bar/);
  await page.waitForSelector('#slvBackMap:not([hidden])');
  await page.locator('#slvBackMap').click();
  await page.waitForURL(/\/map\?/);
  await page.waitForSelector('.leaflet-container', {timeout: 20000});
  await page.waitForFunction(() => window.SLMapExplorer && window.SLMapExplorer.map && window.SLMapExplorer.map());
  await page.waitForFunction(() => /Viewing/.test(document.getElementById('slmViewing').textContent || '') && !document.getElementById('slmViewing').hidden);
}

async function closePreview(page) {
  if (await page.locator('#slmPreview').evaluate(el => !el.hidden)) await page.locator('#slmPreviewClose').click();
  await page.waitForFunction(() => document.getElementById('slmPreview').hidden);
}

// Hold the resize guard on, the way sl-map-core does for ~800ms after a layout resize.
async function holdResizeGuard(page) {
  await page.evaluate(() => {
    const m = window.SLMapExplorer.map();
    m.__slmcProgrammatic = true;
    clearInterval(m.__holdGuard);
    m.__holdGuard = setInterval(() => { m.__slmcProgrammatic = true; }, 20);
  });
}

async function releaseResizeGuard(page) {
  await page.evaluate(() => {
    const m = window.SLMapExplorer.map();
    clearInterval(m.__holdGuard);
    m.__slmcProgrammatic = false;
  });
}

async function dragMap(page, dx = 140, dy = -50) {
  const canvas = await page.locator('#slmCanvas').boundingBox();
  const x = canvas.x + canvas.width / 2;
  const y = canvas.y + canvas.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, {steps: 8});
  await page.mouse.up();
}

const areaShown = page => page.locator('#slmArea').evaluate(el => !el.hidden);
const settle = (page, ms = 1200) => page.waitForTimeout(ms);
const waitForArea = page => page.waitForSelector('#slmArea:not([hidden])', {timeout: 5000});

let server, origin, browser;
const errors = [];
test.before(async () => {
  if (!chromium || !chrome) return;
  ({server, origin} = await startServer());
  browser = await chromium.launch({executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']});
});
test.after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  assert.deepEqual(errors, [], 'no uncaught page errors');
});
const browserTest = (name, fn) => test(name, {timeout: 90000}, async t => {
  if (!chromium || !chrome) { t.skip('Chrome and playwright-core are required for the browser pass'); return; }
  await fn(t);
});

browserTest('mobile: drag right after closing the returned venue preview shows "Search this area"', async () => {
  const {context, page} = await openMap(browser, origin, MOBILE, errors);
  try {
    await visitVenueAndReturn(page);
    await closePreview(page);
    await dragMap(page);
    await waitForArea(page);
    assert.equal((await page.locator('#slmArea').innerText()).trim(), 'Search this area');
    await page.locator('#slmArea').click();
    await page.waitForFunction(() => /bbox=/.test(location.search));
  } finally { await context.close(); }
});

browserTest('mobile: drag after venue return while the resize guard is held shows "Search this area"', async () => {
  const {context, page} = await openMap(browser, origin, MOBILE, errors);
  try {
    await visitVenueAndReturn(page);
    await closePreview(page);
    await settle(page);
    await holdResizeGuard(page);
    await dragMap(page);
    await waitForArea(page);
    assert.equal(await areaShown(page), true);
  } finally { await context.close(); }
});

browserTest('mobile: drag while the resize guard is held, before any venue visit, shows "Search this area"', async () => {
  const {context, page} = await openMap(browser, origin, MOBILE, errors);
  try {
    await settle(page);
    await holdResizeGuard(page);
    await dragMap(page);
    await waitForArea(page);
  } finally { await context.close(); }
});

browserTest('desktop: drag after venue return while the resize guard is held still searches the moved area', async () => {
  const {context, page} = await openMap(browser, origin, DESKTOP, errors);
  try {
    await visitVenueAndReturn(page);
    await closePreview(page);
    await settle(page);
    assert.equal(await page.locator('#slmSearchMove').isChecked(), true);
    await holdResizeGuard(page);
    await dragMap(page);
    await page.waitForFunction(() => /bbox=/.test(location.search), null, {timeout: 5000});
  } finally { await context.close(); }
});

browserTest('mobile: a layout resize alone does not show "Search this area"', async () => {
  const {context, page} = await openMap(browser, origin, MOBILE, errors);
  try {
    await settle(page);
    await page.setViewportSize({width: 390, height: 700});
    await settle(page);
    await page.setViewportSize({width: 390, height: 844});
    await settle(page);
    assert.equal(await areaShown(page), false);
  } finally { await context.close(); }
});

browserTest('mobile: after a guarded drag and search, a later layout resize does not offer the area again', async () => {
  const {context, page} = await openMap(browser, origin, MOBILE, errors);
  try {
    await settle(page);
    await holdResizeGuard(page);
    await dragMap(page);
    await waitForArea(page);
    await releaseResizeGuard(page);
    await page.locator('#slmArea').click();
    await page.waitForFunction(() => /bbox=/.test(location.search));
    await page.waitForFunction(() => document.getElementById('slmArea').hidden);
    const before = page.url();
    await page.setViewportSize({width: 390, height: 720});
    await settle(page);
    assert.equal(await areaShown(page), false);
    assert.equal(page.url(), before);
  } finally { await context.close(); }
});

browserTest('mobile: a plain drag with no guard still shows "Search this area"', async () => {
  const {context, page} = await openMap(browser, origin, MOBILE, errors);
  try {
    await settle(page, 1500);
    await dragMap(page);
    await waitForArea(page);
  } finally { await context.close(); }
});

test('map explorer treats a finished drag as a user move even inside the resize-guard window', () => {
  const source = fs.readFileSync(path.join(root, 'js/sl-map-explorer.js'), 'utf8');
  assert.match(source, /map\.on\('dragstart'/);
  assert.match(source, /map\.on\('dragend'/);
  assert.match(source, /var prog = !dragged && \(programmatic \|\| map\.__slmcProgrammatic\)/);
});
