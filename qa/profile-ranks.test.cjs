'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const ranks = require('../src/launch/ranks');

test('neighborhood ranks count distinct venues and stay status-only', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (id uuid PRIMARY KEY, neighborhood text, is_active boolean DEFAULT true);
      CREATE TABLE checkins (id uuid PRIMARY KEY, user_id uuid, venue_id uuid);`);
    const user = randomUUID();
    const backBay = [];
    for (let i = 0; i < 10; i++) {
      const venue = randomUUID();
      backBay.push(venue);
      await db.query('INSERT INTO venues(id,neighborhood,is_active) VALUES($1,$2,true)', [venue, 'Back Bay']);
      await db.query('INSERT INTO checkins(id,user_id,venue_id) VALUES($1,$2,$3)', [randomUUID(), user, venue]);
      await db.query('INSERT INTO checkins(id,user_id,venue_id) VALUES($1,$2,$3)', [randomUUID(), user, venue]);
    }
    for (let i = 0; i < 3; i++) {
      const venue = randomUUID();
      await db.query('INSERT INTO venues(id,neighborhood,is_active) VALUES($1,$2,true)', [venue, 'South End']);
      await db.query('INSERT INTO checkins(id,user_id,venue_id) VALUES($1,$2,$3)', [randomUUID(), user, venue]);
    }
    const result = await ranks.forUser(db, user);
    assert.equal(result.status_only, true);
    assert.equal(result.redeemable, false);
    assert.equal(result.monetary_value, null);
    assert.equal(result.unlocks.length, 1);
    assert.equal(result.unlocks[0].neighborhood, 'Back Bay');
    assert.equal(result.unlocks[0].rank, 'Local Explorer');
    assert.equal(result.earned.find(rank => rank.neighborhood === 'South End').title, 'Neighborhood Regular');
    assert.equal(result.earned.some(rank => rank.id === 'boston_legend'), false);
  } finally { await db.close(); }
});
