'use strict';
/**
 * Admin portal upgrade (2026-12-16): analytics, user management, title ladder, shift notes,
 * data quality, moderation queue, venue claims, venue editor, staged CSV import and the audit log.
 * Mounted under /api/admin, which already runs requireAdmin; every route here also runs it.
 */
const express = require('express');
const pool = require('../config/database');
const { requireAdmin } = require('../middleware/auth');
const H = require('../launch/shared');
const audit = require('../services/admin-audit');
const titles = require('../services/user-titles');
const moderation = require('../services/moderation');
const editor = require('../services/venue-editor');
const csvImport = require('../services/csv-import');
const { availableVenueSQL } = require('../services/venue-helpers');
const { visibleDiscoveryVenueSQL, visibleDiscoveryHotSQL, discoverySchema } = require('../services/venue-duplicate-discovery');

const router = express.Router();
// The /api/admin gate (adminGate) already admitted admins, or moderators on allow-listed moderation routes.
router.use((req, res, next) => (req.moderatorAllowed && req.staffRole === 'moderator') ? next() : requireAdmin(req, res, next));
const isModerator = req => req.staffRole === 'moderator';

const wrap = fn => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    let status = e instanceof H.HttpError ? e.status : (Number.isInteger(e.status) && e.status >= 400 && e.status < 500 ? e.status : 500);
    if (e.code === '23505') status = 409;
    if (status >= 500) console.error('[admin-upgrade]', req.method, req.path, e && (e.code || e.message));
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : (status === 409 && e.code === '23505' ? 'That already exists' : e.message) });
  }
};
const adminId = req => audit.actor(req).id;
const uuidParam = (req, name = 'id') => H.id(req.params[name], name);

// ───────────────────────── Analytics ─────────────────────────
const ACTOR = "COALESCE(e.user_id, 'anon:' || e.session_id)";
router.get('/analytics', wrap(async (req, res) => {
  const days = req.query.days === '30' ? 30 : 7;
  const since = "now() - ($1::int || ' days')::interval";
  const q = (sql, params = [days]) => pool.query(sql, params).then(r => r.rows);
  const [daily, signups, active, totals, viewed, saved, zero, concierge, clicks, searches] = await Promise.all([
    q("SELECT to_char(d::date, 'YYYY-MM-DD') AS day, (SELECT count(DISTINCT " + ACTOR + ")::int FROM analytics_events e WHERE e.created_at >= d AND e.created_at < d + interval '1 day') AS active FROM generate_series(date_trunc('day', now()) - (($1::int - 1) || ' days')::interval, date_trunc('day', now()), interval '1 day') d ORDER BY d"),
    q("SELECT to_char(d::date, 'YYYY-MM-DD') AS day, (SELECT count(*)::int FROM users u WHERE u.created_at >= d AND u.created_at < d + interval '1 day') AS signups FROM generate_series(date_trunc('day', now()) - (($1::int - 1) || ' days')::interval, date_trunc('day', now()), interval '1 day') d ORDER BY d"),
    q("SELECT (SELECT count(DISTINCT " + ACTOR + ")::int FROM analytics_events e WHERE e.created_at >= now() - interval '1 day') AS dau, (SELECT count(DISTINCT " + ACTOR + ")::int FROM analytics_events e WHERE e.created_at >= now() - interval '7 days') AS wau, (SELECT count(DISTINCT " + ACTOR + ")::int FROM analytics_events e WHERE e.created_at >= now() - interval '30 days') AS mau, (SELECT count(DISTINCT e.user_id)::int FROM analytics_events e WHERE e.user_id IS NOT NULL AND e.created_at >= now() - interval '7 days') AS signed_in_wau", []),
    q("SELECT e.event, count(*)::int AS n FROM analytics_events e WHERE e.created_at >= " + since + " GROUP BY e.event ORDER BY n DESC"),
    q("SELECT v.id, v.slug, v.name, v.neighborhood, count(*)::int AS n FROM analytics_events e JOIN venues v ON v.id::text = e.properties->>'venue_id' WHERE e.event = 'venue_view' AND e.created_at >= " + since + " GROUP BY v.id ORDER BY n DESC, v.name LIMIT 10"),
    q("SELECT v.id, v.slug, v.name, v.neighborhood, count(*)::int AS n FROM favorites f JOIN venues v ON v.id = f.venue_id WHERE f.created_at >= " + since + " GROUP BY v.id ORDER BY n DESC, v.name LIMIT 10"),
    q("SELECT e.properties->>'q' AS query, count(*)::int AS n, max(e.created_at) AS last_seen FROM analytics_events e WHERE e.event = 'search' AND e.properties->>'results' = '0' AND e.created_at >= " + since + " GROUP BY 1 ORDER BY n DESC, last_seen DESC LIMIT 15"),
    q("SELECT to_char(d::date, 'YYYY-MM-DD') AS day, (SELECT count(*)::int FROM analytics_events e WHERE e.event = 'concierge_ask' AND e.created_at >= d AND e.created_at < d + interval '1 day') AS asks FROM generate_series(date_trunc('day', now()) - (($1::int - 1) || ' days')::interval, date_trunc('day', now()), interval '1 day') d ORDER BY d"),
    q("SELECT v.id, v.slug, v.name, count(*)::int AS n FROM analytics_events e JOIN venues v ON v.id::text = e.properties->>'venue_id' WHERE e.event = 'website_click' AND e.created_at >= " + since + " GROUP BY v.id ORDER BY n DESC, v.name LIMIT 10"),
    q("SELECT count(*)::int AS total, count(*) FILTER (WHERE e.properties->>'results' = '0')::int AS zero FROM analytics_events e WHERE e.event = 'search' AND e.created_at >= " + since),
  ]);
  const byEvent = Object.fromEntries(totals.map(t => [t.event, t.n]));
  res.json({
    days, generated_at: new Date().toISOString(),
    active: active[0], daily_active: daily, daily_signups: signups,
    signups_total: signups.reduce((s, d) => s + d.signups, 0),
    events: byEvent,
    top_viewed: viewed, top_saved: saved, zero_result_searches: zero,
    searches: searches[0],
    concierge: { total: byEvent.concierge_ask || 0, daily: concierge },
    website_clicks: { total: byEvent.website_click || 0, top: clicks },
  });
}));

// ───────────────────────── Users ─────────────────────────
router.get('/users/directory', wrap(async (req, res) => {
  const limit = H.integer(req.query.limit, 25, 1, 100), page = H.integer(req.query.page, 1, 1, 100000, 'page');
  const term = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const role = ['admin', 'user', 'all'].includes(req.query.role) ? req.query.role : 'all';
  const status = ['active', 'suspended', 'unverified', 'all'].includes(req.query.status) ? req.query.status : 'all';
  const sort = { newest: 'u.created_at DESC', oldest: 'u.created_at ASC', name: 'lower(COALESCE(u.display_name, u.username, u.email)) ASC' }[req.query.sort] || 'u.created_at DESC';
  const where = ['1=1'], params = [];
  if (term) { params.push('%' + H.like(term) + '%'); where.push('(u.email ILIKE $' + params.length + ' OR u.display_name ILIKE $' + params.length + ' OR u.username ILIKE $' + params.length + ')'); }
  if (role === 'admin') where.push("u.role = 'admin'");
  if (role === 'user') where.push("COALESCE(u.role, 'user') <> 'admin'");
  if (status === 'suspended') where.push('COALESCE(u.is_suspended, false) = true');
  if (status === 'active') where.push('COALESCE(u.is_suspended, false) = false AND u.is_active IS TRUE');
  if (status === 'unverified') where.push('u.email_verified_at IS NULL');
  const w = where.join(' AND ');
  const count = await pool.query('SELECT count(*)::int AS n FROM users u WHERE ' + w, params);
  params.push(limit, (page - 1) * limit);
  const rows = await pool.query(
    'SELECT u.id, u.email, u.display_name, u.username, u.avatar_url, u.role, COALESCE((to_jsonb(u)->>\'is_test_account\')::boolean, false) AS is_test_account, u.is_active, COALESCE(u.is_suspended, false) AS is_suspended, u.suspended_reason, u.email_verified_at, u.created_at, ' +
    '(SELECT count(*)::int FROM checkins c WHERE c.user_id = u.id) AS checkin_count, (SELECT count(*)::int FROM favorites f WHERE f.user_id = u.id) AS favorite_count ' +
    'FROM users u WHERE ' + w + ' ORDER BY ' + sort + ', u.id LIMIT $' + (params.length - 1) + ' OFFSET $' + params.length, params);
  res.json({ users: rows.rows, total: count.rows[0].n, page, limit, pages: Math.ceil(count.rows[0].n / limit) });
}));

router.get('/users/:id/detail', wrap(async (req, res) => {
  const id = uuidParam(req);
  const u = (await pool.query('SELECT id, email, display_name, username, avatar_url, bio, neighborhood, role, oauth_provider, is_active, COALESCE(is_suspended, false) AS is_suspended, suspended_reason, suspended_at, email_verified_at, title_override_id, created_at, updated_at FROM users WHERE id = $1', [id])).rows[0];
  if (!u) throw new H.HttpError(404, 'User not found');
  const count = (sql) => pool.query(sql, [id]).then(r => r.rows[0].n).catch(() => null);
  const [checkins, venues, reviews, posts, favorites, lists, reports, badges, title, metrics, lastSeen, history] = await Promise.all([
    count('SELECT count(*)::int AS n FROM checkins WHERE user_id = $1'),
    count('SELECT count(DISTINCT venue_id)::int AS n FROM checkins WHERE user_id = $1'),
    count('SELECT count(*)::int AS n FROM reviews WHERE user_id = $1'),
    count('SELECT count(*)::int AS n FROM posts WHERE user_id = $1'),
    count('SELECT count(*)::int AS n FROM favorites WHERE user_id = $1'),
    count('SELECT count(*)::int AS n FROM lists WHERE user_id = $1'),
    count("SELECT count(*)::int AS n FROM content_reports WHERE target_type = 'user' AND target_id = $1"),
    pool.query('SELECT badge, granted_at FROM account_badges WHERE user_id = $1 AND revoked_at IS NULL ORDER BY granted_at', [id]).then(r => r.rows).catch(() => []),
    titles.forUser(pool, id),
    titles.metricsFor(pool, id),
    pool.query('SELECT max(created_at) AS at FROM analytics_events WHERE user_id = $1', [id]).then(r => r.rows[0].at).catch(() => null),
    audit.list(pool, { targetType: 'user', targetId: id, limit: 20 }),
  ]);
  const owner = await pool.query("SELECT b.status, b.venue_name, v.name AS matched_venue_name, v.slug AS matched_venue_slug FROM business_users b LEFT JOIN venues v ON v.id = b.venue_id WHERE lower(b.email) = lower($1) ORDER BY (b.status = 'active') DESC, b.created_at DESC LIMIT 1", [u.email]).then(r => r.rows[0] || null).catch(() => null);
  const adminCount = await pool.query("SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND is_active IS TRUE AND COALESCE(is_suspended, false) = false").then(r => r.rows[0].n).catch(() => null);
  res.json({ user: u, venue_owner: owner, active_admins: adminCount, viewer_role: req.staffRole || 'admin', activity: { checkins, distinct_venues: venues, reviews, posts, favorites, lists, reports_against: reports, last_seen: lastSeen }, badges, title, metrics, audit: history });
}));

async function guardTarget(db, req, id) {
  const t = (await db.query('SELECT id, role, COALESCE(is_suspended, false) AS is_suspended FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!t) throw new H.HttpError(404, 'User not found');
  if (adminId(req) && adminId(req) === id) throw new H.HttpError(403, 'You cannot change your own account here');
  if (isModerator(req) && ['admin', 'moderator'].includes(t.role)) throw new H.HttpError(403, 'Moderators cannot suspend or sign out admins or other moderators');
  return t;
}
router.post('/users/:id/suspend', wrap(async (req, res) => {
  const id = uuidParam(req), reason = H.text(req.body && req.body.reason, 'reason', 500, { required: true });
  const out = await H.transaction(pool, async db => {
    const t = await guardTarget(db, req, id);
    if (t.role === 'admin') throw new H.HttpError(403, 'Remove admin access before suspending this account');
    // Suspension blocks sign-in and every authenticated write; bumping auth_version ends live sessions.
    await db.query('UPDATE users SET is_suspended = true, suspended_reason = $2, suspended_at = now(), auth_version = COALESCE(auth_version, 0) + 1, updated_at = now() WHERE id = $1', [id, reason]);
    await audit.log(db, req, 'user.suspend', 'user', id, { reason, was_suspended: t.is_suspended });
    return { ok: true, suspended: true };
  });
  res.json(out);
}));
router.post('/users/:id/unsuspend', wrap(async (req, res) => {
  const id = uuidParam(req), note = H.text(req.body && req.body.reason, 'reason', 500);
  const out = await H.transaction(pool, async db => {
    const t = await guardTarget(db, req, id);
    await db.query('UPDATE users SET is_suspended = false, suspended_reason = NULL, suspended_at = NULL, updated_at = now() WHERE id = $1', [id]);
    await audit.log(db, req, 'user.unsuspend', 'user', id, { reason: note || null, was_suspended: t.is_suspended });
    return { ok: true, suspended: false };
  });
  res.json(out);
}));
router.post('/users/:id/force-signout', wrap(async (req, res) => {
  const id = uuidParam(req);
  const out = await H.transaction(pool, async db => {
    await guardTarget(db, req, id);
    await db.query('UPDATE users SET auth_version = COALESCE(auth_version, 0) + 1, updated_at = now() WHERE id = $1', [id]);
    await audit.log(db, req, 'user.force_signout', 'user', id, {});
    return { ok: true, signed_out: true };
  });
  res.json(out);
}));
const ROLES = ['user', 'business', 'moderator', 'admin'];
const ROLE_LABEL = { user: 'Member', business: 'Business', moderator: 'Moderator', admin: 'Admin' };
// PUT /api/admin/users/:id/role — admins only (moderators never pass the gate for this path).
router.put('/users/:id/role', requireAdmin, wrap(async (req, res) => {
  const id = uuidParam(req);
  const role = req.body && typeof req.body.role === 'string' ? req.body.role.trim().toLowerCase() : '';
  if (!ROLES.includes(role)) throw new H.HttpError(400, 'Role must be user, business, moderator or admin');
  const reason = H.text(req.body && req.body.reason, 'reason', 500, { required: true });
  const actor = adminId(req);
  const out = await H.transaction(pool, async db => {
    // Serialize role changes so two admins cannot demote each other at the same moment and leave no admin.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('scenelink_user_roles'))");
    const t = (await db.query('SELECT id, role FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!t) throw new H.HttpError(404, 'User not found');
    const from = t.role || 'user';
    if (actor && actor === id && role !== from) throw new H.HttpError(403, 'You cannot change your own role');
    if (from === role) return { ok: true, role, unchanged: true };
    if (from === 'admin') {
      const others = (await db.query("SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND id <> $1", [id])).rows[0].n;
      if (others < 1) throw new H.HttpError(409, 'This is the last active admin. Make someone else an admin first.');
    }
    // Role is read from the database on every request, so the change applies on the member's next request
    // without signing them out.
    await db.query('UPDATE users SET role = $2, updated_at = now() WHERE id = $1', [id, role]);
    await audit.log(db, req, 'user.role_change', 'user', id, { from, to: role, reason });
    return { ok: true, role, previous_role: from };
  });
  res.json(out);
}));

router.put('/users/:id/title', wrap(async (req, res) => {
  const id = uuidParam(req), raw = req.body ? req.body.title_id : undefined;
  const titleId = raw === null || raw === '' ? null : Number(raw);
  if (titleId !== null && !Number.isSafeInteger(titleId)) throw new H.HttpError(400, 'Invalid title');
  const out = await H.transaction(pool, async db => {
    const u = (await db.query('SELECT id, title_override_id FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!u) throw new H.HttpError(404, 'User not found');
    if (titleId !== null) { const t = await db.query('SELECT id FROM user_titles WHERE id = $1', [titleId]); if (!t.rows.length) throw new H.HttpError(404, 'Title not found'); }
    await db.query('UPDATE users SET title_override_id = $2 WHERE id = $1', [id, titleId]);
    await audit.log(db, req, titleId === null ? 'user.title_clear' : 'user.title_override', 'user', id, { from: u.title_override_id, to: titleId });
    return { ok: true, title_override_id: titleId };
  });
  res.json({ ...out, title: await titles.forUser(pool, id) });
}));

// ───────────────────────── Title ladder ─────────────────────────
router.get('/titles', wrap(async (req, res) => {
  const rows = await titles.ladder(pool);
  const overrides = await pool.query('SELECT title_override_id AS id, count(*)::int AS n FROM users WHERE title_override_id IS NOT NULL GROUP BY 1').then(r => Object.fromEntries(r.rows.map(x => [x.id, x.n])));
  res.json({ titles: rows.map(t => ({ ...t, override_count: overrides[t.id] || 0 })), metrics: titles.METRICS });
}));
router.post('/titles', wrap(async (req, res) => {
  const t = titles.validate(req.body || {});
  const out = await H.transaction(pool, async db => {
    const r = await db.query('INSERT INTO user_titles(name, icon, sort_order, metric, threshold, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [t.name, t.icon, t.sort_order, t.metric, t.threshold, t.is_active !== false]);
    await audit.log(db, req, 'title.create', 'title', r.rows[0].id, t);
    return r.rows[0];
  });
  res.status(201).json({ title: out });
}));
router.patch('/titles/:id', wrap(async (req, res) => {
  const id = Number(req.params.id); if (!Number.isSafeInteger(id)) throw new H.HttpError(400, 'Invalid title');
  const t = titles.validate(req.body || {}, true);
  const keys = Object.keys(t); if (!keys.length) throw new H.HttpError(400, 'No changes');
  const out = await H.transaction(pool, async db => {
    const before = (await db.query('SELECT * FROM user_titles WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw new H.HttpError(404, 'Title not found');
    const r = await db.query('UPDATE user_titles SET ' + keys.map((k, i) => k + ' = $' + (i + 2)).join(', ') + ', updated_at = now() WHERE id = $1 RETURNING *', [id, ...keys.map(k => t[k])]);
    await audit.log(db, req, 'title.update', 'title', id, { before: Object.fromEntries(keys.map(k => [k, before[k]])), after: t });
    return r.rows[0];
  });
  res.json({ title: out });
}));
router.delete('/titles/:id', wrap(async (req, res) => {
  const id = Number(req.params.id); if (!Number.isSafeInteger(id)) throw new H.HttpError(400, 'Invalid title');
  await H.transaction(pool, async db => {
    const before = (await db.query('DELETE FROM user_titles WHERE id = $1 RETURNING *', [id])).rows[0];
    if (!before) throw new H.HttpError(404, 'Title not found');
    const cleared = await db.query('UPDATE users SET title_override_id = NULL WHERE title_override_id = $1 RETURNING id', [id]);
    await audit.log(db, req, 'title.delete', 'title', id, { title: before, overrides_cleared: cleared.rows.length });
  });
  res.json({ ok: true });
}));

// ───────────────────────── Shift notes ─────────────────────────
const TAGS = ['ops', 'bug', 'venue', 'user', 'other'];
function noteDate(v) { if (v == null || v === '') return null; if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new H.HttpError(400, 'Invalid date'); return v; }
function noteBody(b, partial) {
  const out = {};
  if (!partial || b.body !== undefined) out.body = H.text(b.body, 'note', 4000, { required: true });
  if (!partial || b.tag !== undefined) { const tag = b.tag || 'other'; if (!TAGS.includes(tag)) throw new H.HttpError(400, 'Tag must be ops, bug, venue, user, or other'); out.tag = tag; }
  if (b.pinned !== undefined) { if (typeof b.pinned !== 'boolean') throw new H.HttpError(400, 'pinned must be true or false'); out.pinned = b.pinned; }
  if (b.note_date !== undefined) out.note_date = noteDate(b.note_date);
  for (const k of ['venue_id', 'user_id']) if (b[k] !== undefined) out[k] = b[k] === null || b[k] === '' ? null : H.id(b[k], k.replace('_id', ''));
  return out;
}
const NOTE_SELECT = 'SELECT n.*, v.name AS venue_name, v.slug AS venue_slug, lu.display_name AS user_display_name, lu.username AS user_username, au.display_name AS author_name, au.email AS author_email FROM admin_shift_notes n LEFT JOIN venues v ON v.id = n.venue_id LEFT JOIN users lu ON lu.id = n.user_id LEFT JOIN users au ON au.id = n.author_id';
router.get('/notes', wrap(async (req, res) => {
  const where = ['1=1'], params = [];
  if (req.query.tag && req.query.tag !== 'all') { if (!TAGS.includes(req.query.tag)) throw new H.HttpError(400, 'Invalid tag'); params.push(req.query.tag); where.push('n.tag = $' + params.length); }
  const from = noteDate(req.query.from), to = noteDate(req.query.to);
  if (from) { params.push(from); where.push('n.note_date >= $' + params.length); }
  if (to) { params.push(to); where.push('n.note_date <= $' + params.length); }
  if (typeof req.query.q === 'string' && req.query.q.trim()) { params.push('%' + H.like(req.query.q.trim().slice(0, 100)) + '%'); where.push('n.body ILIKE $' + params.length); }
  params.push(H.integer(req.query.limit, 100, 1, 200));
  const r = await pool.query(NOTE_SELECT + ' WHERE ' + where.join(' AND ') + ' ORDER BY n.pinned DESC, n.note_date DESC, n.created_at DESC LIMIT $' + params.length, params);
  res.json({ notes: r.rows, tags: TAGS });
}));
router.post('/notes', wrap(async (req, res) => {
  const b = noteBody(req.body || {}, false);
  const out = await H.transaction(pool, async db => {
    const me = adminId(req);
    const label = me ? (await db.query('SELECT COALESCE(display_name, username, email) AS l FROM users WHERE id = $1', [me])).rows[0]?.l : 'Admin (secret)';
    const r = await db.query('INSERT INTO admin_shift_notes(author_id, author_label, note_date, tag, body, pinned, venue_id, user_id) VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8) RETURNING id',
      [me, label || null, b.note_date || null, b.tag, b.body, b.pinned === true, b.venue_id || null, b.user_id || null]);
    await audit.log(db, req, 'note.create', 'note', r.rows[0].id, { tag: b.tag, pinned: b.pinned === true });
    return (await db.query(NOTE_SELECT + ' WHERE n.id = $1', [r.rows[0].id])).rows[0];
  });
  res.status(201).json({ note: out });
}));
router.patch('/notes/:id', wrap(async (req, res) => {
  const id = uuidParam(req), b = noteBody(req.body || {}, true), keys = Object.keys(b);
  if (!keys.length) throw new H.HttpError(400, 'No changes');
  const out = await H.transaction(pool, async db => {
    const before = (await db.query('SELECT * FROM admin_shift_notes WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw new H.HttpError(404, 'Note not found');
    await db.query('UPDATE admin_shift_notes SET ' + keys.map((k, i) => k + ' = $' + (i + 2)).join(', ') + ', updated_at = now(), updated_by = $' + (keys.length + 2) + ' WHERE id = $1', [id, ...keys.map(k => b[k]), adminId(req)]);
    await audit.log(db, req, 'note.update', 'note', id, { fields: keys, pinned: b.pinned });
    return (await db.query(NOTE_SELECT + ' WHERE n.id = $1', [id])).rows[0];
  });
  res.json({ note: out });
}));
router.delete('/notes/:id', wrap(async (req, res) => {
  const id = uuidParam(req);
  await H.transaction(pool, async db => {
    const before = (await db.query('DELETE FROM admin_shift_notes WHERE id = $1 RETURNING id, tag, body, author_id, created_at', [id])).rows[0];
    if (!before) throw new H.HttpError(404, 'Note not found');
    await audit.log(db, req, 'note.delete', 'note', id, { tag: before.tag, body: String(before.body).slice(0, 500), author_id: before.author_id });
  });
  res.json({ ok: true });
}));

// ───────────────────────── Data quality ─────────────────────────
// COALESCE keeps NULL columns from turning NOT (...) into NULL, which FILTER would silently skip.
const USABLE_IMAGE = c => "COALESCE(NULLIF(btrim(v." + c + "), '') IS NOT NULL AND v." + c + " NOT ILIKE '%unsplash.com%' AND v." + c + " NOT ILIKE '%pexels.com%' AND v." + c + " NOT ILIKE '%placeholder-%', false)";
const HAS_PHOTO = '(' + USABLE_IMAGE('image_url') + ' OR ' + USABLE_IMAGE('cover_image_url') + " OR COALESCE(v.photo_source, '') IN ('venue_website','flickr_cc','wikimedia_commons','mapillary','google_live'))";
function qualitySQL(visibleExpr) {
  const visible = visibleExpr || '(' + availableVenueSQL('v') + ' AND ' + visibleDiscoveryVenueSQL('v') + ')';
  return "SELECT count(*)::int AS total, count(*) FILTER (WHERE " + visible + ")::int AS visible, " +
    "count(*) FILTER (WHERE v.hidden_at IS NOT NULL)::int AS hidden, count(*) FILTER (WHERE v.duplicate_of IS NOT NULL)::int AS duplicates, count(*) FILTER (WHERE v.is_active IS NOT TRUE)::int AS inactive, " +
    "count(*) FILTER (WHERE NOT " + USABLE_IMAGE('image_url') + ")::int AS missing_image_url_total, count(*) FILTER (WHERE " + visible + " AND NOT " + USABLE_IMAGE('image_url') + ")::int AS missing_image_url_visible, " +
    "count(*) FILTER (WHERE NOT " + HAS_PHOTO + ")::int AS no_photo_total, count(*) FILTER (WHERE " + visible + " AND NOT " + HAS_PHOTO + ")::int AS no_photo_visible, " +
    "count(*) FILTER (WHERE " + visible + " AND NULLIF(btrim(v.website), '') IS NULL)::int AS missing_website_visible, count(*) FILTER (WHERE NULLIF(btrim(v.website), '') IS NULL)::int AS missing_website_total, " +
    "count(*) FILTER (WHERE " + visible + " AND NULLIF(btrim(v.neighborhood), '') IS NULL)::int AS missing_neighborhood_visible, count(*) FILTER (WHERE NULLIF(btrim(v.neighborhood), '') IS NULL)::int AS missing_neighborhood_total " +
    "FROM venues v";
}
// The visibility rule serializes each venue row (to_jsonb) and is expensive.
// qualitySQL() repeats it in five FILTER clauses, and the photo-source query
// evaluates it again. Evaluate it once per venue, then aggregate.
function qualityReportSQL(schema) {
  const discovery = schema ? visibleDiscoveryHotSQL('v', schema) : visibleDiscoveryVenueSQL('v');
  const visible = '(' + availableVenueSQL('v') + ' AND ' + discovery + ')';
  const counts = qualitySQL(visible).replace(/ FROM venues v$/, ' FROM flagged v').split(visible).join('v.sl_visible');
  return 'WITH flagged AS MATERIALIZED (SELECT v.*, ' + visible + ' AS sl_visible FROM venues v) ' +
    'SELECT c.*, COALESCE((SELECT json_agg(json_build_object(\'source\', s.source, \'n\', s.n) ORDER BY s.n DESC, s.source) FROM (' +
    "SELECT COALESCE(v.photo_source, 'stored_or_none') AS source, count(*)::int AS n FROM flagged v WHERE v.sl_visible GROUP BY 1" +
    ') s), \'[]\'::json) AS photo_sources_visible FROM (' + counts + ') c';
}
router.get('/data-quality', wrap(async (req, res) => {
  const schema = await discoverySchema(pool);
  const r = await pool.query(qualityReportSQL(schema));
  const row = r.rows[0] || {};
  const sources = Array.isArray(row.photo_sources_visible) ? row.photo_sources_visible : [];
  delete row.photo_sources_visible;
  res.json({ ...row, photo_sources_visible: sources, definitions: {
    visible: 'Active, not hidden (hidden_at is null), not closed, and not a reviewed duplicate. Same rule as the public site.',
    no_photo: 'No usable image_url or cover_image_url and no photo_source of venue_website, flickr_cc, wikimedia_commons, mapillary or google_live.',
  }, generated_at: new Date().toISOString() });
}));

// ───────────────────────── Moderation ─────────────────────────
router.get('/moderation', wrap(async (req, res) => {
  const status = ['open', 'all', 'actioned', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
  const [items, threshold] = await Promise.all([moderation.queue(pool, { status, limit: H.integer(req.query.limit, 50, 1, 100) }), moderation.threshold(pool)]);
  res.json({ items, threshold, status });
}));
router.get('/moderation/settings', wrap(async (req, res) => res.json({ auto_hide_threshold: await moderation.threshold(pool) })));
router.put('/moderation/settings', wrap(async (req, res) => {
  const out = await H.transaction(pool, async db => {
    const before = await moderation.threshold(db);
    const n = await moderation.setThreshold(db, req.body && req.body.auto_hide_threshold, adminId(req));
    await audit.log(db, req, 'moderation.threshold', 'setting', 'moderation.auto_hide_threshold', { from: before, to: n });
    return n;
  });
  res.json({ auto_hide_threshold: out });
}));
router.post('/moderation/:type/:id', wrap(async (req, res) => {
  const type = req.params.type, id = uuidParam(req), action = req.body && req.body.action;
  const out = await H.transaction(pool, async db => {
    const result = await moderation.decide(db, type, id, action, adminId(req));
    await audit.log(db, req, 'moderation.' + action, type, id, result);
    return result;
  });
  res.json(out);
}));

// ───────────────────────── Venue claims ─────────────────────────
router.get('/claims', wrap(async (req, res) => {
  const status = ['pending', 'active', 'disabled', 'all'].includes(req.query.status) ? req.query.status : 'pending';
  const r = await pool.query(
    "SELECT b.id, b.email, b.venue_name, b.venue_id, b.tier, b.status, b.phone, b.website, b.created_at, b.last_login, to_jsonb(b)->>'owner_name' AS owner_name, to_jsonb(b)->>'owner_role' AS owner_role, to_jsonb(b)->>'verification_note' AS verification_note, to_jsonb(b)->>'claim_review_note' AS claim_review_note, to_jsonb(b)->>'claim_reviewed_at' AS claim_reviewed_at, " +
    "v.name AS matched_venue_name, v.slug AS matched_venue_slug, v.address AS matched_venue_address, v.neighborhood AS matched_venue_neighborhood, v.website AS matched_venue_website, v.is_claimed AS matched_venue_claimed, " +
    "(SELECT count(*)::int FROM business_users o WHERE o.venue_id = b.venue_id AND o.status = 'active' AND o.id <> b.id) AS other_active_owners " +
    "FROM business_users b LEFT JOIN venues v ON v.id = b.venue_id WHERE ($1 = 'all' OR b.status = $1) ORDER BY b.created_at DESC LIMIT 100", [status]).catch(e => { if (e.code === '42P01') return { rows: [] }; throw e; });
  const counts = await pool.query('SELECT status, count(*)::int AS n FROM business_users GROUP BY status').then(x => Object.fromEntries(x.rows.map(r => [r.status, r.n]))).catch(() => ({}));
  res.json({ claims: r.rows, counts, status });
}));
router.post('/claims/:id/:decision', wrap(async (req, res) => {
  const id = uuidParam(req), decision = req.params.decision;
  if (!['approve', 'reject'].includes(decision)) throw new H.HttpError(404, 'Unknown claim action');
  const note = H.text(req.body && req.body.note, 'note', 1000, { required: decision === 'reject' });
  const venueOverride = req.body && req.body.venue_id ? H.id(req.body.venue_id, 'venue') : null;
  let emailMeta = null;
  const out = await H.transaction(pool, async db => {
    const c = (await db.query("SELECT id, status, venue_id, venue_name, email, to_jsonb(business_users)->>'owner_name' AS owner_name FROM business_users WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!c) throw new H.HttpError(404, 'Claim not found');
    if (decision === 'approve') {
      const venueId = venueOverride || c.venue_id;
      if (!venueId) throw new H.HttpError(400, 'Link this claim to a venue before approving it');
      const v = (await db.query('SELECT id, name, is_claimed FROM venues WHERE id = $1 FOR UPDATE', [venueId])).rows[0];
      if (!v) throw new H.HttpError(404, 'Venue not found');
      await db.query("UPDATE business_users SET status = 'active', venue_id = $2, claim_reviewed_at = now(), claim_reviewed_by = $3, claim_review_note = $4 WHERE id = $1", [id, venueId, adminId(req), note || null]);
      await db.query('UPDATE venues SET is_claimed = true, updated_at = now() WHERE id = $1', [venueId]);
      await require('../business/team').ensureOwnerMemberships(db, id);
      await audit.log(db, req, 'claim.approve', 'business_user', id, { venue_id: venueId, previous_status: c.status, previous_venue_id: c.venue_id, venue_was_claimed: v.is_claimed, note: note || null });
      emailMeta = { decision: 'approve', email: c.email, ownerName: c.owner_name, venueName: v.name || c.venue_name };
      return { ok: true, status: 'active', venue_id: venueId };
    }
    await db.query("UPDATE business_users SET status = 'disabled', claim_reviewed_at = now(), claim_reviewed_by = $2, claim_review_note = $3 WHERE id = $1", [id, adminId(req), note]);
    await audit.log(db, req, 'claim.reject', 'business_user', id, { previous_status: c.status, note });
    emailMeta = { decision: 'reject', email: c.email, ownerName: c.owner_name, venueName: c.venue_name, reason: note };
    return { ok: true, status: 'disabled' };
  });

  if (emailMeta && emailMeta.email) {
    try {
      const mailer = require('../services/mailer');
      if (typeof mailer.sendMail === 'function') {
        if (emailMeta.decision === 'approve' && typeof mailer.businessClaimApprovedEmail === 'function') {
          const base = process.env.APP_BASE_URL || mailer.APP_BASE_URL || 'https://scenelink.app';
          await mailer.sendMail({
            to: emailMeta.email,
            ...mailer.businessClaimApprovedEmail({
              ownerName: emailMeta.ownerName,
              venueName: emailMeta.venueName,
              loginUrl: `${base.replace(/\/$/, '')}/business/login`,
            }),
          }).catch(err => console.warn('[admin/claims] approval email failed:', err && err.message));
        } else if (emailMeta.decision === 'reject' && typeof mailer.businessClaimRejectedEmail === 'function') {
          await mailer.sendMail({
            to: emailMeta.email,
            ...mailer.businessClaimRejectedEmail({
              ownerName: emailMeta.ownerName,
              venueName: emailMeta.venueName,
              reason: emailMeta.reason,
            }),
          }).catch(err => console.warn('[admin/claims] rejection email failed:', err && err.message));
        }
      }
    } catch (mailErr) {
      console.warn('[admin/claims] mailer hook skipped:', mailErr && mailErr.message);
    }
  }
  res.json(out);
}));

// ───────────────────────── Venue editor ─────────────────────────
router.get('/venues/lookup', wrap(async (req, res) => {
  const exclude = req.query.exclude ? H.id(req.query.exclude, 'venue') : null;
  res.json({ venues: await editor.lookup(pool, req.query.q, exclude) });
}));
router.get('/venues/:id/editor', wrap(async (req, res) => res.json(await editor.editorPayload(pool, uuidParam(req)))));
router.post('/venues/:id/edit', wrap(async (req, res) => res.json(await editor.saveFields(pool, req, uuidParam(req), req.body && req.body.changes, req.body && req.body.expected_updated_at))));
router.post('/venues/:id/visibility', wrap(async (req, res) => res.json(await editor.setVisibility(pool, req, uuidParam(req), req.body || {}))));
router.post('/venues/:id/duplicate', wrap(async (req, res) => res.json(await editor.markDuplicate(pool, req, uuidParam(req), req.body || {}))));
router.delete('/venues/:id/duplicate', wrap(async (req, res) => res.json(await editor.clearDuplicate(pool, req, uuidParam(req)))));
router.post('/venues/:id/photo', wrap(async (req, res) => res.json(await editor.setPhoto(pool, req, uuidParam(req), req.body || {}))));

// ───────────────────────── Staged CSV import ─────────────────────────
router.get('/imports/template.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="scenelink-venue-import-template.csv"');
  res.send(csvImport.template());
});
router.get('/imports', wrap(async (req, res) => res.json({ imports: await csvImport.history(pool, H.integer(req.query.limit, 50, 1, 200)), fields: csvImport.FIELD_NAMES, max_rows: csvImport.MAX_ROWS })));
router.post('/imports/csv/preview', wrap(async (req, res) => {
  const b = req.body || {};
  const out = await csvImport.preview(pool, { csv: b.csv, mapping: b.mapping, overwrite: b.overwrite === true });
  res.json(out);
}));
router.post('/imports/csv/apply', wrap(async (req, res) => {
  const b = req.body || {};
  res.status(201).json(await csvImport.apply(pool, req, { csv: b.csv, mapping: b.mapping, overwrite: b.overwrite === true, rows: b.rows, file_name: b.file_name }));
}));
router.get('/imports/:id/rows', wrap(async (req, res) => {
  const id = uuidParam(req);
  const r = await pool.query('SELECT r.row_number, r.action, r.venue_id, r.changes, r.payload, v.name AS venue_name, v.slug AS venue_slug FROM admin_csv_import_rows r LEFT JOIN venues v ON v.id = r.venue_id WHERE r.import_id = $1 ORDER BY r.row_number LIMIT 5000', [id]);
  res.json({ rows: r.rows });
}));
router.post('/imports/:id/rollback', wrap(async (req, res) => res.json(await csvImport.rollback(pool, req, uuidParam(req)))));

// ───────────────────────── Audit log ─────────────────────────
router.get('/audit', wrap(async (req, res) => {
  const type = typeof req.query.target_type === 'string' && /^[a-z_]{1,40}$/.test(req.query.target_type) ? req.query.target_type : null;
  const target = typeof req.query.target_id === 'string' && req.query.target_id.length <= 80 ? req.query.target_id : null;
  res.json({ entries: await audit.list(pool, { targetType: type, targetId: target, limit: H.integer(req.query.limit, 50, 1, 200) }) });
}));

module.exports = router;
module.exports.qualitySQL = qualitySQL;
module.exports.qualityReportSQL = qualityReportSQL;
