'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { parseQuery, understandQuery, publicParsed } = require('../src/services/ai-search');
const agent = require('../src/services/concierge-agent');
const { resolveConversation, searchContextFor, bostonDay } = require('../src/services/concierge-conversation');
const { classifyIntent } = require('../src/services/concierge-intent');
const { parseEventRequest } = require('../src/services/concierge-event-search');
const { conciergeChatLimiter } = require('../src/middleware/rateLimits');

const pool = { async query() { return { rows: [] }; } };

test('rules parse natural queries without a model', () => {
  const fenway = parseQuery('cheap late night food near Fenway');
  assert.ok(fenway.neighborhoods.some(name => /fenway/i.test(name)));
  assert.equal(fenway.priceMax, 2);
  assert.equal(fenway.open, 'late');
  assert.equal(fenway.features.food, true);
  assert.equal(fenway.keywords.includes('cheap'), false);
  assert.equal(fenway.keywords.includes('romantic'), false);

  const south = parseQuery('romantic dinner in the South End');
  assert.ok(south.neighborhoods.some(name => /south end/i.test(name)));
  assert.equal(south.venueType, 'restaurant');
  assert.ok(south.userVibes.includes('romantic'));
  assert.equal(south.keywords.includes('romantic'), false);
  assert.equal(publicParsed(south).vibes.includes('romantic'), true);

  const roof = parseQuery('rooftop bar with a view');
  assert.equal(roof.venueType, 'bar');
  assert.equal(roof.features.rooftop, true);
  assert.equal(roof.features.view, true);

  const brunch = parseQuery('brunch with outdoor seating Cambridge');
  assert.ok(brunch.neighborhoods.some(name => /cambridge/i.test(name)));
  assert.equal(brunch.features.brunch, true);
  assert.equal(brunch.features.outdoor, true);

  const trendy = parseQuery('trendy cocktail bar');
  assert.equal(trendy.venueType, 'cocktail_bar');
  assert.ok(trendy.userVibes.includes('trendy'));
  assert.equal(trendy.keywords.includes('trendy'), false);
  assert.equal(trendy.simpleKeyword, false);
  assert.equal(parseQuery('lumen').simpleKeyword, true);
});

test('parser uses a mocked model and ignores invented vibes', async () => {
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-key-not-real';
  let calls = 0;
  const transport = async () => {
    calls += 1;
    return { output_text: JSON.stringify({
      neighborhoods: ['South End'], cuisines: ['italian'], venue_type: 'restaurant',
      vibes: ['romantic', 'invented'], features: ['food'], price_max: 2, open: null, keywords: ['candlelit']
    }) };
  };
  try {
    const merged = await understandQuery('somewhere quiet for a proposal tonight please', { allowLlm: true, transport, timeoutMs: 1500 });
    assert.equal(calls, 1);
    assert.equal(merged.neighborhoods.some(name => /south end/i.test(name)), false);
    assert.equal(merged.userVibes.includes('invented'), false);
    assert.equal(merged.userVibes.includes('romantic'), false, 'a vibe the user did not type is not kept');
    assert.ok(merged.userVibes.includes('quiet'));
    const off = await understandQuery('somewhere quiet for a proposal tonight please', { allowLlm: false, transport });
    assert.equal(calls, 1);
    assert.equal(off.source, 'rules');
  } finally {
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});

test('rules return at the short wait and a late parse may finish in the background', async () => {
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-key-not-real';
  const started = Date.now();
  let abortedAt = 0;
  try {
    const parsed = await understandQuery('somewhere with a fireplace and a view please', {
      allowLlm: true,
      timeoutMs: 1500,
      transport: (_body, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          abortedAt = Date.now() - started;
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      })
    });
    const returned = Date.now() - started;
    assert.equal(parsed.source, 'rules');
    assert.ok(returned >= 900 && returned < 1600, 'rules returned at ' + returned + 'ms');
    await new Promise(resolve => setTimeout(resolve, 5600));
    assert.ok(abortedAt >= 5000 && abortedAt < 7500, 'background abort at ' + abortedAt + 'ms');
  } finally {
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});

test('parser stays on rules when the model is slow or unavailable', async () => {
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-key-not-real';
  try {
    const parsed = await understandQuery('a fireplace near the water please', {
      allowLlm: true,
      timeoutMs: 80,
      transport: (_body, signal) => new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('should have aborted')), 500);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
      })
    });
    assert.equal(parsed.source, 'rules');
    assert.equal(parsed.neighborhoods.includes('Paris'), false);
    const thrown = await understandQuery('a corner table for a proposal', {
      allowLlm: true,
      transport: async () => { throw Object.assign(new Error('down'), { status: 429 }); }
    });
    assert.equal(thrown.source, 'rules');
    assert.equal(thrown.userVibes.includes('romantic'), false);
  } finally {
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});

test('watch the game is a sports bar, and a real event title stays grounded', () => {
  const parsed = parseQuery('where can I watch the game near td garden');
  assert.equal(parsed.venueType, 'sports_bar');
  assert.equal(parsed.keywords.includes('watch'), false);
  assert.ok(parsed.neighborhoods.some(name => /west end/i.test(name)));
  const { groundingCheck } = require('../src/services/concierge-agent');
  const check = groundingCheck('The Celtics play December 16, December 18, and December 20.', {
    knownText: ['Boston Celtics vs Orlando', 'Boston Celtics vs Miami', 'Boston Celtics vs Chicago'],
    directoryNames: new Set()
  });
  assert.equal(check.ok, true);
});

test('a concierge turn stops by the hard budget when the model never answers', async () => {
  const { runConciergeAgent } = require('../src/services/concierge-agent');
  const started = Date.now();
  await assert.rejects(() => runConciergeAgent({
    message: 'something a bit cheaper?',
    history: [{ role: 'user', content: 'cozy wine bar in the South End for a date tonight' }, { role: 'assistant', content: 'Try a wine bar in the South End.' }],
    tools: {},
    transport: () => new Promise(() => {})
  }), err => err && err.name === 'AbortError');
  const took = Date.now() - started;
  assert.ok(took < 9500, 'turn took ' + took + 'ms');
  assert.ok(took >= 7000, 'turn took ' + took + 'ms');
});

test('a tool call emitted before 8s may finish up to the 10s cap', async () => {
  const { runConciergeAgent } = require('../src/services/concierge-agent');
  const id = '11111111-1111-4111-8111-111111111111';
  const started = Date.now();
  let calls = 0;
  const result = await runConciergeAgent({
    message: 'cocktail bar in the South End',
    tools: {
      searchVenues: async () => ({ cards: [{ id, kind: 'venue', name: 'QA South End Cocktail' }], venues: [], relaxed: [], unrecognized: [], note: '' }),
      knownVenueNames: async () => new Set()
    },
    transport: async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise(resolve => setTimeout(resolve, 6500));
        return { output: [{ type: 'function_call', name: 'search_venues', call_id: 'call-1', arguments: '{}' }] };
      }
      await new Promise(resolve => setTimeout(resolve, 1800));
      return { output_text: JSON.stringify({ reply: 'QA South End Cocktail is the pick.', venue_ids: [id], event_ids: [], suggestions: ['Show on map'], needs_location: false, show_on_map: false, action: { type: 'none', venue_ids: [], name: null } }) };
    }
  });
  const took = Date.now() - started;
  assert.equal(result.source, 'openai');
  assert.match(result.reply, /QA South End Cocktail/);
  assert.ok(took >= 8000, 'turn took ' + took + 'ms');
  assert.ok(took < 10000, 'turn took ' + took + 'ms');
});

test('follow-ups keep cheaper, elsewhere, Fenway, and tomorrow', async () => {
  const first = await resolveConversation({ pool, message: 'Italian dinner in the South End', parse: classifyIntent });
  assert.equal(first.clarification, null);
  assert.ok(first.filters.neighborhoods.some(name => /south end/i.test(name)));
  const context = { search: searchContextFor(first.filters, [{ name: 'Example', neighborhood: 'South End', type: 'restaurant', cuisine: 'Italian' }]) };
  const cheaper = await resolveConversation({ pool, message: 'cheaper', context, parse: classifyIntent });
  assert.equal(cheaper.filters.priceMax, 2);
  assert.ok(cheaper.filters.neighborhoods.some(name => /south end/i.test(name)));
  const wine = await resolveConversation({ pool, message: "I'm looking for a cozy wine bar in the South End for a date tonight", parse: classifyIntent });
  const wineContext = { search: searchContextFor(wine.filters, [{ name: 'Example', neighborhood: 'South End', type: 'bar' }]) };
  const bit = await resolveConversation({ pool, message: 'something a bit cheaper?', context: wineContext, parse: classifyIntent });
  assert.equal(bit.clarification, null);
  assert.equal(bit.filters.priceMax, 2);
  assert.ok(bit.filters.neighborhoods.some(name => /south end/i.test(name)));
  assert.ok(bit.filters.vibes.includes('wine'));
  assert.ok(bit.filters.times.includes('tonight'));
  assert.equal(bit.filters.venueType, 'wine_bar');
  const closer = await resolveConversation({ pool, message: 'closer to Fenway', context, parse: classifyIntent });
  assert.ok(closer.filters.neighborhoods.some(name => /fenway/i.test(name)));
  assert.equal(closer.filters.cuisines.includes('italian') || closer.filters.venueType === 'restaurant', true);
  const elsewhere = await resolveConversation({ pool, message: 'somewhere else', context, parse: classifyIntent });
  assert.deepEqual(elsewhere.filters.neighborhoods, []);
  const tomorrow = await resolveConversation({ pool, message: 'what about tomorrow', context, parse: classifyIntent });
  assert.equal(tomorrow.clarification, null);
  assert.equal(tomorrow.filters.isEvent || tomorrow.filters.is_event, true);
  assert.equal(tomorrow.filters.eventWindow.kind, 'date');
  assert.equal(tomorrow.filters.eventWindow.date, bostonDay(1));
  assert.equal(parseEventRequest('concerts tomorrow').clarification == null, false);
});

test('concierge health reads the last provider error from analytics, not only memory', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE analytics_events (
      id bigserial PRIMARY KEY, event text, user_id text, anon boolean, session_id text,
      properties jsonb, created_at timestamptz DEFAULT now())`);
    await db.query(`INSERT INTO analytics_events (event, properties, created_at) VALUES ('concierge_chat', $1::jsonb, now() - interval '2 minutes')`,
      [JSON.stringify({ source: 'directory', fallback: 'provider_429', input_tokens: 10, output_tokens: 4 })]);
    agent.resetUsageForTests();
    const persisted = await agent.readPersistedFallback(db);
    assert.equal(persisted.fallback, 'provider_429');
    const status = agent.fallbackStatus(agent.usageSnapshot(), persisted);
    assert.equal(status.fallback_active, true);
    assert.equal(status.last_fallback_reason, 'provider_429');
    await db.query(`INSERT INTO analytics_events (event, properties, created_at) VALUES ('concierge_chat', $1::jsonb, now())`,
      [JSON.stringify({ source: 'openai', fallback: null, input_tokens: 20, output_tokens: 8 })]);
    const recovered = await agent.readPersistedFallback(db);
    assert.equal(agent.fallbackStatus({ last_fallback_reason: null, last_fallback_at: null }, recovered).fallback_active, false);
    const used = await agent.tokensToday(db);
    assert.ok(used >= 42);
    assert.equal(agent.overBudget(used, 40), true);
    assert.equal(agent.overBudget(used, 0), false);
  } finally { await db.close(); }
});

test('concierge chat rate limit rejects the 31st message from one visitor', async () => {
  const app = express();
  app.set('trust proxy', false);
  app.post('/chat', conciergeChatLimiter, (_req, res) => res.json({ ok: true }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    const port = server.address().port;
    async function post() {
      const response = await fetch('http://127.0.0.1:' + port + '/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      return response.status;
    }
    const codes = [];
    for (let i = 0; i < 31; i++) codes.push(await post());
    assert.equal(codes[0], 200);
    assert.equal(codes[30], 429);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
