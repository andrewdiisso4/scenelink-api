'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 25));

test('Nightlife popup stays noninteractive when closed or in List and returns with its selected venue in Map', async t => {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(read('nightlife.html'), {url:'https://scenelink.test/nightlife', runScripts:'outside-only', virtualConsole:vc});
  const w = dom.window, d = w.document;
  t.after(() => w.close());
  w.AbortController = AbortController;
  w.matchMedia = () => ({matches:true});
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.fetch = async () => ({ok:true, status:200, json:async () => ({venues:[{id:'fictional-nightlife', name:'Fictional music room', type:'music', lat:42.35, lng:-71.06}], total:1, has_more:false})});
  const map = {on() {}, removeLayer() {}, invalidateSize() {}, fitBounds() {}, panTo() {}, getBounds() {return {getSouth:() => 42.3, getNorth:() => 42.4, getWest:() => -71.2, getEast:() => -71};}};
  w.L = {map:() => map, tileLayer:() => ({addTo() {return this;}, on() {return this;}}), divIcon:value => value, marker:() => ({addTo() {return this;}, on() {return this;}}), latLngBounds:value => value};
  w.SLLeaflet = {load:async () => w.L};
  for (const file of ['explore-premium.css','sl-venue-popup-premium-5da.css','nightlife-app.css','sl-recovery-layout.css','sl-design-system.css','sl-interactions.css','sl-night-out-workspace.css']) {
    const style = d.createElement('style');
    style.textContent = read('css/' + file);
    d.head.appendChild(style);
  }
  for (const file of ['sl-connected-api','sl-discovery-map','sl-discovery-filters','nightlife-explore-match']) w.eval(read('js/' + file + '.js'));
  await tick();

  const popup = d.getElementById('slVenueWrap'), save = d.getElementById('slCardSaveBtn');
  const css = () => w.getComputedStyle(popup);
  const mapView = () => d.querySelector('[data-view="map"]').click();
  const listView = () => d.querySelector('[data-view="list"]').click();
  assert.equal(css().opacity, '0');
  assert.equal(css().visibility, 'hidden', 'the initial invisible popup must also leave hit testing and keyboard focus');
  assert.equal(css().pointerEvents, 'none');
  for (const control of popup.querySelectorAll('button')) assert.equal(w.getComputedStyle(control).visibility, 'hidden');

  w.__slExploreData.showVenue('fictional-nightlife');
  assert.equal(css().visibility, 'visible');
  assert.equal(css().pointerEvents, 'auto');
  assert.notEqual(css().display, 'none');
  assert.equal(d.getElementById('slCardName').textContent, 'Fictional music room');
  listView();
  assert.equal(css().display, 'none', 'a selected map preview cannot cover list actions');
  w.__slExploreData.showVenue('fictional-nightlife');
  assert.equal(css().display, 'none', 'a late selection while browsing List stays hidden');
  assert.equal(w.__slExploreData.getActiveId(), 'fictional-nightlife');
  mapView();
  assert.notEqual(css().display, 'none');
  assert.equal(css().visibility, 'visible');
  assert.equal(save.dataset.slVenueId, 'fictional-nightlife');

  d.getElementById('slCardClose').click();
  assert.equal(css().visibility, 'hidden');
  assert.equal(css().pointerEvents, 'none');
  assert.equal(w.getComputedStyle(save).visibility, 'hidden');
  listView();
  assert.equal(css().display, 'none');
  d.querySelector('.sl-list-card-name').click();
  assert.equal(d.getElementById('slListView').classList.contains('active'), false);
  assert.notEqual(css().display, 'none');
  assert.equal(css().visibility, 'visible');
  assert.deepEqual(errors, []);
});
