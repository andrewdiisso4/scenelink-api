'use strict';
// POST /api/events/track — privacy-light first-party product analytics.
// Stores: event name, user_id when signed in (otherwise a random anonymous session id),
// the page path (no query string), and a small per-event allow-list of properties.
// No IP address, user agent, referrer, email or free-form personal data is stored.
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../config/database');
const { optionalAuth } = require('../middleware/auth');
const analyticsWrites = require('../services/analytics-writes');
const { clientIp } = require('../middleware/clientIp');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SESSION = /^[A-Za-z0-9_-]{8,64}$/;
const EVENTS = Object.freeze({
  page_view: ['path'],
  search: ['q', 'results', 'surface'],
  venue_view: ['venue_id'],
  venue_save: ['venue_id'],
  website_click: ['venue_id'],
  concierge_ask: ['surface'],
  checkin: ['venue_id'],
  post: ['has_photo'],
});
const MAX_BATCH = 20;

function cleanPath(value) {
  if (typeof value !== 'string') return null;
  const p = value.split(/[?#]/)[0].slice(0, 200);
  return /^\/[A-Za-z0-9/_.~%-]*$/.test(p) ? p : null;
}
function cleanQuery(value) {
  if (typeof value !== 'string') return null;
  // Search terms are kept so zero-result searches can be fixed. Emails and long digit runs are dropped.
  let q = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100);
  if (!q || /@/.test(q) || /\d{7,}/.test(q)) return null;
  return q;
}
function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = raw.event;
  if (typeof name !== 'string' || !Object.hasOwn(EVENTS, name)) return null;
  const props = raw.props && typeof raw.props === 'object' && !Array.isArray(raw.props) ? raw.props : {};
  const out = {};
  for (const key of EVENTS[name]) {
    const v = props[key];
    if (v == null) continue;
    if (key === 'venue_id') { if (typeof v === 'string' && UUID.test(v)) out.venue_id = v.toLowerCase(); }
    else if (key === 'results') { const n = Number(v); if (Number.isSafeInteger(n) && n >= 0 && n <= 100000) out.results = n; }
    else if (key === 'q') { const q = cleanQuery(v); if (q) out.q = q; }
    else if (key === 'path') { const p = cleanPath(v); if (p) out.path = p; }
    else if (key === 'has_photo') { if (typeof v === 'boolean') out.has_photo = v; }
    else if (key === 'surface') { if (typeof v === 'string' && /^[a-z0-9_-]{1,32}$/.test(v)) out.surface = v; }
  }
  if (['venue_view', 'venue_save', 'website_click', 'checkin'].includes(name) && !out.venue_id) return null;
  if (name === 'search' && !out.q) return null;
  return { event: name, path: cleanPath(raw.path), props: out };
}

const limiter = rateLimit({
  windowMs: 60000, max: 120, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => 'track:' + clientIp(req),
  skip: req => req.method === 'OPTIONS',
  message: { error: 'Too many events' },
});

const router = express.Router();
router.post('/', limiter, optionalAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = req.body || {};
  const list = Array.isArray(body.events) ? body.events : [body];
  if (list.length > MAX_BATCH) return res.status(413).json({ error: 'Too many events in one request' });
  const userId = req.user && req.user.id ? req.user.id : null;
  const session = !userId && typeof body.session_id === 'string' && SESSION.test(body.session_id) ? body.session_id : null;
  if (!userId && !session) return res.status(400).json({ error: 'Anonymous events need a session id' });
  const events = list.map(normalize).filter(Boolean);
  if (!events.length) return res.status(400).json({ error: 'No valid events' });
  const values = [], rows = [];
  events.forEach((e, i) => {
    const o = i * 6;
    rows.push('($' + (o + 1) + ',$' + (o + 2) + ',$' + (o + 3) + ',$' + (o + 4) + ',$' + (o + 5) + ',$' + (o + 6) + '::jsonb)');
    values.push(e.event, userId, !userId, session, e.path, JSON.stringify({ ...e.props, v: 2 }));
  });
  try {
    const result = await analyticsWrites.insert(pool, 'INSERT INTO analytics_events (event, user_id, anon, session_id, url, properties) VALUES ' + rows.join(','), values, userId);
    res.status(202).json({ ok: true, accepted: result.rowCount || 0, dropped: list.length - events.length });
  } catch (err) {
    console.error('[events/track]', err && err.code || 'error');
    res.status(503).json({ error: 'Tracking unavailable' });
  }
});

module.exports = router;
module.exports.normalize = normalize;
module.exports.EVENTS = EVENTS;
