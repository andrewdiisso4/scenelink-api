'use strict';
// Called only by the guarded real HTTP/SQL localhost integration harness.
const assert = require('node:assert/strict');
module.exports = async function dmRequests({ api, pool, check, crypto }) {
  const launchAuth = require('../src/launch/router').authLimit;
  if (launchAuth) launchAuth.resetKey('127.0.0.1');
  const suffix = crypto.randomBytes(4).toString('hex'), accounts = [];
  await check('new accounts default to friends-only messages', async () => {
    for (const role of ['sender', 'recipient', 'closed']) {
      const user = await api('POST', '/auth/signup', { email: `${role}.${suffix}@example.invalid`, username: `dm_${role}_${suffix}`, display_name: 'Local DM ' + role, password: 'Isolated message QA password 123' }, null, 201);
      assert.equal(user.user.allow_messages, 'friends');
      accounts.push(user);
      await pool.query('UPDATE users SET email_verified_at=NOW(),verified_email=lower(email) WHERE id=$1', [user.user.id]);
    }
  });
  const [sender, recipient, closed] = accounts;
  await check('a non-friend lands in requests, and a group stays with accepted friends', async () => {
    const opened = await api('POST', '/conversations', { user_id: recipient.user.id }, sender.token, 201);
    assert.equal(opened.conversation.request_status, 'pending');
    assert.equal(opened.conversation.request_for, recipient.user.id);
    const cid = opened.conversation.id;
    await api('POST', '/conversations/' + cid + '/messages', { body: 'Outside your friends', client_id: crypto.randomUUID() }, sender.token, 201);
    assert.equal((await api('GET', '/conversations', undefined, recipient.token)).conversations.some(row => row.id === cid), false);
    assert.equal((await api('GET', '/conversations?box=requests', undefined, recipient.token)).conversations[0].id, cid);
    assert.equal((await api('GET', '/conversations/unread-count', undefined, recipient.token)).requests, 1);
    await api('POST', '/conversations/' + cid + '/messages', { body: 'Too soon', client_id: crypto.randomUUID() }, recipient.token, 403);
    await api('POST', '/conversations/' + cid + '/request', { action: 'accept' }, recipient.token);
    const reply = await api('POST', '/conversations/' + cid + '/messages', { body: 'Now we can talk', client_id: crypto.randomUUID() }, recipient.token, 201);
    const deleted = await api('DELETE', '/conversations/' + cid + '/messages/' + reply.message.id, { revision: reply.message.revision }, recipient.token);
    assert.equal(deleted.message.body, null);
    await api('PATCH', '/users/me/settings', { allow_messages: 'none' }, closed.token);
    await api('POST', '/conversations', { user_id: closed.user.id }, sender.token, 403);
    await api('POST', '/conversations', { user_ids: [recipient.user.id], title: 'Before friendship' }, sender.token, 403);
    const friendship = await api('POST', '/friends/request', { user_id: recipient.user.id }, sender.token);
    await api('POST', '/friends/accept', { friendship_id: friendship.friendship_id }, recipient.token);
    const group = await api('POST', '/conversations', { user_ids: [recipient.user.id], title: 'Friday table' }, sender.token, 201);
    assert.equal(group.conversation.is_group, true);
    assert.equal((await api('PATCH', '/conversations/' + group.conversation.id, { title: 'Saturday table' }, sender.token)).conversation.title, 'Saturday table');
    await api('POST', '/conversations/' + group.conversation.id + '/leave', {}, recipient.token);
    const remaining = await api('GET', '/conversations/' + group.conversation.id + '/messages', undefined, sender.token);
    assert.equal(remaining.participants.some(person => person.id === recipient.user.id), false);
    await api('POST', '/users/' + sender.user.id + '/block', {}, recipient.token, 201);
    await api('POST', '/conversations/' + cid + '/messages', { body: 'Blocked', client_id: crypto.randomUUID() }, sender.token, 404);
  });
};
