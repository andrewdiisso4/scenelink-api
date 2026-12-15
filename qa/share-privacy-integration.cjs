'use strict';
const assert = require('node:assert/strict');
module.exports = async function sharePrivacy({ api, pool, check, crypto, req }) {
  const suffix = crypto.randomBytes(4).toString('hex');
  const auth = req('./src/middleware/auth');
  async function person(label) {
    const id = crypto.randomUUID();
    const email = label + '.' + suffix + '@example.invalid';
    const user = (await pool.query(`INSERT INTO users(id,email,username,display_name,password_hash,allow_messages,email_verified_at,verified_email,saved_visibility)
      VALUES($1,$2::text,$3,$4,'hash','everyone',NOW(),$2::text,'private') RETURNING id,auth_version`,
      [id, email, label + '_' + suffix, 'Share ' + label])).rows[0];
    return { user, token: auth.generateToken({ id: user.id, role: 'user', auth_version: user.auth_version || 0 }) };
  }
  const owner = await person('owner'), friend = await person('friend'), stranger = await person('stranger');
  await pool.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),$1,'accepted')", [owner.user.id, friend.user.id]);
  const venue = crypto.randomUUID();
  await pool.query('INSERT INTO venues(id,name,slug,is_active) VALUES($1,$2,$3,true)', [venue, 'Share fixture cafe', 'share-fixture-' + suffix]);
  await check('a plan link invites a friend and stays closed to everyone else', async () => {
    const secret = 'SECRET plan note ' + suffix;
    const room = (await api('POST', '/rooms', { name: 'Friday table', description: secret, client_id: crypto.randomUUID() }, owner.token, 201)).room;
    await api('POST', '/rooms/' + room.id + '/share', { user_id: stranger.user.id }, owner.token, 403);
    const shared = await api('POST', '/rooms/' + room.id + '/share', { user_id: friend.user.id }, owner.token, 201);
    assert.equal(shared.invited, true);
    assert.match(shared.link, /room_id=/);
    await api('GET', '/rooms/' + room.id, undefined, friend.token, 404);
    await api('GET', '/rooms/' + room.id, undefined, stranger.token, 404);
    const thread = (await api('GET', '/conversations/' + shared.conversation_id + '/messages', undefined, friend.token)).messages.find(row => row.id === shared.message_id);
    assert.match(thread.body, /Friday table/);
    assert.equal(thread.body.includes(secret), false);
    await api('PUT', '/rooms/' + room.id + '/invitation', { response: 'accepted' }, friend.token);
    assert.equal((await api('GET', '/rooms/' + room.id, undefined, friend.token)).room.name, 'Friday table');
    await api('PUT', '/rooms/' + room.id + '/invitation', { response: 'declined' }, stranger.token, 404);
  });
  await check('a private list is invited by message and a public list is only a link', async () => {
    const secret = 'SECRET list note ' + suffix;
    const list = (await api('POST', '/lists', { name: 'Quiet spots ' + suffix, description: secret, is_public: false, client_id: crypto.randomUUID() }, owner.token, 201)).list;
    await api('POST', '/lists/' + list.id + '/message', { user_id: stranger.user.id }, owner.token, 403);
    const shared = await api('POST', '/lists/' + list.id + '/message', { user_id: friend.user.id }, owner.token, 201);
    assert.equal(shared.invited, true);
    await api('GET', '/lists/' + list.id, undefined, stranger.token, 404);
    await api('GET', '/lists/' + list.id, undefined, friend.token, 404);
    const body = (await api('GET', '/conversations/' + shared.conversation_id + '/messages', undefined, friend.token)).messages.find(row => row.id === shared.message_id).body;
    assert.equal(body.includes(secret), false);
    const invite = (await api('GET', '/lists/invitations', undefined, friend.token)).invitations.find(row => row.id === list.id);
    await api('PUT', '/lists/' + list.id + '/invitation', { response: 'accepted', invitation_id: invite.invitation_id }, friend.token);
    assert.equal((await api('GET', '/lists/' + list.id, undefined, friend.token)).list.name, list.name);
  });
  await check('saved places follow the owner privacy setting in both the link and the message', async () => {
    await pool.query('INSERT INTO favorites(user_id,venue_id) VALUES($1,$2)', [owner.user.id, venue]);
    await api('GET', '/favorites/of/' + owner.user.id, undefined, friend.token, 404);
    await api('POST', '/favorites/share', { user_id: friend.user.id }, owner.token, 403);
    await pool.query("UPDATE users SET saved_visibility='friends' WHERE id=$1", [owner.user.id]);
    const visible = await api('GET', '/favorites/of/' + owner.user.id, undefined, friend.token);
    assert.equal(visible.favorites.length, 1);
    await api('GET', '/favorites/of/' + owner.user.id, undefined, stranger.token, 404);
    const shared = await api('POST', '/favorites/share', { user_id: friend.user.id }, owner.token, 201);
    const body = (await api('GET', '/conversations/' + shared.conversation_id + '/messages', undefined, friend.token)).messages.find(row => row.id === shared.message_id).body;
    assert.match(body, /saved=/);
    assert.equal(body.includes('Share fixture cafe'), false);
    await api('POST', '/favorites/share', { user_id: stranger.user.id }, owner.token, 403);
  });
};
