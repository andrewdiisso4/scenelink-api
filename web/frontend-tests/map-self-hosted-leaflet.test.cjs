'use strict';
// Self-hosted Leaflet, clean loadCore URLs, and tile fallback chain (map reliability pass).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 20));

test('Leaflet 1.9.4 is vendored with its stylesheet and inlined icon assets', () => {
  for (const f of ['leaflet.js', 'leaflet.css']) {
    assert(fs.existsSync(path.join(root, 'vendor/leaflet', f)), f);
  }
  assert.match(read('vendor/leaflet/leaflet.js').slice(0, 400), /Leaflet 1\.9\.4/);
  const css = read('vendor/leaflet/leaflet.css');
  assert.doesNotMatch(css, /url\(images\//);
  assert.match(css, /data:image\/png;base64,/);
});

test('no page or script loads Leaflet from unpkg first; map/explore preload the self-hosted copy', () => {
  for (const f of ['map.html', 'explore.html']) {
    assert.match(read(f), /\/vendor\/leaflet\/leaflet\.js/, f);
    assert.doesNotMatch(read(f), /unpkg\.com/, f);
  }
  const loader = read('js/sl-perf-loader.js');
  assert(loader.indexOf("'/vendor/leaflet/leaflet.js'") < loader.indexOf('https://unpkg.com/leaflet'), 'self-hosted source comes first');
  const gd = read('js/sl-global-discovery.js');
  assert(gd.indexOf("'/vendor/leaflet/leaflet.js'") < gd.indexOf('https://unpkg.com/leaflet'), 'self-hosted source comes first');
});

function loaderWindow() {
  const dom = new JSDOM('<!doctype html><html><head><script src="/js/sl-perf-loader.js?v=connected-20261222-launch-v4" defer><\/script></head><body><div data-needs-leaflet></div></body></html>', { url: 'https://scenelink.test/map', runScripts: 'outside-only', pretendToBeVisual: true });
  dom.window.eval(read('js/sl-perf-loader.js'));
  return dom.window;
}

test('Leaflet loads from /vendor/leaflet and falls back to unpkg only when the local copy fails', async () => {
  const w = loaderWindow();
  const p = w.SLLeaflet.load();
  await tick();
  const script = w.document.querySelector('script[data-sl-leaflet]');
  const css = w.document.querySelector('link[data-sl-leaflet]');
  assert.equal(script.getAttribute('src'), '/vendor/leaflet/leaflet.js');
  assert.equal(css.getAttribute('href'), '/vendor/leaflet/leaflet.css');
  script.dispatchEvent(new w.Event('error')); await tick();
  const s2 = w.document.querySelector('script[data-sl-leaflet]');
  assert.equal(s2.getAttribute('src'), 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
  w.L = { map() {} };
  s2.dispatchEvent(new w.Event('load'));
  w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new w.Event('load'));
  assert.equal(await p, w.L);
});

test('loadCore requests sl-map-core with exactly one ?v= tag', async () => {
  const w = loaderWindow();
  w.SLLeaflet.core().catch(() => {});
  await tick();
  w.L = { map() {} };
  w.document.querySelector('script[data-sl-leaflet]').dispatchEvent(new w.Event('load'));
  w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new w.Event('load'));
  await tick(); await tick();
  const core = [...w.document.querySelectorAll('script')].map((s) => s.getAttribute('src')).find((s) => /sl-map-core\.js/.test(s || ''));
  assert.equal(core, '/js/sl-map-core.js?v=connected-20261222-launch-v4');
  const css = [...w.document.querySelectorAll('link')].map((s) => s.getAttribute('href')).find((s) => /sl-map-core\.css/.test(s || ''));
  if (css) assert.equal(css, '/css/sl-map-core.css?v=connected-20261222-launch-v4');
  assert.doesNotMatch(read('js/sl-perf-loader.js'), /launch-v4' \+ v/);
});

test('tile fallback chain: OSM failures move to the backup OSM mirror; no unused subdomains on OSM URLs', () => {
  const dom = new JSDOM('<!doctype html><div id="m"></div>', { url: 'https://scenelink.test/map', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, state = {};
  w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  w.L = { tileLayer(url, options) { const t = { url, options, h: {}, on(n, f) { (t.h[n] = t.h[n] || []).push(f); return t; }, addTo() { state.tile = t; return t; }, setUrl(u) { t.url = u; } }; return t; } };
  w.eval(read('js/sl-map-core.js'));
  const container = w.document.getElementById('m');
  const map = { getContainer: () => container, on() {}, fire() {}, invalidateSize() { state.resized = (state.resized || 0) + 1; } };
  w.SLMapCore.decorate(w.L, map, { controls: false });
  assert.equal(state.tile.url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.equal(state.tile.options.subdomains, undefined, 'OSM URL has no {s}, so no subdomains option');
  for (let i = 0; i < 3; i++) state.tile.h.tileerror.forEach((f) => f({}));
  assert.equal(state.tile.url, 'https://tile.openstreetmap.de/{z}/{x}/{y}.png');
  assert.equal(container.getAttribute('data-slmc-provider'), 'osm-backup');
});
