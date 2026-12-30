'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.JWT_SECRET = process.env.JWT_SECRET || require('node:crypto').randomBytes(48).toString('hex');
const track = require('../src/routes/events-track');
const csv = require('../src/services/csv-import');
const titles = require('../src/services/user-titles');
const { applyAdminPhoto, publicVenue } = require('../src/services/venue-helpers');

test('event normalizer keeps only allow-listed events and properties', () => {
  assert.equal(track.normalize({ event: 'made_up' }), null);
  assert.equal(track.normalize({ event: 'venue_view', props: { venue_id: 'nope' } }), null);
  assert.deepEqual(track.normalize({ event: 'page_view', path: '/explore?q=x#y', props: { path: '/explore?email=a', extra: 1 } }), { event: 'page_view', path: '/explore', props: { path: '/explore' } });
  assert.deepEqual(track.normalize({ event: 'search', props: { q: '  Rooftop  BARS ', results: 0, surface: 'universal', user_email: 'x@y.z' } }).props, { q: 'rooftop bars', results: 0, surface: 'universal' });
  assert.equal(track.normalize({ event: 'search', props: { q: 'me@example.invalid', results: 1 } }), null, 'email-like search text is dropped');
  assert.equal(track.normalize({ event: 'search', props: { q: 'call 6175550100', results: 1 } }), null, 'phone-like search text is dropped');
  assert.deepEqual(track.normalize({ event: 'post', props: { has_photo: 'yes' } }).props, {});
  assert.deepEqual(Object.keys(track.EVENTS).sort(), ['checkin', 'concierge_ask', 'page_view', 'post', 'search', 'venue_save', 'venue_view', 'website_click']);
});

test('CSV parser handles quotes, commas, CRLF and blank lines', () => {
  const p = csv.parseCsv('\uFEFFname,address\r\n"Bar, The","1 ""Main"" St"\r\n\r\nCafe,2 Elm\n');
  assert.deepEqual(p.headers, ['name', 'address']);
  assert.deepEqual(p.rows, [{ name: 'Bar, The', address: '1 "Main" St' }, { name: 'Cafe', address: '2 Elm' }]);
});

test('CSV mapping suggests aliases and refuses image columns', () => {
  const m = csv.suggestMapping(['Venue Name', 'Street Address', 'Website', 'Image URL']);
  assert.equal(m.name, 'Venue Name'); assert.equal(m.address, 'Street Address'); assert.equal(m.website, 'Website');
  assert.equal(Object.values(m).includes('Image URL'), false);
  assert.throws(() => csv.validateMapping({ name: 'Venue Name', website: 'Image URL' }, ['Venue Name', 'Image URL']), /Image columns|Unknown/);
  assert.throws(() => csv.validateMapping({ address: 'Street Address' }, ['Street Address']), /venue name/);
});

test('CSV values are validated field by field', () => {
  assert.match(csv.cleanValue('website', 'https://ok.example.invalid').value, /^https:\/\/ok\.example\.invalid\/?$/);
  assert(csv.cleanValue('website', 'notaurl').error);
  assert(csv.cleanValue('website', 'javascript:alert(1)').error);
  assert.deepEqual(csv.cleanValue('price_level', '$$$'), { value: 3 });
  assert.deepEqual(csv.cleanValue('price_level', '2'), { value: 2 });
  assert(csv.cleanValue('price_level', '9').error);
  assert(csv.cleanValue('lat', '200').error);
  assert.deepEqual(csv.cleanValue('vibe_tags', 'cozy, late night'), { value: ['cozy', 'late night'] });
  assert.equal(csv.FIELD_NAMES.includes('image_url'), false);
  assert.equal(csv.FIELD_NAMES.includes('cover_image_url'), false);
});

test('fuzzy matching needs a close name plus the same address or a nearby point', () => {
  assert(csv.similarity(csv.normName("Joe's Bar & Grill"), csv.normName('Joes Bar and Grill')) >= 0.85);
  const index = [{ id: 'a', name: "Joe's Bar & Grill", address: '12 Main Street', lat: 42.35, lng: -71.06 }].map(v => ({ ...v, _name: csv.normName(v.name), _addr: csv.normAddress(v.address) }));
  assert.equal(csv.findMatch({ name: 'Joes Bar and Grill', address: '12 Main St' }, index).venue.id, 'a');
  assert.equal(csv.findMatch({ name: 'Joes Bar and Grill', address: '99 Other St' }, index), null);
  assert.equal(csv.findMatch({ name: 'Joes Bar and Grill', lat: 42.3501, lng: -71.0601 }, index).near, true);
  assert.equal(csv.findMatch({ name: 'Completely Different', address: '12 Main St' }, index), null);
});

test('classification marks new, match, update and error rows and never overwrites without opt-in', () => {
  const index = [{ id: 'a', slug: 'a', name: 'Fixture Hall', address: '1 Main St', website: 'https://old.example.invalid', phone: null, lat: null, lng: null }, { id: 'b', slug: 'b', name: 'Second Hall', address: '5 Main St', website: null, phone: null, lat: null, lng: null }].map(v => ({ ...v, _name: csv.normName(v.name), _addr: csv.normAddress(v.address) }));
  const parsed = csv.parseCsv('name,address,website,phone\nFixture Hall,1 Main St,https://new.example.invalid,617-555-0100\nSecond Hall,5 Main Street,,\nNew Place,2 Main St,,\n,3 Main St,,\nBad Site,4 Main St,notaurl,\nNew Place,2 Main St,,\n');
  const mapping = { name: 'name', address: 'address', website: 'website', phone: 'phone' };
  const r = csv.classify(parsed, mapping, index);
  assert.deepEqual(r.results.map(x => x.status), ['update', 'match', 'new', 'error', 'error', 'error']);
  assert.deepEqual(Object.keys(r.results[0].changes), ['phone']);
  assert.match(r.results[5].errors.join(), /duplicate of row 4/);
  const o = csv.classify(parsed, mapping, index, { overwrite: true });
  assert.deepEqual(Object.keys(o.results[0].changes).sort(), ['phone', 'website']);
  assert.deepEqual(r.counts, { new: 1, update: 1, match: 1, error: 3 });
  assert.match(csv.template(), /^name,/);
});

test('CSV import refuses files over the row limit', () => {
  const big = 'name\n' + Array.from({ length: csv.MAX_ROWS + 1 }, (_, i) => 'V' + i).join('\n');
  assert.throws(() => csv.parseCsv(big), /5,?000|rows/);
});

test('title ladder picks the highest reached rung and honors an active override', () => {
  const rungs = [
    { id: 1, name: 'Explorer', icon: '🧭', metric: 'checkins', threshold: 0, sort_order: 10 },
    { id: 2, name: 'Regular', icon: '⭐', metric: 'checkins', threshold: 5, sort_order: 20 },
    { id: 3, name: 'Insider', icon: '🔑', metric: 'checkins', threshold: 25, sort_order: 30 },
    { id: 4, name: 'Local Legend', icon: '👑', metric: 'checkins', threshold: 60, sort_order: 40, is_active: false },
  ];
  assert.equal(titles.pick(rungs, { checkins: 0 }).name, 'Explorer');
  assert.equal(titles.pick(rungs, { checkins: 30 }).name, 'Insider');
  assert.equal(titles.pick(rungs, { checkins: 100 }).name, 'Insider', 'inactive rungs are skipped');
  assert.deepEqual(titles.pick(rungs, { checkins: 0 }, 3), { id: 3, name: 'Insider', icon: '🔑', source: 'override' });
  assert.equal(titles.pick(rungs, { checkins: 0 }, 4).name, 'Explorer', 'an inactive override falls back');
  assert.throws(() => titles.validate({ name: 'X', metric: 'followers', threshold: 1, sort_order: 1 }), /Metric/);
  assert.throws(() => titles.validate({ name: '', metric: 'checkins', threshold: 1, sort_order: 1 }));
});

test('admin photo override changes only the public display, never stored image fields', () => {
  const row = { id: 'v', name: 'X', image_url: 'https://upload.wikimedia.org/a.jpg', cover_image_url: null, image_urls: ['https://upload.wikimedia.org/a.jpg', 'https://upload.wikimedia.org/b.jpg'] };
  const suppressed = applyAdminPhoto({ ...row, admin_photo: { mode: 'suppress', url: 'https://upload.wikimedia.org/a.jpg' } });
  assert.notEqual(suppressed.image_url, 'https://upload.wikimedia.org/a.jpg');
  assert.deepEqual(suppressed.image_urls, ['https://upload.wikimedia.org/b.jpg']);
  assert.equal(row.image_url, 'https://upload.wikimedia.org/a.jpg', 'the source row is not mutated');
  const out = publicVenue({ ...row, admin_photo: { mode: 'cover', url: 'https://upload.wikimedia.org/b.jpg' } });
  assert.equal('admin_photo' in out, false, 'the override is not exposed publicly');
});
