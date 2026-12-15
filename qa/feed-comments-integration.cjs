'use strict';
const assert = require('node:assert/strict');
module.exports = async function ({ api, pool, check, crypto }) {
  const suffix = crypto.randomBytes(4).toString('hex');
  const auth = require('../src/middleware/auth');
  async function make(role) {
    const user = (await pool.query(
      "INSERT INTO users(email,username,display_name,email_verified_at,verified_email,allow_messages,saved_visibility) VALUES($1::text,$2,$3,NOW(),$1::text,'friends','private') RETURNING id,auth_version",
      [role + '.' + suffix + '@example.invalid', 'feed_' + role + '_' + suffix, 'Feed ' + role]
    )).rows[0];
    return { user, token: auth.generateToken(user) };
  }
  const author = await make('author');
  const friend = await make('friend');
  const stranger = await make('stranger');
  await pool.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),$1,'accepted')", [author.user.id, friend.user.id]);
  const venue = crypto.randomUUID();
  await pool.query("INSERT INTO venues(id,name,slug,type,is_active) VALUES($1,$2,$3,'cafe',true)", [venue, 'Feed fixture cafe ' + suffix, 'feed-cafe-' + suffix]);

  await check('friends see opted-in saves and shared plans; strangers and blocks do not', async () => {
    await pool.query("UPDATE users SET saved_visibility='friends' WHERE id=$1", [author.user.id]);
    await api('POST', '/favorites/' + venue, {}, author.token);
    const before = await api('GET', '/posts/feed?scope=friends', undefined, friend.token);
    assert(before.items.some(item => item.kind === 'save' && item.user_id === author.user.id && item.venue_id === venue));
    assert(!(await api('GET', '/posts/feed?scope=all', undefined, stranger.token)).items.some(item => item.kind === 'save' && item.user_id === author.user.id));
    const room = (await api('POST', '/rooms', { name: 'Feed plan ' + suffix, client_id: crypto.randomUUID() }, author.token, 201)).room;
    assert(!(await api('GET', '/posts/feed?scope=friends', undefined, friend.token)).items.some(item => item.kind === 'plan' && item.id === room.id));
    await api('POST', '/rooms/' + room.id + '/invitations', { user_id: friend.user.id }, author.token);
    await api('PUT', '/rooms/' + room.id + '/invitation', { response: 'accepted' }, friend.token);
    assert((await api('GET', '/posts/feed?scope=friends', undefined, friend.token)).items.some(item => item.kind === 'plan' && item.id === room.id));
    assert(!(await api('GET', '/posts/feed?scope=all', undefined, stranger.token)).items.some(item => item.kind === 'plan' && item.id === room.id));
    await pool.query('UPDATE users SET is_private=true WHERE id=$1', [author.user.id]);
    assert(!(await api('GET', '/posts/feed?scope=all', undefined, stranger.token)).items.some(item => item.user_id === author.user.id));
    await pool.query('UPDATE users SET is_private=false WHERE id=$1', [author.user.id]);
    await api('POST', '/users/' + author.user.id + '/block', {}, friend.token, 201);
    assert(!(await api('GET', '/posts/feed?scope=friends', undefined, friend.token)).items.some(item => item.user_id === author.user.id));
    await api('DELETE', '/users/' + author.user.id + '/block', undefined, friend.token);
  });

  await check('comments can be replied to, edited, liked, and deleted by their author', async () => {
    const post = (await api('POST', '/posts', { body: 'Feed comment post ' + suffix, audience: 'public', client_id: crypto.randomUUID() }, author.token, 201)).post;
    const top = (await api('POST', '/posts/' + post.id + '/comments', { body: 'Top comment', client_id: crypto.randomUUID() }, friend.token, 201)).comment;
    const reply = (await api('POST', '/posts/' + post.id + '/comments', { body: 'A reply', parent_id: top.id, client_id: crypto.randomUUID() }, author.token, 201)).comment;
    assert.equal(reply.parent_id, top.id);
    await api('POST', '/posts/' + post.id + '/comments', { body: 'Nested too far', parent_id: reply.id, client_id: crypto.randomUUID() }, friend.token, 400);
    const edited = await api('PATCH', '/posts/' + post.id + '/comments/' + top.id, { body: 'Edited comment', revision: top.revision || 1 }, friend.token);
    assert.equal(edited.comment.body, 'Edited comment');
    assert.equal(edited.comment.revision, (top.revision || 1) + 1);
    await api('PATCH', '/posts/' + post.id + '/comments/' + top.id, { body: 'Stale', revision: top.revision || 1 }, friend.token, 409);
    const liked = await api('POST', '/posts/' + post.id + '/comments/' + top.id + '/like', {}, author.token);
    assert.equal(liked.liked, true);
    assert.equal(liked.like_count, 1);
    const listed = await api('GET', '/posts/' + post.id + '/comments', undefined, stranger.token);
    assert(listed.comments.some(row => row.id === reply.id && row.parent_id === top.id));
    await api('DELETE', '/posts/' + post.id + '/comments/' + reply.id, undefined, author.token);
    assert(!(await api('GET', '/posts/' + post.id + '/comments', undefined, stranger.token)).comments.some(row => row.id === reply.id));
  });
};
