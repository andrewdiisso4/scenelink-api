'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('neighborhood hub uses the shared wordmark header and does not clip the footer', () => {
  const css = read('css/sl-neighborhood.css');
  assert.doesNotMatch(css, /header\s*,\s*main\s*,\s*footer\s*\{[^}]*max-width:\s*960px/);
  assert.match(css, /footer\.sl-footer[\s\S]*max-width:\s*none/);
  const doc = new JSDOM(read('neighborhoods.html')).window.document;
  assert.equal(doc.documentElement.dataset.slDesign, 'unified');
  assert.equal(doc.querySelectorAll('header img.sl-brand-wordmark, header img.slh-wordmark').length, 1);
  assert.equal(doc.querySelectorAll('header img.sl-brand-fullmark').length, 0);
  assert.equal(doc.querySelectorAll('footer.sl-footer').length, 1);
  assert.equal(doc.querySelector('h1').textContent, 'Explore Greater Boston by Neighborhood');
  assert(doc.getElementById('slNbQuery'));
  assert(doc.getElementById('slNbRegions'));
  assert.equal(doc.querySelector('a.sl-nb-btn--gold').getAttribute('href'), '/map');
  const styles = [...doc.querySelectorAll('link[rel="stylesheet"]')];
  assert(styles.at(-1).getAttribute('href').startsWith('/css/sl-design-system.css?'));
});

test('neighborhood guides keep static slugs and a shared dynamic page', () => {
  for (const file of ['neighborhoods/south-end.html', 'neighborhoods/_slug.html']) {
    const doc = new JSDOM(read(file)).window.document;
    assert.equal(doc.querySelectorAll('header img.sl-brand-wordmark, header img.slh-wordmark').length, 1, file);
    assert.equal(doc.querySelectorAll('header img.sl-brand-fullmark').length, 0, file);
    assert(doc.querySelector('[data-neighborhood-page]'), file);
    assert(doc.getElementById('sl-neighborhood-results'), file);
    assert.match(read(file), /sl-neighborhood\.js/);
    assert.match(read(file), /sl-global-discovery\.js/);
    assert.equal(doc.querySelectorAll('footer.sl-footer').length, 1, file);
  }
  assert.equal(new JSDOM(read('neighborhoods/south-end.html')).window.document.querySelector('[data-slug]').getAttribute('data-slug'), 'south-end');
  assert.equal(new JSDOM(read('neighborhoods/_slug.html')).window.document.querySelector('[data-slug]'), null);
  const redirects = read('_redirects');
  assert.match(redirects, /\/neighborhoods\/south-end\s+\/neighborhoods\/south-end\.html\s+200/);
  assert.match(redirects, /\/neighborhoods\/\*\s+\/neighborhoods\/_slug\.html\s+200/);
  assert.match(read('sitemap-pages.xml'), /neighborhoods\/somerville/);
});

test('every neighborhood template has an interactive map section and map scripts', () => {
  const files = [
    'neighborhoods/_slug.html',
    'neighborhoods/back-bay.html',
    'neighborhoods/beacon-hill.html',
    'neighborhoods/cambridge.html',
    'neighborhoods/downtown.html',
    'neighborhoods/fenway.html',
    'neighborhoods/north-end.html',
    'neighborhoods/seaport.html',
    'neighborhoods/south-end.html',
  ];
  assert.equal(files.length, 9);
  for (const file of files) {
    const html = read(file);
    const doc = new JSDOM(html).window.document;
    const hero = doc.getElementById('sl-neighborhood-hero');
    const section = doc.getElementById('slNbMap');
    const canvas = doc.getElementById('slNbMapCanvas');
    const results = doc.getElementById('sl-neighborhood-results');
    assert.ok(section, file);
    assert.equal(section.contains(canvas), true, file);
    assert.equal(canvas.hasAttribute('data-needs-leaflet'), true, file);
    assert.equal(section.querySelector('.sl-nb-map-full').textContent, 'Open full map', file);
    assert.equal(hero.compareDocumentPosition(section) & 4, 4, file);
    assert.equal(section.compareDocumentPosition(results) & 4, 4, file);
    assert.match(html, /js\/sl-perf-loader\.js/);
    assert.match(html, /js\/sl-map-core\.js/);
    assert.match(html, /css\/sl-map-core\.css/);
  }
  const hub = read('neighborhoods.html');
  assert.match(hub, /js\/sl-perf-loader\.js/);
  assert.match(hub, /js\/sl-map-core\.js/);
  const script = read('js/sl-neighborhood.js');
  assert.match(script, /hero_mode === 'photo'/);
  assert.match(script, /preview_photos/);
  assert.match(script, /window\.SLMapCore/);
  assert.match(script, /\.pin\(L,/);
  assert.match(script, /\.clusterIcon\(L,/);
  assert.match(script, /\.previewCard\(/);
  assert.match(script, /L\.geoJSON/);
  assert.match(script, /\/api\/map\/points\?neighborhood=/);
  assert.match(script, /\/venues\//);
});

test('directory cards use a real photo or a boundary silhouette', async () => {
  const dom = new JSDOM('<main id="sl-neighborhood-hub"><ul id="slNbStats"></ul><div id="slNbRegions"></div><p id="slNbStatus"></p><div id="slNbGrid"></div><input id="slNbQuery"></main>', { url: 'https://scenelink.test/neighborhoods', runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({
    neighborhoods: [
      { slug: 'seaport', name: 'Seaport', city: 'Boston', blurb: 'Harbor', region: 'waterfront', region_label: 'Waterfront', counts: { venues: 4 }, top_categories: [], hero_photo_url: 'https://images.scenelink.app/fixtures/harbor.jpg', hero_mode: 'photo', silhouette: 'M10 10L90 10L50 50Z', is_featured: true, sort_order: 1 },
      { slug: 'north-end', name: 'North End', city: 'Boston', blurb: 'Streets', region: 'boston-core', region_label: 'Boston Core', counts: { venues: 2 }, top_categories: [], hero_photo_url: null, hero_mode: 'map', silhouette: 'M12 20L80 18L70 50Z', is_featured: false, sort_order: 2 },
    ],
    regions: [{ id: 'all', label: 'All' }],
    totals: { venues: 6, neighborhoods: 2 },
  }) });
  w.eval(read('js/sl-neighborhood.js'));
  await new Promise(resolve => setTimeout(resolve, 20));
  const cards = [...w.document.querySelectorAll('.sl-nb-card')];
  assert.equal(cards.length, 2);
  assert.equal(cards[0].querySelector('img').getAttribute('src'), 'https://images.scenelink.app/fixtures/harbor.jpg');
  assert.equal(cards[1].querySelector('img'), null);
  assert.equal(cards[1].querySelector('.sl-nb-monogram'), null);
  assert.match(cards[1].querySelector('.sl-nb-silhouette').getAttribute('viewBox') || cards[1].querySelector('svg').getAttribute('viewBox'), /0 0 100 64/);
  assert.match(cards[1].querySelector('path').getAttribute('d'), /^M12 20/);
});

test('a map hero draws the boundary and venue pins link to the venue page', async () => {
  const html = '<main data-neighborhood-page><header class="sl-nb-hero" id="sl-neighborhood-hero"></header><section id="slNbGallery" hidden></section><section id="slNbMap"><a class="sl-nb-map-full" id="slNbMapFull" href="/map">Open full map</a><div id="slNbMapCanvas" data-needs-leaflet></div></section><div id="slNbHops" hidden></div><div id="sl-neighborhood-results"></div></main>';
  const dom = new JSDOM(html, { url: 'https://scenelink.test/neighborhoods/north-end', runScripts: 'outside-only' });
  const w = dom.window;
  const state = { geo: [], pins: [], clusters: [], cards: [], maps: [] };
  const group = () => ({ clearLayers() {}, addTo() { return this; } });
  w.L = {
    map(el) {
      const map = { el, handlers: {}, on(name, fn) { (map.handlers[name] = map.handlers[name] || []).push(fn); return map; }, fitBounds() {}, setView() {}, getZoom() { return 13; }, project() { return { x: 10, y: 10 }; }, invalidateSize() {} };
      state.maps.push(map);
      return map;
    },
    geoJSON(data) { state.geo.push(data); return { addTo() { return this; } }; },
    layerGroup: group,
    marker(ll, opts) {
      const marker = { ll, opts, popup: '', bindPopup(html) { marker.popup = html; return marker; }, on() { return marker; }, addTo() { return marker; } };
      return marker;
    },
    latLngBounds() { return { pad() { return this; }, getCenter() { return [42.36, -71.05]; } }; },
    divIcon: spec => spec,
  };
  w.SLMapCore = {
    pin(L, spec) { state.pins.push(spec); return spec; },
    clusterIcon(L, count) { state.clusters.push(count); return { count }; },
    previewCard(spec) { state.cards.push(spec); return '<article>' + spec.href + '</article>'; },
    previewOnHover(marker) { return marker; },
    decorate() {},
    categories: { cafes: true },
    categoryOf() { return 'cafes'; },
    status() {},
  };
  w.SLLeaflet = { load: () => Promise.resolve(w.L) };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  const area = {
    found: true, slug: 'north-end', name: 'North End', city: 'Boston', blurb: 'Streets', region: 'boston-core', region_label: 'Boston Core',
    counts: { venues: 1 }, top_categories: [], hero_photo_url: null, hero_mode: 'map',
    geojson: { type: 'Polygon', coordinates: [[[-71.06, 42.36], [-71.05, 42.36], [-71.05, 42.37], [-71.06, 42.36]]] },
    bbox: { sw_lat: 42.36, sw_lng: -71.06, ne_lat: 42.37, ne_lng: -71.05 }, center: { lat: 42.365, lng: -71.055 },
    preview_photos: [
      { url: 'https://images.scenelink.app/fixtures/a.jpg', venue_name: 'Alpha', venue_slug: 'alpha' },
      { url: 'https://images.scenelink.app/fixtures/b.jpg', venue_name: 'Beta', venue_slug: 'beta' },
    ],
  };
  w.fetch = url => {
    const path = String(url);
    const body = path.includes('/api/map/points')
      ? { venues: [{ kind: 'venue', id: '1', slug: 'alpha', name: 'Alpha', lat: 42.364, lng: -71.054, thumbnail_url: 'https://images.scenelink.app/fixtures/a.jpg', category: 'cafes', neighborhood: 'North End', url: '/venues/alpha' }], events: [] }
      : path.includes('/api/neighborhoods/north-end') ? area : { neighborhoods: [area], totals: { venues: 1 } };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  };
  w.eval(read('js/sl-neighborhood.js'));
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.ok(w.document.getElementById('slNbHeroMap'));
  assert.equal(w.document.querySelector('.sl-nb-hero-photo'), null);
  assert.equal(state.geo.length >= 1, true);
  assert.equal(state.pins.length, 1);
  assert.equal(state.cards[0].href, '/venues/alpha');
  assert.match(state.cards[0].name, /Alpha/);
  const shots = [...w.document.querySelectorAll('#slNbGallery a.sl-nb-shot')];
  assert.deepEqual(shots.map(node => node.getAttribute('href')), ['/venues/alpha', '/venues/beta']);
  assert.equal(shots[0].querySelector('.sl-nb-shot-name').textContent, 'Alpha');
  assert.equal(w.document.getElementById('slNbMapFull').getAttribute('href'), '/map?neighborhood=north-end');
});
