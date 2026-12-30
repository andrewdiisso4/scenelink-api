'use strict';
// Concierge event tool and page context. The model transport is a local fake:
// no request leaves the process and nothing is posted to production.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runToolConcierge, EVENT_TOOL, resolveEventArgs } = require('../src/services/concierge-llm');
const { groupEventSlots } = require('../src/services/event-grouping');

const VENUE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FAKE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const slot = (id, t) => ({ attraction_key: 'K-museum', event_class: 'sports|museum|attraction', id, title: 'The Sports Museum Tour', venue_name: 'The Sports Museum', date: '2026-12-10', start_time: t, event_url: 'https://tm.example/' + id });
const tourRows = [slot('11111111-1111-4111-8111-000000000001', '10:00:00'), slot('11111111-1111-4111-8111-000000000002', '11:00:00')];

function withLlmEnv(fn) {
  const before = { e: process.env.CONCIERGE_LLM_ENABLED, k: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true'; process.env.OPENAI_API_KEY = 'local-test-placeholder';
  return Promise.resolve().then(fn).finally(() => {
    if (before.e === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = before.e;
    if (before.k === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before.k;
  });
}

test('search_events is a strict tool and its arguments map onto the grounded DB intent', () => {
  assert.equal(EVENT_TOOL.name, 'search_events');
  assert.equal(EVENT_TOOL.strict, true);
  assert.deepEqual(resolveEventArgs({ window: 'date', date: '2026-12-10', kinds: ['concert', 'made-up'], neighborhoods: ['Fenway'], venue_name: 'TD Garden' }),
    { eventWindow: { kind: 'date', date: '2026-12-10' }, eventKinds: ['concert'], neighborhoods: ['fenway'], venueName: 'TD Garden' });
  assert.deepEqual(resolveEventArgs({ window: 'date', date: 'tomorrow', kinds: [], neighborhoods: [], venue_name: null }).eventWindow, null);
});

test('model answers link only real venues and grouped events returned by the tools; page context reaches the prompt', () => withLlmEnv(async () => {
  const bodies = [];
  let round = 0;
  const transport = async body => {
    bodies.push(body);
    round++;
    if (round === 1) return { output: [
      { type: 'function_call', call_id: 'c1', name: 'search_events', arguments: JSON.stringify({ window: 'date', date: '2026-12-10', kinds: [], neighborhoods: [], venue_name: null }) },
      { type: 'function_call', call_id: 'c2', name: 'search_venues', arguments: JSON.stringify({ neighborhoods: [], cuisines: [], vibes: [], venue_type: null, price_max: null, open_at: null, party_size: null, clear_neighborhoods: false }) },
    ] };
    return { output_text: JSON.stringify({ reply: 'Try The Sports Museum Tour, then Harbor Bar.', venue_ids: [VENUE, FAKE], event_ids: [tourRows[0].id, FAKE] }) };
  };
  let eventIntent = null;
  const result = await runToolConcierge({
    message: 'something to do before dinner', history: [], filters: {}, transport,
    page: { type: 'venue', name: 'Harbor Bar', neighborhood: 'Seaport' },
    search: async () => ({ venues: [{ id: VENUE, name: 'Harbor Bar', neighborhood: 'Seaport', type: 'bar' }] }),
    searchEvents: async intent => { eventIntent = intent; return groupEventSlots(tourRows); },
  });
  assert.deepEqual(bodies[0].tools.map(t => t.name), ['search_venues', 'search_events']);
  assert.match(bodies[0].input[0].content[0].text, /viewing the SceneLink venue page for Harbor Bar in Seaport/);
  assert.deepEqual(eventIntent.eventWindow, { kind: 'date', date: '2026-12-10' });
  assert.deepEqual(result.venues.map(v => v.id), [VENUE], 'fabricated venue id dropped');
  assert.deepEqual(result.events.map(e => e.id), [tourRows[0].id], 'fabricated event id dropped');
  assert.equal(result.events[0].slot_count, 2);
  assert.deepEqual(result.events[0].slots.map(s => s.event_url), tourRows.map(r => r.event_url));
  assert.deepEqual(result.tools_used.sort(), ['search_events', 'search_venues']);
  assert.match(result.reply, /The Sports Museum Tour · The Sports Museum · 2026-12-10 · 2 times from 10:00/);
  const toolOutput = JSON.parse(bodies[1].input.find(i => i.type === 'function_call_output' && i.call_id === 'c1').output);
  assert.deepEqual(toolOutput.events[0].start_times, ['10:00:00', '11:00:00']);
}));

test('without an event searcher the venue-only contract is unchanged', () => withLlmEnv(async () => {
  const bodies = [];
  const transport = async body => { bodies.push(body); return bodies.length === 1
    ? { output: [{ type: 'function_call', call_id: 'c', name: 'search_venues', arguments: '{}' }] }
    : { output_text: JSON.stringify({ reply: 'Harbor Bar.', venue_ids: [VENUE] }) }; };
  const result = await runToolConcierge({ message: 'a bar', transport, search: async () => ({ venues: [{ id: VENUE, name: 'Harbor Bar' }] }) });
  assert.deepEqual(bodies[0].tools.map(t => t.name), ['search_venues']);
  assert.equal('events' in result, false);
  assert.deepEqual(result.tools_used, ['search_venues']);
}));

test('page context is a pointer: neighborhood pages scope recommendations; venue pages only for nearby asks', async () => {
  // The route module loads launch/session.js, which needs a JWT secret at import. Use a throwaway test-only one.
  const jwtBefore = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-only-jwt-secret-' + require('node:crypto').randomBytes(24).toString('hex');
  const dbPath = require.resolve('../src/config/database');
  const previous = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async (text, params) => (
    text.includes('FROM venues v') && params.includes('harbor-bar') ? { rows: [{ id: VENUE, slug: 'harbor-bar', name: 'Harbor Bar', neighborhood: 'Seaport' }] } : { rows: [] }) } };
  const routePath = require.resolve('../src/routes/concierge');
  delete require.cache[routePath];
  try {
    const { resolvePage, applyPageContext } = require('../src/routes/concierge').pageContext;
    const hood = await resolvePage({ type: 'neighborhood', name: 'back bay' });
    assert.deepEqual(hood, { type: 'neighborhood', name: 'Back Bay', neighborhood: 'Back Bay' });
    const intent = { neighborhoods: [], primary: 'recommend' };
    assert.equal(applyPageContext(intent, hood, 'cocktail bars'), true);
    assert.deepEqual(intent.neighborhoods, ['Back Bay']);
    const venue = await resolvePage({ type: 'venue', slug: 'harbor-bar', name: 'Injected <name>' });
    assert.equal(venue.name, 'Harbor Bar', 'facts come from the database, not the client');
    const plain = { neighborhoods: [], primary: 'recommend' };
    assert.equal(applyPageContext(plain, venue, 'italian dinner'), false);
    assert.deepEqual(plain.neighborhoods, []);
    const near = { neighborhoods: [], primary: 'recommend' };
    assert.equal(applyPageContext(near, venue, 'drinks nearby after'), true);
    assert.deepEqual(near.neighborhoods, ['Seaport']);
    const explicit = { neighborhoods: ['North End'], primary: 'recommend' };
    assert.equal(applyPageContext(explicit, venue, 'drinks nearby'), false, 'an explicit area always wins');
    assert.equal(await resolvePage({ type: 'venue', slug: '../../etc' }), null);
    assert.equal(await resolvePage({ type: 'neighborhood', name: 'Atlantis' }), null);
    assert.equal(await resolvePage('venue'), null);
  } finally {
    if (jwtBefore === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = jwtBefore;
    if (previous) require.cache[dbPath] = previous; else delete require.cache[dbPath];
    delete require.cache[routePath];
  }
});
