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
  assert.deepEqual(row, { external_id: 'a', title: 'Provider title a', date: '2026-12-20', start_time: '19:30:00', category: 'music', venue_name: 'Provider Venue', venue_city: 'Boston', price: '$25–$90', source_url: 'https://www.ticketmaster.com/event/a', venue_address: null, lat: null, lng: null, attraction_key: null, attraction_name: null, event_class: 'music', image_url: null });
  assert.equal(toEventRow(rec('b', { local_date: '2026-12-01' }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('c', { local_date: null }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('d', { cancelled: true }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('e', { provider_status: 'postponed' }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('f', { source_url: 'http://insecure.example/x' }), '2026-12-09'), null);
  assert.equal(toEventRow({ ...rec('g'), source: 'other' }, '2026-12-09'), null);
  assert.equal(toEventRow(rec('h', { title: 'Test - EventFlow 1' }), '2026-12-09'), null);
  assert.equal(toEventRow(rec('i', { title: 'Crash Test Dummies' }), '2026-12-09').title, 'Crash Test Dummies');
});

test('import dedupes by provider id: updates known events, inserts new ones, withdraws cancelled ones', async () => {
  const { sql, pool } = fakePool(new Set(['known', 'gone']));
  const r = await importOnce(pool, { env, now, log: quiet, collect: async opts => {
    assert.equal(opts.apiKey, 'test-key'); assert.equal(opts.city, 'Boston');
    assert.equal(opts.startDateTime, '2026-12-09T12:00:00Z'); assert.equal(opts.endDateTime, '2027-01-08T12:00:00Z');
    return { records: [rec('known'), rec('new'), rec('gone', { cancelled: true, provider_status: 'cancelled' }), rec('old', { local_date: '2026-11-01' })], complete: true };
  } });
  assert.equal(r.status, 'ok'); assert.equal(r.fetched, 4); assert.equal(r.inserted, 1); assert.equal(r.updated, 1); assert.equal(r.deactivated, 1); assert.equal(r.skipped, 2);
  const inserts = sql.filter(q => q.text.startsWith('INSERT INTO events'));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].params[9], 'new');
  assert.match(inserts[0].text, /'ticketmaster',true,'reviewed'/);
  assert(!sql.some(q => /DELETE/i.test(q.text)), 'import never deletes events');
  assert(sql.some(q => q.text.includes('pg_advisory_unlock')));
});

test('Ticketmaster key comes from TICKETMASTER_API_KEY, else SCENELINK_API_CONSUMER_KEY, by name only', () => {
  const { ticketmasterKey } = require('../src/services/ticketmaster-key');
  assert.deepEqual(ticketmasterKey({ TICKETMASTER_API_KEY: 'a', SCENELINK_API_CONSUMER_KEY: 'b' }), { key: 'a', name: 'TICKETMASTER_API_KEY' });
  assert.deepEqual(ticketmasterKey({ SCENELINK_API_CONSUMER_KEY: ' b ' }), { key: 'b', name: 'SCENELINK_API_CONSUMER_KEY' });
  assert.equal(ticketmasterKey({ TICKETMASTER_API_KEY: ' ', SCENELINK_API_CONSUMER_KEY: '' }), null);
  assert.equal(enabled({ SCENELINK_API_CONSUMER_KEY: 'b', NODE_ENV: 'production' }), true);
  assert.equal(enabled({ SCENELINK_API_CONSUMER_SECRET: 's', NODE_ENV: 'production' }), false, 'the consumer secret is not a Discovery API key');
  const lines = [];
  const log = { log: m => lines.push(m), error: m => lines.push(m) };
  assert.equal(start({}, { env: { NODE_ENV: 'production' }, log }), null);
  assert.equal(lines.pop(), '[events] scheduled import disabled: no Ticketmaster key (checked TICKETMASTER_API_KEY, SCENELINK_API_CONSUMER_KEY)');
});

test('import passes the consumer-key fallback to the collector', async () => {
  const { pool } = fakePool();
  let seen;
  const r = await importOnce(pool, { env: { SCENELINK_API_CONSUMER_KEY: 'consumer-key', NODE_ENV: 'production' }, now, log: quiet,
    collect: async opts => { seen = opts.apiKey; return { records: [rec('x')], complete: true }; } });
  assert.equal(seen, 'consumer-key');
  assert.equal(r.status, 'ok');
});

test('a rejected key (401/403) logs a sanitized line once and writes nothing; other errors still propagate', async () => {
  for (const status of [401, 403]) {
    const { sql, pool } = fakePool();
    const lines = [];
    const log = { log: m => lines.push(m), error: m => lines.push(m) };
    let calls = 0;
    const r = await importOnce(pool, { env: { SCENELINK_API_CONSUMER_KEY: 'secret-value', NODE_ENV: 'production' }, now, log,
      collect: async () => { calls++; throw new Error(`Ticketmaster HTTP ${status}; staging run incomplete`); } });
    assert.deepEqual(r, { status: 'key_rejected', httpStatus: status, keyName: 'SCENELINK_API_CONSUMER_KEY' });
    assert.equal(calls, 1, 'no retry within the run');
    assert.deepEqual(lines, [`[events] ticketmaster key rejected status=${status} (key from SCENELINK_API_CONSUMER_KEY); skipping until the next scheduled run`]);
    assert(!lines.join(' ').includes('secret-value'));
    assert(!sql.some(q => /^(INSERT|UPDATE)/i.test(q.text)), 'nothing written on rejection');
    assert(sql.some(q => q.text.includes('pg_advisory_unlock')));
  }
  const { pool } = fakePool();
  await assert.rejects(importOnce(pool, { env, now, log: quiet, collect: async () => { throw new Error('Ticketmaster HTTP 500; staging run incomplete'); } }), /HTTP 500/);
});
