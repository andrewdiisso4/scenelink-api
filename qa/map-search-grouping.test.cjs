'use strict';
// Map, search and Concierge share one display grouping of provider time slots.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { groupEventSlots, normalizeTitle } = require('../src/services/event-grouping');
const { toEventRow, importOnce, coordinates } = require('../src/services/event-import-scheduler');

const VENUE = '11111111-1111-4111-8111-111111111111';
let n = 0;
const uuid = () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0');
const ev = (title, extra = {}) => ({ id: uuid(), title, venue_id: null, venue_name: 'The Sports Museum', date: '2026-12-10',
  start_time: '10:00:00', event_url: 'https://ticketmaster.example/' + n, attraction_key: null, ...extra });

const MUSEUM = { attraction_key: 'K-museum', event_class: 'sports|museum|attraction' };
const HOURS = ['10:00:00', '11:00:00', '12:00:00', '13:00:00', '14:00:00', '15:00:00'];

test('Sports Museum Tour hourly entry slots collapse to one card per day; every slot keeps its own ticket link', () => {
  const rows = HOURS.map((h, i) => ev('The Sports Museum Tour', { ...MUSEUM, start_time: h, event_url: 'https://ticketmaster.example/tour-' + i }));
  rows.reverse();
  const cards = groupEventSlots(rows);
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.grouped, true);
  assert.equal(card.slot_count, 6);
  assert.deepEqual(card.slots.map(s => s.start_time), HOURS);
  assert.deepEqual(card.slots.map(s => s.event_url), HOURS.map((_, i) => 'https://ticketmaster.example/tour-' + i));
  assert.equal(new Set(card.slots.map(s => s.id)).size, 6, 'no DB row is merged away');
  assert.equal(card.id, card.slots[0].id, 'card points at the earliest real slot');
  const twoDays = groupEventSlots([...rows, ev('The Sports Museum Tour', { ...MUSEUM, date: '2026-12-11', start_time: '10:00:00' }), ev('The Sports Museum Tour', { ...MUSEUM, date: '2026-12-11', start_time: '11:00:00' })]);
  assert.equal(twoDays.length, 2, 'each day is its own card');
});

test('timed entry is also confirmed by a Miscellaneous/Tour class plus a regular slot cadence', () => {
  const weak = { attraction_key: 'K-tour', event_class: 'miscellaneous|tour' };
  const regular = ['10:00:00', '10:30:00', '11:00:00'].map(t => ev('Harbor Walk', { ...weak, venue_name: 'Harbor', start_time: t }));
  assert.equal(groupEventSlots(regular).length, 1);
  assert.equal(groupEventSlots(regular.slice(0, 2)).length, 2, 'two slots are not a cadence');
  const irregular = ['10:00:00', '10:30:00', '13:00:00'].map(t => ev('Harbor Walk', { ...weak, venue_name: 'Harbor', start_time: t }));
  assert.equal(groupEventSlots(irregular).length, 3, 'irregular times stay separate');
  const performance = ['10:00:00', '11:00:00', '12:00:00'].map(t => ev('Harbor Show', { attraction_key: 'K-p', event_class: 'miscellaneous|comedy', venue_name: 'Harbor', start_time: t }));
  assert.equal(groupEventSlots(performance).length, 3, 'a performance class never groups on the weak path');
});

test('two separately ticketed performances with the same title, venue and day stay two cards', () => {
  const show = { attraction_key: 'K-hamilton', event_class: 'arts & theatre|theatre|musical' };
  const matinee = ev('Hamilton', { ...show, venue_name: 'Citizens Opera House', start_time: '14:00:00', event_url: 'https://ticketmaster.example/ham-2pm' });
  const evening = ev('Hamilton', { ...show, venue_name: 'Citizens Opera House', start_time: '20:00:00', event_url: 'https://ticketmaster.example/ham-8pm' });
  const cards = groupEventSlots([matinee, evening]);
  assert.equal(cards.length, 2);
  assert(cards.every(c => c.grouped === false && c.slot_count === 1));
  assert.deepEqual(cards.map(c => c.event_url), ['https://ticketmaster.example/ham-2pm', 'https://ticketmaster.example/ham-8pm']);
  // Even with no classification at all, or no attraction id, a title/venue/day match alone never groups.
  assert.equal(groupEventSlots([{ ...matinee, event_class: null }, { ...evening, event_class: null }]).length, 2);
  assert.equal(groupEventSlots([{ ...matinee, attraction_key: null }, { ...evening, attraction_key: null }]).length, 2);
  // A mixed series (one row unclassified) is not confirmed either.
  const museum = HOURS.slice(0, 3).map(h => ev('The Sports Museum Tour', { ...MUSEUM, start_time: h }));
  assert.equal(groupEventSlots([...museum.slice(0, 2), { ...museum[2], event_class: null }]).length, 3);
});

test('a concert and a game at the same venue on the same day stay separate cards', () => {
  const concert = ev('Andrea Bocelli', { venue_name: 'TD Garden', start_time: '19:30:00', attraction_key: 'K-boc', event_class: 'music|classical' });
  const game = ev('Boston Celtics vs. Washington Wizards', { venue_name: 'TD Garden', start_time: '19:30:00', attraction_key: 'K-cel', event_class: 'sports|basketball|nba' });
  const matinee = ev('Boston Celtics vs. Washington Wizards', { venue_name: 'TD Garden', start_time: '13:00:00', attraction_key: 'K-other', event_class: 'sports|basketball|nba' });
  const cards = groupEventSlots([concert, game, matinee]);
  assert.equal(cards.length, 3);
  assert(cards.every(c => c.grouped === false && c.slot_count === 1 && c.slots.length === 1));
});

test('grouping identity: normalized title, venue, day and distinct start times must all match', () => {
  const a = ev('The Sports Museum Tour (Timed)', { ...MUSEUM, start_time: '10:00:00' });
  const b = ev('the sports museum tour timed', { ...MUSEUM, start_time: '11:00:00' });
  assert.equal(normalizeTitle(a.title), normalizeTitle(b.title));
  assert.equal(groupEventSlots([a, b]).length, 1);
  assert.equal(groupEventSlots([a, { ...b, venue_name: 'The Wilbur' }]).length, 2, 'different venue');
  assert.equal(groupEventSlots([a, { ...b, date: '2026-12-11' }]).length, 2, 'different day');
  assert.equal(groupEventSlots([a, { ...b, start_time: '10:00:00' }]).length, 2, 'same time twice is two listings');
  assert.equal(groupEventSlots([a, { ...b, venue_name: null }]).length, 2, 'unknown venue never groups');
  assert.equal(groupEventSlots([a, { ...b, attraction_key: 'K-other' }]).length, 2, 'different attraction ids');
  assert.equal(groupEventSlots([{ ...a, venue_id: VENUE }, { ...b, venue_id: VENUE, venue_name: 'Renamed' }]).length, 1, 'linked venue id wins');
  assert.deepEqual(groupEventSlots([]), []);
});

test('Ticketmaster import stores only the provider venue location and attraction id', () => {
  const rec = { source: 'ticketmaster', external_id: 'x', title: 'Show', source_url: 'https://www.ticketmaster.com/event/x', provider_status: 'onsale',
    local_date: '2026-12-20', local_time: '19:30:00',
    raw: { classifications: [{ segment: { name: 'Miscellaneous' }, genre: { name: 'Undefined' }, type: { name: 'Tour' } }], _embedded: { venues: [{ name: 'TD Garden', location: { latitude: '42.366303', longitude: '-71.062228' } }], attractions: [{ id: 'K8vZ', classifications: [{ segment: { name: 'Miscellaneous' }, genre: { name: 'Museum' } }] }] } } };
  const row = toEventRow(rec, '2026-12-09');
  assert.equal(row.lat, 42.366303); assert.equal(row.lng, -71.062228); assert.equal(row.attraction_key, 'K8vZ');
  assert.equal(row.event_class, 'miscellaneous|undefined|tour|museum', 'classification names only, event then attraction');
  assert.deepEqual(coordinates({ latitude: 'abc', longitude: '1' }), { lat: null, lng: null });
  assert.deepEqual(coordinates({ latitude: '0', longitude: '0' }), { lat: null, lng: null });
  assert.deepEqual(coordinates({ latitude: '91', longitude: '1' }), { lat: null, lng: null });
  assert.deepEqual(coordinates(undefined), { lat: null, lng: null });
});

test('import writes provider coordinates on insert and update', async () => {
  const sql = [];
  const client = { async query(text, params = []) { sql.push({ text, params });
    if (text.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
    if (text.startsWith('SELECT id FROM venues')) return { rows: [] };
    if (text.startsWith('UPDATE events SET title')) return { rowCount: 0 };
    return { rows: [], rowCount: 1 }; }, release() {} };
  const rec = { source: 'ticketmaster', external_id: 'loc', title: 'Located', source_url: 'https://www.ticketmaster.com/event/loc', provider_status: 'onsale',
    local_date: '2026-12-20', local_time: '19:30:00', raw: { _embedded: { venues: [{ name: 'Agganis Arena', location: { latitude: '42.3522', longitude: '-71.1186' } }], attractions: [{ id: 'A1' }] } } };
  await importOnce({ async connect() { return client; } }, { env: { TICKETMASTER_API_KEY: 'k', NODE_ENV: 'production' }, collect: async () => ({ records: [rec], complete: true }), now: () => new Date('2026-12-09T12:00:00Z'), log: { log() {}, error() {} } });
  const update = sql.find(q => q.text.startsWith('UPDATE events SET title'));
  const insert = sql.find(q => q.text.startsWith('INSERT INTO events'));
  assert.match(update.text, /lat=\$11,lng=\$12,attraction_key=\$13,event_class=\$14/);
  assert.deepEqual(insert.params.slice(10, 14), [42.3522, -71.1186, 'A1', null]);
  assert.equal(insert.params[14], 'allston');
  assert.match(update.text, /neighborhood_slug=\$15/);
  assert.match(insert.text, /neighborhood_slug,image_url,attraction_name\) VALUES\(/);
});

// The route modules load launch/session.js, which refuses to start without a real-looking JWT secret.
// Tests supply a throwaway, clearly test-only secret for the duration of the call and restore the
// environment afterwards; production code has no default and still throws without JWT_SECRET.
function withTestJwtSecret(fn) {
  const before = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-only-jwt-secret-' + require('node:crypto').randomBytes(24).toString('hex');
  return Promise.resolve().then(fn).finally(() => { if (before === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = before; });
}

function withDatabase(handler, fn) {
  const dbPath = require.resolve('../src/config/database');
  const previous = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: handler } };
  const mods = ['../src/routes/map', '../src/launch/discovery'].map(m => require.resolve(m));
  mods.forEach(m => delete require.cache[m]);
  return withTestJwtSecret(fn).finally(() => {
    if (previous) require.cache[dbPath] = previous; else delete require.cache[dbPath];
    mods.forEach(m => delete require.cache[m]);
  });
}

async function call(app, url) {
  const server = app.listen(0);
  try {
    const r = await fetch('http://127.0.0.1:' + server.address().port + url);
    return { status: r.status, body: await r.json() };
  } finally { server.close(); }
}

const OPEN_HOURS = { periods: [0, 1, 2, 3, 4, 5, 6].map(day => ({ open: { day, hour: 0, minute: 0 }, close: { day, hour: 23, minute: 59 } })) };
const VERIFIED_HOURS_PROVENANCE = {
  hours_json: { status: 'reviewed', value: OPEN_HOURS, source_url: 'https://harborbar.example/hours', observed_at: '2026-12-10' },
};
const venueRows = [
  { id: VENUE, slug: 'harbor-bar', name: 'Harbor Bar', type: 'bar', category: 'bar', neighborhood: 'Seaport', lat: '42.351', lng: '-71.045', hours_json: OPEN_HOURS, hours_display: 'Daily', field_provenance: VERIFIED_HOURS_PROVENANCE, image_url: null, google_photo_names: null },
  { id: '22222222-2222-4222-8222-222222222222', slug: 'unknown-hours', name: 'Unknown Hours', type: 'restaurant', category: 'restaurant', neighborhood: 'Back Bay', lat: '42.349', lng: '-71.08', hours_json: null, hours_display: null, field_provenance: {}, image_url: 'https://images.unsplash.com/x', google_photo_names: ['places/p/photos/q'] },
  { id: '33333333-3333-4333-8333-333333333333', slug: 'unverified-hours', name: 'Unverified Hours', type: 'restaurant', category: 'restaurant', neighborhood: 'South End', lat: '42.342', lng: '-71.072', hours_json: OPEN_HOURS, hours_display: 'Daily', field_provenance: {}, image_url: null, google_photo_names: null },
];
function eventRows() {
  const base = { source: 'ticketmaster', source_review_status: 'reviewed', source_url: 'https://tm.example/x', attending_count: 0 };
  const tour = ['10:00:00', '11:00:00', '12:00:00'].map((t, i) => ({ ...base, id: uuid(), title: 'The Sports Museum Tour', venue_name: 'The Sports Museum', date: '2026-12-10', start_time: t, event_url: 'https://tm.example/tour' + i, lat: '42.3663', lng: '-71.0622', attraction_key: 'K-museum', event_class: 'sports|museum|attraction' }));
  const concert = { ...base, id: uuid(), title: 'Concert', venue_name: 'The Sports Museum', date: '2026-12-10', start_time: '19:00:00', event_url: 'https://tm.example/c', lat: '42.3663', lng: '-71.0622' };
  const unlocated = { ...base, id: uuid(), title: 'Nowhere Show', venue_name: 'Unknown Hall', date: '2026-12-10', start_time: '20:00:00', event_url: 'https://tm.example/n', lat: null, lng: null };
  return [...tour, concert, unlocated];
}

test('GET /api/map/points returns every located venue and grouped located events with coverage counts', async () => {
  const seen = [];
  const rows = eventRows();
  await withDatabase(async (text, params = []) => {
    seen.push({ text, params });
    if (text.includes('AS venues_total')) return { rows: [{ venues_total: 3, venues_with_coords: 2, events_total: 5, events_with_coords: 4 }] };
    if (text.includes('FROM venues v WHERE')) return { rows: venueRows };
    if (text.includes('FROM events e')) return { rows };
    return { rows: [] };
  }, async () => {
    const app = express(); app.use('/api/map', require('../src/routes/map'));
    const all = await call(app, '/api/map/points');
    assert.equal(all.status, 200);
    assert.deepEqual(all.body.coverage, { venues: { total: 3, with_coords: 2, without_coords: 1 }, events: { total: 5, with_coords: 4, without_coords: 1 } });
    assert.equal(all.body.venues.length, 3);
    assert.equal(all.body.venues[0].open_now_status, 'open');
    assert.equal(all.body.venues[0].hours_verified, true);
    assert.equal(all.body.venues[2].open_now_status, 'unknown', 'unverified hours never report Open now on the map');
    assert.equal(all.body.venues[2].hours_verified, false);
    assert.equal(all.body.venues[0].url, '/venues/harbor-bar');
    assert.equal(all.body.venues[0].category, 'bars');
    // Map preview cards carry no Google Places photos (venue pages keep them with attribution).
    assert.equal(all.body.venues[1].thumbnail_url, null);
    assert(all.body.venues.every(v => !/\/api\/photo|googleapis|googleusercontent/i.test(v.thumbnail_url || '')));
    assert.deepEqual(all.body.events.map(e => [e.title, e.slot_count]), [['The Sports Museum Tour', 3], ['Concert', 1]], 'one pin per grouped card');
    assert.deepEqual(all.body.events[0].slots.map(s => s.event_url), ['https://tm.example/tour0', 'https://tm.example/tour1', 'https://tm.example/tour2']);
    assert.equal(all.body.events_without_coords, 1);
    assert.equal(all.body.events[0].url, '/events/' + all.body.events[0].id);

    const open = await call(app, '/api/map/points?open_now=1');
    assert.deepEqual(open.body.venues.map(v => v.name), ['Harbor Bar'], 'unknown hours are never shown as open');
    assert.equal(open.body.events.length, 0, 'open now is a venue filter');

    const box = await call(app, '/api/map/points?kinds=venue&bbox=42.35,-71.05,42.36,-71.04');
    assert.deepEqual(box.body.venues.map(v => v.name), ['Harbor Bar']);

    const tonight = await call(app, '/api/map/points?when=tonight');
    assert.equal(tonight.body.venues.length, 0, 'tonight is an event filter');
    assert(seen.some(q => q.text.includes('e.date = (CURRENT_TIMESTAMP')));

    for (const bad of ['bbox=1,2,3', 'category=spa', 'date=2026-13-01', 'when=someday']) {
      const r = await call(app, '/api/map/points?' + bad);
      assert.equal(r.status, 400, bad);
    }
  });
});

test('sitewide search returns grouped upcoming events next to venues', async () => {
  const rows = eventRows();
  await withDatabase(async text => (text.includes('FROM events e') ? { rows } : { rows: [] }), async () => {
    const { searchEvents } = require('../src/launch/discovery');
    const events = await searchEvents({ query: async text => (text.includes('FROM events e') ? { rows } : { rows: [] }) }, '%museum%', 6);
    assert.deepEqual(events.map(e => [e.title, e.slot_count, e.grouped]), [['The Sports Museum Tour', 3, true], ['Concert', 1, false], ['Nowhere Show', 1, false]]);
    assert.equal(events[0].url, '/events/' + events[0].id);
  });
});

test('map helpers verify hours via field_provenance, reject Null Island coords, and pick non-Google venue photos', () => {
  const { hasVerifiedHours, mapSafeVenuePhoto, validCoordPair } = require('../src/routes/map');
  assert.equal(validCoordPair(42.351, -71.045), true);
  assert.equal(validCoordPair(0, 0), false, 'Null Island (0, 0) is rejected');
  assert.equal(validCoordPair(null, -71.05), false);
  assert.equal(validCoordPair(95, -71.05), false);

  assert.equal(hasVerifiedHours({ hours_display: 'Daily 9am-11pm', field_provenance: {} }), false);
  assert.equal(hasVerifiedHours({
    hours_display: 'Daily 9am-11pm',
    field_provenance: { hours_display: { status: 'reviewed', value: 'Daily 9am-11pm', source_url: 'https://venue.example/hours', observed_at: '2026-12-10' } },
  }), true);

  assert.equal(mapSafeVenuePhoto({ image_url: '/api/photo?name=places/a/photos/b' }).url, null, 'Google proxy URL excluded on map');
  assert.equal(mapSafeVenuePhoto({ image_url: 'https://cdn.harborbar.example/bar.jpg' }).url, 'https://cdn.harborbar.example/bar.jpg');
  const credited = mapSafeVenuePhoto({
    slug: 'harbor-bar',
    photo_source: 'venue_website',
    photo_credit: { kind: 'venue_website', url: 'https://harborbar.example/photo.jpg', source_url: 'https://harborbar.example' },
  });
  assert.equal(credited.url, 'https://harborbar.example/photo.jpg');
  assert.equal(credited.credit.text, 'Photo via venue website');
});

test('GET /api/map/points excludes closed-business venues in both coverage and venue queries (matches directory)', async () => {
  const queries = [];
  await withDatabase(async (text, params = []) => {
    queries.push({ text, params });
    if (text.includes('AS venues_total')) return { rows: [{ venues_total: 1, venues_with_coords: 1, events_total: 0, events_with_coords: 0 }] };
    if (text.includes('FROM venues v WHERE')) return { rows: [venueRows[0]] };
    return { rows: [] };
  }, async () => {
    const app = express(); app.use('/api/map', require('../src/routes/map'));
    const res = await call(app, '/api/map/points?kinds=venue');
    assert.equal(res.status, 200);
    const coverageQ = queries.find(q => q.text.includes('AS venues_total'));
    const venuesQ = queries.find(q => q.text.includes('FROM venues v WHERE'));
    assert(coverageQ, 'coverage SQL executed');
    assert(venuesQ, 'venues SQL executed');
    for (const q of [coverageQ, venuesQ]) {
      assert.match(q.text, /NOT ILIKE 'CLOSED%'/i, 'excludes CLOSED* business_status');
      assert.match(q.text, /'temporarily_closed','permanently_closed'/i, 'excludes temporarily_closed and permanently_closed');
    }
  });
});

test('groupEventSlots assigns each slot its own /events/<id> URL and renderEventPage links sibling slots to their own detail page', () => {
  const { groupEventSlots } = require('../src/services/event-grouping');
  const { renderEventPage } = require('../src/services/event-html');
  const rows = [
    { id: '10000000-0000-4000-8000-000000000010', title: 'The Sports Museum Tour', venue_name: 'The Sports Museum', date: '2026-12-23', start_time: '10:00:00', attraction_key: 'K8vZ9171-tour', event_class: 'Arts & Theatre | Museum | Timed Entry', event_url: 'https://tm.example/10am' },
    { id: '10000000-0000-4000-8000-000000000014', title: 'The Sports Museum Tour', venue_name: 'The Sports Museum', date: '2026-12-23', start_time: '14:00:00', attraction_key: 'K8vZ9171-tour', event_class: 'Arts & Theatre | Museum | Timed Entry', event_url: 'https://tm.example/2pm' },
  ];
  const grouped = groupEventSlots(rows);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].slots[0].url, '/events/10000000-0000-4000-8000-000000000010');
  assert.equal(grouped[0].slots[1].url, '/events/10000000-0000-4000-8000-000000000014');

  const html = renderEventPage({ ...rows[1], slots: grouped[0].slots }, { more: [] });
  assert.match(html, /href="\/events\/10000000-0000-4000-8000-000000000010"/, '10am slot links to 10am detail page');
  assert.match(html, /href="\/events\/10000000-0000-4000-8000-000000000014" aria-current="page"/, '2pm slot links to 2pm detail page and is marked current');
});
