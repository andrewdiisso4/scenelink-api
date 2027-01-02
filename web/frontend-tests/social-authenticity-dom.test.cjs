'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const tick = () => new Promise(r => setTimeout(r, 20));

test('out-tonight stories show a retry when the status request fails', async t => {
  const html = '<!doctype html><body><div id="socialFeed"><div class="sf-main"><div id="sfStories" hidden></div><div id="sfFeedContent"></div></div></div></body>';
  const d = new JSDOM(html, { url: 'https://scenelink.test/social-feed', runScripts: 'outside-only' });
  const w = d.window; t.after(() => w.close());
  const calls = [];
  w.SLConnected = {
    token: () => 'fictional-token',
    safeUrl: () => null,
    request: path => { calls.push(path); return Promise.reject(Object.assign(new Error('Tonight is unavailable.'), { status: 503 })); }
  };
  w.localStorage.setItem('sl_jwt_token', 'fictional-token');
  w.eval(fs.readFileSync(path.join(root, 'js/sl-social-graph.js'), 'utf8'));
  await tick();
  const host = w.document.getElementById('sfStories');
  assert.match(host.textContent, /Tonight is unavailable/);
  assert.equal(host.hidden, false);
  const retry = host.querySelector('[data-retry-stories]');
  assert.equal(retry.textContent, 'Retry');
  retry.click(); await tick();
  assert.equal(calls.filter(path => path === '/statuses').length, 2);
});

test('out-tonight row stays hidden until a friend posts', async t => {
  const html = '<!doctype html><body><div id="socialFeed"><div class="sf-main"><div id="sfStories" hidden></div><div id="sfFeedContent"></div></div></div></body>';
  const d = new JSDOM(html, { url: 'https://scenelink.test/social-feed', runScripts: 'outside-only' });
  const w = d.window; t.after(() => w.close());
  w.SLConnected = {
    token: () => 'fictional-token',
    safeUrl: () => null,
    request: async path => path === '/statuses' ? { statuses: [], mine: null } : path === '/users/me' ? { user: { id: 'me', display_name: 'Casey' } } : {},
  };
  w.localStorage.setItem('sl_jwt_token', 'fictional-token');
  w.eval(fs.readFileSync(path.join(root, 'js/sl-social-graph.js'), 'utf8'));
  await tick();
  const host = w.document.getElementById('sfStories');
  assert.equal(host.hidden, true);
  assert.equal(host.textContent.trim(), '');
});

test('map popup does not present a seeded going count as live attendance', async t => {
  const html = '<!doctype html><body><div id="slVenueWrap" class="visible"><div class="sl-venue-card"><div class="sl-venue-card-info"><h3 id="slCardName"></h3><p id="slCardType"></p><p class="sl-venue-card-meta"></p></div><div class="sl-venue-card-actions"></div><img id="slCardImg" alt=""></div></div></body>';
  const d = new JSDOM(html, { url: 'https://scenelink.test/nightlife', runScripts: 'outside-only' });
  const w = d.window; t.after(() => w.close());
  w.SLConnected = { safeUrl: () => null };
  w.eval(fs.readFileSync(path.join(root, 'js/sl-map-popup-premium.js'), 'utf8'));
  w.SLMapPopupPremium.upgrade({ id: 'v', name: 'Fictional Hall', type: 'nightclub', going_count: 52, people: 9, friends_going: 4 }, { nightlife: true });
  const meta = w.document.querySelector('.sl-venue-card-meta').textContent;
  assert.equal(meta.includes('52'), false);
  assert.equal(meta.includes('9'), false);
  assert.doesNotMatch(meta, /going/i);
});

test('explore does not claim a save or invent friends who are going out', async t => {
  const html = '<!doctype html><body><button class="sl-list-card-save">Save</button><article class="nl-venue-card"><h3>Fictional Hall</h3></article></body>';
  const d = new JSDOM(html, { url: 'https://scenelink.test/explore', runScripts: 'outside-only' });
  const w = d.window; t.after(() => w.close());
  let saved = 0;
  w.document.querySelector('.sl-list-card-save').addEventListener('click', () => { saved++; });
  w.eval(fs.readFileSync(path.join(root, 'js/product-evolution.js'), 'utf8'));
  w.document.querySelector('.sl-list-card-save').click();
  await tick();
  assert.equal(saved, 1);
  assert.equal(w.document.body.textContent.includes('7 friends'), false);
  assert.equal(w.document.body.textContent.includes('Saved'), false);
  assert.equal(w.document.querySelector('.evo-nl-energy-badge'), null);
  assert.equal(w.document.getElementById('slEvoSaveModal'), null);
});
