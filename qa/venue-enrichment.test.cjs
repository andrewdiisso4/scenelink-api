'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const enrichment = require('../src/services/venue-enrichment');

const backBay = {id: '11111111-1111-4111-8111-111111111111', slug: 'harbor-room', name: 'Harbor Room', neighborhood: 'Back Bay', address: '1 Newbury St', phone: '', website: '', price_level: null};
const sameDoor = {...backBay, id: '22222222-2222-4222-8222-222222222222', slug: 'harbor-room-2'};
const otherDoor = {...backBay, id: '33333333-3333-4333-8333-333333333333', slug: 'harbor-annex', address: '88 Boylston St'};

test('missing-data report groups real input by neighborhood and does not invent venues', () => {
  const report = enrichment.missingReport([backBay, {...otherDoor, neighborhood: '' , hours_display: 'Mo-Su 12:00-22:00'}]);
  assert.equal(report.venue_count, 2);
  assert.equal(report.by_neighborhood['Back Bay'].venues, 1);
  assert.equal(report.by_neighborhood['Back Bay'].missing.hours[0].name, 'Harbor Room');
  assert.equal(report.by_neighborhood.Unspecified.missing.hours.length, 0);
  assert.equal(report.by_neighborhood['Back Bay'].missing.address.length, 0);
});

test('duplicates require the same name and address, and closed status is detected', () => {
  const groups = enrichment.duplicateGroups([backBay, sameDoor, otherDoor]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].venues.map(venue => venue.slug).sort(), ['harbor-room', 'harbor-room-2']);
  assert.equal(enrichment.closedSignal({business_status: 'CLOSED_PERMANENTLY'}), true);
  assert.equal(enrichment.closedSignal({business_status: 'OPERATIONAL'}), false);
});

test('provider records attach only on an exact name match and never invent a rating', () => {
  const when = '2026-12-08T18:00:00.000Z';
  const match = enrichment.googleRecord(backBay, {
    id: 'places/abc', displayName: {text: 'Harbor Room'}, formattedAddress: '1 Newbury St, Boston, MA',
    nationalPhoneNumber: '(617) 555-0100', websiteUri: 'https://harbor.example', priceLevel: 'PRICE_LEVEL_MODERATE',
    businessStatus: 'CLOSED_TEMPORARILY', regularOpeningHours: {periods: [{open: {day: 1, hour: 11, minute: 0}, close: {day: 1, hour: 22, minute: 0}}]},
    photos: [{name: 'places/abc/photos/def'}], googleMapsUri: 'https://maps.google.com/?q=harbor',
  }, when);
  assert.equal(match.closed, true);
  assert.equal(match.fields.find(field => field.field === 'phone').verified, true);
  assert.equal(match.fields.find(field => field.field === 'phone').verified_at, when);
  assert.equal(match.fields.some(field => field.field === 'rating'), false);
  assert.equal(enrichment.googleRecord(backBay, {displayName: {text: 'Different Room'}}, when), null);
  assert.equal(enrichment.yelpRecord(backBay, {name: 'Harbor Room', is_closed: true, price: '$$', display_phone: '(617) 555-0100'}, when).closed, true);
  assert.equal(enrichment.foursquareRecord(backBay, {name: 'Not Harbor'}, when), null);
});

test('staging diff is reviewable and refuses production database targets', () => {
  const diff = enrichment.buildDiff([backBay], []);
  assert.equal(diff.writes_production_venues, false);
  assert.throws(() => enrichment.assertStagingTarget('postgresql://user:secret@example.com:5432/scenelink', {NODE_ENV: 'production', SCENELINK_ALLOW_ENRICHMENT_STAGING: 'yes'}), /REFUSED/);
  assert.throws(() => enrichment.assertStagingTarget('postgresql://user@127.0.0.1:5432/scenelink', {NODE_ENV: 'development', SCENELINK_ALLOW_ENRICHMENT_STAGING: 'yes'}), /REFUSED/);
  assert.doesNotThrow(() => enrichment.assertStagingTarget('postgresql://user@127.0.0.1:5432/scenelink_staging_review', {NODE_ENV: 'development', SCENELINK_ALLOW_ENRICHMENT_STAGING: 'yes'}));
  const statements = enrichment.stagingStatements({...diff, batch_id: '44444444-4444-4444-8444-444444444444', proposals: []});
  assert.equal(statements.some(([sql]) => /UPDATE\s+venues/i.test(sql)), false);
});

test('the enrichment command writes a diff from a fixture file and does not open a network socket', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-enrich-'));
  const input = path.join(dir, 'venues.json');
  const out = path.join(dir, 'diff.json');
  fs.writeFileSync(input, JSON.stringify([backBay]));
  const run = spawnSync(process.execPath, ['src/operations/venue-enrichment.cjs', 'report', '--input', input, '--out', out], {cwd: path.resolve(__dirname, '..'), encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const diff = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(diff.missing.by_neighborhood['Back Bay'].missing.phone[0].slug, 'harbor-room');
  assert.equal(diff.proposals.length, 0);
  const refused = spawnSync(process.execPath, ['src/operations/venue-enrichment.cjs', 'write-staging', '--diff', out], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8',
    env: {...process.env, NODE_ENV: 'production', STAGING_DATABASE_URL: 'postgresql://secret@db.internal:5432/scenelink', SCENELINK_ALLOW_ENRICHMENT_STAGING: 'yes'},
  });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /REFUSED/);
  assert.doesNotMatch(refused.stderr, /secret/);
});
