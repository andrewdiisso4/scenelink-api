'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('empty community reviews stay honest and never invent a rating', () => {
  const dom = new JSDOM('<!doctype html><div id="host"></div>', { url: 'https://scenelink.test/venues/harbor-room', runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(read('js/sl-venue-reviews.js'));
  w.SLVenueReviews.render(w.document.getElementById('host'), { reviews: [], summary: { count: 0, community_rating: null, source: 'member_reviews' } }, { name: 'Harbor Room' });
  const text = w.document.getElementById('host').textContent;
  assert.match(text, /No community rating yet/);
  assert.match(text, /does not invent scores/);
  assert.match(text, /No community reviews yet/);
  assert.doesNotMatch(text, /4\.\d/);
  assert.match(read('js/sl-review-modal.js'), /never fills in missing reviews/);
  assert.match(read('js/sl-venue-page-reviews.js'), /does not invent ratings/);
  dom.window.close();
});

test('review cards escape member text and show owner responses without fabricating confirmation', () => {
  const dom = new JSDOM('<!doctype html><div id="host"></div>', { url: 'https://scenelink.test/explore', runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(read('js/sl-venue-reviews.js'));
  w.SLVenueReviews.render(w.document.getElementById('host'), {
    summary: { count: 1, community_rating: 5, source: 'member_reviews' },
    reviews: [{
      id: 'r1', display_name: '<img src=x onerror=alert(1)>', rating: 5,
      content: '<script>stolen()</script>', photo_urls: ['https://images.example.test/plate.jpg'],
      owner_response: { content: 'Thank you for coming in.' }, mine: true
    }]
  }, { name: 'Harbor Room' });
  const host = w.document.getElementById('host');
  assert.equal(host.querySelector('script'), null);
  assert.equal(host.querySelector('[onerror]'), null);
  assert.match(host.textContent, /Thank you for coming in/);
  assert.match(host.textContent, /Genuine SceneLink member ratings/);
  assert.match(host.innerHTML, /Edit your review/);
  dom.window.close();
});
