'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('business copy no longer says team access or the developer API are planned', () => {
  const html = read('business.html');
  assert.match(html, /Role-based team access for owners, managers, and staff/);
  assert.match(html, /Developer API for public venue and event data/);
  assert.doesNotMatch(html, /Role-based team access &mdash; planned/);
  assert.doesNotMatch(html, /Developer API &mdash; planned/);
  assert.match(html, /data-panel="team"/);
  assert.match(html, /id="panel-team"/);
});

test('invite, developer docs, and key pages exist with the current cache marker', () => {
  const tag = JSON.parse(read('version.json')).sw_version.replace(/^sl-/, '');
  for (const file of ['business-invite.html', 'developers.html']) {
    const html = read(file);
    assert.match(html, new RegExp('\\?v=' + tag));
  }
  assert.match(read('js/sl-business-invite.js'), /\/login\?next=/);
  assert.match(read('js/sl-developers.js'), /\/api\/developer/);
  assert.match(read('openapi-v1-public.json'), /\/api\/v1\/public\/venues/);
  const redirects = read('_redirects');
  assert.match(redirects, /\/developers\s+\/developers.html/);
  assert.match(redirects, /\/business\/invite\s+\/business-invite.html/);
});
