'use strict';
// Shared venue actions use one set of same-shape icon buttons with accessible labels.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('shared action bar renders Save, Share, Directions and Call as labeled SVG buttons', () => {
  const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://scenelink.test/', runScripts: 'outside-only'});
  const w = dom.window;
  w.SLConnected = {esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])), token: () => '', safeUrl: () => null, request: async () => ({})};
  w.eval(read('js/sl-connected-actions.js'));
  const html = w.SLVenueActions.bar({
    id: 'venue-1',
    name: 'Memoire',
    slug: 'memoire',
    lat: 42.35,
    lng: -71.04,
    phone: '6175550100',
  });
  const box = w.document.createElement('div');
  box.innerHTML = html;
  const icons = [...box.querySelectorAll('.sl-place-icon')];
  assert.equal(icons.length, 4);
  assert.deepEqual(icons.map(el => el.getAttribute('aria-label')), [
    'Save Memoire',
    'Share Memoire',
    'Directions to Memoire',
    'Call Memoire',
  ]);
  for (const el of icons) {
    assert.equal(el.querySelectorAll('svg.sl-place-glyph').length, 1, el.getAttribute('aria-label'));
    assert.doesNotMatch(el.textContent, /[♥♡↗➤☎⋯]/);
  }
  assert.equal(box.querySelector('.sl-place-primary').textContent, 'Plan with friends');
  w.document.body.appendChild(box);
  w.SLVenueActions.syncButtons();
  w.SLVenueActions.syncButtons();
  assert.equal(box.querySelector('[data-sl-action="save"]').querySelectorAll('svg').length, 1);
  const css = read('css/sl-save-kit.css');
  assert.match(css, /\.sl-place-icon\{[^}]*border-radius:50%/);
  assert.match(css, /\.sl-place-icon svg/);
  w.close();
});
