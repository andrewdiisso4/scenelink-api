'use strict';
// The "You're offline" page must show the SceneLink logo without any network image request.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const html = fs.readFileSync(path.join(root, 'offline.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

test('offline page renders the SceneLink wordmark inline, with no external logo image', () => {
  const dom = new JSDOM(html);
  const d = dom.window.document;
  assert.match(d.querySelector('h1').textContent, /offline/i);
  const logo = d.querySelector('.wrap .logo');
  assert(logo, 'logo element');
  assert.equal(logo.tagName.toLowerCase(), 'svg', 'logo is inline SVG');
  assert.equal(logo.querySelector('title').textContent, 'SceneLink');
  assert(logo.querySelectorAll('path').length >= 1, 'wordmark paths are inline');
  assert.equal(d.querySelector('.wrap img'), null, 'no <img> logo that can break offline');
  assert(!/icon-192\.png/.test(d.querySelector('.wrap').innerHTML));
  assert.match(html, /\.logo \{[^}]*width: min\(240px, 70vw\)/, 'logo has explicit responsive sizing');
  dom.window.close();
});

test('offline page does not load the logo size enforcer that resized its logo as a header logo', () => {
  // logo-enforcer targets img[alt="SceneLink"]; the inline SVG is not an <img>, so it is never resized.
  assert(!/<img[^>]*alt="SceneLink"/.test(html));
});

test('service worker serves precached shell images (icons, brand logos) when offline', () => {
  const block = sw.slice(sw.indexOf('// Images'), sw.indexOf('// JS/CSS/fonts'));
  assert.match(block, /caches\.open\(SHELL_CACHE\)/);
  assert.match(block, /shell\.match\(req\)/);
  assert.match(sw, /'\/offline\.html'/);
});
