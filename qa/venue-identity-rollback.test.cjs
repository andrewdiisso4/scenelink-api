'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const migrations = [
  '064_reviewed_osm_duplicates_20261230.sql',
  '065_hide_closed_venues_20261230.sql',
  '066_hide_confirmed_closed_20261230.sql',
  '067_reviewed_pin_duplicates_20261230.sql',
  '068_fill_boston_license_addresses_20261230.sql',
  '069_clear_blu_spam_website_20270102.sql',
];

function readSql(name, dir) {
  return fs.readFileSync(path.join(root, dir, name), 'utf8');
}

test('every venue cleanup migration applies, rolls back, and stays rolled back on reapply', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE venues (
      id uuid PRIMARY KEY,
      slug text UNIQUE NOT NULL,
      name text NOT NULL,
      address text,
      city text,
      website text,
      is_claimed boolean DEFAULT false,
      is_active boolean DEFAULT true,
      hidden_at timestamptz,
      hidden_reason jsonb,
      duplicate_of uuid,
      duplicate_review jsonb NOT NULL DEFAULT '{}'::jsonb,
      field_provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz DEFAULT now()
    );
  `);

  const mig064 = readSql(migrations[0], 'migrations');
  const beehive = mig064.match(/\('86affc1a-bf7f-418b-8c23-d6849c5f9459', '([0-9a-f-]{36})', 'Beehive'/);
  const blu = mig064.match(/\('b1f68f51-c953-46d2-8810-c51bab2cb85a', '([0-9a-f-]{36})', 'Blu'/);
  assert.ok(beehive && blu);

  const insert = [
    [beehive[1], 'beehive-rpues', 'Beehive', '541 Tremont Street', 'Boston', null, false],
    ['86affc1a-bf7f-418b-8c23-d6849c5f9459', 'beehive-5029868021', 'Beehive', '541 Tremont Street', 'Boston', null, false],
    [blu[1], 'blu-xgf6f', 'Blu', '4 Avery Street', 'Boston', 'https://www.blurestaurant.com/', false],
    ['b1f68f51-c953-46d2-8810-c51bab2cb85a', 'blu-2469567948', 'Blu', '4 Avery Street', 'Boston', 'http://blurestaurant.com/', false],
    ['c086e243-8196-4d18-8075-aa5d1c5f433a', 'arclight', 'ArcLight Cinema', '60 Causeway Street', 'Boston', null, false],
    ['f798afee-6020-40ce-b334-ae40fa582d10', 'via-lago', 'Via Lago (Closed)', '1845 Massachusetts Avenue', 'Lexington', null, false],
    ['9b61eea0-11a7-4a6b-907e-3a9270f83f21', 'sweet-cheeks', 'Sweet Cheeks Q', '1381 Boylston Street', 'Boston', null, false],
    ['72b4845f-bb41-4828-91c5-870d31c4a0cb', 'bg', 'B&G Oysters', '550 Tremont St', 'Boston', null, false],
    ['5cdf4f58-0ee6-4760-b3a0-c490078f6a2a', 'gennaro-a', "Gennaro's", '5 North Square', 'Boston', null, false],
    ['bdd3ed25-c919-4b15-beba-f6f328eb245b', 'gennaro-b', "Gennaro's", '5 North Square', 'Boston', null, false],
    ['8fef8659-abc2-494c-862d-feb25bbd17fe', 'stetson', 'Stetson West Residence Hall', '10 Forsyth St', 'Boston', null, false],
    ['15c40719-dd8c-47d1-9f88-25a4d0e1f2ea', 'vikos-alias', "Viko's Pizza & Grill", '855 River St', 'Boston', null, false],
    ['b31ac42d-df33-414c-83af-a8a901cd0c24', 'vikos-canon', "Viko's Pizza & Grill", '855 River St', 'Boston', null, false],
    ['01db1b70-0823-4734-8aa5-2ec44dc97376', '89-charles', '89 Charles', null, 'Boston', null, false],
    ['667872aa-b744-4f84-808b-ec5e9f46cea4', 'broadway', 'The Broadway', '726 E Broadway', 'Boston', 'https://www.thebroadwaysouthboston.com/', true],
  ];
  for (const row of insert) {
    await db.query(
      'INSERT INTO venues (id, slug, name, address, city, website, is_claimed) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      row
    );
  }

  for (const file of migrations) await db.exec(readSql(file, 'migrations'));

  assert.equal((await db.query(`SELECT duplicate_of FROM venues WHERE slug = 'beehive-5029868021'`)).rows[0].duplicate_of, beehive[1]);
  assert.equal((await db.query(`SELECT hidden_at IS NOT NULL AS hidden FROM venues WHERE slug = 'arclight'`)).rows[0].hidden, true);
  assert.equal((await db.query(`SELECT hidden_at IS NOT NULL AS hidden FROM venues WHERE slug = 'bg'`)).rows[0].hidden, true);
  assert.equal((await db.query(`SELECT hidden_at IS NOT NULL AS hidden FROM venues WHERE slug = 'gennaro-a'`)).rows[0].hidden, true);
  assert.equal((await db.query(`SELECT hidden_at IS NOT NULL AS hidden FROM venues WHERE slug = 'stetson'`)).rows[0].hidden, true);
  assert.equal((await db.query(`SELECT duplicate_review->>'status' AS status FROM venues WHERE slug = 'vikos-alias'`)).rows[0].status, 'reviewed_duplicate');
  assert.equal((await db.query(`SELECT address FROM venues WHERE slug = '89-charles'`)).rows[0].address, '89 Charles');
  assert.equal((await db.query(`SELECT website FROM venues WHERE slug = 'blu-xgf6f'`)).rows[0].website, null);
  assert.equal((await db.query(`SELECT website FROM venues WHERE slug = 'blu-2469567948'`)).rows[0].website, null);
  const broadway = (await db.query(`SELECT website, hidden_at, duplicate_of FROM venues WHERE slug = 'broadway'`)).rows[0];
  assert.equal(broadway.website, 'https://www.thebroadwaysouthboston.com/');
  assert.equal(broadway.hidden_at, null);
  assert.equal(broadway.duplicate_of, null);

  for (const file of migrations) await db.exec(readSql(file, 'migrations'));
  assert.equal((await db.query(`SELECT duplicate_review->>'status' AS status FROM venues WHERE slug = 'beehive-5029868021'`)).rows[0].status, 'reviewed_duplicate');

  for (const file of migrations) await db.exec(readSql(file, 'docs/rollback'));

  assert.equal((await db.query(`SELECT duplicate_of FROM venues WHERE slug = 'beehive-5029868021'`)).rows[0].duplicate_of, null);
  assert.equal((await db.query(`SELECT duplicate_review->>'status' AS status FROM venues WHERE slug = 'beehive-5029868021'`)).rows[0].status, 'rolled_back');
  assert.equal((await db.query(`SELECT hidden_at FROM venues WHERE slug = 'arclight'`)).rows[0].hidden_at, null);
  assert.equal((await db.query(`SELECT hidden_reason->>'rule' AS rule FROM venues WHERE slug = 'arclight'`)).rows[0].rule, 'permanently_closed_reported');
  assert.equal((await db.query(`SELECT hidden_at FROM venues WHERE slug = 'stetson'`)).rows[0].hidden_at, null);
  assert.equal((await db.query(`SELECT address FROM venues WHERE slug = '89-charles'`)).rows[0].address, null);
  assert.equal((await db.query(`SELECT website FROM venues WHERE slug = 'blu-xgf6f'`)).rows[0].website, 'https://www.blurestaurant.com/');

  for (const file of migrations) await db.exec(readSql(file, 'migrations'));
  assert.equal((await db.query(`SELECT duplicate_of FROM venues WHERE slug = 'beehive-5029868021'`)).rows[0].duplicate_of, null);
  assert.equal((await db.query(`SELECT hidden_at FROM venues WHERE slug = 'arclight'`)).rows[0].hidden_at, null);
  assert.equal((await db.query(`SELECT hidden_at FROM venues WHERE slug = 'bg'`)).rows[0].hidden_at, null);
  assert.equal((await db.query(`SELECT address FROM venues WHERE slug = '89-charles'`)).rows[0].address, null);
  assert.equal((await db.query(`SELECT website FROM venues WHERE slug = 'blu-xgf6f'`)).rows[0].website, 'https://www.blurestaurant.com/');
  assert.equal((await db.query(`SELECT website FROM venues WHERE slug = 'broadway'`)).rows[0].website, 'https://www.thebroadwaysouthboston.com/');

  await db.close();
});
