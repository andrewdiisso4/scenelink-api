'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const root = path.join(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const release = 'connected-20261207-launch-checks';

for (const [script, kind, metadataKey, pages] of [
  ['sl-email-verification.js', 'email-verification', 'email_verification_controller_cache_key', ['verify-email.html']],
  ['sl-reset-password.js', 'password-reset', 'password_reset_controller_cache_key', ['reset-password.html', 'business-reset-password.html']],
  ['sl-business-access.js', 'business-access', 'business_access_cache_key', ['business.html']]
]) {
  const digest = crypto.createHash('sha256').update(read('js/' + script)).digest('hex').slice(0, 12);
  const key = release + '-' + kind + '-' + digest;
  const source = page => [...read(page).matchAll(/<script[^>]*src="([^"]+)"/g)]
    .map(match => match[1]).find(url => url.startsWith('/js/' + script + '?'));

  test(script + ': each entry page requests the content-addressed controller', () => {
    assert.equal(JSON.parse(read('version.json'))[metadataKey], key);
    for (const page of pages) {
      assert.equal(source(page), '/js/' + script + '?v=' + key, page);
    }
  });

  test(script + ': an older immutable controller cache cannot supply the current URL', async () => {
    const origin = 'https://scenelink.test', listeners = {};
    const oldURL = origin + '/js/' + script + '?v=' + release;
    const newURL = origin + source(pages[0]);
    assert.notEqual(newURL, oldURL);
    const cached = new Map([[oldURL, new Response('old-controller')]]);
    let fetched = 0;
    vm.runInNewContext(read('sw.js'), {
      URL, Response,
      self: { location: { origin }, addEventListener(name, handler) { listeners[name] = handler; } },
      caches: { open: async () => ({
        match: async request => cached.get(request.url),
        put: async (request, response) => cached.set(request.url, response)
      }) },
      fetch: async request => { assert.equal(request.url, newURL); fetched++; return new Response('current-controller'); }
    });
    let completion;
    listeners.fetch({ request: new Request(newURL), respondWith(promise) { completion = promise; } });
    assert.equal(await (await completion).text(), 'current-controller');
    assert.equal(fetched, 1);
    assert.equal(await cached.get(oldURL).text(), 'old-controller');
    assert.equal(await cached.get(newURL).text(), 'current-controller');
  });
}
