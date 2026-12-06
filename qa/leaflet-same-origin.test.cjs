'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const frontend = path.join(__dirname, '../web/frontend');
const vendor = '/vendor/leaflet/1.9.4/';
const loader = fs.readFileSync(path.join(frontend, 'js/sl-perf-loader.js'), 'utf8');
const pins = {
  'leaflet.css': 'p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=',
  'leaflet.js': '20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='
};
function bootLoader() {
  const nodes = [];
  const window = { addEventListener() {} };
  const document = {
    readyState: 'loading',
    addEventListener() {},
    head: { appendChild(node) { node.isConnected = true; nodes.push(node); } },
    createElement(tag) {
      return { tag, dataset: {}, remove() { this.isConnected = false; } };
    },
    querySelector() { return nodes.find(node => node.tag === 'link' && node.isConnected) || null; }
  };
  vm.runInNewContext(loader, { document, window, setTimeout, clearTimeout }, { timeout: 1000 });
  return { window, nodes };
}
test('vendored Leaflet matches upstream JS and CSS integrity; required images and license are shipped', () => {
  for (const [file, expected] of Object.entries(pins)) {
    const bytes = fs.readFileSync(path.join(frontend, vendor, file));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('base64'), expected);
  }
  for (const file of ['layers.png', 'layers-2x.png', 'marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png']) {
    const bytes = fs.readFileSync(path.join(frontend, vendor, 'images', file));
    assert.deepEqual(bytes.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'));
  }
  assert.match(fs.readFileSync(path.join(frontend, vendor, 'LICENSE'), 'utf8'), /BSD 2-Clause License/);
});
test('lazy loader shares a same-origin integrity-checked request and waits for both assets', async () => {
  const { window, nodes } = bootLoader();
  assert.equal(nodes.length, 0);
  const first = window.SLLeaflet.load();
  assert.equal(window.SLLeaflet.load(), first);
  const [css, script] = nodes;
  assert.equal(css.href, vendor + 'leaflet.css');
  assert.equal(script.src, vendor + 'leaflet.js');
  assert.equal(css.integrity, 'sha256-' + pins['leaflet.css']);
  assert.equal(script.integrity, 'sha256-' + pins['leaflet.js']);
  let ready = false;
  first.then(() => { ready = true; });
  window.L = { map() {}, version: '1.9.4' };
  script.onload();
  await Promise.resolve();
  assert.equal(ready, false);
  css.onload();
  assert.equal(await first, window.L);
  assert.equal(await window.SLLeaflet.load(), window.L);
  assert.equal(nodes.length, 2);
});
test('a failed map asset clears the in-flight load so the next attempt can succeed', async () => {
  const { window, nodes } = bootLoader();
  const first = window.SLLeaflet.load();
  nodes[0].onerror();
  await assert.rejects(first, /stylesheet unavailable/);
  assert.equal(nodes.filter(node => node.isConnected).length, 0);
  const retry = window.SLLeaflet.load();
  assert.notEqual(retry, first);
  nodes[2].onload();
  window.L = { map() {} };
  nodes[3].onload();
  assert.equal(await retry, window.L);
});
