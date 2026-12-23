'use strict';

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
const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const scenario of ['empty', 'venues', 'itinerary', 'legacy', 'rate-limit']) test(`Social Ask AI preserves styled interaction and ${scenario}`, async t => {
  const status = scenario === 'rate-limit' ? 429 : 200;
  const venue = { id: 'test-only-1', slug: 'test-only', name: 'TEST ONLY venue', type: 'restaurant', price_level: null, rating: null, image_url: null, metrics_status: 'unverified', booking: { status: 'not_available' } };
  const payload = scenario === 'legacy' ? { ok: true, reply: 'TEST ONLY catalog response', venueCards: [] } : { ok: true, response: 'TEST ONLY catalog response', venues: ['venues','itinerary'].includes(scenario) ? [venue] : [], events: [], itinerary: scenario === 'itinerary' ? { title: 'TEST ONLY plan', stops: [{venueId: venue.id, category: 'restaurant', bestTime: null}] } : null };
  const errors = [], calls = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(read('social-feed.html'), {
    url: 'https://scenelink.test/social-feed', runScripts: 'outside-only',
    pretendToBeVisual: true, virtualConsole: vc,
  });
  const w = dom.window, doc = w.document;
  t.after(() => w.close());
  let complete;
  w.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    assert(String(url).startsWith('/api/'), 'fixture must never use a live service');
    if (url === '/api/concierge/suggestions') return new Response('{"suggestions":[]}');
    if (url === '/api/concierge/chat') return new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    assert.equal(url, '/api/concierge');
    return new Promise(resolve => { complete = () => resolve(new Response(JSON.stringify(
      status === 200 ? payload
        : { reply: 'TEST ONLY retry in a moment' }
    ), { status, headers: { 'Content-Type': 'application/json' } })); });
  };
  w.eval(read('js/sl-phase8d-recovery.js'));
  await tick(0);
  assert.equal(doc.querySelectorAll('.sl-concierge-panel,.sl-concierge-fab').length, 0);
  const trigger = doc.querySelector('[data-ai-concierge-nav][data-sl-concierge]');
  trigger.setAttribute('data-sl-concierge', '<img id="unsafe-user-markup" src=x> TEST ONLY request');
  trigger.click();
  const script = doc.querySelector('script[src*="ai-concierge-v5.js"]');
  assert(script);
  // JSDOM has no automatic resource loading. Load only the exact local CSS and
  // script requested by the shared handler; API replies above are test-only.
  for (const link of doc.querySelectorAll('link[href*="ai-concierge"]')) {
    const style = doc.createElement('style');
    style.textContent = read(new URL(link.href).pathname.slice(1));
    doc.head.appendChild(style);
  }
  seedConsent(w);w.eval(read('js/ai-concierge-v5.js'));
  script.dispatchEvent(new w.Event('load'));
  await tick(0);
  const panel = doc.querySelector('.sl-concierge-panel');
  assert(panel.classList.contains('slc-panel-visible'));
  assert.equal(w.getComputedStyle(panel).position, 'fixed');
  assert.equal(w.getComputedStyle(panel).opacity, '1');
  assert.match(panel.textContent, /venues listed on SceneLink/);
  assert.doesNotMatch(panel.textContent, /I know every bar, restaurant and venue in Boston/);
  await tick(320);
  assert.equal(calls.filter(call => call.options.method === 'POST' && call.url !== '/api/concierge/chat').length, 0, 'nav opens an editable draft only');
  const input = panel.querySelector('.slc-input');
  assert.equal(input.value, trigger.getAttribute('data-sl-concierge'));
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await tick(0);
  assert.equal(calls.filter(call => call.options.method === 'POST' && call.url !== '/api/concierge/chat').length, 1);
  assert.equal(JSON.parse(calls.find(call => call.options.method === 'POST' && call.url !== '/api/concierge/chat').options.body).message, trigger.getAttribute('data-sl-concierge'));
  assert.equal(panel.querySelector('#unsafe-user-markup'), null, 'user text never creates markup');
  assert.match(panel.querySelector('.slc-msg-user').textContent, /<img/);
  assert(panel.querySelector('.slc-typing'), 'loading feedback remains visible while waiting');
  complete();
  await tick(650);
  assert.equal(panel.querySelector('.slc-typing'), null);
  assert.match(panel.textContent, status === 200 ? /TEST ONLY catalog response/ : /TEST ONLY retry in a moment/);
  assert.equal(panel.querySelectorAll('.slc-venue-card').length, ['venues','itinerary'].includes(scenario) ? 1 : 0, 'only actual response venues render');
  if (scenario === 'itinerary') assert.match(panel.textContent, /TEST ONLY plan/);
  if (['venues','itinerary'].includes(scenario)) assert.match(panel.textContent, /TEST ONLY venue/);
  for (let repeat = 0; repeat < 2; repeat++) {
    panel.querySelector('.slc-close').click();
    assert.equal(w.getComputedStyle(panel).opacity, '0');
    assert.equal(w.getComputedStyle(panel).pointerEvents, 'none');
    doc.querySelector('.sl-concierge-fab').click();
    assert.equal(w.getComputedStyle(panel).opacity, '1');
    assert.equal(doc.querySelectorAll('.sl-concierge-panel').length, 1);
  }
  doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(w.getComputedStyle(panel).opacity, '0');
  assert.deepEqual(errors, []);
});
