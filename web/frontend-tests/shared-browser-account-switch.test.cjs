'use strict';
// Shared-browser privacy: a second signed-in account never inherits the first account's
// AI/Concierge consent, personalization switch, onboarding preferences or recent searches,
// whether the switch happens through sign-out + sign-in or by replacing the session directly.
// Fictional accounts and local fixtures only; every fetch is stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const read = f => fs.readFileSync(path.join(__dirname, '../frontend/js', f), 'utf8');
const pause = (ms = 10) => new Promise(r => setTimeout(r, ms));
async function until(fn, label) { for (let i = 0; i < 200; i++) { if (fn()) return; await pause(5); } assert.fail('timed out: ' + (label || 'condition')); }
const frame = (event, data) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
function sseBody(frames) { const enc = new TextEncoder(); let i = 0; return { getReader: () => ({ read: () => i < frames.length ? Promise.resolve({ done: false, value: enc.encode(frames[i++]) }) : Promise.resolve({ done: true }) }) }; }
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (id, nonce) => b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ id, role: 'user', jti: nonce || 'n1' }) + '.sig';

async function browser(t, seed = {}) {
  const errors = [], calls = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://scenelink.test/index.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window; w.TextDecoder = TextDecoder;
  for (const [k, v] of Object.entries(seed)) w.localStorage.setItem(k, v);
  w.fetch = async (url, opts = {}) => {
    url = String(url);
    assert(url.startsWith('/api/'), 'fixture must never use a live service');
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (url === '/api/concierge/chat') return { ok: true, status: 200, body: sseBody([frame('done', { reply: 'TEST ONLY picks.', venues: [], events: [], suggestions: [], state: null })]) };
    return { ok: true, status: 200, json: async () => ({ suggestions: [], ai_pilot: false }) };
  };
  t.after(() => { assert.deepEqual(errors, []); w.close(); });
  w.eval(read('sl-header.js'));
  w.eval(read('sl-search.js'));
  w.eval(read('ai-concierge-v5.js'));
  await until(() => w.SLConcierge, 'widget');
  const d = w.document;
  const ls = w.localStorage;
  const signIn = (id, nonce) => { ls.setItem('sl_jwt_token', jwt(id, nonce)); ls.setItem('sl_user_cache', JSON.stringify({ user: { id } })); w.dispatchEvent(new w.Event('sl-auth-changed')); };
  const signOut = () => { ls.removeItem('sl_jwt_token'); ls.removeItem('sl_user_cache'); w.dispatchEvent(new w.Event('sl-auth-changed')); };
  const open = () => { w.SLConcierge.open(); };
  const ask = msg => { w.SLConcierge.draft(msg); d.querySelector('.slc-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); };
  const button = text => [...d.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  const chat = () => calls.filter(c => c.url === '/api/concierge/chat' || c.url === '/api/concierge');
  const personalSwitch = () => d.querySelector('[data-slc-personal]');
  const personalOn = () => { const s = personalSwitch(); return s ? s.getAttribute('aria-checked') === 'true' : null; };
  return { w, d, ls, calls, signIn, signOut, open, ask, button, chat, personalSwitch, personalOn };
}

async function chooseAiAndPersonalize(ui, msg) {
  ui.open();
  ui.ask(msg);
  await until(() => ui.d.querySelector('.slc-consent'), 'consent gate');
  ui.button('Share with OpenAI').click();
  await until(() => ui.chat().length >= 1, 'request after consent');
  await pause(40);
  const sw = ui.personalSwitch();
  assert(sw, 'personalization switch');
  if (sw.getAttribute('aria-checked') !== 'true') sw.click();
  assert.equal(ui.personalOn(), true);
}

async function expectFreshChoice(ui, label) {
  ui.open();
  await pause(20);
  assert.notEqual(ui.personalOn(), true, label + ': personalization is not inherited');
  const before = ui.chat().length;
  ui.ask('Quiet wine bar');
  await until(() => ui.d.querySelector('.slc-consent'), label + ': consent gate shown again');
  await pause(30);
  assert.equal(ui.chat().length, before, label + ': nothing sent before this account chooses');
}

test('logout then another account signs in: B is asked for its own AI choice and personalization stays off', async t => {
  const ui = await browser(t);
  ui.signIn('account-a');
  await chooseAiAndPersonalize(ui, 'Italian dinner');
  assert.equal(ui.ls.getItem('sl_concierge_ai_consent:user:account-a'), 'ai');
  assert.equal(ui.ls.getItem('sl_concierge_personalize:user:account-a'), 'on');
  ui.w.SLSearch.addRecent('account a secret search');
  assert.equal(ui.ls.getItem('sl_recent_searches:user:account-a'), JSON.stringify(['account a secret search']));

  ui.signOut();
  // Sign-out clears the account that left, so nothing of A remains on the device.
  assert.equal(ui.ls.getItem('sl_concierge_ai_consent:user:account-a'), null);
  assert.equal(ui.ls.getItem('sl_concierge_personalize:user:account-a'), null);
  assert.equal(ui.ls.getItem('sl_recent_searches:user:account-a'), null);

  ui.signIn('account-b');
  await expectFreshChoice(ui, 'B after A logout');
  assert.equal(JSON.stringify(ui.w.SLSearch.readRecent()), JSON.stringify([]), 'B does not see A recent searches');
  ui.button('Don\u2019t share (directory only)').click();
  await until(() => ui.chat().length >= 1, 'B directory request');
  const last = ui.chat().at(-1);
  assert.equal(last.body.ai, false);
  assert.equal(last.body.personalize, false);
  assert.equal(ui.ls.getItem('sl_concierge_ai_consent:user:account-b'), 'directory');
});

test('direct session switch A -> B without logout: B never inherits A choices, A gets its own back', async t => {
  const ui = await browser(t);
  ui.signIn('account-a');
  await chooseAiAndPersonalize(ui, 'Jazz tonight');
  ui.w.SLSearch.addRecent('a recent');

  // Session/token replacement straight to B (no logout in between).
  ui.signIn('account-b');
  await expectFreshChoice(ui, 'B after direct switch');
  assert.equal(JSON.stringify(ui.w.SLSearch.readRecent()), JSON.stringify([]), 'B does not see A recent searches');
  ui.button('Share with OpenAI').click();
  await until(() => ui.chat().length >= 1, 'B request');
  assert.equal(ui.chat().at(-1).body.personalize, false, 'B request is not personalized by A choice');

  // A returns on the same browser (direct switch back) and its own saved choices load.
  ui.signIn('account-a', 'n2'); // refreshed token for the same account
  ui.open();
  await pause(20);
  assert.equal(ui.personalOn(), true, 'A keeps its own personalization choice');
  const before = ui.chat().length;
  ui.ask('More jazz');
  await pause(80);
  assert.equal(ui.d.querySelector('.slc-consent'), null, 'A is not asked again for a choice A already made');
  await until(() => ui.chat().length === before + 1, 'A request');
  assert.equal(ui.chat().at(-1).body.ai, true);
  assert.equal(ui.chat().at(-1).body.personalize, true);
  assert.equal(JSON.stringify(ui.w.SLSearch.readRecent()), JSON.stringify(['a recent']));
});

test('guest choices and legacy browser-wide member choices never carry into a signed-in account', async t => {
  const ui = await browser(t, {
    'sl_concierge_ai_consent:member': 'ai',
    'sl_concierge_personalize': 'on',
    'sl_recent_searches': JSON.stringify(['guest recent']),
  });
  ui.open();
  ui.ask('Guest question');
  await until(() => ui.d.querySelector('.slc-consent'), 'guest consent gate');
  ui.button('Share with OpenAI').click();
  await until(() => ui.chat().length === 1, 'guest request');
  assert.equal(ui.ls.getItem('sl_concierge_ai_consent:guest'), 'ai');

  ui.signIn('account-b');
  await expectFreshChoice(ui, 'B after guest');
  assert.equal(JSON.stringify(ui.w.SLSearch.readRecent()), JSON.stringify([]), 'B does not see guest recent searches');
  assert.equal(ui.ls.getItem('sl_concierge_ai_consent:member'), null, 'legacy shared member consent removed');
  assert.equal(ui.ls.getItem('sl_concierge_personalize'), null, 'legacy shared personalization removed');
});

test('reloading the page as another account does not inherit the previous account', async t => {
  const ui = await browser(t);
  ui.signIn('account-a');
  await chooseAiAndPersonalize(ui, 'Tacos');
  // Another tab / reload replaced the session while this page was closed: only storage remains.
  const seed = {};
  for (let i = 0; i < ui.ls.length; i++) { const k = ui.ls.key(i); seed[k] = ui.ls.getItem(k); }
  seed.sl_jwt_token = jwt('account-b');
  seed.sl_user_cache = JSON.stringify({ user: { id: 'account-b' } });
  const next = await browser(t, seed);
  await expectFreshChoice(next, 'B after reload');
});
