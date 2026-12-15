'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { makeAuth } = require('../src/launch/session');
const messages = require('../src/launch/messages');

test('message requests and group membership stay inside the people who were allowed', async t => {
  const db = new PGlite();
  let server;
  t.after(async () => { if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); await db.close(); });
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY, email text, username text, display_name text, avatar_url text, role text DEFAULT 'user',
      is_private boolean NOT NULL DEFAULT false, allow_messages text NOT NULL DEFAULT 'friends', is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false, auth_version int DEFAULT 0, email_verified_at timestamptz, verified_email text, share_read_receipts boolean DEFAULT false
    );
    CREATE TABLE auth_revocations (token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE friendships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid, requester_id uuid, status text, UNIQUE(user_a_id, user_b_id));
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid, UNIQUE(blocker_id, blocked_id));
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, ref_type text, ref_id uuid, data jsonb, read_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_by uuid, is_group boolean DEFAULT false, title text,
      last_message_at timestamptz, message_version bigint NOT NULL DEFAULT 0, created_at timestamptz DEFAULT NOW(),
      request_status text, request_for uuid
    );
    CREATE TABLE conversation_participants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid, user_id uuid, joined_at timestamptz DEFAULT NOW(),
      last_read_at timestamptz, last_read_message_id uuid, member_role text NOT NULL DEFAULT 'member', left_at timestamptz,
      UNIQUE(conversation_id, user_id)
    );
    CREATE TABLE messages (
      id uuid PRIMARY KEY, conversation_id uuid, sender_id uuid, body text, send_body_hash text, change_seq bigint,
      revision int NOT NULL DEFAULT 1, edited_at timestamptz, deleted_at timestamptz, created_at timestamptz DEFAULT NOW()
    );
  `);
  const query = (text, values) => db.query(text, values);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const auth = makeAuth({ jwt, pool, secret: randomBytes(48).toString('hex') });
  const app = express(), router = express.Router();
  app.use(express.json());
  messages.install({ router, pool, auth, write: (_req, _res, next) => next() });
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function account(label, allow) {
    const id = randomUUID(), email = id + '@example.invalid';
    const user = (await db.query(`INSERT INTO users(id,email,username,display_name,allow_messages,email_verified_at,verified_email)
      VALUES($1,$2,$3,$4,$5,NOW(),$2) RETURNING *`, [id, email, label, label, allow])).rows[0];
    return { ...user, token: auth.generateToken(user) };
  }
  async function api(actor, method, route, body, expected = 200) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + actor.token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json();
    assert.equal(response.status, expected, method + ' ' + route + ' -> ' + JSON.stringify(result));
    return result;
  }
  const friends = async (a, b) => db.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),$1,'accepted')", [a.id, b.id]);

  const sender = await account('sender', 'friends');
  const recipient = await account('recipient', 'friends');
  const closed = await account('closed', 'none');
  const pal = await account('pal', 'friends');
  await friends(sender, pal);

  const request = await api(sender, 'POST', '/conversations', { user_id: recipient.id }, 201);
  assert.equal(request.conversation.request_status, 'pending');
  assert.equal(request.conversation.request_for, recipient.id);
  assert.equal((await api(sender, 'POST', '/conversations', { user_id: recipient.id })).existing, true);
  const hello = await api(sender, 'POST', '/conversations/' + request.conversation.id + '/messages', { body: 'Hello from outside your friends' }, 201);
  assert.equal((await api(recipient, 'GET', '/conversations')).conversations.some(row => row.id === request.conversation.id), false);
  const waiting = await api(recipient, 'GET', '/conversations?box=requests');
  assert.equal(waiting.conversations[0].id, request.conversation.id);
  assert.equal((await api(recipient, 'GET', '/conversations/unread-count')).requests, 1);
  assert.equal((await api(recipient, 'GET', '/conversations/unread-count')).unread, 0);
  await api(recipient, 'POST', '/conversations/' + request.conversation.id + '/messages', { body: 'Too soon' }, 403);
  await api(sender, 'POST', '/conversations', { user_id: closed.id }, 403);
  const declined = await api(recipient, 'POST', '/conversations/' + request.conversation.id + '/request', { action: 'decline' });
  assert.equal(declined.request_status, 'declined');
  await api(sender, 'POST', '/conversations/' + request.conversation.id + '/messages', { body: 'After decline' }, 403);
  assert.equal((await api(recipient, 'GET', '/conversations?box=requests')).conversations.length, 0);
  const reopened = await api(sender, 'POST', '/conversations', { user_id: recipient.id });
  assert.equal(reopened.existing, true);
  assert.equal(reopened.conversation.request_status, 'pending');
  await api(sender, 'POST', '/conversations/' + request.conversation.id + '/messages', { body: 'Trying again' }, 201);
  assert.equal((await api(recipient, 'GET', '/conversations?box=requests')).conversations.length, 1);

  const again = await account('again', 'friends');
  const second = await api(sender, 'POST', '/conversations', { user_id: again.id }, 201);
  await api(sender, 'POST', '/conversations/' + second.conversation.id + '/messages', { body: 'One request' }, 201);
  await api(again, 'POST', '/conversations/' + second.conversation.id + '/request', { action: 'accept' });
  const reply = await api(again, 'POST', '/conversations/' + second.conversation.id + '/messages', { body: 'Accepted' }, 201);
  assert.equal((await api(sender, 'GET', '/conversations/' + second.conversation.id + '/messages')).messages.at(-1).body, 'Accepted');
  const removed = await api(again, 'DELETE', '/conversations/' + second.conversation.id + '/messages/' + reply.message.id, { revision: reply.message.revision });
  assert.equal(removed.message.body, null);

  await api(sender, 'POST', '/conversations', { user_ids: [recipient.id], title: 'Not friends' }, 403);
  const group = await api(sender, 'POST', '/conversations', { user_ids: [pal.id], title: 'Friday' }, 201);
  assert.equal(group.conversation.is_group, true);
  assert.equal(group.conversation.title, 'Friday');
  const renamed = await api(sender, 'PATCH', '/conversations/' + group.conversation.id, { title: 'Saturday' });
  assert.equal(renamed.conversation.title, 'Saturday');
  await api(pal, 'PATCH', '/conversations/' + group.conversation.id, { title: 'Nope' }, 403);
  await friends(sender, recipient);
  await api(sender, 'POST', '/conversations/' + group.conversation.id + '/members', { user_id: recipient.id }, 201);
  await api(sender, 'DELETE', '/conversations/' + group.conversation.id + '/members/' + recipient.id);
  await api(pal, 'POST', '/conversations/' + group.conversation.id + '/leave', {});
  const left = await api(sender, 'GET', '/conversations/' + group.conversation.id + '/messages');
  assert.equal(left.participants.some(person => person.id === pal.id), false);
  assert.equal(left.conversation.member_role, 'owner');
  await db.query('INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)', [pal.id, sender.id]);
  await api(sender, 'POST', '/conversations', { user_id: pal.id }, 404);
  assert.equal(hello.message.body, 'Hello from outside your friends');
});
