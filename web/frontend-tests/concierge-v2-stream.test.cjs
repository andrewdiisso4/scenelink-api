'use strict';
// Concierge v2 streaming client: SSE parsing, rich grounded cards, chips, stop, and
// confirm-before-write. All replies are local TEST ONLY fixtures; no live service.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
function seedConsent(w, v) {
  // Consent is stored per account (or guest) on this device; seed the current owner's key.
  v = v || 'ai';
  const ls = w.localStorage;
  ls.setItem('sl_concierge_ai_consent:guest', v);
  const token = (w.SLAuth && typeof w.SLAuth.getToken === 'function' && w.SLAuth.getToken()) || ls.getItem('sl_jwt_token') || ls.getItem('sl_auth_token') || '';
  if (!token) return;
  let id = null;
  const parts = String(token).split('.');
  if (parts.length === 3) { try { id = JSON.parse(Buffer.from(parts[1], 'base64url').toString()).id || null; } catch (_) {} }
  if (!id) { try { const c = JSON.parse(ls.getItem('sl_user_cache') || ls.getItem('sl_user') || 'null'); const u = c && (c.user || c); if (u && u.id) id = String(u.id); } catch (_) {} }
  ls.setItem('sl_concierge_ai_consent:' + (id ? 'user:' + id : 'session:' + token), v);
}
const source = fs.readFileSync(path.join(__dirname, '../frontend/js/ai-concierge-v5.js'), 'utf8');
const pause = (ms = 10) => new Promise(r => setTimeout(r, ms));
async function until(fn, label) {
  for (let i = 0; i < 200; i++) { if (fn()) return; await pause(5); }
  assert.fail('timed out: ' + (label || 'condition'));
}
const venue = {
  id: '00000000-0000-4000-8000-000000000001', slug: 'test-only-trattoria', name: 'TEST ONLY Trattoria',
  cuisine: 'Italian', neighborhood: 'North End', price_label: '$$', open_status: 'open',
  image_url: '/api/photo?qa=1', lat: 42.36, lng: -71.05, url: '/venues/test-only-trattoria',
  community: { score: 8.7, rankings: 3 }, short_desc: 'TEST ONLY fixture'
};
const frame = (event, data) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';

function sseBody(frames, { hang = false } = {}) {
  const enc = new TextEncoder();
  let i = 0, cancel;
  return {
    getReader: () => ({
      read: () => i < frames.length
        ? Promise.resolve({ done: false, value: enc.encode(frames[i++]) })
        : hang ? new Promise((_, reject) => { cancel = reject; }) : Promise.resolve({ done: true }),
    }),
    abort: () => cancel && cancel(Object.assign(new Error('aborted'), { name: 'AbortError' })),
  };
}

async function setup(t, respond) {
  const errors = [], calls = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://scenelink.test/explore.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc,
  });
  const w = dom.window;
  w.TextDecoder = TextDecoder;
  w.fetch = async (url, opts = {}) => {
    assert(String(url).startsWith('/api/'), 'fixture must never use a live service');
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, body, opts });
    if (url === '/api/concierge/suggestions') return { ok: true, status: 200, json: async () => ({ suggestions: [] }) };
    return respond(url, body, opts);
  };
  t.after(() => { assert.deepEqual(errors, []); w.close(); });
  seedConsent(w);w.eval(source);
  await until(() => w.SLConcierge, 'widget');
  w.SLConcierge.open();
  const d = w.document;
  const ask = msg => { w.SLConcierge.draft(msg); d.querySelector('.slc-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); };
  return { w, d, calls, ask };
}

test('streams a grounded reply with rich venue cards, chips and a map hand-off', async t => {
  const done = { reply: 'TEST ONLY Trattoria is open now in the North End.', venues: [venue], events: [], suggestions: ['Cheaper', 'Closer'], show_on_map: false, state: { turn: 1 } };
  const ui = await setup(t, (url, body, opts) => {
    assert.equal(url, '/api/concierge/chat');
    assert.equal(opts.headers.Accept, 'text/event-stream');
    return { ok: true, status: 200, body: sseBody([
      frame('status', { label: 'Searching SceneLink…' }),
      frame('delta', { text: 'TEST ONLY Trattoria ' }),
      frame('delta', { text: 'is open now in the North End.' }),
      frame('done', done),
    ]) };
  });
  ui.ask('Italian open now near me');
  await until(() => ui.d.querySelector('.slc-vcard'), 'card');
  const posts = ui.calls.filter(c => c.opts.method === 'POST');
  assert.deepEqual(posts.map(c => c.url), ['/api/concierge/chat'], 'one v2 request, no legacy duplicate');
  assert.equal(posts[0].body.message, 'Italian open now near me');
  assert.equal(posts[0].body.location, null, 'location is never sent without permission');
  const card = ui.d.querySelector('.slc-vcard');
  assert.equal(card.dataset.venueId, venue.id);
  assert.match(card.textContent, /TEST ONLY Trattoria/);
  assert.match(card.textContent, /North End/);
  assert.match(card.textContent, /\$\$/);
  assert.match(card.textContent, /8\.7/);
  assert.match(card.textContent, /Open now/);
  assert.equal(card.querySelector('img').getAttribute('src'), '/api/photo?qa=1');
  const actions = [...card.querySelectorAll('.sl-place-primary, .sl-place-icon, .slc-act')].map(b => (b.getAttribute('aria-label') || b.textContent).trim());
  assert.ok(actions.some(a => /Plan with friends/.test(a)), 'Plan with friends');
  assert.ok(actions.some(a => /^Save/.test(a)), 'Save');
  assert.ok(actions.some(a => /^Share/.test(a)), 'Share');
  assert.equal(ui.d.querySelector('.slc-stream-text').textContent, done.reply);
  assert.equal(ui.d.querySelector('.slc-typing'), null, 'typing state clears when done');
  const chips = [...ui.d.querySelectorAll('.slc-chip')].map(b => b.textContent.trim());
  assert.deepEqual(chips.slice(-3), ['Cheaper', 'Closer', 'Show on map']);
  assert.equal(ui.d.querySelector('.slc-send').getAttribute('aria-label'), 'Send');
  // Follow-up carries the conversation state and bounded history.
  ui.calls.length = 0;
  [...ui.d.querySelectorAll('.slc-chip')].find(b => b.textContent === 'Cheaper').click();
  await until(() => ui.calls.some(c => c.url === '/api/concierge/chat'), 'follow-up');
  const follow = ui.calls.find(c => c.url === '/api/concierge/chat').body;
  assert.equal(follow.message, 'Cheaper');
  assert.deepEqual(follow.state, { turn: 1 });
  assert.deepEqual(follow.history.map(h => h.role), ['user', 'assistant']);
  await until(() => ui.d.querySelectorAll('.slc-vcard').length === 2 && !ui.d.querySelector('.slc-typing'), 'follow-up done');
});

test('model-proposed writes need an explicit click and model text never becomes markup', async t => {
  const ui = await setup(t, () => ({ ok: true, status: 200, body: sseBody([
    frame('delta', { text: '<img id="x-inject" src=x>' }),
    frame('done', { reply: '<img id="x-inject" src=x>', venues: [venue], events: [], suggestions: [], action: { type: 'save_to_list', venue_ids: [venue.id, 'not-a-shown-id'] } }),
  ]) }));
  ui.ask('Save the trattoria');
  await until(() => ui.d.querySelector('.slc-confirm'), 'confirm');
  assert.equal(ui.d.querySelector('#x-inject'), null);
  assert.match(ui.d.querySelector('.slc-confirm').textContent, /Save 1 place to a list\? TEST ONLY Trattoria/);
  assert.equal(ui.calls.filter(c => /\/lists/.test(c.url)).length, 0, 'nothing is saved before confirmation');
  [...ui.d.querySelectorAll('.slc-confirm button')].find(b => b.textContent === 'Not now').click();
  assert.equal(ui.d.querySelector('.slc-confirm'), null);
  assert.equal(ui.calls.filter(c => /\/lists/.test(c.url)).length, 0);
});

test('Stop aborts an in-flight stream and keeps the partial text', async t => {
  let body;
  const ui = await setup(t, (url, b, opts) => {
    body = sseBody([frame('delta', { text: 'TEST ONLY partial' })], { hang: true });
    opts.signal.addEventListener('abort', () => body.abort());
    return { ok: true, status: 200, body };
  });
  ui.ask('Long answer please');
  await until(() => /TEST ONLY partial/.test(ui.d.querySelector('.slc-stream-text')?.textContent || ''), 'partial');
  const send = ui.d.querySelector('.slc-send');
  assert.equal(send.getAttribute('aria-label'), 'Stop');
  send.click();
  await until(() => ui.d.querySelector('.slc-stopped'), 'stopped');
  assert.equal(ui.d.querySelector('.slc-stream-text').textContent, 'TEST ONLY partial');
  assert.equal(send.getAttribute('aria-label'), 'Send');
  assert.equal(ui.calls.filter(c => c.url === '/api/concierge').length, 0, 'stopping never falls back to a second request');
});

test('server errors and rate limits are graceful and offer a retry', async t => {
  let n = 0;
  const ui = await setup(t, () => (++n === 1)
    ? { ok: false, status: 429, json: async () => ({ error: 'TEST ONLY slow down' }) }
    : { ok: true, status: 200, body: sseBody([frame('error', { error: 'TEST ONLY trouble' })]) });
  ui.ask('Anything');
  await until(() => [...ui.d.querySelectorAll('.slc-chip')].some(b => b.textContent === 'Try again'), 'retry');
  assert.match(ui.d.querySelector('.slc-stream-text').textContent, /TEST ONLY slow down/);
  [...ui.d.querySelectorAll('.slc-chip')].find(b => b.textContent === 'Try again').click();
  await until(() => /TEST ONLY trouble/.test(ui.d.body.textContent), 'error frame');
  assert.equal(ui.calls.filter(c => c.url === '/api/concierge/chat').length, 2);
  assert.equal(ui.d.querySelectorAll('.slc-msg-user').length, 1, 'retry does not echo the message twice');
});
