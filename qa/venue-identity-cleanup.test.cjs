'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../src/services/venue-duplicate-discovery');

const files = {
  dup: 'migrations/064_reviewed_osm_duplicates_20261230.sql',
  hide: 'migrations/065_hide_closed_venues_20261230.sql',
  hide2: 'migrations/066_hide_confirmed_closed_20261230.sql',
  pins: 'migrations/067_reviewed_pin_duplicates_20261230.sql',
  addr: 'migrations/068_fill_boston_license_addresses_20261230.sql',
  blu: 'migrations/069_clear_blu_spam_website_20270102.sql',
};
const sql = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, fs.readFileSync(path.join(__dirname, '..', file), 'utf8')]));

test('direct venue reads keep reviewed aliases reachable and still hide closed or hidden rows', () => {
  assert.equal(D.directReadableVenueSQL('v', {hidden_at: true}), 'v.hidden_at IS NULL');
  assert.equal(D.directReadableVenueSQL('v', {hidden_at: false}), 'TRUE');
  assert.doesNotMatch(D.directReadableVenueSQL('v', {hidden_at: true, duplicate_of: true, duplicate_review: true}), /duplicate_of/);
  assert.match(D.visibleDiscoveryHotSQL('v', {duplicate_of: true, duplicate_review: true, hidden_at: true}), /duplicate_of/);
});

test('cleanup migrations are numbered after main 059 and PR 209 claims 060-063', () => {
  const names = fs.readdirSync(path.join(__dirname, '../migrations'));
  for (const file of Object.values(files)) assert.equal(names.includes(path.basename(file)), true, file);
  for (const stale of ['059_reviewed_osm_duplicates_20261230.sql', '060_hide_closed_venues_20261230.sql', '061_hide_confirmed_closed_20261230.sql', '062_reviewed_pin_duplicates_20261230.sql', '063_fill_boston_license_addresses_20261230.sql']) {
    assert.equal(names.includes(stale), false, stale);
  }
  for (const file of Object.values(files)) {
    assert.equal(fs.existsSync(path.join(__dirname, '../docs/rollback', path.basename(file))), true, file);
  }
});

test('duplicate suppression migration is reversible, identity-guarded, and never deletes or touches claimed rows', () => {
  assert.match(sql.dup, /REQUIRES a verified backup/);
  assert.match(sql.dup, /reviewed_osm_openstreetmap_twin_20261230/);
  assert.match(sql.dup, /alias\.is_claimed IS NOT TRUE/);
  assert.match(sql.dup, /canon\.is_claimed IS NOT TRUE/);
  assert.match(sql.dup, /rolled_back/);
  assert.match(sql.dup, /alias\.name = d\.name AND canon\.name = d\.name/);
  assert.doesNotMatch(sql.dup, /\b(DELETE|DROP|TRUNCATE)\b/i);
  assert.equal((sql.dup.match(/'[0-9a-f-]{36}', '[0-9a-f-]{36}'/g) || []).length, 27);
  for (const held of ['the-broadway', 'The Broadway', 'The Well']) {
    assert.equal(sql.dup.includes(held), false, held);
  }
  assert.match(sql.dup, /86affc1a-bf7f-418b-8c23-d6849c5f9459/);
});

test('later cleanup migrations stay reversible, identity-guarded, and skip claimed rows', () => {
  for (const text of [sql.hide2, sql.pins, sql.addr, sql.blu]) {
    assert.match(text, /REQUIRES a verified backup/);
    assert.match(text, /is_claimed IS NOT TRUE/);
    assert.doesNotMatch(text, /\b(DELETE|DROP|TRUNCATE)\b/i);
  }
  assert.match(sql.hide2, /Sweet Cheeks Q/);
  assert.match(sql.hide2, /B&G Oysters/);
  assert.match(sql.hide2, /Gennaro/);
  assert.match(sql.hide2, /Stetson West Residence Hall/);
  assert.doesNotMatch(sql.hide2, /the-broadway|the-well-|ciao-roma-boston/);
  assert.doesNotMatch(sql.hide2, /'Ciao Roma'/);
  assert.match(sql.pins, /Viko/);
  assert.match(sql.pins, /Irie Jamaican/);
  assert.doesNotMatch(sql.pins, /Little Pecan|Legal Sea|Cafe Angelinos/);
  assert.match(sql.addr, /boston_license_address_fill_20261230/);
  assert.equal((sql.addr.match(/'[0-9a-f-]{36}'/g) || []).length, 17);
  assert.match(sql.blu, /blurestaurant\\.com/);
  assert.match(sql.blu, /74574ecf-b28e-4e5c-a1d5-b94546190540/);
});

test('closed-venue hide migration is sticky, identity-guarded, and never deletes', () => {
  assert.match(sql.hide, /REQUIRES a verified backup/);
  assert.match(sql.hide, /v\.hidden_at IS NULL/);
  assert.match(sql.hide, /v\.hidden_reason IS NULL/);
  assert.match(sql.hide, /v\.is_claimed IS NOT TRUE/);
  assert.match(sql.hide, /c086e243-8196-4d18-8075-aa5d1c5f433a/);
  assert.match(sql.hide, /f798afee-6020-40ce-b334-ae40fa582d10/);
  assert.doesNotMatch(sql.hide, /\b(DELETE|DROP|TRUNCATE)\b/i);
});
