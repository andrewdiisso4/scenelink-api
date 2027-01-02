'use strict';

const auth = require('../middleware/auth');
const pool = require('../config/database');
const team = require('./team');
const {permissionsFor} = require('./permissions');

function authenticate(req, res, next) {
  if (typeof auth.requireBusinessOrUserAuth === 'function') return auth.requireBusinessOrUserAuth(req, res, next);
  return auth.requireBusinessAuth(req, res, next);
}

function requireOperator(req, res, next) {
  return authenticate(req, res, async err => {
    if (err) return next(err);
    if (!req.user) return res.status(401).json({error: 'Authentication required'});
    try {
      if (req.user.role === 'business') {
        await team.ensureOwnerMemberships(pool, req.user.id);
        const memberships = await team.membershipsFor(pool, {kind: 'business', id: req.user.id});
        req.operator = {
          kind: 'business',
          id: req.user.id,
          email: req.user.email,
          accountId: req.user.id,
          memberships,
        };
        return next();
      }
      const memberships = await team.membershipsFor(pool, {kind: 'user', id: req.user.id});
      // A normal SceneLink session is not a business session unless the person
      // has an active team membership. Keep the previous 401 contract for others.
      if (!memberships.length) return res.status(401).json({error: 'Business account required'});
      req.operator = {
        kind: 'user',
        id: req.user.id,
        email: req.user.email,
        accountId: await team.venueAccountId(pool, memberships[0].venue_id),
        memberships,
      };
      req.user = {...req.user, role: 'team', team: true};
      return next();
    } catch (failure) {
      return next(failure);
    }
  });
}

function requireBusiness(req, res, next) {
  if (!req.user) return res.status(401).json({error: 'Authentication required'});
  if (!req.operator) return res.status(403).json({error: 'Business account required'});
  next();
}

function accountId(req) {
  return (req.operator && req.operator.accountId) || (req.user && req.user.role === 'business' ? req.user.id : null);
}

async function attachVenueAccess(req, venueId, permission) {
  const membership = await team.requireVenuePermission(pool, req.operator, venueId, permission);
  req.membership = membership;
  req.permissions = permissionsFor(membership.role);
  if (!req.operator.accountId && venueId) {
    req.operator.accountId = await team.venueAccountId(pool, venueId);
  }
  return membership;
}

module.exports = {
  requireOperator,
  requireBusiness,
  accountId,
  attachVenueAccess,
};
