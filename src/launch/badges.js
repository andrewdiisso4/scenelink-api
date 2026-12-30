'use strict';
const H = require('./shared');
const BADGES = new Set(['editor', 'critic', 'influencer']);

// Admin grant/revoke only. Members cannot call this, and an admin cannot badge themselves.
async function changeBadge(pool, actorId, body = {}) {
  const targetId = H.id(body.user_id, 'user');
  const badge = body.badge;
  const action = body.action;
  if (!BADGES.has(badge)) throw new H.HttpError(400, 'Badge must be editor, critic, or influencer');
  if (action !== 'grant' && action !== 'revoke') throw new H.HttpError(400, 'Action must be grant or revoke');
  if (actorId && actorId === targetId) throw new H.HttpError(403, 'Badges cannot be self-assigned');
  const note = H.text(body.note, 'note', 500);
  return H.transaction(pool, async db => {
    const user = await db.query(`SELECT id FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false AND NOT ${H.fixtureAccountSQL('u')}`, [targetId]);
    if (!user.rows.length) throw new H.HttpError(404, 'Member unavailable');
    if (action === 'grant') {
      const existing = await db.query('SELECT id FROM account_badges WHERE user_id=$1 AND badge=$2 AND revoked_at IS NULL', [targetId, badge]);
      if (existing.rows.length) return { ok: true, already_active: true, badge };
      await db.query('INSERT INTO account_badges(user_id, badge, granted_by, note) VALUES ($1,$2,$3,$4)', [targetId, badge, actorId, note || null]);
    } else {
      const revoked = await db.query('UPDATE account_badges SET revoked_at=now(), revoked_by=$3 WHERE user_id=$1 AND badge=$2 AND revoked_at IS NULL RETURNING id', [targetId, badge, actorId]);
      if (!revoked.rows.length) return { ok: true, already_inactive: true, badge };
    }
    await db.query('INSERT INTO badge_audit_log(actor_id, target_user_id, badge, action, note) VALUES ($1,$2,$3,$4,$5)', [actorId, targetId, badge, action, note || null]);
    return { ok: true, badge, action };
  });
}

module.exports = { changeBadge, BADGES };
