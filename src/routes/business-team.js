'use strict';

const express = require('express');
const pool = require('../config/database');
const H = require('../launch/shared');
const {requireAuth} = require('../middleware/auth');
const operatorAuth = require('../business/operator-auth');
const team = require('../business/team');
const mailer = require('../services/mailer');

const router = express.Router();

function appBase() {
  return String(process.env.APP_BASE_URL || 'https://scenelink.app').replace(/\/$/, '');
}

function inviteEmail({venueNames, role, acceptUrl}) {
  const venues = venueNames.join(', ');
  return {
    subject: 'You are invited to a SceneLink venue team',
    html: `<div style="font-family:sans-serif;max-width:520px;padding:24px;background:#0d0d0d;color:#fff;border-radius:12px">
      <h2 style="color:#D4AF37;margin:0 0 12px">Join the venue team</h2>
      <p style="color:#ccc;line-height:1.6">You were invited as <strong>${role}</strong> for ${venues} on SceneLink.</p>
      <p style="color:#ccc;line-height:1.6">This link expires in 7 days and can be used once. Sign in with this email address to accept.</p>
      <p><a href="${acceptUrl}" style="color:#D4AF37">Accept the invite</a></p>
    </div>`,
    text: `You were invited as ${role} for ${venues} on SceneLink. Accept: ${acceptUrl}`,
  };
}

router.get('/team/invites/preview', H.noStore, H.wrap(async (req, res) => {
  const token = H.text(req.query.token, 'token', 64, {required: true});
  res.json(await team.previewInvite(pool, token));
}));

router.post('/team/invites/accept', requireAuth, H.noStore, H.wrap(async (req, res) => {
  const token = H.text(req.body && req.body.token, 'token', 64, {required: true});
  const result = await H.transaction(pool, db => team.acceptInvite(db, {token, user: req.user}));
  res.json(result);
}));

router.get('/team', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const venueId = H.id(req.query.venue_id, 'venue_id');
  await team.requireVenuePermission(pool, req.operator, venueId, 'team.manage');
  const payload = await team.listTeam(pool, venueId);
  res.json({venue_id: venueId, ...payload, permissions: team.permissionsFor('owner')});
}));

router.post('/team/invites', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const body = req.body || {};
  const created = await H.transaction(pool, db => team.createInvite(db, {
    operator: req.operator,
    email: body.email,
    role: body.role,
    venueIds: body.venue_ids,
  }));
  const acceptUrl = `${appBase()}/business/invite?token=${created.token}`;
  let email_sent = false;
  if (mailer.isReady()) {
    try {
      const venues = await pool.query('SELECT name FROM venues WHERE id = ANY($1::uuid[])', [created.venue_ids]);
      const sent = await mailer.sendMail({
        to: created.invite.email,
        privateLog: true,
        ...inviteEmail({
          venueNames: venues.rows.map(row => row.name),
          role: created.invite.role,
          acceptUrl,
        }),
      });
      email_sent = sent && sent.ok === true;
    } catch (_) {
      console.error('[business/team] invite-mail-failed');
    }
  }
  res.status(201).json({
    ok: true,
    invite: created.invite,
    venue_ids: created.venue_ids,
    email_sent,
    accept_url: acceptUrl,
  });
}));

router.post('/team/invites/:id/resend', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const venueId = H.id((req.body && req.body.venue_id) || req.query.venue_id, 'venue_id');
  await team.requireVenuePermission(pool, req.operator, venueId, 'team.manage');
  const token = require('node:crypto').randomBytes(32).toString('hex');
  const updated = await pool.query(
    `UPDATE venue_team_invites i SET token_hash=$1, expires_at=NOW() + INTERVAL '7 days'
       FROM venue_team_invite_venues iv
      WHERE i.id=$2 AND iv.invite_id=i.id AND iv.venue_id=$3
        AND i.accepted_at IS NULL AND i.revoked_at IS NULL
      RETURNING i.id, i.email, i.role, i.expires_at`,
    [team.hashToken(token), H.id(req.params.id, 'invite'), venueId]
  );
  if (!updated.rows.length) throw new H.HttpError(404, 'Invite not found');
  const acceptUrl = `${appBase()}/business/invite?token=${token}`;
  let email_sent = false;
  if (mailer.isReady()) {
    try {
      const venues = await pool.query(
        `SELECT v.name FROM venue_team_invite_venues iv JOIN venues v ON v.id=iv.venue_id WHERE iv.invite_id=$1`,
        [updated.rows[0].id]
      );
      const sent = await mailer.sendMail({
        to: updated.rows[0].email,
        privateLog: true,
        ...inviteEmail({venueNames: venues.rows.map(row => row.name), role: updated.rows[0].role, acceptUrl}),
      });
      email_sent = sent && sent.ok === true;
    } catch (_) {
      console.error('[business/team] invite-resend-mail-failed');
    }
  }
  await team.audit(pool, {
    venueId, operator: req.operator, action: 'invite.resent', targetEmail: updated.rows[0].email,
    details: {invite_id: updated.rows[0].id},
  });
  res.json({ok: true, invite: updated.rows[0], email_sent, accept_url: acceptUrl});
}));

router.post('/team/invites/:id/revoke', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const venueId = H.id((req.body && req.body.venue_id) || req.query.venue_id, 'venue_id');
  const result = await H.transaction(pool, db => team.revokeInvite(db, {
    operator: req.operator, inviteId: req.params.id, venueId,
  }));
  res.json(result);
}));

router.patch('/team/members/:id', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const venueId = H.id(req.body && req.body.venue_id, 'venue_id');
  const result = await H.transaction(pool, db => team.changeRole(db, {
    operator: req.operator, memberId: req.params.id, role: req.body && req.body.role, venueId,
  }));
  res.json(result);
}));

router.delete('/team/members/:id', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const venueId = H.id(req.query.venue_id || (req.body && req.body.venue_id), 'venue_id');
  const result = await H.transaction(pool, db => team.removeMember(db, {
    operator: req.operator, memberId: req.params.id, venueId,
  }));
  res.json(result);
}));

router.post('/team/transfer', H.noStore, operatorAuth.requireOperator, operatorAuth.requireBusiness, H.wrap(async (req, res) => {
  const venueId = H.id(req.body && req.body.venue_id, 'venue_id');
  const result = await H.transaction(pool, db => team.transferClaim(db, {
    operator: req.operator, venueId, memberId: req.body && req.body.member_id,
  }));
  res.json(result);
}));

module.exports = router;
