'use strict';
// Moderation queue: reported posts, photos (posts with an image), reviews and comments.
// Content is auto-hidden (reversibly) once N distinct members report it. N is an admin setting, default 3.
const DEFAULT_THRESHOLD = 3;
const AUTO_HIDE_TYPES = new Set(['post', 'review', 'review_reply']);
// Comments have no hidden column, so they are hidden at read time (no migration, fully reversible):
// a comment with at least N distinct open reports is left out of comment lists and counts, and a
// member who reported a comment stops seeing it right away. Dismissing the reports restores it.
// Last threshold read from admin settings (refreshed at most once a minute by refreshThreshold).
// Read-time hiding only switches on once content_reports is confirmed to exist (it does in production via
// migration 003); partial schemas keep working and simply skip the filter. Always pass a pool, never a
// transaction client, so a failed probe cannot abort a caller's transaction.
let cachedThreshold = DEFAULT_THRESHOLD, cachedAt = 0, reportsReady = false;
async function refreshThreshold(db) {
  if (Date.now() - cachedAt < 60000) return cachedThreshold;
  cachedAt = Date.now();
  try {
    const r = await db.query("SELECT to_regclass('content_reports') IS NOT NULL AS ok");
    reportsReady = !!(r.rows[0] && r.rows[0].ok);
  } catch (_) { reportsReady = false; }
  cachedThreshold = await threshold(db);
  return cachedThreshold;
}
function commentReportSQL(alias = 'c', viewer = '$1') {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias) || !/^[$][0-9]+$/.test(viewer)) throw new Error('Invalid SQL fragment');
  if (!reportsReady) return 'TRUE';
  return `(${alias}.user_id IS NOT DISTINCT FROM ${viewer}::uuid OR (
    NOT EXISTS (SELECT 1 FROM content_reports cr WHERE cr.target_type = 'comment' AND cr.target_id = ${alias}.id
      AND cr.status IN ('open','reviewing') AND cr.reporter_id = ${viewer}::uuid)
    AND (SELECT count(DISTINCT cr.reporter_id) FROM content_reports cr WHERE cr.target_type = 'comment' AND cr.target_id = ${alias}.id
      AND cr.status IN ('open','reviewing')) < ${Number.isSafeInteger(cachedThreshold) ? cachedThreshold : DEFAULT_THRESHOLD}))`;
}

async function threshold(db) {
  try {
    const r = await db.query("SELECT value FROM admin_settings WHERE key = 'moderation.auto_hide_threshold'");
    const n = r.rows.length ? Number(r.rows[0].value) : DEFAULT_THRESHOLD;
    return Number.isSafeInteger(n) && n >= 1 && n <= 100 ? n : DEFAULT_THRESHOLD;
  } catch (_) { return DEFAULT_THRESHOLD; }
}

async function setThreshold(db, value, adminId) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > 100) { const e = new Error('Threshold must be a whole number from 1 to 100'); e.status = 400; throw e; }
  await db.query("INSERT INTO admin_settings(key, value, updated_by, updated_at) VALUES ('moderation.auto_hide_threshold', $1::jsonb, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()", [JSON.stringify(n), adminId || null]);
  cachedThreshold = n; cachedAt = Date.now();
  return n;
}

async function distinctReporters(db, type, targetId) {
  const r = await db.query("SELECT count(DISTINCT reporter_id)::int AS n FROM content_reports WHERE target_type = $1 AND target_id = $2 AND status IN ('open','reviewing')", [type, targetId]);
  return r.rows[0].n;
}

async function hide(db, type, targetId, reason) {
  const detail = JSON.stringify({ rule: reason.rule, at: new Date().toISOString(), ...reason });
  if (type === 'post') {
    const r = await db.query('UPDATE posts SET hidden_at = now(), hidden_reason = $2::jsonb WHERE id = $1 AND hidden_at IS NULL RETURNING id', [targetId, detail]);
    return r.rows.length > 0;
  }
  if (type === 'review') {
    const r = await db.query("UPDATE reviews SET is_hidden = true, moderation_status = 'auto_hidden' WHERE id = $1 AND COALESCE(moderation_status,'visible') = 'visible' AND COALESCE(is_hidden,false) = false RETURNING id", [targetId]);
    return r.rows.length > 0;
  }
  if (type === 'review_reply') {
    const r=await db.query("UPDATE review_owner_replies SET moderation_status='auto_hidden' WHERE id=$1 AND moderation_status='visible' AND deleted_at IS NULL RETURNING id",[targetId]);return r.rows.length>0;
  }
  return false;
}

async function unhide(db, type, targetId) {
  if (type === 'post') { const r = await db.query('UPDATE posts SET hidden_at = NULL, hidden_reason = NULL WHERE id = $1 RETURNING id', [targetId]); return r.rows.length > 0; }
  if (type === 'review') { const r = await db.query("UPDATE reviews SET is_hidden = false, moderation_status = 'visible' WHERE id = $1 RETURNING id", [targetId]); return r.rows.length > 0; }
  if (type === 'review_reply') {const r=await db.query("UPDATE review_owner_replies SET moderation_status='visible' WHERE id=$1 AND deleted_at IS NULL RETURNING id",[targetId]);return r.rows.length>0;}
  return false;
}

// Called after a member files a report. Never throws into the report request.
async function afterReport(db, type, targetId) {
  try {
    if (!AUTO_HIDE_TYPES.has(type)) return { auto_hidden: false };
    const [n, limit] = await Promise.all([distinctReporters(db, type, targetId), threshold(db)]);
    if (n < limit) return { auto_hidden: false, reporters: n, threshold: limit };
    const hidden = await hide(db, type, targetId, { rule: 'auto_reports', reporters: n, threshold: limit });
    return { auto_hidden: hidden, reporters: n, threshold: limit };
  } catch (err) {
    console.error('[moderation/afterReport]', err && err.code || 'error');
    return { auto_hidden: false };
  }
}

const QUEUE_SQL = (hasReplies) => `
  WITH grouped AS (
    SELECT cr.target_type, cr.target_id,
      count(*)::int AS report_count,
      count(DISTINCT cr.reporter_id)::int AS reporter_count,
      array_agg(DISTINCT cr.reason) AS reasons,
      min(cr.created_at) AS first_reported_at,
      max(cr.created_at) AS last_reported_at,
      bool_or(cr.status IN ('open','reviewing')) AS has_open
    FROM content_reports cr
    WHERE cr.target_type IN ('post','review','comment'${hasReplies?", 'review_reply'":''})
      AND ($1::text = 'all' OR ($1 = 'open' AND cr.status IN ('open','reviewing')) OR cr.status = $1)
    GROUP BY cr.target_type, cr.target_id
  )
  SELECT g.*,
    CASE WHEN g.target_type = 'post' AND NULLIF(p.image_url,'') IS NOT NULL THEN 'photo' ELSE g.target_type END AS kind,
    COALESCE(p.body, r.content, c.body${hasReplies?', q.content':''}) AS excerpt,
    COALESCE(p.thumb_url, p.image_url) AS image_url,
    COALESCE(p.user_id, r.user_id, c.user_id) AS author_id,
    au.username AS author_username, ${hasReplies?'COALESCE(au.display_name,v.name)':'au.display_name'} AS author_display_name,
    CASE WHEN g.target_type = 'post' THEN p.hidden_at IS NOT NULL
         WHEN g.target_type = 'review' THEN COALESCE(r.is_hidden,false) OR COALESCE(r.moderation_status,'visible') <> 'visible'
         ${hasReplies?"WHEN g.target_type = 'review_reply' THEN q.deleted_at IS NOT NULL OR q.moderation_status <> 'visible'":''}
         WHEN g.target_type = 'comment' THEN c.id IS NOT NULL AND g.has_open AND g.reporter_count >= $3::int
         ELSE false END AS is_hidden,
    CASE WHEN g.target_type = 'post' THEN p.id IS NOT NULL WHEN g.target_type = 'review' THEN r.id IS NOT NULL ${hasReplies?"WHEN g.target_type = 'review_reply' THEN q.id IS NOT NULL AND q.deleted_at IS NULL":''} ELSE c.id IS NOT NULL END AS exists
  FROM grouped g
  LEFT JOIN posts p ON g.target_type = 'post' AND p.id = g.target_id
  LEFT JOIN reviews r ON g.target_type = 'review' AND r.id = g.target_id
  LEFT JOIN post_comments c ON g.target_type = 'comment' AND c.id = g.target_id
  ${hasReplies?"LEFT JOIN review_owner_replies q ON g.target_type='review_reply' AND q.id=g.target_id LEFT JOIN reviews qr ON qr.id=q.review_id LEFT JOIN venues v ON v.id=qr.venue_id":''}
  LEFT JOIN users au ON au.id = COALESCE(p.user_id, r.user_id, c.user_id)
  ORDER BY g.has_open DESC, g.reporter_count DESC, g.last_reported_at DESC
  LIMIT $2`;

async function queue(db, { status = 'open', limit = 50 } = {}) {
  const hasReplies=await require('./review-owner-replies').available(db);
  const r = await db.query(QUEUE_SQL(hasReplies), [status, limit, await threshold(db)]);
  return r.rows.map(row => ({ ...row, excerpt: row.excerpt ? String(row.excerpt).slice(0, 280) : null }));
}

// restore: unhide and dismiss open reports. remove: delete post/comment or hide review, reports actioned.
// dismiss: reports dismissed, content left as is (an auto-hidden item is restored, since the reports were unfounded).
async function decide(db, type, targetId, action, adminId) {
  if (!['post', 'review', 'comment','review_reply'].includes(type)) { const e = new Error('Unsupported content type'); e.status = 400; throw e; }
  if (!['restore', 'remove', 'dismiss'].includes(action)) { const e = new Error('Action must be restore, remove, or dismiss'); e.status = 400; throw e; }
  let outcome = null;
  if (action === 'remove') {
    if (type === 'post') { const r = await db.query('DELETE FROM posts WHERE id = $1 RETURNING id', [targetId]); outcome = r.rows.length ? 'post_removed' : 'post_already_gone'; }
    if (type === 'comment') {
      const r = await db.query('DELETE FROM post_comments WHERE id = $1 RETURNING post_id', [targetId]);
      if (r.rows.length) await db.query('UPDATE posts SET comment_count = (SELECT count(*) FROM post_comments WHERE post_id = $1) WHERE id = $1', [r.rows[0].post_id]);
      outcome = r.rows.length ? 'comment_removed' : 'comment_already_gone';
    }
    if (type === 'review') { const r = await db.query("UPDATE reviews SET is_hidden = true, moderation_status = 'hidden' WHERE id = $1 RETURNING id", [targetId]); outcome = r.rows.length ? 'review_hidden' : 'review_already_gone'; }
    if(type==='review_reply'){const r=await db.query("UPDATE review_owner_replies SET moderation_status='hidden' WHERE id=$1 AND deleted_at IS NULL RETURNING id",[targetId]);outcome=r.rows.length?'review_reply_hidden':'review_reply_already_gone';}
  } else {
    let restored;
    if(type==='review_reply'&&action==='dismiss'){
      const r=await db.query("UPDATE review_owner_replies SET moderation_status='visible' WHERE id=$1 AND deleted_at IS NULL AND moderation_status='auto_hidden' RETURNING id",[targetId]);restored=r.rows.length>0;
    } else restored = await unhide(db, type, targetId);
    outcome = restored ? (type + '_restored') : (type + '_unchanged');
  }
  const status = action === 'remove' ? 'actioned' : 'dismissed';
  const updated = await db.query(
    "UPDATE content_reports SET status = $3, reviewed_by = $4, reviewed_at = now(), action_taken = $5 WHERE target_type = $1 AND target_id = $2 AND (status IN ('open','reviewing') OR ($6::boolean AND status='actioned')) RETURNING id",
    [type, targetId, status, adminId || null, action + ':' + outcome,type==='review_reply'&&action==='restore'&&outcome==='review_reply_restored']
  );
  return { outcome, reports_updated: updated.rows.length, status };
}

module.exports = { DEFAULT_THRESHOLD, commentReportSQL, refreshThreshold, threshold, setThreshold, afterReport, hide, unhide, queue, decide, distinctReporters };
