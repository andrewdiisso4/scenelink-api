'use strict';

/** Venue team permission matrix. Enforced on the server for every business route. */
const ROLES = Object.freeze(['owner', 'manager', 'staff']);

const MATRIX = Object.freeze({
  owner: Object.freeze([
    'listing.read', 'listing.write',
    'photos.read', 'photos.write',
    'events.read', 'events.write',
    'promotions.read', 'promotions.write',
    'reviews.read', 'reviews.write',
    'analytics.read',
    'team.manage',
    'billing.manage',
    'venues.add',
    'claim.transfer',
  ]),
  manager: Object.freeze([
    'listing.read', 'listing.write',
    'photos.read', 'photos.write',
    'events.read', 'events.write',
    'promotions.read', 'promotions.write',
    'reviews.read', 'reviews.write',
    'analytics.read',
  ]),
  staff: Object.freeze([
    'listing.read',
    'photos.read',
    'events.read', 'events.write',
    'promotions.read',
    'reviews.read', 'reviews.write',
    'analytics.read',
  ]),
});

function permissionsFor(role) {
  return MATRIX[role] ? [...MATRIX[role]] : [];
}

function can(role, permission) {
  return Boolean(MATRIX[role] && MATRIX[role].includes(permission));
}

function assertRole(role) {
  if (!ROLES.includes(role)) {
    const error = new Error('Role must be owner, manager, or staff');
    error.status = 400;
    throw error;
  }
  return role;
}

module.exports = {ROLES, MATRIX, permissionsFor, can, assertRole};
