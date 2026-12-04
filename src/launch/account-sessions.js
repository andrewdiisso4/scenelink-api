'use strict';
const H = require('./shared');

async function lockCurrentSession(db, req) {
  // Password reset, account deletion and both logout routes serialize on the
  // account. A request authenticated earlier cannot revoke a newer session
  // after its own credential was revoked while waiting for this lock.
  const result = await db.query('SELECT id,auth_version,is_active,is_suspended FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
  const user = result.rows[0];
  if (!user || user.is_active !== true || user.is_suspended ||
      Number(user.auth_version) !== Number(req.user.auth_version) ||
      !Number.isInteger(req.authExpires) || req.authExpires <= Math.floor(Date.now() / 1000)) {
    throw new H.HttpError(401, 'Session expired or revoked', 'AUTH_SESSION_INVALID');
  }
  const revoked = await db.query('SELECT 1 FROM auth_revocations WHERE token_hash=$1 AND expires_at>NOW()', [req.authTokenHash]);
  if (revoked.rows.length) throw new H.HttpError(401, 'Session expired or revoked', 'AUTH_SESSION_INVALID');
}

function install({router, pool, auth, write}) {
  router.post('/auth/logout', auth.requireAuth, H.noStore, H.wrap(async (req, res) => {
    await H.transaction(pool, async db => {
      await lockCurrentSession(db, req);
      await db.query('INSERT INTO auth_revocations(token_hash,user_id,expires_at) VALUES($1,$2,to_timestamp($3)) ON CONFLICT(token_hash) DO NOTHING', [req.authTokenHash, req.user.id, req.authExpires]);
    });
    res.json({ok:true, revoked:true});
  }));
  router.post('/auth/logout-all', auth.requireAuth, H.noStore, write, H.wrap(async (req, res) => {
    await H.transaction(pool, async db => {
      await lockCurrentSession(db, req);
      await db.query('UPDATE users SET auth_version=auth_version+1,updated_at=NOW() WHERE id=$1', [req.user.id]);
    });
    res.json({ok:true, revoked_all:true});
  }));
}
module.exports = {install};
