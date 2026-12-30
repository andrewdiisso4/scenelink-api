'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../src/services/venue-duplicate-discovery');

const dup = fs.readFileSync(path.join(__dirname, '../migrations/059_reviewed_osm_duplicates_20261230.sql'), 'utf8');
const hide = fs.readFileSync(path.join(__dirname, '../migrations/060_hide_closed_venues_20261230.sql'), 'utf8');

test('direct venue reads keep reviewed aliases reachable and still hide closed or hidden rows', () => {
  assert.equal(D.directReadableVenueSQL('v', {hidden_at: true}), 'v.hidden_at IS NULL');
  assert.equal(D.directReadableVenueSQL('v', {hidden_at: false}), 'TRUE');
  assert.doesNotMatch(D.directReadableVenueSQL('v', {hidden_at: true, duplicate_of: true, duplicate_review: true}), /duplicate_of/);
  assert.match(D.visibleDiscoveryHotSQL('v', {duplicate_of: true, duplicate_review: true, hidden_at: true}), /duplicate_of/);
});

test('duplicate suppression migration is reversible, identity-guarded, and never deletes or touches claimed rows', () => {
  assert.match(dup, /REQUIRES a verified backup/);
  assert.match(dup, /reviewed_osm_openstreetmap_twin_20261230/);
  assert.match(dup, /alias\.is_claimed IS NOT TRUE/);
  assert.match(dup, /canon\.is_claimed IS NOT TRUE/);
  assert.match(dup, /alias\.duplicate_of IS NULL/);
  assert.match(dup, /alias\.name = d\.name AND canon\.name = d\.name/);
  assert.doesNotMatch(dup, /\b(DELETE|DROP|TRUNCATE)\b/i);
  assert.equal((dup.match(/'[0-9a-f-]{36}', '[0-9a-f-]{36}'/g) || []).length, 20);
  for (const held of ['the-broadway', 'gennaro', 'the-well-thkhj', 'The Broadway', "Gennaro's", 'The Well']) {
    assert.equal(dup.includes(held), false, held);
  }
  assert.match(dup, /86affc1a-bf7f-418b-8c23-d6849c5f9459/);
  assert.match(dup, /Rollback/);
});

test('later cleanup migrations stay reversible, identity-guarded, and skip claimed rows', () => {
  const hide2 = fs.readFileSync(path.join(__dirname, '../migrations/061_hide_confirmed_closed_20261230.sql'), 'utf8');
  const dups = fs.readFileSync(path.join(__dirname, '../migrations/062_reviewed_pin_duplicates_20261230.sql'), 'utf8');
  const addr = fs.readFileSync(path.join(__dirname, '../migrations/063_fill_boston_license_addresses_20261230.sql'), 'utf8');
  for (const sql of [hide2, dups, addr]) {
    assert.match(sql, /REQUIRES a verified backup/);
    assert.match(sql, /is_claimed IS NOT TRUE/);
    assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE)\b/i);
  }
  assert.match(hide2, /Sweet Cheeks Q/);
  assert.match(hide2, /The Pearl/);
  assert.doesNotMatch(hide2, /B&G Oysters|The Broadway|Gennaro|The Well/);
  assert.match(dups, /Viko/);
  assert.match(dups, /Irie Jamaican/);
  assert.doesNotMatch(dups, /Little Pecan|Legal Sea|Cafe Angelinos/);
  assert.match(addr, /active-food-establishment-licenses|NULLIF\(btrim/);
  assert.equal((addr.match(/'[0-9a-f-]{36}'/g) || []).length, 17);
});

test('closed-venue hide migration is sticky, identity-guarded, and never deletes', () => {
  assert.match(hide, /REQUIRES a verified backup/);
  assert.match(hide, /v\.hidden_at IS NULL/);
  assert.match(hide, /v\.hidden_reason IS NULL/);
  assert.match(hide, /v\.is_claimed IS NOT TRUE/);
  assert.match(hide, /c086e243-8196-4d18-8075-aa5d1c5f433a/);
  assert.match(hide, /f798afee-6020-40ce-b334-ae40fa582d10/);
  assert.doesNotMatch(hide, /\b(DELETE|DROP|TRUNCATE)\b/i);
});
