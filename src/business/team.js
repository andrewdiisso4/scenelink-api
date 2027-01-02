'use strict';

const crypto = require('node:crypto');
const H = require('../launch/shared');
const {can, permissionsFor, assertRole} = require('./permissions');

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function newInviteToken() {
  return crypto.randomBytes(32).toString('hex');
}

async function tablesReady(db) {
  const r = await db.query("SELECT to_regclass('venue_team_members') IS NOT NULL AS ready");
  return r.rows[0] && r.rows[0].ready === true;
}

async function ensureOwnerMemberships(db, businessUserId) {
  if (!await tablesReady(db)) return;
  await db.query(
    `INSERT INTO venue_team_members (venue_id, business_user_id, role, status)
     SELECT venue_id, id, 'owner', 'active' FROM business_users
      WHERE id=$1 AND status='active' AND venue_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM venue_team_members m
           WHERE m.venue_id=business_users.venue_id AND m.business_user_id=business_users.id AND m.status='active'
        )`,
    [businessUserId]
  );
  await db.query(
    `INSERT INTO venue_team_members (venue_id, business_user_id, role, status)
     SELECT bv.venue_id, bv.business_user_id, 'owner', 'active'
       FROM business_venues bv
       JOIN business_users b ON b.id=bv.business_user_id
      WHERE bv.business_user_id=$1 AND b.status='active' AND bv.venue_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM venue_team_members m
           WHERE m.venue_id=bv.venue_id AND m.business_user_id=bv.business_user_id AND m.status='active'
        )`,
    [businessUserId]
  );
}

async function membershipsFor(db, operator) {
  if (!await tablesReady(db)) {
    if (operator.kind !== 'business') return [];
    const legacy = await db.query(
      `SELECT venue_id, 'owner'::text AS role FROM business_users WHERE id=$1 AND venue_id IS NOT NULL
       UNION
       SELECT venue_id, 'owner'::text FROM business_venues WHERE business_user_id=$1`,
      [operator.id]
    );
    return legacy.rows;
  }
  if (operator.kind === 'business') await ensureOwnerMemberships(db, operator.id);
  const column = operator.kind === 'business' ? 'business_user_id' : 'user_id';
  const r = await db.query(
    `SELECT venue_id, role FROM venue_team_members
      WHERE ${column}=$1 AND status='active'`,
    [operator.id]
  );
  if (r.rows.length || operator.kind !== 'business') return r.rows;
  const legacy = await db.query(
    `SELECT venue_id, 'owner'::text AS role FROM business_users WHERE id=$1 AND venue_id IS NOT NULL
     UNION
     SELECT venue_id, 'owner'::text FROM business_venues WHERE business_user_id=$1`,
    [operator.id]
  );
  return legacy.rows;
}

async function membershipForVenue(db, operator, venueId) {
  const rows = await membershipsFor(db, operator);
  return rows.find(row => row.venue_id === venueId) || null;
}

async function requireVenuePermission(db, operator, venueId, permission) {
  if (!venueId) throw new H.HttpError(404, 'No linked venue');
  const membership = await membershipForVenue(db, operator, venueId);
  if (!membership) throw new H.HttpError(403, 'You do not have access to this venue');
  if (!can(membership.role, permission)) {
    throw new H.HttpError(403, 'Your team role cannot do that');
  }
  return membership;
}

async function venueAccountId(db, venueId) {
  const owner = await db.query(
    `SELECT business_user_id AS id FROM venue_team_members
      WHERE venue_id=$1 AND role='owner' AND status='active' AND business_user_id IS NOT NULL
      ORDER BY created_at ASC LIMIT 1`,
    [venueId]
  );
  if (owner.rows[0]) return owner.rows[0].id;
  const legacy = await db.query(
    `SELECT id FROM business_users WHERE venue_id=$1 AND status='active'
     UNION
     SELECT business_user_id FROM business_venues WHERE venue_id=$1
     LIMIT 1`,
    [venueId]
  );
  return legacy.rows[0] ? legacy.rows[0].id : null;
}

async function ownerCount(db, venueId) {
  const r = await db.query(
    `SELECT COUNT(*)::int AS n FROM venue_team_members
      WHERE venue_id=$1 AND role='owner' AND status='active'`,
    [venueId]
  );
  return r.rows[0].n;
}

async function audit(db, {venueId, operator, action, targetEmail, targetUserId, targetBusinessUserId, details}) {
  if (!await tablesReady(db)) return;
  await db.query(
    `INSERT INTO venue_team_audit
      (venue_id, actor_user_id, actor_business_user_id, action, target_email, target_user_id, target_business_user_id, details)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [
      venueId || null,
      operator.kind === 'user' ? operator.id : null,
      operator.kind === 'business' ? operator.id : null,
      action,
      targetEmail || null,
      targetUserId || null,
      targetBusinessUserId || null,
      JSON.stringify(details || {}),
    ]
  );
}

async function listTeam(db, venueId) {
  const members = await db.query(
    `SELECT m.id, m.venue_id, m.role, m.status, m.created_at, m.user_id, m.business_user_id,
            COALESCE(u.email, b.email) AS email,
            COALESCE(u.display_name, b.owner_name, b.venue_name) AS display_name
       FROM venue_team_members m
       LEFT JOIN users u ON u.id=m.user_id
       LEFT JOIN business_users b ON b.id=m.business_user_id
      WHERE m.venue_id=$1 AND m.status='active'
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, m.created_at`,
    [venueId]
  );
  const invites = await db.query(
    `SELECT i.id, i.email, i.role, i.expires_at, i.created_at
       FROM venue_team_invites i
       JOIN venue_team_invite_venues iv ON iv.invite_id=i.id
      WHERE iv.venue_id=$1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > NOW()
      ORDER BY i.created_at DESC`,
    [venueId]
  );
  const auditRows = await db.query(
    `SELECT id, action, target_email, details, created_at
       FROM venue_team_audit WHERE venue_id=$1
      ORDER BY created_at DESC LIMIT 40`,
    [venueId]
  );
  return {
    members: members.rows.map(row => ({
      id: row.id,
      email: row.email,
      display_name: row.display_name,
      role: row.role,
      user_id: row.user_id,
      business_user_id: row.business_user_id,
      created_at: row.created_at,
    })),
    invites: invites.rows,
    audit: auditRows.rows,
  };
}

async function createInvite(db, {operator, email, role, venueIds}) {
  assertRole(role);
  const cleanEmail = H.text(email, 'email', 254, {required: true}).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new H.HttpError(400, 'Enter a valid email');
  if (!Array.isArray(venueIds) || !venueIds.length) throw new H.HttpError(400, 'Choose at least one venue');
  const unique = [...new Set(venueIds.map(id => H.id(id, 'venue_id')))];
  for (const venueId of unique) {
    await requireVenuePermission(db, operator, venueId, 'team.manage');
  }
  const token = newInviteToken();
  const inserted = await db.query(
    `INSERT INTO venue_team_invites
      (email, role, token_hash, invited_by_user_id, invited_by_business_user_id, expires_at)
     VALUES ($1,$2,$3,$4,$5, NOW() + $6::interval)
     RETURNING id, email, role, expires_at, created_at`,
    [
      cleanEmail, role, hashToken(token),
      operator.kind === 'user' ? operator.id : null,
      operator.kind === 'business' ? operator.id : null,
      '7 days',
    ]
  );
  const invite = inserted.rows[0];
  for (const venueId of unique) {
    await db.query(
      'INSERT INTO venue_team_invite_venues (invite_id, venue_id) VALUES ($1,$2)',
      [invite.id, venueId]
    );
    await audit(db, {
      venueId, operator, action: 'invite.created', targetEmail: cleanEmail,
      details: {role, invite_id: invite.id, expires_at: invite.expires_at},
    });
  }
  return {invite, token, venue_ids: unique};
}

async function previewInvite(db, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    throw new H.HttpError(400, 'Invalid or expired invite link');
  }
  const r = await db.query(
    `SELECT i.id, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at
       FROM venue_team_invites i WHERE i.token_hash=$1`,
    [hashToken(token)]
  );
  const invite = r.rows[0];
  if (!invite || invite.revoked_at || invite.accepted_at || new Date(invite.expires_at) <= new Date()) {
    throw new H.HttpError(400, 'Invalid or expired invite link');
  }
  const venues = await db.query(
    `SELECT v.id, v.name, v.neighborhood, v.city, v.image_url, v.cover_image_url
       FROM venue_team_invite_venues iv JOIN venues v ON v.id=iv.venue_id
      WHERE iv.invite_id=$1 ORDER BY v.name`,
    [invite.id]
  );
  const inviter = await db.query(
    `SELECT COALESCE(u.display_name, b.owner_name, b.venue_name, 'A venue owner') AS name
       FROM venue_team_invites i
       LEFT JOIN users u ON u.id=i.invited_by_user_id
       LEFT JOIN business_users b ON b.id=i.invited_by_business_user_id
      WHERE i.id=$1`,
    [invite.id]
  );
  return {
    email: invite.email,
    role: invite.role,
    expires_at: invite.expires_at,
    invited_by: inviter.rows[0] ? inviter.rows[0].name : 'A venue owner',
    venues: venues.rows.map(row => ({
      id: row.id,
      name: row.name,
      neighborhood: row.neighborhood,
      city: row.city,
      image_url: row.cover_image_url || row.image_url || null,
    })),
  };
}

async function acceptInvite(db, {token, user}) {
  if (!user || !user.id || !user.email) throw new H.HttpError(401, 'Sign in to accept this invite');
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    throw new H.HttpError(400, 'Invalid or expired invite link');
  }
  const locked = await db.query(
    `SELECT * FROM venue_team_invites WHERE token_hash=$1 FOR UPDATE`,
    [hashToken(token)]
  );
  const invite = locked.rows[0];
  if (!invite || invite.revoked_at || invite.accepted_at || new Date(invite.expires_at) <= new Date()) {
    throw new H.HttpError(400, 'Invalid or expired invite link');
  }
  if (String(user.email).toLowerCase() !== String(invite.email).toLowerCase()) {
    throw new H.HttpError(403, 'Sign in with the invited email address');
  }
  const venues = await db.query(
    'SELECT venue_id FROM venue_team_invite_venues WHERE invite_id=$1',
    [invite.id]
  );
  if (!venues.rows.length) throw new H.HttpError(400, 'Invalid or expired invite link');
  for (const row of venues.rows) {
    const existing = await db.query(
      `SELECT id, role FROM venue_team_members
        WHERE venue_id=$1 AND user_id=$2 AND status='active'`,
      [row.venue_id, user.id]
    );
    if (existing.rows.length) {
      await db.query(
        `UPDATE venue_team_members SET role=$1, updated_at=NOW() WHERE id=$2`,
        [invite.role, existing.rows[0].id]
      );
    } else {
      await db.query(
        `INSERT INTO venue_team_members
          (venue_id, user_id, role, status, invited_by_user_id, invited_by_business_user_id)
         VALUES ($1,$2,$3,'active',$4,$5)`,
        [row.venue_id, user.id, invite.role, invite.invited_by_user_id, invite.invited_by_business_user_id]
      );
    }
    await audit(db, {
      venueId: row.venue_id,
      operator: {kind: 'user', id: user.id},
      action: 'invite.accepted',
      targetEmail: invite.email,
      targetUserId: user.id,
      details: {role: invite.role, invite_id: invite.id},
    });
  }
  await db.query(
    `UPDATE venue_team_invites SET accepted_at=NOW(), accepted_by_user_id=$2 WHERE id=$1`,
    [invite.id, user.id]
  );
  return {ok: true, role: invite.role, venue_ids: venues.rows.map(row => row.venue_id)};
}

async function changeRole(db, {operator, memberId, role, venueId}) {
  assertRole(role);
  await requireVenuePermission(db, operator, venueId, 'team.manage');
  const member = (await db.query(
    `SELECT * FROM venue_team_members WHERE id=$1 AND venue_id=$2 AND status='active' FOR UPDATE`,
    [H.id(memberId, 'member'), venueId]
  )).rows[0];
  if (!member) throw new H.HttpError(404, 'Team member not found');
  if (member.role === 'owner' && role !== 'owner' && await ownerCount(db, venueId) <= 1) {
    throw new H.HttpError(409, 'The last owner cannot be demoted');
  }
  await db.query(
    'UPDATE venue_team_members SET role=$1, updated_at=NOW() WHERE id=$2',
    [role, member.id]
  );
  await audit(db, {
    venueId, operator, action: 'member.role_changed',
    targetUserId: member.user_id, targetBusinessUserId: member.business_user_id,
    details: {from: member.role, to: role, member_id: member.id},
  });
  return {ok: true, id: member.id, role};
}

async function removeMember(db, {operator, memberId, venueId}) {
  await requireVenuePermission(db, operator, venueId, 'team.manage');
  const member = (await db.query(
    `SELECT * FROM venue_team_members WHERE id=$1 AND venue_id=$2 AND status='active' FOR UPDATE`,
    [H.id(memberId, 'member'), venueId]
  )).rows[0];
  if (!member) throw new H.HttpError(404, 'Team member not found');
  if (member.role === 'owner' && await ownerCount(db, venueId) <= 1) {
    throw new H.HttpError(409, 'The last owner cannot be removed');
  }
  await db.query(
    `UPDATE venue_team_members SET status='removed', removed_at=NOW(), updated_at=NOW() WHERE id=$1`,
    [member.id]
  );
  await audit(db, {
    venueId, operator, action: 'member.removed',
    targetUserId: member.user_id, targetBusinessUserId: member.business_user_id,
    details: {role: member.role, member_id: member.id},
  });
  return {ok: true, removed: member.id};
}

async function revokeInvite(db, {operator, inviteId, venueId}) {
  await requireVenuePermission(db, operator, venueId, 'team.manage');
  const invite = (await db.query(
    `SELECT i.* FROM venue_team_invites i
       JOIN venue_team_invite_venues iv ON iv.invite_id=i.id
      WHERE i.id=$1 AND iv.venue_id=$2 FOR UPDATE OF i`,
    [H.id(inviteId, 'invite'), venueId]
  )).rows[0];
  if (!invite || invite.accepted_at || invite.revoked_at) throw new H.HttpError(404, 'Invite not found');
  await db.query('UPDATE venue_team_invites SET revoked_at=NOW() WHERE id=$1', [invite.id]);
  await audit(db, {
    venueId, operator, action: 'invite.revoked', targetEmail: invite.email,
    details: {invite_id: invite.id},
  });
  return {ok: true, revoked: invite.id};
}

async function transferClaim(db, {operator, venueId, memberId}) {
  await requireVenuePermission(db, operator, venueId, 'claim.transfer');
  const member = (await db.query(
    `SELECT * FROM venue_team_members WHERE id=$1 AND venue_id=$2 AND status='active' FOR UPDATE`,
    [H.id(memberId, 'member'), venueId]
  )).rows[0];
  if (!member) throw new H.HttpError(404, 'Team member not found');
  if (member.role === 'owner') throw new H.HttpError(409, 'That person is already an owner');
  await db.query(
    `UPDATE venue_team_members SET role='owner', updated_at=NOW() WHERE id=$1`,
    [member.id]
  );
  await audit(db, {
    venueId, operator, action: 'claim.transferred',
    targetUserId: member.user_id, targetBusinessUserId: member.business_user_id,
    details: {member_id: member.id, previous_role: member.role},
  });
  return {ok: true, member_id: member.id, role: 'owner'};
}

module.exports = {
  INVITE_TTL_MS, hashToken, tablesReady, ensureOwnerMemberships, membershipsFor,
  membershipForVenue, requireVenuePermission, venueAccountId, ownerCount, audit,
  listTeam, createInvite, previewInvite, acceptInvite, changeRole, removeMember,
  revokeInvite, transferClaim, permissionsFor, can,
};
