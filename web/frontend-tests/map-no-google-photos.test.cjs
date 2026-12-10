'use strict';
// Google Places photos stay on venue pages (with attribution) but never appear on our own Leaflet/OSM/CARTO map preview cards.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const win = () => { const d = new JSDOM('<!doctype html><body></body>', { url: 'https://scenelink.test/', runScripts: 'outside-only', pretendToBeVisual: true }); d.window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} }); return d.window; };

test('SLVenueImages.pickForMap never returns a Google photo; pick() (list cards) is unchanged', () => {
  const w = win(); w.eval(read('js/sl-venue-images.js'));
  const g = { name: 'Harbor Bar', type: 'bar', thumbnail_url: '/api/photo?name=places/abc/photos/def&w=320' };
  assert.equal(w.SLVenueImages.pick(g), g.thumbnail_url, 'list cards keep the Google photo');
  assert(!w.SLVenueImages.isGoogleImage('https://cdn.example.test/a.jpg'));
  for (const u of ['/api/photo?name=places/p/photos/q', 'https://places.googleapis.com/v1/x', 'https://lh3.googleusercontent.com/abc', 'https://maps.googleapis.com/maps/api/place/photo?x=1'])
    assert(w.SLVenueImages.isGoogleImage(u), u);
  const m = w.SLVenueImages.pickForMap(g);
  assert(!w.SLVenueImages.isGoogleImage(m), 'map card image: ' + m);
  const own = { name: 'X', type: 'bar', thumbnail_url: '/api/photo?name=places/a/photos/b', image_url: 'https://cdn.example.test/own.jpg' };
  assert.equal(w.SLVenueImages.pickForMap(own), 'https://cdn.example.test/own.jpg', 'a non-Google photo is still used');
  assert(!w.SLVenueImages.isGoogleImage(w.SLVenueImages.pickForMap({ name: 'Y', image_urls: ['/api/photo?name=places/a/photos/b'] })));
});

test('SLMapCore.previewCard drops Google images and keeps others', () => {
  const w = win(); w.eval(read('js/sl-map-core.js'));
  assert(!/<img/.test(w.SLMapCore.previewCard({ name: 'A', image: '/api/photo?name=places/a/photos/b&w=320' })));
  assert(!/<img/.test(w.SLMapCore.previewCard({ name: 'A', image: 'https://lh3.googleusercontent.com/z' })));
  assert(/<img src="https:\/\/cdn\.example\.test\/p\.jpg"/.test(w.SLMapCore.previewCard({ name: 'A', image: 'https://cdn.example.test/p.jpg' })));
});

test('map and explore/nightlife preview-card code paths use the map-safe image picker', () => {
  assert.match(read('js/explore-premium.js'), /pickForMap\(v\)/);
  assert.match(read('js/nightlife-explore-match.js'), /v\.mapImg/);
  assert.match(read('js/sl-map-popup-premium.js'), /pickForMap\(venue\)/);
  assert.match(read('js/sl-map-explorer.js'), /mapImg\(p\.thumbnail_url\)/);
});

test('venue pages keep Google photos with attribution', () => {
  const detail = read('js/sl-venue-detail.js');
  assert.match(detail, /api\/photo\/attribution/);
  assert.match(detail, /View on Google Maps/i);
});
