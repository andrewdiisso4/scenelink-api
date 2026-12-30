'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { classifyIntent } = require('../src/services/concierge-intent');
const { resolveConversation, searchContextFor } = require('../src/services/concierge-conversation');
const { publicLlmEnabled, runToolConcierge, replyIsGrounded } = require('../src/services/concierge-llm');

const pool = { query: async () => ({ rows: [] }) };
const realId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const fakeId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const secret = 'PRIVATE_CONTEXT_CANARY';

async function parsed(message, context) {
  return resolveConversation({ pool, message, history: [], context: context || {}, parse: classifyIntent });
}

test('natural requests keep neighborhood, price, party size, vibe, and listed-hour checks', async () => {
  const date = await parsed('date night in the North End under $$, open after 10 tonight');
  assert.equal(date.clarification, null);
  assert.deepEqual(date.filters.neighborhoods, ['North End']);
  assert.equal(date.filters.priceMax, 2);
  assert.equal(date.filters.partySize, 2);
  assert.ok(date.filters.vibes.includes('romantic'));
  assert.ok(date.filters.times.includes('tonight'));
  assert.ok(date.filters.times.includes('after:22:00'));

  const rooftop = await parsed('rooftop bar near Seaport');
  assert.deepEqual(rooftop.filters.neighborhoods, ['Seaport']);
  assert.ok(rooftop.filters.vibes.includes('rooftop'));
  assert.equal(rooftop.filters.venueType, 'bar');

  const brunch = await parsed('brunch for 6 on Sunday');
  assert.equal(brunch.filters.partySize, 6);
  assert.ok(brunch.filters.vibes.includes('brunch'));
  assert.ok(brunch.filters.times.includes('brunch'));
  assert.ok(brunch.filters.times.includes('dow:0'));
});

test('follow-ups keep the earlier search and can move price or neighborhood', async () => {
  const first = await parsed('date night in the North End under $$, open after 10 tonight');
  const cheaper = await parsed('something cheaper', { search: searchContextFor(first.filters, []) });
  assert.equal(cheaper.filters.priceMax, 1);
  assert.deepEqual(cheaper.filters.neighborhoods, ['North End']);
  assert.ok(cheaper.filters.times.includes('after:22:00'));
  const closer = await parsed('closer to Back Bay', { search: searchContextFor(first.filters, []) });
  assert.deepEqual(closer.filters.neighborhoods, ['Back Bay']);
  assert.equal(closer.filters.priceMax, 2);
});

test('model output cannot add a venue, and a missing flag or provider failure stays on the directory', async () => {
  await assertNoInventedVenue();
  await assertDirectoryFallback();
});

async function assertNoInventedVenue() {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousFlag = process.env.CONCIERGE_LLM_ENABLED;
  process.env.OPENAI_API_KEY = 'test-only';
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  const calls = [];
  const venue = { id: realId, slug: 'north-end-table', name: 'North End Table', neighborhood: 'North End', category: 'restaurant', type: 'restaurant', cuisine: 'Italian', price_level: null, hours_display: null, vibe: null, tags: [] };
  try {
    assert.equal(publicLlmEnabled(), true);
    const result = await runToolConcierge({
      message: 'date night in the North End under $$, open after 10 tonight',
      history: [{ role: 'system', content: secret }, { role: 'user', content: 'earlier: North End' }],
      filters: { neighborhoods: ['North End'], budget: 2, times: ['tonight', 'after:22:00'], vibes: ['romantic'], group_size: 2, cuisines: [] },
      search: async filters => {
        assert.deepEqual(filters.neighborhoods, ['North End']);
        assert.equal(filters.priceMax, 2);
        assert.ok(filters.times.includes('after:22:00'));
        return { venues: [venue], hoursNote: 'None of these matches have listed hours that show them open then. Confirm hours with each venue.' };
      },
      transport: async body => {
        calls.push(JSON.parse(JSON.stringify(body)));
        if (calls.length === 1) {
          return { output: [{ type: 'function_call', name: 'search_venues', call_id: 'call_1', arguments: JSON.stringify({
            neighborhoods: ['North End'], cuisines: [], vibes: [], venue_type: null, price_max: null, open_at: null, party_size: null, clear_neighborhoods: false
          }) }] };
        }
        return { output_text: JSON.stringify({ reply: 'Try Fake Lounge tonight. A table is guaranteed.', venue_ids: [fakeId, realId] }) };
      }
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].tools[0].name, 'search_venues');
    assert.equal(calls[0].store, false);
    assert.equal(JSON.stringify(calls[0]).includes(venue.name), false);
    assert.equal(JSON.stringify(calls[0]).includes(secret), false);
    assert.equal(JSON.stringify(calls[1]).includes(secret), false);
    assert.equal(calls[1].input.some(item => item.type === 'function_call_output'), true);
    assert.deepEqual(result.venues.map(item => item.id), [realId]);
    assert.equal(result.reply.includes('Fake Lounge'), false);
    assert.equal(result.reply.includes('guaranteed'), false);
    assert.equal(result.reply.includes('North End Table'), true);
    assert.match(result.reply, /hours not listed/);
    assert.match(result.reply, /price not listed/);
    assert.equal(replyIsGrounded('Try Fake Lounge', result.venues), false);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousFlag === undefined) delete process.env.CONCIERGE_LLM_ENABLED;
    else process.env.CONCIERGE_LLM_ENABLED = previousFlag;
  }
}

async function assertDirectoryFallback() {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousFlag = process.env.CONCIERGE_LLM_ENABLED;
  const previousFetch = global.fetch;
  const names = ['../src/config/database', '../src/routes/conciergeAI', '../src/routes/concierge', '../src/middleware/auth'];
  const resolved = names.map(name => require.resolve(name));
  const previous = resolved.map(name => require.cache[name]);
  const calls = [];
  const database = { async query(sql) {
    if (sql.includes('FROM venues')) return { rows: [{ id: realId, slug: 'north-end-table', name: 'North End Table', type: 'restaurant', category: 'restaurant', cuisine: 'Italian', neighborhood: 'North End' }] };
    return { rows: [] };
  }};
  require.cache[resolved[0]] = { id: resolved[0], filename: resolved[0], loaded: true, exports: database };
  require.cache[resolved[3]] = { id: resolved[3], filename: resolved[3], loaded: true, exports: { optionalAuth: (_req, _res, next) => next() } };
  delete require.cache[resolved[1]];
  delete require.cache[resolved[2]];
  try {
    process.env.OPENAI_API_KEY = 'test-only-no-provider-call';
    delete process.env.CONCIERGE_LLM_ENABLED;
    assert.equal(publicLlmEnabled(), false);
    global.fetch = async () => { throw new Error('Provider calls forbidden'); };
    const router = require('../src/routes/concierge');
    const handler = router.stack.find(layer => layer.route && layer.route.path === '/' && layer.route.methods.post).route.stack.at(-1).handle;
    let directory;
    await handler({ body: { message: 'Italian in the North End' }, user: null }, { setHeader() {}, json(body) { directory = body; } });
    assert.equal(directory.source, 'rule-based');
    assert.equal(directory.notice, null);

    process.env.CONCIERGE_LLM_ENABLED = 'true';
    global.fetch = async () => { calls.push(true); throw new Error('OpenAI down'); };
    let fallback, unconsented;
    await handler({ body: { message: 'Italian in the North End' }, user: null }, { setHeader() {}, json(body) { unconsented = body; } });
    assert.equal(calls.length, 0, 'no OpenAI call without explicit ai:true consent');
    assert.equal(unconsented.source, 'rule-based');
    await handler({ body: { message: 'Italian in the North End', ai: true }, user: null }, { setHeader() {}, json(body) { fallback = body; } });
    assert.equal(calls.length, 1);
    assert.equal(fallback.source, 'rule-based');
    assert.match(fallback.notice, /directory results/);
    assert.equal(JSON.stringify(fallback).includes('Fake Lounge'), false);
    assert.ok(fallback.venues.every(venue => venue.id === realId));
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousFlag === undefined) delete process.env.CONCIERGE_LLM_ENABLED;
    else process.env.CONCIERGE_LLM_ENABLED = previousFlag;
    for (let i = 0; i < resolved.length; i++) {
      if (previous[i]) require.cache[resolved[i]] = previous[i];
      else delete require.cache[resolved[i]];
    }
  }
}
