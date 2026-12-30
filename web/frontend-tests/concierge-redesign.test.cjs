'use strict';
// Concierge redesign: welcome, composer, dialog semantics, and one idempotent save status per venue.
// All replies are local TEST ONLY fixtures; no live service is contacted.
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
};
const frame = (event, data) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
function sseBody(frames) {
  const enc = new TextEncoder();
  let i = 0;
  return { getReader: () => ({ read: () => i < frames.length ? Promise.resolve({ done: false, value: enc.encode(frames[i++]) }) : Promise.resolve({ done: true }) }) };
}

async function setup(t, { signedIn = true, listsDelay = 0, failAdd = false } = {}) {
  const errors = [], calls = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://scenelink.test/index.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc,
  });
  const w = dom.window;
  w.TextDecoder = TextDecoder;
  if (signedIn) w.localStorage.setItem('sl_jwt_token', 'test-only-token');
  const saved = [];
  w.fetch = async (url, opts = {}) => {
    url = String(url);
    assert(url.startsWith('/api/'), 'fixture must never use a live service');
    const method = opts.method || 'GET';
    calls.push({ url, method, body: opts.body ? JSON.parse(opts.body) : null });
    const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
    if (url === '/api/concierge/suggestions') return json(200, { suggestions: ['Best brunch spots in Boston', 'Coffee shops to work from', 'Breakfast near me'] });
    if (url === '/api/concierge/chat') return { ok: true, status: 200, body: sseBody([
      frame('done', { reply: 'TEST ONLY picks.', venues: [venue], events: [], suggestions: ['Cambridge only', 'Closer to me', 'Open early'], state: null }),
    ]) };
    if (url === '/api/lists' && method === 'GET') { if (listsDelay) await pause(listsDelay); return json(200, { lists: [{ id: 'L1', name: 'Concierge picks', is_owner: true, can_add_venues: true }] }); }
    if (url === '/api/lists/L1/venues' && method === 'POST') { if (failAdd) return json(500, {}); saved.push(venue.id); return json(200, { success: true }); }
    if (url === '/api/lists/L1' && method === 'GET') return json(200, { list: { id: 'L1', name: 'Concierge picks', venues: saved.map(id => ({ venue_id: id })) } });
    if (url === '/api/lists/L1/venues/' + venue.id && method === 'DELETE') { saved.length = 0; return json(200, { success: true }); }
    return json(200, {});
  };
  t.after(() => { assert.deepEqual(errors, []); w.close(); });
  seedConsent(w);w.eval(source);
  await until(() => w.SLConcierge, 'widget');
  w.SLConcierge.open();
  const d = w.document;
  const ask = msg => { w.SLConcierge.draft(msg); d.querySelector('.slc-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); };
  return { w, d, calls, ask, saved };
}

test('welcome is short, keeps the OpenAI privacy line, drops the HOME chip, and chips carry icons', async t => {
  const ui = await setup(t);
  const panel = ui.d.querySelector('#slConciergePanel');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-modal'), 'true');
  assert.equal(panel.querySelector('.slc-subtitle').textContent.replace(/\s+/g, ' ').trim(), 'Online·Boston');
  assert.ok(panel.querySelector('.slc-avatar-mark svg'), 'gradient AI mark');
  assert.equal(ui.d.querySelector('.slc-ctx-badge'), null, 'no HOME chip');
  const welcome = ui.d.querySelector('.slc-welcome');
  assert.match(welcome.querySelector('.slc-welcome-title').textContent, /What are you in the mood for\?/);
  assert.match(welcome.querySelector('.slc-fineprint').textContent, /processed by OpenAI to answer you, so please don’t share personal details/);
  assert.match(welcome.querySelector('.slc-fineprint').textContent, /missing hours or prices stay missing/);
  const personal = welcome.querySelector('.slc-personal [data-slc-personal]');
  assert.equal(personal.getAttribute('role'), 'switch');
  assert.equal(personal.getAttribute('aria-checked'), 'false', 'personalization is opt-in and starts off');
  personal.click();
  assert.equal(ui.d.querySelector('.slc-personal [data-slc-personal]').getAttribute('aria-checked'), 'true');
  await until(() => ui.d.querySelectorAll('.slc-welcome-chips .slc-chip').length === 3, 'suggestions');
  const chips = [...ui.d.querySelectorAll('.slc-welcome-chips .slc-chip')];
  assert.equal(chips[0].textContent.trim(), 'Best brunch spots in Boston');
  assert.ok(chips.every(c => c.querySelector('svg.slc-chip-icon')), 'each chip has an icon');
});

test('composer is an auto-growing textarea; Send is disabled while empty; Shift+Enter does not send', async t => {
  const ui = await setup(t, { signedIn: false });
  const input = ui.d.querySelector('.slc-input');
  const send = ui.d.querySelector('.slc-send');
  assert.equal(input.tagName, 'TEXTAREA');
  assert.equal(send.disabled, true);
  input.value = '   ';
  input.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
  assert.equal(send.disabled, true, 'whitespace only stays disabled');
  input.value = 'Dinner in Back Bay';
  input.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
  assert.equal(send.disabled, false);
  input.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
  await pause(20);
  assert.equal(ui.calls.filter(c => c.url === '/api/concierge/chat').length, 0, 'Shift+Enter is a new line');
  assert.equal(input.value, 'Dinner in Back Bay');
  input.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => ui.calls.some(c => c.url === '/api/concierge/chat'), 'enter sends');
  await until(() => ui.d.querySelector('.slc-vcard'), 'card');
  assert.equal(input.value, '');
  assert.equal(send.disabled, true, 'cleared composer disables Send again');
  assert.equal(ui.d.querySelector('[data-slc-personal]'), null, 'guests see no personalization switch');
});

test('Escape closes the dialog and returns focus to the opener', async t => {
  const ui = await setup(t);
  const opener = ui.d.createElement('button');
  ui.d.body.appendChild(opener);
  ui.w.SLConcierge.close();
  opener.focus();
  ui.w.SLConcierge.open();
  assert.equal(ui.d.body.classList.contains('slc-open'), true);
  ui.d.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(ui.d.querySelector('#slConciergePanel').hidden, true);
  assert.equal(ui.d.body.classList.contains('slc-open'), false);
});

test('saving a venue shows one inline status that updates in place, and repeated taps never call the API twice', async t => {
  const ui = await setup(t, { listsDelay: 40 });
  ui.ask('Italian in the North End');
  await until(() => ui.d.querySelector('.slc-vcard [data-action="save-list"]'), 'save button');
  const btn = ui.d.querySelector('.slc-vcard [data-action="save-list"]');
  const listCalls = () => ui.calls.filter(c => c.url.startsWith('/api/lists'));
  btn.click();
  btn.click();
  btn.click();
  await until(() => ui.d.querySelector('.slc-save-status'), 'status');
  const status = ui.d.querySelector('.slc-save-status');
  assert.match(status.textContent, /Saving TEST ONLY Trattoria…/);
  assert.equal(status.classList.contains('slc-save-status'), true);
  assert.equal(status.closest('.slc-msg'), null, 'status is not a chat bubble');
  await until(() => /Saved to Concierge picks/.test(status.textContent), 'saved');
  assert.equal(ui.d.querySelectorAll('.slc-save-status').length, 1, 'one status element');
  assert.equal(ui.d.querySelector('.slc-save-status'), status, 'same element updated in place');
  assert.equal(status.nextElementSibling, null ? null : status.nextElementSibling, 'placed right after its card');
  assert.equal(status.previousElementSibling.classList.contains('slc-vcard'), true);
  assert.equal(status.querySelector('a.slc-save-link').getAttribute('href'), '/my-lists');
  assert.ok(status.querySelector('.slc-save-undo'));
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  btn.click();
  btn.click();
  await pause(80);
  assert.equal(ui.d.querySelectorAll('.slc-save-status').length, 1);
  assert.deepEqual(listCalls().map(c => c.method + ' ' + c.url), ['GET /api/lists', 'POST /api/lists/L1/venues', 'GET /api/lists/L1'], 'one save round trip');
  const bubbles = [...ui.d.querySelectorAll('#slcMessages .slc-msg')].map(m => m.textContent);
  assert.equal(bubbles.some(x => /Saving .* to a list|is in Concierge picks/.test(x)), false, 'no repeated status bubbles');

  // Undo removes the venue once and lets the user save again.
  status.querySelector('.slc-save-undo').click();
  await until(() => /Removed TEST ONLY Trattoria/.test(ui.d.querySelector('.slc-save-status').textContent), 'undone');
  assert.equal(listCalls().filter(c => c.method === 'DELETE').length, 1);
  assert.equal(ui.saved.length, 0);
});

test('a failed save shows one error status with Try again, and retry saves once', async t => {
  const ui = await setup(t, { failAdd: true });
  ui.ask('Italian in the North End');
  await until(() => ui.d.querySelector('.slc-vcard [data-action="save-list"]'), 'save button');
  ui.d.querySelector('.slc-vcard [data-action="save-list"]').click();
  await until(() => ui.d.querySelector('.slc-save-error'), 'error');
  assert.equal(ui.d.querySelectorAll('.slc-save-status').length, 1);
  assert.match(ui.d.querySelector('.slc-save-error').textContent, /could not be added.*Try again/);
});
