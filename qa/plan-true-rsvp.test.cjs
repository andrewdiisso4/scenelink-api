'use strict';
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
const Events = require('../src/launch/events');
const Notifications = require('../src/launch/notifications');

const root = path.resolve(__dirname, '..');

test('unit: normalizeRsvpStatus, rsvpSummary, stopBooking, and RFC 5545 buildPlanIcs', () => {
  assert.equal(Rooms.normalizeRsvpStatus('going'), 'going');
  assert.equal(Rooms.normalizeRsvpStatus('maybe'), 'maybe');
  assert.equal(Rooms.normalizeRsvpStatus('cant_go'), 'declined');
  assert.equal(Rooms.normalizeRsvpStatus('declined'), 'declined');
  assert.throws(() => Rooms.normalizeRsvpStatus('invalid'), /Choose going, maybe/);

  const sum = Rooms.rsvpSummary(
    { owner_rsvp_status: 'going' },
    [
      { status: 'accepted', rsvp_status: 'going' },
      { status: 'accepted', rsvp_status: 'maybe' },
      { status: 'accepted', rsvp_status: 'declined' },
      { status: 'accepted', rsvp_status: null },
      { status: 'pending', rsvp_status: null },
    ]
  );
  assert.deepEqual(sum, { going: 2, maybe: 1, cant_go: 1, pending: 1, total: 5 });

  const ot = Rooms.stopBooking({ is_active: true, opentable_url: 'https://www.opentable.com/r/fictional-boston' });
  assert.equal(ot.reservation_url, 'https://www.opentable.com/r/fictional-boston');
  assert.equal(ot.reservation_provider, 'OpenTable');

  const resy = Rooms.stopBooking({ is_active: true, resy_url: 'https://resy.com/cities/bos/fictional' });
  assert.equal(resy.reservation_url, 'https://resy.com/cities/bos/fictional');
  assert.equal(resy.reservation_provider, 'Resy');

  const webFallback = Rooms.stopBooking({ is_active: true, website: 'https://fictional.example/book' });
  assert.equal(webFallback.reservation_url, 'https://fictional.example/book');
  assert.equal(webFallback.reservation_provider, 'Website');

  const unsafe = Rooms.stopBooking({ is_active: true, reservation_url: 'javascript:alert(1)', website: 'ftp://bad.example' });
  assert.equal(unsafe.reservation_url, null);
  assert.equal(unsafe.reservation_provider, null);

  const inactive = Rooms.stopBooking({ is_active: false, resy_url: 'https://resy.com/cities/bos/fictional' });
  assert.equal(inactive.reservation_url, null);

  const ics = Rooms.buildPlanIcs({
    id: 'a0000000-abcd-4000-8000-000000000001',
    name: 'Friday Night, Back Bay; Drinks',
    description: 'Meet at 7pm\nDress smart',
    event_date: '2026-12-18',
    selected_venue_id: 'd0000000-abcd-4000-8000-000000000001',
    options: [
      { venue_id: 'd0000000-abcd-4000-8000-000000000001', name: 'Fictional Oyster Bar', address: '123 Newbury St', city: 'Boston', start_time: '19:00', event_title: 'Jazz Trio', note: 'Patio table' },
      { venue_id: 'd0000000-abcd-4000-8000-000000000002', name: 'Fictional Speakeasy', neighborhood: 'Back Bay', start_time: '21:30' },
    ],
  }, 'https://scenelink.app');
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /VERSION:2\.0/);
  assert.match(ics, /BEGIN:VEVENT/);
  assert.match(ics, /UID:scenelink-plan-a0000000-abcd-4000-8000-000000000001@scenelink\.app/);
  assert.match(ics, /DTSTART;TZID=America\/New_York:20261218T190000/);
  assert.match(ics, /DTEND;TZID=America\/New_York:20261218T233000/);
  assert.match(ics, /SUMMARY:Friday Night\\, Back Bay\\; Drinks/);
  assert.match(ics, /LOCATION:Fictional Oyster Bar\\, 123 Newbury St\\, Boston/);
  const unfolded = ics.replace(/\r\n /g, '');
  assert.match(unfolded, /URL:https:\/\/scenelink\.app\/plan-with-friends\?room_id=a0000000-abcd-4000-8000-000000000001/);
  assert.match(ics, /END:VEVENT\r\nEND:VCALENDAR\r\n$/);
});

test('integration (PGlite): migration 056, plan RSVP, notifications, .ics export, event RSVP sync, and Reserve URLs', async (t) => {
  const db = await PGlite.create({ extensions: { uuid_ossp, pg_trgm, pgcrypto } });
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 10 });
  await socket.start();
  const pool = new Pool({ connectionString: 'postgresql://postgres@' + socket.getServerConn() + '/postgres', max: 4 });
  t.after(async () => {
    await pool.end();
    await socket.stop();
    await db.close();
  });

  // Apply base schema + required migrations in order
  const schemaSql = fs.readFileSync(path.join(root, 'src/config/schema.sql'), 'utf8');
  await pool.query(schemaSql);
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
  for (const m of migOrder) {
    await pool.query(fs.readFileSync(path.join(root, 'migrations', m), 'utf8'));
  }
  // Idempotency check: apply 056 a second time
  await pool.query(fs.readFileSync(path.join(root, 'migrations/056_plan_attendance_rsvp.sql'), 'utf8'));

  const ver = await pool.query("SELECT version FROM launch_schema_versions WHERE version='plan-attendance-rsvp-2026-12-17'");
  assert.equal(ver.rows.length, 1);

  // Seed 3 fictional users (owner, accepted friend, outsider), 2 venues, 1 event
  const U_OWNER = '10000000-0000-4000-8000-000000000001';
  const U_FRIEND = '10000000-0000-4000-8000-000000000002';
  const U_OUTSIDER = '10000000-0000-4000-8000-000000000003';
  const V_RESY = '20000000-0000-4000-8000-000000000001';
  const V_WEB = '20000000-0000-4000-8000-000000000002';
  const EV_ID = '30000000-0000-4000-8000-000000000001';

  for (const [id, uname, name] of [[U_OWNER, 'fictional_owner', 'Fictional Owner'], [U_FRIEND, 'fictional_friend', 'Fictional Friend'], [U_OUTSIDER, 'fictional_outsider', 'Fictional Outsider']]) {
    await pool.query("INSERT INTO users(id,username,email,password_hash,display_name,is_active,email_verified_at) VALUES($1,$2,$3,'x',$4,true,NOW())", [id, uname, uname + '@example.test', name]);
  }
  await pool.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES($1,$2,$1,'accepted')", [U_OWNER, U_FRIEND]);
  await pool.query("INSERT INTO venues(id,name,slug,type,category,neighborhood,address,city,lat,lng,is_active,resy_url,website) VALUES($1,'Fictional Resy Bistro','fictional-resy-bistro','restaurant','dining','Back Bay','100 Newbury St','Boston',42.35,-71.07,true,'https://resy.com/cities/bos/fictional-resy-bistro','https://fictional-resy.example')", [V_RESY]);
  await pool.query("INSERT INTO venues(id,name,slug,type,category,neighborhood,address,city,lat,lng,is_active,website) VALUES($1,'Fictional Jazz Club','fictional-jazz-club','bar','nightlife','South End','200 Tremont St','Boston',42.345,-71.068,true,'https://fictional-jazz.example/reserve')", [V_WEB]);
  await pool.query("INSERT INTO events(id,title,category,date,start_time,venue_id,venue_name,is_active,source,source_url,source_review_status,source_reviewed_at) VALUES($1,'Fictional Late Night Jazz','Music',CURRENT_DATE + INTERVAL '3 days','20:30:00',$2,'Fictional Jazz Club',true,'official_venue','https://fictional-jazz.example/events/1','reviewed',NOW())", [EV_ID, V_WEB]);

  // Mount real Express app with Rooms, Events, Notifications
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const auth = {
    requireAuth: (req, res, next) => {
      const uid = req.headers['x-test-user'];
      if (!uid) return res.status(401).json({ error: 'Auth required' });
      req.user = { id: uid };
      next();
    },
    requireAdmin: (req, res, next) => next(),
    optionalAuth: (req, res, next) => {
      const uid = req.headers['x-test-user'];
      if (uid) req.user = { id: uid };
      next();
    },
  };
  const write = (req, res, next) => next();
  Rooms.install({ router, pool, auth, write });
  Events.install({ router, pool, auth, write });
  Notifications.install({ router, pool, auth, write });
  app.use('/api', router);

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  async function api(method, urlPath, userId, body) {
    const res = await fetch(baseUrl + urlPath, {
      method,
      headers: {
        ...(userId ? { 'x-test-user': userId } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }

  // 1. Create plan -> owner defaults to 'going'
  const created = await api('POST', '/api/rooms', U_OWNER, { name: 'Saturday Night Out', description: 'Dinner then jazz', event_date: '2026-12-20' });
  assert.equal(created.status, 201);
  const rid = created.data.room.id;
  assert.equal(created.data.room.owner_rsvp_status, 'going');
  assert.equal(created.data.room.my_rsvp, 'going');
  assert.deepEqual(created.data.room.rsvp_summary, { going: 1, maybe: 0, cant_go: 0, pending: 0, total: 1 });

  // 2. Invite & accept friend -> friend starts as pending attendance
  assert.equal((await api('POST', '/api/rooms/' + rid + '/invitations', U_OWNER, { user_id: U_FRIEND })).status, 200);
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/invitation', U_FRIEND, { response: 'accepted' })).status, 200);
  const afterAccept = await api('GET', '/api/rooms/' + rid, U_FRIEND);
  assert.equal(afterAccept.data.room.my_rsvp, null);
  assert.deepEqual(afterAccept.data.room.rsvp_summary, { going: 1, maybe: 0, cant_go: 0, pending: 1, total: 2 });

  // 3. Friend RSVPs 'going' -> updates headcounts and notifies owner
  const friendGoing = await api('PUT', '/api/rooms/' + rid + '/rsvp', U_FRIEND, { status: 'going' });
  assert.equal(friendGoing.status, 200);
  assert.equal(friendGoing.data.my_rsvp, 'going');
  assert.deepEqual(friendGoing.data.rsvp_summary, { going: 2, maybe: 0, cant_go: 0, pending: 0, total: 2 });

  const ownerNotifs = await api('GET', '/api/notifications', U_OWNER);
  assert(ownerNotifs.data.notifications.some(n => n.type === 'room_rsvp' && n.ref_id === rid), 'Owner should receive room_rsvp notification');

  // 4. Friend changes to 'cant_go' (stored as 'declined') and owner changes to 'maybe'
  const friendCant = await api('PUT', '/api/rooms/' + rid + '/rsvp', U_FRIEND, { status: 'cant_go' });
  assert.equal(friendCant.status, 200);
  assert.equal(friendCant.data.status, 'declined');
  assert.deepEqual(friendCant.data.rsvp_summary, { going: 1, maybe: 0, cant_go: 1, pending: 0, total: 2 });

  const ownerMaybe = await api('PUT', '/api/rooms/' + rid + '/rsvp', U_OWNER, { status: 'maybe' });
  assert.equal(ownerMaybe.status, 200);
  assert.deepEqual(ownerMaybe.data.rsvp_summary, { going: 0, maybe: 1, cant_go: 1, pending: 0, total: 2 });

  const friendNotifs = await api('GET', '/api/notifications', U_FRIEND);
  assert(friendNotifs.data.notifications.some(n => n.type === 'room_rsvp' && n.ref_id === rid), 'Friend should receive room_rsvp notification when owner updates');

  // Outsider rejected
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/rsvp', U_OUTSIDER, { status: 'going' })).status, 404);

  // 5. Add stops (Resy venue + Website venue with linked event) and verify reservation_url & event RSVP sync
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/options/' + V_RESY, U_OWNER, { start_time: '19:00', note: 'Main table' })).status, 200);
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/options/' + V_WEB, U_OWNER, { start_time: '20:30', event_id: EV_ID })).status, 200);

  // RSVP to event via /api/events/:id/rsvp
  const evRsvp = await api('PUT', '/api/events/' + EV_ID + '/rsvp', U_OWNER, { status: 'going' });
  assert.equal(evRsvp.status, 200);
  assert.equal(evRsvp.data.my_rsvp, 'going');

  const fullRoom = await api('GET', '/api/rooms/' + rid, U_OWNER);
  assert.equal(fullRoom.status, 200);
  assert.equal(fullRoom.data.room.confirmed_is_reservation, false);
  const stop1 = fullRoom.data.room.options[0];
  const stop2 = fullRoom.data.room.options[1];
  assert.match(stop1.reservation_url, /^https:\/\/resy\.com\/cities\/bos\/fictional-resy-bistro\?/);
  assert.match(stop1.reservation_url, /date=2026-12-20/);
  assert.equal(stop1.reservation_url.includes('javascript:'), false);
  assert.equal(stop1.reservation_provider, 'Resy');
  assert.equal(stop2.reservation_url, 'https://fictional-jazz.example/reserve');
  assert.equal(stop2.reservation_provider, 'Website');
  assert.equal(stop2.event_id, EV_ID);
  assert.equal(stop2.my_event_rsvp, 'going');

  // Check /api/events/rsvps/mine returns enriched fields
  const mine = await api('GET', '/api/events/rsvps/mine', U_OWNER);
  assert.equal(mine.status, 200);
  assert.equal(mine.data.rsvps.length, 1);
  assert.equal(mine.data.rsvps[0].title, 'Fictional Late Night Jazz');
  assert.equal(mine.data.rsvps[0].venue_name, 'Fictional Jazz Club');
  assert.equal(mine.data.rsvps[0].neighborhood, 'South End');

  // 6. Calendar .ics export
  const icsRes = await api('GET', '/api/rooms/' + rid + '/calendar.ics', U_OWNER);
  assert.equal(icsRes.status, 200);
  assert.match(icsRes.headers.get('content-type'), /text\/calendar/);
  assert.match(icsRes.headers.get('content-disposition'), /saturday-night-out\.ics/);
  assert.match(icsRes.data, /BEGIN:VCALENDAR/);
  assert.match(icsRes.data, /SUMMARY:Saturday Night Out/);
  assert.match(icsRes.data, /Fictional Resy Bistro/);
  assert.match(icsRes.data, /Fictional Late Night Jazz/);
  assert.equal((await api('GET', '/api/rooms/' + rid + '/calendar.ics', U_OUTSIDER)).status, 404);

  // 7. Confirmed plan still allows RSVP; cancelled plan rejects RSVP with 409
  const curRev = fullRoom.data.room.revision;
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/decision', U_OWNER, { venue_id: V_RESY, revision: curRev })).status, 200);
  const afterConfirmRsvp = await api('PUT', '/api/rooms/' + rid + '/rsvp', U_FRIEND, { status: 'going' });
  assert.equal(afterConfirmRsvp.status, 200);
  assert.equal(afterConfirmRsvp.data.my_rsvp, 'going');

  const latestRoom = await api('GET', '/api/rooms/' + rid, U_OWNER);
  assert.equal((await api('PUT', '/api/rooms/' + rid + '/state', U_OWNER, { state: 'cancelled', revision: latestRoom.data.room.revision })).status, 200);
  const cancelledRsvp = await api('PUT', '/api/rooms/' + rid + '/rsvp', U_FRIEND, { status: 'maybe' });
  assert.equal(cancelledRsvp.status, 409);
});
