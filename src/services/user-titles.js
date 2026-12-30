'use strict';
// Admin-editable title ladder (Explorer, Regular, Insider, Local Legend by default).
// A title is status only. The metric is real activity: distinct-venue check-ins, reviews or loyalty points.
const METRICS = ['checkins', 'reviews', 'points'];
const H = require('../launch/shared');

function validate(body = {}, partial = false) {
  const out = {};
  if (!partial || body.name !== undefined) out.name = H.text(body.name, 'title name', 40, { required: true });
  if (!partial || body.icon !== undefined) {
    const icon = body.icon == null ? '' : H.text(body.icon, 'icon', 16);
    out.icon = icon;
  }
  if (!partial || body.metric !== undefined) {
    if (!METRICS.includes(body.metric)) throw new H.HttpError(400, 'Metric must be checkins, reviews, or points');
    out.metric = body.metric;
  }
  for (const key of ['threshold', 'sort_order']) {
    if (!partial || body[key] !== undefined) {
      const n = Number(body[key]);
      if (!Number.isSafeInteger(n) || n < 0 || n > 1000000) throw new H.HttpError(400, 'Invalid ' + key.replace('_', ' '));
      out[key] = n;
    }
  }
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== 'boolean') throw new H.HttpError(400, 'is_active must be true or false');
    out.is_active = body.is_active;
  }
  return out;
}

async function ladder(db, { activeOnly = false } = {}) {
  const r = await db.query('SELECT id, name, icon, sort_order, metric, threshold, is_active, updated_at FROM user_titles ' + (activeOnly ? 'WHERE is_active ' : '') + 'ORDER BY sort_order, threshold, id');
  return r.rows;
}

async function metricsFor(db, userId) {
  const r = await db.query(
    'SELECT (SELECT count(DISTINCT c.venue_id)::int FROM checkins c WHERE c.user_id = $1) AS checkins, ' +
    '(SELECT count(*)::int FROM reviews r WHERE r.user_id = $1) AS reviews, 0::int AS points',
    [userId]
  );
  const m = r.rows[0] || { checkins: 0, reviews: 0, points: 0 };
  try {
    const p = await db.query('SELECT lifetime_points::int AS points FROM loyalty_accounts WHERE user_id = $1', [userId]);
    m.points = p.rows.length ? p.rows[0].points : 0;
  } catch (_) { m.points = 0; }
  return m;
}

// Highest active rung whose threshold the member meets (ordered by sort_order), unless an admin override is set.
function pick(rungs, metrics, overrideId) {
  const active = rungs.filter(t => t.is_active !== false);
  if (overrideId != null) {
    const forced = active.find(t => Number(t.id) === Number(overrideId));
    if (forced) return { id: forced.id, name: forced.name, icon: forced.icon, source: 'override' };
  }
  let best = null;
  for (const t of active.slice().sort((a, b) => a.sort_order - b.sort_order || a.threshold - b.threshold)) {
    const have = Number(metrics[t.metric] || 0);
    if (have >= t.threshold) best = t;
  }
  return best ? { id: best.id, name: best.name, icon: best.icon, source: 'computed', metric: best.metric, threshold: best.threshold } : null;
}

async function forUser(db, userId) {
  let rungs;
  try { rungs = await ladder(db, { activeOnly: true }); } catch (_) { return null; }
  if (!rungs.length) return null;
  const [metrics, user] = await Promise.all([
    metricsFor(db, userId),
    db.query('SELECT title_override_id FROM users WHERE id = $1', [userId]).catch(() => ({ rows: [] })),
  ]);
  return pick(rungs, metrics, user.rows[0] ? user.rows[0].title_override_id : null);
}

// Batch version of forUser for admin lists: one ladder read plus one metrics read for the page.
async function forUsers(db, userIds) {
  const out = new Map();
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return out;
  let rungs;
  try { rungs = await ladder(db, { activeOnly: true }); } catch (_) { return out; }
  if (!rungs.length) return out;
  const rows = (await db.query(
    'SELECT u.id, u.title_override_id, (SELECT count(DISTINCT c.venue_id)::int FROM checkins c WHERE c.user_id = u.id) AS checkins, ' +
    '(SELECT count(*)::int FROM reviews r WHERE r.user_id = u.id) AS reviews FROM users u WHERE u.id = ANY($1::uuid[])', [ids]
  )).rows;
  const points = new Map();
  try {
    for (const p of (await db.query('SELECT user_id, lifetime_points::int AS points FROM loyalty_accounts WHERE user_id = ANY($1::uuid[])', [ids])).rows) points.set(p.user_id, p.points);
  } catch (_) { /* loyalty is optional */ }
  for (const r of rows) out.set(r.id, pick(rungs, { checkins: r.checkins, reviews: r.reviews, points: points.get(r.id) || 0 }, r.title_override_id));
  return out;
}

module.exports = { METRICS, validate, ladder, metricsFor, pick, forUser, forUsers };
