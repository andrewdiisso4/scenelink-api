'use strict';

// GET /api/ai-search?q= — venues, events, and neighborhoods from the shared engine.
// Rules always run. The model is skipped for short keyword queries, when it is
// off, or after the per-visitor parse limit. llm=0 forces rules only.

const express = require('express');
const pool = require('../config/database');
const { optionalAuth } = require('../middleware/auth');
const { clientIp } = require('../middleware/rateLimits');
const { parseQuery, search, searchModel } = require('../services/ai-search');
const analyticsWrites = require('../services/analytics-writes');
const agent = require('../services/concierge-agent');
const { discoverySchema } = require('../services/venue-duplicate-discovery');

const router = express.Router();
const parses = new Map();

function modelAllowed(req) {
  const key = clientIp(req) || 'unknown';
  const now = Date.now();
  const recent = (parses.get(key) || []).filter(at => now - at < 10 * 60 * 1000);
  if (recent.length >= 40) { parses.set(key, recent); return false; }
  recent.push(now);
  parses.set(key, recent);
  if (parses.size > 5000) parses.clear();
  return true;
}

router.get('/', optionalAuth, async (req, res) => {
  const started = Date.now();
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : (typeof req.query.search === 'string' ? req.query.search : '');
    if (q.length > 160) return res.status(400).json({ error: 'Use at most 160 characters' });
    const rules = parseQuery(q);
    const forcedOff = req.query.llm === '0' || req.query.llm === 'false';
    const allowLlm = !forcedOff && !rules.simpleKeyword && rules.natural && modelAllowed(req);
    const schema = await discoverySchema(pool);
    const result = await search(pool, { q, parsed: allowLlm ? null : rules, limit: req.query.limit, schema, allowLlm, timeoutMs: 1500 });
    const outcome = result.llm_outcome || null;
    delete result.llm_outcome;
    if (result.llm_parse_used) agent.noteSuccess();
    else if (outcome) agent.noteFallback(outcome);
    if (result.llm_parse_used || outcome) {
      analyticsWrites.insert(pool, `INSERT INTO analytics_events (event, user_id, anon, properties) VALUES ($1, NULL, true, $2)`,
        ['ai_search_parse', JSON.stringify({ source: result.llm_parse_used ? 'openai' : 'rules', fallback: outcome, model: searchModel() })]
      ).catch(() => {});
    }
    res.setHeader('Cache-Control', 'public, max-age=15, s-maxage=15, stale-while-revalidate=15');
    res.json({ ...result, took_ms: Date.now() - started });
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ error: err.message });
    console.error('[ai-search]', err && err.code ? err.code : 'failed');
    res.status(500).json({ error: 'Search is unavailable' });
  }
});

module.exports = router;
