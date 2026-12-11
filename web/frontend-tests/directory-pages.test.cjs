'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('careers and press are gone with redirects, and neighborhood routes exist', () => {
  assert.equal(fs.existsSync(path.join(root, 'careers.html')), false);
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.html'))) {
    assert.equal(read(file).includes('/careers'), false, file);
  }
  assert.equal(fs.existsSync(path.join(root, 'press.html')), false);
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.html'))) {
    assert.doesNotMatch(read(file), /href=["']\/?press(?:\.html)?["']/, file);
  }
  assert.doesNotMatch(read('sitemap-pages.xml'), /\/press/);
  assert.doesNotMatch(read('about.html'), /learn your preferences/);
  const redirects = read('_redirects');
  assert.match(redirects, /\/careers\s+\/about\.html\s+301/);
  assert.match(redirects, /^\/press\s+\/about\.html\s+301/m);
  assert.match(redirects, /^\/press\.html\s+\/about\.html\s+301/m);
  assert.match(redirects, /\/neighborhoods\/back-bay\s+\/neighborhoods\/back-bay\.html\s+200/);
  assert.match(redirects, /\/venues\/\*\s+https:\/\/scenelink-api-prod\.onrender\.com\/venues\/:splat\s+200/);
  assert.match(read('sitemap.xml'), /sitemap-venues\.xml/);
  assert.match(read('sitemap-pages.xml'), /neighborhoods\/fenway/);
  assert.doesNotMatch(read('sitemap-pages.xml'), /careers/);
  for (const slug of ['back-bay', 'north-end', 'seaport', 'south-end', 'cambridge', 'fenway', 'beacon-hill', 'downtown']) {
    const page = read('neighborhoods/' + slug + '.html');
    assert.match(page, /<title>/);
    assert.match(page, /property="og:url"/);
    assert.match(page, /application\/ld\+json/);
    assert.match(page, /sl-neighborhood\.js/);
    assert.match(page, /data-sl-auth-action="login">Sign in</);
    assert.match(page, /data-sl-auth-action="signup">Join</);
    assert.match(page, /js\/sl-auth-ui\.js/);
    assert.match(page, /css\/sl-auth-ui\.css/);
  }
  assert.match(read('neighborhoods.html'), /data-sl-auth-action="login">Sign in</);
  assert.match(read('_redirects'), /^\/login\s+\/login\.html\s+200/m);
  assert.match(read('_redirects'), /^\/signup\s+\/signup\.html\s+200/m);
  for (const page of ['login.html', 'signup.html']) {
    const html = read(page);
    assert.match(html, /js\/sl-auth-ui\.js/);
    assert.match(html, /js\/sl-auth-entry\.js/);
    assert.match(html, new RegExp('data-sl-auth-open="' + (page === 'login.html' ? 'login' : 'signup') + '"'));
  }
  assert.match(read('index.html'), /href='\/neighborhoods\/back-bay'/);
});

test('map clusters group only the supplied list and leave close zoom ungrouped', () => {
  const context = {window: {}};
  vm.runInNewContext(read('js/sl-discovery-map.js'), context);
  const venues = [{id: 'a', lat: 42.35, lng: -71.07}, {id: 'b', lat: 42.35, lng: -71.07}, {id: 'c', lat: 42.5, lng: -71.07}];
  assert.equal(context.window.SLDiscoveryClusters.groups(venues, 16).length, 3);
  const clustered = context.window.SLDiscoveryClusters.groups(venues, 13);
  assert.equal(clustered.filter(group => group.cluster).length, 1);
  assert.equal(clustered.find(group => group.cluster).venues.length, 2);
});
