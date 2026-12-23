'use strict';
// Concierge privacy: personalization is opt-in (off for new accounts) and the first Concierge
// request waits for an explicit OpenAI data-sharing choice. Local fixtures only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../frontend/js/ai-concierge-v5.js'), 'utf8');
const pause = (ms = 10) => new Promise(r => setTimeout(r, ms));
async function until(fn, label) { for (let i = 0; i < 200; i++) { if (fn()) return; await pause(5); } assert.fail('timed out: ' + (label || 'condition')); }
const frame = (event, data) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
function sseBody(frames) { const enc = new TextEncoder(); let i = 0; return { getReader: () => ({ read: () => i < frames.length ? Promise.resolve({ done: false, value: enc.encode(frames[i++]) }) : Promise.resolve({ done: true }) }) }; }

async function setup(t, { signedIn = true, preset = null } = {}) {
  const errors = [], calls = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://scenelink.test/index.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window; w.TextDecoder = TextDecoder;
  if (signedIn) w.localStorage.setItem('sl_jwt_token', 'test-only-token');
  if (preset) w.localStorage.setItem('sl_concierge_personalize:session:test-only-token', preset);
  w.fetch = async (url, opts = {}) => {
    url = String(url);
    assert(url.startsWith('/api/'), 'fixture must never use a live service');
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (url === '/api/concierge/chat') return { ok: true, status: 200, body: sseBody([frame('done', { reply: 'TEST ONLY picks.', venues: [], events: [], suggestions: [], state: null })]) };
    return { ok: true, status: 200, json: async () => ({ suggestions: [], ai_pilot: false }) };
  };
  t.after(() => { assert.deepEqual(errors, []); w.close(); });
  w.eval(source);
  await until(() => w.SLConcierge, 'widget');
  w.SLConcierge.open();
  const d = w.document;
  const ask = msg => { w.SLConcierge.draft(msg); d.querySelector('.slc-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); };
  const button = text => [...d.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  const chat = () => calls.filter(c => c.url === '/api/concierge/chat' || c.url === '/api/concierge');
  return { w, d, calls, ask, button, chat };
}

test('new signed-in account: "Personalize with my rankings" starts OFF', async t => {
  const ui = await setup(t);
  const sw = ui.d.querySelector('[data-slc-personal]');
  assert(sw, 'personalization switch shown to signed-in members');
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.match(ui.d.querySelector('.slc-welcome').textContent, /Personalization is off/);
  sw.click();
  assert.equal(ui.d.querySelector('[data-slc-personal]').getAttribute('aria-checked'), 'true', 'member can opt in explicitly');
  assert.equal(ui.w.localStorage.getItem('sl_concierge_personalize:session:test-only-token'), 'on', 'personalization choice is stored under this account');
  assert.equal(ui.w.localStorage.getItem('sl_concierge_personalize'), null, 'no browser-wide personalization key');
});

test('first Concierge request shows an explicit OpenAI data-sharing choice and sends nothing until chosen', async t => {
  const ui = await setup(t);
  ui.ask('Italian dinner in the North End');
  await until(() => ui.d.querySelector('.slc-consent'), 'consent gate');
  await pause(30);
  assert.equal(ui.chat().length, 0, 'no Concierge request before the choice');
  const text = ui.d.querySelector('.slc-consent').textContent;
  assert.match(text, /OpenAI/);
  assert.match(text, /Personalization is OFF: your rankings, saved lists and plans are not shared with OpenAI/);
  assert(ui.button('Share with OpenAI'));
  assert(ui.button('Don\u2019t share (directory only)'));
  ui.button('Share with OpenAI').click();
  await until(() => ui.chat().length === 1, 'request after consent');
  assert.equal(ui.chat()[0].body.ai, true);
  assert.equal(ui.chat()[0].body.personalize, false, 'personalization stays off unless opted in');
  assert.equal(ui.chat()[0].body.message, 'Italian dinner in the North End');
  // Later requests reuse the explicit choice.
  await pause(60);
  ui.ask('Cheaper');
  await until(() => ui.chat().length === 2, 'follow-up');
  assert.equal(ui.chat()[1].body.ai, true);
});

test('choosing directory-only sends ai:false so the backend never forwards the message to OpenAI', async t => {
  const ui = await setup(t);
  ui.ask('Rooftop bars');
  await until(() => ui.d.querySelector('.slc-consent'), 'consent gate');
  ui.button('Don\u2019t share (directory only)').click();
  await until(() => ui.chat().length === 1, 'directory request');
  assert.equal(ui.chat()[0].body.ai, false);
});

test('Cancel on the consent gate sends nothing; opted-in personalization is described in the notice', async t => {
  const ui = await setup(t, { preset: 'on' });
  ui.ask('Something I would like');
  await until(() => ui.d.querySelector('.slc-consent'), 'consent gate');
  assert.match(ui.d.querySelector('.slc-consent').textContent, /Personalization is ON: your rankings, saved lists and plans may also be shared with OpenAI/);
  ui.button('Cancel').click();
  await pause(30);
  assert.equal(ui.chat().length, 0);
  assert.equal(ui.d.querySelector('.slc-consent'), null);
});

test('guest first request is also gated before anything is sent', async t => {
  const ui = await setup(t, { signedIn: false });
  ui.ask('Brunch in Back Bay');
  await until(() => ui.d.querySelector('.slc-consent'), 'consent gate');
  await pause(30);
  assert.equal(ui.chat().length, 0);
  assert.match(ui.d.querySelector('.slc-consent').textContent, /not signed in, so no account data is shared/);
});
