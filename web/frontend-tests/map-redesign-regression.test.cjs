'use strict';
// Regression tests for /map: All Boston bounds clamping, venue graphics on cards/popups/preview,
// unverified hours never showing "Open now", sort/reset controls, and back-button filter restoration.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));

const NEIGHBORHOODS = [
  { slug: 'south-end', name: 'South End', is_featured: true, sort_order: 1, aliases: [], has_page: true, center: { lat: 42.341, lng: -71.071 }, bbox: { sw_lat: 42.33, sw_lng: -71.08, ne_lat: 42.35, ne_lng: -71.06 }, counts: { venues: 30 } },
  { slug: 'back-bay', name: 'Back Bay', is_featured: true, sort_order: 2, aliases: [], has_page: true, center: { lat: 42.35, lng: -71.08 }, bbox: { sw_lat: 42.34, sw_lng: -71.09, ne_lat: 42.36, ne_lng: -71.07 }, counts: { venues: 25 } },
];
const SOUTH_END = {
  found: true, slug: 'south-end', name: 'South End', has_page: true,
  geojson: { type: 'Polygon', coordinates: [[[-71.08, 42.33], [-71.06, 42.33], [-71.06, 42.35], [-71.08, 42.33]]] },
  bbox: NEIGHBORHOODS[0].bbox,
};

const VENUES_WITH_OUTLIERS = [
  {
    kind: 'venue', id: 'v-verified', slug: 'verified-bar', name: 'Verified Bar', category: 'bars', cuisine: 'Cocktails',
    neighborhood: 'South End', lat: 42.341, lng: -71.071, open_now_status: 'open', hours_verified: true,
    thumbnail_url: 'https://cdn.example.test/verified-bar.jpg',
    photo_credit: { text: 'Photo via venue website', source_url: 'https://verifiedbar.example' },
    url: '/venues/verified-bar',
  },
  {
    kind: 'venue', id: 'v-unverified', slug: 'unverified-bistro', name: 'Unverified Bistro', category: 'dining', cuisine: 'Italian',
    neighborhood: 'South End', lat: 42.344, lng: -71.069, open_now_status: 'open', hours_verified: false,
    thumbnail_url: null, url: '/venues/unverified-bistro',
  },
  {
    kind: 'venue', id: 'v-outlier-paris', slug: 'bad-coord-spot', name: 'Bad Coord Spot', category: 'nightlife',
    neighborhood: 'Back Bay', lat: 48.8566, lng: 2.3522, open_now_status: 'unknown', hours_verified: false,
    thumbnail_url: '/api/photo?name=places/bad/photos/1', url: '/venues/bad-coord-spot',
  },
  {
    kind: 'venue', id: 'v-outlier-zero', slug: 'null-island-cafe', name: 'Null Island Cafe', category: 'cafes',
    neighborhood: 'Back Bay', lat: 0, lng: 0, open_now_status: 'unknown', hours_verified: false,
    thumbnail_url: null, url: '/venues/null-island-cafe',
  },
];

function bootMap({ url = 'https://scenelink.test/map' } = {}) {
  const body = read('map.html').match(/<body[^>]*>([\s\S]*)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM('<!doctype html><html><body>' + body + '</body></html>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const fitCalls = [];
  const setViewCalls = [];
  let mapInitOpts = null;

  const L = {
    divIcon: o => o,
    tileLayer() { const t = { on() { return t; }, addTo() { return t; }, setUrl() {} }; return t; },
    Control: { extend(proto) { return function () { this.options = proto.options; Object.assign(this, proto); this.addTo = map => { map.getContainer().appendChild(this.onAdd(map)); return this; }; }; } },
    DomUtil: { create(tag, cls, parent) { const n = w.document.createElement(tag); n.className = cls || ''; if (parent) parent.appendChild(n); return n; } },
    DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} },
    latLngBounds(pts) {
      const lats = pts.map(p => p[0]), lngs = pts.map(p => p[1]);
      const sw = [Math.min(...lats), Math.min(...lngs)];
      const ne = [Math.max(...lats), Math.max(...lngs)];
      return {
        _sw: sw, _ne: ne,
        pad() { return this; },
        getNorthEast() { return { lat: ne[0], lng: ne[1], equals: () => false }; },
        getSouthWest() { return { lat: sw[0], lng: sw[1] }; },
        getCenter() { return { lat: (sw[0] + ne[0]) / 2, lng: (sw[1] + ne[1]) / 2 }; },
      };
    },
    layerGroup() {
      const el = w.document.createElement('div');
      const g = { _layers: [], _el: el, addTo(map) { map.getContainer().appendChild(el); return g; }, clearLayers() { g._layers = []; el.replaceChildren(); }, eachLayer(fn) { g._layers.slice().forEach(fn); } };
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
        addTo(group) { group._layers.push(m); group._el.appendChild(el); el.addEventListener('click', () => m.fire('click')); return m; },
      };
      return m;
    },
    geoJSON(_data, opts) {
      const style = opts && opts.style ? opts.style() : {};
      const el = w.document.createElement('div');
      el.className = style.className || 'slm-boundary';
      const layer = { _el: el, addTo(map) { map.getContainer().appendChild(el); return layer; } };
      return layer;
    },
    map(container, opts) {
      mapInitOpts = opts;
      const handlers = {};
      const map = {
        _zoom: opts.zoom || 13,
        _center: { lat: opts.center[0], lng: opts.center[1] },
        _box: [42.22, -71.20, 42.42, -70.98],
        getContainer: () => container,
        getZoom() { return map._zoom; },
        getCenter() { return map._center; },
        getBounds() { return { contains() { return true; }, pad() { return this; }, getSouth: () => map._box[0], getWest: () => map._box[1], getNorth: () => map._box[2], getEast: () => map._box[3] }; },
        setView(ll, z) {
          setViewCalls.push({ ll, z });
          map._center = { lat: ll[0], lng: ll[1] };
          if (Number.isFinite(z)) map._zoom = z;
          map.fire('moveend');
        },
        fitBounds(b, fopts) {
          const sw = Array.isArray(b) ? b[0] : b._sw;
          const ne = Array.isArray(b) ? b[1] : b._ne;
          fitCalls.push({ sw, ne, opts: fopts });
          const span = Math.max(Math.abs(ne[0] - sw[0]), Math.abs(ne[1] - sw[1]));
          map._zoom = span > 1 ? 2 : (fopts && fopts.maxZoom ? Math.min(13, fopts.maxZoom) : 13);
          map._center = { lat: (sw[0] + ne[0]) / 2, lng: (sw[1] + ne[1]) / 2 };
          map.fire('moveend');
        },
        project(ll) { return { x: ll[0] * 10000, y: ll[1] * 10000 }; },
        on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
        fire(name) { (handlers[name] || []).slice().forEach(fn => fn()); },
        removeLayer(layer) { if (layer && layer._el) layer._el.remove(); },
        invalidateSize() {},
        closePopup() {},
      };
      return map;
    },
  };

  w.SLLeaflet = { load: () => Promise.resolve(L), core: () => Promise.resolve(L) };
  w.fetch = async reqUrl => {
    const u = String(reqUrl);
    let data = { venues: VENUES_WITH_OUTLIERS, events: [], coverage: { venues: { total: 4, with_coords: 4, without_coords: 0 }, events: { total: 0, with_coords: 0, without_coords: 0 } }, total: 4 };
    if (u.includes('/api/neighborhoods/south-end')) data = SOUTH_END;
    else if (u.includes('/api/neighborhoods/resolve')) data = { neighborhood: NEIGHBORHOODS[0] };
    else if (u.includes('/api/neighborhoods')) data = { neighborhoods: NEIGHBORHOODS };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  w.eval(read('js/sl-map-core.js'));
  w.eval(read('js/sl-map-explorer.js'));
  return { w, fitCalls, setViewCalls, getInitOpts: () => mapInitOpts, close: () => w.close() };
}

test('clicking All Boston keeps viewport strictly within Greater Boston even with outlier coordinates', async t => {
  const { w, fitCalls, getInitOpts, close } = bootMap();
  t.after(close);
  await tick(90);

  // Map enforces minZoom and maxBounds so it can never zoom out to the whole world.
  const initOpts = getInitOpts();
  assert.ok(initOpts.minZoom >= 10, 'minZoom prevents world zoom');
  assert.ok(Array.isArray(initOpts.maxBounds), 'maxBounds keeps map anchored to Greater Boston');

  // Select South End, then click "All Boston".
  w.document.querySelector('[data-slm-hood="south-end"]').click();
  await tick(90);
  const beforeCount = fitCalls.length;
  w.document.querySelector('[data-slm-hood=""]').click();
  await tick(90);

  assert.ok(fitCalls.length > beforeCount, 'All Boston triggers fitBounds');
  const lastFit = fitCalls[fitCalls.length - 1];
  assert.ok(lastFit.sw[0] >= 42.1 && lastFit.ne[0] <= 42.6, 'lat bounds stay in Greater Boston: ' + JSON.stringify(lastFit));
  assert.ok(lastFit.sw[1] >= -71.5 && lastFit.ne[1] <= -70.7, 'lng bounds stay in Greater Boston: ' + JSON.stringify(lastFit));
  assert.ok(w.SLMapExplorer.map().getZoom() >= 11, 'zoom never drops to world view');
});

test('venue graphics render on list cards, preview drawer, and popups with real photos or styled category fallbacks', async t => {
  const { w, close } = bootMap();
  t.after(close);
  await tick(90);

  const list = w.document.getElementById('slmList');
  const realImg = list.querySelector('img.slm-thumb[src="https://cdn.example.test/verified-bar.jpg"]');
  assert.ok(realImg, 'real non-Google photo renders on sidebar card');
  assert.match(realImg.getAttribute('onerror') || '', /remove/, 'broken image falls back gracefully');
  assert.equal(list.querySelector('img[src*="/api/photo"]'), null, 'Google photo URL is never rendered on map');

  // Category-themed fallback graphics render for every card without a real photo.
  assert.ok(list.querySelector('.slm-thumb--empty[data-cat="dining"] svg'), 'dining category graphic renders');
  assert.ok(list.querySelector('.slm-thumb--empty[data-cat="nightlife"] svg'), 'nightlife category graphic renders');
  assert.ok(list.querySelector('.slm-thumb--empty[data-cat="cafes"] svg'), 'cafes category graphic renders');

  // Preview card renders photo + credit for verified-bar, and category graphic for unverified-bistro.
  w.document.querySelector('[data-slm-focus="venue:v-verified"]').click();
  const preview = w.document.getElementById('slmPreview');
  assert.ok(preview.querySelector('img.slm-preview-photo[src="https://cdn.example.test/verified-bar.jpg"]'));
  assert.match(preview.textContent, /Photo via venue website/);
  assert.ok(preview.querySelector('a[href^="/plan-with-friends?venue_id="]'), 'Plan with friends action carries venue_id');

  // Popup HTML includes visual graphic wrapper even when no photo exists.
  const popupNoPhoto = w.SLMapExplorer.popupHtml(VENUES_WITH_OUTLIERS[1]);
  assert.match(popupNoPhoto, /slm-popup-photo-wrap/);
  assert.match(popupNoPhoto, /data-cat="dining"/);
  assert.doesNotMatch(popupNoPhoto, /Open now/, 'unverified hours never show Open now in popup');
  assert.match(popupNoPhoto, /Hours unverified/);
});

test('venues with unverified hours never show Open now on the map list or preview', async t => {
  const { w, close } = bootMap();
  t.after(close);
  await tick(90);

  const verifiedRow = w.document.querySelector('[data-slm-focus="venue:v-verified"]').closest('.slm-item');
  const unverifiedRow = w.document.querySelector('[data-slm-focus="venue:v-unverified"]').closest('.slm-item');
  assert.match(verifiedRow.textContent, /Open now/, 'verified open venue shows Open now');
  assert.doesNotMatch(unverifiedRow.textContent, /Open now/, 'unverified venue does NOT show Open now');

  w.document.querySelector('[data-slm-focus="venue:v-unverified"]').click();
  const preview = w.document.getElementById('slmPreview');
  assert.doesNotMatch(preview.textContent, /Open now/, 'preview does NOT show Open now when hours_verified is false');
  assert.match(preview.textContent, /Hours unverified/);
});

test('back-button South End filter restoration and sort/reset controls work', async t => {
  const { w, close } = bootMap({ url: 'https://scenelink.test/map?neighborhood=south-end' });
  t.after(close);
  await tick(90);

  assert.equal(w.SLMapExplorer.state().neighborhood, 'south-end');
  const resetBtn = w.document.getElementById('slmResetAll');
  assert.equal(resetBtn.hidden, false, 'Reset button is visible when neighborhood filter is active');

  // Venue link carries ?return=/map?neighborhood=south-end
  const link = w.document.querySelector('.slm-item-link[href^="/venues/verified-bar"]');
  assert.ok(link);
  assert.match(decodeURIComponent(link.getAttribute('href')), /\/map\?.*neighborhood=south-end/);

  // Sort A-Z orders list alphabetically
  const sort = w.document.getElementById('slmSort');
  sort.value = 'name';
  sort.dispatchEvent(new w.Event('change', { bubbles: true }));
  const names = [...w.document.querySelectorAll('#slmList .slm-item-main strong')].map(el => el.textContent);
  assert.deepEqual(names, names.slice().sort((a, b) => a.localeCompare(b)));

  // Clicking Reset clears filters
  resetBtn.click();
  await tick(60);
  assert.equal(w.SLMapExplorer.state().neighborhood, '');
  assert.equal(resetBtn.hidden, true);
});
