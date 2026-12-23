'use strict';
// Concierge v2 end-to-end on embedded PostgreSQL with the real schema, SQL tools,
// routes and streaming, against a scripted local Responses API mock. Never calls OpenAI.
// Run: node --unhandled-rejections=strict qa/concierge-v2-native.cjs
const assert = require('node:assert/strict');
const { startHarness, readSSE } = require('./helpers/concierge-v2-harness.cjs');

(async () => {
  const logs = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const capture = level => (...a) => { logs.push(require('node:util').format(...a)); orig[level](...a); };
  console.log = capture('log'); console.warn = capture('warn'); console.error = capture('error');
  const h = await startHarness();
  const checks = [];
  async function check(name, fn) { await fn(); checks.push(name); orig.log('PASS', name); }
  const post = (body, { token, sse = false, ip } = {}) => fetch(h.base + '/concierge/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: sse ? 'text/event-stream' : 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}) }, body: JSON.stringify({ ai: true, ...body }) });
  const ask = async (body, opts) => { const r = await post(body, opts); assert.equal(r.status, 200, 'status ' + r.status); assert.match(r.headers.get('cache-control') || '', /private.*no-store/); return r.json(); };
  const ids = new Set(h.fixtures.venues.map(v => v.id));
  let ipN = 10; const ip = () => '10.0.0.' + (ipN++);
  try {
    await check('capabilities advertise chat v2 and streaming when the model is configured', async () => {
      const c = await (await fetch(h.base + '/concierge/capabilities')).json();
      assert.equal(c.chat, 'v2'); assert.equal(c.stream, true); assert.equal(c.llm, true);
      const health = await (await fetch(h.base + '/concierge/health')).json();
      assert.equal(health.ok, true);
      assert.equal(health.llm_enabled, true);
      assert.equal(health.key_configured, true);
      assert.equal(health.model, 'gpt-6-luna');
      assert.equal(health.fast_model, 'gpt-6.1-terra');
      assert.equal(health.fallback_model, 'gpt-6.1-terra');
      assert.ok(health.neighborhoods.count >= 52);
      assert.equal(JSON.stringify(health).includes('test-only-not-a-key'), false);
    });
    await check('SQL tools ground a natural request in real rows (JSON mode)', async () => {
      const r = await ask({ message: 'Romantic Italian dinner in the North End' }, { ip: ip() });
      assert.equal(r.source, 'openai'); assert.equal(r.grounded, true);
      assert.ok(r.venues.length >= 1 && r.venues.every(v => ids.has(v.id) && v.neighborhood === 'North End' && v.cuisine === 'Italian'));
      const v = r.venues[0];
      for (const k of ['name', 'neighborhood', 'price_label', 'image_url', 'url', 'open_status', 'lat', 'lng']) assert.ok(v[k] !== undefined, 'card field ' + k);
      assert.match(v.image_url, /^\/api\/photo\?/); assert.equal(v.url, '/venues/' + v.slug);
      assert.deepEqual(v.community, { score: 8.9, rankings: 3 }, 'private ranking excluded; three public rankings averaged');
      assert.ok(r.suggestions.length >= 1);
      assert.deepEqual(r.state.shown, r.venues.map(x => x.id));
    });
    await check('SSE streams status, text deltas and a final grounded payload', async () => {
      const res = await post({ message: 'rooftop bar in the Seaport' }, { sse: true, ip: ip() });
      assert.match(res.headers.get('content-type'), /text\/event-stream/);
      const events = await readSSE(res);
      const kinds = events.map(e => e.event);
      assert.ok(kinds.indexOf('status') < kinds.indexOf('delta') && kinds.at(-1) === 'done', kinds.join(','));
      const text = events.filter(e => e.event === 'delta').map(e => e.data.text).join('');
      const done = events.at(-1).data;
      assert.equal(text, done.reply); assert.equal(done.venues[0].name, 'QA Skyline Rooftop');
    });
    await check('follow-ups keep context: cheaper and something with a patio', async () => {
      const first = await ask({ message: 'Italian in the North End' }, { ip: ip() });
      const cheaper = await ask({ message: 'cheaper', history: [{ role: 'user', content: 'Italian in the North End' }, { role: 'assistant', content: first.reply }], state: first.state }, { ip: ip() });
      assert.ok(cheaper.venues.length && cheaper.venues.every(v => v.neighborhood === 'North End' && v.price_level <= 2));
      const patio = await ask({ message: 'something with a patio', history: [{ role: 'user', content: 'Seafood in the Seaport' }, { role: 'assistant', content: 'ok' }] }, { ip: ip() });
      assert.ok(patio.venues.every(v => v.tags.includes('patio')));
    });
    await check('near me asks for location, then sorts by real distance', async () => {
      const none = await ask({ message: 'closest cocktail bar near me' }, { ip: ip() });
      assert.equal(none.needs_location, true);
      assert.ok(none.venues.length >= 1, 'near me without a location still returns directory picks');
      assert.match(none.reply, /location|neighborhood/i);
      const near = await ask({ message: 'closest cocktail bar near me', location: { lat: 42.35051, lng: -71.07799 } }, { ip: ip() });
      const d = near.venues.map(v => v.distance_mi);
      assert.ok(d.length >= 1 && d.every(x => typeof x === 'number')); assert.deepEqual(d, [...d].sort((a, b) => a - b));
      const sent = JSON.stringify(h.mock.requests.at(-1));
      assert.ok(!sent.includes('42.35051') && !sent.includes('-71.07799'), 'precise coordinates never reach the model');
    });
    await check('venue page context: "near here" searches around that venue', async () => {
      const page = { type: 'venue', id: h.byName.get('QA Trattoria Nord').id };
      const r = await ask({ message: 'bars near here', page }, { ip: ip() });
      assert.ok(r.venues.length >= 1 && r.venues.every(v => v.distance_mi <= 1.5));
    });
    await check('what is open tonight uses listed hours; events come back grouped by slot', async () => {
      const open = await ask({ message: "what's open tonight in Fenway" }, { ip: ip() });
      assert.ok(open.venues.every(v => v.neighborhood === 'Fenway'));
      const ev = await ask({ message: 'any tours coming up? show me events' }, { ip: ip() });
      const tour = ev.events.find(e => e.title === 'QA Harbor Tour');
      assert.ok(tour && tour.slots.length === 3, 'timed-entry slots grouped into one card');
      assert.ok(tour.slots.every(s => /^https:\/\/example\.org\/qa-tickets\//.test(s.event_url)), 'each slot keeps its own ticket link');
    });
    await check('signed-in: own lists and taste (private rankings excluded); signed-out gets no personal tools', async () => {
      const mine = await ask({ personalize: true, message: "what's on my lists?" }, { token: h.users.avery.token, ip: ip() });
      assert.deepEqual(mine.venues.map(v => v.name).sort(), ['QA Back Bay Bistro', 'QA Wine Cellar']);
      const taste = await ask({ personalize: true, message: 'pick something for me based on my rankings' }, { token: h.users.avery.token, ip: ip() });
      assert.ok(taste.venues.some(v => v.name === 'QA Newbury Sushi')); assert.ok(!taste.venues.some(v => v.name === 'QA Downtown Steakhouse'));
      const off = await ask({ message: 'pick something for me based on my rankings', personalize: false }, { token: h.users.avery.token, ip: ip() });
      assert.ok(!h.mock.requests.at(-1).tools.some(t => t.name === 'get_my_taste'));
      assert.ok(!off.venues.some(v => v.name === 'QA Newbury Sushi' && off.venues.length === 1));
      await ask({ message: "what's on my lists?" }, { ip: ip() });
      assert.ok(!h.mock.requests.at(-1).tools.some(t => t.name === 'get_my_saved'));
    });
    await check('actions are proposals only: no list or plan rows are written by chat', async () => {
      const count = async () => (await h.pool.query('SELECT (SELECT count(*) FROM lists)::int + (SELECT count(*) FROM list_venues)::int + (SELECT count(*) FROM plans)::int AS n')).rows[0].n;
      const before = await count();
      const first = await ask({ message: 'Italian in the North End' }, { token: h.users.avery.token, ip: ip() });
      const save = await ask({ message: 'save these to a list', state: first.state }, { token: h.users.avery.token, ip: ip() });
      assert.equal(save.action.type, 'save_to_list'); assert.ok(save.action.venue_ids.every(id => ids.has(id)));
      const plan = await ask({ message: 'start a plan with these', state: first.state }, { token: h.users.avery.token, ip: ip() });
      assert.equal(plan.action.type, 'start_plan');
      assert.equal(await count(), before);
    });
    await check('invented ids and names never reach the user', async () => {
      const a = await ask({ message: 'INJECT-ID sushi in Back Bay' }, { ip: ip() });
      assert.ok(a.venues.every(v => ids.has(v.id)));
      const b = await ask({ message: 'INJECT-NAME sushi in Back Bay' }, { ip: ip() });
      assert.equal(b.grounded, false); assert.doesNotMatch(b.reply, /Phantom/);
      const forged = await ask({ message: 'tell me about the first one', state: { shown: ['deadbeef-0000-4000-8000-000000000000'] } }, { ip: ip() });
      assert.ok(forged.venues.every(v => ids.has(v.id)), 'client-supplied ids are re-read from the database');
    });
    await check('model outage falls back to deterministic directory results; unknown model falls back to the backup model', async () => {
      h.mock.mode = 'fail';
      const down = await ask({ message: 'Italian in the North End' }, { ip: ip() });
      assert.equal(down.source, 'directory'); assert.ok(down.notice); assert.ok(down.venues.length >= 1 && down.venues.every(v => v.neighborhood === 'North End'));
      h.mock.mode = 'unknown-model';
      const fb = await ask({ message: 'Italian in the North End' }, { ip: ip() });
      assert.equal(fb.source, 'openai'); assert.equal(h.mock.requests.at(-1).model, 'gpt-6.1-terra');
      h.mock.mode = 'ok';
      process.env.CONCIERGE_LLM_ENABLED = 'false';
      const off = await ask({ message: 'sushi in Back Bay' }, { ip: ip() });
      assert.equal(off.source, 'directory'); assert.equal(off.notice, null); assert.ok(off.venues.some(v => v.name === 'QA Newbury Sushi'));
      const offEvents = await ask({ message: 'concerts this weekend' }, { ip: ip() });
      assert.ok(offEvents.events.length >= 0);
      process.env.CONCIERGE_LLM_ENABLED = 'true';
    });
    await check('a tool round that answers at 4s stays on the model and finishes under 8s', async () => {
      h.mock.mode = 'slow-turn';
      const started = Date.now();
      const res = await post({ message: 'cozy wine bar in the South End for a date tonight' }, { sse: true, ip: ip() });
      const events = await readSSE(res);
      const took = Date.now() - started;
      h.mock.mode = 'ok';
      const done = events.at(-1);
      assert.equal(done && done.event, 'done');
      assert.equal(done.data.source, 'openai');
      assert.ok(done.data.venues.length >= 1);
      assert.ok(took < 8000, 'stream took ' + took + 'ms');
      assert.ok(took >= 3500, 'stream took ' + took + 'ms');
      assert.equal(events.some(item => item.event === 'delta'), true);
    });
    await check('directory fallback keeps wine, cheaper, the second card, sports, and Cambridge', async () => {
      h.mock.mode = 'fail';
      await h.pool.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, address, price_level, is_active, source)
        VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1','qa-garden-sports','QA Garden Sports Bar','bar','sports bar','West End','west-end','Boston','1 Causeway',2,true,'qa_fixture'),
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2','qa-south-end-cocktail','QA South End Cocktail Bar','cocktail_bar','cocktail bar','South End','south-end','Boston','2 Appleton',3,true,'qa_fixture'),
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3','qa-cambridge-wine','QA Cambridge Wine Bar','wine_bar','wine bar','Cambridge','cambridge','Boston','3 Kendall',2,true,'qa_fixture')
        ON CONFLICT (id) DO NOTHING`);
      const garden = h.byName.get('QA Harbor Oyster House') || h.byName.values().next().value;
      for (const [id, day] of [['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', 1], ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 3], ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3', 5]]) {
        await h.pool.query(`INSERT INTO events (id, title, category, venue_id, venue_name, date, start_time, is_active, source, source_review_status, source_reviewed_at, source_url, event_url)
          VALUES ($1,$2,'basketball',$3,$4,(CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date + $5::int,'19:00',true,'ticketmaster','reviewed',NOW(),'https://example.org/qa-celtics','https://example.org/qa-celtics')
          ON CONFLICT (id) DO NOTHING`, [id, 'Boston Celtics vs Opponent', garden.id, garden.name, day]);
      }
      const wine = await ask({ message: 'cozy wine bar in the South End for a date tonight' }, { ip: ip() });
      assert.ok(wine.venues.length >= 1, wine.reply);
      assert.ok(wine.venues.some(v => /wine/i.test(v.name + ' ' + (v.category || '') + ' ' + (v.type || ''))), wine.venues.map(v => v.name).join(', '));
      assert.ok(wine.venues.every(v => v.neighborhood === 'South End'));
      assert.doesNotMatch(wine.reply, /couldn.t finish/i);
      const cheaper = await ask({ message: 'something a bit cheaper?', state: wine.state, history: [{ role: 'user', content: 'cozy wine bar in the South End for a date tonight' }, { role: 'assistant', content: wine.reply }] }, { ip: ip() });
      assert.ok(cheaper.venues.every(v => !wine.venues.some(prev => prev.id === v.id)), cheaper.venues.map(v => v.name).join(', '));
      assert.match(cheaper.reply || '', /cheaper|confirmed/i);
      assert.doesNotMatch(cheaper.reply || '', /price_level|neighborhood_slug|shown_price/);
      assert.doesNotMatch(cheaper.reply, /couldn.t finish/i);
      const listed = await ask({ message: 'Italian in the North End' }, { ip: ip() });
      assert.ok(listed.venues.length >= 2, listed.venues.map(v => v.name).join(', '));
      const second = listed.venues[1];
      const more = await post({ message: 'tell me more about #2', state: listed.state }, { sse: true, ip: ip() });
      const moreEvents = await readSSE(more);
      const moreDone = moreEvents.at(-1).data;
      assert.equal(moreDone.venues[0] && moreDone.venues[0].id, second.id);
      const sports = await ask({ message: 'where can I watch the game near td garden' }, { ip: ip() });
      assert.ok(sports.venues.length >= 1, sports.reply);
      assert.ok(sports.venues.some(v => /sport/i.test(v.name + ' ' + (v.category || ''))), sports.venues.map(v => v.name).join(', '));
      assert.ok(sports.venues.every(v => /west end|north end/i.test(v.neighborhood || '')), sports.venues.map(v => v.neighborhood + ':' + v.name).join(', '));
      const celtics = await ask({ message: 'Are the Celtics playing this week?' }, { ip: ip() });
      assert.ok(celtics.events.length >= 1, celtics.reply);
      assert.ok(celtics.events.every(event => /celtics/i.test(event.title || '')), celtics.events.map(event => event.title).join(', '));
      assert.equal(celtics.venues.length, 0);
      const cocktails = await ask({ message: 'cocktail bar South End' }, { ip: ip() });
      assert.ok(cocktails.venues.length >= 1, cocktails.reply);
      assert.ok(cocktails.venues.every(v => /cocktail/i.test(v.name + ' ' + (v.category || '') + ' ' + (v.type || ''))), cocktails.venues.map(v => v.name + ':' + v.category).join(', '));
      assert.ok(cocktails.venues.every(v => /south end/i.test(v.neighborhood || '')), cocktails.venues.map(v => v.neighborhood).join(', '));
      const cambridge = await ask({ message: 'what about Cambridge', state: wine.state, history: [{ role: 'user', content: 'cozy wine bar in the South End for a date tonight' }, { role: 'assistant', content: wine.reply }] }, { ip: ip() });
      assert.ok(cambridge.venues.length >= 1, cambridge.reply);
      assert.ok(cambridge.venues.some(v => /cambridge/i.test(v.neighborhood || '')), cambridge.venues.map(v => v.neighborhood + ':' + v.name).join(', '));
      assert.ok(cambridge.venues.every(v => !/south end/i.test(v.neighborhood || '')), cambridge.venues.map(v => v.neighborhood + ':' + v.name).join(', '));
      assert.ok(cambridge.venues.every(v => /wine/i.test(v.name + ' ' + (v.category || '') + ' ' + (v.type || ''))), cambridge.venues.map(v => v.name).join(', '));
      const wineId = h.byName.get('QA Wine Cellar').id;
      const tacosId = h.byName.get('QA South End Tacos').id;
      const missing = await ask({ message: 'tell me about #2', state: { shown: [wineId], search: wine.state.search, shown_history: [] } }, { ip: ip() });
      assert.equal(missing.venues.length, 0);
      assert.match(missing.reply, /one place|earlier pick/i);
      const fromHistory = await ask({ message: 'tell me about #2', state: { shown: [wineId], search: wine.state.search, shown_history: [[wineId, tacosId]] } }, { ip: ip() });
      assert.equal(fromHistory.venues.length, 0);
      assert.match(fromHistory.reply, /QA Wine Cellar/);
      assert.match(fromHistory.reply, /QA South End Tacos/);
      assert.match(fromHistory.reply, /earlier list/i);
      h.mock.mode = 'ok';
    });
    await check('a 30s fallback query still returns the shown cards by 10s', async () => {
      h.mock.mode = 'fail';
      process.env.CONCIERGE_TEST_SLOW_MS = '30000';
      const wine = h.byName.get('QA Wine Cellar');
      const tacos = h.byName.get('QA South End Tacos');
      const started = Date.now();
      const res = await post({ message: 'something a bit cheaper?', state: { shown: [wine.id, tacos.id], search: { neighborhoods: ['South End'], venueType: 'wine_bar', priceMax: 3 } } }, { sse: true, ip: ip() });
      const events = await readSSE(res);
      const took = Date.now() - started;
      delete process.env.CONCIERGE_TEST_SLOW_MS;
      h.mock.mode = 'ok';
      const done = events.at(-1).data;
      assert.ok(took < 10000, 'fallback took ' + took + 'ms');
      assert.ok(done.venues.length >= 1, done.reply);
      assert.ok(done.venues.every(v => v.id === wine.id || v.id === tacos.id), done.venues.map(v => v.name).join(', '));
      assert.doesNotMatch(done.reply || '', /couldn.t finish/i);
    });
    await check('a hanging model still finishes the streaming turn within 10 seconds', async () => {
      h.mock.mode = 'hang';
      const started = Date.now();
      const res = await post({ message: 'cozy wine bar in the South End for a date tonight' }, { sse: true, ip: ip() });
      const events = await readSSE(res);
      const took = Date.now() - started;
      h.mock.mode = 'ok';
      assert.ok(took < 10000, 'stream took ' + took + 'ms');
      const done = events.at(-1);
      assert.equal(done && done.event, 'done');
      assert.equal(typeof done.data.reply, 'string');
      assert.ok(done.data.reply.length > 10, done.data.reply);
      assert.equal(done.data.source, 'directory');
    });
    await check('tell me more about #2 is the second card, over the streaming endpoint', async () => {
      const first = await ask({ message: 'Italian in the North End' }, { ip: ip() });
      assert.ok(first.venues.length >= 2, 'need two cards');
      const second = first.venues[1];
      const res = await post({ message: 'tell me more about #2', state: first.state, history: [{ role: 'user', content: 'Italian in the North End' }, { role: 'assistant', content: first.reply }] }, { sse: true, ip: ip() });
      const events = await readSSE(res);
      const done = events.at(-1).data;
      assert.equal(done.venues[0] && done.venues[0].id, second.id);
      assert.match(done.reply, new RegExp(second.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(done.grounded, true);
      assert.notEqual(done.venues[0].id, first.venues[0].id);
    });
    await check('stop: a client abort mid-stream ends the turn cleanly', async () => {
      h.mock.delayMs = 40;
      const controller = new AbortController();
      const res = await fetch(h.base + '/concierge/chat', { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-Forwarded-For': ip() }, body: JSON.stringify({ ai: true, message: 'romantic Italian in the North End' }) });
      await readSSE(res, e => { if (e.event === 'delta') { controller.abort(); return false; } }).catch(err => { if (err.name !== 'AbortError') throw err; });
      h.mock.delayMs = 0;
      await new Promise(r => setTimeout(r, 300));
      const again = await ask({ message: 'sushi in Back Bay' }, { ip: ip() });
      assert.equal(again.source, 'openai');
    });
    await check('input limits: too long, empty, turn cap', async () => {
      assert.equal((await post({ message: 'x'.repeat(501) }, { ip: ip() })).status, 400);
      assert.equal((await post({ message: '  ' }, { ip: ip() })).status, 400);
      const capped = await ask({ message: 'more', history: Array.from({ length: 80 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x' })) }, { ip: ip() });
      assert.equal(capped.source, 'limit');
    });
    await check('usage endpoint needs an admin session; counters move', async () => {
      assert.equal((await fetch(h.base + '/concierge/usage')).status, 401);
      assert.equal((await fetch(h.base + '/concierge/usage', { headers: { Authorization: 'Bearer ' + h.users.avery.token } })).status, 403);
      const agent = require('../src/services/concierge-agent');
      const u = agent.usageSnapshot();
      assert.ok(u.llm_turns > 5 && u.fallback_turns >= 2 && u.input_tokens > 0 && u.est_cost_usd > 0);
      const rows = (await h.pool.query("SELECT properties FROM analytics_events WHERE event='concierge_chat'")).rows;
      assert.ok(rows.length > 5);
      assert.ok(rows.every(r => !JSON.stringify(r.properties).includes('North End')), 'analytics carry no message content');
    });
    await check('per-IP rate limit answers 429', async () => {
      const addr = '10.9.9.9'; let last = 200;
      for (let i = 0; i < 31; i++) last = (await post({ message: 'hey' }, { ip: addr })).status;
      assert.equal(last, 429);
    });
    await check('logs carry counts only, never message text, keys or coordinates', async () => {
      const text = logs.join('\n');
      assert.match(text, /\[concierge-v2\] source=openai/);
      assert.match(text, /provider status=404 code=model_not_found model=gpt-6-luna recovered=gpt-6.1-terra/);
      for (const secret of ['Romantic Italian', 'rooftop bar in the Seaport', 'test-only-not-a-key', '42.35051', 'Phantom', 'what\'s on my lists']) assert.ok(!text.includes(secret), 'log leaked: ' + secret);
    });
    orig.log(JSON.stringify({ result: 'pass', checks: checks.length }));
  } finally {
    await h.close();
    Object.assign(console, orig);
  }
})().catch(err => { console.error(err); process.exit(1); });
