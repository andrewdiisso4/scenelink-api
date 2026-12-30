'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const frontendRoot = path.resolve(__dirname, '../frontend');
const readFront = p => fs.readFileSync(path.join(frontendRoot, p), 'utf8');
const tick = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

test('auth inputs use >= 16px font size in standalone and bundled CSS to prevent iOS Safari zoom', () => {
  for (const cssPath of ['css/sl-auth-ui.css', 'css/sl-bundle-7d.css']) {
    const css = readFront(cssPath);
    const match = css.match(/\.sl-auth-input\s*\{[^}]*font-size:\s*(\d+)px/);
    assert.ok(match, cssPath + ' defines .sl-auth-input font-size');
    assert.ok(Number(match[1]) >= 16, cssPath + ' .sl-auth-input font-size must be >= 16px, got ' + match[1]);
  }
});

test('sl-page-guard restores sl-authed class and hides gate when user signs in via modal', async t => {
  const dom = new JSDOM('<!doctype html><html><body data-sl-page="requires-auth" data-sl-page-label="Messages"><main>Inbox</main></body></html>', {
    url: 'https://scenelink.example.invalid/messages',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  let authed = false;
  w.SLAuth = { isAuthed: () => authed };
  w.eval(readFront('js/sl-page-guard.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

  assert.equal(w.document.body.classList.contains('sl-loggedout'), true);
  assert.equal(w.document.body.classList.contains('sl-authed'), false);
  assert.ok(w.document.getElementById('sl-gate-overlay-el'));

  authed = true;
  w.dispatchEvent(new w.CustomEvent('sl-auth-changed', { detail: { authed: true, user: { id: 'u1' } } }));

  assert.equal(w.document.getElementById('sl-gate-overlay-el'), null);
  assert.equal(w.document.body.classList.contains('sl-authed'), true);
  assert.equal(w.document.body.classList.contains('sl-loggedout'), false);
});

test('SLAuth.logoutAll revokes all sessions and clears client storage; SLApi.setToken guards falsy values', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://scenelink.example.invalid/',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.console.log = () => {};
  w.AbortController = AbortController;
  w.localStorage.setItem('sl_jwt_token', 'tok-123');
  w.localStorage.setItem('sl_user_cache', JSON.stringify({ user: { id: 'u1' } }));
  const calls = [];
  w.fetch = async (url, opts) => {
    calls.push({ url, method: opts.method, auth: opts.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ ok: true, revoked_all: true }), text: async () => '{"ok":true,"revoked_all":true}' };
  };
  w.eval(readFront('js/sl-api.js'));
  w.eval(readFront('js/sl-auth-core.js'));

  // SLApi.setToken(null) removes instead of storing "null"
  w.SLApi.setToken('');
  assert.equal(w.localStorage.getItem('sl_jwt_token'), null);
  w.SLApi.setToken('tok-123');
  assert.equal(w.localStorage.getItem('sl_jwt_token'), 'tok-123');

  let authEvent = null;
  w.addEventListener('sl-auth-changed', e => { authEvent = e.detail; });
  const res = await w.SLAuth.logoutAll({ reload: false });
  assert.equal(res.revoked_all, true);
  assert.equal(w.localStorage.getItem('sl_jwt_token'), null);
  assert.equal(w.localStorage.getItem('sl_user_cache'), null);
  assert.equal(authEvent.authed, false);
  assert.equal(authEvent.user, null);
  assert.ok(calls.some(c => c.url.endsWith('/auth/logout-all') && c.method === 'POST' && c.auth === 'Bearer tok-123'));
});

test('sl-auth-ui decodes UTF-8 non-ASCII Google ID token payload with unpadded base64url', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://scenelink.example.invalid/',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.console.log = () => {};
  w.TextDecoder = TextDecoder;
  w.SL_CONFIG = { GOOGLE_CLIENT_ID: 'client-123' };
  let capturedInit = null;
  w.google = {
    accounts: {
      id: {
        initialize: cfg => { capturedInit = cfg; },
        renderButton: () => {},
      },
    },
  };
  const exchanged = [];
  w.SLAuth = {
    token: () => '',
    loginWithGoogle: async tok => { exchanged.push(tok); return { id: 'u1', display_name: 'José García' }; },
  };
  w.eval(readFront('js/sl-auth-ui.js'));
  w.SLAuthUI.open('login');
  await tick();

  assert.ok(capturedInit && capturedInit.nonce);
  const payloadObj = { sub: 'g1', email: 'jose@example.invalid', name: 'José García 🎉', nonce: capturedInit.nonce };
  const payloadB64Url = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const fakeJwt = 'eyJhbGciOiJSUzI1NiJ9.' + payloadB64Url + '.sig';
  capturedInit.callback({ credential: fakeJwt });
  await tick();

  assert.equal(exchanged.length, 1);
  assert.equal(exchanged[0], fakeJwt);
});

test('sl-auth-ui preserves specific EMAIL_TAKEN and USERNAME_TAKEN server errors on signup', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://scenelink.example.invalid/',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.console.log = () => {};
  w.SL_CONFIG = {};
  w.SLAuth = {
    token: () => '',
    signup: async () => {
      const err = new Error('An account with that email already exists. Try signing in instead.');
      err.status = 409;
      err.body = { code: 'EMAIL_TAKEN', error: err.message };
      throw err;
    },
  };
  w.eval(readFront('js/sl-auth-ui.js'));
  w.SLAuthUI.open('signup');
  const form = w.document.querySelector('[data-form="signup"]');
  form.elements.namedItem('display_name').value = 'Alice';
  form.elements.namedItem('username').value = 'alice_bos';
  form.elements.namedItem('email').value = 'alice@example.invalid';
  form.elements.namedItem('password').value = 'strong-pass-123';
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick();

  const errText = w.document.querySelector('[data-sl-error]').textContent;
  assert.equal(errText, 'An account with that email already exists. Try signing in instead.');
});

test('sl-auth-entry blocks open redirects and auth-page loops while keeping safe paths', () => {
  const src = readFront('js/sl-auth-entry.js');
  const match = src.match(/function destination\(\)\s*\{[\s\S]*?return '\/';\s*\}/);
  assert.ok(match, 'destination() helper exists');
  const runDest = search => {
    const fn = new Function('window', match[0] + '; return destination();');
    return fn({ location: { search } });
  };
  assert.equal(runDest('?next=%2Fexplore%3Farea%3Dsouth-end'), '/explore?area=south-end');
  assert.equal(runDest('?next=%2F%2Fevil.com'), '/');
  assert.equal(runDest('?next=%2F%5Cevil.com'), '/');
  assert.equal(runDest('?next=%2Flogin%23foo'), '/');
  assert.equal(runDest('?next=%2Freset-password'), '/');
  assert.equal(runDest('?next=%2Fverify-email.html'), '/');
  assert.equal(runDest('?next=https%3A%2F%2Fevil.com'), '/');
});
