'use strict';

// Versioned activity rules. Tier follows lifetime points, never the spendable balance.
const VERSION = 1;

const TIERS = Object.freeze([
  Object.freeze({ key: 'newcomer', rank: 1, display_name: 'Newcomer', min_lifetime: 0 }),
  Object.freeze({ key: 'regular', rank: 2, display_name: 'Regular', min_lifetime: 250 }),
  Object.freeze({ key: 'insider', rank: 3, display_name: 'Insider', min_lifetime: 1000 }),
  Object.freeze({ key: 'explorer', rank: 4, display_name: 'Explorer', min_lifetime: 3000 }),
  Object.freeze({ key: 'icon', rank: 5, display_name: 'Icon', min_lifetime: 10000 }),
]);

const CAPS = Object.freeze({ daily: 120, weekly: 500 });

const CHECKIN = Object.freeze({ points: 10, venueCooldownDays: 7, maxPerDay: 3 });
const NEIGHBORHOOD = Object.freeze({ points: 10 });
const REVIEW = Object.freeze({ points: 30, photoBonus: 15, minContentLength: 20 });

const SAVE_MILESTONES = Object.freeze([
  Object.freeze({ key: 'first_save', count: 1, points: 10 }),
  Object.freeze({ key: 'five_saves', count: 5, points: 25 }),
]);

const FRIEND_MILESTONES = Object.freeze([
  Object.freeze({ key: 'first_friend', count: 1, points: 15 }),
  Object.freeze({ key: 'five_friends', count: 5, points: 40 }),
]);

function tierFor(lifetime) {
  const value = Math.max(0, Number(lifetime) || 0);
  let current = TIERS[0];
  for (const tier of TIERS) {
    if (value >= tier.min_lifetime && tier.rank >= current.rank) current = tier;
  }
  return current;
}

function nextTier(key) {
  const current = TIERS.find(tier => tier.key === key) || TIERS[0];
  return TIERS.find(tier => tier.rank === current.rank + 1) || null;
}

function progressFor(lifetime, tierKey) {
  const tier = TIERS.find(item => item.key === tierKey) || tierFor(lifetime);
  const next = nextTier(tier.key);
  if (!next) return { current: 1, span: 1, ratio: 1 };
  const span = Math.max(1, next.min_lifetime - tier.min_lifetime);
  const current = Math.max(0, Math.min(span, Math.max(0, Number(lifetime) || 0) - tier.min_lifetime));
  return { current, span, ratio: current / span };
}

function reviewAward(content, photoCount) {
  const text = String(content || '').trim();
  if (text.length < REVIEW.minContentLength) return null;
  const photos = Math.max(0, Number(photoCount) || 0);
  return REVIEW.points + (photos > 0 ? REVIEW.photoBonus : 0);
}

function capBlock(dailyUsed, weeklyUsed, points) {
  const amount = Number(points) || 0;
  if (amount <= 0) return null;
  if (Number(dailyUsed) + amount > CAPS.daily) return 'daily_cap';
  if (Number(weeklyUsed) + amount > CAPS.weekly) return 'weekly_cap';
  return null;
}

function utcBounds(at) {
  const when = at instanceof Date ? at : new Date(at);
  const dayStart = new Date(Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate()));
  const dayEnd = new Date(dayStart.getTime() + 86400000);
  const mondayOffset = (dayStart.getUTCDay() + 6) % 7;
  const weekStart = new Date(dayStart.getTime() - mondayOffset * 86400000);
  const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);
  return { dayStart, dayEnd, weekStart, weekEnd };
}

function eventTypeForAchievement(key) {
  if (key === 'first_save' || key === 'five_saves') return 'save_milestone';
  if (key === 'first_friend' || key === 'five_friends') return 'friend_milestone';
  return 'achievement_bonus';
}

module.exports = {
  VERSION, TIERS, CAPS, CHECKIN, NEIGHBORHOOD, REVIEW,
  SAVE_MILESTONES, FRIEND_MILESTONES,
  tierFor, nextTier, progressFor, reviewAward, capBlock, utcBounds, eventTypeForAchievement,
};
