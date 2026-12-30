'use strict';
// Self-reported "Mark reserved" tracking on private plan stops (migration 058).
// Not a provider booking integration: provider_reservations must stay false.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Pool } = require('pg');
const { PGlite } = require('@electric-sql/pglite');
const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { pg_trgm } = require('@electric-sql/pglite/contrib/pg_trgm');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const Rooms = require('../src/launch/rooms');
const root = path.resolve(__dirname, '..');
const readMig = (m) => fs.readFileSync(path.join(root, 'migrations', m), 'utf8');

test('unit: parseStopReservation validation and reservationIcsNote formatting', () => {
  assert.deepEqual(Rooms.parseStopReservation({ reserved: false, confirmation_code: 'ignored' }), { reserved: false });
  assert.deepEqual(Rooms.parseStopReservation({ reserved: true }), { reserved: true, code: null, provider: null, time: null, party: null });
  assert.deepEqual(
    Rooms.parseStopReservation({ reserved: true, confirmation_code: '  ABC123 ', reservation_time: '19:30', party_size: 4, provider: 'Resy' }),
    { reserved: true, code: 'ABC123', provider: 'Resy', time: '19:30', party: 4 }
  );
  assert.equal(Rooms.parseStopReservation({ reserved: true, party_size: '12' }).party, 12);
  assert.equal(Rooms.parseStopReservation({ reserved: true, confirmation_code: 'x'.repeat(64) }).code.length, 64);
  for (const bad of [{}, { reserved: 'true' }, { reserved: 1 }]) assert.throws(() => Rooms.parseStopReservation(bad), /reserved: true/);
  assert.throws(() => Rooms.parseStopReservation({ reserved: true, confirmation_code: 'x'.repeat(65) }), /confirmation number/);
  assert.throws(() => Rooms.parseStopReservation({ reserved: true, confirmation_code: 42 }), /must be text/);
  assert.throws(() => Rooms.parseStopReservation({ reserved: true, confirmation_code: 'AB\nC' }), /confirmation number/);
  assert.throws(() => Rooms.parseStopReservation({ reserved: true, provider: 'p'.repeat(41) }), /provider/);
  for (const bad of ['7:30', '24:00', '19:60', '1930', 1930]) assert.throws(() => Rooms.parseStopReservation({ reserved: true, reservation_time: bad }), /reservation time/);
  for (const bad of [0, 100, 2.5, -1, 'four', '1.5', true]) assert.throws(() => Rooms.parseStopReservation({ reserved: true, party_size: bad }), /Party size/);

  assert.equal(Rooms.reservationIcsNote({ reservation_status: null }), '');
  assert.equal(Rooms.reservationIcsNote({}), '');
  assert.equal(Rooms.reservationIcsNote({ reservation_status: 'reserved' }), ' (Reserved (self-reported))');
  assert.equal(
    Rooms.reservationIcsNote({ reservation_status: 'reserved', reservation_booked_provider: 'OpenTable', reservation_time: '19:30', reservation_party_size: 4, reservation_code: 'ABC123' }),
    ' (Reserved (self-reported) · OpenTable · 19:30 · Party of 4 · Conf #ABC123)'
  );
  const ics = Rooms.buildPlanIcs({
    id: 'a0000000-abcd-4000-8000-000000000001', name: 'Plan', event_date: '2026-12-18',
    options: [
      { venue_id: 'v1', name: 'Stop One', start_time: '19:00', reservation_status: 'reserved', reservation_time: '19:30', reservation_party_size: 4, reservation_code: 'A,B;C' },
      { venue_id: 'v2', name: 'Stop Two', start_time: '21:30' },
    ],
  });
  const unfolded = ics.replace(/\r\n /g, '');
  assert.match(unfolded, /1\. 19:00 Stop One \(Reserved \(self-reported\) · 19:30 · Party of 4 · Conf #A\\,B\\;C\)/);
  assert.doesNotMatch(unfolded, /Stop Two \(Reserved/);
});

test('provider_reservations stays false (no live provider booking integration)', () => {
  const src = fs.readFileSync(path.join(root, 'src/launch/router.js'), 'utf8');
  assert.match(src, /provider_reservations:false/);
  assert.doesNotMatch(src, /provider_reservations:true/);
});

async function startDb(t, { withMigration058 }) {
  const db = await PGlite.create({ extensions: { uuid_ossp, pg_trgm, pgcrypto } });
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 10 });
  await socket.start();
  const pool = new Pool({ connectionString: 'postgresql://postgres@' + socket.getServerConn() + '/postgres', max: 4 });
  t.after(async () => { await pool.end(); await socket.stop(); await db.close(); });
  await pool.query(fs.readFileSync(path.join(root, 'src/config/schema.sql'), 'utf8'));
  await pool.query(fs.readFileSync(path.join(root, 'src/migrations/003_compliance_push.sql'), 'utf8'));
  const migOrder = [
    '002_social_v1.sql', '003_phase6e_user_blocks.sql', '004_phase8_launch_completion.sql',
    '005_phase8c_search_social_completion.sql', '006_phase9a_social_completion.sql',
    '007_launch_social_integrity.sql', '008_connected_decision_rooms.sql',
    '009_launch_account_compatibility.sql', '010_email_ownership.sql',
    '012_event_rsvps.sql', '013_social_profile_messaging.sql',
    '016_private_list_invitations.sql', '025_social_graph.sql',
    '026_event_locations.sql', '027_plan_itinerary.sql', '033_social_privacy_mute.sql',
    '056_plan_attendance_rsvp.sql',
  ];
  for (const m of migOrder) await pool.query(readMig(m));
  if (withMigration058) {
    await pool.query(readMig('058_plan_stop_reservation_tracking.sql'));
    await pool.query(readMig('058_plan_stop_reservation_tracking.sql')); // idempotent
  }

  const U_OWNER = '10000000-0000-4000-8000-000000000001';
  const U_FRIEND = '10000000-0000-4000-8000-000000000002';
  const U_OUTSIDER = '10000000-0000-4000-8000-000000000003';
  const U_PENDING = '10000000-0000-4000-8000-000000000004';
  const V1 = '20000000-0000-4000-8000-000000000001';
  const V2 = '20000000-0000-4000-8000-000000000002';
  for (const [id, uname, name] of [[U_OWNER, 'fictional_owner', 'Fictional Owner'], [U_FRIEND, 'fictional_friend', 'Fictional Friend'], [U_OUTSIDER, 'fictional_outsider', 'Fictional Outsider'], [U_PENDING, 'fictional_pending', 'Fictional Pending']]) {
    await pool.query("INSERT INTO users(id,username,email,password_hash,display_name,is_active,email_verified_at) VALUES($1,$2,$3,'x',$4,true,NOW())", [id, uname, uname + '@example.test', name]);
  }
  for (const f of [U_FRIEND, U_PENDING]) await pool.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),$1,'accepted')", [U_OWNER, f]);
  await pool.query("INSERT INTO venues(id,name,slug,type,category,neighborhood,address,city,lat,lng,is_active,resy_url) VALUES($1,'Fictional Resy Bistro','fictional-resy-bistro','restaurant','dining','Back Bay','100 Newbury St','Boston',42.35,-71.07,true,'https://resy.com/cities/bos/fictional-resy-bistro')", [V1]);
  await pool.query("INSERT INTO venues(id,name,slug,type,category,neighborhood,address,city,lat,lng,is_active,website) VALUES($1,'Fictional Jazz Club','fictional-jazz-club','bar','nightlife','South End','200 Tremont St','Boston',42.345,-71.068,true,'https://fictional-jazz.example/reserve')", [V2]);

  const app = express();
  app.use(express.json());
  const router = express.Router();
  const auth = {
    requireAuth: (req, res, next) => { const uid = req.headers['x-test-user']; if (!uid) return res.status(401).json({ error: 'Auth required' }); req.user = { id: uid }; next(); },
    requireAdmin: (req, res, next) => next(),
    optionalAuth: (req, res, next) => { const uid = req.headers['x-test-user']; if (uid) req.user = { id: uid }; next(); },
  };
  Rooms.install({ router, pool, auth, write: (req, res, next) => next() });
  app.use('/api', router);
  app.use((err, req, res, next) => { res.status(err.status || 500).json({ error: err.message, code: err.code }); });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  async function api(method, urlPath, userId, body) {
    const res = await fetch(baseUrl + urlPath, {
      method,
      headers: { ...(userId ? { 'x-test-user': userId } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('application/json') ? await res.json() : await res.text() };
  }
  return { pool, api, U_OWNER, U_FRIEND, U_OUTSIDER, U_PENDING, V1, V2 };
}

test('integration (PGlite): migration 058, save/edit/clear stop reservations, validation, permissions, .ics, no PII', async (t) => {
  const { pool, api, U_OWNER, U_FRIEND, U_OUTSIDER, U_PENDING, V1, V2 } = await startDb(t, { withMigration058: true });
  assert.equal((await pool.query("SELECT version FROM launch_schema_versions WHERE version='plan-stop-reservation-tracking-2026-12-22'")).rows.length, 1);
  const cols = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='launch_room_options' AND column_name LIKE 'reservation_%'");
  assert.deepEqual(cols.rows.map(r => r.column_name).sort(), ['reservation_code', 'reservation_confirmed_at', 'reservation_confirmed_by', 'reservation_party_size', 'reservation_provider', 'reservation_status', 'reservation_time']);

  const created = await api('POST', '/api/rooms', U_OWNER, { name: 'Reservation Night', event_date: '2026-12-20' });
  assert.equal(created.status, 201);
  const rid = created.data.room.id;
  assert.equal((await api('POST', '/api/rooms/' + rid + '/invitations', U_OWNER, { user_id: U_FRIEND })).status, 200);
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/invitation', U_FRIEND, { response: 'accepted' })).status, 200);
  assert.equal((await api('POST', '/api/rooms/' + rid + '/invitations', U_OWNER, { user_id: U_PENDING })).status, 200);
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/options/' + V1, U_OWNER, { start_time: '19:00' })).status, 200);
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/options/' + V2, U_OWNER, { start_time: '21:30' })).status, 200);

  const rev = async (user = U_OWNER) => (await api('GET', '/api/rooms/' + rid, user)).data.room.revision;
  const put = (user, vid, body) => api('PUT', '/api/rooms/' + rid + '/options/' + vid + '/reservation', user, body);

  // Defaults: nothing reserved, tracking available, external link provider unchanged
  const initial = await api('GET', '/api/rooms/' + rid, U_OWNER);
  const s1 = initial.data.room.options[0];
  assert.equal(s1.reservation_tracking_available, true);
  assert.equal(s1.reservation_status, null);
  assert.equal(s1.reservation_code, null);
  assert.equal(s1.reservation_provider, 'Resy');

  // Save (by accepted friend)
  const save = await put(U_FRIEND, V1, { reserved: true, confirmation_code: 'ABC123', reservation_time: '19:30', party_size: 4, provider: 'Resy', revision: await rev() });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.equal(save.data.ok, true);
  assert.equal(save.data.stop.reservation_status, 'reserved');
  assert.equal(save.data.stop.reservation_code, 'ABC123');
  assert.equal(save.data.stop.reservation_time, '19:30');
  assert.equal(save.data.stop.reservation_party_size, 4);
  assert.equal(save.data.stop.reservation_booked_provider, 'Resy');
  assert.equal(save.data.stop.reservation_confirmed_by, U_FRIEND);
  assert.equal(save.data.stop.reservation_confirmed_by_name, 'Fictional Friend');
  assert.equal(save.data.stop.reservation_confirmed_by_handle, 'fictional_friend');
  assert.ok(save.data.stop.reservation_confirmed_at);
  assert.equal(save.data.stop.reservation_provider, 'Resy');
  assert.ok(!JSON.stringify(save.data).includes('@example.test'), 'no emails in response');

  const ownerView = await api('GET', '/api/rooms/' + rid, U_OWNER);
  assert.equal(ownerView.data.room.options[0].reservation_code, 'ABC123');
  assert.equal(ownerView.data.room.options[1].reservation_status, null);
  assert.ok(!JSON.stringify(ownerView.data).includes('@example.test'), 'no emails in room response');

  // .ics includes reservation details
  const ics = await api('GET', '/api/rooms/' + rid + '/calendar.ics', U_OWNER);
  assert.equal(ics.status, 200);
  assert.match(ics.data.replace(/\r\n /g, ''), /\(Reserved \(self-reported\) · Resy · 19:30 · Party of 4 · Conf #ABC123\)/);

  // Edit (owner)
  const edit = await put(U_OWNER, V1, { reserved: true, confirmation_code: 'XYZ-9', reservation_time: '20:00', party_size: 6, revision: await rev() });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.stop.reservation_code, 'XYZ-9');
  assert.equal(edit.data.stop.reservation_time, '20:00');
  assert.equal(edit.data.stop.reservation_party_size, 6);
  assert.equal(edit.data.stop.reservation_booked_provider, null);
  assert.equal(edit.data.stop.reservation_confirmed_by, U_OWNER);

  // Validation
  const r0 = await rev();
  for (const body of [
    {}, { reserved: 'yes' },
    { reserved: true, confirmation_code: 'c'.repeat(65) },
    { reserved: true, reservation_time: '25:00' },
    { reserved: true, party_size: 0 }, { reserved: true, party_size: 100 }, { reserved: true, party_size: 2.5 },
    { reserved: true, provider: 'p'.repeat(41) },
  ]) {
    const bad = await put(U_OWNER, V1, { ...body, revision: r0 });
    assert.equal(bad.status, 400, JSON.stringify({ body, res: bad.data }));
  }
  assert.equal(await rev(), r0, 'rejected writes do not bump revision');
  assert.equal((await api('GET', '/api/rooms/' + rid, U_OWNER)).data.room.options[0].reservation_code, 'XYZ-9');

  // Revision checks
  assert.equal((await put(U_OWNER, V1, { reserved: true })).status, 428);
  assert.equal((await put(U_OWNER, V1, { reserved: true, revision: r0 - 1 })).status, 409);

  // Permissions
  assert.equal((await put(null, V1, { reserved: true, revision: r0 })).status, 401);
  assert.equal((await put(U_OUTSIDER, V1, { reserved: true, revision: r0 })).status, 404);
  assert.equal((await put(U_PENDING, V1, { reserved: true, revision: r0 })).status, 404);
  assert.equal((await put(U_OUTSIDER, V1, { reserved: false, revision: r0 })).status, 404);
  const missingStop = await put(U_OWNER, '20000000-0000-4000-8000-000000000099', { reserved: true, revision: r0 });
  assert.equal(missingStop.status, 404);

  // Clear
  const clear = await put(U_FRIEND, V1, { reserved: false, revision: await rev() });
  assert.equal(clear.status, 200);
  assert.equal(clear.data.reserved, false);
  assert.equal(clear.data.stop.reservation_status, null);
  assert.equal(clear.data.stop.reservation_code, null);
  assert.equal(clear.data.stop.reservation_confirmed_by, null);
  const afterClear = await api('GET', '/api/rooms/' + rid + '/calendar.ics', U_OWNER);
  assert.doesNotMatch(afterClear.data, /Reserved (self-reported) ·/);

  // Confirmed (venue selected) plans still allow tracking; cancelled plans do not
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/decision', U_OWNER, { venue_id: V2, revision: await rev() })).status, 200);
  const confirmedSave = await put(U_OWNER, V2, { reserved: true, party_size: 2, revision: await rev() });
  assert.equal(confirmedSave.status, 200, JSON.stringify(confirmedSave.data));
  assert.equal(confirmedSave.data.stop.reservation_status, 'reserved');
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/state', U_OWNER, { state: 'cancelled', revision: await rev() })).status, 200);
  assert.equal((await put(U_OWNER, V2, { reserved: false, revision: await rev() })).status, 409);
});

test('integration (PGlite): without migration 058, plan reads still work and writes report unavailable', async (t) => {
  const { api, U_OWNER, V1 } = await startDb(t, { withMigration058: false });
  const created = await api('POST', '/api/rooms', U_OWNER, { name: 'Pre-migration plan', event_date: '2026-12-20' });
  assert.equal(created.status, 201);
  const rid = created.data.room.id;
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/options/' + V1, U_OWNER, { start_time: '19:00' })).status, 200);
  const got = await api('GET', '/api/rooms/' + rid, U_OWNER);
  assert.equal(got.status, 200);
  assert.equal(got.data.room.options[0].reservation_tracking_available, false);
  assert.equal(got.data.room.options[0].reservation_status, null);
  assert.equal((await api('GET', '/api/rooms/' + rid + '/calendar.ics', U_OWNER)).status, 200);
  const put = await api('PUT', '/api/rooms/' + rid + '/options/' + V1 + '/reservation', U_OWNER, { reserved: true, revision: got.data.room.revision });
  assert.equal(put.status, 503);
});
