'use strict';
// Map neighborhood picker, boundary, pin/list sync, quick preview, and venue return.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));

const NEIGHBORHOODS = [
  {slug: 'south-end', name: 'South End', is_featured: true, sort_order: 1, aliases: ['Southie'], has_page: true, center: {lat: 42.341, lng: -71.071}, bbox: {sw_lat: 42.33, sw_lng: -71.08, ne_lat: 42.35, ne_lng: -71.06}, counts: {venues: 44}},
  {slug: 'back-bay', name: 'Back Bay', is_featured: true, sort_order: 2, aliases: ['Backbay'], has_page: true, center: {lat: 42.35, lng: -71.08}, bbox: {sw_lat: 42.34, sw_lng: -71.09, ne_lat: 42.36, ne_lng: -71.07}, counts: {venues: 12}},
  {slug: 'empty-lot', name: 'Empty Lot', is_featured: true, sort_order: 3, aliases: [], has_page: false, center: {lat: 42.3, lng: -71.05}, bbox: {sw_lat: 42.29, sw_lng: -71.06, ne_lat: 42.31, ne_lng: -71.04}, counts: {venues: 0}},
];
const SOUTH_END = {found: true, slug: 'south-end', name: 'South End', has_page: true, geojson: {type: 'Polygon', coordinates: [[[-71.08, 42.33], [-71.06, 42.33], [-71.06, 42.35], [-71.08, 42.33]]]}, bbox: NEIGHBORHOODS[0].bbox};
const BACK_BAY = {found: true, slug: 'back-bay', name: 'Back Bay', has_page: true, geojson: {type: 'Polygon', coordinates: [[[-71.09, 42.34], [-71.07, 42.34], [-71.07, 42.36], [-71.09, 42.34]]]}, bbox: NEIGHBORHOODS[1].bbox};
const VENUES = [
  {kind: 'venue', id: 'v1', slug: 'photo-bar', name: 'Photo Bar', category: 'bars', cuisine: 'American', neighborhood: 'South End', lat: 42.341, lng: -71.071, open_now_status: 'open', thumbnail_url: 'https://cdn.example.test/photo-bar.jpg', rating: 4.8, review_count: 120, url: '/venues/photo-bar'},
  {kind: 'venue', id: 'v2', slug: 'plain-cafe', name: 'Plain Cafe', category: 'cafes', neighborhood: 'South End', lat: 42.344, lng: -71.068, open_now_status: 'closed', thumbnail_url: '/api/photo?name=places/x/photos/y', rating: 3.2, review_count: 80, url: '/venues/plain-cafe'},
];
const POINTS = {venues: VENUES, events: [], coverage: {venues: {total: 2, with_coords: 2, without_coords: 0}, events: {total: 0, with_coords: 0, without_coords: 0}}, total: 2};

function fakeLeaflet(w) {
  const L = {
    divIcon: o => o,
    tileLayer() { const t = {on() { return t; }, addTo() { return t; }, setUrl() {}}; return t; },
    Control: {extend(proto) { return function () { this.options = proto.options; Object.assign(this, proto); this.addTo = map => { map.getContainer().appendChild(this.onAdd(map)); return this; }; }; }},
    DomUtil: {create(tag, cls, parent) { const n = w.document.createElement(tag); n.className = cls || ''; if (parent) parent.appendChild(n); return n; }},
    DomEvent: {disableClickPropagation() {}, disableScrollPropagation() {}},
    latLngBounds() { return {pad() { return this; }, getNorthEast() { return {equals() { return false; }}; }, getSouthWest() { return {}; }, getCenter() { return {lat: 42.34, lng: -71.07}; }}; },
    layerGroup() {
      const el = w.document.createElement('div');
      const g = {_layers: [], _el: el, addTo(map) { map.getContainer().appendChild(el); return g; }, clearLayers() { g._layers = []; el.replaceChildren(); }, eachLayer(fn) { g._layers.slice().forEach(fn); }};
      return g;
    },
    marker(ll, opts) {
      const icon = (opts && opts.icon) || {};
      const el = w.document.createElement('div');
      el.className = icon.className || 'slm-marker';
      el.innerHTML = icon.html || '';
      const handlers = {};
      const m = {
        _icon: el, ll,
        on(ev, fn) { String(ev).split(/\s+/).forEach(name => { (handlers[name] = handlers[name] || []).push(fn); }); return m; },
        fire(ev) { (handlers[ev] || []).forEach(fn => fn({})); },
        addTo(group) { group._layers.push(m); group._el.appendChild(el); el.addEventListener('click', () => m.fire('click')); el.addEventListener('mouseover', () => m.fire('mouseover')); return m; },
      };
      return m;
    },
    geoJSON(_data, opts) {
      const style = opts && opts.style ? opts.style() : {};
      const el = w.document.createElement('div');
      el.className = style.className || 'slm-boundary';
      const layer = {_el: el, addTo(map) { map.getContainer().appendChild(el); return layer; }};
      return layer;
    },
    map(container) {
      const handlers = {};
      const map = {
        _zoom: 13,
        _center: {lat: 42.3555, lng: -71.0655},
        _box: [42.30, -71.10, 42.40, -71.00],
        getContainer: () => container,
        getZoom() { return map._zoom; },
        getCenter() { return map._center; },
        getBounds() { return {contains() { return true; }, pad() { return this; }, getSouth: () => map._box[0], getWest: () => map._box[1], getNorth: () => map._box[2], getEast: () => map._box[3]}; },
        setView(ll, z) { map._center = {lat: ll[0], lng: ll[1]}; if (Number.isFinite(z)) map._zoom = z; map.fire('moveend'); },
        fitBounds(_b, opts) { map._zoom = opts && opts.maxZoom ? Math.min(15, opts.maxZoom) : 15; map.fire('moveend'); },
        project(ll) { return {x: ll[0] * 10000, y: ll[1] * 10000}; },
        on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
        fire(name) { (handlers[name] || []).slice().forEach(fn => fn()); },
        removeLayer(layer) { if (layer && layer._el) layer._el.remove(); },
        invalidateSize() {},
        closePopup() {},
      };
      w.__slMap = map;
      return map;
    },
  };
  return L;
}

function boot({url = 'https://scenelink.test/map', desktop = false} = {}) {
  const body = read('map.html').match(/<body[^>]*>([\s\S]*)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM('<!doctype html><html><body>' + body + '</body></html>', {url, runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window;
  const calls = [];
  w.matchMedia = q => ({matches: desktop && /min-width:\s*761px/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}});
  w.SLLeaflet = {load: () => Promise.resolve(fakeLeaflet(w)), core: () => Promise.resolve(fakeLeaflet(w))};
  w.fetch = async requestUrl => {
    const u = String(requestUrl);
    calls.push(u);
    let data = POINTS;
    if (u.includes('/api/neighborhoods/resolve')) data = {neighborhood: {slug: 'south-end', name: 'South End', has_page: true}};
    else if (u.includes('/api/neighborhoods/south-end')) data = SOUTH_END;
    else if (u.includes('/api/neighborhoods/back-bay')) data = BACK_BAY;
    else if (u.includes('/api/neighborhoods')) data = {neighborhoods: NEIGHBORHOODS};
    return new Response(JSON.stringify(data), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  w.eval(read('js/sl-map-core.js'));
  w.eval(read('js/sl-map-explorer.js'));
  return {w, calls, close: () => w.close()};
}

test('neighborhood chips use real counts, hide zeros, and switch without a reload', async t => {
  const {w, calls, close} = boot();
  t.after(close);
  await tick(80);
  const chips = w.document.getElementById('slmHoodChips');
  assert.match(chips.textContent, /South End/);
  assert.match(chips.textContent, /44/);
  assert.match(chips.textContent, /Back Bay/);
  assert.match(chips.textContent, /12/);
  assert.doesNotMatch(chips.textContent, /Empty Lot/);
  assert.equal(chips.querySelector('[data-slm-hood="empty-lot"]'), null);
  const before = w.location.pathname;
  chips.querySelector('[data-slm-hood="south-end"]').click();
  await tick(80);
  assert.equal(w.location.pathname, before);
  assert.match(w.location.search, /neighborhood=south-end/);
  assert.equal(w.document.getElementById('slmCanvas').getAttribute('data-neighborhood-boundary'), 'south-end');
  assert.equal(w.document.querySelectorAll('.slm-boundary').length, 1);
  chips.querySelector('[data-slm-hood="back-bay"]').click();
  await tick(80);
  assert.match(w.location.search, /neighborhood=back-bay/);
  assert.equal(w.document.getElementById('slmCanvas').getAttribute('data-neighborhood-boundary'), 'back-bay');
  assert.equal(w.document.querySelectorAll('.slm-boundary').length, 1);
  chips.querySelector('[data-slm-hood=""]').click();
  await tick(80);
  assert.doesNotMatch(w.location.search, /neighborhood=/);
  assert.equal(w.document.getElementById('slmCanvas').getAttribute('data-neighborhood-boundary'), null);
  assert.equal(w.document.querySelectorAll('.slm-boundary').length, 0);
  assert.equal(w.location.pathname, '/map');
  const input = w.document.getElementById('slmHoodQ');
  input.value = 'southie';
  input.dispatchEvent(new w.Event('input', {bubbles: true}));
  const option = w.document.querySelector('#slmHoodMenu [data-slm-hood="south-end"]');
  assert.ok(option, 'alias search finds South End');
  option.click();
  await tick(40);
  assert.match(w.location.search, /neighborhood=south-end/);
  assert.ok(calls.some(u => u.includes('/api/neighborhoods') && !u.includes('/resolve')));
});

test('list rows show a real photo or a designed placeholder and never an unsourced rating', async t => {
  const {w, close} = boot();
  t.after(close);
  await tick(80);
  const list = w.document.getElementById('slmList');
  const photo = list.querySelector('img.slm-thumb');
  assert.equal(photo.getAttribute('src'), 'https://cdn.example.test/photo-bar.jpg');
  assert.equal(list.querySelectorAll('.slm-thumb--empty').length >= 1, true);
  assert.equal(list.querySelector('img[src*="/api/photo"]'), null);
  assert.doesNotMatch(list.textContent, /4\.8|3\.2|120|80/);
  assert.doesNotMatch(list.innerHTML, /slm-rate|★/);
  assert.match(list.textContent, /Photo Bar/);
  assert.match(list.textContent, /Plain Cafe/);
  assert.match(list.textContent, /South End/);
  assert.match(list.textContent, /Open now/);
});

test('hover syncs a pin with its row, and the quick preview opens and closes on the map', async t => {
  const {w, close} = boot();
  t.after(close);
  await tick(80);
  w.document.querySelector('[data-slm-hood="south-end"]').click();
  await tick(80);
  const row = w.document.querySelector('[data-slm-focus="venue:v1"]');
  row.dispatchEvent(new w.MouseEvent('mouseover', {bubbles: true}));
  assert.ok(w.document.querySelector('.slm-marker--hot'), 'pin highlights with the row');
  assert.ok(row.closest('.slm-item').classList.contains('slm-item--hot'));
  row.click();
  const preview = w.document.getElementById('slmPreview');
  assert.equal(preview.hidden, false);
  assert.match(preview.textContent, /Photo Bar/);
  assert.match(preview.textContent, /Open now/);
  assert.match(preview.textContent, /South End/);
  assert.match(preview.textContent, /Full details/);
  assert.doesNotMatch(preview.textContent, /4\.8|3\.2|\b120\b|\b80\b/);
  const details = preview.querySelector('.slm-preview-details');
  assert.match(details.getAttribute('href'), /^\/venues\/photo-bar\?return=/);
  assert.match(decodeURIComponent(details.getAttribute('href')), /\/map\?.*neighborhood=south-end/);
  assert.match(decodeURIComponent(details.getAttribute('href')), /focus=venue%3Av1|focus=venue:v1/);
  w.document.getElementById('slmPreviewClose').click();
  assert.equal(preview.hidden, true);
  assert.equal(w.location.pathname, '/map');
});

test('zoomed-out map shows neighborhood count bubbles and search-as-I-move waits for a real pan', async t => {
  const {w, calls, close} = boot();
  t.after(close);
  await tick(80);
  const map = w.__slMap;
  map._zoom = 12;
  map.fire('moveend');
  await tick(20);
  const bubbles = [...w.document.querySelectorAll('.slm-bubble')].map(el => el.textContent);
  assert.ok(bubbles.some(text => text.includes('South End') && text.includes('44')));
  assert.ok(bubbles.some(text => text.includes('Back Bay') && text.includes('12')));
  assert.equal(bubbles.some(text => text.includes('Empty Lot')), false);
  w.document.querySelector('.slm-bubble').click();
  await tick(40);
  assert.match(w.location.search, /neighborhood=/);
  const before = calls.filter(u => u.includes('/api/map/points') && u.includes('bbox=')).length;
  w.document.getElementById('slmSearchMove').click();
  w.document.getElementById('slmSearchMove').dispatchEvent(new w.Event('change', {bubbles: true}));
  map._box = [42.20, -71.20, 42.50, -70.90];
  map.fire('moveend');
  await tick(120);
  assert.equal(calls.filter(u => u.includes('bbox=')).length, before, 'search-as-I-move waits ~300ms');
  await tick(250);
  const mid = calls.filter(u => u.includes('bbox=')).length;
  assert.ok(mid > before, calls.filter(u => u.includes('/api/map/points')).join('\n'));
  map._box = [42.21, -71.19, 42.49, -70.91];
  map.fire('moveend');
  await tick(400);
  assert.equal(calls.filter(u => u.includes('bbox=')).length, mid, 'a nearly unchanged view does not refetch');
});

test('the viewing pill follows /api/neighborhoods/resolve and desktop starts search-as-I-move on', async t => {
  const phone = boot();
  t.after(phone.close);
  await tick(500);
  const pill = phone.w.document.getElementById('slmViewing');
  assert.equal(pill.hidden, false);
  assert.match(pill.textContent, /Viewing/);
  assert.match(pill.textContent, /South End/);
  assert.match(phone.w.document.getElementById('slmViewingGuide').textContent, /Open South End guide/);
  assert.equal(phone.w.document.getElementById('slmSearchMove').checked, false);
  assert.ok(phone.calls.some(u => u.includes('/api/neighborhoods/resolve?lat=')));
  phone.close();
  const desk = boot({desktop: true});
  t.after(desk.close);
  await tick(40);
  assert.equal(desk.w.document.getElementById('slmSearchMove').checked, true);
});

test('a venue page shows ← Back to map only for a safe map return', async t => {
  const html = '<a id="slvBackMap" class="slv-back" href="/map" hidden>← Back to map</a>';
  function page(url, store) {
    const dom = new JSDOM('<!doctype html><html><body>' + html + '</body></html>', {url, runScripts: 'outside-only'});
    const w = dom.window;
    if (store) w.sessionStorage.setItem('sl-map-return', store);
    w.eval(read('js/sl-global-discovery.js'));
    if (w.document.readyState === 'loading') w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    return dom;
  }
  const ret = '/map?neighborhood=south-end&focus=venue:v1&bbox=42.33000,-71.08000,42.35000,-71.06000';
  const direct = page('https://scenelink.test/venues/photo-bar?return=' + encodeURIComponent(ret));
  t.after(() => direct.window.close());
  const bar = direct.window.document.getElementById('slvBackMap');
  assert.equal(bar.hidden, false);
  assert.equal(bar.textContent, '← Back to map');
  assert.equal(bar.getAttribute('href'), ret);
  for (const bad of ['https://evil.test/map', '//evil.test/map', '/explore?neighborhood=south-end', '/\\evil', 'javascript:alert(1)']) {
    const dom = page('https://scenelink.test/venues/photo-bar?return=' + encodeURIComponent(bad));
    t.after(() => dom.window.close());
    assert.equal(dom.window.document.getElementById('slvBackMap').hidden, true, bad);
  }
  const stored = page('https://scenelink.test/venues/photo-bar', ret);
  t.after(() => stored.window.close());
  assert.equal(stored.window.document.getElementById('slvBackMap').hidden, false);
  assert.equal(stored.window.document.getElementById('slvBackMap').getAttribute('href'), ret);
  const plain = page('https://scenelink.test/venues/photo-bar');
  t.after(() => plain.window.close());
  assert.equal(plain.window.document.getElementById('slvBackMap').hidden, true);
});

test('the compact mobile header keeps a menu control and the map page still lists places without tiles', async t => {
  const body = read('map.html').match(/<body[^>]*>([\s\S]*)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM('<!doctype html><html><body>' + body + '</body></html>', {url: 'https://scenelink.test/map?q=museum', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window;
  t.after(() => w.close());
  const calls = [];
  w.fetch = async url => { calls.push(String(url)); return new Response(JSON.stringify(POINTS), {status: 200, headers: {'Content-Type': 'application/json'}}); };
  w.eval(read('js/sl-map-explorer.js'));
  await tick(200);
  // The shared site header replaced the map page's own menu toggle; its menu button
  // opens the shared slide-out menu.
  assert.equal(w.document.getElementById('slmNavToggle'), null);
  w.eval(read('js/sl-header.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const toggle = w.document.querySelector('#slHeader [data-slh-menu]');
  assert.equal(toggle.getAttribute('aria-controls'), 'slhDrawer');
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(w.document.getElementById('slhDrawer').hidden, false);
  assert.match(w.document.getElementById('slmList').textContent, /Photo Bar/);
  assert.match(w.document.getElementById('slmMapNote').textContent, /listed instead/);
  assert.ok(calls.some(u => u.includes('/api/map/points') && u.includes('q=museum')));
  assert.match(read('map.html'), /Search as I move/);
  assert.match(read('map.html'), /← Close/);
});

test('map → list → map toggle keeps filters, restores the map and supports the back button', async t => {
  const {w, close} = boot();
  t.after(close);
  await tick(80);
  w.document.querySelector('[data-slm-hood="south-end"]').click();
  await tick(60);
  const app = w.document.getElementById('slMapApp'), toggle = w.document.getElementById('slmSheetToggle');
  const search = w.location.search;
  toggle.click();
  assert.equal(app.classList.contains('slm-sheet-open'), true);
  assert.equal(toggle.getAttribute('aria-label'), 'Show map');
  assert.equal(w.history.state && w.history.state.slmView, 'list');
  toggle.click();
  await tick(60);
  assert.equal(app.classList.contains('slm-sheet-open'), false, 'toggle returns to the map');
  assert.equal(toggle.getAttribute('aria-label'), 'Show list');
  assert.equal(w.location.search, search, 'filters are kept');
  toggle.click();
  w.history.back();
  await tick(60);
  assert.equal(app.classList.contains('slm-sheet-open'), false, 'back button returns to the map');
  // The toggle sits outside the map overlays so nothing can cover it.
  assert.equal(toggle.closest('.slm-mapwrap'), null);
  assert.equal(w.document.querySelector('.slm-mapwrap #slmFit, .slm-mapwrap #slmAskArea, .slm-mapwrap #slmSearchMove'), null);
});

test('the Map/List toggle is centered without a transform (iOS tap reset it and the click missed)', () => {
  const css = read('css/sl-map-explorer.css');
  const rules = [...css.matchAll(/\.slm-sheet-toggle\{([^}]*)\}/g)].map(m => m[1]);
  const last = rules.filter(r => /position:fixed/.test(r)).pop();
  assert.ok(last, 'fixed toggle rule');
  assert.match(last, /transform:none!important/);
  assert.match(last, /margin:0 auto/);
});
