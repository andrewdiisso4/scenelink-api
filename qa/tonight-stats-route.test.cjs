'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

// /api/checkins/tonight-stats used to 404: the launch router's /checkins guard shadowed
// the legacy handler. The canonical route must answer and count only shared visits.
test('GET /api/checkins/tonight-stats answers through the launch router from shared check-ins only', async () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'isolated-tonight-stats-route-test-secret-32b';
  const dbPath = require.resolve('../src/config/database');
  const previous = require.cache[dbPath];
  const sql = [];
  let stats = {people_out: 0, trending: 0, hot: 0};
  const database = {async query(text) {
    sql.push(text);
    if (text.includes('AS people_out')) return {rows: [stats]};
    return {rows: []};
  }};
  require.cache[dbPath] = {id: dbPath, filename: dbPath, loaded: true, exports: database};
  delete require.cache[require.resolve('../src/launch/router')];
  delete require.cache[require.resolve('../src/launch/posts')];
  const app = express();
  app.use('/api', require('../src/launch/router'));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/checkins/tonight-stats`;
    let response = await fetch(url);
    assert.equal(response.status, 200);
    let body = await response.json();
    assert.deepEqual({peopleOut: body.peopleOut, trendingCount: body.trendingCount, hotSpots: body.hotSpots, source: body.source}, {peopleOut: 0, trendingCount: 0, hotSpots: 0, source: 'quiet'});
    stats = {people_out: 4, trending: 1, hot: 2};
    response = await fetch(url);
    body = await response.json();
    assert.equal(body.source, 'live');
    assert.equal(body.peopleOut, 4);
    const query = sql.find(text => text.includes('AS people_out'));
    assert.match(query, /audience IN \('friends','public'\)/, 'private visits must not be counted');
    assert.doesNotMatch(query, /going_count/, 'seeded venue metrics must not be counted');
    // Other /checkins paths stay behind the guard.
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/checkins/unknown-path`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (previous) require.cache[dbPath] = previous; else delete require.cache[dbPath];
    if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
  }
});
