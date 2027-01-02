'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const notifications = require('../src/launch/notifications');
const discover = require('../src/launch/discover-feed');
const badges = require('../src/launch/badges');

test('review privacy, venue rating integrity, and Discover use real rows only', async t => {
  const db = new PGlite();
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await db.close();
  });
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY, email text, username text, display_name text, avatar_url text,
      is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'friends',
      is_active boolean NOT NULL DEFAULT true, is_suspended boolean NOT NULL DEFAULT false,
      role text DEFAULT 'user', auth_version int DEFAULT 0,
      email_verified_at timestamptz, verified_email text
    );
    CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, neighborhood text, neighborhood_slug text,
      is_active boolean DEFAULT true, business_status text, rating numeric, review_count int,
      image_url text, has_real_photo boolean DEFAULT false
    );
    CREATE TABLE reviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid,
      rating numeric, content text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE friendships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid,
      requester_id uuid, status text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE user_follows (
      follower_id uuid, followee_id uuid, status text DEFAULT 'accepted', PRIMARY KEY (follower_id, followee_id)
    );
    CREATE TABLE user_blocks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE user_mutes (
      muter_id uuid, muted_id uuid, created_at timestamptz DEFAULT now(), PRIMARY KEY (muter_id, muted_id)
    );
    CREATE TABLE content_reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid, target_type text, target_id uuid,
      reason text, status text DEFAULT 'open'
    );
    CREATE TABLE auth_revocations (token_hash text PRIMARY KEY, user_id uuid, expires_at timestamptz);
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, ref_type text, ref_id uuid, data jsonb, read_at timestamptz, created_at timestamptz DEFAULT now());
  `);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/032_discover_badges_reviews.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/060_member_review_lifecycle.sql'), 'utf8'));
  await db.exec(`CREATE TABLE IF NOT EXISTS media_assets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid, url text, kind text
  );`);
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express();
  const router = express.Router();
  app.use(express.json());
  const write = (req, res, next) => next();
  notifications.install({ router, pool, auth, write });
  discover.install({ router, pool, auth, write });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';

  async function member(label, patch = {}) {
    const id = randomUUID();
    const email = patch.email || (label + '@example.invalid');
    await db.query(`INSERT INTO users (id, email, username, display_name, avatar_url, is_private, is_suspended, role, email_verified_at, verified_email)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$2)`, [
      id, email, label, patch.name || label, patch.avatar || null, patch.private === true, patch.suspended === true, patch.role || 'user'
    ]);
    const user = (await db.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const response = await fetch(base + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    let result = {};
    if (text) {
      try { result = JSON.parse(text); }
      catch (err) {
        if (response.status !== expected) throw new Error(method + ' ' + route + ' status ' + response.status + ' body ' + text.slice(0, 180));
      }
    }
    assert.equal(response.status, expected, method + ' ' + route + ' ' + text.slice(0, 180));
    return result;
  }
  const venue = randomUUID();
  await db.query(`INSERT INTO venues (id, slug, name, neighborhood, neighborhood_slug, rating, review_count, image_url, has_real_photo)
    VALUES ($1,'harbor-room','Harbor Room','Seaport','seaport',4.2,80,'https://images.example.test/harbor.jpg',true)`, [venue]);
  const other = randomUUID();
  await db.query(`INSERT INTO venues (id, slug, name, neighborhood, neighborhood_slug, rating, review_count)
    VALUES ($1,'north-end-cafe','North End Cafe','North End','north-end',null,null)`, [other]);

  const viewer = await member('viewer');
  const author = await member('author', { name: 'Avery Member' });
  const hiddenAuthor = await member('hidden_author');
  const privateAuthor = await member('private_author', { private: true, name: 'Private Member' });
  const friend = await member('friend_reader');
  const follower = await member('follower_reader');
  const blocked = await member('blocked_reader');
  const suspended = await member('suspended_author', { suspended: true });
  const fixture = await member('fixture_author', { email: 'demo@scenelink.app', name: 'Demo Fixture' });
  const admin = await member('admin_actor', { role: 'admin', name: 'Admin Actor' });

  await db.query(`INSERT INTO friendships (user_a_id, user_b_id, requester_id, status)
    VALUES (LEAST($1::uuid,$2::uuid), GREATEST($1::uuid,$2::uuid), $2, 'accepted')`, [privateAuthor.id, friend.id]);
  await db.query('INSERT INTO user_follows (follower_id, followee_id, status) VALUES ($1,$2,\'accepted\')', [follower.id, privateAuthor.id]);
  await db.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1,$2)', [author.id, blocked.id]);

  const visible = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, created_at, discover_opt_in, photo_urls, standout_dishes, vibe_tags)
    VALUES ($1,$2,$3,5,'Real harbor note','2026-12-01T12:00:00Z',true,'["https://images.example.test/plate.jpg"]'::jsonb,'["clam chowder"]'::jsonb,'["cozy"]'::jsonb)`, [visible, author.id, venue]);
  const secret = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, discover_opt_in) VALUES ($1,$2,$3,4,'Private note',true)`, [secret, privateAuthor.id, venue]);
  const concealed = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, is_hidden, moderation_status) VALUES ($1,$2,$3,2,'Hidden note',true,'hidden')`, [concealed, hiddenAuthor.id, venue]);
  const moderated = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, moderation_status) VALUES ($1,$2,$3,3,'Moderated note','moderated')`, [moderated, hiddenAuthor.id, venue]);
  const reported = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content) VALUES ($1,$2,$3,3,'Reported note')`, [reported, hiddenAuthor.id, venue]);
  await db.query(`INSERT INTO content_reports (reporter_id, target_type, target_id, reason, status) VALUES ($1,'review',$2,'spam','actioned')`, [viewer.id, reported]);
  const suspendedReview = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, discover_opt_in) VALUES ($1,$2,$3,5,'Suspended note',true)`, [suspendedReview, suspended.id, venue]);
  const fixtureReview = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, discover_opt_in) VALUES ($1,$2,$3,5,'Fixture note',true)`, [fixtureReview, fixture.id, venue]);
  const elsewhere = randomUUID();
  await db.query(`INSERT INTO reviews (id, user_id, venue_id, rating, content, created_at, discover_opt_in) VALUES ($1,$2,$3,4,'North End note','2026-12-02T12:00:00Z',true)`, [elsewhere, author.id, other]);

  const ids = rows => rows.map(row => row.id).sort();
  const venueReviews = async actor => ids((await api(actor, 'GET', '/reviews?venue_id=' + venue)).reviews);

  assert.deepEqual(await venueReviews(null), [visible].sort());
  assert.deepEqual(await venueReviews(viewer), [visible].sort());
  assert.deepEqual(await venueReviews(blocked), []);
  assert.deepEqual(await venueReviews(friend), [secret, visible].sort());
  assert.deepEqual(await venueReviews(follower), [visible].sort());
  assert.deepEqual(await venueReviews(fixture), [visible].sort());
  assert.equal((await venueReviews(privateAuthor)).includes(secret), true);

  const posted = await api(viewer, 'POST', '/reviews', {
    venue_id: venue, rating: 5, content: 'A second real note', discover_opt_in: true, is_comped: true,
    visit_date: '2026-12-10'
  }, 201);
  assert.equal(posted.review.discover_opt_in, true);
  const after = (await db.query('SELECT rating, review_count FROM venues WHERE id=$1', [venue])).rows[0];
  assert.equal(Number(after.rating), 4.2);
  assert.equal(Number(after.review_count), 80);

  const feed = await api(null, 'GET', '/discover?role=all');
  const feedIds = ids(feed.items);
  assert.equal(feedIds.includes(visible), true);
  assert.equal(feedIds.includes(secret), false);
  assert.equal(feedIds.includes(fixtureReview), false);
  assert.equal(feedIds.includes(suspendedReview), false);
  assert.equal(feedIds.includes(concealed), false);
  const card = feed.items.find(item => item.id === visible);
  assert.equal(card.venue.href, '/venues/harbor-room');
  assert.equal(card.venue.photo_url, 'https://images.example.test/harbor.jpg');
  assert.deepEqual(card.photo_urls, ['https://images.example.test/plate.jpg']);
  assert.equal(card.author.explorer, true);
  assert.equal(card.venue.rating, undefined);
  assert.equal(Number(card.rating), 5);
  assert.equal(JSON.stringify(feed).includes('olivia_critic'), false);
  const blockedFeed = await api(blocked, 'GET', '/discover');
  assert.equal(blockedFeed.items.some(item => item.author.id === author.id), false);

  const seaport = await api(null, 'GET', '/discover?neighborhood=seaport');
  assert.equal(seaport.items.some(item => item.venue.slug === 'north-end-cafe'), false);
  assert.equal(seaport.items.some(item => item.id === visible), true);
  const editors = await api(null, 'GET', '/discover?role=editor');
  assert.equal(editors.items.length, 0);
  const explorers = await api(null, 'GET', '/discover?role=explorer&neighborhood=north-end');
  assert.deepEqual(explorers.items.map(item => item.id), [elsewhere]);

  const page = await api(null, 'GET', '/discover?limit=1');
  assert.equal(page.items.length, 1);
  assert.equal(page.has_more, true);
  const page2 = await api(null, 'GET', '/discover?limit=1&cursor=' + encodeURIComponent(page.next_cursor));
  assert.equal(page2.items.length >= 1, true);
  assert.notEqual(page2.items[0].id, page.items[0].id);

  await api(author, 'POST', '/badges', { user_id: author.id, badge: 'editor', action: 'grant' }, 404);
  await assert.rejects(badges.changeBadge(pool, admin.id, { user_id: admin.id, badge: 'critic', action: 'grant' }), /self-assigned/);
  const granted = await badges.changeBadge(pool, admin.id, { user_id: author.id, badge: 'editor', action: 'grant', note: 'Reviewed portfolio' });
  assert.equal(granted.action, 'grant');
  const audit = (await db.query('SELECT action, badge, actor_id, target_user_id FROM badge_audit_log')).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_id, admin.id);
  assert.equal(audit[0].target_user_id, author.id);
  const editorFeed = await api(null, 'GET', '/discover?role=editor');
  assert.equal(editorFeed.items.some(item => item.id === visible), true);
  assert.deepEqual(editorFeed.items.find(item => item.id === visible).author.badges, ['editor']);
  const explorersAfter = await api(null, 'GET', '/discover?role=explorer&neighborhood=seaport');
  assert.equal(explorersAfter.items.some(item => item.author.id === author.id), false);

  const application = await api(viewer, 'POST', '/badge-applications', { badge: 'critic', statement: 'I publish reported dining notes in Boston every month.' }, 201);
  assert.equal(application.application.status, 'pending');
  assert.equal((await db.query('SELECT count(*)::int n FROM account_badges WHERE user_id=$1', [viewer.id])).rows[0].n, 0);
  const again = await api(viewer, 'POST', '/badge-applications', { badge: 'critic', statement: 'I publish reported dining notes in Boston every month.' });
  assert.equal(again.already_applied, true);
  await api(fixture, 'POST', '/badge-applications', { badge: 'influencer', statement: 'Fixture accounts must not receive a badge.' }, 403);
  await api(privateAuthor, 'POST', '/reviews', { venue_id: venue, rating: 4, content: 'Should not opt in', discover_opt_in: true }, 400);

  const source = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  assert.match(source, /032_/);
  assert.equal(fs.existsSync(path.join(__dirname, '../web/frontend/js/main.js')), false);
});
