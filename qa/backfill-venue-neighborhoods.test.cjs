'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {PGlite} = require('@electric-sql/pglite');
const neighborhoods = require('../src/services/neighborhoods');
const backfill = require('../scripts/backfill-venue-neighborhoods.cjs');

function northOfCatalog(meters) {
  let best = null;
  for (const neighborhood of neighborhoods.list()) {
    for (const rings of neighborhood.polygons) {
      for (const [lng, lat] of rings[0]) {
        if (!best || lat > best.lat) best = {lat, lng};
      }
    }
  }
  return {lat: best.lat + meters / 111320, lng: best.lng};
}

test('coordinate match uses the 52-neighborhood catalog, then a bounded nearest fallback', () => {
  assert.equal(neighborhoods.list().length, 52);
  const inside = backfill.matchCoordinate(42.3647, -71.0542);
  assert.equal(inside.slug, 'north-end');
  assert.equal(inside.method, 'polygon');
  assert.equal(inside.distance_m, 0);
  assert.equal(backfill.matchCoordinate(42.351, -71.045).slug, 'seaport');
  assert.equal(backfill.matchCoordinate(41, -70), null);
  assert.equal(backfill.matchCoordinate(null, -71), null);

  const near = northOfCatalog(400);
  const hit = backfill.matchCoordinate(near.lat, near.lng);
  assert.equal(neighborhoods.assignNeighborhood(near.lat, near.lng), null);
  assert.ok(hit, 'a point just outside the curated extent still matches');
  assert.equal(hit.method, 'nearest');
  assert.ok(hit.distance_m <= backfill.NEAREST_RADIUS_M);
  assert.ok(neighborhoods.bySlug(hit.slug));
  const far = northOfCatalog(20000);
  assert.equal(backfill.matchCoordinate(far.lat, far.lng), null);
});

test('mode defaults to dry-run and refuses a non-local or production database', () => {
  assert.deepEqual(backfill.resolveMode([]), {apply: false, dry: true});
  assert.deepEqual(backfill.resolveMode(['--dry-run']), {apply: false, dry: true});
  assert.equal(backfill.resolveMode(['--apply']).apply, true);
  assert.throws(() => backfill.resolveMode(['--apply', '--dry-run']), /either --dry-run or --apply/);
  assert.equal(backfill.isLocalDatabase('postgres://scenelink:secret@127.0.0.1:5432/scenelink'), true);
  assert.equal(backfill.isLocalDatabase('postgres://scenelink:secret@db.example.com:5432/scenelink'), false);
  assert.equal(backfill.isProduction({NODE_ENV: 'production'}), true);
  assert.equal(backfill.isProduction({RENDER: 'true', NODE_ENV: 'test'}), true);
});

test('dry-run writes nothing; apply fills only blank slugs and is idempotent', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      neighborhood text,
      neighborhood_slug text,
      lat numeric,
      lng numeric,
      is_active boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT '2020-01-01T00:00:00Z'
    );`);
    const near = northOfCatalog(400);
    const far = northOfCatalog(20000);
    const rows = [
      ['11111111-1111-4111-8111-111111111111', 'North End Room', 'North End', null, 42.3647, -71.0542, true],
      ['22222222-2222-4222-8222-222222222222', 'Harbor', 'Seaport', '', 42.351, -71.045, true],
      ['33333333-3333-4333-8333-333333333333', 'Far Away', 'Boston', null, 41, -70, true],
      ['44444444-4444-4444-8444-444444444444', 'Already Labeled', 'Back Bay', 'beacon-hill', 42.351, -71.081, true],
      ['55555555-5555-4555-8555-555555555555', 'Closed Room', 'North End', null, 42.3647, -71.0542, false],
      ['66666666-6666-4666-8666-666666666666', 'No Coordinates', 'Boston', null, null, null, true],
      ['77777777-7777-4777-8777-777777777777', 'Just Outside', null, null, near.lat, near.lng, true],
      ['88888888-8888-4888-8888-888888888888', 'Way Outside', null, null, far.lat, far.lng, true],
    ];
    for (const row of rows) {
      await db.query(`INSERT INTO venues (id, name, neighborhood, neighborhood_slug, lat, lng, is_active)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, row);
    }
    const before = (await db.query('SELECT id, name, neighborhood, neighborhood_slug, lat, lng, is_active, updated_at FROM venues ORDER BY id')).rows;
    await assert.rejects(
      () => backfill.run({db, apply: true, env: {NODE_ENV: 'production'}}),
      /production/
    );
    assert.deepEqual((await db.query('SELECT id, neighborhood_slug FROM venues ORDER BY id')).rows, before.map(row => ({id: row.id, neighborhood_slug: row.neighborhood_slug})));

    const dry = await backfill.run({db, apply: false, env: {NODE_ENV: 'test'}});
    assert.equal(dry.mode, 'dry_run');
    assert.equal(dry.applied, 0);
    assert.equal(dry.production_writes, false);
    assert.equal(dry.candidates, 5);
    assert.equal(dry.matched, 3);
    assert.equal(dry.unmatched, 2);
    assert.equal(dry.by_neighborhood.seaport, 1);
    assert.ok(dry.by_neighborhood['north-end'] >= 1);
    assert.equal(Object.values(dry.by_neighborhood).reduce((sum, n) => sum + n, 0), 3);
    assert.deepEqual((await db.query('SELECT id, name, neighborhood, neighborhood_slug, lat, lng, is_active, updated_at FROM venues ORDER BY id')).rows, before);

    const applied = await backfill.run({db, apply: true, env: {NODE_ENV: 'test'}});
    assert.equal(applied.mode, 'apply');
    assert.equal(applied.applied, 3);
    assert.deepEqual(applied.by_neighborhood, dry.by_neighborhood);
    const after = (await db.query('SELECT id, name, neighborhood, neighborhood_slug, lat, lng, is_active, updated_at FROM venues ORDER BY id')).rows;
    assert.equal(after.length, before.length);
    const byId = Object.fromEntries(after.map(row => [row.id, row]));
    assert.equal(byId[rows[0][0]].neighborhood_slug, 'north-end');
    assert.equal(byId[rows[1][0]].neighborhood_slug, 'seaport');
    assert.equal(byId[rows[2][0]].neighborhood_slug, null);
    assert.equal(byId[rows[3][0]].neighborhood_slug, 'beacon-hill');
    assert.equal(byId[rows[4][0]].neighborhood_slug, null);
    assert.equal(byId[rows[5][0]].neighborhood_slug, null);
    assert.ok(byId[rows[6][0]].neighborhood_slug);
    assert.equal(neighborhoods.bySlug(byId[rows[6][0]].neighborhood_slug).slug, byId[rows[6][0]].neighborhood_slug);
    assert.equal(byId[rows[7][0]].neighborhood_slug, null);
    for (const row of after) {
      const prior = before.find(item => item.id === row.id);
      assert.equal(row.neighborhood, prior.neighborhood);
      assert.equal(String(row.lat), String(prior.lat));
      assert.equal(String(row.lng), String(prior.lng));
      assert.equal(row.is_active, prior.is_active);
      assert.equal(new Date(row.updated_at).toISOString(), new Date(prior.updated_at).toISOString());
    }

    const again = await backfill.run({db, apply: true, env: {NODE_ENV: 'test'}});
    assert.equal(again.applied, 0);
    assert.equal(again.matched, 0);
    assert.equal(again.unmatched, 2);
    assert.deepEqual((await db.query('SELECT id, neighborhood_slug, neighborhood, lat, lng FROM venues ORDER BY id')).rows,
      after.map(row => ({id: row.id, neighborhood_slug: row.neighborhood_slug, neighborhood: row.neighborhood, lat: row.lat, lng: row.lng})));
  } finally {
    await db.close();
  }
});
