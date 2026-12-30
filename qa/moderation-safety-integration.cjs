'use strict';
// Block, mute, report, and private-content checks against the real API.
const assert = require('node:assert/strict');
module.exports = async function ({ api, pool, check, crypto }) {
  const suffix = crypto.randomBytes(4).toString('hex');
  async function make(role) {
    const user = (await pool.query(
      "INSERT INTO users(email,username,display_name,email_verified_at,verified_email,allow_messages) VALUES($1::text,$2,$3,NOW(),$1::text,'everyone') RETURNING id,auth_version,role",
      [role + '.' + suffix + '@example.invalid', 'mod_' + role + '_' + suffix, 'Moderation ' + role]
    )).rows[0];
    return { user, token: require('../src/middleware/auth').generateToken(user) };
  }
  const author = await make('author');
  const other = await make('other');
  const stranger = await make('stranger');
  await pool.query("UPDATE users SET role='admin' WHERE id=$1", [author.user.id]);

  let post, comment;
  await check('a report is stored and only an admin can review it', async () => {
    post = (await api('POST', '/posts', { body: 'Moderation fixture post ' + suffix, audience: 'public', client_id: crypto.randomUUID() }, other.token, 201)).post;
    comment = (await api('POST', '/posts/' + post.id + '/comments', { body: 'Fixture comment', client_id: crypto.randomUUID() }, stranger.token, 201)).comment;
    const filed = await api('POST', '/reports', { target_type: 'comment', target_id: comment.id, reason: 'spam', details: 'Fixture report' }, other.token, 201);
    assert.equal(filed.report.status, 'open');
    await api('GET', '/admin/reports', undefined, stranger.token, 403);
    const queue = await api('GET', '/admin/reports?status=open', undefined, author.token);
    assert(queue.reports.some(row => row.id === filed.report.id && row.target_type === 'comment'));
    const acted = await api('PATCH', '/admin/reports/' + filed.report.id, { status: 'actioned' }, author.token);
    assert.equal(acted.report.status, 'actioned');
    assert.equal(acted.report.action_taken, 'comment_removed');
    assert.equal((await pool.query('SELECT count(*)::int n FROM post_comments WHERE id=$1', [comment.id])).rows[0].n, 0);
    const again = await api('POST', '/reports', { target_type: 'post', target_id: post.id, reason: 'spam' }, stranger.token, 201);
    const dismissed = await api('PATCH', '/admin/reports/' + again.report.id, { status: 'dismissed' }, author.token);
    assert.equal(dismissed.report.status, 'dismissed');
    assert.equal((await api('GET', '/posts/' + post.id, undefined, stranger.token)).post.id, post.id);
  });

  await check('a block stops DMs, comments, and private profile content in both directions', async () => {
    await pool.query('UPDATE users SET is_private=true, bio=$2 WHERE id=$1', [other.user.id, 'Private bio ' + suffix]);
    const hidden = await api('GET', '/users/' + other.user.id, undefined, stranger.token);
    assert.equal(hidden.can_view, false);
    assert.equal(hidden.user.bio, null);
    await pool.query('UPDATE users SET is_private=false WHERE id=$1', [other.user.id]);
    await api('POST', '/posts/' + post.id + '/comments', { body: 'Visible before the block', client_id: crypto.randomUUID() }, stranger.token, 201);
    await api('POST', '/users/' + other.user.id + '/block', {}, stranger.token, 201);
    await api('GET', '/users/' + other.user.id, undefined, stranger.token, 404);
    await api('GET', '/users/' + stranger.user.id, undefined, other.token, 404);
    await api('POST', '/posts/' + post.id + '/comments', { body: 'Must not land', client_id: crypto.randomUUID() }, stranger.token, 404);
    await api('POST', '/conversations', { user_id: other.user.id }, stranger.token, 404);
    await api('POST', '/conversations', { user_id: stranger.user.id }, other.token, 404);
    const comments = await api('GET', '/posts/' + post.id + '/comments', undefined, other.token);
    assert(!comments.comments.some(row => row.user_id === stranger.user.id));
    const feed = await api('GET', '/posts/feed?scope=all', undefined, stranger.token);
    assert(!feed.items.some(item => item.user_id === other.user.id));
  });

  await check('a mute hides that member without blocking a message they still accept', async () => {
    await api('DELETE', '/users/' + other.user.id + '/block', undefined, stranger.token);
    await pool.query('UPDATE users SET is_private=false WHERE id=$1', [other.user.id]);
    await api('POST', '/users/' + other.user.id + '/mute', {}, stranger.token, 201);
    const feed = await api('GET', '/posts/feed?scope=all', undefined, stranger.token);
    assert(!feed.items.some(item => item.id === post.id));
    const thread = await api('POST', '/conversations', { user_id: other.user.id }, stranger.token, 201);
    const sent = await api('POST', '/conversations/' + thread.conversation.id + '/messages', { body: 'Mute is not a block', client_id: crypto.randomUUID() }, stranger.token, 201);
    assert.equal(sent.message.body, 'Mute is not a block');
  });
};
