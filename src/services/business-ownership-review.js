'use strict';

const crypto = require('node:crypto');
const H = require('../launch/shared');
const {availableVenueSQL} = require('./venue-helpers');
const {visibleDiscoveryVenueSQL} = require('./venue-duplicate-discovery');

const PREVIEW_LIFETIME_MS = 10 * 60 * 1000;
const METHODS = new Set(['official_contact', 'business_record', 'delegated_authority']);
const ACCOUNT_COLUMNS = 'id,email,venue_name,venue_id,tier,status,auth_version,phone,website,created_at,last_login';
const fail = (message, code = 'BUSINESS_REVIEW_CHANGED') => new H.HttpError(409, message, code);
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const maxLocations = tier => tier === 'enterprise' ? 99 : tier === 'pro' ? 3 : 1;

function selection(body) {
  if (!Array.isArray(body?.venue_ids) || body.venue_ids.length < 1 || body.venue_ids.length > 99)
    throw new H.HttpError(400, 'Select the complete set of 1–99 reviewed location IDs.');
  const ids = body.venue_ids.map(value => H.id(value, 'venue_id')).sort();
  if (new Set(ids).size !== ids.length) throw new H.HttpError(400, 'A location can appear only once.');
  const primary = H.id(body.primary_venue_id, 'primary_venue_id');
  if (!ids.includes(primary)) throw new H.HttpError(400, 'The primary location must be in the reviewed set.');
  return {venue_ids:ids, primary_venue_id:primary};
}

function actor(req, label) {
  const reviewer_label = H.text(label, 'reviewer_label', 160, {required:true});
  if (req.admin?.via === 'jwt') return {via:'jwt', user_id:H.id(req.admin.userId, 'admin user'), reviewer_label};
  if (req.admin?.via === 'secret') return {via:'secret', reviewer_label, label_attribution:'operator_entered'};
  throw new H.HttpError(403, 'Admin access required.');
}

function principal(req) {
  if (req.admin?.via === 'jwt' && typeof req.authTokenHash === 'string')
    return digest(['jwt', req.admin.userId, req.authTokenHash]);
  if (req.admin?.via === 'secret' && typeof req.headers['x-admin-secret'] === 'string')
    return digest(['secret', req.headers['x-admin-secret']]);
  throw new H.HttpError(403, 'Admin access required.');
}

function proof(body, ids, now) {
  if (body?.ownership_confirmed !== true || body.replace_assignments !== true)
    throw new H.HttpError(400, 'Explicit ownership confirmation and replacement of the previewed assignments are required.');
  if (!Array.isArray(body.evidence) || body.evidence.length !== ids.length)
    throw new H.HttpError(400, 'Record ownership evidence for every selected location.');
  const evidence = body.evidence.map(item => {
    const venue_id = H.id(item?.venue_id, 'evidence venue_id');
    if (!METHODS.has(item?.method)) throw new H.HttpError(400, 'Select a supported ownership evidence method.');
    const reference = H.text(item.reference, 'evidence reference', 500, {required:true});
    const notes = H.text(item.notes, 'evidence notes', 2000, {required:true});
    const verified_at = H.text(item.verified_at, 'verified_at', 40, {required:true});
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(verified_at) ||
        !Number.isFinite(Date.parse(verified_at)) || new Date(verified_at).toISOString().slice(0,19) !== verified_at.slice(0,19) ||
        Date.parse(verified_at) > now)
      throw new H.HttpError(400, 'Evidence verification time must be a valid past UTC timestamp.');
    return {venue_id, method:item.method, reference, notes, verified_at:new Date(verified_at).toISOString()};
  }).sort((a,b) => a.venue_id.localeCompare(b.venue_id));
  if (JSON.stringify(evidence.map(item => item.venue_id)) !== JSON.stringify(ids))
    throw new H.HttpError(400, 'Evidence must cover each selected location exactly once.');
  return evidence;
}

function makeOwnershipReview({pool, secret, now = () => Date.now()}) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Business review signing key is unavailable');
  const signature = encoded => crypto.createHmac('sha256', secret).update('scenelink:business-review:v1\0' + encoded).digest('base64url');
  function encodePreview(value) {
    const encoded = Buffer.from(JSON.stringify(value)).toString('base64url');
    return encoded + '.' + signature(encoded);
  }
  function decodePreview(token, req, accountId) {
    try {
      if (typeof token !== 'string' || token.length > 12000 || !/^[\w-]+\.[\w-]+$/.test(token)) throw Error();
      const [encoded, supplied] = token.split('.');
      const expected = signature(encoded), a = Buffer.from(supplied), b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a,b)) throw Error();
      const value = JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
      if (value.v !== 1 || value.account_id !== accountId || value.principal !== principal(req) ||
          !Number.isSafeInteger(value.expires) || value.expires <= now() || value.expires > now() + PREVIEW_LIFETIME_MS ||
          typeof value.digest !== 'string') throw Error();
      return {...value, ...selection(value)};
    } catch (_) {
      throw fail('This ownership preview expired or belongs to another admin session. Preview it again.', 'BUSINESS_PREVIEW_INVALID');
    }
  }

  // A JWT checked before waiting for this transaction must still be an admin
  // session when it grants access. Shared-secret use remains explicitly labeled.
  async function lockAdmin(db, req) {
    if (req.admin?.via === 'secret') return;
    if (req.admin?.via !== 'jwt' || !req.user || !Number.isInteger(req.authExpires))
      throw new H.HttpError(401, 'Admin session is no longer valid.');
    const result = await db.query(`SELECT id,role,auth_version,is_active,is_suspended FROM users WHERE id=$1 FOR UPDATE`, [req.admin.userId]);
    const row = result.rows[0];
    if (!row || row.role !== 'admin' || row.is_active !== true || row.is_suspended === true ||
        row.auth_version !== req.user.auth_version || req.authExpires * 1000 <= now() ||
        (await db.query('SELECT 1 FROM auth_revocations WHERE token_hash=$1 AND expires_at>NOW()', [req.authTokenHash])).rows.length)
      throw new H.HttpError(401, 'Admin session is no longer valid.');
  }

  async function account(db, id, lock = false) {
    const result = await db.query(`SELECT ${ACCOUNT_COLUMNS} FROM business_users WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!result.rows.length) throw new H.HttpError(404, 'Business account not found.');
    return result.rows[0];
  }

  async function grants(db, id) {
    return (await db.query(`SELECT venue_id, is_primary FROM business_venues WHERE business_user_id=$1 ORDER BY venue_id`, [id])).rows;
  }

  async function locations(db, ids, lock = false) {
    if (!ids.length) return [];
    // Lock the actual location identities before the final eligibility read.
    if (lock) await db.query('SELECT id FROM venues WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
    return (await db.query(`SELECT v.id,v.name,v.address,v.city,v.state,v.is_active,v.business_status,
      v.needs_manual_review,to_jsonb(v)->>'duplicate_of' AS duplicate_of,
      (${availableVenueSQL('v')} AND ${visibleDiscoveryVenueSQL('v')}
        AND COALESCE(v.needs_manual_review,false)=false
        AND NULLIF(to_jsonb(v)->>'duplicate_of','') IS NULL) AS eligible,
      (SELECT COUNT(*)::int FROM venue_photos p WHERE p.venue_id=v.id) AS photo_count,
      (SELECT COUNT(*)::int FROM venue_promos p WHERE p.venue_id=v.id) AS promo_count
      FROM venues v WHERE v.id=ANY($1::uuid[]) ORDER BY v.id`, [ids])).rows;
  }

  async function snapshot(db, id, selected, lock = false) {
    const business_user = await account(db, id, lock);
    const assignments = await grants(db, id);
    const currentIds = [...new Set([business_user.venue_id, ...assignments.map(row => row.venue_id)].filter(Boolean))].sort();
    const allIds = [...new Set([...currentIds, ...selected.venue_ids])].sort();
    const venues = await locations(db, allIds, lock);
    const conflicts = (await db.query(`SELECT a.venue_id,u.id AS business_user_id,u.email,u.status FROM (
        SELECT venue_id,id AS business_user_id FROM business_users WHERE venue_id=ANY($1::uuid[])
        UNION SELECT venue_id,business_user_id FROM business_venues WHERE venue_id=ANY($1::uuid[])
      ) a JOIN business_users u ON u.id=a.business_user_id WHERE u.id<>$2 ORDER BY a.venue_id,u.id`, [selected.venue_ids,id])).rows;
    return {business_user, assignments, current_venue_ids:currentIds, venues, conflicts};
  }

  function blockers(state, selected) {
    const problems = [];
    if (!['active','pending','disabled'].includes(state.business_user.status)) problems.push('This account has an unsupported status.');
    if (selected.venue_ids.length > maxLocations(state.business_user.tier)) problems.push('The selected locations exceed this account’s existing location limit.');
    for (const id of selected.venue_ids) {
      const venue = state.venues.find(row => row.id === id);
      if (!venue) problems.push('Location ' + id + ' no longer exists.');
      else if (venue.eligible !== true) problems.push('Location ' + id + ' is not eligible: resolve publication, closure or duplicate review first.');
    }
    if (state.conflicts.length) problems.push('A selected location is assigned to another business account. Ownership transfers require a separate review.');
    return problems;
  }

  async function audit(db, id, operation, reviewer, reason, evidence, before, after, previewDigest = null) {
    return (await db.query(`INSERT INTO business_ownership_audit
      (business_user_id,operation,actor,reason,evidence,before_state,after_state,preview_digest)
      VALUES($1,$2,$3::jsonb,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8) RETURNING id,created_at`,
      [id,operation,JSON.stringify(reviewer),reason,JSON.stringify(evidence),JSON.stringify(before),JSON.stringify(after),previewDigest])).rows[0];
  }

  return {
    async list(query) {
      const limit = H.integer(query.limit,50,1,200);
      const rows = await pool.query(`SELECT ${ACCOUNT_COLUMNS},
        (SELECT COUNT(DISTINCT owned.venue_id)::int FROM (
          SELECT b.venue_id WHERE b.venue_id IS NOT NULL UNION SELECT v.venue_id FROM business_venues v WHERE v.business_user_id=b.id
        ) owned) AS assigned_count FROM business_users b ORDER BY created_at DESC,id DESC LIMIT $1`, [limit]);
      const count = await pool.query('SELECT COUNT(*)::int AS total FROM business_users');
      return {business_users:rows.rows,total:count.rows[0].total};
    },
    async read(req) {
      const id = H.id(req.params.id, 'business account');
      const business_user = await account(pool,id), assignments = await grants(pool,id);
      const ids = [...new Set([business_user.venue_id,...assignments.map(row => row.venue_id)].filter(Boolean))].sort();
      const venues = await locations(pool,ids);
      const history = await pool.query(`SELECT id,operation,actor,reason,evidence,before_state,after_state,created_at
        FROM business_ownership_audit WHERE business_user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20`, [id]);
      return {business_user,assignments,venues,history:history.rows,location_limit:maxLocations(business_user.tier)};
    },
    async preview(req) {
      const id = H.id(req.params.id, 'business account'), selected = selection(req.body);
      const state = await H.transaction(pool, db => snapshot(db,id,selected,true));
      const problems = blockers(state, selected), expires = now() + PREVIEW_LIFETIME_MS;
      return {state,selection:selected,blockers:problems,can_approve:problems.length === 0,
        added_venue_ids:selected.venue_ids.filter(id => !state.current_venue_ids.includes(id)),
        removed_venue_ids:state.current_venue_ids.filter(id => !selected.venue_ids.includes(id)),
        expires_at:new Date(expires).toISOString(),
        preview_token:problems.length ? null : encodePreview({v:1,account_id:id,...selected,principal:principal(req),expires,digest:digest(state)})};
    },
    async approve(req) {
      const id = H.id(req.params.id, 'business account'), selected = decodePreview(req.body?.preview_token,req,id);
      const reviewer = actor(req,req.body?.reviewer_label), reason = H.text(req.body?.reason,'reason',2000,{required:true});
      const evidence = proof(req.body,selected.venue_ids,now());
      return H.transaction(pool, async db => {
        await lockAdmin(db,req);
        // All reviewed grants serialize across accounts, including claims for
        // currently unassigned locations. Business writes lock their owner row.
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('scenelink:business-ownership-review',0))");
        const before = await snapshot(db,id,selected,true);
        if (digest(before) !== selected.digest) throw fail('The account, locations or ownership changed. Review a fresh preview before approving.');
        const problems = blockers(before,selected);
        if (problems.length) throw fail(problems.join(' '), 'BUSINESS_ASSIGNMENT_BLOCKED');
        if (selected.expires <= now()) throw fail('The ownership preview expired. Preview it again.', 'BUSINESS_PREVIEW_INVALID');
        // The admin row remains locked, but its JWT can expire while waiting
        // for the global, account or location locks above. Check again at the
        // mutation boundary; a still-valid preview does not extend the session.
        await lockAdmin(db,req);
        await db.query('DELETE FROM business_venues WHERE business_user_id=$1', [id]);
        for (const venueId of selected.venue_ids) await db.query(
          'INSERT INTO business_venues(business_user_id,venue_id,is_primary) VALUES($1,$2,$3)', [id,venueId,venueId === selected.primary_venue_id]);
        const primary = before.venues.find(row => row.id === selected.primary_venue_id);
        const updated = (await db.query(`UPDATE business_users SET venue_id=$2,venue_name=$3,status='active',
          auth_version=auth_version+1,reset_token=NULL,reset_token_expires=NULL WHERE id=$1 RETURNING ${ACCOUNT_COLUMNS}`,
          [id,primary.id,primary.name])).rows[0];
        const after = {business_user:updated,assignments:await grants(db,id)};
        const receipt = await audit(db,id,'approve',reviewer,reason,evidence,before,after,selected.digest);
        return {ok:true,business_user:updated,assignments:after.assignments,audit:receipt,sessions_invalidated:true};
      });
    },
    async setStatus(req) {
      const id = H.id(req.params.id, 'business account'), body = req.body || {};
      if (body.status === 'active') throw fail('Review and approve the exact location assignments before activating this account.', 'BUSINESS_ACTIVATION_REQUIRES_REVIEW');
      if (!['pending','disabled'].includes(body.status)) throw new H.HttpError(400, 'status must be pending or disabled.');
      if (!Number.isInteger(body.expected_auth_version) || body.expected_auth_version < 0) throw new H.HttpError(400, 'Provide the current account version.');
      const reviewer = actor(req,body.reviewer_label), reason = H.text(body.reason,'reason',2000,{required:true});
      return H.transaction(pool, async db => {
        await lockAdmin(db,req);
        const business_user = await account(db,id,true), assignments = await grants(db,id);
        if (business_user.auth_version !== body.expected_auth_version) throw fail('The account changed. Reload before changing its status.');
        await lockAdmin(db,req);
        if (business_user.status === body.status) return {ok:true,business_user,changed:false,sessions_invalidated:false};
        const updated = (await db.query(`UPDATE business_users SET status=$2,auth_version=auth_version+1,
          reset_token=NULL,reset_token_expires=NULL WHERE id=$1 RETURNING ${ACCOUNT_COLUMNS}`, [id,body.status])).rows[0];
        const receipt = await audit(db,id,'status',reviewer,reason,[],{business_user,assignments},{business_user:updated,assignments});
        return {ok:true,business_user:updated,audit:receipt,changed:true,sessions_invalidated:true};
      });
    }
  };
}

module.exports = {makeOwnershipReview};
