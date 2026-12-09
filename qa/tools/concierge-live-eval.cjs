'use strict';
// LOCAL ONLY live eval: runs the offline eval set against the real OpenAI Responses API
// using the in-memory QA fixture tools (no database, no production). Never run in CI.
// Requires OPENAI_API_KEY in the environment; the key is never printed.
// Run: OPENAI_API_KEY=... [CONCIERGE_MODEL=gpt-6.1-terra] node qa/tools/concierge-live-eval.cjs [--limit 10]
if (!process.env.OPENAI_API_KEY) { console.log('OPENAI_API_KEY is not set; skipping the live eval (this script is local only).'); process.exit(0); }
if (process.env.CI) { console.log('CI detected; the live eval never runs in CI.'); process.exit(0); }
const { runConciergeAgent, usageSnapshot, modelConfig } = require('../../src/services/concierge-agent');
const { createFixtureTools, fixtures } = require('../helpers/concierge-fixture-tools.cjs');
const { cases } = require('../fixtures/concierge-evals.json');

const limitArg = process.argv.indexOf('--limit');
const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) || cases.length : cases.length;
const byName = new Map(fixtures.venues.map(v => [v.name, v]));
const venueIds = new Set(fixtures.venues.map(v => v.id));
const eventIds = new Set(fixtures.events.map(e => e.id));

(async () => {
  const cfg = typeof modelConfig === 'function' ? modelConfig() : {};
  console.log('Live eval model:', cfg.model || process.env.CONCIERGE_MODEL || 'default', '| cases:', Math.min(limit, cases.length));
  let ok = 0, groundedOk = 0, relevant = 0, totalMs = 0;
  for (const c of cases.slice(0, limit)) {
    const page = c.page ? { ...c.page, id: byName.get(c.page.id.replace('PAGE:', '')).id } : null;
    const tools = createFixtureTools({ user: c.signedIn ? { id: '11111111-1111-4111-8111-111111111111' } : null, location: c.location || null, page, rankings: [], lists: [] });
    const shown = c.shown ? await tools.venuesByIds(c.shown.map(n => byName.get(n).id)) : null;
    const t0 = Date.now();
    try {
      const r = await runConciergeAgent({ message: c.q, history: c.history || [], page, tools, shown, signedIn: Boolean(c.signedIn), hasLocation: Boolean(c.location) });
      const ms = Date.now() - t0; totalMs += ms; ok++;
      const g = (r.venues || []).every(v => venueIds.has(v.id)) && (r.events || []).every(e => eventIds.has(e.id));
      if (g) groundedOk++;
      const e = c.expect || {};
      const rel = !e.neighborhood || (r.venues || []).some(v => v.neighborhood === e.neighborhood);
      if (rel) relevant++;
      console.log((g && rel ? 'ok  ' : 'FLAG') + ' ' + c.id.padEnd(26) + ' ' + String(ms).padStart(5) + 'ms  venues=' + (r.venues || []).length + ' events=' + (r.events || []).length + ' grounded=' + g + ' | ' + String(r.reply || '').slice(0, 110).replace(/\s+/g, ' '));
    } catch (err) {
      console.log('ERR  ' + c.id + ' ' + (err && err.message ? err.message.slice(0, 120) : 'error'));
    }
  }
  const u = typeof usageSnapshot === 'function' ? usageSnapshot() : null;
  console.log('\nCompleted', ok, '| grounded', groundedOk, '| relevant', relevant, '| avg latency', ok ? Math.round(totalMs / ok) + 'ms' : '-');
  if (u) console.log('Usage:', JSON.stringify(u));
})();
