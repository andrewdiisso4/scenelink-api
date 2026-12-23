'use strict';
// Same-day performances stay listed. Live example: the Holiday Pops search on /events
// showed only the 3:00 PM performance; the separately ticketed 7:30 PM show was dropped
// because the list kept one card per title and venue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { pg_trgm } = require('@electric-sql/pglite/contrib/pg_trgm');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const events = require('../src/launch/events');
const { groupEventSlots, collapseRecurring } = require('../src/services/event-grouping');

const pops = (id, date, start_time) => ({ id, title: 'Holiday Pops', venue_name: 'Boston Symphony Hall', date, start_time,
  attraction_key: 'K8vZ9172eOf', event_class: 'music|classical|classical/vocal|arts & theatre|symphonic|undefined' });

test('collapseRecurring keeps both same-day Holiday Pops performances and folds later dates', () => {
  const cards = collapseRecurring(groupEventSlots([
    pops('a', '2026-12-22', '15:00:00'), pops('b', '2026-12-22', '19:30:00'),
    pops('c', '2026-12-23', '15:00:00'), pops('d', '2026-12-23', '19:30:00'),
    pops('e', '2026-12-24', '15:00:00'),
  ]));
  assert.deepEqual(cards.map(c => c.id + ' ' + c.start_time), ['a 15:00:00', 'b 19:30:00']);
});

test('collapseRecurring still folds later dates of a recurring listing and drops exact repeats', () => {
  const tour = (id, date, start_time = '10:00:00') => ({ id, title: 'The Sports Museum Tour', venue_name: 'The Sports Museum', date, start_time });
  assert.deepEqual(collapseRecurring([tour('a', '2026-12-16'), tour('b', '2026-12-17'), tour('c', '2026-12-18')]).map(c => c.id), ['a']);
  assert.deepEqual(collapseRecurring([pops('a', '2026-12-22', '15:00:00'), pops('dup', '2026-12-22', '15:00:00'), pops('b', '2026-12-22', '19:30:00')]).map(c => c.id), ['a', 'b']);
});

test('collapseRecurring keeps every slot of a grouped timed-entry card', () => {
  const slot = (id, start_time) => ({ id, title: 'Museum', venue_name: 'Museum', date: '2026-12-22', start_time, grouped: true,
    slots: [{ id, start_time }] });
  const grouped = { ...slot('g1', '10:00:00'), slots: [{ id: 'g1', start_time: '10:00:00' }, { id: 'g2', start_time: '11:00:00' }] };
  const cards = collapseRecurring([grouped, slot('g3', '11:00:00'), { ...slot('g4', '10:00:00'), date: '2026-12-23' }]);
  assert.deepEqual(cards.map(c => c.id), ['g1']);
});

async function eventsDb(t) {
  const db = await PGlite.create({ extensions: { uuid_ossp, pg_trgm, pgcrypto } });
  t.after(() => db.close());
  const root = path.resolve(__dirname, '..');
  await db.exec(fs.readFileSync(path.join(root, 'src/config/schema.sql'), 'utf8'));
  for (const dir of ['migrations', 'src/migrations']) {
    for (const file of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.sql')).sort()) {
      await db.exec(fs.readFileSync(path.join(root, dir, file), 'utf8'));
    }
  }
  return db;
}

async function addEvent(db, title, date, start_time, venue_name, event_class = null) {
  await db.query(`INSERT INTO events(title,category,venue_name,date,start_time,event_url,source,source_url,source_review_status,source_reviewed_at,attraction_key,event_class,is_active)
    VALUES ($1,'music',$2,$3::date,$4::time,'https://example.invalid/e','ticketmaster','https://example.invalid/e','reviewed',now(),'K1',$5,true)`,
  [title, venue_name, date, start_time, event_class]);
}

function routes(pool) {
  const map = new Map();
  events.install({ router: { get(p, ...h) { map.set('GET ' + p, h.at(-1)); }, put() {}, post() {}, delete() {} }, pool,
    auth: { optionalAuth: (_q, _s, n) => n(), requireAuth: (_q, _s, n) => n(), requireAdmin: (_q, _s, n) => n() }, write: (_q, _s, n) => n() });
  return map;
}
async function call(map, query) {
  let status = 200, body;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { body = v; return this; } };
  await map.get('GET /events')({ query, params: {}, user: null }, res, e => { if (e) { status = e.status || 500; body = { error: e.message }; } });
  return { status, body };
}

test('/api/events search returns the 3:00 PM and 7:30 PM Holiday Pops performances', async t => {
  const db = await eventsDb(t);
  const cls = 'music|classical|classical/vocal|arts & theatre|symphonic|undefined';
  await addEvent(db, 'Holiday Pops', '2099-12-19', '15:00', 'Boston Symphony Hall', cls);
  await addEvent(db, 'Holiday Pops', '2099-12-19', '19:30', 'Boston Symphony Hall', cls);
  await addEvent(db, 'Holiday Pops', '2099-12-19', '15:00', 'Boston Symphony Hall', cls); // exact repeat listing
  await addEvent(db, 'Holiday Pops', '2099-12-20', '15:00', 'Boston Symphony Hall', cls);
  await addEvent(db, 'Holiday Pops', '2099-12-20', '19:30', 'Boston Symphony Hall', cls);
  await addEvent(db, 'The Sports Museum Tour', '2099-12-21', '10:00', 'The Sports Museum');
  await addEvent(db, 'The Sports Museum Tour', '2099-12-22', '10:00', 'The Sports Museum');
  const map = routes(db);

  const grouped = await call(map, { q: 'Holiday Pops', limit: '50', group: 'slots' });
  assert.equal(grouped.status, 200, grouped.body && grouped.body.error);
  assert.deepEqual(grouped.body.events.map(e => e.date + ' ' + e.start_time), ['2099-12-19 15:00:00', '2099-12-19 19:30:00']);
  assert.equal(grouped.body.total, 2);

  const plain = await call(map, { q: 'Holiday Pops', limit: '50' });
  assert.equal(plain.status, 200, plain.body && plain.body.error);
  assert.deepEqual(plain.body.events.map(e => e.date + ' ' + e.start_time), ['2099-12-19 15:00:00', '2099-12-19 19:30:00']);
  assert.equal(plain.body.total, 2);
  assert.ok(plain.body.events.every(e => !('series_title' in e) && !('series_first_date' in e)), 'internal grouping columns are not exposed');

  const day = await call(map, { date: '2099-12-19', limit: '50' });
  assert.deepEqual(day.body.events.filter(e => e.title === 'Holiday Pops').map(e => e.start_time), ['15:00:00', '19:30:00']);

  const all = await call(map, { limit: '50', group: 'slots' });
  assert.deepEqual(all.body.events.filter(e => e.title === 'The Sports Museum Tour').map(e => e.date), ['2099-12-21'], 'later dates of a recurring listing stay folded');

  const paged = await call(map, { limit: '1', offset: '1' });
  assert.equal(paged.body.events.length, 1);
  assert.equal(paged.body.total, 3);
});
