'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');

const frontend = path.resolve(__dirname, '../frontend');
const source = fs.readFileSync(path.join(frontend, 'js/sl-discovery-map.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function harness(t, options = {}) {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<body class="sl-explore-app"><div class="sl-split-layout"><div class="sl-map-area">' +
    '<div id="slMapCanvas" aria-label="Venue map"></div><div class="sl-map-toolbar"></div>' +
    '<div class="sl-map-ctrls"><button id="slZoomIn"></button><button id="slZoomOut"></button><button id="slFitAll"></button></div>' +
    '<div class="sl-list-view" id="slListView"></div></div></div><button class="sl-view-btn" data-view="list">List</button></body>',
  {url:'https://scenelink.test/explore' + (options.search || ''), runScripts:'outside-only', pretendToBeVisual:true, virtualConsole:vc});
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document, mapEvents = {}, tileEvents = {};
  const state = {markers:[], mapOptions:null, tileOptions:null, redraws:0, maps:0, pans:[], fits:[], resizes:[], deadlines:new Map()};
  const nativeTimeout = w.setTimeout.bind(w);
  let timerId = 100000;
  w.setTimeout = (fn, ms, ...args) => {
    if (ms !== 12000) return nativeTimeout(fn, ms, ...args);
    state.deadlines.set(++timerId, fn); return timerId;
  };
  const nativeClear = w.clearTimeout.bind(w);
  w.clearTimeout = id => { state.deadlines.delete(id); nativeClear(id); };
  w.matchMedia = () => ({matches:options.reducedMotion !== false});
  const map = {
    on(name, fn) { mapEvents[name] = fn; return this; },
    invalidateSize(options) {state.resizes.push(options);}, remove() {},
    panInside(point, opts) { state.pans.push({point:Array.from(point), options:opts}); },
    fitBounds(points, opts) { state.fits.push({points, options:opts}); },
    getBounds() { return {getSouth:() => 42.3, getWest:() => -71.2, getNorth:() => 42.4, getEast:() => -71}; }
  };
  const tiles = {
    on(name, fn) { tileEvents[name] = fn; return this; },
    addTo() { if (options.immediateTileFailure) { tileEvents.tileerror(); tileEvents.load(); } return this; },
    redraw() { state.redraws++; }
  };
  const L = {
    map(canvas, opts) { state.maps++; state.mapOptions = opts; return map; },
    tileLayer(url, opts) { state.tileUrl = url; state.tileOptions = opts; return tiles; },
    divIcon: opts => opts,
    marker(point, opts) {
      const element = d.createElement('div'), events = {};
      element.className = opts.icon.className; element.innerHTML = opts.icon.html; element.tabIndex = 0;
      const marker = {
        options:opts, point:Array.from(point),
        addTo() { state.markers.push(marker); d.getElementById('slMapCanvas').appendChild(element); return this; },
        on(name, fn) { events[name] = fn; return this; },
        fire(name, event) { events[name]?.(event); return this; },
        getElement:() => element,
        setZIndexOffset(value) { marker.zIndexOffset = value; }
      };
      element.addEventListener('click', event => marker.fire('click', {originalEvent:event}));
      return marker;
    }
  };
  w.L = L;
  w.SLLeaflet = {load:() => options.load ? options.load(L) : Promise.resolve(L)};
  d.querySelector('[data-view="list"]').onclick = () => d.getElementById('slListView').classList.add('active');
  w.eval(source);
  return {w, d, map, L, state, errors, tile:name => tileEvents[name]?.(), move:() => mapEvents.moveend?.()};
}

test('venue-source and basemap failures recover independently, including a failed tile batch followed by load', async t => {
  const h = harness(t), {d, w, state} = h;
  const lifecycle = w.SLDiscoveryMap.mount(() => {});
  lifecycle.setSourceState({state:'loading', message:'Loading all matching venue locations…'});
  await tick();
  assert.equal(lifecycle.getMap(), h.map);
  h.tile('load');
  assert.equal(d.querySelector('[data-map-base-status]').hidden, true);
  assert.match(d.querySelector('[data-map-source-status]').textContent, /all matching/);
  assert.equal(d.getElementById('slMapCanvas').getAttribute('aria-busy'), 'true');

  lifecycle.setSourceState({state:'error', message:'Venue search failed.', retry:() => {}});
  h.tile('loading'); h.tile('tileerror'); h.tile('load');
  assert.equal(d.querySelector('[data-map-base-status]').hidden, false, 'load is also emitted after tile failures');
  lifecycle.setSourceState({state:'ready'});
  assert.equal(d.querySelector('[data-map-source-status]').hidden, true);
  assert.equal(d.querySelector('.sl-map-status').hidden, false, 'venue success cannot conceal broken tiles');
  assert.equal(state.redraws, 0, 'failures never trigger background retries');

  lifecycle.setSourceState({state:'error', message:'Venue search still failed.'});
  d.querySelector('[data-map-retry]').click();
  assert.equal(state.redraws, 1);
  h.tile('load');
  assert.equal(d.querySelector('[data-map-base-status]').hidden, true);
  assert.equal(d.querySelector('[data-map-source-status]').hidden, false, 'a successful tile retry cannot conceal failed venue data');
  lifecycle.clearSourceState();
  assert.equal(d.querySelector('.sl-map-status').hidden, true);
  assert.equal(d.getElementById('slMapCanvas').getAttribute('aria-busy'), 'false');
  assert.deepEqual(h.errors, []);
});

test('source retries are explicit, single-flight, and cannot replace a newer search state', async t => {
  const h = harness(t), {w, d} = h, lifecycle = w.SLDiscoveryMap.mount(() => {});
  await tick(); h.tile('load');
  let retries = 0, rejectRetry;
  lifecycle.setSourceState({state:'error', retry:() => { retries++; return new Promise((resolve, reject) => { rejectRetry = reject; }); }});
  const retry = d.querySelector('[data-map-source-retry]');
  retry.click(); retry.click(); await tick();
  assert.equal(retries, 1); assert.equal(retry.disabled, true);
  lifecycle.setSourceState({state:'empty', message:'No places match the new search.'});
  rejectRetry(new Error('Older request failed')); await tick();
  assert.match(d.querySelector('[data-map-source-status]').textContent, /new search/);
  assert.equal(retry.hidden, true);

  lifecycle.setSourceState({state:'error', retry:() => { retries++; }});
  retry.click();
  lifecycle.clearSourceState();
  await tick();
  assert.equal(retries, 1, 'a queued retry from an abandoned source does not issue another request');
  assert.equal(d.querySelector('.sl-map-status').hidden, true);
  assert.deepEqual(h.errors, []);
});

test('library retry preserves source failures and map controls stay usable after an immediate tile failure', async t => {
  let attempts = 0;
  const h = harness(t, {immediateTileFailure:true, load:L => ++attempts === 1 ? Promise.reject(new Error('Unavailable')) : Promise.resolve(L)});
  const lifecycle = h.w.SLDiscoveryMap.mount(() => {});
  lifecycle.setSourceState({state:'error', message:'Venue source unavailable.'});
  await tick();
  assert.equal(lifecycle.getMap(), null);
  assert.equal(h.d.getElementById('slZoomIn').disabled, true);
  h.d.querySelector('[data-map-retry]').click(); await tick();
  assert.equal(h.state.maps, 1); assert.equal(lifecycle.getMap(), h.map);
  assert.match(h.d.querySelector('[data-map-base-status]').textContent, /Map tiles unavailable/);
  assert.match(h.d.querySelector('[data-map-source-status]').textContent, /Venue source unavailable/);
  assert.equal(h.d.getElementById('slZoomIn').disabled, false);
  assert.equal(h.d.getElementById('slZoomOut').getAttribute('aria-label'), 'Zoom out');
  assert.equal(h.state.mapOptions.zoomAnimation, false);
  assert.equal(h.state.mapOptions.inertia, false);
  assert.equal(h.state.tileOptions.keepBuffer, 0);
  assert.equal(h.state.tileOptions.updateWhenIdle, true);
  assert.deepEqual(h.errors, []);
});

test('unconfirmed tile loading offers an explicit retry, and map notices leave List mode unobstructed', async t => {
  const h = harness(t), lifecycle = h.w.SLDiscoveryMap.mount(() => {});
  await tick();
  const timeout = [...h.state.deadlines.values()][0];
  assert.equal(typeof timeout, 'function'); timeout();
  assert.match(h.d.querySelector('[data-map-base-status]').textContent, /did not finish loading/);
  assert.equal(h.state.redraws, 0);
  lifecycle.setSourceState({state:'error', message:'<img src=x onerror=alert(1)>', retry:() => {}});
  assert.equal(h.d.querySelector('[data-map-source-status] img'), null);
  assert.match(h.d.querySelector('[data-map-source-status]').textContent, /<img/);
  const style = h.d.createElement('style');
  style.textContent = fs.readFileSync(path.join(frontend, 'css/sl-recovery-layout.css'), 'utf8'); h.d.head.appendChild(style);
  h.d.querySelector('[data-map-list]').click();
  assert.equal(h.w.getComputedStyle(h.d.querySelector('.sl-map-status')).display, 'none');
  assert.equal(h.d.activeElement, h.d.querySelector('[data-view="list"]'));
  assert.equal(h.d.querySelector('[data-map-source-retry]').style.minHeight, '44px');
  assert.deepEqual(h.errors, []);
});

test('toolbar and recovery size changes refresh Leaflet without an animated pan, refit or venue reload', async t => {
  const h = harness(t), canvas = h.d.getElementById('slMapCanvas');
  let resized, observed;
  h.w.ResizeObserver = class {constructor(callback) {resized=callback;} observe(element) {observed=element;} disconnect() {}};
  let size = {width:800,height:400};
  Object.defineProperty(canvas,'clientWidth',{get:() => size.width});
  Object.defineProperty(canvas,'clientHeight',{get:() => size.height});
  let ready = 0;
  h.w.SLDiscoveryMap.mount(() => {ready++;});
  await tick();await tick();
  assert.equal(observed,canvas);
  h.state.resizes.length=0;
  resized();
  assert.equal(h.state.resizes.length,1);
  assert.equal(h.state.resizes[0].pan,false);
  resized();assert.equal(h.state.resizes.length,1,'an unchanged layout does not invalidate again');
  size = {width:0,height:0};resized();
  assert.equal(h.state.resizes.length,1,'a hidden List canvas cannot reset map dimensions');
  size = {width:800,height:320};resized();
  assert.equal(h.state.resizes.length,2,'the visible resized viewport is measured again');
  assert.equal(h.state.resizes[1].pan,false);
  assert.equal(ready,1,'layout changes never remount or reload the directory');
  assert.equal(h.state.maps,1);assert.equal(h.state.redraws,0);
  assert.deepEqual(h.state.pans,[]);assert.deepEqual(h.state.fits,[]);assert.deepEqual(h.errors,[]);
});

test('markers retain supplied coordinates, touch size and single keyboard activation with visible reduced-motion focus', t => {
  const h = harness(t), mapAPI = h.w.SLDiscoveryMap;
  for (const point of [[null,-71],['',-71],[false,-71],[NaN,-71],[42,Infinity],[91,-71],[42,-181]]) {
    assert.throws(() => mapAPI.createVenueMarker(h.map, point, '', 'Unlocated', () => {}), /supplied, valid coordinates/);
  }
  assert.equal(h.state.markers.length, 0, 'invalid locations never become fallback pins');
  let selected = 0;
  const marker = mapAPI.createVenueMarker(h.map, [42.35,-71.06], '<span class="sl-pin"></span>', 'Supplied venue', () => { selected++; });
  const element = marker.getElement();
  assert.deepEqual(Array.from(marker.options.icon.iconSize), [44,48]);
  assert.deepEqual(marker.point, [42.35,-71.06]);
  element.focus();
  assert.equal(selected, 0, 'keyboard focus alone does not select a venue');
  assert.equal(h.state.pans.at(-1).options.animate, false);
  element.dispatchEvent(new h.w.KeyboardEvent('keyup', {key:' ', bubbles:true, cancelable:true}));
  assert.equal(selected, 0, 'an unrelated Space release does not activate a marker');
  const down = new h.w.KeyboardEvent('keydown', {key:' ', bubbles:true, cancelable:true});
  element.dispatchEvent(down); assert.equal(down.defaultPrevented, true);
  element.dispatchEvent(new h.w.KeyboardEvent('keydown', {key:' ', repeat:true, bubbles:true, cancelable:true}));
  element.dispatchEvent(new h.w.KeyboardEvent('keyup', {key:' ', bubbles:true, cancelable:true}));
  element.dispatchEvent(new h.w.KeyboardEvent('keyup', {key:' ', bubbles:true, cancelable:true}));
  assert.equal(selected, 1);
  const enter = new h.w.KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true});
  element.dispatchEvent(enter);assert.equal(enter.defaultPrevented,true);
  element.dispatchEvent(new h.w.KeyboardEvent('keydown', {key:'Enter', repeat:true, bubbles:true, cancelable:true}));
  element.dispatchEvent(new h.w.KeyboardEvent('keypress', {key:'Enter', bubbles:true}));
  element.dispatchEvent(new h.w.KeyboardEvent('keyup', {key:'Enter', bubbles:true}));
  for(const modifier of ['altKey','ctrlKey','metaKey','shiftKey']) element.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',[modifier]:true,bubbles:true,cancelable:true}));
  assert.equal(selected, 2, 'Enter activates once, ignoring repeat, keypress, release and modified shortcuts');
  element.click(); assert.equal(selected, 3);
  element.dispatchEvent(new h.w.KeyboardEvent('keydown', {key:' ', bubbles:true, cancelable:true}));
  element.blur(); element.dispatchEvent(new h.w.KeyboardEvent('keyup', {key:' ', bubbles:true, cancelable:true}));
  assert.equal(selected, 3, 'leaving a pressed marker cancels Space activation');
  mapAPI.setVenueMarkerSelected(marker, true);
  assert.equal(element.getAttribute('aria-current'), 'true'); assert.equal(element.getAttribute('aria-pressed'), 'true');
  assert(element.querySelector('.sl-pin').classList.contains('active')); assert.equal(marker.zIndexOffset, 1000);
  mapAPI.setVenueMarkerSelected(marker, false);
  assert.equal(element.getAttribute('aria-current'), null); assert.equal(element.getAttribute('aria-pressed'), 'false');
  assert(!element.querySelector('.sl-pin').classList.contains('active'));
  assert.deepEqual(h.errors, []);
});

test('pointer focus does not pan a marker before its click, while keyboard focus remains visible', t => {
  const h = harness(t);
  let selected=0, keyboardFocus=false;
  const marker=h.w.SLDiscoveryMap.createVenueMarker(h.map,[42.35,-71.06],'<span class="sl-pin"></span>','Supplied venue',() => {selected++;});
  const element=marker.getElement(), matches=element.matches.bind(element);
  // JSDOM has no native input-modality heuristic. Supply the browser's
  // :focus-visible result while dispatching the real focus/activation events.
  element.matches=selector => selector===':focus-visible' ? keyboardFocus : matches(selector);
  element.dispatchEvent(new h.w.MouseEvent('mousedown',{bubbles:true,button:0}));
  element.focus();
  assert.equal(h.state.pans.length,0,'pointer focus cannot move the pending click target');
  assert.equal(selected,0,'focus alone never selects');
  element.dispatchEvent(new h.w.MouseEvent('mouseup',{bubbles:true,button:0}));element.click();
  assert.equal(selected,1,'the pointer click selects exactly once');
  element.blur();keyboardFocus=true;element.focus();
  assert.equal(h.state.pans.length,1,'keyboard focus still brings an off-screen marker into view');
  assert.equal(h.state.pans[0].options.animate,false,'reduced-motion preference remains respected');
  assert.equal(selected,1,'keyboard focus itself does not select');
  element.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  assert.equal(selected,2,'Enter selects the keyboard-focused marker once');
  assert.deepEqual(h.errors,[]);
});

test('real Leaflet preserves pointer focus and activates a custom marker once on Enter', async t => {
  const h=harness(t), canvas=h.d.getElementById('slMapCanvas'), scroller=h.d.querySelector('.sl-map-area');
  Object.defineProperty(canvas,'clientWidth',{value:983});Object.defineProperty(canvas,'clientHeight',{value:320});
  h.w.scrollTo=() => {};
  h.w.eval(fs.readFileSync(path.join(frontend,'vendor/leaflet/1.9.4/leaflet.js'),'utf8'));
  h.w.SLLeaflet={load:() => Promise.resolve(h.w.L)};
  const lifecycle=h.w.SLDiscoveryMap.mount(() => {});
  await tick();await tick();
  const map=lifecycle.getMap();assert(map,'the shipped Leaflet map initialized');
  const focus=h.w.HTMLElement.prototype.focus, focusOptions=[];
  scroller.scrollTop=43;
  canvas.focus=function(options) {
    focusOptions.push(options);
    // Model the native nested-scroll side effect JSDOM cannot lay out. The
    // shipped Leaflet keyboard handler still owns the actual mousedown path.
    if(!options?.preventScroll)scroller.scrollTop+=102;
    focus.call(this,options);
  };
  try {
    canvas.dispatchEvent(new h.w.MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0}));
    assert.equal(h.d.activeElement,canvas,'pointer interaction retains map keyboard access');
    assert.equal(scroller.scrollTop,43,'focusing the map cannot shift its pending pointer target');
    assert.equal(focusOptions.length,1,'Leaflet recognizes the already focused canvas');
    assert.equal(focusOptions[0].preventScroll,true);
    let selected=0, bubbled=0;
    const marker=h.w.SLDiscoveryMap.createVenueMarker(map,[42.35,-71.06],'<span class="sl-pin"></span>','Supplied venue',() => {selected++;});
    const element=marker.getElement();element.focus();
    canvas.addEventListener('keydown',() => {bubbled++;});
    const enter=new h.w.KeyboardEvent('keydown',{key:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true});
    element.dispatchEvent(enter);
    element.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',keyCode:13,repeat:true,bubbles:true,cancelable:true}));
    element.dispatchEvent(new h.w.KeyboardEvent('keypress',{key:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}));
    element.dispatchEvent(new h.w.KeyboardEvent('keyup',{key:'Enter',keyCode:13,bubbles:true}));
    assert.equal(enter.defaultPrevented,true);
    assert.equal(bubbled,0,'Enter never reaches map keyboard navigation');
    assert.equal(selected,1,'the shipped unbound divIcon activates exactly once for Enter');
    assert.deepEqual(h.errors,[]);
  } finally {map.remove();}
});

test('full-map result descriptions replace list pagination copy without triggering searches or losing area state', t => {
  const h = harness(t, {search:'?bbox=42.3,-71.2,42.4,-71'});
  let searches = 0;
  const area = h.w.SLDiscoveryArea.create(() => { searches++; });
  const status = h.d.querySelector('[data-area-status]');
  assert.match(status.textContent, /Load more in the list/, 'Nightlife keeps its default without opting in');
  area.mount(h.map);
  assert.equal(h.state.fits[0].options.animate, false);
  area.setResultDescription('All matching venue locations are shown.');
  assert.match(status.textContent, /^Results limited to the searched area/);
  assert.doesNotMatch(status.textContent, /Load more/);
  h.move();
  area.setResultDescription('3 matching venues have no supplied coordinates.');
  assert.match(status.textContent, /^Search this area to use the current map bounds/);
  assert.equal(searches, 0, 'pan and status updates do not issue requests');
  h.d.querySelector('[data-area-search]').click();
  assert.equal(searches, 1);
  assert.match(status.textContent, /^Results limited to the searched area/);
  area.setResultDescription(null);
  assert.match(status.textContent, /Load more in the list/);
  assert.deepEqual(h.errors, []);
});
