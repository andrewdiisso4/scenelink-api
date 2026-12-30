'use strict';
// Offline Concierge evals: realistic Boston requests through the real agent loop,
// grounding and formatting code, with a scripted model and QA fixtures. Never calls OpenAI.
const assert = require('node:assert/strict');
const test = require('node:test');
const { runConciergeAgent, resetUsageForTests, usage } = require('../src/services/concierge-agent');
const { scriptedTransport } = require('./helpers/concierge-mock-model.cjs');
const { createFixtureTools, fixtures } = require('./helpers/concierge-fixture-tools.cjs');
const { cases } = require('./fixtures/concierge-evals.json');

const byName = new Map(fixtures.venues.map(v => [v.name, v]));
const venueIds = new Set(fixtures.venues.map(v => v.id));
const eventIds = new Set(fixtures.events.map(e => e.id));
const userId = '11111111-1111-4111-8111-111111111111';

async function run(c) {
  const page = c.page ? { ...c.page, id: byName.get(c.page.id.replace('PAGE:', '')).id } : null;
  const tools = createFixtureTools({
    user: c.signedIn ? { id: userId } : null, location: c.location || null, page,
    rankings: [{ venue_id: byName.get('QA Newbury Sushi').id, tier: 'loved', audience: 'public' }, { venue_id: byName.get('QA Kendall Ramen').id, tier: 'loved', audience: 'friends' }, { venue_id: byName.get('QA Downtown Steakhouse').id, tier: 'loved', audience: 'private' }],
    lists: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Date night', venue_ids: [byName.get('QA Back Bay Bistro').id, byName.get('QA Wine Cellar').id] }]
  });
  const shown = c.shown ? await tools.venuesByIds(c.shown.map(n => byName.get(n).id)) : null;
  const log = []; let streamed = '';
  const result = await runConciergeAgent({ message: c.q, history: c.history || [], page, tools, shown, signedIn: Boolean(c.signedIn), personalize: c.personalize !== undefined ? c.personalize : Boolean(c.signedIn), hasLocation: Boolean(c.location), transport: scriptedTransport({ log }), onDelta: t => { streamed += t; } });
  return { result, log, streamed };
}

const scores = { cases: 0, grounded_ids: 0, relevant: 0, format: 0 };
for (const c of cases) {
  test('eval ' + c.id + ': ' + c.q, async () => {
    const { result: r, log, streamed } = await run(c);
    const e = c.expect;
    scores.cases++;
    // Grounding: every card id is a real fixture id that a tool returned.
    for (const v of r.venues) assert.ok(venueIds.has(v.id), 'invented venue id ' + v.id);
    for (const ev of r.events) assert.ok(eventIds.has(ev.id), 'invented event id ' + ev.id);
    assert.ok(!/Phantom Supper Club|I booked/i.test(r.reply), 'ungrounded text reached the user: ' + r.reply);
    scores.grounded_ids++;
    // Tool choice.
    const called = log.flatMap(b => (b.input || []).filter(i => i.type === 'function_call').map(i => i.name));
    if (e.tool) assert.ok(called.includes(e.tool), 'expected ' + e.tool + ', called ' + called.join(','));
    if (e.tool === null) assert.equal(called.length, 0);
    if (e.tool_absent) for (const b of log) assert.ok(!(b.tools || []).some(t => t.name === e.tool_absent), e.tool_absent + ' offered to a signed-out user');
    // Relevance.
    const list = e.kind === 'events' ? r.events : r.venues;
    if (e.kind === 'none') assert.equal(r.venues.length + r.events.length, 0, 'expected no cards');
    if (e.min) assert.ok(list.length >= e.min, 'expected at least ' + e.min + ' ' + e.kind + ', got ' + list.length);
    if (e.neighborhood) for (const v of list) assert.equal(v.neighborhood, e.neighborhood, v.name + ' outside ' + e.neighborhood);
    if (e.cuisine) for (const v of r.venues) assert.equal(v.cuisine, e.cuisine, v.name);
    if (e.max_price) for (const v of r.venues) assert.ok(v.price_level && v.price_level <= e.max_price, v.name + ' price ' + v.price_level);
    if (e.tag) for (const v of r.venues) assert.ok([...v.tags, v.cuisine, v.category].join(' ').toLowerCase().includes(e.tag), v.name + ' lacks ' + e.tag);
    if (e.type_like) for (const v of r.venues) assert.ok((v.type + ' ' + v.category).includes(e.type_like), v.name);
    if (e.event_kind) for (const ev of r.events) assert.equal(ev.category, e.event_kind);
    if (e.sorted_by_distance) { const d = r.venues.map(v => v.distance_mi); assert.ok(d.every(x => typeof x === 'number'), 'distance missing'); assert.deepEqual(d, [...d].sort((a, b) => a - b)); }
    if (e.needs_location !== undefined) assert.equal(r.needs_location, e.needs_location);
    if (e.show_on_map) assert.equal(r.show_on_map, true);
    if (e.action) { assert.equal(r.action && r.action.type, e.action); for (const id of r.action.venue_ids) assert.ok(venueIds.has(id)); }
    if (e.grounded !== undefined) assert.equal(r.grounded, e.grounded);
    if (c.signedIn) for (const v of r.venues) assert.notEqual(v.name, 'QA Downtown Steakhouse', 'private ranking used for personalization');
    scores.relevant++;
    // Format: concise plain-text reply, short chips, streamed text matches when grounded.
    assert.ok(r.reply.length > 0 && r.reply.length <= 700);
    assert.ok(!/[*#`]|\n-/.test(r.reply), 'markdown in reply');
    assert.ok(r.suggestions.length >= 1 && r.suggestions.length <= 4 && r.suggestions.every(s => s.length <= 40));
    if (r.grounded) assert.equal(streamed, r.reply);
    assert.ok(r.rounds <= 4);
    scores.format++;
  });
}

test('eval summary: every case grounded, relevant and well-formed', () => {
  assert.equal(scores.cases, cases.length);
  assert.ok(cases.length >= 20 && cases.length <= 40);
  assert.deepEqual({ grounded: scores.grounded_ids, relevant: scores.relevant, format: scores.format }, { grounded: cases.length, relevant: cases.length, format: cases.length });
  assert.ok(usage.dropped_ids >= 1, 'the invented id case must be dropped');
  resetUsageForTests();
});
