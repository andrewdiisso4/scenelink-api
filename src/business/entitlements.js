'use strict';

// Canonical Business Portal plans. Legacy stored values stay in business_users.tier
// (no schema change). Every cap check and label goes through this module.
//
// free:     1 venue, starter gallery
// business: 1 venue plus paid features (expanded gallery, insights, featured eligibility)
// group:    hospitality groups, 25 venues

const CLAIM_TIER = 'starter';

const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    label: 'Free',
    venues: 1,
    photos: 10,
    paid: false,
  }),
  business: Object.freeze({
    id: 'business',
    label: 'Business',
    venues: 1,
    photos: 50,
    paid: true,
  }),
  group: Object.freeze({
    id: 'group',
    label: 'Hospitality Group',
    venues: 25,
    photos: 99,
    paid: true,
  }),
});

const ALIASES = Object.freeze({
  starter: 'free',
  free: 'free',
  pro: 'business',
  professional: 'business',
  business: 'business',
  enterprise: 'group',
  group: 'group',
});

function planId(tier) {
  const key = String(tier == null ? '' : tier).trim().toLowerCase();
  return ALIASES[key] || 'free';
}

function describe(tier) {
  const plan = PLANS[planId(tier)];
  return {
    id: plan.id,
    label: plan.label,
    venues: plan.venues,
    photos: plan.photos,
    paid: plan.paid,
  };
}

function label(tier) {
  return describe(tier).label;
}

function venueCap(tier) {
  return describe(tier).venues;
}

function photoCap(tier) {
  return describe(tier).photos;
}

function catalog() {
  return ['free', 'business', 'group'].map(id => describe(id));
}

module.exports = {
  CLAIM_TIER,
  ALIASES,
  PLANS,
  planId,
  describe,
  label,
  venueCap,
  photoCap,
  catalog,
};
