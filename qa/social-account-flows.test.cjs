'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const people = require('../src/launch/people');
const posts = require('../src/launch/posts');
const messages = require('../src/launch/messages');
const notifications = require('../src/launch/notifications');

test('profile, friends, messages, and block rules stay atomic and bidirectional', async t => {
  // HTTP handlers, JWT auth, and SQL on fictional rows. PGlite is one backend;
  // this does not prove native multi-connection locking.
  const db = new PGlite(); let server;
  t.after(async () => { if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); await db.close(); });
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY, email text, username text UNIQUE, display_name text, avatar_url text,
      bio text, neighborhood text, city text, role text DEFAULT 'user', created_at timestamptz DEFAULT NOW(),
      updated_at timestamptz DEFAULT NOW(), is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'everyone',
      discoverable boolean DEFAULT true, show_achievements boolean DEFAULT false, share_read_receipts boolean DEFAULT false,
      saved_visibility text NOT NULL DEFAULT 'private', visits_visibility text NOT NULL DEFAULT 'public',
      social_links jsonb DEFAULT '[]', profile_revision int NOT NULL DEFAULT 1, is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false, auth_version int DEFAULT 0, email_verified_at timestamptz, verified_email text
    );
    CREATE TABLE user_follows (follower_id uuid, followee_id uuid, status text NOT NULL DEFAULT 'accepted', created_at timestamptz DEFAULT NOW(), accepted_at timestamptz, PRIMARY KEY (follower_id, followee_id));
    CREATE TABLE friendships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid, requester_id uuid,
      status text, created_at timestamptz DEFAULT NOW(), updated_at timestamptz DEFAULT NOW(), UNIQUE(user_a_id, user_b_id)
    );
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid, reason text, created_at timestamptz DEFAULT NOW(), UNIQUE(blocker_id, blocked_id));
    CREATE TABLE content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid, target_type text, target_id uuid, reason text, status text DEFAULT 'open');
    CREATE TABLE user_mutes (muter_id uuid, muted_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (muter_id, muted_id));
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, ref_type text, ref_id uuid, data jsonb, read_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE auth_revocations (token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE venues (id uuid PRIMARY KEY, name text, slug text, neighborhood text, is_active boolean DEFAULT true, business_status text);
    CREATE TABLE favorites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, created_at timestamptz DEFAULT NOW());
    CREATE TABLE checkins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, note text, audience text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE venue_rankings (
      user_id uuid, venue_id uuid, tier text, position int, score numeric, note text, audience text,
      created_at timestamptz DEFAULT NOW(), updated_at timestamptz DEFAULT NOW(), PRIMARY KEY (user_id, venue_id)
    );
    CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, content text, rating numeric, created_at timestamptz DEFAULT NOW());
    CREATE TABLE posts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, body text, venue_id uuid, image_url text, thumb_url text,
      audience text, is_public boolean, ref_type text, ref_id uuid, like_count int DEFAULT 0, comment_count int DEFAULT 0,
      created_at timestamptz DEFAULT NOW()
    );
    CREATE TABLE post_likes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid, user_id uuid, UNIQUE(post_id, user_id));
    CREATE TABLE post_comments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid, user_id uuid, body text, parent_id uuid, revision integer NOT NULL DEFAULT 1, edited_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE comment_likes (comment_id uuid, user_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (comment_id, user_id));
    CREATE TABLE lists (id uuid PRIMARY KEY, user_id uuid, is_public boolean DEFAULT false);
    CREATE TABLE list_members (list_id uuid, user_id uuid, status text, responded_at timestamptz, created_at timestamptz DEFAULT NOW(), invitation_id uuid);
    CREATE TABLE launch_rooms (id uuid PRIMARY KEY, owner_id uuid, name text, selected_venue_id uuid, state text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE launch_room_members (room_id uuid, user_id uuid, status text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE plans (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE plan_invites (plan_id uuid, invitee_id uuid, status text);
    CREATE TABLE conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_by uuid, is_group boolean DEFAULT false, title text,
      last_message_at timestamptz, message_version bigint NOT NULL DEFAULT 0, created_at timestamptz DEFAULT NOW(),
      request_status text, request_for uuid
    );
    CREATE TABLE conversation_participants (conversation_id uuid, user_id uuid, last_read_at timestamptz, last_read_message_id uuid, member_role text NOT NULL DEFAULT 'member', left_at timestamptz, joined_at timestamptz DEFAULT NOW(), UNIQUE(conversation_id, user_id));
    CREATE TABLE messages (
      id uuid PRIMARY KEY, conversation_id uuid, sender_id uuid, body text, send_body_hash text, change_seq bigint,
      revision int DEFAULT 1, edited_at timestamptz, deleted_at timestamptz, created_at timestamptz DEFAULT NOW()
    );
  `);
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express(), router = express.Router(); app.use(express.json());
  const write = (req, res, next) => next();
  for (const mod of [people, posts, messages, notifications]) mod.install({ router, pool, auth, write });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function account(label, extra = {}) {
    const id = randomUUID(), email = extra.email || (id + '@example.invalid');
    const username = extra.username || ('user_' + label).slice(0, 24);
    const user = (await db.query(`INSERT INTO users(id,email,verified_email,email_verified_at,username,display_name,is_private,allow_messages,is_suspended)
      VALUES($1,$2,$2,NOW(),$3,$4,$5,$6,$7) RETURNING *`,
      [id, email, username, extra.display_name || ('Member ' + label), extra.is_private === true, extra.allow_messages || 'everyone', extra.is_suspended === true])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json();
    assert.equal(response.status, expected, method + ' ' + route + ' -> ' + JSON.stringify(result));
    return result;
  }

  await t.test('profile edits persist, canonicalize a neighborhood, and name a taken username', async () => {
    const a = await account('profile');
    const taken = await account('taken');
    const saved = await api(a, 'PUT', '/auth/profile', { display_name: 'Casey Example', bio: 'Night walks', neighborhood: 'back bay', city: 'Boston' });
    assert.equal(saved.user.display_name, 'Casey Example');
    assert.equal(saved.user.bio, 'Night walks');
    assert.equal(saved.user.neighborhood, 'Back Bay');
    assert.equal(saved.replayed, false);
    const read = await api(a, 'GET', '/users/me');
    assert.equal(read.user.display_name, 'Casey Example');
    assert.equal(read.user.neighborhood, 'Back Bay');
    assert.equal(read.user.profile_revision, saved.user.profile_revision);
    const duplicate = await api(a, 'PUT', '/auth/profile', { username: taken.username }, 409);
    assert.equal(duplicate.code, 'USERNAME_TAKEN');
    assert.match(duplicate.error, /already taken/i);
    const invalid = await api(a, 'PUT', '/auth/profile', { neighborhood: 'Not A Real Place' }, 400);
    assert.match(invalid.error, /neighborhood/i);
    const privacy = await api(a, 'PATCH', '/users/me/settings', { saved_visibility: 'friends', visits_visibility: 'private', is_private: false });
    assert.equal(privacy.user.saved_visibility, 'friends');
    assert.equal(privacy.user.visits_visibility, 'private');
    assert.equal((await api(a, 'GET', '/users/me')).user.visits_visibility, 'private');
    await api(a, 'PATCH', '/users/me/settings', { saved_visibility: 'secret' }, 400);
  });

  await t.test('friend requests are single-use, cancellable, and cannot target yourself', async () => {
    const a = await account('friend_a'), b = await account('friend_b');
    await api(a, 'POST', '/friends/request', { user_id: a.id }, 400);
    const sent = await api(a, 'POST', '/friends/request', { user_id: b.id });
    assert.equal(sent.status, 'pending');
    const again = await api(a, 'POST', '/friends/request', { user_id: b.id });
    assert.equal(again.friendship_id, sent.friendship_id);
    assert.equal(again.already_requested, true);
    assert.equal((await api(b, 'GET', '/friends/pending')).incoming.length, 1);
    await api(a, 'DELETE', '/friends/' + b.id);
    assert.deepEqual((await api(b, 'GET', '/friends/pending')).incoming, []);
    const next = await api(a, 'POST', '/friends/request', { user_id: b.id });
    await api(b, 'POST', '/friends/accept', { friendship_id: next.friendship_id });
    assert.equal((await api(a, 'GET', '/friends')).friends.length, 1);
    assert.equal((await api(a, 'GET', '/social/summary')).friends, 1);
    await api(a, 'DELETE', '/friends/' + b.id);
    assert.deepEqual((await api(a, 'GET', '/friends')).friends, []);
  });

  await t.test('search hides fixtures, suspended accounts, and blocks in both directions', async () => {
    const viewer = await account('searcher', { display_name: 'Searcher' });
    const visible = await account('visible', { username: 'visible_pal', display_name: 'Visible Pal', is_private: false });
    const suspended = await account('suspended', { username: 'suspended_pal', display_name: 'Suspended Pal', is_suspended: true, is_private: false });
    const fixture = await account('fixture', { email: 'demo@scenelink.app', username: 'demo_fixture', display_name: 'Demo Fixture', is_private: false });
    const found = (await api(viewer, 'GET', '/users/search?q=visible')).results.map(row => row.id);
    assert.deepEqual(found, [visible.id]);
    assert.equal((await api(viewer, 'GET', '/users/search?q=suspended')).results.length, 0);
    assert.equal((await api(viewer, 'GET', '/users/search?q=demo')).results.length, 0);
    await api(viewer, 'POST', '/users/' + visible.id + '/block', {}, 201);
    assert.equal((await api(viewer, 'GET', '/users/search?q=visible')).results.length, 0);
    assert.equal((await api(visible, 'GET', '/users/search?q=searcher')).results.length, 0);
    await api(viewer, 'GET', '/users/' + visible.id, undefined, 404);
    await api(visible, 'GET', '/users/' + viewer.id, undefined, 404);
    assert.equal(fixture.id.length > 0, true);
    await api(viewer, 'DELETE', '/users/' + visible.id + '/block');
  });

  await t.test('blocking ends a friendship and a pending request, and locking a thread rejects new messages', async () => {
    const a = await account('dm_a', { allow_messages: 'everyone' });
    const b = await account('dm_b', { allow_messages: 'everyone' });
    const pending = await api(a, 'POST', '/friends/request', { user_id: b.id });
    await api(b, 'POST', '/users/' + a.id + '/block', {}, 201);
    assert.equal((await db.query('SELECT status FROM friendships WHERE id=$1', [pending.friendship_id])).rows[0].status, 'declined');
    assert.deepEqual((await api(a, 'GET', '/friends/pending')).outgoing, []);
    await api(b, 'DELETE', '/users/' + a.id + '/block');
    await db.query("UPDATE friendships SET updated_at=NOW()-interval '2 days' WHERE id=$1", [pending.friendship_id]);
    const sent = await api(a, 'POST', '/friends/request', { user_id: b.id });
    await api(b, 'POST', '/friends/accept', { friendship_id: sent.friendship_id });
    const opened = await api(a, 'POST', '/conversations', { user_id: b.id }, 201);
    const cid = opened.conversation.id;
    const message = await api(b, 'POST', '/conversations/' + cid + '/messages', { body: 'Meet at the door' }, 201);
    assert.equal((await api(a, 'GET', '/conversations')).conversations[0].id, cid);
    assert.equal((await api(a, 'GET', '/conversations/unread-count')).unread, 1);
    await api(a, 'POST', '/conversations/' + cid + '/read', { through_id: message.message.id });
    assert.equal((await api(a, 'GET', '/conversations/unread-count')).unread, 0);
    await api(a, 'POST', '/users/' + b.id + '/block', {}, 201);
    assert.equal((await db.query("SELECT status FROM friendships WHERE user_a_id=LEAST($1::uuid,$2::uuid) AND user_b_id=GREATEST($1::uuid,$2::uuid)", [a.id, b.id])).rows[0].status, 'declined');
    assert.deepEqual((await api(a, 'GET', '/friends')).friends, []);
    assert.deepEqual((await api(a, 'GET', '/conversations')).conversations, []);
    assert.deepEqual((await api(b, 'GET', '/conversations')).conversations, []);
    await api(a, 'POST', '/conversations/' + cid + '/messages', { body: 'Still there?' }, 404);
    await api(b, 'POST', '/conversations/' + cid + '/messages', { body: 'Still there?' }, 404);
    await api(b, 'DELETE', '/users/' + a.id + '/block');
    await api(a, 'DELETE', '/users/' + b.id + '/block');
    const after = await api(a, 'GET', '/users/' + b.id);
    assert.equal(after.friendship_status.status, 'declined');
    assert.notEqual(after.friendship_status.status, 'accepted');
  });

  await t.test('blocks and mutes hide feed, reviews, comments, likes, and notifications without inventing rows', async () => {
    const a = await account('feed_a', { is_private: false, allow_messages: 'everyone' });
    const b = await account('feed_b', { is_private: false, allow_messages: 'everyone' });
    const c = await account('feed_c', { is_private: false, allow_messages: 'everyone' });
    const venue = randomUUID();
    await db.query("INSERT INTO venues(id,name,slug,is_active) VALUES($1,'Fictional Room','fictional-room',true)", [venue]);
    const post = await api(a, 'POST', '/posts', { body: 'Public note', audience: 'public' }, 201);
    await api(b, 'POST', '/posts/' + post.post.id + '/like', {}, 200);
    await api(b, 'POST', '/posts/' + post.post.id + '/comments', { body: 'From B' }, 201);
    await db.query('INSERT INTO reviews(user_id,venue_id,content,rating) VALUES($1,$2,$3,5)', [b.id, venue, 'Fictional review']);
    await api(a, 'POST', '/checkins', { venue_id: venue, note: 'Stopped by', audience: 'public' }, 201);
    const before = await api(a, 'GET', '/posts/' + post.post.id);
    assert.equal(before.post.like_count, 1);
    assert.equal(before.post.comment_count, 1);
    assert.equal((await api(a, 'GET', '/reviews?venue_id=' + venue)).reviews.length, 1);
    await api(a, 'POST', '/users/' + b.id + '/block', {}, 201);
    const hidden = await api(a, 'GET', '/posts/' + post.post.id);
    assert.equal(hidden.post.like_count, 0);
    assert.equal(hidden.post.comment_count, 0);
    assert.equal((await api(a, 'GET', '/posts/' + post.post.id + '/comments')).comments.length, 0);
    assert.equal((await api(a, 'GET', '/reviews?venue_id=' + venue)).reviews.length, 0);
    assert.equal((await api(a, 'GET', '/notifications')).notifications.filter(n => n.actor_id === b.id).length, 0);
    assert.equal((await api(b, 'GET', '/posts/feed')).items.some(item => item.id === post.post.id), false);
    const other = await api(c, 'POST', '/posts', { body: 'C is out', audience: 'public' }, 201);
    assert.equal((await api(a, 'GET', '/posts/feed')).items.some(item => item.id === other.post.id), true);
    await api(a, 'POST', '/users/' + c.id + '/mute', {}, 201);
    assert.equal((await api(a, 'GET', '/posts/feed')).items.some(item => item.id === other.post.id), false);
    assert.equal((await api(c, 'GET', '/posts/feed')).items.some(item => item.id === post.post.id), true);
    assert.equal((await api(a, 'GET', '/users/muted')).muted[0].id, c.id);
    assert.equal((await api(c, 'GET', '/posts/feed')).items.some(item => item.kind === 'checkin' && item.user_id === a.id), true);
    await api(a, 'PATCH', '/users/me/settings', { visits_visibility: 'private' });
    assert.equal((await api(c, 'GET', '/posts/feed')).items.some(item => item.kind === 'checkin' && item.user_id === a.id), false);
    const ownVisits = await api(a, 'GET', '/checkins');
    assert.equal(ownVisits.checkins.length, 1);
  });
});
