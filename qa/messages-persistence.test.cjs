'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {randomUUID, randomBytes} = require('node:crypto'), {once} = require('node:events');
const express = require('express'), jwt = require('jsonwebtoken');
const {PGlite} = require('@electric-sql/pglite');
const {uuid_ossp} = require('@electric-sql/pglite/contrib/uuid_ossp');
const {pg_trgm} = require('@electric-sql/pglite/contrib/pg_trgm');
const {pgcrypto} = require('@electric-sql/pglite/contrib/pgcrypto');
const messages = require('../src/launch/messages'), people = require('../src/launch/people');
const {makeAuth} = require('../src/launch/session');

test('canonical messages persist across authenticated clients and enforce read, retry and blocking boundaries', async t => {
  // Actual HTTP/JWT handlers and repository migrations on isolated PostgreSQL WASM.
  // Sequential transactions here do not establish native PostgreSQL concurrency.
  const db = await PGlite.create({extensions: {uuid_ossp, pg_trgm, pgcrypto}}); let server;
  t.after(async () => { if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); await db.close(); });
  const root = path.resolve(__dirname, '..');
  await db.exec(fs.readFileSync(path.join(root, 'src/config/schema.sql'), 'utf8'));
  const migrations = ['migrations', 'src/migrations'].flatMap(dir => fs.readdirSync(path.join(root, dir))
    .filter(file => /^(002_|003_|004_|005_|006_|007_|008_|009_|010_|011_|012_|013_|014_|016_|018_).*\.sql$/.test(file))
    .map(file => path.join(root, dir, file))).sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
  for (const file of migrations) await db.exec(fs.readFileSync(file, 'utf8'));
  const query = (sql, values) => db.query(sql, values), pool = {query, connect: async () => ({query, release() {}})};
  const auth = makeAuth({jwt, pool, secret: randomBytes(48).toString('hex')});
  const pass = (_req, _res, next) => next(), router = express.Router();
  messages.install({router, pool, auth, write: pass});
  people.install({router, pool, auth, write: pass});
  const app = express(); app.use(express.json()); app.use('/api', router);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  async function account() {
    const id = randomUUID(), email = id + '@example.invalid';
    const user = (await query(`INSERT INTO users(id,email,username,display_name,allow_messages,email_verified_at,verified_email)
      VALUES($1,$2::text,$3,$4,'everyone',NOW(),$2::text) RETURNING *`, [id, email, 'msg_' + id.slice(0, 8), 'Fictional message participant'])).rows[0];
    return {...user, token: auth.generateToken(user)};
  }
  async function api(actor, method, route, body, expected = 200) {
    const response = await fetch(base + route, {method, headers: {'Content-Type': 'application/json', ...(actor ? {Authorization: 'Bearer ' + actor.token} : {})}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    const data = await response.json(); assert.equal(response.status, expected, method + ' ' + route + ': ' + JSON.stringify(data));
    assert.match(response.headers.get('cache-control'), /no-store/); return data;
  }
  const sender = await account(), recipient = await account(), outsider = await account();
  let cid, original, allIds;
  const thread = suffix => '/conversations/' + cid + suffix;

  await t.test('independent clients reuse a stored direct thread and outsiders cannot read it', async () => {
    cid = (await api(sender, 'POST', '/conversations', {user_id: recipient.id}, 201)).conversation.id;
    const reused = await api(recipient, 'POST', '/conversations', {user_id: sender.id});
    assert.equal(reused.conversation.id, cid); assert.equal(reused.existing, true);
    assert.equal((await query('SELECT count(*)::int n FROM conversations WHERE id=$1', [cid])).rows[0].n, 1);
    await api(null, 'GET', thread('/messages'), undefined, 401);
    await api(outsider, 'GET', thread('/messages'), undefined, 404);
    await api(outsider, 'GET', thread('/changes?after_seq=0'), undefined, 404);
    assert.deepEqual((await api(recipient, 'GET', thread('/messages'))).messages, []);
  });

  await t.test('send readback and replay survive a fresh JWT with exactly one message and notification', async () => {
    original = {client_id: randomUUID(), body: 'Persisted fictional message 🗨️'};
    const sent = (await api(sender, 'POST', thread('/messages'), original, 201)).message;
    assert.equal(sent.id, original.client_id); assert.equal(sent.sender_id, sender.id); assert.equal(sent.conversation_id, cid);
    assert.equal(sent.body, original.body); assert.equal(sent.revision, 1); assert.equal(sent.send_body_hash, undefined);
    sender.token = auth.generateToken(sender); recipient.token = auth.generateToken(recipient);
    const replay = await api(sender, 'POST', thread('/messages'), original);
    assert.equal(replay.replayed, true); assert.equal(replay.message.id, sent.id);
    assert.deepEqual((await api(recipient, 'GET', thread('/messages'))).messages.map(row => [row.id, row.body]), [[sent.id, original.body]]);
    assert.equal((await query('SELECT count(*)::int n FROM messages WHERE id=$1', [sent.id])).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int n FROM notifications WHERE data->>'message_id'=$1", [sent.id])).rows[0].n, 1);
    await api(sender, 'POST', thread('/messages'), {...original, body: 'Changed retry content'}, 409);
    await api(recipient, 'POST', thread('/messages'), original, 409);
    assert.equal((await api(recipient, 'GET', '/conversations/unread-count')).unread, 1);
  });

  await t.test('cursor history and version updates cover tied timestamps without duplicated or missing rows', async () => {
    allIds = [original.client_id];
    for (let index = 0; index < 4; index++) {
      const id = randomUUID(); allIds.push(id);
      await api(sender, 'POST', thread('/messages'), {client_id: id, body: 'Fictional history ' + index}, 201);
    }
    await query("UPDATE messages SET created_at='2040-03-02T12:00:00.000001Z'::timestamptz WHERE conversation_id=$1", [cid]);
    const seen = []; let cursor;
    do {
      const page = await api(recipient, 'GET', thread('/messages?limit=2' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')));
      seen.unshift(...page.messages.map(row => row.id));
      assert(page.messages.every(row => row.created_at === '2040-03-02T12:00:00.000001Z'));
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor);
    assert.deepEqual(seen, [...allIds].sort()); assert.equal(new Set(seen).size, 5);
    const changed = []; let sequence = '0', more;
    do {
      const page = await api(recipient, 'GET', thread('/changes?after_seq=' + sequence + '&limit=2'));
      changed.push(...page.messages.map(row => row.id)); assert(BigInt(page.next_seq) > BigInt(sequence));
      sequence = page.next_seq; more = page.has_more;
    } while (more);
    assert.deepEqual(changed, allIds); assert.equal(new Set(changed).size, 5);
  });

  await t.test('read positions remain monotonic, exclude undisplayed later messages and expose only opted-in receipts', async () => {
    const sorted = [...allIds].sort(), through = sorted[1];
    assert.equal((await api(recipient, 'GET', '/conversations/unread-count')).unread, 5);
    assert.equal((await api(sender, 'GET', thread('/messages'))).read_receipts.some(row => row.user_id === recipient.id), false);
    const read = await api(recipient, 'POST', thread('/read'), {through_id: through}); assert.equal(read.through_id, through);
    assert.equal((await api(recipient, 'GET', '/conversations/unread-count')).unread, 3);
    assert.equal((await api(recipient, 'POST', thread('/read'), {through_id: sorted[0]})).through_id, through);
    assert.equal((await api(recipient, 'GET', '/conversations')).conversations.find(row => row.id === cid).unread_count, 3);
    const notices = (await query("SELECT data->>'message_id' id,read_at FROM notifications WHERE user_id=$1 AND ref_id=$2", [recipient.id, cid])).rows;
    assert(notices.filter(row => sorted.indexOf(row.id) <= 1).every(row => row.read_at));
    assert(notices.filter(row => sorted.indexOf(row.id) > 1).every(row => row.read_at === null));
    await api(recipient, 'PATCH', '/users/me/settings', {share_read_receipts: true});
    const receipt = (await api(sender, 'GET', thread('/changes?after_seq=5'))).read_receipts.find(row => row.user_id === recipient.id);
    assert.equal(receipt.last_read_message_id, through);
    await api(outsider, 'POST', thread('/read'), {through_id: through}, 404);
  });

  await t.test('privacy stops new sends while permitting exact retry readback; blocks hide every recipient surface', async () => {
    await api(recipient, 'PATCH', '/users/me/settings', {allow_messages: 'none'});
    assert.equal((await api(sender, 'GET', thread('/messages'))).can_send, false);
    assert.equal((await api(sender, 'POST', thread('/messages'), original)).replayed, true);
    const refusedId = randomUUID(); await api(sender, 'POST', thread('/messages'), {client_id: refusedId, body: 'Must not persist'}, 403);
    assert.equal((await query('SELECT id FROM messages WHERE id=$1', [refusedId])).rows.length, 0);
    const blocked = await api(recipient, 'POST', '/users/' + sender.id + '/block', {}, 201);
    assert.equal(blocked.success, true); assert.equal(blocked.blocked_id, sender.id);
    for (const actor of [sender, recipient]) {
      assert.equal((await api(actor, 'GET', '/conversations')).conversations.some(row => row.id === cid), false);
      assert.equal((await api(actor, 'GET', '/conversations/unread-count')).unread, 0);
      assert.equal((await api(actor, 'GET', thread('/messages'), undefined, 404)).code, 'CONVERSATION_UNAVAILABLE');
      await api(actor, 'GET', thread('/changes?after_seq=0'), undefined, 404);
    }
    await api(sender, 'POST', thread('/messages'), original, 404);
    const deleted = (await api(sender, 'DELETE', thread('/messages/' + original.client_id), {revision: 1})).message;
    assert.equal(deleted.body, null); assert(deleted.deleted_at); assert.equal(deleted.revision, 2);
    assert.equal((await query('SELECT body FROM messages WHERE id=$1', [original.client_id])).rows[0].body, '');
  });
});
