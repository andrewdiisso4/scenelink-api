'use strict';
// Confirmed-date and linked-event regressions for plan calendar exports.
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


const RID = 'a0000000-abcd-4000-8000-00000000cafe';
const EVENING = Date.parse('2026-12-27T01:00:00Z'); // 8 p.m. EST on December 26 in Boston
const stop = (n, start_time, extra = {}) => ({ venue_id: 'v' + n, name: 'Fictional Stop ' + n, start_time, ...extra });
const linked = (n, extra = {}) => stop(n, null, {
  event_id: 'e' + n, event_title: 'Fictional Show ' + n, event_date: '2026-12-31',
  event_start_time: '21:15:00', event_end_time: '23:45:00', ...extra,
});
function events(room) {
  const ics = Rooms.buildPlanIcs({ id: RID, name: 'Night Out', ...room }, 'https://scenelink.app').replace(/\r\n /g, '');
  return ics.split('BEGIN:VEVENT').slice(1).map(block => ({
    start: /DTSTART([^\r\n]*)/.exec(block)[1],
    end: /DTEND([^\r\n]*)/.exec(block)[1],
    block,
  }));
}
const ny = value => ';TZID=America/New_York:' + value;

test('undated plans cannot export after 7 p.m. Boston time, even with a linked event', t => {
  t.mock.timers.enable({ apis: ['Date'], now: EVENING });
  for (const event_date of [undefined, null, '', '2026-02-30', 'not-a-date']) {
    for (const options of [[], [stop(1, '20:00')], [linked(1)]]) {
      assert.throws(() => Rooms.buildPlanIcs({ id: RID, event_date, options }), err =>
        err.status === 400 && err.code === 'PLAN_DATE_REQUIRED' &&
        /confirmed plan date is required before exporting to calendar/i.test(err.message));
    }
  }
});

test('linked event preserves its actual showtime and end time', () => {
  for (const start_time of [null, '18:00']) {
    const got = events({ event_date: '2026-12-30', options: [linked(1, { start_time })] });
    assert.equal(got.length, 1);
    assert.equal(got[0].start, ny('20261231T211500'));
    assert.equal(got[0].end, ny('20261231T234500'));
    assert.match(got[0].block, /Fictional Show 1 \(2026-12-31 21:15 America\/New_York\)/);
  }
});

test('every linked event in a multi-stop plan gets its actual showtime', () => {
  const got = events({ event_date: '2026-12-31', options: [
    stop(1, '19:00'),
    linked(2, { start_time: '20:00' }),
    stop(3, '23:00'),
    linked(4, { event_date: '2027-01-01', event_start_time: '00:30', event_end_time: '02:00' }),
  ] });
  assert.equal(got.length, 3);
  assert.equal(got[0].start, ny('20261231T190000'));
  assert.equal(got[0].end, ny('20270101T020000'));
  assert.equal(got[1].start, ny('20261231T211500'));
  assert.equal(got[1].end, ny('20261231T234500'));
  assert.equal(got[2].start, ny('20270101T003000'));
  assert.equal(got[2].end, ny('20270101T020000'));
});

test('linked event timestamps and 12-hour times convert to Boston time', () => {
  const winter = events({ event_date: '2026-12-31', options: [linked(1, {
    event_start_time: '2027-01-01T01:15:00Z', event_end_time: '2027-01-01T03:00:00Z',
  })] });
  assert.equal(winter[0].start, ny('20261231T201500'));
  assert.equal(winter[0].end, ny('20261231T220000'));
  const summer = events({ event_date: '2027-07-01', options: [linked(1, {
    event_date: '2027-07-01', event_start_time: '2027-07-02T00:15:00Z', event_end_time: null,
  })] });
  assert.equal(summer[0].start, ny('20270701T201500'));
  assert.equal(summer[0].end, ny('20270701T231500'));
  const twelve = events({ event_date: '2026-12-31', options: [linked(1, {
    event_start_time: '11:30 PM', event_end_time: '1:00 AM',
  })] });
  assert.equal(twelve[0].start, ny('20261231T233000'));
  assert.equal(twelve[0].end, ny('20270101T010000'));
});

test('dated New Year’s Eve plans roll into January, including PostgreSQL Date values', t => {
  t.mock.timers.enable({ apis: ['Date'], now: EVENING });
  for (const event_date of ['2026-12-31', '2026-12-31T00:00:00.000Z', new Date(2026, 11, 31)]) {
    const got = events({ event_date, options: [stop(1, '22:00'), stop(2, '01:30')] });
    assert.equal(got[0].start, ny('20261231T220000'));
    assert.equal(got[0].end, ny('20270101T033000'));
  }
  const withEvent = events({ event_date: new Date(2026, 11, 31), options: [
    linked(1, { event_start_time: '22:00', event_end_time: null }), stop(2, '01:30'),
  ] });
  assert.equal(withEvent[0].start, ny('20261231T220000'));
  assert.equal(withEvent[0].end, ny('20270101T033000'));
});

test('PostgreSQL calendar dates remain stable in different server time zones', () => {
  const { execFileSync } = require('node:child_process');
  for (const TZ of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
    const script = "const pg=require('pg');const R=require('./src/launch/rooms');" +
      "const d=pg.types.getTypeParser(1082)('2026-12-31');" +
      "process.stdout.write(R.buildPlanIcs({id:'x',event_date:d,options:[{name:'A',start_time:'22:00'},{name:'B',start_time:'01:30'}]}));";
    const ics = execFileSync(process.execPath, ['-e', script], { cwd: root, env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.match(ics, /DTSTART;TZID=America\/New_York:20261231T220000/, TZ);
    assert.match(ics, /DTEND;TZID=America\/New_York:20270101T033000/, TZ);
  }
});

function bostonDate(offsetDays) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [year, month, day] = today.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + offsetDays)).toISOString().slice(0, 10);
}
function icsStamp(date, time) {
  return date.replaceAll('-', '') + 'T' + time.replaceAll(':', '');
}

test('integration (PGlite): calendar endpoint requires a date and reads linked event showtimes', async t => {
  const { pool, api, U_OWNER, U_OUTSIDER, V1, V2 } = await startDb(t, { withMigration058: false });
  const EV = '30000000-0000-4000-8000-000000000001';
  const showDate = bostonDate(1);
  const nextDate = bostonDate(2);
  await pool.query("INSERT INTO events(id,title,category,date,start_time,end_time,venue_id,venue_name,is_active,source,source_url,source_review_status,source_reviewed_at) VALUES($1,'Fictional Evening Show','Music',$2,'19:30:00','21:15:00',$3,'Fictional Jazz Club',true,'official_venue','https://fictional-jazz.example/events/1','reviewed',NOW())", [EV, showDate, V2]);
  const created = await api('POST', '/api/rooms', U_OWNER, { name: 'Undated Night' });
  assert.equal(created.status, 201);
  const rid = created.data.room.id;
  const url = '/api/rooms/' + rid;
  assert.equal((await api('PUT', url + '/options/' + V2, U_OWNER, { event_id: EV })).status, 200);

  const RealDate = global.Date;
  global.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(EVENING); }
    static now() { return EVENING; }
  };
  let rejected;
  try {
    rejected = await api('GET', url + '/calendar.ics', U_OWNER);
  } finally {
    global.Date = RealDate;
  }
  assert.equal(rejected.status, 400);
  assert.equal(rejected.data.code, 'PLAN_DATE_REQUIRED');
  assert.match(rejected.data.error, /confirmed plan date is required before exporting to calendar/i);
  assert.equal((await api('GET', url + '/calendar.ics', U_OUTSIDER)).status, 404);

  let current = (await api('GET', url, U_OWNER)).data.room;
  assert.equal((await api('PUT', url + '/details', U_OWNER, {
    name: 'Tomorrow Night', description: '', event_date: showDate, revision: current.revision,
  })).status, 200);
  const single = await api('GET', url + '/calendar.ics', U_OWNER);
  assert.equal(single.status, 200);
  assert.match(single.data, new RegExp('DTSTART;TZID=America/New_York:' + icsStamp(showDate, '19:30:00')));
  assert.match(single.data, new RegExp('DTEND;TZID=America/New_York:' + icsStamp(showDate, '21:15:00')));

  // A dated plan without linked events must also use the stored database date.
  const plain = await api('POST', '/api/rooms', U_OWNER, { name: 'Late plan', event_date: showDate });
  const plainUrl = '/api/rooms/' + plain.data.room.id;
  assert.equal((await api('PUT', plainUrl + '/options/' + V1, U_OWNER, { start_time: '22:00' })).status, 200);
  assert.equal((await api('PUT', plainUrl + '/options/' + V2, U_OWNER, { start_time: '01:30' })).status, 200);
  const nye = await api('GET', plainUrl + '/calendar.ics', U_OWNER);
  assert.equal(nye.status, 200);
  assert.match(nye.data, new RegExp('DTSTART;TZID=America/New_York:' + icsStamp(showDate, '22:00:00')));
  assert.match(nye.data, new RegExp('DTEND;TZID=America/New_York:' + icsStamp(nextDate, '03:30:00')));

  current = (await api('GET', url, U_OWNER)).data.room;
  assert.equal((await api('PUT', url + '/details', U_OWNER, {
    name: 'New Year Night', description: '', event_date: null, revision: current.revision,
  })).status, 200);
  assert.equal((await api('GET', url + '/calendar.ics', U_OWNER)).status, 400);
});
