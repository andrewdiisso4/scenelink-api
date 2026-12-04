'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 25));
const reply = body => ({ ok: true, status: 200, json: async () => body });
const venue = (id, name = id) => ({ id, name, type: 'bar', lat: 42.35, lng: -71.06, source: 'Synthetic test fixture' });
const isMapRequest = url => new URL(url, 'https://scenelink.test').pathname === '/api/venues/map';
function catalogReply(url, rows, listPageSize = Infinity) {
  const query = new URL(url, 'https://scenelink.test').searchParams;
  const offset = Number(query.get('offset') || 0), limit = Number(query.get('limit') || 100);
  const size = isMapRequest(url) ? limit : Math.min(limit, listPageSize);
  const venues = rows.slice(offset, offset + size);
  return reply({venues, total:rows.length, offset, has_more:offset + venues.length < rows.length});
}
function leaflet(w) {
  const state = { panOptions: [], maps: 0, markers: new Set(), tileOptions: null, zooms: 0, bounds: [], pans: [], cameraEvents: [] };
  const events = {}, tileEvents = {};
  state.viewport = [42.3,-71.2,42.4,-71]; state.move = () => events.moveend && events.moveend(); state.tileFail = () => tileEvents.tileerror();
  const map = { on(name, fn) { events[name] = fn; }, getBounds() { const b = state.viewport; return {getSouth:()=>b[0],getWest:()=>b[1],getNorth:()=>b[2],getEast:()=>b[3]}; }, removeLayer: marker => { marker.getElement().remove(); state.markers.delete(marker); }, invalidateSize() { state.cameraEvents.push('resize'); }, fitBounds(points) { state.cameraEvents.push('fit'); state.bounds.push(points.map(point => Array.from(point))); }, panTo(point, options) { state.cameraEvents.push('pan'); state.pans.push(Array.from(point)); state.panOptions.push(options); }, setView() {}, remove() {}, zoomIn() { state.zooms++; }, zoomOut() {} };
  const L = {
    map() { state.maps++; return map; },
    tileLayer(url, options) {
      state.tileUrl = url; state.tileOptions = options;
      function completeVisibleTiles() { tileEvents.loading?.(); w.queueMicrotask(() => tileEvents.load?.()); }
      return {addTo() { completeVisibleTiles(); return this; }, on(name, fn) { tileEvents[name] = fn; return this; },
        redraw() { state.redraws = (state.redraws || 0) + 1; completeVisibleTiles(); }};
    },
    divIcon: x => x,
    marker(point, options) {
      const element = w.document.createElement('div'), handlers = {};
      element.className = options.icon.className;
      element.innerHTML = options.icon.html;
      element.tabIndex = options.keyboard ? 0 : -1;
      const marker = {
        options, point,
        addTo() { state.markers.add(marker); w.document.getElementById('slMapCanvas').appendChild(element); return marker; },
        on(name, handler) { handlers[name] = handler; return marker; },
        fire(name) { handlers[name]?.(); },
        getElement() { return element; },
        setZIndexOffset(value) { marker.zIndexOffset = value; }
      };
      element.addEventListener('click', () => marker.fire('click'));
      // Leaflet's DOM bridge translates Enter activation to a click event.
      element.addEventListener('keypress', e => { if(e.key === 'Enter') marker.fire('click'); });
      return marker;
    },
    latLngBounds: x => x
  };
  return { L, state };
}
function harness(page, fetch, search = '', withMap = true) {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(read(page + '.html'), { url: 'https://scenelink.test/' + page + search, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window, fake = leaflet(w), mapCalls = [];
  w.fetch = async (url, options) => {
    if (isMapRequest(url)) mapCalls.push(url);
    const response = await fetch(url, options);
    if (!isMapRequest(url) || !response.ok) return response;
    const body = await response.json();
    if (!body || !Array.isArray(body.venues)) return {...response, json:async () => body};
    const offset = Number(new URL(url, 'https://scenelink.test').searchParams.get('offset') || 0);
    // Older fixtures omitted map pagination metadata. Keep their supplied rows,
    // but deliver the real map endpoint's explicit paging contract to its owner.
    return {...response, json:async () => ({...body, offset,
      total:Number.isInteger(body.total) ? body.total : body.venues.length,
      has_more:typeof body.has_more === 'boolean' ? body.has_more : offset + body.venues.length < body.total})};
  };
  w.AbortController = AbortController;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  if (withMap) {
    w.L = fake.L;
    const css = w.document.createElement('link'); css.rel = 'stylesheet'; css.dataset.slLeaflet = 'true'; css.dataset.slLeafletState = 'ready';
    w.document.head.appendChild(css);
  }
  for (const script of ['sl-connected-api', 'sl-perf-loader', 'sl-discovery-map', 'sl-discovery-filters', 'sl-venue-detail', page === 'explore' ? 'explore-premium' : 'nightlife-explore-match']) w.eval(read('js/' + script + '.js'));
  return { dom, w, errors, fake, mapCalls };
}
for (const page of ['explore', 'nightlife']) {
  test(page + ': actual map movement before venue loading is not replaced by initial result bounds', async () => {
    const pending = [];
    const h = harness(page, url => new Promise(resolve => pending.push({url, resolve})));
    try {
      await tick();
      h.w.document.getElementById('slMapCanvas').dispatchEvent(new h.w.Event('pointerdown'));
      pending.forEach(request => request.resolve(reply({ venues: [{ ...venue('quincy'), lat: 42.2529, lng: -71.0023 }], total: 1 }))); await tick();
      h.w.document.querySelector('[data-view="list"]').click(); h.w.document.querySelector('[data-view="map"]').click(); await tick();
      assert.equal(h.fake.state.bounds.length, 0);
      h.w.__slExploreData.showVenue('quincy');
      assert.deepEqual(h.fake.state.pans, [[42.2529, -71.0023]], 'a later explicit venue selection remains actionable');
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': List during map loading defers the Quincy camera until Map is shown', async () => {
    const h = harness(page, async () => reply({ venues: [{ ...venue('quincy'), lat: 42.2529, lng: -71.0023 }], total: 1 }), '', false);
    try {
      await tick(); h.w.document.querySelector('[data-view="list"]').click();
      h.w.L = h.fake.L;
      h.w.document.querySelector('script[data-sl-leaflet]').dispatchEvent(new h.w.Event('load'));
      h.w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new h.w.Event('load')); await tick();
      assert(h.w.document.getElementById('slListView').classList.contains('active'));
      assert.equal(h.fake.state.bounds.length, 0);
      h.w.document.querySelector('[data-view="map"]').click(); await tick();
      assert.deepEqual(JSON.parse(JSON.stringify(h.fake.state.bounds)), [[[42.2529, -71.0023]]]);
      const fitted = h.fake.state.cameraEvents.indexOf('fit');
      assert.equal(h.fake.state.cameraEvents[fitted - 1], 'resize');
      h.w.document.getElementById('slMapCanvas').dispatchEvent(new h.w.Event('pointerdown'));
      h.w.document.querySelector('[data-view="list"]').click(); h.w.document.querySelector('[data-view="map"]').click(); await tick();
      assert.equal(h.fake.state.bounds.length, 1, 'returning to Map respects an established or manually moved camera');
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  for (const selectInList of [false, true]) test(page + ': a venue selected before map readiness is centered ' + (selectInList ? 'on return from List' : 'when Map becomes ready'), async () => {
    const h = harness(page, async () => reply({ venues: [venue('downtown'), { ...venue('quincy'), lat: 42.2529, lng: -71.0023 }], total: 2 }), '', false);
    try {
      await tick();
      if (selectInList) h.w.document.querySelector('[data-view="list"]').click();
      h.w.__slExploreData.showVenue('quincy');
      h.w.L = h.fake.L;
      h.w.document.querySelector('script[data-sl-leaflet]').dispatchEvent(new h.w.Event('load'));
      h.w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new h.w.Event('load')); await tick();
      if (selectInList) {
        assert.equal(h.fake.state.pans.length, 0);
        h.w.document.querySelector('[data-view="map"]').click(); await tick();
      }
      assert.deepEqual(h.fake.state.pans, [[42.2529, -71.0023]]);
      assert.equal(h.fake.state.bounds.length, 0, 'the selected venue wins over the full result bounds');
      const panned = h.fake.state.cameraEvents.indexOf('pan'); assert.equal(h.fake.state.cameraEvents[panned - 1], 'resize');
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': delayed map fits the latest located results, not an earlier downtown result', async () => {
    const h = harness(page, async url => reply({ venues: [new URL(url, 'https://scenelink.test').searchParams.get('q') ?
      { ...venue('quincy'), lat: 42.2529, lng: -71.0023 } : venue('downtown')], total: 1 }), '', false);
    try {
      await tick();
      h.w.__slExploreData.showVenue('downtown');
      h.w.document.getElementById('slSearchInput').value = 'Quincy'; h.w.document.getElementById('slSearchBtn').click(); await tick();
      assert.equal(h.fake.state.bounds.length, 0);
      h.w.L = h.fake.L;
      h.w.document.querySelector('script[data-sl-leaflet]').dispatchEvent(new h.w.Event('load'));
      h.w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new h.w.Event('load')); await tick();
      assert.equal(h.fake.state.markers.size, 1);
      assert.equal(h.fake.state.pans.length, 0, 'a selection discarded by a newer query is not restored');
      assert.deepEqual(JSON.parse(JSON.stringify(h.fake.state.bounds)), [[[42.2529, -71.0023]]]);
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': delayed map never fits empty or invalid coordinate bounds', async () => {
    const h = harness(page, async () => reply({ venues: [{ ...venue('unlocated'), lat: null, lng: null }, { ...venue('invalid'), lat: 999, lng: -71 }], total: 2 }), '', false);
    try {
      await tick(); h.w.L = h.fake.L;
      h.w.document.querySelector('script[data-sl-leaflet]').dispatchEvent(new h.w.Event('load'));
      h.w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new h.w.Event('load')); await tick();
      assert.equal(h.fake.state.markers.size, 0); assert.equal(h.fake.state.bounds.length, 0);
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': canonical category filters find later-page venues and modal apply/clear controls the same query', async () => {
    const calls = [];
    const h = harness(page, async url => {
      const query = new URL(url, 'https://scenelink.test').searchParams;
      if (!isMapRequest(url)) calls.push(Object.fromEntries(query));
      return catalogReply(url, query.get('type') && query.get('type') !== 'all' ? [venue('after-first-100', 'Matching venue')] :
        Array.from({ length: 200 }, (_, i) => venue('base-' + i)));
    }, '?q=dinner');
    try {
      await tick();
      h.w.document.querySelector('[data-cat="bar"]').click(); await tick();
      assert.equal(calls.at(-1).type, 'bar'); assert.equal(calls.at(-1).offset, '0');
      assert.equal(h.w.document.querySelector('.sl-list-card').dataset.id, 'after-first-100');
      assert.match(h.w.document.getElementById('slListCount').textContent, /1 of 1 matching venues/);
      assert.equal(h.fake.state.markers.size, 1);
      h.w.document.getElementById('slFilterBtn').click();
      const form = h.w.document.getElementById('slDiscoveryFilters');
      form.elements.namedItem('price_level').value = '2';
      form.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(calls.length, 2, 'cancelled drafts do not issue a query');
      h.w.document.getElementById('slFilterBtn').click();
      assert.equal(form.elements.namedItem('price_level').value, '');
      for (const [key, value] of Object.entries({ type: 'lounge', cuisine: 'Italian', neighborhood: 'Back Bay', vibe: 'cozy', price_level: '2' })) form.elements.namedItem(key).value = value;
      form.dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true })); await tick();
      const query = calls.at(-1);
      assert.equal(query.type, 'lounge'); assert.equal(query.cuisine.toLowerCase(), 'italian');
      assert.equal(query.neighborhood, 'Back Bay'); assert.equal(query.vibe, 'cozy'); assert.equal(query.price_level, '2'); assert.equal(query.q, 'dinner'); assert.equal(query.offset, '0');
      assert(h.w.document.querySelector('[data-cat="lounge"]').classList.contains('active'));
      h.w.document.getElementById('slFilterBtn').click(); h.w.document.getElementById('slFilterReset').click(); await tick();
      assert(['all', undefined].includes(calls.at(-1).type));
      for (const key of ['cuisine', 'neighborhood', 'vibe', 'price_level']) assert.equal(calls.at(-1)[key], undefined);
      assert.equal(calls.at(-1).q, 'dinner'); assert.equal(calls.at(-1).offset, '0');
      assert.equal(h.w.document.querySelectorAll('.sl-list-card').length, 100);
      assert.match(form.querySelector('.sl-filter-unavailable').textContent, /Distance, verified ratings, music genres, open-now status, live attendance and booking availability filters are unavailable/);
      assert.equal(h.w.document.querySelectorAll('[data-genre],#slDistFilters,#slRatFilters,#slVibeFilters,[data-dist],[data-vibe]').length, 0);
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': a changed filter resets pagination and discards old page and filter responses', async () => {
    const pending = [], mapPending = [];
    const h = harness(page, url => new Promise(resolve => (isMapRequest(url) ? mapPending : pending).push({ query: Object.fromEntries(new URL(url, 'https://scenelink.test').searchParams), resolve })));
    try {
      await tick(); pending[0].resolve(reply({ venues: [venue('old')], total: 2, has_more: true }));
      mapPending[0]?.resolve(reply({venues:[venue('old'),venue('old-page')],total:2,has_more:false})); await tick();
      [...h.w.document.querySelectorAll('#slListCards button')].find(button => button.textContent === 'Load more venues').click(); await tick();
      assert.equal(pending[1].query.offset, '1');
      h.w.document.querySelector('[data-cat="bar"]').click();
      assert.equal(h.fake.state.markers.size, 0, 'outdated pins are cleared while the new filter loads');
      h.w.document.querySelector('[data-cat="lounge"]').click(); await tick();
      assert.equal(pending[2].query.offset, '0'); assert.equal(pending[3].query.offset, '0');
      pending[3].resolve(reply({ venues: [venue('newest')], total: 1 }));
      mapPending[2]?.resolve(reply({venues:[venue('newest')],total:1})); await tick();
      pending[1].resolve(reply({ venues: [venue('old-page')], total: 2 })); pending[2].resolve(reply({ venues: [venue('old-filter')], total: 1 }));
      mapPending[1]?.resolve(reply({venues:[venue('old-filter')],total:1})); await tick();
      assert.equal(h.w.document.querySelectorAll('.sl-list-card').length, 1);
      assert.equal(h.w.document.querySelector('.sl-list-card').dataset.id, 'newest');
      assert.match(h.w.document.getElementById('slListCount').textContent, /1 of 1 matching venues/);
      assert.equal(h.fake.state.markers.size, 1); assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  for (const withMap of [false, true]) test(page + ': card selection and detail button work ' + (withMap ? 'with a map' : 'without a map'), async () => {
    const h = harness(page, async url => reply(url.includes('/reviews') ? { reviews: [] } : /\/venues\/selected$/.test(url) ? venue('selected') : { venues: [venue('selected')], total: 1 }), '', withMap);
    try {
      await tick();
      h.w.document.querySelector('[data-view="list"]').click();
      h.w.document.querySelector('.sl-list-card-detail').click();
      if (withMap) {
        assert(h.w.document.getElementById('slVenueWrap').classList.contains('visible'));
        if(page==='explore'){
          const pageLink=h.w.document.getElementById('slCardDetailBtn');
          assert.equal(pageLink.tagName,'A');assert.equal(pageLink.getAttribute('href'),'/venue?venue=selected');
          let followed=false;pageLink.addEventListener('click',e=>{e.preventDefault();followed=true;});pageLink.click();
          assert(followed);assert(!h.w.document.querySelector('.sl-vd-overlay')?.classList.contains('sl-open'),'canonical page navigation does not also open an overlay');
          assert.equal(h.w.document.querySelector('.sl-list-card-name a').getAttribute('href'),'/venue?venue=selected');
          assert.equal(h.w.document.querySelector('.sl-list-view-btn').getAttribute('href'),'/venue?venue=selected');
          assert.deepEqual(h.errors,[]);return;
        }
        h.w.document.getElementById('slCardDetailBtn').click();
      }
      await tick();
      assert(h.w.document.querySelector('.sl-vd-overlay').classList.contains('sl-open'));
      assert.equal(h.w.document.querySelector('.sl-vd-content h1').textContent, 'selected');
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': search finds canonical results beyond first 100 and clears the initial URL query', async () => {
    const calls = [];
    const h = harness(page, async url => {
      const q = new URL(url, 'https://scenelink.test').searchParams.get('q') || '';
      if (!isMapRequest(url)) calls.push(q);
      return catalogReply(url, q ? [venue('beyond-100', 'Contessa')] : Array.from({ length: 250 }, (_, i) => venue('first-' + i)));
    }, '?q=Contessa');
    try {
      await tick();
      assert(h.w.document.getElementById('slListCards').textContent.includes('Contessa'));
      const input = h.w.document.getElementById('slSearchInput');
      input.value = '';
      h.w.document.getElementById('slSearchBtn').click();
      await tick();
      assert.equal(calls.at(-1), '');
      assert.equal(h.w.document.querySelectorAll('.sl-list-card').length, 100);
      input.value = 'canonical alias';
      input.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await tick();
      assert.equal(calls.at(-1), 'canonical alias');
      assert(h.w.document.getElementById('slListCards').textContent.includes('Contessa'), 'server alias results must not be filtered by the local name');
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': a slow initial request cannot replace a newer query or restore its input', async () => {
    const pending = [], mapPending = [];
    const h = harness(page, url => new Promise(resolve => (isMapRequest(url) ? mapPending : pending).push({ url, resolve })), '?q=old');
    try {
      await tick();
      const input = h.w.document.getElementById('slSearchInput');
      input.value = 'new'; h.w.document.getElementById('slSearchBtn').click();
      await tick();
      assert.equal(pending.length, 2);
      pending[1].resolve(reply({ venues: [venue('new', 'New result')], total: 1 }));
      mapPending[1]?.resolve(reply({venues:[venue('new','New result')],total:1}));
      await tick();
      pending[0].resolve(reply({ venues: [venue('old', 'Old result')], total: 1 }));
      mapPending[0]?.resolve(reply({venues:[venue('old','Old result')],total:1}));
      await tick();
      assert.equal(input.value, 'new');
      assert.equal(h.w.document.querySelector('.sl-list-card').dataset.id, 'new');
      assert.equal(h.fake.state.markers.size, 1);
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': empty search removes old pins and later pages remain reachable', async () => {
    const calls = [];
    const h = harness(page, async url => {
      const p = new URL(url, 'https://scenelink.test').searchParams;
      if (!isMapRequest(url)) calls.push({ q: p.get('q'), offset: p.get('offset') });
      return catalogReply(url, p.get('q') === 'missing' ? [] : [venue('first-page'),venue('next-page')], 1);
    });
    try {
      await tick();
      const more = [...h.w.document.querySelectorAll('#slListCards button')].find(button => button.textContent === 'Load more venues');
      assert(more); more.click(); await tick();
      assert.equal(calls.at(-1).offset, '1');
      assert.equal(h.w.document.querySelectorAll('.sl-list-card').length, 2);
      assert.equal(h.fake.state.markers.size, 2);
      h.w.document.getElementById('slSearchInput').value = 'missing'; h.w.document.getElementById('slSearchBtn').click();
      await tick();
      assert.equal(h.fake.state.markers.size, 0);
      assert.equal(h.w.document.querySelectorAll('.sl-list-card').length, 0);
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': late Leaflet initializes once, has attribution, and list/search work through failure and retry', async () => {
    const h = harness(page, async () => reply({ venues: [venue('ready')], total: 1 }), '', false);
    try {
      await tick();
      const w = h.w, scripts = () => w.document.querySelectorAll('script[data-sl-leaflet]');
      assert.equal(scripts().length, 1, 'no observer or scroll is needed on the full-screen page');
      assert.equal(w.document.getElementById('slZoomIn').disabled, true);
      assert.equal(w.document.querySelectorAll('.sl-list-card').length, 1);
      w.document.querySelector('[data-map-list]').click();
      assert(w.document.getElementById('slListView').classList.contains('active'));
      scripts()[0].dispatchEvent(new w.Event('error')); await tick();
      assert.match(w.document.querySelector('.sl-map-status').textContent, /Map unavailable/);
      w.document.querySelector('[data-map-retry]').click(); await tick();
      assert.equal(scripts().length, 1);
      w.L = h.fake.L; scripts()[0].dispatchEvent(new w.Event('load')); await tick();
      assert.equal(h.fake.state.maps, 0, 'JavaScript alone is not map readiness');
      w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new w.Event('load')); await tick();
      assert.equal(h.fake.state.maps, 1);
      assert.equal(h.fake.state.markers.size, 1);
      assert.equal(h.fake.state.bounds.length, 0, 'late loading respects the user-chosen List view');
      assert.match(h.fake.state.tileOptions.attribution, /OpenStreetMap/);
      assert.equal(h.fake.state.tileUrl, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
      assert.equal(h.fake.state.tileOptions.keepBuffer, 0);
      assert.equal(h.fake.state.tileOptions.updateWhenIdle, true);
      assert.equal(h.fake.state.tileOptions.referrerPolicy, 'strict-origin-when-cross-origin');
      assert.match(h.fake.state.tileOptions.attribution, /https:\/\/www.openstreetmap.org\/copyright/);
      assert(w.document.querySelector('[data-map-base-status]').hidden, 'completed tiles clear the basemap loading notice');
      assert(w.document.getElementById('slListView').classList.contains('active'), 'loading does not interrupt the chosen view');
      w.document.querySelector('[data-view="map"]').click(); await tick();
      w.document.getElementById('slZoomIn').click();
      assert.equal(h.fake.state.zooms, 1);
      assert.deepEqual(h.errors, []);
    } finally { h.dom.window.close(); }
  });
  test(page + ': scoped split-layout and bounded card photos are loaded without global legacy overrides', () => {
    const dom = new JSDOM(read(page + '.html'));
    try {
      assert(dom.window.document.querySelector('link[href*="sl-recovery-layout.css"]'));
      assert(dom.window.document.querySelector('#slMapCanvas[data-needs-leaflet]'));
      const style = dom.window.document.createElement('style'); style.textContent = read('css/explore-premium.css') + '\n' + read('css/sl-recovery-layout.css'); dom.window.document.head.appendChild(style);
      const split = dom.window.document.querySelector('.sl-split-layout');
      assert.equal(dom.window.getComputedStyle(split).display, 'flex');
      const image = dom.window.document.createElement('img'); image.className = 'sl-rp-card-img'; split.appendChild(image);
      const computed = dom.window.getComputedStyle(image);
      assert.equal(computed.width, '88px'); assert.equal(computed.height, '88px');
      const list = dom.window.document.getElementById('slListView'); list.classList.add('active');
      assert.equal(dom.window.getComputedStyle(list).position, 'relative');
      assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('.sl-map-toolbar')).position, 'relative');
      assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('.sl-right-panel')).display, 'none');
      assert.equal(dom.window.document.getElementById('slSearchInput').getAttribute('aria-label'), page === 'explore' ? 'Search the venue directory' : 'Search venues');
    } finally { dom.window.close(); }
  });
}
test('Leaflet stylesheet failure cannot report a ready map and CSS-only retry reuses the loaded library', async () => {
  const h = harness('explore', async () => reply({ venues: [venue('ready')], total: 1 }), '', false);
  try {
    await tick();
    h.w.L = h.fake.L;
    h.w.document.querySelector('script[data-sl-leaflet]').dispatchEvent(new h.w.Event('load')); await tick();
    assert.equal(h.fake.state.maps, 0);
    h.w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new h.w.Event('error')); await tick();
    assert.match(h.w.document.querySelector('.sl-map-status').textContent, /Map unavailable/);
    h.w.document.querySelector('[data-map-retry]').click(); await tick();
    assert.equal(h.w.document.querySelectorAll('script[data-sl-leaflet]').length, 0, 'loaded JavaScript is reused');
    assert.equal(h.fake.state.maps, 0, 'an existing window.L does not bypass the stylesheet');
    h.w.document.querySelector('link[data-sl-leaflet]').dispatchEvent(new h.w.Event('load')); await tick();
    assert.equal(h.fake.state.maps, 1); assert.equal(h.fake.state.markers.size, 1);
    assert(h.w.document.querySelector('[data-map-base-status]').hidden); assert.deepEqual(h.errors, []);
  } finally { h.dom.window.close(); }
});
test('sidebar, list and map counts follow the same server filter and clear stale sidebar cards', async () => {
  const h = harness('explore', async url => catalogReply(url, new URL(url, 'https://scenelink.test').searchParams.get('type') ?
    [{ ...venue('filtered'), lat: null, lng: null }] : [venue('initial'), ...Array.from({length:24}, (_,i) => venue('later-' + i))], 1));
  try {
    h.w.eval(read('js/sl-right-panel.js'));
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.match(h.w.document.getElementById('slRightPanelCount').textContent, /1 of 25 matching venues/);
    h.w.document.querySelector('[data-cat="bar"]').click(); await tick();
    assert.match(h.w.document.getElementById('slRightPanelCount').textContent, /1 of 1 matching venues/);
    assert.match(h.w.document.getElementById('slListCount').textContent, /1 of 1 matching venues/);
    assert.match(h.w.document.getElementById('slCrowdCount').textContent, /1 of 1 venues · 0 with coordinates/);
    assert.equal(h.w.document.querySelector('#slRightPanelCards .sl-rp-card').dataset.venueId, 'filtered');
    assert.equal(h.fake.state.markers.size, 0); assert.deepEqual(h.errors, []);
  } finally { h.dom.window.close(); }
});

for (const page of ['explore', 'nightlife']) {
  test(page + ': explicit area search retains query/filters, paginates within bounds, and never refits after pan', async () => {
    const calls = [];
    const h = harness(page, async url => {
      const p = Object.fromEntries(new URL(url, 'https://scenelink.test').searchParams); if (!isMapRequest(url)) calls.push(p);
      return catalogReply(url, [venue('first'),venue('second')], 1);
    }, '?q=dinner&type=bar');
    try {
      await tick(); const initialFits = h.fake.state.bounds.length;
      h.fake.state.move(); await tick();
      assert.equal(calls.length,1, 'movement must not fetch');
      assert.match(h.w.document.querySelector('[data-area-status]').textContent, /Search this area to use the current map bounds/);
      h.w.document.querySelector('[data-area-search]').click(); await tick();
      assert.equal(calls.at(-1).bbox, '42.3,-71.2,42.4,-71');
      assert.equal(calls.at(-1).q,'dinner'); assert.equal(calls.at(-1).type,'bar');
      assert.equal(new URL(h.w.location.href).searchParams.get('bbox'),calls.at(-1).bbox);
      assert.equal(h.fake.state.bounds.length,initialFits);
      [...h.w.document.querySelectorAll('#slListCards button')].find(b=>b.textContent==='Load more venues').click(); await tick();
      assert.equal(calls.at(-1).offset,'1'); assert.equal(calls.at(-1).bbox,calls.at(-2).bbox);
      assert.equal(h.fake.state.markers.size,2);
      h.w.document.querySelector('[data-cat="lounge"]').click(); await tick();
      assert.equal(calls.at(-1).offset,'0'); assert.equal(calls.at(-1).type,'lounge'); assert(calls.at(-1).bbox);
      h.w.document.querySelector('[data-area-clear]').click(); await tick();
      assert(!calls.at(-1).bbox); assert(!new URL(h.w.location.href).searchParams.has('bbox'));
      assert.deepEqual(h.errors,[]);
    } finally { h.dom.window.close(); }
  });
  test(page + ': latest area wins over stale failed request, retry preserves area, and names identify keyboard markers', async () => {
    const pending=[],mapPending=[];
    const h=harness(page,url=>new Promise((resolve,reject)=>(isMapRequest(url)?mapPending:pending).push({url,resolve,reject})));
    try {
      await tick(); pending[0].resolve(reply({venues:[venue('initial')],total:1}));
      mapPending[0]?.resolve(reply({venues:[venue('initial')],total:1})); await tick();
      h.w.document.querySelector('[data-area-search]').click(); await tick();
      h.fake.state.viewport=[42.2,-71.1,42.3,-71]; h.fake.state.move();
      h.w.document.querySelector('[data-area-search]').click(); await tick();
      const newest = {venues:[venue('named','Actual Venue Name'),{...venue('invalid'),lat:999},{...venue('missing'),lat:null}],total:3};
      pending[2].resolve(reply(newest)); mapPending[2]?.resolve(reply(newest)); await tick();
      pending[1].reject(new Error('old failure')); mapPending[1]?.reject(new Error('old map failure')); await tick();
      assert.equal(h.fake.state.markers.size,1);
      const marker=[...h.fake.state.markers][0]; assert.equal(marker.options.title,'Actual Venue Name'); assert.equal(marker.options.alt,'Actual Venue Name'); assert.equal(marker.options.keyboard,true);
      assert.match(h.w.document.getElementById('slListCount').textContent,/3 of 3/);
      assert.equal(new URL(h.w.location.href).searchParams.get('bbox'),'42.2,-71.1,42.3,-71');
      h.w.document.querySelector('[data-area-search]').click(); await tick(); pending[3].reject(new Error('current failure'));
      mapPending[3]?.reject(new Error('current map failure')); await tick();
      assert.equal(h.fake.state.markers.size,0);
      [...h.w.document.querySelectorAll('#slListCards button')].find(b=>/Retry/.test(b.textContent)).click(); await tick();
      assert.equal(new URL(pending[4].url,'https://scenelink.test').searchParams.get('bbox'),'42.2,-71.1,42.3,-71');
      pending[4].resolve(reply({venues:[venue('recovered')],total:1})); await tick();
      if (page === 'explore') {
        h.w.document.querySelector('[data-map-source-retry]').click(); await tick();
        assert.equal(new URL(mapPending[4].url,'https://scenelink.test').searchParams.get('bbox'),'42.2,-71.1,42.3,-71');
        mapPending[4].resolve(reply({venues:[venue('recovered')],total:1})); await tick();
      }
      assert.equal(h.fake.state.markers.size,1); assert.deepEqual(h.errors,[]);
    } finally {h.dom.window.close();}
  });
  test(page + ': tile errors offer list and explicit retry without replacing provider or requesting location', async () => {
    const h=harness(page,async()=>reply({venues:[venue('one')],total:1}));
    try {
      let locations=0; h.w.navigator.geolocation={getCurrentPosition(){locations++;}};
      await tick(); h.fake.state.tileFail();
      assert.match(h.w.document.querySelector('.sl-map-status').textContent,/Map tiles unavailable/);
      h.w.document.querySelector('[data-map-list]').click();
      assert(h.w.document.getElementById('slListView').classList.contains('active'));
      h.w.document.querySelector('[data-map-retry]').click(); assert.equal(h.fake.state.redraws,1); await tick();
      assert.equal(h.w.document.querySelector('[data-map-base-status]').hidden,true,'retry is complete only after the successful tile load');
      assert.equal(h.fake.state.maps,1); assert.equal(locations,0); assert.equal(h.fake.state.markers.size,1);
      assert.deepEqual(h.errors,[]);
    } finally {h.dom.window.close();}
  });
  test(page + ': URL bounds restore the selected area and venue detail close/back retain it', async () => {
    const calls=[];
    const h=harness(page,async url=>{if(!isMapRequest(url))calls.push(url);return reply(url.includes('/reviews')?{reviews:[]}:url.includes('/venues/one')?venue('one'):{venues:[venue('one')],total:1});},'?bbox=42.3,-71.2,42.4,-71');
    try {
      await tick(); assert.equal(h.fake.state.bounds.length,1);
      assert.equal(new URL(calls[0],'https://scenelink.test').searchParams.get('bbox'),'42.3,-71.2,42.4,-71');
      await h.w.SLVenueDetail.open('one'); await tick();
      assert(h.w.document.querySelector('.sl-vd-overlay').classList.contains('sl-open'));
      h.w.history.back(); await tick();
      assert(!h.w.document.querySelector('.sl-vd-overlay').classList.contains('sl-open'));
      assert.equal(new URL(h.w.location.href).searchParams.get('bbox'),'42.3,-71.2,42.4,-71');
      await h.w.SLVenueDetail.open('one'); await tick(); h.w.SLVenueDetail.close(); await tick();
      assert(!h.w.document.querySelector('.sl-vd-overlay').classList.contains('sl-open'));
      assert.equal(new URL(h.w.location.href).searchParams.get('bbox'),'42.3,-71.2,42.4,-71'); assert.deepEqual(h.errors,[]);
    } finally {h.dom.window.close();}
  });
}
for (const page of ['explore','nightlife']) test(page + ': history restores query and area together; malformed bounds never reach API', async () => {
  const calls=[];
  const h=harness(page,async url=>{if(!isMapRequest(url))calls.push(Object.fromEntries(new URL(url,'https://scenelink.test').searchParams));return reply({venues:[venue('history')],total:1});},'?bbox=bad');
  try {
    await tick(); assert(!calls[0].bbox);
    h.w.history.pushState({},'', '?q=new&type=lounge&bbox=42.2,-71.2,42.4,-71');
    h.w.dispatchEvent(new h.w.PopStateEvent('popstate')); await tick();
    assert.equal(calls.at(-1).q,'new'); assert.equal(calls.at(-1).type,'lounge'); assert.equal(calls.at(-1).bbox,'42.2,-71.2,42.4,-71');
    assert.equal(h.w.document.getElementById('slSearchInput').value,'new');
    h.w.history.back(); await tick();
    assert(!calls.at(-1).bbox); assert(!calls.at(-1).q);
    const count=calls.length; h.fake.state.viewport=[42.3,181,42.4,182];
    h.w.document.querySelector('[data-area-search]').click(); await tick();
    assert.equal(calls.length,count); assert.match(h.w.document.querySelector('[data-area-status]').textContent,/world boundary/);
    assert.deepEqual(h.errors,[]);
  } finally {h.dom.window.close();}
});
for (const page of ['explore','nightlife']) test(page + ': canonical coordinate pipeline rejects coercion and range errors, preserves real decimal/zero coordinates', async () => {
  const invalid = [null, undefined, '', ' ', '\t\n', true, false, [], [42], {}, {valueOf:()=>42}, '0x2a', '0b10', '0o10', '42north', 'Infinity', 'NaN', '1e999', NaN, Infinity, -Infinity];
  const records = invalid.flatMap((value,i) => [{...venue('bad-lat-'+i),lat:value}, {...venue('bad-lng-'+i),lng:value}]);
  records.push(...[{lat:90.01,lng:0},{lat:-90.01,lng:0},{lat:0,lng:180.01},{lat:0,lng:-180.01},{lat:'91',lng:'0'},{lat:'0',lng:'-181'}].map((point,i)=>({...venue('range-'+i),...point})));
  const valid = [
    {id:'zero',lat:0,lng:0}, {id:'decimal',lat:' 42.3500 ',lng:' -71.0600 '},
    {id:'boundary',lat:'90',lng:'180'}, {id:'negative-boundary',lat:-90,lng:-180},
    {id:'fraction',lat:'.5',lng:'-.5'}, {id:'exponent',lat:'4.235e1',lng:'-7.106e1'},
    {id:'signed-zero',lat:'+0',lng:'-0'}
  ];
  records.push(...valid.map(point=>({...venue(point.id),...point})));
  const h=harness(page,async()=>reply({venues:records,total:records.length}));
  try {
    await tick();
    const markers=[...h.fake.state.markers]; assert.equal(markers.length,valid.length);
    assert.deepEqual(markers.map(m=>m.options.title).sort(),valid.map(v=>v.id).sort());
    for (const point of valid) {
      const marker=markers.find(m=>m.options.title===point.id);
      assert(marker.point[0] === Number(point.lat) && marker.point[1] === Number(point.lng), point.id);
    }
    assert.equal(h.w.document.querySelectorAll('.sl-list-card').length,records.length,'unlocated records remain available in the list');
    const normalized = h.w.__slExploreData.getVenues();
    for (const v of normalized.filter(v=>v.id.startsWith('bad-')||v.id.startsWith('range-'))) {
      assert.equal(v.lat,null,v.id); assert.equal(v.lng,null,v.id);
    }
    assert.match(h.w.document.getElementById('slCrowdCount').textContent,/7 with coordinates/);
    assert.deepEqual(h.errors,[]);
  } finally {h.dom.window.close();}
});

for (const explicit of ['', 'name']) test('explore preserves server ordering across search pages with sort '+(explicit||'default'), async()=>{
 const calls=[];const h=harness('explore',async url=>{
  const q=new URL(url,'https://scenelink.test').searchParams;if(!isMapRequest(url))calls.push(Object.fromEntries(q));
  return catalogReply(url,[venue('exact','Zebra Cafe'),venue('related','A Related Cafe'),venue('later','B Later Cafe')],2);
 },'?q=Zebra'+(explicit?'&sort='+explicit:''));
 try{
  await tick();assert.equal(calls[0].sort,explicit||'relevance');
  assert.deepEqual(Array.from(h.w.__slExploreData.getFiltered(),v=>v.id),['exact','related'], 'the visible list retains its first server page even when the map owns more rows');
  assert.deepEqual(Array.from(h.w.document.querySelectorAll('#slListCards .sl-list-card'),card=>card.dataset.id),['exact','related']);
  h.w.document.querySelector('#slVenuePagination button').click();await tick();
  assert.equal(calls.at(-1).sort,explicit||'relevance');assert.equal(calls.at(-1).offset,'2');
  assert.deepEqual(Array.from(h.w.__slExploreData.getFiltered(),v=>v.id),['exact','related','later']);
  await h.w.__slExploreData.setSearch('');await tick();assert.equal(calls.at(-1).sort,explicit||'name');assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

for (const page of ['explore', 'nightlife']) {
  const nearbyButton = h => h.w.document.querySelector('[data-nearby-toggle]');
  const status = h => h.w.document.querySelector('[data-nearby-status]').textContent;
  const cardIds = h => [...h.w.document.querySelectorAll('#slListCards .sl-list-card')].map(card => card.dataset.id);
  const far = {...venue('far'),lat:42.42,lng:-71.16};
  const near = {...venue('near'),lat:'42.3602',lng:'-71.0588'};
  const nearer = {...venue('nearer'),lat:42.36001,lng:-71.05889};
  const invalid = {...venue('invalid-distance'),lat:'  ',lng:null};
  test(page + ': opt-in Nearby sorts only loaded matching venues and never moves map or sends the location', async () => {
    const calls = [];
    const h = harness(page, async url => {
      if (!isMapRequest(url)) calls.push(url);
      return catalogReply(url,[far,invalid,near,nearer],3);
    });
    try {
      let requests = 0, succeed;
      h.w.navigator.geolocation = { getCurrentPosition(ok,_err,options){requests++;succeed=ok;assert.equal(options.maximumAge,0);assert.equal(options.enableHighAccuracy,false);} };
      await tick();
      assert.equal(requests,0);
      const camera = [...h.fake.state.cameraEvents];
      const startingUrl = h.w.location.href;
      h.w.document.querySelector('#slSearchLoc').click();
      h.w.document.querySelector('#slLocateBtn').click();
      assert.equal(requests,1);
      assert.equal(h.w.document.activeElement,nearbyButton(h));
      assert.match(status(h), /Finding/);
      succeed({coords:{latitude:42.36,longitude:-71.0589}});
      assert(h.w.document.getElementById('slListView').classList.contains('active'));
      assert.match(status(h), /Loaded results sorted by approximate straight-line distance/);
      assert.deepEqual(cardIds(h), ['near','far','invalid-distance']);
      assert.match(h.w.document.querySelector('.sl-list-card[data-id="near"] .sl-list-card-dist').textContent, /Under 0.1 mi/);
      assert.match(h.w.document.querySelector('.sl-list-card[data-id="invalid-distance"] .sl-list-card-dist').textContent, /Distance unavailable/);
      assert.deepEqual(h.fake.state.cameraEvents, camera);
      assert.equal(h.w.location.href,startingUrl);
      assert.equal(calls.length,1);
      [...h.w.document.querySelectorAll('#slListCards button')].find(btn => /Load more/i.test(btn.textContent)).click();
      await tick();
      assert.deepEqual(cardIds(h), ['nearer','near','far','invalid-distance']);
      assert(!calls[1].includes('42.36'));
      assert(!calls[1].includes('71.0589'));
      assert.equal(h.w.localStorage.length,0);
      assert.equal(h.w.sessionStorage.length,0);
      nearbyButton(h).click();
      assert.deepEqual(cardIds(h), ['far','invalid-distance','near','nearer']);
      assert.match(status(h), /cleared/);
      assert.deepEqual(h.errors,[]);
    } finally { h.dom.window.close(); }
  });
  test(page + ': Nearby works independent of map and handles cancellation, failures and page history', async () => {
    const h = harness(page, async () => reply({venues:[far,near],total:2}), '', false);
    try {
      await tick();
      assert.equal(h.fake.state.maps,0);
      h.w.document.querySelector('#slSearchLoc').click();
      assert.match(status(h), /cannot provide your location.*filter by neighborhood/);
      const inFlight=[];
      h.w.navigator.geolocation = { getCurrentPosition(ok, err){inFlight.push({ok,err});} };
      for (const [code, wanted] of [[1,/access was denied/],[2,/Location is unavailable/],[3,/timed out/]]) {
        nearbyButton(h).click(); inFlight.at(-1).err({code});
        assert.match(status(h), wanted);
        assert.deepEqual(cardIds(h),['far','near']);
      }
      nearbyButton(h).click(); inFlight.at(-1).ok({coords:{latitude:null,longitude:180}});
      assert.match(status(h), /Location is unavailable/);
      nearbyButton(h).click(); const canceled=inFlight.at(-1);
      nearbyButton(h).click(); assert.match(status(h), /canceled/);
      nearbyButton(h).click();
      canceled.ok({coords:{latitude:42.36, longitude:-71.0589}});
      assert.match(status(h), /Finding/);
      inFlight.at(-1).ok({coords:{latitude:42.36, longitude:-71.0589}});
      assert.deepEqual(cardIds(h),['near','far']);
      h.w.dispatchEvent(new h.w.PageTransitionEvent('pagehide',{persisted:true}));
      h.w.dispatchEvent(new h.w.PageTransitionEvent('pageshow',{persisted:true}));
      assert.equal(nearbyButton(h).textContent,'Sort nearby');
      assert.deepEqual(cardIds(h),['far','near']);
      assert.deepEqual(h.errors,[]);
    } finally { h.dom.window.close(); }
  });
}


for (const page of ['explore', 'nightlife']) test(page + ': accessible pins select, replace and clear the current venue without hiding unmapped results', async () => {
  const h = harness(page, async () => reply({ venues: [
    {...venue('normal','First venue'),rating:4.9}, venue('second','Second venue'),
    {...venue('unmapped','Unmapped venue'),lat:null}
  ], total:3 }));
  try {
    h.w.matchMedia = () => ({ matches: true });
    await tick();
    const doc = h.w.document;
    const markers = [...h.fake.state.markers];
    const [first, second] = markers.map(m => m.getElement());
    assert.equal(markers.length, 2);
    assert.deepEqual(Array.from(markers[0].options.icon.iconSize), [44,48]);
    assert.equal(first.getAttribute('role'), 'button');
    assert.equal(first.getAttribute('aria-label'), 'First venue');
    assert.equal(first.tabIndex, 0);
    first.focus();
    assert.equal(doc.activeElement, first);
    const space = new h.w.KeyboardEvent('keydown', {key:' ',bubbles:true,cancelable:true});
    first.dispatchEvent(space);
    assert(space.defaultPrevented);
    first.dispatchEvent(new h.w.KeyboardEvent('keyup', {key:' ',bubbles:true,cancelable:true}));
    assert.equal(first.getAttribute('aria-current'), 'true');
    assert.equal(doc.querySelector('#slCardName').textContent, 'First venue');
    assert.equal(doc.querySelector('.sl-pin.active').getAttribute('data-id'), 'normal');
    assert.equal(h.fake.state.panOptions.at(-1).animate, false);
    assert.equal(markers[0].zIndexOffset, 1000);
    second.dispatchEvent(new h.w.KeyboardEvent('keypress', {key:'Enter',bubbles:true}));
    assert.equal(first.getAttribute('aria-current'), null);
    assert.equal(second.getAttribute('aria-current'), 'true');
    assert.equal(doc.querySelector('#slCardName').textContent, 'Second venue');
    assert.equal(doc.querySelectorAll('.sl-list-card.highlighted').length, 1);
    doc.querySelector('#slCardClose').click();
    assert.equal(doc.querySelectorAll('.sl-discovery-marker[aria-current]').length, 0);
    assert.equal(doc.querySelectorAll('.sl-list-card.highlighted').length, 0);
    assert(!doc.querySelector('#slVenueWrap').classList.contains('visible'));
    h.fake.state.tileFail();
    doc.querySelector('[data-map-list]').click();
    assert(doc.querySelector('#slListView').classList.contains('active'));
    assert(doc.querySelector('#slListCards').textContent.includes('Unmapped venue'));
    if (page === 'nightlife') {
      assert.equal(doc.querySelector('.sl-list-card-rating'), null, 'an unverified directory rating is not presented as provider proof');
    }
    assert.deepEqual(h.errors, []);
  } finally { h.dom.window.close(); }
});
