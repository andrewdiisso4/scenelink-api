'use strict';

const H = require('../launch/shared');
const Achievements = require('../launch/achievements');
const Rules = require('./rules');

function occurred(at) {
  const when = at instanceof Date ? at : new Date(at || Date.now());
  if (Number.isNaN(when.getTime())) throw new H.HttpError(400, 'Invalid activity time');
  return when;
}

function photoCount(value) {
  if (Array.isArray(value)) return value.filter(Boolean).length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  return 0;
}

async function isEligible(db, userId) {
  const row = await db.query(`SELECT u.id,
      (u.is_active IS TRUE AND COALESCE(u.is_suspended, false) = false
        AND NOT ${H.fixtureAccountSQL('u')}
        AND u.email_verified_at IS NOT NULL
        AND lower(u.verified_email) = lower(u.email)) AS eligible
    FROM users u WHERE u.id = $1`, [userId]);
  return !!(row.rows[0] && row.rows[0].eligible);
}

async function ensureAccount(db, userId) {
  await db.query('INSERT INTO loyalty_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
}

async function lockAccount(db, userId) {
  await ensureAccount(db, userId);
  await db.query('SELECT user_id FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE', [userId]);
}

async function usage(db, userId, at) {
  const bounds = Rules.utcBounds(at);
  const row = await db.query(`SELECT
      COALESCE(SUM(balance_delta) FILTER (WHERE occurred >= $2 AND occurred < $3), 0)::int AS daily,
      COALESCE(SUM(balance_delta) FILTER (WHERE occurred >= $4 AND occurred < $5), 0)::int AS weekly
    FROM (
      SELECT balance_delta, COALESCE((meta->>'occurred_at')::timestamptz, created_at) AS occurred
      FROM loyalty_point_ledger
      WHERE user_id = $1 AND balance_delta > 0
    ) activity`, [userId, bounds.dayStart.toISOString(), bounds.dayEnd.toISOString(), bounds.weekStart.toISOString(), bounds.weekEnd.toISOString()]);
  return {
    daily: row.rows[0].daily,
    weekly: row.rows[0].weekly,
    bounds,
  };
}

function capView(used) {
  return {
    daily: { limit: Rules.CAPS.daily, used: used.daily, remaining: Math.max(0, Rules.CAPS.daily - used.daily) },
    weekly: { limit: Rules.CAPS.weekly, used: used.weekly, remaining: Math.max(0, Rules.CAPS.weekly - used.weekly) },
  };
}

async function postEntry(db, spec) {
  const result = await db.query(
    `SELECT * FROM loyalty_post_entry($1::uuid, $2::text, $3::text, $4::int, $5::int, $6::text, $7::text, $8::jsonb, $9::bigint)`,
    [
      spec.userId,
      spec.idempotencyKey,
      spec.eventType,
      spec.balanceDelta,
      spec.lifetimeDelta,
      spec.refType || null,
      spec.refId == null ? null : String(spec.refId),
      JSON.stringify(spec.meta || {}),
      spec.reversesEntryId == null ? null : spec.reversesEntryId,
    ]
  );
  const row = result.rows[0] || null;
  if (row && row.loyalty_post_entry && typeof row.loyalty_post_entry === 'object') return row.loyalty_post_entry;
  return row;
}

async function postCapped(db, spec) {
  const at = occurred(spec.occurredAt);
  const existing = await db.query(
    'SELECT * FROM loyalty_point_ledger WHERE user_id = $1 AND idempotency_key = $2',
    [spec.userId, spec.idempotencyKey]
  );
  if (existing.rows.length) return { awarded: true, replayed: true, entry: existing.rows[0] };
  const account = await db.query('SELECT frozen FROM loyalty_accounts WHERE user_id = $1', [spec.userId]);
  if (account.rows[0] && account.rows[0].frozen) return { awarded: false, reason: 'frozen' };
  const used = await usage(db, spec.userId, at);
  const block = Rules.capBlock(used.daily, used.weekly, spec.points);
  if (block) return { awarded: false, reason: block, caps: capView(used) };
  const entry = await postEntry(db, {
    userId: spec.userId,
    idempotencyKey: spec.idempotencyKey,
    eventType: spec.eventType,
    balanceDelta: spec.points,
    lifetimeDelta: spec.points,
    refType: spec.refType,
    refId: spec.refId,
    meta: Object.assign({}, spec.meta, { rules_version: Rules.VERSION, occurred_at: at.toISOString() }),
  });
  return { awarded: true, replayed: false, entry };
}

async function loadCounts(db, userId) {
  const counts = { saved_venues: 0, friends: 0, shared_posts: 0, collaborative_plans: 0, checkins: 0, quality_reviews: 0, photo_reviews: 0, neighborhoods: 0, weekend_days: 0 };
  try {
    const summary = await Achievements.summary(db, userId);
    if (summary && summary.counts) Object.assign(counts, summary.counts);
  } catch (err) {
    console.error('[loyalty] legacy counts', err && err.message);
  }
  const extra = await db.query(`SELECT
      (SELECT count(*)::int FROM checkins c WHERE c.user_id = $1) AS checkins,
      (SELECT count(*)::int FROM reviews r WHERE r.user_id = $1 AND char_length(btrim(COALESCE(r.content, ''))) >= $2) AS quality_reviews,
      (SELECT count(*)::int FROM reviews r WHERE r.user_id = $1
        AND char_length(btrim(COALESCE(r.content, ''))) >= $2
        AND jsonb_typeof(COALESCE(to_jsonb(r)->'photo_urls', '[]'::jsonb)) = 'array'
        AND jsonb_array_length(COALESCE(to_jsonb(r)->'photo_urls', '[]'::jsonb)) > 0) AS photo_reviews,
      (SELECT count(DISTINCT COALESCE(NULLIF(to_jsonb(v)->>'neighborhood_slug', ''), NULLIF(lower(btrim(COALESCE(to_jsonb(v)->>'neighborhood', ''))), '')))::int
        FROM checkins c JOIN venues v ON v.id = c.venue_id
        WHERE c.user_id = $1
          AND COALESCE(NULLIF(to_jsonb(v)->>'neighborhood_slug', ''), NULLIF(lower(btrim(COALESCE(to_jsonb(v)->>'neighborhood', ''))), '')) IS NOT NULL) AS neighborhoods,
      (SELECT count(DISTINCT ((c.created_at AT TIME ZONE 'America/New_York')::date))::int
        FROM checkins c
        WHERE c.user_id = $1 AND EXTRACT(DOW FROM c.created_at AT TIME ZONE 'America/New_York') IN (0, 6)) AS weekend_days`,
    [userId, Rules.REVIEW.minContentLength]);
  return Object.assign(counts, extra.rows[0]);
}

async function syncAchievements(db, userId, at) {
  const counts = await loadCounts(db, userId);
  const catalog = await db.query('SELECT * FROM loyalty_achievements ORDER BY sort_order, key');
  for (const ach of catalog.rows) {
    const progress = Math.max(0, Number(counts[ach.metric] || 0));
    await db.query(`INSERT INTO user_achievements (user_id, achievement_key, progress)
      VALUES ($1, $2, $3)
      ON CONFLICT (user_id, achievement_key) DO UPDATE
        SET progress = EXCLUDED.progress, updated_at = now()
      WHERE user_achievements.unlocked_at IS NULL`, [userId, ach.key, progress]);
    const row = await db.query(
      'SELECT unlocked_at FROM user_achievements WHERE user_id = $1 AND achievement_key = $2 FOR UPDATE',
      [userId, ach.key]
    );
    if (!row.rows.length || row.rows[0].unlocked_at) continue;
    if (progress < Number(ach.threshold)) continue;
    const bonus = Number(ach.bonus_points) || 0;
    let bonusId = null;
    if (bonus > 0) {
      const posted = await postCapped(db, {
        userId,
        points: bonus,
        occurredAt: at,
        eventType: Rules.eventTypeForAchievement(ach.key),
        idempotencyKey: `achievement:${userId}:${ach.key}`,
        refType: 'achievement',
        refId: ach.key,
        meta: { achievement: ach.key },
      });
      if (!posted.awarded) continue;
      bonusId = posted.entry.id;
    }
    await db.query(`UPDATE user_achievements
      SET unlocked_at = COALESCE(unlocked_at, now()),
          bonus_entry_id = COALESCE(bonus_entry_id, $3),
          progress = $4,
          updated_at = now()
      WHERE user_id = $1 AND achievement_key = $2 AND unlocked_at IS NULL`,
      [userId, ach.key, bonusId, progress]);
  }
}

async function readSnapshot(db, userId, at) {
  await ensureAccount(db, userId);
  const account = await db.query(`SELECT a.balance, a.lifetime_points, a.tier, a.tier_since, a.frozen, a.entry_count,
      t.rank, t.display_name, t.min_lifetime, t.perks
    FROM loyalty_accounts a JOIN loyalty_tiers t ON t.key = a.tier
    WHERE a.user_id = $1`, [userId]);
  const row = account.rows[0];
  const tiers = await db.query('SELECT key, rank, display_name, min_lifetime FROM loyalty_tiers ORDER BY rank');
  const current = tiers.rows.find(tier => tier.key === row.tier) || tiers.rows[0];
  const next = tiers.rows.find(tier => Number(tier.rank) === Number(current.rank) + 1) || null;
  const lifetime = Number(row.lifetime_points) || 0;
  const progress = next
    ? { current: Math.max(0, Math.min(Number(next.min_lifetime) - Number(current.min_lifetime), lifetime - Number(current.min_lifetime))), span: Number(next.min_lifetime) - Number(current.min_lifetime) }
    : { current: 1, span: 1 };
  progress.ratio = progress.span === 0 ? 1 : progress.current / progress.span;
  const counts = await loadCounts(db, userId);
  const catalog = await db.query('SELECT * FROM loyalty_achievements ORDER BY sort_order, key');
  const saved = await db.query('SELECT achievement_key, unlocked_at, progress FROM user_achievements WHERE user_id = $1', [userId]);
  const unlocked = new Map(saved.rows.map(item => [item.achievement_key, item]));
  const earned = [], inProgress = [], locked = [];
  for (const ach of catalog.rows) {
    const stored = unlocked.get(ach.key);
    const live = Math.max(0, Number(counts[ach.metric] || 0));
    const threshold = Number(ach.threshold);
    const item = {
      key: ach.key,
      title: ach.title,
      description: ach.description,
      metric: ach.metric,
      threshold,
      progress: stored && stored.unlocked_at ? threshold : Math.min(threshold, live),
      bonus_points: Number(ach.bonus_points) || 0,
      legacy_badge_id: ach.legacy_badge_id,
      unlocked_at: stored && stored.unlocked_at ? stored.unlocked_at : null,
    };
    if (item.unlocked_at) earned.push(item);
    else if (item.progress > 0) inProgress.push(item);
    else locked.push(item);
  }
  const entries = await db.query(`SELECT id::text AS id, event_type, balance_delta, lifetime_delta, balance_after, lifetime_after,
      ref_type, ref_id, created_at
    FROM loyalty_point_ledger WHERE user_id = $1 ORDER BY id DESC LIMIT 8`, [userId]);
  const used = await usage(db, userId, at);
  return {
    source: 'loyalty_account',
    rules_version: Rules.VERSION,
    status_only: true,
    redeemable: false,
    monetary_value: null,
    balance: Number(row.balance) || 0,
    lifetime_points: lifetime,
    frozen: row.frozen === true,
    tier: {
      key: current.key,
      rank: Number(current.rank),
      display_name: current.display_name,
      min_lifetime: Number(current.min_lifetime),
      since: row.tier_since,
    },
    next_tier: next ? {
      key: next.key,
      rank: Number(next.rank),
      display_name: next.display_name,
      min_lifetime: Number(next.min_lifetime),
      points_remaining: Math.max(0, Number(next.min_lifetime) - lifetime),
    } : null,
    progress,
    caps: capView(used),
    achievements: { earned, in_progress: inProgress, locked },
    entries: entries.rows.map(entry => ({
      id: entry.id,
      event_type: entry.event_type,
      balance_delta: Number(entry.balance_delta),
      lifetime_delta: Number(entry.lifetime_delta),
      balance_after: Number(entry.balance_after),
      lifetime_after: Number(entry.lifetime_after),
      ref_type: entry.ref_type,
      ref_id: entry.ref_id,
      created_at: entry.created_at,
    })),
  };
}

async function snapshot(pool, userId) {
  const at = new Date();
  return H.transaction(pool, async db => {
    await lockAccount(db, userId);
    if (await isEligible(db, userId)) await syncAchievements(db, userId, at);
    return readSnapshot(db, userId, at);
  });
}

async function awardCheckin(db, userId, checkin, at) {
  const venueId = String(checkin.venue_id);
  const replay = await db.query(
    'SELECT * FROM loyalty_point_ledger WHERE user_id = $1 AND idempotency_key = $2',
    [userId, `checkin:${checkin.id}`]
  );
  if (replay.rows.length) return { awarded: true, replayed: true, entry: replay.rows[0] };
  const bounds = Rules.utcBounds(at);
  const cooldownStart = new Date(at.getTime() - Rules.CHECKIN.venueCooldownDays * 86400000);
  const recent = await db.query(`SELECT 1 FROM loyalty_point_ledger
    WHERE user_id = $1 AND event_type = 'checkin' AND meta->>'venue_id' = $2
      AND COALESCE((meta->>'occurred_at')::timestamptz, created_at) > $3
    LIMIT 1`, [userId, venueId, cooldownStart.toISOString()]);
  if (recent.rows.length) return { awarded: false, reason: 'venue_cooldown' };
  const today = await db.query(`SELECT count(*)::int AS n FROM loyalty_point_ledger
    WHERE user_id = $1 AND event_type = 'checkin'
      AND COALESCE((meta->>'occurred_at')::timestamptz, created_at) >= $2
      AND COALESCE((meta->>'occurred_at')::timestamptz, created_at) < $3`,
    [userId, bounds.dayStart.toISOString(), bounds.dayEnd.toISOString()]);
  if (today.rows[0].n >= Rules.CHECKIN.maxPerDay) return { awarded: false, reason: 'daily_checkin_limit' };
  return postCapped(db, {
    userId,
    points: Rules.CHECKIN.points,
    occurredAt: at,
    eventType: 'checkin',
    idempotencyKey: `checkin:${checkin.id}`,
    refType: 'checkin',
    refId: checkin.id,
    meta: { venue_id: venueId },
  });
}

async function awardNeighborhood(db, userId, checkin, at) {
  const venue = await db.query('SELECT to_jsonb(v) AS venue FROM venues v WHERE id = $1', [checkin.venue_id]);
  const row = (venue.rows[0] && venue.rows[0].venue) || {};
  const slug = row.neighborhood_slug || (row.neighborhood ? String(row.neighborhood).trim().toLowerCase() : '');
  if (!slug) return { awarded: false, reason: 'no_neighborhood' };
  const prior = await db.query(`SELECT 1
    FROM checkins c JOIN venues v ON v.id = c.venue_id
    WHERE c.user_id = $1 AND c.id <> $2
      AND COALESCE(NULLIF(to_jsonb(v)->>'neighborhood_slug', ''), NULLIF(lower(btrim(COALESCE(to_jsonb(v)->>'neighborhood', ''))), '')) = $3
    LIMIT 1`, [userId, checkin.id, slug]);
  if (prior.rows.length) return { awarded: false, reason: 'neighborhood_already_visited' };
  return postCapped(db, {
    userId,
    points: Rules.NEIGHBORHOOD.points,
    occurredAt: at,
    eventType: 'neighborhood',
    idempotencyKey: `neighborhood:${userId}:${slug}`,
    refType: 'neighborhood',
    refId: slug,
    meta: { venue_id: String(checkin.venue_id), neighborhood: slug },
  });
}

async function withActivity(pool, userId, work) {
  try {
    return await H.transaction(pool, async db => {
      if (!(await isEligible(db, userId))) return { awarded: false, reason: 'ineligible' };
      await lockAccount(db, userId);
      return work(db);
    });
  } catch (err) {
    console.error('[loyalty]', err && err.message);
    return { awarded: false, reason: 'loyalty_unavailable' };
  }
}

async function afterCheckin(pool, userId, checkin, opts = {}) {
  if (!checkin || !checkin.id || !checkin.venue_id) return { awarded: false, reason: 'invalid_checkin' };
  const at = occurred(opts.now || new Date());
  return withActivity(pool, userId, async db => {
    const checkinAward = await awardCheckin(db, userId, checkin, at);
    const neighborhoodAward = await awardNeighborhood(db, userId, checkin, at);
    await syncAchievements(db, userId, at);
    return { awarded: !!(checkinAward.awarded || neighborhoodAward.awarded), checkin: checkinAward, neighborhood: neighborhoodAward };
  });
}

async function afterReview(pool, userId, review, opts = {}) {
  if (!review || !review.venue_id) return { awarded: false, reason: 'invalid_review' };
  const at = occurred(opts.now || new Date());
  const points = Rules.reviewAward(review.content, photoCount(review.photo_urls));
  return withActivity(pool, userId, async db => {
    let reviewAwardResult = { awarded: false, reason: 'not_quality' };
    if (points) {
      reviewAwardResult = await postCapped(db, {
        userId,
        points,
        occurredAt: at,
        eventType: 'review',
        idempotencyKey: `review:${userId}:${review.venue_id}`,
        refType: 'review',
        refId: review.id || review.venue_id,
        meta: { venue_id: String(review.venue_id), photo: photoCount(review.photo_urls) > 0 },
      });
    }
    await syncAchievements(db, userId, at);
    return Object.assign({ review: reviewAwardResult }, reviewAwardResult.awarded ? { awarded: true } : { awarded: false, reason: reviewAwardResult.reason || 'not_quality' });
  });
}

async function afterSave(pool, userId, opts = {}) {
  const at = occurred(opts.now || new Date());
  return withActivity(pool, userId, async db => {
    await syncAchievements(db, userId, at);
    return { awarded: true, reason: 'synced' };
  });
}

async function afterFriendshipAccepted(pool, userA, userB, friendshipId, opts = {}) {
  const at = occurred(opts.now || new Date());
  const results = [];
  for (const userId of [userA, userB]) {
    results.push(await withActivity(pool, userId, async db => {
      await syncAchievements(db, userId, at);
      return { awarded: true, reason: 'synced', user_id: userId, friendship_id: friendshipId };
    }));
  }
  return results;
}

async function awardActivity(pool, userId, spec) {
  const at = occurred(spec.occurredAt || new Date());
  return withActivity(pool, userId, db => postCapped(db, {
    userId,
    points: spec.points,
    occurredAt: at,
    eventType: spec.eventType || 'activity',
    idempotencyKey: spec.idempotencyKey,
    refType: spec.refType || null,
    refId: spec.refId || null,
    meta: spec.meta || {},
  }));
}

module.exports = {
  snapshot, afterCheckin, afterReview, afterSave, afterFriendshipAccepted, awardActivity,
};
