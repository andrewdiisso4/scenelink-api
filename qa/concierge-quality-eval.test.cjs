'use strict';
// Local concierge quality eval. PGlite only: no network, no production data.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { parseQuery, search } = require('../src/services/ai-search');
const { classifyIntent } = require('../src/services/concierge-intent');
const { resolveConversation, searchContextFor, isOffTopic, mentionedOrdinal } = require('../src/services/concierge-conversation');
const { parseEventRequest, queryConciergeEvents } = require('../src/services/concierge-event-search');
const { collapseSameDayShowtimes } = require('../src/services/event-grouping');
const { groundingCheck } = require('../src/services/concierge-agent');

const SCHEMA = { duplicate_of: false, duplicate_review: false, field_provenance: true };
const NAMES = new Set();

async function database() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
    neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
    vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
    business_status text, lat numeric, lng numeric, source text, google_photo_names jsonb,
    price_level int, field_provenance jsonb, has_real_photo boolean, image_url text, cover_image_url text,
    rating numeric, review_count int, hours_json jsonb, hours_display text
  )`);
  await db.exec(`CREATE TABLE events (
    id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text,
    venue_slug text, venue_neighborhood text, neighborhood_slug text, date date, start_time text, end_time text,
    price text, is_featured boolean, image_url text, is_active boolean, source text, source_url text,
    source_review_status text, source_reviewed_at timestamptz, event_url text, external_id text,
    attraction_key text, event_class text, lat numeric, lng numeric, created_at timestamptz, updated_at timestamptz
  )`);
  await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
  await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)');
  const venues = [
    ['12121212-1212-4121-8121-121212121212', 'ramen', 'Somerville Ramen', 'restaurant', 'restaurant', 'Japanese', 'Somerville', 'somerville', 'Ramen and sushi', 2, 22],
    ['11111111-1111-4111-8111-111111111111', 'candle', 'South End Candle', 'restaurant', 'restaurant', 'Italian', 'South End', 'south-end', 'A quiet dining room', 3, 40],
    ['22222222-2222-4222-8222-222222222222', 'wine', 'Cellar Wine Bar', 'wine_bar', 'wine bar', null, 'South End', 'south-end', 'A short wine list for a date', 3, 30],
    ['33333333-3333-4333-8333-333333333333', 'late', 'Fenway Late Kitchen', 'restaurant', 'restaurant', 'American', 'Fenway', 'fenway', 'Late-night plates and tacos', 1, 50],
    ['44444444-4444-4444-8444-444444444444', 'sports', 'Causeway Sports Bar', 'bar', 'sports bar', null, 'West End', 'west-end', 'Screens for the game', 2, 60],
    ['55555555-5555-4555-8555-555555555555', 'watch', 'First Watch', 'cafe', 'cafe', 'American', 'Back Bay', 'back-bay', 'Breakfast and brunch', 2, 80],
    ['66666666-6666-4666-8666-666666666666', 'garden', 'Seaport Beer Garden', 'bar', 'beer garden', null, 'Seaport', 'seaport', 'An outdoor beer garden', 2, 20],
    ['77777777-7777-4777-8777-777777777777', 'lumen', 'Lumen Cocktail Room', 'cocktail_bar', 'cocktail bar', null, 'Back Bay', 'back-bay', 'Cocktails', 3, 70],
    ['88888888-8888-4888-8888-888888888888', 'trattoria', 'North End Trattoria', 'restaurant', 'restaurant', 'Italian', 'North End', 'north-end', 'Family Italian plates', 2, 45],
    ['99999999-9999-4999-8999-999999999999', 'roof', 'Skyline Roof Deck', 'bar', 'bar', null, 'Seaport', 'seaport', 'Harbor skyline from the roof', 3, 25],
    ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'jazz', 'Downtown Jazz Bar', 'bar', 'bar', null, 'Downtown', 'downtown', 'Live music and jazz', 2, 33],
    ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'brunch', 'Cambridge Patio Brunch', 'cafe', 'cafe', 'American', 'Cambridge', 'cambridge', 'Weekend brunch on the patio', 2, 15],
    ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'taco', 'Midnight Tacos', 'restaurant', 'restaurant', 'Mexican', 'South End', 'south-end', 'Late-night tacos', 1, 12]
  ];
  for (const row of venues) {
    NAMES.add(row[2]);
    await db.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, description, price_level, review_count, is_active, tags, vibe_tags, features, badges, google_photo_names)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Boston',$9,$10,$11,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`, row);
  }
  const shows = [
    ['Boston Celtics vs Orlando', '2030-01-04', '19:30'],
    ['Boston Celtics vs Miami', '2030-01-06', '19:00'],
    ['Boston Celtics vs Chicago', '2030-01-08', '19:30'],
    ['Holiday Pops', '2030-01-05', '14:00'],
    ['Holiday Pops', '2030-01-05', '19:30']
  ];
  for (let i = 0; i < shows.length; i++) {
    const [title, date, time] = shows[i];
    await db.query(`INSERT INTO events (id, title, category, venue_name, venue_neighborhood, date, start_time, is_active, source, source_url, source_review_status, source_reviewed_at, event_url)
      VALUES ($1,$2,'concert','TD Garden','West End',$3,$4,true,'official_venue','https://example.com/show','reviewed',now(),'https://example.com/show')`,
      ['dddddddd-dddd-4ddd-8ddd-ddddddddddd' + i, title, date, time]);
  }
  return db;
}

const pool = { async query() { return { rows: [] }; } };

async function turn(message, context) {
  const started = Date.now();
  const found = await resolveConversation({ pool, message, context: context || {}, parse: classifyIntent });
  return { found, ms: Date.now() - started };
}

test('concierge quality eval: single turns, follow-ups, windows, and no invented names', async () => {
  const db = await database();
  const report = [];
  const fail = (label) => { report.push(label); };
  try {
    const singles = [
      ['sushi', row => /sushi|ramen|japanese/i.test(row.name + ' ' + (row.cuisine || ''))],
      ['date night in the south end', row => row.neighborhood === 'South End'],
      ['cheap late night food near fenway', row => row.neighborhood === 'Fenway'],
      ['rooftop bar in seaport', row => /roof|skyline/i.test(row.name)],
      ['live music', row => /jazz/i.test(row.name)],
      ['coctail', row => /cocktail/i.test(row.name + ' ' + row.type)],
      ['wine bar in the south end', row => row.name === 'Cellar Wine Bar'],
      ['italian in the north end', row => row.name === 'North End Trattoria'],
      ['brunch in cambridge', row => row.neighborhood === 'Cambridge']
    ];
    for (const [q, accept] of singles) {
      const started = Date.now();
      const found = await search(db, { q, allowLlm: false, schema: SCHEMA, trgm: false, limit: 5 });
      const ms = Date.now() - started;
      if (ms > 1500) fail(q + ' took ' + ms + 'ms');
      if (!found.venues.length || !accept(found.venues[0])) fail(q + ' top ' + ((found.venues[0] && found.venues[0].name) || 'none'));
      for (const venue of found.venues) if (!NAMES.has(venue.name)) fail('invented ' + venue.name);
    }
    const watch = parseQuery('where can I watch the game near td garden');
    if (watch.venueType !== 'sports_bar' || watch.keywords.includes('watch')) fail('watch the game was not a sports bar');
    const watched = await search(db, { q: 'where can I watch the game near td garden', allowLlm: false, schema: SCHEMA, trgm: false });
    if (watched.venues.some(row => row.name === 'First Watch')) fail('First Watch matched watch');
    if (!watched.venues.some(row => row.name === 'Causeway Sports Bar')) fail('sports bar missing near TD Garden');
    const sports = await search(db, { q: 'lively sports bar near td garden tonight', allowLlm: false, schema: SCHEMA, trgm: false });
    if (sports.venues.some(row => /beer garden/i.test(row.name))) fail('beer garden matched sports bar');
    if (sports.venues[0] && sports.venues[0].name !== 'Causeway Sports Bar') fail('sports top ' + (sports.venues[0] && sports.venues[0].name));

    const games = await queryConciergeEvents(db, parseEventRequest('Are the Celtics playing this week?'), 10, { today: '2030-01-04' });
    const dates = games.filter(row => /celtics/i.test(row.title)).map(row => String(row.date).slice(0, 10)).sort();
    if (dates.join() !== '2030-01-04,2030-01-06,2030-01-08') fail('celtics week ' + dates.join());
    const pops = collapseSameDayShowtimes(games).filter(row => row.title === 'Holiday Pops');
    if (pops.length !== 1 || pops[0].slot_count !== 2) fail('holiday pops showtimes ' + pops.length);
    const grounded = groundingCheck('The Celtics play on December 16 and December 18 at TD Garden.', {
      knownText: ['Boston Celtics vs Orlando', 'Boston Celtics vs Miami', 'TD Garden'],
      directoryNames: new Set()
    });
    if (!grounded.ok) fail('event reply was not grounded');
    if (!isOffTopic('write me an essay about Rome')) fail('off topic was accepted');

    const wine = await turn("I'm looking for a cozy wine bar in the South End for a date tonight");
    if (wine.ms > 1500) fail('wine turn ' + wine.ms + 'ms');
    const context = { search: searchContextFor(wine.found.filters, [{ name: 'Cellar Wine Bar', neighborhood: 'South End', type: 'wine_bar' }]) };
    const cheaper = await turn('something a bit cheaper?', context);
    if (cheaper.found.filters.priceMax !== 2) fail('cheaper price ' + cheaper.found.filters.priceMax);
    if (!cheaper.found.filters.neighborhoods.some(name => /south end/i.test(name))) fail('cheaper dropped the South End');
    if (!cheaper.found.filters.vibes.includes('wine')) fail('cheaper dropped wine');
    if (!cheaper.found.filters.times.includes('tonight')) fail('cheaper dropped tonight');
    const lively = await turn('more lively', context);
    if (!lively.found.filters.vibes.includes('lively')) fail('more lively was ignored');
    if (!lively.found.filters.neighborhoods.some(name => /south end/i.test(name))) fail('lively dropped the neighborhood');
    const cambridge = await turn('what about Cambridge', context);
    if (!cambridge.found.filters.neighborhoods.some(name => /cambridge/i.test(name))) fail('cambridge was not applied');
    const elsewhere = await turn('something else', context);
    if (!elsewhere.found.filters.neighborhoods.some(name => /south end/i.test(name))) fail('something else dropped the neighborhood');
    if (!elsewhere.found.filters.vibes.includes('wine')) fail('something else dropped wine');
    const fenway = await turn('closer to Fenway', context);
    if (!fenway.found.filters.neighborhoods.some(name => /fenway/i.test(name))) fail('closer missed Fenway');
    if (mentionedOrdinal('tell me more about #2') !== 2) fail('ordinal');
    if (mentionedOrdinal('tell me more about the second one') !== 2) fail('second');
    const week = await turn('Are the Celtics playing this week?');
    if (week.found.filters.eventWindow.kind !== 'week') fail('week window ' + JSON.stringify(week.found.filters.eventWindow));
    const tonight = await turn('live music tonight');
    if (!tonight.found.filters.times.includes('tonight') && tonight.found.filters.eventWindow.kind !== 'today') fail('tonight window missing');
    assert.deepEqual(report, [], report.join('\n'));
  } finally {
    await db.close();
  }
});
