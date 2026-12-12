'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { understandMessage, planRetrieval, hardPriceCap } = require('../src/services/concierge-query-understanding');
const { createConciergeTools } = require('../src/services/concierge-tools');
const { venueTypeSQL } = require('../src/services/concierge-query-constraints');
const discovery = require('../src/launch/discovery');

const lateHours = { periods: [0, 1, 2, 3, 4, 5, 6].map(day => ({ open: { day, hour: 16, minute: 0 }, close: { day: (day + 1) % 7, hour: 2, minute: 0 } })) };
const dayHours = { periods: [0, 1, 2, 3, 4, 5, 6].map(day => ({ open: { day, hour: 11, minute: 0 }, close: { day, hour: 15, minute: 0 } })) };
const dinnerHours = { periods: [0, 1, 2, 3, 4, 5, 6].map(day => ({ open: { day, hour: 17, minute: 0 }, close: { day, hour: 23, minute: 0 } })) };

function priceEvidence(level) {
  return { price_level: { status: 'reviewed', value: level, source_url: 'https://example.com/menu', observed_at: '2026-01-15' } };
}

const venues = [
  { id: '00000000-0000-4000-8000-000000000001', slug: 'generic-bar', name: 'Generic Bar Boston', type: 'bar', category: 'Bar', cuisine: null, neighborhood: 'Downtown', slugN: 'downtown', description: 'Bar in Boston', vibe_tags: [], features: [], badges: [], tags: [], rating: 3.1, review_count: 4 },
  { id: '00000000-0000-4000-8000-000000000002', slug: 'rich-cocktail', name: 'Lumen Cocktail Room', type: 'cocktail_bar', category: 'cocktail_bar', cuisine: null, neighborhood: 'Back Bay', slugN: 'back-bay', description: 'A candlelit cocktail room with a long marble bar and a short seasonal list.', vibe_tags: ['upscale', 'lively', 'date-night', 'late-night'], features: ['craft cocktails'], badges: ['local favorite'], tags: ['cocktails'], rating: 4.7, review_count: 220, has_real_photo: true, google_photo_names: ['places/lumen/photos/1'], cover_image_url: 'https://example.com/lumen.jpg' },
  { id: '00000000-0000-4000-8000-000000000003', slug: 'plain-cocktail', name: 'Plain Cocktail Counter', type: 'cocktail_bar', category: 'Cocktail Bar', cuisine: null, neighborhood: 'Downtown', slugN: 'downtown', description: 'Cocktails.', vibe_tags: [], features: [], badges: [], tags: [] },
  { id: '00000000-0000-4000-8000-000000000004', slug: 'roof', name: 'Skyline Roof Deck', type: 'bar', category: 'Bar', cuisine: 'American', neighborhood: 'Seaport', slugN: 'seaport', description: 'Drinks on the roof deck with a harbor skyline.', vibe_tags: ['lively'], features: ['rooftop', 'terrace'], badges: [], tags: ['views'], rating: 4.4, review_count: 90, has_real_photo: true, image_url: 'https://example.com/roof.jpg' },
  { id: '00000000-0000-4000-8000-000000000005', slug: 'speak', name: 'Hidden Lantern Speakeasy', type: 'bar', category: 'bar', cuisine: null, neighborhood: 'Downtown', slugN: 'downtown', description: 'A speakeasy behind an unmarked door, known for stirred drinks.', vibe_tags: ['intimate', 'date-night'], features: ['speakeasy'], badges: [], tags: ['cocktails'], rating: 4.5, review_count: 80, has_real_photo: true },
  { id: '00000000-0000-4000-8000-000000000006', slug: 'back-bay-italian', name: 'Carmine Table', type: 'restaurant', category: 'Restaurant', cuisine: 'Italian', neighborhood: 'Back Bay', slugN: 'back-bay', description: 'A quiet Italian dining room for long dinners.', vibe_tags: ['date-night', 'low-key'], features: [], badges: [], tags: ['pasta'], rating: 4.6, review_count: 140, has_real_photo: true, hours_json: dinnerHours, hours_display: 'Daily 5 PM-11 PM', price_level: 3, field_provenance: priceEvidence(3) },
  { id: '00000000-0000-4000-8000-000000000007', slug: 'north-end-italian', name: 'North End Trattoria', type: 'restaurant', category: 'restaurant', cuisine: 'Italian', neighborhood: 'North End', slugN: 'north-end', description: 'Family Italian plates on a small North End street.', vibe_tags: ['romantic', 'date-night'], features: [], badges: [], tags: ['pasta'], rating: 4.5, review_count: 100, has_real_photo: true, hours_json: dinnerHours, hours_display: 'Daily 5 PM-11 PM' },
  { id: '00000000-0000-4000-8000-000000000008', slug: 'cheap-tacos', name: 'Midnight Tacos', type: 'restaurant', category: 'restaurant', cuisine: 'Mexican', neighborhood: 'South End', slugN: 'south-end', description: 'Late-night tacos and salsas until the early morning.', vibe_tags: ['late-night', 'casual'], features: [], badges: [], tags: ['tacos'], rating: 4.3, review_count: 70, price_level: 1, field_provenance: priceEvidence(1), hours_json: lateHours, hours_display: 'Daily 4 PM-2 AM' },
  { id: '00000000-0000-4000-8000-000000000009', slug: 'pricey-tacos', name: 'Gold Taco Room', type: 'restaurant', category: 'restaurant', cuisine: 'Mexican', neighborhood: 'South End', slugN: 'south-end', description: 'A formal taco tasting menu.', vibe_tags: ['upscale'], features: [], badges: [], tags: ['tacos'], rating: 4.8, review_count: 40, price_level: 4, field_provenance: priceEvidence(4) },
  { id: '00000000-0000-4000-8000-000000000010', slug: 'cozy-coffee', name: 'Wool Coat Coffee', type: 'cafe', category: 'Cafe', cuisine: 'Coffee', neighborhood: 'Cambridge', slugN: 'cambridge', description: 'A small coffee shop with low tables and quiet mornings.', vibe_tags: ['low-key', 'casual'], features: [], badges: [], tags: ['espresso'], rating: 4.4, review_count: 60, has_real_photo: true },
  { id: '00000000-0000-4000-8000-000000000011', slug: 'seaport-lounge', name: 'Harbor Lantern Lounge', type: 'cocktail_bar', category: 'cocktail lounge', cuisine: null, neighborhood: 'Seaport', slugN: 'seaport', description: 'An upscale cocktail lounge on the harbor.', vibe_tags: ['upscale', 'date-night'], features: ['cocktails'], badges: [], tags: ['lounge'], rating: 4.6, review_count: 110, has_real_photo: true, price_level: 3 },
  { id: '00000000-0000-4000-8000-000000000012', slug: 'fenway-pub', name: 'Lansdowne Pub', type: 'bar', category: 'Pub', cuisine: 'American', neighborhood: 'Fenway', slugN: 'fenway', description: 'A lively pub a short walk from the ballpark.', vibe_tags: ['lively', 'groups'], features: [], badges: [], tags: ['pub'], rating: 4.2, review_count: 80, has_real_photo: true },
  { id: '00000000-0000-4000-8000-000000000013', slug: 'wine', name: 'Cellar Wine Bar', type: 'wine_bar', category: 'Wine Bar', cuisine: null, neighborhood: 'South End', slugN: 'south-end', description: 'A wine bar with a short food list.', vibe_tags: ['date-night'], features: [], badges: [], tags: ['wine'], rating: 4.4, review_count: 55, has_real_photo: true },
  { id: '00000000-0000-4000-8000-000000000014', slug: 'brewery', name: 'Patio Brew Works', type: 'brewery', category: 'brewery', cuisine: 'American', neighborhood: 'Somerville', slugN: 'somerville', description: 'A brewery with a sunny patio and house ales.', vibe_tags: ['casual'], features: ['patio', 'beer garden'], badges: [], tags: ['brewery'], rating: 4.3, review_count: 75, has_real_photo: true },
  { id: '00000000-0000-4000-8000-000000000015', slug: 'late-bar', name: 'After Hours Club Bar', type: 'bar', category: 'bar', cuisine: null, neighborhood: 'Downtown', slugN: 'downtown', description: 'A hip bar that stays open late with a loud room.', vibe_tags: ['lively', 'late-night'], features: [], badges: [], tags: ['late'], rating: 4.2, review_count: 64, has_real_photo: true, hours_json: lateHours, hours_display: 'Daily 4 PM-2 AM' },
  { id: '00000000-0000-4000-8000-000000000016', slug: 'day-bar', name: 'Lunch Only Bar', type: 'bar', category: 'bar', cuisine: null, neighborhood: 'Downtown', slugN: 'downtown', description: 'A bar that closes in the afternoon.', vibe_tags: [], features: [], badges: [], tags: [], hours_json: dayHours, hours_display: 'Daily 11 AM-3 PM' },
  { id: '00000000-0000-4000-8000-000000000017', slug: 'unknown-bar', name: 'Hours Unknown Bar', type: 'bar', category: 'bar', cuisine: null, neighborhood: 'Downtown', slugN: 'downtown', description: 'A neighborhood bar without posted hours.', vibe_tags: ['casual'], features: [], badges: [], tags: [] }
];

async function withVenues() {
  const db = await PGlite.create();
  await db.exec(`CREATE TABLE venues (
    id uuid PRIMARY KEY,
    slug text,
    name text NOT NULL,
    type text,
    category text,
    cuisine text,
    neighborhood text,
    neighborhood_slug text,
    city text,
    state text,
    address text,
    description text,
    short_desc text,
    vibe text,
    tags jsonb,
    vibe_tags jsonb,
    features jsonb,
    badges jsonb,
    is_active boolean DEFAULT true,
    business_status text,
    source text,
    field_provenance jsonb,
    price_level int,
    cover_image_url text,
    image_url text,
    image_urls jsonb,
    reservation_url text,
    opentable_url text,
    resy_url text,
    website text,
    lat numeric,
    lng numeric,
    hours_display text,
    hours_json jsonb,
    rating numeric,
    review_count int,
    has_real_photo boolean,
    google_photo_names jsonb
  )`);
  for (const venue of venues) {
    await db.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, state, address, description, short_desc, vibe, tags, vibe_tags, features, badges, is_active, business_status, source, field_provenance, price_level, cover_image_url, image_url, image_urls, lat, lng, hours_display, hours_json, rating, review_count, has_real_photo, google_photo_names)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Boston','MA','1 Test St',$9,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,true,NULL,'qa',$15::jsonb,$16,$17,$18,'[]'::jsonb,42.35,-71.06,$19,$20::jsonb,$21,$22,$23,$24::jsonb)`, [
      venue.id, venue.slug, venue.name, venue.type, venue.category, venue.cuisine, venue.neighborhood, venue.slugN,
      venue.description, venue.vibe || null, JSON.stringify(venue.tags || []), JSON.stringify(venue.vibe_tags || []), JSON.stringify(venue.features || []), JSON.stringify(venue.badges || []),
      JSON.stringify(venue.field_provenance || {}), venue.price_level || null, venue.cover_image_url || null, venue.image_url || null,
      venue.hours_display || null, venue.hours_json ? JSON.stringify(venue.hours_json) : null, venue.rating || null, venue.review_count || null,
      venue.has_real_photo === true, JSON.stringify(venue.google_photo_names || [])
    ]);
  }
  const tools = createConciergeTools({ pool: db, now: () => new Date('2026-12-09T23:30:00-05:00') });
  return { db, tools };
}

function names(result) { return result.cards.map(card => card.name); }

test('query understanding keeps adjectives as ranking signals and food as cuisine', () => {
  const trendy = understandMessage('trendy cocktail bar');
  assert.equal(trendy.venueType, 'cocktail_bar');
  assert.equal(trendy.cuisines.includes('mexican'), false);
  assert.ok(trendy.rankTokens.includes('lively'));
  assert.equal(trendy.softTokens.includes('trendy'), false);
  const tacos = understandMessage('late night tacos');
  assert.ok(tacos.cuisines.includes('mexican'));
  assert.equal(tacos.open, 'late');
  const coffee = understandMessage('cozy coffee shop');
  assert.equal(coffee.venueType, 'cafe');
  assert.ok(coffee.rankTokens.includes('low-key') || coffee.rankTokens.includes('low key'));
  const plan = planRetrieval({ cuisines: ['cocktails'], venue_type: 'cocktail_bar', query_text: 'trendy' });
  assert.equal(plan.foodCuisines.length, 0);
  assert.equal(plan.venueType, 'cocktail_bar');
  assert.equal(hardPriceCap({ budget: 2, original: 'For 4 people' }), 2);
  assert.equal(hardPriceCap({ budget: 2, original: 'cheap tacos tonight' }), 2);
  assert.equal(hardPriceCap({ budget: 3, original: 'upscale cocktail lounge' }), null);
  assert.equal(understandMessage('zzzz blorple').nonsense, true);
  assert.equal(understandMessage('upscale cocktail lounge in the Seaport').venueType, 'cocktail_bar');
  assert.deepEqual(understandMessage('upscale cocktail lounge in the Seaport').neighborhoods, ['Seaport']);
});

test('cocktail_bar SQL matches real cocktail rows and mixed-case categories, not generic bars', async () => {
  const db = await PGlite.create();
  try {
    await db.exec(`CREATE TABLE venues (name text, type text, category text)`);
    await db.exec(`INSERT INTO venues VALUES ('generic','bar','Bar'), ('real','cocktail_bar','cocktail_bar'), ('lounge','bar','Cocktail Lounge'), ('pub','bar','Pub')`);
    const { rows } = await db.query('SELECT name FROM venues WHERE ' + venueTypeSQL('cocktail_bar') + ' ORDER BY name');
    assert.deepEqual(rows.map(row => row.name), ['lounge', 'real']);
  } finally { await db.close(); }
});

test('natural-language retrieval stays non-empty and ranks real matches', async () => {
  const { db, tools } = await withVenues();
  try {
    const trendy = await tools.searchVenues({ query_text: 'trendy cocktail bar' });
    assert.ok(trendy.cards.length >= 1);
    assert.equal(trendy.cards[0].name, 'Lumen Cocktail Room');
    assert.ok(!names(trendy).includes('Generic Bar Boston'));

    const cocktail = await tools.searchVenues({ query_text: 'cocktail bar', venue_type: 'cocktail_bar' });
    assert.ok(names(cocktail).includes('Lumen Cocktail Room'));
    assert.ok(!names(cocktail).includes('Generic Bar Boston'));

    const drinkCuisine = await tools.searchVenues({ venue_type: 'cocktail_bar', cuisines: ['cocktails'] });
    assert.ok(drinkCuisine.cards.length >= 1);
    assert.ok(!names(drinkCuisine).includes('Generic Bar Boston'));

    const roof = await tools.searchVenues({ query_text: 'rooftop bar', venue_type: 'bar' });
    assert.equal(roof.cards[0].name, 'Skyline Roof Deck');

    const speak = await tools.searchVenues({ query_text: 'speakeasy' });
    assert.equal(speak.cards[0].name, 'Hidden Lantern Speakeasy');

    const date = await tools.searchVenues({ query_text: 'date night Italian Back Bay', neighborhoods: ['Back Bay'], cuisines: ['italian'] });
    assert.equal(date.cards[0].name, 'Carmine Table');
    assert.ok(date.cards.every(card => card.neighborhood === 'Back Bay'));

    const tacos = await tools.searchVenues({ query_text: 'late night tacos', cuisines: ['mexican'], open: 'late' });
    assert.ok(names(tacos).includes('Midnight Tacos'));

    const coffee = await tools.searchVenues({ query_text: 'cozy coffee shop', venue_type: 'cafe' });
    assert.equal(coffee.cards[0].name, 'Wool Coat Coffee');

    const lounge = await tools.searchVenues({ query_text: 'upscale cocktail lounge in the Seaport', venue_type: 'cocktail_bar', neighborhoods: ['Seaport'] });
    assert.equal(lounge.cards[0].name, 'Harbor Lantern Lounge');

    const pub = await tools.searchVenues({ query_text: 'lively pub near Fenway', venue_type: 'pub', neighborhoods: ['Fenway'] });
    assert.equal(pub.cards[0].name, 'Lansdowne Pub');

    const north = await tools.searchVenues({ query_text: 'romantic dinner North End', venue_type: 'restaurant', neighborhoods: ['North End'], vibes: ['romantic'] });
    assert.equal(north.cards[0].name, 'North End Trattoria');

    const chill = await tools.searchVenues({ query_text: 'chill coffee Cambridge', venue_type: 'cafe', neighborhoods: ['Cambridge'] });
    assert.equal(chill.cards[0].name, 'Wool Coat Coffee');

    const late = await tools.searchVenues({ query_text: 'hip bar open late', venue_type: 'bar', open: 'late', vibes: ['trendy'], limit: 8 });
    assert.equal(late.cards[0].name, 'After Hours Club Bar');
    assert.ok(!names(late).includes('Lunch Only Bar'));
    assert.ok(names(late).includes('Hours Unknown Bar'));
    assert.ok(names(late).indexOf('After Hours Club Bar') < names(late).indexOf('Hours Unknown Bar'));

    const cheap = await tools.searchVenues({ query_text: 'cheap tacos tonight', cuisines: ['mexican'], price_max: 2, open: 'tonight' });
    assert.ok(names(cheap).includes('Midnight Tacos'));
    assert.ok(!names(cheap).includes('Gold Taco Room'));

    const wine = await tools.searchVenues({ query_text: 'wine bar' });
    assert.equal(wine.cards[0].name, 'Cellar Wine Bar');

    const brew = await tools.searchVenues({ query_text: 'brewery with a patio', venue_type: 'brewery' });
    assert.equal(brew.cards[0].name, 'Patio Brew Works');

    const near = await tools.searchVenues({ query_text: 'trendy bar near me', venue_type: 'bar', near_me: true });
    assert.equal(near.needs_location, true);
    assert.ok(near.cards.length >= 1);
    assert.match(near.note, /location|neighborhood/i);

    const nonsense = await tools.searchVenues({ query_text: 'zzzz blorple' });
    assert.ok(nonsense.cards.length >= 1);
    assert.match(nonsense.note, /well-listed|neighborhood|cuisine|vibe/i);
  } finally { await db.close(); }
});

test('directory search for trendy cocktail bar returns ranked cocktail results', async () => {
  const { db } = await withVenues();
  try {
    const built = discovery.build({ q: 'trendy cocktail bar' }, 'all', { duplicate_of: false, duplicate_review: false });
    assert.ok(built.values.some(value => String(value).toLowerCase().includes('cocktail') || String(value).toLowerCase().includes('bar')));
    assert.equal(built.values.some(value => String(value).toLowerCase() === 'trendy'), false);
    const { rows } = await db.query(`SELECT v.name FROM venues v WHERE ${built.where} ORDER BY ${built.order} LIMIT 8`, built.values);
    assert.ok(rows.length >= 1);
    assert.equal(rows[0].name, 'Lumen Cocktail Room');
    assert.ok(rows.some(row => row.name === 'Hidden Lantern Speakeasy' || row.name === 'Plain Cocktail Counter' || row.name === 'Harbor Lantern Lounge'));
  } finally { await db.close(); }
});

test('profile search migration is additive and registered', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/036_concierge_profile_search.sql'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  assert.match(server, /036_/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_venues_profile_text_trgm/);
  assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bDROP\b/i);
});

test('deterministic fallback passes the user text and cocktail type instead of a null query', () => {
  const { directorySearchArgs } = require('../src/services/concierge-query-understanding');
  const { classifyIntent } = require('../src/services/concierge-intent');
  const seen = directorySearchArgs({ message: 'trendy cocktail bar', filters: classifyIntent('trendy cocktail bar'), hasLocation: false });
  assert.equal(seen.query_text, 'trendy cocktail bar');
  assert.equal(seen.venue_type, 'cocktail_bar');
  assert.ok(seen.vibes.some(vibe => /lively|upscale|date-night|trendy/.test(vibe)));
  const route = fs.readFileSync(path.join(__dirname, '../src/routes/concierge-chat.js'), 'utf8');
  assert.match(route, /directorySearchArgs\(/);
  assert.match(route, /fallback_active: true/);
  const agent = require('../src/services/concierge-agent');
  agent.noteFallback('provider_429');
  assert.equal(agent.usageSnapshot().last_fallback_reason, 'provider_429');
  agent.resetUsageForTests();
});
