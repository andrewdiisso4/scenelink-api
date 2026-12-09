'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { importOnce, toEventRow, enabled, start } = require('../src/services/event-import-scheduler');

const env = { TICKETMASTER_API_KEY: 'test-key', NODE_ENV: 'production' };
const rec = (id, extra = {}) => ({ source: 'ticketmaster', external_id: id, title: 'Provider title ' + id, source_url: 'https://www.ticketmaster.com/event/' + id,
  provider_status: 'onsale', cancelled: false, local_date: '2026-12-20', local_time: '19:30:00',
  raw: { _embedded: { venues: [{ name: 'Provider Venue', city: { name: 'Boston' } }] }, classifications: [{ segment: { name: 'Music' } }], priceRanges: [{ min: 25, max: 90, currency: 'USD' }] }, ...extra });

function fakePool(existing = new Set()) {
  const sql = [];
  const client = { async query(text, params = []) {
    sql.push({ text, params });
    if (text.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
    if (text.startsWith('SELECT id FROM venues')) return { rows: [] };
    if (text.startsWith('UPDATE events SET title')) return { rowCount: existing.has(params[9]) ? 1 : 0 };
    if (text.startsWith('UPDATE events SET is_active=false')) return { rowCount: existing.has(params[0]) ? 1 : 0 };
    return { rows: [], rowCount: 1 };
  }, release() {} };
  return { sql, pool: { async connect() { return client; } } };
}
const now = () => new Date('2026-12-09T12:00:00Z');
const quiet = { log() {}, error() {} };

test('import is a no-op without TICKETMASTER_API_KEY', async () => {
  assert.equal(enabled({ NODE_ENV: 'production' }), false);
  assert.equal(enabled({ TICKETMASTER_API_KEY: ' ', NODE_ENV: 'production' }), false);
  assert.equal(enabled({ ...env, EVENT_IMPORT_ENABLED: 'false' }), false);
  let called = false;
  const r = await importOnce({ connect() { called = true; } }, { env: {}, collect: async () => { called = true; }, now, log: quiet });
  assert.deepEqual(r, { status: 'disabled' });
  assert.equal(called, false);
  assert.equal(start({}, { env: {}, log: quiet }), null);
});

test('provider records map to public rows; past, undated, cancelled and non-https records are never published', () => {
  const row = toEventRow(rec('a'), '2026-12-09');
  assert.deepEqual(row, { external_id: 'a', title: 'Provider title a', date: '2026-12-20', start_time: '19:30:00', category: 'music', venue_name: 'Provider Venue', venue_city: 'Boston', price: '$25–$90', source_url: 'https://www.ticketmaster.com/event/a' });
  assert.equal(toEventRow(rec('b', { local_date: '2026-12-01' }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('c', { local_date: null }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('d', { cancelled: true }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('e', { provider_status: 'postponed' }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('f', { source_url: 'http://insecure.example/x' }), '2026-12-09'), null);
  assert.equal(toEventRow({ ...rec('g'), source: 'other' }, '2026-12-09'), null);
});

test('import dedupes by provider id: updates known events, inserts new ones, withdraws cancelled ones', async () => {
  const { sql, pool } = fakePool(new Set(['known', 'gone']));
  const r = await importOnce(pool, { env, now, log: quiet, collect: async opts => {
    assert.equal(opts.apiKey, 'test-key'); assert.equal(opts.city, 'Boston');
    assert.equal(opts.startDateTime, '2026-12-09T12:00:00Z'); assert.equal(opts.endDateTime, '2027-01-08T12:00:00Z');
    return { records: [rec('known'), rec('new'), rec('gone', { cancelled: true, provider_status: 'cancelled' }), rec('old', { local_date: '2026-11-01' })], complete: true };
  } });
  assert.deepEqual(r, { status: 'ok', fetched: 4, inserted: 1, updated: 1, deactivated: 1, skipped: 2 });
  const inserts = sql.filter(q => q.text.startsWith('INSERT INTO events'));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].params[9], 'new');
  assert.match(inserts[0].text, /'ticketmaster',true,'reviewed'/);
  assert(!sql.some(q => /DELETE/i.test(q.text)), 'import never deletes events');
  assert(sql.some(q => q.text.includes('pg_advisory_unlock')));
});
