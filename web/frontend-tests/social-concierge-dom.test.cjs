'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const scenario of ['empty', 'venues', 'itinerary', 'legacy', 'rate-limit']) test(`Social real AI link stays separate while Plan with Concierge preserves styled interaction and ${scenario}`, async t => {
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
    assert.equal(url, '/api/concierge');
    return new Promise(resolve => { complete = () => resolve(new Response(JSON.stringify(
      status === 200 ? payload
        : { reply: 'TEST ONLY retry in a moment' }
    ), { status, headers: { 'Content-Type': 'application/json' } })); });
  };
  w.eval(read('js/sl-phase8d-recovery.js'));
  w.eval(read('js/sl-universal-search.js'));
  await tick(0);
  assert.equal(doc.querySelectorAll('.sl-concierge-panel,.sl-concierge-fab').length, 0);
  const ai = doc.querySelector('header [data-sl-real-ai-link]');
  assert(ai);assert.equal(ai.getAttribute('href'), '/explore?ai=1');assert.equal(ai.textContent.trim(), 'Ask SceneLink AI');
  let aiPrevented;doc.addEventListener('click',event=>{if(event.target===ai){aiPrevented=event.defaultPrevented;event.preventDefault();}});ai.click();
  assert.equal(aiPrevented, false, 'real AI keeps native navigation');
  assert.equal(doc.querySelector('script[src*="ai-concierge-v5.js"]'), null);
  assert.equal(calls.length, 0, 'real AI navigation neither submits nor calls the planner');
  const trigger = doc.querySelector('.sl-concierge-launcher');assert(trigger);
  assert.equal(trigger.textContent.trim(), 'Plan with Concierge');assert.equal(trigger.getAttribute('aria-label'), 'Plan with Concierge');
  trigger.focus();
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
  w.eval(read('js/ai-concierge-v5.js'));
  script.dispatchEvent(new w.Event('load'));
  await tick(0);
  const panel = doc.querySelector('.sl-concierge-panel');
  assert(panel.classList.contains('slc-panel-visible'));
  assert.equal(w.getComputedStyle(panel).position, 'fixed');
  assert.equal(w.getComputedStyle(panel).opacity, '1');
  assert.match(panel.textContent, /venues listed on SceneLink/);
  assert.doesNotMatch(panel.textContent, /I know every bar, restaurant and venue in Boston/);
  await tick(320);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 0, 'planning entry opens without submitting');
  const input = panel.querySelector('.slc-input');
  assert.equal(input.value, '', 'opening does not invent or copy a private draft');
  const prompt = '<img id="unsafe-user-markup" src=x> TEST ONLY request';
  input.value = prompt;input.dispatchEvent(new w.Event('input', {bubbles: true}));
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await tick(0);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
  assert.equal(JSON.parse(calls.find(call => call.options.method === 'POST').options.body).message, prompt);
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
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');assert.equal(doc.activeElement, trigger);
    trigger.click();
    await tick(0); // The retained launcher resolves the shared lazy-loader promise.
    assert.equal(w.getComputedStyle(panel).opacity, '1');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(doc.querySelectorAll('.sl-concierge-panel').length, 1);
  }
  doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(w.getComputedStyle(panel).opacity, '0');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');assert.equal(doc.activeElement, trigger);
  assert.deepEqual(errors, []);
});
