'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('legacy mock main.js is gone and no page references it', () => {
  assert.equal(fs.existsSync(path.join(root, 'js/main.js')), false);
  const pages = fs.readdirSync(root).filter(name => name.endsWith('.html'))
    .concat(fs.readdirSync(path.join(root, 'neighborhoods')).filter(name => name.endsWith('.html')).map(name => 'neighborhoods/' + name));
  for (const page of pages) {
    assert.doesNotMatch(read(page), /(?:src|href)=["'][^"']*\/js\/main\.js/, page);
    assert.doesNotMatch(read(page), /olivia_critic/, page);
  }
  const baseline = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../frontend-evidence/baseline-manifest.json'), 'utf8'));
  assert.equal(baseline['js/main.js'], undefined);
});

test('discover page uses the shared header, one Ask Concierge, and an honest empty state', async () => {
  const html = read('discover.html');
  assert.match(html, /data-sl-auth-action="login">Sign in</);
  assert.match(html, /data-sl-auth-action="signup">Join</);
  assert.match(html, /data-sl-universal-search-host/);
  assert.match(html, /js\/sl-footer\.js/);
  assert.match(html, /Become a SceneLink Explorer/);
  assert.match(html, /Apply for Verified Badge/);
  assert.match(read('_redirects'), /^\/discover\s+\/discover\.html\s+200/m);
  for (const file of ['../../netlify.toml', 'netlify.toml']) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /from = "\/discover"/);
  }
  const dom = new JSDOM(html, { url: 'https://scenelink.test/discover', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const calls = [];
  w.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    const pathName = String(url);
    let body = { items: [], has_more: false, next_cursor: null };
    if (pathName.includes('/api/neighborhoods')) body = { neighborhoods: [{ slug: 'seaport', name: 'Seaport' }] };
    return new w.Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  w.eval(read('js/sl-universal-search.js'));
  w.eval(read('js/sl-boston.js'));w.eval(read('js/sl-discover.js'));
  await new Promise(resolve => setTimeout(resolve, 40));
  const doc = w.document;
  assert.equal(doc.querySelectorAll('.slus-ai').length, 1);
  assert.equal(doc.querySelector('.slus-ai').textContent, 'Ask Concierge');
  // One Concierge action in the shared header; the search's own Ask Concierge button
  // stays in the DOM for the existing activation path but is hidden by the header CSS.
  assert.equal(doc.querySelectorAll('[data-slh-concierge]').length, 2, 'header button + drawer button');
  assert.equal(doc.querySelectorAll('.sl-phase8-linklike').length, 0, 'the old nav Ask AI entry is gone');
  assert.match(read('css/sl-header.css'), /#slHeader \.slh-search \.slus-ai\{display:none !important\}/);
  assert.equal(doc.getElementById('sldEmpty').hidden, false);
  assert.match(doc.getElementById('sldEmpty').textContent, /Become a SceneLink Explorer/);
  assert.match(doc.getElementById('sldEmpty').textContent, /Apply for Verified Badge/);
  assert.equal(doc.querySelectorAll('.sld-card').length, 0);
  assert.doesNotMatch(doc.body.textContent, /olivia_critic|5\.0 \(1\)|sample review/i);
  assert.equal(doc.querySelector('[data-role="explorer"]').textContent, 'Explorers');
  doc.querySelector('[data-role="critic"]').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(doc.querySelector('[data-role="critic"]').getAttribute('aria-pressed'), 'true');
  assert(calls.some(url => url.includes('role=critic')));
  w.close();
});

test('an empty Discover response does not insert a rail', async () => {
  const dom = new JSDOM('<!doctype html><body><main></main><footer class="sl-footer"></footer></body>', { url: 'https://scenelink.test/explore', runScripts: 'outside-only' });
  dom.window.fetch = async () => new dom.window.Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  dom.window.eval(read('js/sl-discover-rail.js'));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(dom.window.document.querySelector('.sld-rail'), null);
  dom.window.close();
});
