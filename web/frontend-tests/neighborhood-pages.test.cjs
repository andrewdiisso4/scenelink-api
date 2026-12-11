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
  assert.equal(doc.querySelectorAll('header img.sl-brand-wordmark').length, 1);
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
    assert.equal(doc.querySelectorAll('header img.sl-brand-wordmark').length, 1, file);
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
