'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
process.env.NODE_ENV = 'test';
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const posts = require('../src/launch/posts');
const Achievements = require('../src/launch/achievements');
const Rules = require('../src/loyalty/rules');
const loyalty = require('../src/loyalty/service');
const loyaltyRoute = require('../src/routes/loyalty');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations/034_loyalty_core.sql'), 'utf8');

test('stored Explorer loyalty tier renames to Scout without touching balances', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE loyalty_tiers (key text PRIMARY KEY, rank integer NOT NULL UNIQUE, display_name text NOT NULL, min_lifetime integer NOT NULL, requirements jsonb NOT NULL DEFAULT '{}', perks jsonb NOT NULL DEFAULT '[]');
      CREATE TABLE loyalty_accounts (user_id uuid PRIMARY KEY REFERENCES users(id), balance integer NOT NULL DEFAULT 40, lifetime_points integer NOT NULL DEFAULT 3000, tier text NOT NULL REFERENCES loyalty_tiers(key));
      CREATE TABLE launch_schema_versions (version text PRIMARY KEY);`);
    const user = randomUUID();
    await db.query('INSERT INTO users(id) VALUES($1)', [user]);
    await db.query("INSERT INTO loyalty_tiers(key,rank,display_name,min_lifetime) VALUES('explorer',4,'Explorer',3000)");
    await db.query('INSERT INTO loyalty_accounts(user_id,tier) VALUES($1,$2)', [user, 'explorer']);
    const sql = fs.readFileSync(path.join(root, 'migrations/043_loyalty_tier_scout.sql'), 'utf8');
    await db.exec(sql);
    await db.exec(sql);
    assert.equal((await db.query('SELECT tier, balance, lifetime_points FROM loyalty_accounts WHERE user_id=$1', [user])).rows[0].tier, 'scout');
    assert.equal((await db.query('SELECT balance FROM loyalty_accounts WHERE user_id=$1', [user])).rows[0].balance, 40);
    assert.equal((await db.query("SELECT display_name FROM loyalty_tiers WHERE key='scout'")).rows[0].display_name, 'Scout');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM loyalty_tiers WHERE key='explorer'")).rows[0].n, 0);
  } finally { await db.close(); }
});

test('loyalty rules keep the published tier ladder and activity caps', () => {
  assert.deepEqual(Rules.TIERS.map(tier => [tier.key, tier.min_lifetime]), [
    ['newcomer', 0], ['regular', 250], ['insider', 1000], ['scout', 3000], ['icon', 10000],
  ]);
  assert.equal(Rules.tierFor(249).key, 'newcomer');
  assert.equal(Rules.tierFor(250).key, 'regular');
  assert.equal(Rules.tierFor(9999).key, 'scout');
  assert.equal(Rules.tierFor(10000).key, 'icon');
  assert.equal(Rules.nextTier('icon'), null);
  assert.equal(Rules.progressFor(0, 'newcomer').span, 250);
  assert.equal(Rules.CHECKIN.points, 10);
  assert.equal(Rules.CHECKIN.venueCooldownDays, 7);
  assert.equal(Rules.CHECKIN.maxPerDay, 3);
  assert.equal(Rules.NEIGHBORHOOD.points, 10);
  assert.equal(Rules.reviewAward('too short', 1), null);
  assert.equal(Rules.reviewAward('A thoughtful note about the room.', 0), 30);
  assert.equal(Rules.reviewAward('A thoughtful note about the room.', 2), 45);
  assert.equal(Rules.capBlock(100, 0, 30), 'daily_cap');
  assert.equal(Rules.capBlock(0, 490, 20), 'weekly_cap');
  assert.equal(Rules.capBlock(0, 0, 10), null);
  assert.deepEqual(Achievements.BADGES.map(badge => badge.id), [
    'first_save', 'five_saves', 'first_friend', 'five_friends', 'first_shared_post', 'first_collaborative_plan',
  ]);
  assert.equal(Achievements.fromCounts({ saved_venues: 0, friends: 0, shared_posts: 0, collaborative_plans: 0 }).points, null);
  const server = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  assert.match(server, /034_/);
  assert.match(server, /\/api\/loyalty/);
  assert.match(fs.readFileSync(path.join(root, 'qa/legacy-message-upgrade.mjs'), 'utf8'), /034_loyalty_core\.sql/);
});

test('loyalty ledger, caps, achievements, and profile snapshot', async t => {
  const db = new PGlite();
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await db.close();
  });
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY, email text, username text UNIQUE, display_name text,
      is_active boolean NOT NULL DEFAULT true, is_suspended boolean NOT NULL DEFAULT false,
      role text DEFAULT 'user', auth_version int NOT NULL DEFAULT 0,
      is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'friends',
      email_verified_at timestamptz, verified_email text, profile_revision int NOT NULL DEFAULT 1
    );
    CREATE TABLE venues (
      id uuid PRIMARY KEY, name text, is_active boolean DEFAULT true, business_status text,
      neighborhood text, neighborhood_slug text
    );
    CREATE TABLE checkins (
      id uuid PRIMARY KEY, user_id uuid, venue_id uuid, note text, audience text NOT NULL DEFAULT 'private',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE reviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, rating numeric,
      content text, photo_urls jsonb NOT NULL DEFAULT '[]'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE favorites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid);
    CREATE TABLE friendships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid, requester_id uuid, status text
    );
    CREATE TABLE posts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, audience text, is_public boolean DEFAULT false, ref_type text
    );
    CREATE TABLE launch_rooms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid, state text);
    CREATE TABLE launch_room_members (room_id uuid, user_id uuid, status text);
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid);
    CREATE TABLE venue_rankings (user_id uuid, venue_id uuid, audience text);
    CREATE TABLE auth_revocations (token_hash text PRIMARY KEY, user_id uuid, expires_at timestamptz);
    CREATE TABLE launch_schema_versions (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
  `);
  const legacyId = randomUUID();
  await db.query(`INSERT INTO users (id, email, username, display_name, profile_revision, auth_version)
    VALUES ($1,'legacy@example.invalid','legacy_user','Legacy',4,2)`, [legacyId]);
  const before = (await db.query('SELECT id, email, display_name, profile_revision, auth_version FROM users WHERE id=$1', [legacyId])).rows[0];
  await db.exec(migration);
  await db.exec(migration);
  assert.deepEqual((await db.query('SELECT id, email, display_name, profile_revision, auth_version FROM users WHERE id=$1', [legacyId])).rows[0], before);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_accounts')).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger')).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_tiers')).rows[0].n, 5);
  assert.equal((await db.query("SELECT min_lifetime FROM loyalty_tiers WHERE key='icon'")).rows[0].min_lifetime, 10000);
  assert.equal((await db.query("SELECT display_name FROM loyalty_tiers WHERE key='scout'")).rows[0].display_name, 'Scout');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM loyalty_tiers WHERE key='explorer'")).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_achievements')).rows[0].n, 14);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_achievements WHERE legacy_badge_id IS NOT NULL')).rows[0].n, 6);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM launch_schema_versions WHERE version='loyalty-core-2026-12-12'")).rows[0].n, 1);
  const catalog = (await db.query('SELECT key, bonus_points, threshold FROM loyalty_achievements')).rows;
  for (const milestone of [...Rules.SAVE_MILESTONES, ...Rules.FRIEND_MILESTONES]) {
    const row = catalog.find(item => item.key === milestone.key);
    assert.equal(Number(row.bonus_points), milestone.points, milestone.key);
    assert.equal(Number(row.threshold), milestone.count, milestone.key);
  }

  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  async function member(label, patch = {}) {
    const id = randomUUID();
    const email = patch.email || (label + '@example.invalid');
    const verified = patch.verified !== false;
    await db.query(`INSERT INTO users (id, email, username, display_name, is_active, is_suspended, role, auth_version, email_verified_at, verified_email)
      VALUES ($1,$2,$3,$4,true,$5,'user',0,$6,$7)`, [
      id, email, label, label, patch.suspended === true, verified ? new Date().toISOString() : null, verified ? email : null,
    ]);
    return id;
  }
  async function venue(name, neighborhood) {
    const id = randomUUID();
    const slug = neighborhood ? neighborhood.toLowerCase().replace(/\s+/g, '-') : null;
    await db.query('INSERT INTO venues (id, name, is_active, business_status, neighborhood, neighborhood_slug) VALUES ($1,$2,true,$3,$4,$5)', [
      id, name, 'OPERATIONAL', neighborhood || null, slug,
    ]);
    return id;
  }
  async function visit(userId, venueId, at) {
    const id = randomUUID();
    await db.query('INSERT INTO checkins (id, user_id, venue_id, note, audience, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [
      id, userId, venueId, '', 'private', at.toISOString(),
    ]);
    return { id, venue_id: venueId };
  }
  async function account(userId) {
    return (await db.query('SELECT balance, lifetime_points, tier, entry_count, frozen FROM loyalty_accounts WHERE user_id=$1', [userId])).rows[0];
  }
  async function post(userId, key, balanceDelta, lifetimeDelta, reverses = null) {
    return db.query(
      `SELECT id, user_id, idempotency_key, balance_delta, lifetime_delta, balance_after, lifetime_after, event_type
       FROM loyalty_post_entry($1::uuid,$2::text,$3::text,$4::int,$5::int,NULL,NULL,'{}'::jsonb,$6::bigint)`,
      [userId, key, balanceDelta < 0 ? 'spend' : 'earn', balanceDelta, lifetimeDelta, reverses]
    );
  }

  const ledgerUser = await member('ledger_member');
  const first = await post(ledgerUser, 'earn-1', 40, 40);
  const replay = await post(ledgerUser, 'earn-1', 40, 40);
  assert.equal(first.rows[0].id, replay.rows[0].id);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1', [ledgerUser])).rows[0].n, 1);
  let state = await account(ledgerUser);
  assert.equal(state.balance, 40);
  assert.equal(state.lifetime_points, 40);
  assert.equal(state.tier, 'newcomer');
  assert.equal(state.entry_count, 1);
  await assert.rejects(post(ledgerUser, 'overspend', -50, 0), err => /insufficient loyalty balance/.test(err.message));
  assert.deepEqual(await account(ledgerUser), state);
  await assert.rejects(post(ledgerUser, 'bad-lifetime', 0, -1), err => /lifetime_delta cannot be negative/.test(err.message));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1', [ledgerUser])).rows[0].n, 1);
  const entryId = first.rows[0].id;
  await assert.rejects(db.query('UPDATE loyalty_point_ledger SET balance_delta = 0 WHERE id = $1', [entryId]), err => /append-only/.test(err.message));
  await assert.rejects(db.query('DELETE FROM loyalty_point_ledger WHERE id = $1', [entryId]), err => /append-only/.test(err.message));
  assert.equal((await db.query('SELECT balance_delta FROM loyalty_point_ledger WHERE id=$1', [entryId])).rows[0].balance_delta, 40);
  const doomed = await member('doomed_member');
  await post(doomed, 'doomed-1', 15, 15);
  await post(doomed, 'doomed-2', 5, 5);
  await assert.rejects(db.query('DELETE FROM loyalty_point_ledger WHERE user_id = $1', [doomed]), err => /append-only/.test(err.message));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1', [doomed])).rows[0].n, 2);
  await db.query('DELETE FROM users WHERE id = $1', [doomed]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM users WHERE id=$1', [doomed])).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1', [doomed])).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_accounts WHERE user_id=$1', [doomed])).rows[0].n, 0);

  const tierUser = await member('tier_member');
  await post(tierUser, 'to-regular', 250, 250);
  assert.equal((await account(tierUser)).tier, 'regular');
  await post(tierUser, 'to-insider', 750, 750);
  state = await account(tierUser);
  assert.equal(state.tier, 'insider');
  assert.equal(state.lifetime_points, 1000);
  assert.equal(state.balance, 1000);
  await post(tierUser, 'spend-all', -1000, 0);
  state = await account(tierUser);
  assert.equal(state.balance, 0);
  assert.equal(state.lifetime_points, 1000);
  assert.equal(state.tier, 'insider');
  await assert.rejects(post(tierUser, 'spend-more', -1, 0), err => /insufficient loyalty balance/.test(err.message));
  assert.equal((await account(tierUser)).tier, 'insider');
  await db.query('UPDATE loyalty_accounts SET frozen = true, frozen_reason = $2 WHERE user_id = $1', [tierUser, 'review']);
  await assert.rejects(post(tierUser, 'while-frozen', 10, 10), err => /frozen/.test(err.message));
  const reversalUser = await member('reversal_member');
  const earned = await post(reversalUser, 'reversible', 20, 20);
  await post(reversalUser, 'reverse-once', -10, 0, earned.rows[0].id);
  await assert.rejects(post(reversalUser, 'reverse-twice', -10, 0, earned.rows[0].id), err => /duplicate key|unique/i.test(err.message));
  assert.equal((await account(reversalUser)).balance, 10);
  assert.equal((await account(reversalUser)).lifetime_points, 20);

  const capped = await member('capped_member');
  const monday = new Date('2026-06-01T15:00:00.000Z');
  const day = index => new Date(monday.getTime() + index * 86400000);
  assert.equal((await loyalty.awardActivity(pool, capped, { points: 100, idempotencyKey: 'cap-0', occurredAt: day(0) })).awarded, true);
  const blockedDay = await loyalty.awardActivity(pool, capped, { points: 30, idempotencyKey: 'cap-day-block', occurredAt: day(0) });
  assert.equal(blockedDay.awarded, false);
  assert.equal(blockedDay.reason, 'daily_cap');
  assert.equal((await loyalty.awardActivity(pool, capped, { points: 20, idempotencyKey: 'cap-day-fit', occurredAt: day(0) })).awarded, true);
  assert.equal((await account(capped)).balance, 120);
  await post(capped, 'spend-cap', -120, 0);
  assert.equal((await account(capped)).balance, 0);
  assert.equal((await account(capped)).lifetime_points, 120);
  const stillCapped = await loyalty.awardActivity(pool, capped, { points: 10, idempotencyKey: 'cap-after-spend', occurredAt: day(0) });
  assert.equal(stillCapped.reason, 'daily_cap');
  for (let index = 1; index <= 3; index += 1) {
    assert.equal((await loyalty.awardActivity(pool, capped, { points: 100, idempotencyKey: 'cap-' + index, occurredAt: day(index) })).awarded, true);
  }
  assert.equal((await loyalty.awardActivity(pool, capped, { points: 80, idempotencyKey: 'cap-4', occurredAt: day(4) })).awarded, true);
  const weekly = await loyalty.awardActivity(pool, capped, { points: 10, idempotencyKey: 'cap-week', occurredAt: day(5) });
  assert.equal(weekly.awarded, false);
  assert.equal(weekly.reason, 'weekly_cap');
  assert.equal((await account(capped)).lifetime_points, 500);
  const replayCap = await loyalty.awardActivity(pool, capped, { points: 100, idempotencyKey: 'cap-0', occurredAt: day(5) });
  assert.equal(replayCap.replayed, true);
  assert.equal((await account(capped)).lifetime_points, 500);

  const visitor = await member('visitor_member');
  const quiet = [await venue('Quiet A'), await venue('Quiet B'), await venue('Quiet C'), await venue('Quiet D')];
  const noon = new Date('2026-06-02T15:00:00.000Z');
  const awards = [];
  for (let index = 0; index < 4; index += 1) {
    const row = await visit(visitor, quiet[index], noon);
    awards.push(await loyalty.afterCheckin(pool, visitor, row, { now: noon }));
  }
  assert.equal(awards[0].checkin.awarded, true);
  assert.equal(awards[1].checkin.awarded, true);
  assert.equal(awards[2].checkin.awarded, true);
  assert.equal(awards[3].checkin.reason, 'daily_checkin_limit');
  assert.equal((await account(visitor)).balance, 40);
  const nextDay = new Date(noon.getTime() + 86400000);
  const cooled = await visit(visitor, quiet[0], nextDay);
  const cooledAward = await loyalty.afterCheckin(pool, visitor, cooled, { now: nextDay });
  assert.equal(cooledAward.checkin.reason, 'venue_cooldown');
  const later = new Date(noon.getTime() + 8 * 86400000);
  const again = await visit(visitor, quiet[0], later);
  const againAward = await loyalty.afterCheckin(pool, visitor, again, { now: later });
  assert.equal(againAward.checkin.awarded, true);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_achievements WHERE user_id=$1 AND achievement_key='first_checkin' AND unlocked_at IS NOT NULL", [visitor])).rows[0].n, 1);
  const repeatUnlock = await loyalty.afterCheckin(pool, visitor, again, { now: later });
  assert.equal(repeatUnlock.checkin.replayed, true);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1 AND idempotency_key=$2", [visitor, 'achievement:' + visitor + ':first_checkin'])).rows[0].n, 1);

  const explorer = await member('explorer_member');
  const areas = ['North End', 'Seaport', 'Back Bay'];
  for (const area of areas) {
    const place = await venue(area + ' Room', area);
    const row = await visit(explorer, place, noon);
    const result = await loyalty.afterCheckin(pool, explorer, row, { now: noon });
    assert.equal(result.neighborhood.awarded, true, area);
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_achievements WHERE user_id=$1 AND achievement_key='neighborhood_explorer_3' AND unlocked_at IS NOT NULL", [explorer])).rows[0].n, 1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1 AND event_type='neighborhood'", [explorer])).rows[0].n, 3);

  const critic = await member('critic_member');
  const reviewed = await venue('Reviewed Room');
  const photographed = await venue('Photographed Room');
  const short = await loyalty.afterReview(pool, critic, { id: randomUUID(), venue_id: reviewed, content: 'Nice', photo_urls: [] }, { now: noon });
  assert.equal(short.reason, 'not_quality');
  assert.equal((await account(critic)).balance, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1', [critic])).rows[0].n, 0);
  await db.query('INSERT INTO reviews (user_id, venue_id, rating, content) VALUES ($1,$2,5,$3)', [critic, reviewed, 'Nice']);
  await db.query('INSERT INTO reviews (user_id, venue_id, rating, content, photo_urls) VALUES ($1,$2,5,$3,$4::jsonb)', [
    critic, photographed, 'The lighting and the room were worth the walk.', JSON.stringify(['https://assets.example.test/photo.webp']),
  ]);
  const quality = await loyalty.afterReview(pool, critic, { id: randomUUID(), venue_id: reviewed, content: 'The lighting and the room were worth the walk.', photo_urls: [] }, { now: noon });
  assert.equal(quality.awarded, true);
  const sameVenue = await loyalty.afterReview(pool, critic, { id: randomUUID(), venue_id: reviewed, content: 'The lighting and the room were worth the walk.', photo_urls: ['https://assets.example.test/later.webp'] }, { now: noon });
  assert.equal(sameVenue.review.replayed, true);
  const withPhoto = await loyalty.afterReview(pool, critic, { id: randomUUID(), venue_id: photographed, content: 'The lighting and the room were worth the walk.', photo_urls: ['https://assets.example.test/photo.webp'] }, { now: noon });
  assert.equal(withPhoto.awarded, true);
  assert.equal((await account(critic)).balance, 40 + 55);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_achievements WHERE user_id=$1 AND achievement_key='photo_contributor' AND unlocked_at IS NOT NULL", [critic])).rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1 AND event_type=$2', [critic, 'review'])).rows[0].n, 2);

  const saver = await member('saver_member');
  for (let index = 0; index < 5; index += 1) {
    const place = await venue('Saved ' + index);
    await db.query('INSERT INTO favorites (user_id, venue_id) VALUES ($1,$2)', [saver, place]);
    await loyalty.afterSave(pool, saver, { now: noon });
  }
  assert.equal((await account(saver)).balance, 35);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_achievements WHERE user_id=$1 AND achievement_key IN ('first_save','five_saves') AND unlocked_at IS NOT NULL", [saver])).rows[0].n, 2);
  await loyalty.afterSave(pool, saver, { now: noon });
  assert.equal((await account(saver)).balance, 35);

  const left = await member('friend_left');
  const right = await member('friend_right');
  const friendshipId = randomUUID();
  const pair = [left, right].sort();
  await db.query(`INSERT INTO friendships (id, user_a_id, user_b_id, requester_id, status) VALUES ($1,$2,$3,$4,'accepted')`, [friendshipId, pair[0], pair[1], left]);
  await loyalty.afterFriendshipAccepted(pool, left, right, friendshipId, { now: noon });
  assert.equal((await account(left)).balance, 15);
  assert.equal((await account(right)).balance, 15);
  await loyalty.afterFriendshipAccepted(pool, left, right, friendshipId, { now: noon });
  assert.equal((await account(left)).balance, 15);

  for (const blocked of [
    await member('fixture_member', { email: 'demo@scenelink.app' }),
    await member('suspended_member', { suspended: true }),
    await member('unverified_member', { verified: false }),
  ]) {
    const place = await venue('Blocked ' + blocked.slice(0, 8));
    const row = await visit(blocked, place, noon);
    const result = await loyalty.afterCheckin(pool, blocked, row, { now: noon });
    assert.equal(result.reason, 'ineligible');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_point_ledger WHERE user_id=$1', [blocked])).rows[0].n, 0);
  }

  const reader = await member('reader_member');
  const fresh = await loyalty.snapshot(pool, reader);
  assert.equal(fresh.source, 'loyalty_account');
  assert.equal(fresh.balance, 0);
  assert.equal(fresh.lifetime_points, 0);
  assert.equal(fresh.tier.key, 'newcomer');
  assert.equal(fresh.tier.display_name, 'Newcomer');
  assert.equal(fresh.next_tier.key, 'regular');
  assert.equal(fresh.next_tier.points_remaining, 250);
  assert.equal(fresh.progress.current, 0);
  assert.equal(fresh.progress.span, 250);
  assert.equal(fresh.caps.daily.used, 0);
  assert.equal(fresh.caps.daily.limit, 120);
  assert.equal(fresh.caps.weekly.used, 0);
  assert.equal(fresh.caps.weekly.limit, 500);
  assert.deepEqual(fresh.achievements.earned, []);
  assert.deepEqual(fresh.achievements.in_progress, []);
  assert.equal(fresh.achievements.locked.length, 14);
  assert.deepEqual(fresh.entries, []);
  const ownView = await loyalty.snapshot(pool, visitor);
  assert.equal(ownView.entries.every(entry => entry.balance_after <= ownView.lifetime_points), true);
  assert.equal(ownView.achievements.earned.some(item => item.key === 'first_checkin'), true);
  assert.equal(ownView.entries.some(entry => entry.event_type === 'checkin'), true);
  assert.equal(ownView.balance, (await account(visitor)).balance);

  const auth = makeAuth({ jwt, pool, secret: process.env.JWT_SECRET });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const write = (req, res, next) => next();
  posts.install({ router, pool, auth, write });
  loyaltyRoute.install({ router, pool, auth });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const httpUser = await member('http_member');
  const token = auth.generateToken({ id: httpUser, role: 'user', auth_version: 0 });
  async function api(method, route, body, expected, bearer = token) {
    const response = await fetch(base + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(response.status, expected, method + ' ' + route + ' ' + text.slice(0, 240));
    return text ? JSON.parse(text) : {};
  }
  assert.equal((await api('GET', '/api/loyalty/me', undefined, 401, '')).error, 'Authentication required');
  const empty = await api('GET', '/api/loyalty/me', undefined, 200);
  assert.equal(empty.balance, 0);
  assert.equal(empty.tier.display_name, 'Newcomer');
  assert.equal(empty.achievements.earned.length, 0);
  const place = await venue('HTTP Room', 'Fenway');
  const created = await api('POST', '/api/checkins', { venue_id: place, client_id: randomUUID(), note: 'In the room', audience: 'private' }, 201);
  assert.equal(created.replayed, false);
  assert.equal(typeof created.checkin.id, 'string');
  const me = await api('GET', '/api/loyalty/me', undefined, 200);
  assert.ok(me.balance >= 30);
  assert.equal(me.lifetime_points, me.balance);
  assert.equal(me.tier.key, 'newcomer');
  assert.equal(me.achievements.earned.some(item => item.key === 'first_checkin'), true);
  assert.equal(me.entries.some(entry => entry.event_type === 'checkin' && entry.balance_delta === 10), true);
  assert.equal(me.caps.daily.used, me.balance);
  const beforeFailure = me.balance;
  await db.exec('DROP FUNCTION loyalty_post_entry(uuid, text, text, integer, integer, text, text, jsonb, bigint)');
  const other = await venue('HTTP Other');
  const survived = await api('POST', '/api/checkins', { venue_id: other, client_id: randomUUID(), note: '', audience: 'private' }, 201);
  assert.equal(survived.replayed, false);
  assert.equal((await account(httpUser)).balance, beforeFailure);
});
