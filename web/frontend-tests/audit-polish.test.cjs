'use strict';
// New-user audit (Dec 16 2026): one newsletter ask per screen, a remembered
// "on the list" state, a welcome after signup, auth pages that move people on,
// @mention suggestions and readable venue hours in the browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const reply = (status, body) => ({ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body)});

function page(file, url, storage) {
  const dom = new JSDOM(read(file), {url, runScripts: 'outside-only', pretendToBeVisual: true});
  for (const [k, v] of Object.entries(storage || {})) dom.window.localStorage.setItem(k, v);
  return dom;
}

test('home shows one newsletter ask: the footer strip, with no in-page band', async () => {
  const dom = page('index.html', 'https://scenelink.test/');
  try {
    dom.window.eval(read('js/sl-newsletter-form.js'));
    await tick();
    const strip = dom.window.document.querySelector('footer .sln--footer');
    assert.equal(strip.hidden, false);
    assert.equal(dom.window.document.querySelectorAll('form[data-sl-newsletter]').length, 1);
    assert.equal(dom.window.document.querySelector('[data-sl-newsletter-placement]'), null);
    assert.doesNotMatch(read('css/sl-footer.css'), /home-band|sln--band|sln--compact/);
  } finally { dom.window.close(); }
});

test('other pages keep the footer strip until the visitor has joined', async () => {
  const dom = page('about.html', 'https://scenelink.test/about');
  try {
    dom.window.eval(read('js/sl-newsletter-form.js'));
    await tick();
    const strip = dom.window.document.querySelector('footer .sln--footer');
    assert.equal(strip.hidden, false);
    assert.equal(strip.querySelector('.sln-onlist'), null);
  } finally { dom.window.close(); }
});

test('a successful signup is remembered and later footers say "You’re on the list"', async () => {
  const first = page('about.html', 'https://scenelink.test/about');
  try {
    first.window.fetch = async () => reply(202, {ok: true, message: 'If confirmation is needed, check your inbox for a link to join.'});
    first.window.eval(read('js/sl-newsletter-form.js'));
    await tick();
    const form = first.window.document.querySelector('footer form[data-sl-newsletter]');
    form.elements.email.value = 'fixture@example.invalid';
    form.dispatchEvent(new first.window.Event('submit', {bubbles: true, cancelable: true}));
    await tick();
    const saved = first.window.localStorage.getItem('sl_newsletter_subscribed');
    assert(saved);
    assert(!saved.includes('fixture@example.invalid'), 'the address itself is never stored');
    const later = page('events.html', 'https://scenelink.test/events', {sl_newsletter_subscribed: saved});
    try {
      later.window.eval(read('js/sl-newsletter-form.js'));
      await tick();
      const strip = later.window.document.querySelector('footer .sln--footer');
      assert.match(strip.querySelector('.sln-onlist').textContent, /You’re on the list/);
      assert.equal(strip.querySelector('form').hidden, true);
    } finally { later.window.close(); }
  } finally { first.window.close(); }
});

test('a failed signup is not remembered', async () => {
  const dom = page('about.html', 'https://scenelink.test/about');
  try {
    dom.window.fetch = async () => reply(503, {error: 'Email signup is temporarily unavailable. Please try again later.'});
    dom.window.eval(read('js/sl-newsletter-form.js'));
    await tick();
    const form = dom.window.document.querySelector('footer form[data-sl-newsletter]');
    form.elements.email.value = 'fixture@example.invalid';
    form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}));
    await tick();
    assert.equal(dom.window.localStorage.getItem('sl_newsletter_subscribed'), null);
  } finally { dom.window.close(); }
});

test('/login and /signup send signed-in people on to a safe destination', async () => {
  for (const [search, expected] of [['?next=/my-lists', '/my-lists'], ['?next=//evil.example', '/'], ['?next=/login', '/'], ['', '/']]) {
    const replaced = [];
    const window = {
      location: {search, pathname: '/login', replace: url => replaced.push(url)},
      SLAuth: {isAuthed: () => true},
      SLAuthUI: {open() { throw new Error('should not open for a signed-in visitor'); }},
      addEventListener() {}
    };
    const document = {readyState: 'complete', body: {getAttribute: () => 'login'}, querySelector: () => null, addEventListener() {}};
    vm.runInNewContext(read('js/sl-auth-entry.js'), {window, document, URLSearchParams, setTimeout});
    assert.deepEqual(replaced, [expected], search);
  }
  const css = read('css/sl-auth-ui.css');
  assert.match(read('css/sl-auth-page.css'), /\.sl-auth-overlay\.is-inline \{/);
  assert.match(css, /\.sl-auth-welcome-mode #slSignupForm \.sl-auth-field/);
  assert(read('css/sl-bundle-7d.css').includes('.sl-auth-welcome-mode'), 'bundled auth CSS stays in sync');
});

test('the feed loads @mention suggestions and the venue detail formats hours and phones', () => {
  const feed = read('social-feed.html');
  assert.match(feed, /\/js\/sl-mention-autocomplete\.js\?v=/);
  const src = read('js/sl-mention-autocomplete.js');
  assert.match(src, /\/users\/search\?limit=6&q=/);
  assert.match(src, /role', 'listbox'/);
  const ctx = {window: {}, document: {addEventListener() {}, body: {appendChild() {}}}};
  ctx.window.addEventListener = () => {};
  vm.runInNewContext(src, Object.assign(ctx, {setTimeout, clearTimeout}));
  const q = ctx.window.SLMentions.query({value: 'dinner with @jor', selectionStart: 16});
  assert.deepEqual({...q}, {start: 12, end: 16, q: 'jor'});
  assert.equal(ctx.window.SLMentions.query({value: 'email a@b.co', selectionStart: 12}), null);

  const detail = read('js/sl-venue-detail.js');
  const server = fs.readFileSync(path.resolve(__dirname, '../../src/services/venue-format.js'), 'utf8');
  const body = server.split("'use strict';")[1].split('module.exports')[0].trim();
  assert(detail.replace(/\n  /g, '\n').includes(body), 'browser copy matches src/services/venue-format.js');
  assert.match(detail, /friendlyHours\(v\.hours_display\)/);
  assert.match(detail, /field\('Hours', hours/);
});
