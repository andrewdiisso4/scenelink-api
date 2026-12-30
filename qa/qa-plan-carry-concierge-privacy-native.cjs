'use strict';
// Regression: "Plan a night at [venue]" creates a plan with that venue as Stop 1;
// Concierge personalization is opt-in and OFF blocks rankings, saved lists and plans;
// streaming chat uses the same per-request OpenAI consent gate (ai:true) as POST /api/concierge.
// Local embedded PostgreSQL + scripted model mock only. Never calls OpenAI or production.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startHarness, readSSE } = require('./helpers/concierge-v2-harness.cjs');

(async () => {
  const h = await startHarness();
  let passed = 0;
  const check = async (name, fn) => { await fn(); passed++; console.log('PASS', name); };
  const api = async (method, route, body, token) => {
    const r = await fetch(h.base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  let n = 40; const ip = () => '10.1.0.' + (n++);
  const chat = async (body, { token, sse = false } = {}) => {
    const r = await fetch(h.base + '/concierge/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: sse ? 'text/event-stream' : 'application/json', 'X-Forwarded-For': ip(), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
    if (sse) return { status: r.status, events: await readSSE(r) };
    return { status: r.status, json: await r.json() };
  };
  try {
    await h.pool.query('UPDATE users SET email_verified_at=NOW(),verified_email=lower(email) WHERE id=$1', [h.users.avery.id]);
    const carm = h.byName.get('QA Trattoria Nord').id;
    await check('creating a plan with venue_id starts it with that venue as Stop 1, and retries do not duplicate it', async () => {
      const client_id = crypto.randomUUID();
      const created = await api('POST', '/rooms', { name: 'Night at QA Trattoria Nord', description: '', event_date: null, client_id, venue_id: carm }, h.users.avery.token);
      assert.equal(created.status, 201, JSON.stringify(created.json));
      assert.equal(created.json.room.options.length, 1);
      assert.equal(created.json.room.options[0].venue_id, carm);
      const again = await api('POST', '/rooms', { name: 'Night at QA Trattoria Nord', description: '', event_date: null, client_id, venue_id: carm }, h.users.avery.token);
      assert.equal(again.status, 200);
      const read = await api('GET', '/rooms/' + created.json.room.id, undefined, h.users.avery.token);
      assert.equal(read.json.room.options.length, 1, 'retry keeps exactly one stop');
      const plain = await api('POST', '/rooms', { name: 'Plain', client_id: crypto.randomUUID() }, h.users.avery.token);
      assert.equal(plain.json.room.options.length, 0);
      const bad = await api('POST', '/rooms', { name: 'Bad', client_id: crypto.randomUUID(), venue_id: 'not-a-venue' }, h.users.avery.token);
      assert.equal(bad.status, 400);
      const missing = await api('POST', '/rooms', { name: 'Missing', client_id: crypto.randomUUID(), venue_id: crypto.randomUUID() }, h.users.avery.token);
      assert.equal(missing.status, 404);
      assert.equal((await h.pool.query("SELECT count(*)::int n FROM launch_rooms WHERE name IN ('Bad','Missing')")).rows[0].n, 0, 'no empty plan left behind');
    });

    const toolsOf = () => (h.mock.requests.at(-1).tools || []).map(t => t.name);
    await check('personalization unset (new account default) or false: rankings, saved lists and plans are not offered to the model', async () => {
      for (const extra of [{}, { personalize: false }]) {
        for (const message of ["what's on my lists?", 'pick something for me based on my rankings', 'what are my plans?']) {
          const before = h.mock.requests.length;
          const r = await chat({ ai: true, message, ...extra }, { token: h.users.avery.token });
          assert.equal(r.status, 200);
          assert.ok(h.mock.requests.length > before, "model called with consent");
          const names = toolsOf();
          assert.ok(!names.includes('get_my_saved'), 'get_my_saved blocked ' + JSON.stringify(extra));
          assert.ok(!names.includes('get_my_taste'), 'get_my_taste blocked ' + JSON.stringify(extra));
          const sent = JSON.stringify(h.mock.requests.at(-1));
          assert.ok(!/"lists":\[/.test(sent) && !/"plans":\[/.test(sent), 'no list/plan data in prompt');
        }
      }
    });
    await check('personalization explicitly on: lists and taste tools are available', async () => {
      const mine = await chat({ ai: true, personalize: true, message: "what's on my lists?" }, { token: h.users.avery.token });
      assert.equal(mine.json.source, 'openai');
      assert.ok(toolsOf().includes('get_my_saved'));
      assert.deepEqual(mine.json.venues.map(v => v.name).sort(), ['QA Back Bay Bistro', 'QA Wine Cellar']);
    });
    await check('streaming chat without explicit ai:true consent never calls OpenAI (JSON and SSE), same gate as POST /api/concierge', async () => {
      for (const body of [{ message: 'Italian in the North End' }, { message: 'Italian in the North End', ai: false }, { message: 'Italian in the North End', ai: 'true' }]) {
        const before = h.mock.requests.length;
        const r = await chat(body, { token: h.users.avery.token });
        assert.equal(r.status, 200);
        assert.equal(h.mock.requests.length, before, 'model not called without consent');
        assert.equal(r.json.source, 'directory');
        assert.equal(r.json.ai_consent, false);
        assert.equal(r.json.fallback_reason, 'consent_required');
        assert.ok(r.json.venues.length >= 1, 'directory results still returned');
      }
      const before = h.mock.requests.length;
      const s = await chat({ message: 'rooftop bar in the Seaport' }, { sse: true });
      assert.equal(h.mock.requests.length, before);
      assert.equal(s.events.at(-1).event, 'done');
      assert.equal(s.events.at(-1).data.source, 'directory');
      const legacyBefore = h.mock.requests.length;
      const legacy = await api('POST', '/concierge', { message: 'Italian in the North End' }, h.users.avery.token);
      assert.equal(legacy.status, 200);
      assert.notEqual(legacy.json.source, 'openai');
      assert.equal(h.mock.requests.length, legacyBefore);
      const ok = await chat({ message: 'Italian in the North End', ai: true }, { token: h.users.avery.token });
      assert.equal(ok.json.source, 'openai');
      assert.equal(ok.json.ai_consent, true);
    });
    console.log(JSON.stringify({ result: 'pass', checks: passed }));
  } finally { await h.close(); }
})().catch(e => { console.error(e); process.exit(1); });
