/* SceneLink Business Portal entitlements.
 * Must stay identical to src/business/entitlements.js (plans, aliases, caps). */
(function (root) {
  'use strict';
  var PLANS = {
    free: { id: 'free', label: 'Free', venues: 1, photos: 10, paid: false },
    business: { id: 'business', label: 'Business', venues: 1, photos: 50, paid: true },
    group: { id: 'group', label: 'Hospitality Group', venues: 25, photos: 99, paid: true }
  };
  var ALIASES = {
    starter: 'free',
    free: 'free',
    pro: 'business',
    professional: 'business',
    business: 'business',
    enterprise: 'group',
    group: 'group'
  };
  function planId(tier) {
    var key = String(tier == null ? '' : tier).trim().toLowerCase();
    return ALIASES[key] || 'free';
  }
  function describe(tier) {
    var plan = PLANS[planId(tier)];
    return { id: plan.id, label: plan.label, venues: plan.venues, photos: plan.photos, paid: plan.paid };
  }
  root.SLEntitlements = {
    CLAIM_TIER: 'starter',
    planId: planId,
    describe: describe,
    label: function (tier) { return describe(tier).label; },
    venueCap: function (tier) { return describe(tier).venues; },
    photoCap: function (tier) { return describe(tier).photos; },
    catalog: function () { return ['free', 'business', 'group'].map(function (id) { return describe(id); }); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
