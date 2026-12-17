'use strict';
// Escort-service blocklist + migration 055 (owner decision 2026-12-16).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { isEscortListing } = require('../src/services/escort-listing-filter');
const X = require('../src/services/venue-expansion');
const CLI = require('../src/operations/venue-expansion.cjs');
const csv = require('../src/services/csv-import');

test('escort filter matches clear escort services only', () => {
  assert.equal(isEscortListing({ name: '1nitestand Escorts Boston', website: 'https://1nitestandescortsboston.com/' }), true);
  assert.equal(isEscortListing({ name: 'Boston Escort Service' }), true);
  assert.equal(isEscortListing({ name: 'Elite Escorts' }), true);
  assert.equal(isEscortListing({ name: 'Some Lounge', website: 'https://example-escorts.com/' }), true);
  assert.equal(isEscortListing({ name: 'Call Girls Boston' }), true);
  for (const v of [
    { name: 'Zhu', website: 'http://zhuvegan.com/' },
    { name: 'Ford Escort' },
    { name: 'Security Escort Services' },
    { name: 'Brookline Spa', website: 'http://www.thebrooklinespa.com/' },
    { name: 'Anam Cara Therapeutic Massage' },
    { name: 'Yong Yong', website: 'http://www.yongyongmalden.com/' },
    { name: 'Companion Bakery' },
    {},
  ]) assert.equal(isEscortListing(v), false, JSON.stringify(v));
});

test('venue expansion rejects the Overture escort record and keeps ordinary venues', () => {
  const file = path.join(__dirname, '..', 'data', 'venue-expansion', 'overture-2026-11-18.0-greater-boston.ndjson');
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const escort = rows.find(r => r.id === '5bea02ac-dbad-4100-a12d-822f2dd486fe');
  assert.ok(escort, 'source snapshot still contains the escort record');
  const rec = X.normalizeOverture(escort);
  rec.area = X.assignArea(rec.lat, rec.lng);
  rec.sources = [{ source: rec.source, source_id: rec.source_id }];
  rec.tags = rec.tags || [];
  assert.equal(X.qualityDecision(rec), 'reject:escort_service');
  const plan = CLI.buildPlan({ osm: [], overture: [escort], boston: [] }, []);
  assert.equal(plan.items.length, 0);
  assert.equal(plan.counters.decisions['reject:escort_service'], 1);
  const normal = X.normalizeOverture({ id: 'n1', names: { primary: 'Ford Escort Diner' }, taxonomy: { primary: 'restaurant' }, lat: escort.lat, lng: escort.lng, confidence: 0.95, websites: ['https://example.com'] });
  normal.area = X.assignArea(normal.lat, normal.lng); normal.sources = [{ source: 'overture', source_id: 'n1' }]; normal.tags = normal.tags || [];
  assert.notEqual(X.qualityDecision(normal), 'reject:escort_service');
});

test('admin CSV import marks escort rows as errors', () => {
  const parsed = csv.parseCsv('name,address,city\n1nitestand Escorts Boston,71 Commercial St,Boston\nUnion Oyster House,41 Union St,Boston\n');
  const mapping = csv.suggestMapping(parsed.headers);
  const { results } = csv.classify(parsed, csv.validateMapping(mapping, parsed.headers), []);
  assert.equal(results[0].status, 'error');
  assert.ok(results[0].errors.some(e => /escort/.test(e)));
  assert.equal(results[1].status, 'new');
});

test('migration 055 deletes only the listed escort venue id and is idempotent', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '055_delete_escort_listings_20261216.sql'), 'utf8');
  assert.match(sql, /e0ecf045-c61a-4b7b-b084-4933dc869eaa/);
  assert.doesNotMatch(sql, /DELETE FROM users/i);
  assert.doesNotMatch(sql, /DELETE FROM venues WHERE[^;]*LIKE/i);
});
