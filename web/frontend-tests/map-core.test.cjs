'use strict';
// SLMapCore: shared tile config, branded pins, and the current-location button (jsdom + minimal Leaflet fake).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const src = fs.readFileSync(path.join(root, 'js/sl-map-core.js'), 'utf8');

function fakeLeaflet(state) {
  const el = (cls) => { const d = state.win.document.createElement('div'); d.className = cls; return d; };
  const layer = (kind, args) => { const o = { kind, args, setLatLng(ll) { o.ll = ll; return o; }, setRadius(r) { o.r = r; return o; }, addTo(m) { state.layers.push(o); return o; }, on() { return o; } }; return o; };
  const L = {
    divIcon: (o) => o,
    tileLayer(url, options) { const t = { url, options, handlers: {}, on(n, f) { (t.handlers[n] = t.handlers[n] || []).push(f); return t; }, addTo() { state.tile = t; return t; }, setUrl(u) { t.url = u; state.setUrl = u; } }; return t; },
    circle: (ll, o) => { const c = layer('circle', [ll, o]); c.ll = ll; c.r = o.radius; return c; },
    marker: (ll, o) => { const m = layer('marker', [ll, o]); m.ll = ll; return m; },
    Control: { extend(proto) { return function () { this.options = proto.options; Object.assign(this, proto); this.addTo = (map) => { map.getContainer().appendChild(this.onAdd(map)); return this; }; }; } },
    DomUtil: { create(tag, cls, parent) { const n = state.win.document.createElement(tag); n.className = cls; if (parent) parent.appendChild(n); return n; } },
    DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} },
  };
  return L;
}
function boot({ geolocation, secure = true, host = 'scenelink.test', config } = {}) {
  const dom = new JSDOM('<!doctype html><div id="m"></div>', { url: (secure ? 'https://' : 'http://') + host + '/map', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, state = { win: w, layers: [], events: [], views: [] };
  Object.defineProperty(w, 'isSecureContext', { value: secure });
  if (geolocation) Object.defineProperty(w.navigator, 'geolocation', { value: geolocation, configurable: true });
  if (config) w.SL_MAP_CONFIG = config;
  w.L = fakeLeaflet(state);
  w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  w.eval(src);
  const container = w.document.getElementById('m');
  const map = {
    getContainer: () => container, getZoom: () => 12, fire(n) { state.events.push(n); }, on() {}, removeLayer() {},
    setView(ll, z) { state.views.push(['set', ll, z]); }, flyTo(ll, z) { state.views.push(['fly', ll, z]); },
  };
  w.addEventListener('sl-map-located', (e) => state.located = e.detail);
  w.addEventListener('sl-map-locate-error', (e) => state.error = e.detail);
  return { w, state, map, core: w.SLMapCore, container };
}
const geo = (fn) => ({ getCurrentPosition: fn });
const ok = (lat, lng, accuracy = 35) => geo((s) => s({ coords: { latitude: lat, longitude: lng, accuracy } }));
const err = (code) => geo((_, e) => e({ code }));

test('default tiles are key-less OpenStreetMap with attribution and the soft style class; config swaps provider', () => {
  let h = boot();
  h.core.decorate(h.w.L, h.map, {});
  assert.equal(h.state.tile.url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.match(h.state.tile.options.attribution, /OpenStreetMap/);
  assert(h.container.classList.contains('slmc-filtered'));
  h = boot({ config: { tiles: { light: { url: 'https://tiles.example.test/{z}/{x}/{y}.png' }, dark: { url: 'https://tiles.example.test/dark/{z}/{x}/{y}.png' }, attribution: 'Example' } } });
  h.core.decorate(h.w.L, h.map, {});
  assert.equal(h.state.tile.url, 'https://tiles.example.test/{z}/{x}/{y}.png');
  assert(!h.container.classList.contains('slmc-filtered'), 'a configured provider is shown unfiltered');
});

test('branded pins: category colors, numbered stops, escaped content', () => {
  const { core } = boot();
  assert.equal(core.categoryOf({ type: 'cafe' }), 'cafes');
  assert.equal(core.categoryOf({ type: 'bar' }), 'bars');
  assert.equal(core.categoryOf({ kind: 'event' }), 'event');
  const html = core.pin(boot().w.L, { category: 'stop', stopNumber: 3 }).html;
  assert.match(html, />3</); assert.match(html, /slmc-pin/);
  assert.match(core.pinHtml({ category: 'dining', badge: '<b>x' }), /&lt;b&gt;x/);
  const card = core.previewCard({ name: '<img src=x>', meta: 'Back Bay', href: '/venues/a', rating: 4.5 });
  assert(!card.includes('<img src=x>')); assert.doesNotMatch(card, /4\.5/); assert.match(card, /View details/);
});

test('locate success: pulsing dot + accuracy circle, recenter, located event, status text', async () => {
  const h = boot({ geolocation: ok(42.3519, -71.0552, 40) });
  const r = await h.core.locate(h.map);
  assert.equal(r.ok, true);
  assert.equal(h.state.layers.filter((l) => l.kind === 'circle').length, 1);
  assert.equal(h.state.layers.find((l) => l.kind === 'circle').r, 40);
  assert(h.state.layers.some((l) => l.kind === 'marker'));
  assert.equal(h.state.views[0][0], 'fly'); assert.equal(h.state.views[0][1][0], 42.3519);
  assert.equal(h.state.located.lat, 42.3519);
  assert.equal(JSON.stringify(h.core.origin()), JSON.stringify({ lat: 42.3519, lng: -71.0552, accuracy: 40 }));
  assert.match(h.container.textContent, /accurate to about 40 m/);
  // second tap re-uses the dot instead of stacking markers
  await h.core.locate(h.map);
  assert.equal(h.state.layers.filter((l) => l.kind === 'marker').length, 1);
});

test('locate far from Boston keeps the camera and says so; the position is not stored anywhere', async () => {
  const h = boot({ geolocation: ok(34.05, -118.24) });
  const r = await h.core.locate(h.map);
  assert.equal(r.ok, true); assert.equal(r.far, true); assert.equal(h.state.views.length, 0);
  assert.match(h.container.textContent, /outside the Boston area/);
  assert.equal(h.w.localStorage.length, 0); assert.equal(h.w.sessionStorage.length, 0);
});

test('locate failures are never silent: denied, unavailable, timeout, unsupported, insecure', async () => {
  for (const [code, reason, text] of [[1, 'denied', /blocked for SceneLink/], [2, 'unavailable', /isn.t available/], [3, 'timeout', /too long/]]) {
    const h = boot({ geolocation: err(code) });
    const r = await h.core.locate(h.map);
    assert.equal(r.ok, false); assert.equal(r.reason, reason); assert.equal(h.state.error.reason, reason);
    assert.match(h.container.textContent, text);
    assert.equal(h.state.layers.length, 0, 'no dot is drawn on failure');
  }
  let h = boot();
  Object.defineProperty(h.w.navigator, 'geolocation', { value: undefined, configurable: true });
  assert.equal((await h.core.locate(h.map)).reason, 'unsupported');
  assert.match(h.container.textContent, /can.t share your location/);
  h = boot({ geolocation: ok(42.35, -71.05), secure: false, host: 'scenelink.test' });
  assert.equal((await h.core.locate(h.map)).reason, 'insecure');
  assert.match(h.container.textContent, /secure \(HTTPS\)/);
  h = boot({ geolocation: ok(42.35, -71.05), secure: true, host: 'localhost' });
  assert.equal((await h.core.locate(h.map)).ok, true, 'localhost counts as secure for development');
});

test('the locate button in the control stack is an accessible toggle that triggers locate', async () => {
  const h = boot({ geolocation: ok(42.35, -71.06) });
  h.core.decorate(h.w.L, h.map, {});
  const btn = h.container.querySelector('.slmc-locate');
  assert(btn); assert.equal(btn.getAttribute('aria-label'), 'Show my location'); assert.equal(btn.type, 'button');
  btn.dispatchEvent(new h.w.MouseEvent('click', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(btn.getAttribute('aria-pressed'), 'true'); assert(btn.classList.contains('is-active'));
  assert(h.container.querySelector('.slmc-theme'), 'light/dark toggle present');
});

test('near-me sorting and distance labels', async () => {
  const h = boot({ geolocation: ok(42.3519, -71.0552) });
  const items = [{ n: 'far', p: [42.45, -71.2] }, { n: 'near', p: [42.352, -71.055] }];
  assert.deepEqual(h.core.sortByDistance(items, (i) => i.p).map((i) => i.n), ['far', 'near'], 'no origin: order unchanged');
  await h.core.locate(h.map);
  assert.deepEqual(h.core.sortByDistance(items, (i) => i.p).map((i) => i.n), ['near', 'far']);
  assert.equal(h.core.formatMi(0.04), 'Under 0.1 mi'); assert.equal(h.core.formatMi(1.234), '1.2 mi');
});

test('permissions and CSP: geolocation allowed for self everywhere headers are defined; tiles/leaflet origins allowed', () => {
  const repo = path.resolve(__dirname, '../..');
  for (const f of ['netlify.toml', 'web/frontend/netlify.toml']) {
    const t = fs.readFileSync(path.join(repo, f), 'utf8');
    assert.match(t, /Permissions-Policy = "[^"]*geolocation=\(self\)/, f);
    assert.doesNotMatch(t, /geolocation=\(\)/, f);
    assert.match(t, /img-src[^;]*https:/, f);
  }
  const headers = fs.readFileSync(path.join(root, '_headers'), 'utf8');
  assert.match(headers, /Permissions-Policy: geolocation=\(self\)/);
  assert.match(fs.readFileSync(path.join(repo, 'src/server.js'), 'utf8'), /geolocation=\(self\)/);
});

test('every map page loads the shared style and no legacy Carto/unified-map module is referenced', () => {
  for (const f of ['map', 'explore', 'nightlife', 'events', 'plan-with-friends']) {
    const h = fs.readFileSync(path.join(root, f + '.html'), 'utf8');
    assert.match(h, /\/js\/sl-map-core\.js\?v=/, f); assert.match(h, /\/css\/sl-map-core\.css\?v=/, f);
  }
  for (const f of ['unified-map.js', 'events-page-app.js', 'maps-core.js', 'openstreet-map-integration.js']) assert(!fs.existsSync(path.join(root, 'js', f)), f);
  const all = fs.readdirSync(root).filter((n) => n.endsWith('.html')).map((n) => fs.readFileSync(path.join(root, n), 'utf8')).join('\n');
  assert(!/unified-map|events-page-app|maps-core\.js|openstreet-map-integration/.test(all));
});

test('CARTO preset: used only when a key is configured (env.js or SL_MAP_CONFIG.key); OSM otherwise', () => {
  let h = boot();
  h.w.__SL_ENV = { mapTilesKey: 'abcd1234KEY' };
  h.core.decorate(h.w.L, h.map, {});
  assert.match(h.state.tile.url, /^https:\/\/\{s\}\.basemaps\.cartocdn\.com\/rastertiles\/light_all\/.*key=abcd1234KEY$/);
  assert.match(h.state.tile.options.attribution, /CARTO/);
  assert.equal(h.container.getAttribute('data-slmc-provider'), 'carto');
  assert(!h.container.classList.contains('slmc-filtered'));
  h = boot({ config: { key: 'zzzz9999KEY' } });
  h.core.decorate(h.w.L, h.map, {});
  assert.match(h.state.tile.url, /key=zzzz9999KEY/);
  // invalid / placeholder values are ignored -> OSM
  h = boot(); h.w.__SL_ENV = { mapTilesKey: '' };
  h.core.decorate(h.w.L, h.map, {});
  assert.equal(h.state.tile.url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.equal(h.container.getAttribute('data-slmc-provider'), 'osm');
});

test('provider tiles failing (key rejected / quota) fall back to OSM with OSM attribution', () => {
  const h = boot({ config: { key: 'abcd1234KEY' } });
  h.map.attributionControl = { removed: [], added: [], removeAttribution(a) { this.removed.push(a); }, addAttribution(a) { this.added.push(a); } };
  h.core.decorate(h.w.L, h.map, {});
  assert.match(h.state.tile.url, /cartocdn/);
  for (let i = 0; i < 3; i++) h.state.tile.handlers.tileerror.forEach((f) => f({}));
  assert.equal(h.state.setUrl, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.equal(h.container.getAttribute('data-slmc-provider'), 'osm');
  assert(h.container.classList.contains('slmc-filtered'));
  assert.match(h.map.attributionControl.removed[0], /CARTO/);
  assert.match(h.map.attributionControl.added[0], /OpenStreetMap/);
  assert.doesNotMatch(h.map.attributionControl.added[0], /CARTO/);
});

test('build injects the public map key from SL_MAP_TILES_KEY into env.js (empty by default)', () => {
  const gen = fs.readFileSync(path.join(root, 'scripts/generate-env.js'), 'utf8');
  assert.match(gen, /mapTilesKey: \(process\.env\.SL_MAP_TILES_KEY/);
  const env = fs.readFileSync(path.join(root, 'env.js'), 'utf8');
  assert.match(env, /"mapTilesKey": ""/);
});
