'use strict';
// Placeholder, test, and add-on listings stay out of the public catalog.
// Real titles that merely contain "test" remain visible. Rows are never deleted.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { hiddenListingSQL, isHiddenListing } = require('../src/services/event-listing-filter');
const { PUBLIC_EVENT } = require('../src/launch/events');
const { toEventRow, importOnce } = require('../src/services/event-import-scheduler');
const { EVENT_TODAY_SQL } = require('../src/services/event-calendar');

test('hidden listing titles are specific; legitimate names that contain test stay public', () => {
  const hidden = [
    'Test - EventFlow 1',
    'TEST: Placeholder Night',
    'EventFlow QA',
    'Sample Event',
    'Grits & Eggs Podcast VIP M&G Add-on',
    'PBR: Unleash the Beast Combo Ticket',
    'Pigeons Playing Ping Pong: 2-DAY PASS [BOTH VENUES]',
    'TD Garden Parking Pass',
  ];
  const visible = [
    'Crash Test Dummies',
    'Taste of Boston',
    'Contest Night at The Wilbur',
    'Boston Bruins vs. Edmonton Oilers',
    'The Sports Museum Tour',
    'PBR: Unleash the Beast',
    'Grits & Eggs Podcast: Coming Thru America Tour',
    'Greatest Hits Tour',
  ];
  for (const title of hidden) assert.equal(isHiddenListing({ title }), true, title);
  for (const title of visible) assert.equal(isHiddenListing({ title }), false, title);
  assert.equal(isHiddenListing({ title: 'Holiday Special', event_class: 'miscellaneous|upsell|special entry' }), true);
  assert.equal(isHiddenListing({ title: 'Holiday Special', event_class: 'music|pop' }), false);
});

test('PUBLIC_EVENT SQL hides placeholder rows and keeps ordinary titles', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (id uuid PRIMARY KEY, is_active boolean DEFAULT true, business_status text)`);
    await db.exec(`CREATE TABLE events (
      id uuid PRIMARY KEY, title text, date date, start_time text, end_time text, is_active boolean, source text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, venue_id uuid, event_class text
    )`);
    const reviewed = `true, 'ticketmaster', 'https://www.ticketmaster.com/event/x', 'reviewed', now()`;
    await db.exec(`
      INSERT INTO events (id, title, date, is_active, source, source_url, source_review_status, source_reviewed_at, event_class) VALUES
        ('00000000-0000-4000-8000-0000000000e1', 'Test - EventFlow 1', ${EVENT_TODAY_SQL} + 1, ${reviewed}, 'music|pop'),
        ('00000000-0000-4000-8000-0000000000e2', 'Crash Test Dummies', ${EVENT_TODAY_SQL} + 1, ${reviewed}, 'music|rock'),
        ('00000000-0000-4000-8000-0000000000e3', 'VIP M&G Add-on', ${EVENT_TODAY_SQL} + 1, ${reviewed}, 'miscellaneous|upsell'),
        ('00000000-0000-4000-8000-0000000000e4', 'Fenway Jazz Night', ${EVENT_TODAY_SQL} + 1, ${reviewed}, 'music|jazz')
    `);
    const rows = await db.query(`SELECT e.title FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE ${PUBLIC_EVENT()} ORDER BY e.title`);
    assert.deepEqual(rows.rows.map(r => r.title), ['Crash Test Dummies', 'Fenway Jazz Night']);
    assert.match(PUBLIC_EVENT(), /eventflow/);
    assert.match(hiddenListingSQL('e'), /eventflow/);
  } finally {
    await db.close();
  }
});

test('Ticketmaster import never publishes test, add-on, or combo listings and withdraws a previously public copy', async () => {
  const rec = (id, extra = {}) => ({
    source: 'ticketmaster', external_id: id, title: 'Provider title ' + id,
    source_url: 'https://www.ticketmaster.com/event/' + id, provider_status: 'onsale', cancelled: false,
    local_date: '2026-12-31', local_time: '19:00:00',
    raw: { _embedded: { venues: [{ name: 'TD Garden', city: { name: 'Boston' } }] }, classifications: [{ segment: { name: 'Music' } }] },
    ...extra,
  });
  assert.equal(toEventRow(rec('live'), '2026-12-30').title, 'Provider title live');
  assert.equal(toEventRow(rec('test', { title: 'Test - EventFlow 1' }), '2026-12-30'), null);
  assert.equal(toEventRow(rec('addon', { title: 'Show VIP Add-on' }), '2026-12-30'), null);
  assert.equal(toEventRow(rec('crash', { title: 'Crash Test Dummies' }), '2026-12-30').title, 'Crash Test Dummies');

  const sql = [];
  const client = {
    async query(text, params = []) {
      sql.push({ text, params });
      if (text.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
      if (text.startsWith('SELECT id FROM venues')) return { rows: [] };
      if (text.startsWith('UPDATE events SET title')) return { rowCount: 0 };
      if (text.startsWith('UPDATE events SET is_active=false')) return { rowCount: params[0] === 'published-test' ? 1 : 0 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const stats = await importOnce({ async connect() { return client; } }, {
    env: { TICKETMASTER_API_KEY: 'test-key', NODE_ENV: 'production' },
    now: () => new Date('2026-12-30T12:00:00Z'),
    log: { log() {}, error() {} },
    collect: async () => ({
      records: [
        rec('live'),
        rec('published-test', { title: 'Test - EventFlow 1' }),
        rec('addon', { title: 'Podcast VIP M&G Add-on' }),
      ],
      complete: true,
    }),
  });
  assert.equal(stats.inserted, 1);
  assert.equal(stats.deactivated, 1);
  assert.equal(stats.skipped, 2);
  assert.equal(sql.filter(q => q.text.startsWith('INSERT INTO events')).length, 1);
  assert.ok(sql.some(q => q.text.startsWith('UPDATE events SET is_active=false') && q.params[0] === 'published-test'));
  assert.ok(!sql.some(q => /DELETE/i.test(q.text)));
});
