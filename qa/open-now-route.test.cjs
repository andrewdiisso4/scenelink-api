'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

const openId = '11111111-1111-4111-8111-111111111111';
const closedId = '22222222-2222-4222-8222-222222222222';
const unknownId = '33333333-3333-4333-8333-333333333333';
const at = '2026-12-09T18:00:00-05:00';
const venues = [
  {id: openId, slug: 'open-house', name: 'Open House', type: 'restaurant', hours_json: {periods: [{open: {day: 3, hour: 11, minute: 0}, close: {day: 3, hour: 22, minute: 0}}]}, hours_display: 'We 11:00-22:00', is_open_now: true},
  {id: closedId, slug: 'closed-house', name: 'Closed House', type: 'bar', hours_json: {periods: [{open: {day: 3, hour: 11, minute: 0}, close: {day: 3, hour: 12, minute: 0}}]}, hours_display: 'We 11:00-12:00', is_open_now: true},
  {id: unknownId, slug: 'unknown-house', name: 'Unknown House', type: 'cafe', hours_json: null, hours_display: null, is_open_now: true}
];

function rowsFor(params) {
  const ids = params.find(value => Array.isArray(value));
  return ids ? venues.filter(venue => ids.includes(venue.id)) : venues;
}

test('GET /api/venues?open_now=1 uses the mounted discovery route and listed hours', async () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'isolated-open-now-route-test-secret-32b';
  const dbPath = require.resolve('../src/config/database');
  const previous = require.cache[dbPath];
  const sql = [];
  const database = {async query(text, params = []) {
    sql.push(text);
    if (text.includes('COUNT(*)::int AS total')) return {rows: [{total: rowsFor(params).length}]};
    if (text.startsWith('SELECT v.id, v.hours_json, v.hours_display')) return {rows: venues.map(venue => ({id: venue.id, hours_json: venue.hours_json, hours_display: venue.hours_display}))};
    if (text.includes('FROM venues v')) return {rows: rowsFor(params)};
    return {rows: []};
  }};
  require.cache[dbPath] = {id: dbPath, filename: dbPath, loaded: true, exports: database};
  for (const name of ['../src/launch/router', '../src/launch/discovery', '../src/routes/venues']) delete require.cache[require.resolve(name)];
  const app = express();
  app.use('/api', require('../src/launch/router'));
  app.use('/api/venues', require('../src/routes/venues'));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const filtered = await fetch(base + '/api/venues?open_now=1&at=' + encodeURIComponent(at));
    assert.equal(filtered.status, 200);
    const body = await filtered.json();
    assert.equal(body.selection_basis, 'catalog_not_live_availability');
    assert.equal(body.total, 1);
    assert.deepEqual(body.venues.map(venue => venue.id), [openId]);
    assert.equal(body.venues[0].open_now_status, 'open');
    assert.equal(body.venues[0].is_open_now, null);
    assert.equal(sql.some(text => text.startsWith('SELECT v.id, v.hours_json, v.hours_display')), true);
    assert.equal(sql.some(text => text.includes('v.id = ANY(')), true);
    assert.equal(sql.some(text => text.includes('ORDER BY v.rating')), false);

    const all = await fetch(base + '/api/venues?at=' + encodeURIComponent(at));
    const listed = await all.json();
    assert.equal(listed.total, 3);
    assert.deepEqual(listed.venues.map(venue => [venue.id, venue.open_now_status, venue.is_open_now]), [
      [openId, 'open', null],
      [closedId, 'closed', null],
      [unknownId, 'unknown', null]
    ]);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (previous) require.cache[dbPath] = previous;
    else delete require.cache[dbPath];
    for (const name of ['../src/launch/router', '../src/launch/discovery', '../src/routes/venues']) delete require.cache[require.resolve(name)];
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
