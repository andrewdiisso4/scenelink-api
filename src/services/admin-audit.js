'use strict';
// One row per admin action taken through the admin portal APIs added in the 2026-12-16 upgrade.
// Details never carry secrets, tokens or passwords.
function actor(req) {
  const admin = (req && req.admin) || {};
  return { id: admin.userId || (req && req.user && req.user.id) || null, via: admin.via === 'secret' ? 'secret' : 'jwt' };
}
async function log(db, req, action, targetType, targetId, details = {}) {
  const who = actor(req);
  const r = await db.query(
    'INSERT INTO admin_audit_log(admin_user_id, admin_via, action, target_type, target_id, details) VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id, created_at',
    [who.id, who.via, String(action).slice(0, 80), String(targetType).slice(0, 40), targetId == null ? null : String(targetId).slice(0, 80), JSON.stringify(details || {})]
  );
  return r.rows[0];
}
async function list(db, { targetType = null, targetId = null, limit = 50 } = {}) {
  const r = await db.query(
    'SELECT a.id, a.admin_user_id, a.admin_via, a.action, a.target_type, a.target_id, a.details, a.created_at, u.display_name AS admin_name, u.username AS admin_username ' +
    'FROM admin_audit_log a LEFT JOIN users u ON u.id = a.admin_user_id ' +
    'WHERE ($1::text IS NULL OR a.target_type = $1) AND ($2::text IS NULL OR a.target_id = $2) ' +
    'ORDER BY a.created_at DESC, a.id DESC LIMIT $3',
    [targetType, targetId, limit]
  );
  return r.rows;
}
module.exports = { log, list, actor };
