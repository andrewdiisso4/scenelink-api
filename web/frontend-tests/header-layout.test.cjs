'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('desktop header contract keeps every nav link on one non-wrapping row', () => {
  const css = read('css/sl-design-system.css');
  const contract = css.slice(css.indexOf('/* Header row contract:'));
  assert(contract.includes('@media (min-width: 901px)'));
  assert(contract.includes('flex-wrap: nowrap !important'));
  assert(contract.includes('flex-shrink: 0 !important'));
  assert(contract.includes('white-space: nowrap !important'));
  assert(contract.includes('min-width: 112px !important'));
  assert(contract.includes('flex: 0 1 200px !important'));
  assert(contract.includes('min-width: max-content !important'));
  assert(contract.includes('left: 15% !important'));
  assert(contract.includes('right: 15% !important'));
  assert(!contract.slice(contract.indexOf('@media (min-width: 901px)'), contract.indexOf('@media (min-width: 1280px)')).includes('flex-wrap: wrap !important'));
  const venue = read('css/sl-venue-page.css');
  assert(venue.includes('.slv-nav a{white-space:nowrap;flex-shrink:0}'));
  assert(venue.includes('flex:0 1 220px;min-width:120px'));
});

test('Map and Discover are their own tabs, not stacked inside Explore', () => {
  const list = '<header class="header-enhanced"><nav class="nav-enhanced"><ul class="nav-center">'
    + '<li><a class="nav-link" href="/">Home</a></li>'
    + '<li><a class="nav-link" href="/explore">Explore</a></li>'
    + '<li><a class="nav-link" href="/social-feed">Social</a></li>'
    + '</ul></nav></header>';
  const flat = '<div class="sl-explore-header"><nav class="sl-header-nav">'
    + '<a class="sl-header-nav-link" href="/explore">Explore</a>'
    + '<a class="sl-header-nav-link" href="/social-feed">Social</a>'
    + '</nav></div>';
  function boot(html, url) {
    const dom = new JSDOM('<!doctype html><html><body>' + html + '</body></html>', {url, runScripts: 'outside-only'});
    dom.window.eval(read('js/sl-global-discovery.js'));
    if (dom.window.document.readyState === 'loading') dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    return dom;
  }
  const social = boot(list, 'https://scenelink.test/social-feed');
  try {
    const doc = social.window.document;
    const explore = doc.querySelector('a[href="/explore"]');
    const map = doc.querySelector('a.sl-map-nav-link');
    assert(map, 'Map link is added');
    assert.equal(map.parentElement.tagName, 'LI');
    assert.notEqual(map.parentElement, explore.parentElement);
    assert.equal(explore.parentElement.textContent.trim(), 'Explore');
    assert.equal(map.textContent, 'Map');
    assert.equal(explore.parentElement.nextElementSibling, map.parentElement);
  } finally { social.window.close(); }

  const explorePage = boot(flat, 'https://scenelink.test/explore');
  try {
    const nav = explorePage.window.document.querySelector('.sl-header-nav');
    const labels = [...nav.querySelectorAll(':scope > a')].map(a => a.textContent.trim());
    assert.deepEqual(labels.filter(label => label === 'Explore' || label === 'Map' || label === 'Discover'), ['Explore', 'Discover', 'Map']);
    assert.equal(nav.querySelectorAll('li').length, 0);
    assert.equal(nav.querySelector('a[href="/explore"]').nextElementSibling.getAttribute('href'), '/discover');
  } finally { explorePage.window.close(); }
});
