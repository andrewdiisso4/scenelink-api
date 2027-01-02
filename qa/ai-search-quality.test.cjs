'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const discovery = require('../src/launch/discovery');
const { parseQuery, search, wantsEvents, correctTypos, understandQuery, publicParsed, searchModel, PARSE_MODEL } = require('../src/services/ai-search');
const { SEARCH_DOCUMENT, EVENT_DOCUMENT } = require('../src/services/venue-search-sql');
const { collapseRecurring } = require('../src/services/event-grouping');
const agent = require('../src/services/concierge-agent');

test('typo correction rewrites vocabulary words and leaves names alone', () => {
  assert.equal(correctTypos('coctail bar'), 'cocktail bar');
  assert.equal(parseQuery('coctail bar').venueType, 'cocktail_bar');
  assert.equal(parseQuery('coctail bar').corrected, true);
  assert.equal(correctTypos('harbor pine'), 'harbor pine');
  const live = parseQuery('live music tonight');
  assert.equal(live.keywords.includes('live'), false);
  assert.ok(live.featureTerms.includes('live music'));
  assert.equal(wantsEvents(live), true);
  assert.equal(wantsEvents(parseQuery('cheap late night food near Fenway')), false);
  assert.equal(wantsEvents(parseQuery('sushi')), false);
  assert.equal(wantsEvents(parseQuery('Celtics')), true);
});

test('live does not match alive, typos find cocktail bars, and food queries skip events', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, google_photo_names jsonb, price_level int,
      field_provenance jsonb, source text, hours_json jsonb, hours_display text, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int
    )`);
    await db.exec(`CREATE TABLE events (
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text,
      venue_neighborhood text, date date, start_time text, end_time text, is_active boolean, source text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, event_url text
    )`);
    await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
    await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)');
    const rows = [
      ['11111111-1111-4111-8111-111111111111', 'life', 'Life Alive', 'cafe', 'cafe', 'American', 'Cambridge', 'cambridge', 'Juice and bowls'],
      ['22222222-2222-4222-8222-222222222222', 'lobster', 'Alive & Kicking Lobsters', 'restaurant', 'restaurant', 'Seafood', 'Cambridge', 'cambridge', 'Lobster rolls'],
      ['33333333-3333-4333-8333-333333333333', 'plough', 'The Plough and Stars', 'pub', 'pub', 'American', 'Cambridge', 'cambridge', 'A pub'],
      ['44444444-4444-4444-8444-444444444444', 'lamp', 'Lamplighter', 'pub', 'pub', 'American', 'Cambridge', 'cambridge', 'Beer'],
      ['55555555-5555-4555-8555-555555555555', 'lumen', 'Lumen Cocktail Room', 'cocktail_bar', 'cocktail bar', null, 'Back Bay', 'back-bay', 'A cocktail room'],
      ['66666666-6666-4666-8666-666666666666', 'warren', 'Warren Towers Dining Hall', 'restaurant', 'dining', 'American', 'Fenway', 'fenway', 'Student dining hall food'],
      ['77777777-7777-4777-8777-777777777777', 'fenway-kitchen', 'Fenway Late Kitchen', 'restaurant', 'restaurant', 'American', 'Fenway', 'fenway', 'Plates and tacos until late'],
      ['88888888-8888-4888-8888-888888888888', 'jazz', 'Downtown Jazz Bar', 'bar', 'bar', null, 'Downtown', 'downtown', 'A room for live music and jazz']
    ];
    for (const row of rows) {
      await db.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, description, is_active, tags, vibe_tags, features, badges, google_photo_names)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Boston',$9,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`, row);
    }
    await db.query(`INSERT INTO events (id, title, description, category, venue_name, venue_neighborhood, date, start_time, is_active, source, source_url, source_review_status, source_reviewed_at, event_url)
      VALUES ('99999999-9999-4999-8999-999999999999', 'Holiday Pops', '', 'concert', 'Symphony Hall', 'Fenway', CURRENT_DATE + 3, '19:00', true, 'official_venue', 'https://example.com/pops', 'reviewed', now(), 'https://example.com/pops')`);
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: false };
    async function names(q) {
      const built = discovery.build({ q }, 'all', schema, { trgm: true });
      const found = await db.query(`SELECT v.name FROM venues v WHERE ${built.where} ORDER BY ${built.order} LIMIT 8`, built.values);
      return found.rows.map(row => row.name);
    }
    const cocktails = await names('coctail bar');
    assert.ok(cocktails.includes('Lumen Cocktail Room'), cocktails.join(', '));
    assert.equal(cocktails.includes('Lamplighter'), false);
    assert.equal(cocktails.includes('The Plough and Stars'), false);
    const live = await names('live music tonight');
    assert.equal(live.includes('Life Alive'), false, live.join(', '));
    assert.equal(live.includes('Alive & Kicking Lobsters'), false);
    assert.ok(live.includes('Downtown Jazz Bar'));
    const fenway = await names('cheap late night food near Fenway');
    assert.equal(fenway[0], 'Fenway Late Kitchen');
    assert.ok(fenway.indexOf('Warren Towers Dining Hall') > 0);
    const found = await search(db, { q: 'cheap late night food near Fenway', allowLlm: false, schema, trgm: false });
    assert.equal(found.llm_parse_used, false);
    assert.equal(found.events.length, 0);
    const music = await search(db, { q: 'live music tonight', allowLlm: false, schema, trgm: false });
    assert.equal(music.events.some(event => event.title === 'Holiday Pops'), false);
  } finally { await db.close(); }
});

test('vague weekend plans return real events and venues, and live music is a concept', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, google_photo_names jsonb, price_level int,
      field_provenance jsonb, source text, hours_json jsonb, hours_display text, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int
    )`);
    await db.exec(`CREATE TABLE events (
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text,
      venue_slug text, venue_neighborhood text, date date, start_time text, end_time text, price text,
      is_featured boolean, image_url text, is_active boolean, source text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, event_url text, external_id text,
      attraction_key text, event_class text, lat numeric, lng numeric, created_at timestamptz, updated_at timestamptz
    )`);
    await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
    await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)');
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, tags, is_active, has_real_photo, review_count, google_photo_names, vibe_tags, features, badges)
      VALUES
        ('11111111-1111-4111-8111-111111111111','life','Life Alive','cafe','cafe','Cambridge','cambridge','Boston','Juice bowls','[]'::jsonb,true,true,20,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','jazz','Downtown Jazz Bar','bar','bar','Downtown','downtown','Boston','A room for live music','[]'::jsonb,true,true,40,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('33333333-3333-4333-8333-333333333333','photo','Photo Hall','restaurant','restaurant','Fenway','fenway','Boston','Plates','[]'::jsonb,true,true,80,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    const span = await db.query(`SELECT ((CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date + GREATEST(5 - EXTRACT(ISODOW FROM (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date)::int, 0))::date AS start`);
    const start = span.rows[0].start;
    await db.query(`INSERT INTO events (id, title, description, category, venue_name, date, is_active, source, source_url, source_review_status, source_reviewed_at, event_url)
      VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Weekend Symphony','','concert','Symphony Hall',$1::date,true,'official_venue','https://example.com/a','reviewed',now(),'https://example.com/a'),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Far Away Show','','concert','Other Hall',($1::date + 30),true,'official_venue','https://example.com/b','reviewed',now(),'https://example.com/b')`, [start]);
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: false };
    const weekend = await search(db, { q: 'things to do this weekend', allowLlm: false, schema, trgm: false });
    assert.equal(weekend.venues[0] && weekend.venues[0].name, 'Photo Hall');
    assert.ok(weekend.events.some(event => event.title === 'Weekend Symphony'));
    assert.equal(weekend.events.some(event => event.title === 'Far Away Show'), false);
    const music = await search(db, { q: 'live music', allowLlm: false, schema, trgm: false });
    assert.ok(music.venues.some(row => row.name === 'Downtown Jazz Bar'));
    assert.equal(music.venues.some(row => row.name === 'Life Alive'), false);
    assert.ok(music.events.some(event => event.title === 'Weekend Symphony'));
  } finally { await db.close(); }
});

test('date night is an intent in the named neighborhood, and live music skips sports and repeat showtimes', async () => {
  const south = parseQuery('date night in the south end');
  assert.equal(south.keywords.includes('date'), false);
  assert.ok(south.neighborhoods.some(name => /south end/i.test(name)));
  assert.equal(south.features.date_night, true);
  assert.equal(parseQuery('first date').keywords.includes('date'), false);
  assert.equal(parseQuery('anniversary').features.date_night, true);
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, google_photo_names jsonb, price_level int,
      field_provenance jsonb, source text, hours_json jsonb, hours_display text, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int
    )`);
    await db.exec(`CREATE TABLE events (
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text,
      venue_slug text, venue_neighborhood text, date date, start_time text, end_time text, price text,
      is_featured boolean, image_url text, is_active boolean, source text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, event_url text, external_id text,
      attraction_key text, event_class text, lat numeric, lng numeric, created_at timestamptz, updated_at timestamptz
    )`);
    await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
    await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)');
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, vibe_tags, is_active, tags, features, badges, google_photo_names)
      VALUES
        ('11111111-1111-4111-8111-111111111111','date-theatre','Date Street Theatre','theater','theater','South End','south-end','Boston','A date for the show','[]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','den','The Cocktail Den','cocktail_bar','cocktail bar','South End','south-end','Boston','Stirred drinks','["date-night"]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('33333333-3333-4333-8333-333333333333','candle','South End Candle','restaurant','restaurant','South End','south-end','Boston','A quiet dining room','["romantic"]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('44444444-4444-4444-8444-444444444444','lumen','Lumen Cocktail Room','cocktail_bar','cocktail bar','Back Bay','back-bay','Boston','Cocktails','["date-night"]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    await db.query(`INSERT INTO events (id, title, description, category, venue_name, date, start_time, is_active, source, source_url, source_review_status, source_reviewed_at, event_url)
      VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Boston Celtics vs. Utah Jazz','','basketball','TD Garden', CURRENT_DATE + 1, '19:30', true, 'official_venue','https://example.com/celtics','reviewed', now(), 'https://example.com/celtics'),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Holiday Pops','','concert','Symphony Hall', CURRENT_DATE + 1, '15:00', true, 'official_venue','https://example.com/pops-early','reviewed', now(), 'https://example.com/pops-early'),
        ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','Holiday Pops','','concert','Symphony Hall', CURRENT_DATE + 1, '19:30', true, 'official_venue','https://example.com/pops-late','reviewed', now(), 'https://example.com/pops-late')`);
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: false };
    const night = await search(db, { q: 'date night in the south end', allowLlm: false, schema, trgm: false });
    const names = night.venues.map(row => row.name);
    assert.ok(names.includes('The Cocktail Den'), names.join(', '));
    assert.ok(names.includes('South End Candle'), names.join(', '));
    assert.equal(names.includes('Date Street Theatre'), false);
    assert.ok(names.indexOf('The Cocktail Den') < names.indexOf('Lumen Cocktail Room'));
    assert.ok(names.indexOf('South End Candle') < names.indexOf('Lumen Cocktail Room'));
    assert.equal(night.venues.find(row => row.name === 'The Cocktail Den').neighborhood, 'South End');
    const music = await search(db, { q: 'live music', allowLlm: false, schema, trgm: false });
    const titles = music.events.map(event => event.title);
    assert.equal(titles.includes('Boston Celtics vs. Utah Jazz'), false);
    const team = await search(db, { q: 'Celtics', allowLlm: false, schema, trgm: false });
    assert.ok(team.events.some(event => event.title === 'Boston Celtics vs. Utah Jazz'));
    // Both separately ticketed performances on the same day stay listed (3:00 PM and 7:30 PM).
    const pops = music.events.filter(event => event.title === 'Holiday Pops');
    assert.equal(pops.length, 2);
    assert.deepEqual(pops.map(event => String(event.start_time).slice(0, 5)).sort(), ['15:00', '19:30']);
  } finally { await db.close(); }
});

test('a named neighborhood prefers its slug, hides duplicate rows, and does not lead with a theatre', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, google_photo_names jsonb, price_level int,
      field_provenance jsonb, source text, hours_json jsonb, hours_display text, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int
    )`);
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, vibe_tags, is_active, review_count, has_real_photo, tags, features, badges, google_photo_names)
      VALUES
        ('11111111-1111-4111-8111-111111111111','delux','DeLux Cafe','cafe','cafe','Back Bay','south-end','Boston','Coffee','[]'::jsonb,true,10,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','grey-a','Greystone Cafe','cafe','cafe','South End','south-end','Boston','Coffee','[]'::jsonb,true,5,false,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('33333333-3333-4333-8333-333333333333','grey-b','Greystone Cafe','cafe','cafe','South End','south-end','Boston','Coffee and pastry','[]'::jsonb,true,40,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('44444444-4444-4444-8444-444444444444','theatre','Romantic Theatre','theater','theater','South End','south-end','Boston','A romantic night','["romantic"]'::jsonb,true,500,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('55555555-5555-4555-8555-555555555555','candle','South End Candle','restaurant','restaurant','South End','south-end','Boston','A quiet dining room','["romantic","date-night"]'::jsonb,true,20,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('66666666-6666-4666-8666-666666666666','bay','Back Bay Bistro','restaurant','restaurant','Back Bay','back-bay','Boston','A romantic room','["romantic"]'::jsonb,true,90,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: false };
    const cafes = await search(db, { q: 'cafe in the south end', allowLlm: false, schema, trgm: false });
    const cafeNames = cafes.venues.map(row => row.name);
    assert.equal(cafeNames.filter(name => name === 'Greystone Cafe').length, 1);
    const delux = cafes.venues.find(row => row.name === 'DeLux Cafe');
    assert.ok(delux);
    assert.equal(delux.neighborhood, 'South End');
    assert.equal(delux.neighborhood_slug, 'south-end');
    const night = await search(db, { q: 'date night in the south end', allowLlm: false, schema, trgm: false });
    const names = night.venues.map(row => row.name);
    assert.equal(names.includes('Romantic Theatre'), false);
    assert.equal(names[0], 'South End Candle');
    assert.ok(names.indexOf('Back Bay Bistro') > 0);
  } finally { await db.close(); }
});

test('ampersand and punctuation do not keep two copies of one venue', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, google_photo_names jsonb, price_level int,
      field_provenance jsonb, source text, hours_json jsonb, hours_display text, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int
    )`);
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, is_active, tags, vibe_tags, features, badges, google_photo_names)
      VALUES
        ('11111111-1111-4111-8111-111111111111','wink-and','Wink & Nod','bar','bar','South End','south-end','Boston','Cocktails',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','wink-amp','Wink and Nod','bar','bar','South End','south-end','Boston','A cocktail room',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    const found = await search(db, { q: 'cocktail bar in the south end', allowLlm: false, schema: { duplicate_of: false, duplicate_review: false, field_provenance: false }, trgm: false });
    assert.equal(found.venues.filter(row => /wink/i.test(row.name)).length, 1);
  } finally { await db.close(); }
});

test('thin attributes relax, and nearby venues stay behind the named neighborhood', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, google_photo_names jsonb, price_level int,
      field_provenance jsonb, source text, hours_json jsonb, hours_display text, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int
    )`);
    await db.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, description, vibe_tags, tags, is_active, price_level, google_photo_names, features, badges)
      VALUES
        ('11111111-1111-4111-8111-111111111111','harbor-room','Harbor Room','cocktail_bar','cocktail bar',NULL,'Seaport','seaport','Boston','A quiet cocktail lounge','[]'::jsonb,'["cocktails"]'::jsonb,true,3,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','fenway-grill','Fenway Grill','restaurant','restaurant','American','Fenway','fenway','Boston','Burgers and beer','[]'::jsonb,'["food"]'::jsonb,true,2,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('33333333-3333-4333-8333-333333333333','midnight','Midnight Tacos','restaurant','restaurant','Mexican','South End','south-end','Boston','Late-night tacos','["late-night"]'::jsonb,'["tacos"]'::jsonb,true,1,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('44444444-4444-4444-8444-444444444444','allston','Allston Tap','bar','bar',NULL,'Allston','allston','Boston','A neighborhood bar','[]'::jsonb,'[]'::jsonb,true,1,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('55555555-5555-4555-8555-555555555555','toscano','Toscano','wine_bar','wine bar',NULL,'Beacon Hill','beacon-hill','Boston','A wine bar for a date','["date-night"]'::jsonb,'["wine"]'::jsonb,true,3,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('66666666-6666-4666-8666-666666666666','north-wine','North End Wine','wine_bar','wine bar',NULL,'North End','north-end','Boston','Wine and small plates','["romantic"]'::jsonb,'["wine"]'::jsonb,true,3,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('77777777-7777-4777-8777-777777777777','west-wine','West End Wine','wine_bar','wine bar',NULL,'West End','west-end','Boston','A wine list','[]'::jsonb,'["wine"]'::jsonb,true,2,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    const schema = { duplicate_of: false, duplicate_review: false, field_provenance: true };
    const lounge = await search(db, { q: 'quiet cocktail lounge with a view in seaport', allowLlm: false, schema, trgm: false });
    assert.ok(lounge.venues.some(row => row.name === 'Harbor Room'), lounge.venues.map(row => row.name).join(', '));
    assert.equal(lounge.relaxed, true);
    const tacos = await search(db, { q: 'cheap tacos near fenway after midnight', allowLlm: false, schema, trgm: false });
    assert.ok(tacos.venues.some(row => row.name === 'Midnight Tacos'), tacos.venues.map(row => row.name).join(', '));
    assert.equal(tacos.venues.find(row => row.name === 'Midnight Tacos').proximity, 'nearby');
    const dive = await search(db, { q: 'fun dive bar with live music in allston', allowLlm: false, schema, trgm: false });
    assert.ok(dive.venues.some(row => row.name === 'Allston Tap'), dive.venues.map(row => row.name).join(', '));
    assert.equal(dive.venues.find(row => row.name === 'Allston Tap').proximity, 'neighborhood');
    const hill = await search(db, { q: 'cozy wine bar for a date in beacon hill', allowLlm: false, schema, trgm: false });
    const hillNames = hill.venues.map(row => row.name);
    assert.equal(hillNames[0], 'Toscano');
    assert.equal(hill.venues[0].proximity, 'neighborhood');
    assert.equal(hill.venues[0].neighborhood, 'Beacon Hill');
    assert.ok(hillNames.indexOf('North End Wine') > 0);
    assert.equal(hill.venues.find(row => row.name === 'North End Wine').proximity, 'nearby');
    assert.equal(hill.venues.find(row => row.name === 'North End Wine').neighborhood, 'North End');
    assert.equal(hill.venues.find(row => row.name === 'West End Wine').proximity, 'nearby');
  } finally { await db.close(); }
});

test('a settled request does not wait for the model, and sports bars are not beer gardens', async () => {
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-key-not-real';
  let calls = 0;
  const started = Date.now();
  try {
    const weekend = await understandQuery('things to do this weekend', {
      allowLlm: true,
      timeoutMs: 1500,
      transport: () => { calls += 1; return new Promise(() => {}); }
    });
    assert.equal(calls, 0);
    assert.equal(weekend.source, 'rules');
    assert.equal(weekend.browse, true);
    assert.ok(Date.now() - started < 200);
    const garden = parseQuery('lively sports bar near td garden tonight');
    assert.equal(garden.venueType, 'sports_bar');
    assert.equal(garden.features.outdoor, false);
    assert.equal(garden.keywords.includes('garden'), false);
    assert.equal(garden.keywords.includes('sports'), false);
    assert.ok(garden.neighborhoods.some(name => /west end/i.test(name)));
    const db = new PGlite();
    await db.exec(`CREATE TABLE venues (
      id uuid PRIMARY KEY, slug text, name text, type text, category text, cuisine text,
      neighborhood text, neighborhood_slug text, city text, address text, description text, short_desc text,
      vibe text, tags jsonb, vibe_tags jsonb, features jsonb, badges jsonb, is_active boolean,
      business_status text, lat numeric, lng numeric, source text,
      google_photo_names jsonb, price_level int, field_provenance jsonb, has_real_photo boolean,
      image_url text, cover_image_url text, rating numeric, review_count int, hours_json jsonb, hours_display text
    )`);
    await db.exec(`CREATE TABLE events (
      id uuid PRIMARY KEY, title text, description text, category text, venue_id uuid, venue_name text,
      venue_slug text, venue_neighborhood text, date date, start_time text, end_time text, price text,
      is_featured boolean, image_url text, is_active boolean, source text, source_url text,
      source_review_status text, source_reviewed_at timestamptz, event_url text, external_id text,
      attraction_key text, event_class text, lat numeric, lng numeric, created_at timestamptz, updated_at timestamptz
    )`);
    await db.exec('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean, is_suspended boolean, is_private boolean)');
    await db.exec('CREATE TABLE event_rsvps (event_id uuid, user_id uuid, status text, audience text, revision int)');
    await db.query(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, tags, is_active, vibe_tags, features, badges, google_photo_names)
      VALUES
        ('11111111-1111-4111-8111-111111111111','causeway','Causeway Sports Bar','bar','sports bar','West End','west-end','Boston','Screens for the game','["sports bar"]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('22222222-2222-4222-8222-222222222222','seaport-garden','Seaport Beer Garden','bar','bar','Seaport','seaport','Boston','An outdoor beer garden','["garden"]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('33333333-3333-4333-8333-333333333333','downtown-garden','Downtown Beer Garden','bar','beer garden','Downtown','downtown','Boston','Picnic tables','["garden"]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
        ('44444444-4444-4444-8444-444444444444','cambridge','Cambridge Beer Garden','bar','bar','Cambridge','cambridge','Boston','A garden bar','[]'::jsonb,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
    const found = await search(db, { q: 'lively sports bar near td garden tonight', allowLlm: false, schema: { duplicate_of: false, duplicate_review: false, field_provenance: true }, trgm: false });
    const names = found.venues.map(row => row.name);
    assert.equal(names[0], 'Causeway Sports Bar');
    assert.equal(names.includes('Seaport Beer Garden'), false);
    assert.equal(names.includes('Downtown Beer Garden'), false);
    assert.equal(names.includes('Cambridge Beer Garden'), false);
    assert.equal(found.venues[0].neighborhood, 'West End');
    assert.equal(found.venues[0].proximity, 'neighborhood');
    const sql = [];
    await search({ async query(text) { sql.push(String(text)); return { rows: [] }; } }, { q: 'things to do this weekend', allowLlm: false, schema: { duplicate_of: false, duplicate_review: false }, trgm: false, indexed: { venue: null, event: null } });
    const events = sql.find(text => text.includes('FROM events'));
    assert.ok(events);
    assert.equal(events.includes('event_rsvps'), false);
    assert.equal(sql.some(text => text.includes('dining hall')), false);
  } finally {
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});

test('the directory query starts before a slow model returns', async () => {
  let venueAt = 0;
  const pool = { async query(sql) {
    const text = String(sql);
    if (text.includes('FROM venues')) venueAt = venueAt || Date.now();
    if (text.includes('pg_extension') || text.includes('information_schema')) return { rows: [] };
    return { rows: [] };
  }};
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-key-not-real';
  let transportDone = 0;
  try {
    await search(pool, {
      q: 'please find a quiet cocktail lounge tonight',
      allowLlm: true,
      schema: { duplicate_of: false, duplicate_review: false, field_provenance: true },
      trgm: false,
      indexed: { venue: null, event: null },
      transport: async () => {
        await new Promise(resolve => setTimeout(resolve, 180));
        transportDone = Date.now();
        return { output_text: JSON.stringify({ neighborhoods: [], cuisines: [], venue_type: 'cocktail_bar', vibes: ['quiet'], features: [], price_max: null, open: null, keywords: [] }) };
      }
    });
    assert.ok(venueAt > 0 && venueAt < transportDone, 'venue query at ' + venueAt + ' model done at ' + transportDone);
  } finally {
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});

test('the directory parse uses gpt-6-luna and logs the outcome', async () => {
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY, chat: process.env.CONCIERGE_MODEL, search: process.env.AI_SEARCH_MODEL };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-only-not-a-key';
  process.env.CONCIERGE_MODEL = 'gpt-6-luna';
  delete process.env.AI_SEARCH_MODEL;
  const lines = [];
  const info = console.info;
  console.info = (...args) => { lines.push(args.map(item => String(item)).join(' ')); };
  try {
    assert.equal(searchModel(), 'gpt-6-luna');
    assert.equal(PARSE_MODEL, 'gpt-6-luna');
    let sent = null;
    const parsed = await understandQuery('find a quiet corner for a proposal tonight please', {
      allowLlm: true,
      transport: async body => {
        sent = body.model;
        assert.equal(body.reasoning && body.reasoning.effort, 'none');
        assert.equal(body.max_output_tokens, 120);
        return { output_text: JSON.stringify({ neighborhoods: [], cuisines: [], venue_type: null, vibes: [], features: [], price_max: null, open: null, keywords: [] }) };
      }
    });
    assert.equal(sent, 'gpt-6-luna');
    process.env.AI_SEARCH_MODEL = 'gpt-6.1-terra';
    const override = await understandQuery('find another quiet corner for a proposal tonight please', {
      allowLlm: true,
      transport: async body => {
        sent = body.model;
        return { output_text: JSON.stringify({ neighborhoods: [], cuisines: [], venue_type: null, vibes: [], features: [], price_max: null, open: null, keywords: [] }) };
      }
    });
    assert.equal(sent, 'gpt-6.1-terra');
    assert.equal(override.llmParseUsed, true);
    assert.equal(parsed.llmParseUsed, true);
    assert.equal(publicParsed(parsed).source, 'llm');
    const logged = lines.join('\n');
    assert.match(logged, /\[ai-search\] parse ok model=gpt-6-luna ms=\d+/);
    assert.equal(logged.includes('test-only-not-a-key'), false);
  } finally {
    console.info = info;
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
    if (previous.chat === undefined) delete process.env.CONCIERGE_MODEL; else process.env.CONCIERGE_MODEL = previous.chat;
    if (previous.search === undefined) delete process.env.AI_SEARCH_MODEL; else process.env.AI_SEARCH_MODEL = previous.search;
  }
});

test('a completed model parse is labeled llm', async () => {
  const previous = { enabled: process.env.CONCIERGE_LLM_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.CONCIERGE_LLM_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-only-not-a-key';
  try {
    const parsed = await understandQuery('somewhere quiet for a proposal tonight please', {
      allowLlm: true,
      transport: async () => ({ output_text: JSON.stringify({ neighborhoods: [], cuisines: [], venue_type: null, vibes: [], features: [], price_max: null, open: null, keywords: [] }) })
    });
    assert.equal(parsed.llmParseUsed, true);
    assert.equal(publicParsed(parsed).source, 'llm');
  } finally {
    if (previous.enabled === undefined) delete process.env.CONCIERGE_LLM_ENABLED; else process.env.CONCIERGE_LLM_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key;
  }
});

test('recurring events collapse to the next occurrence without dropping other shows', () => {
  const tour = (id, date) => ({ id, title: 'The Sports Museum Tour', venue_name: 'The Sports Museum', date, start_time: '10:00:00' });
  const cards = collapseRecurring([
    tour('a', '2026-12-16'), tour('b', '2026-12-17'), tour('c', '2026-12-18'),
    { id: 'd', title: 'Holiday Pops', venue_name: 'Symphony Hall', date: '2026-12-16', start_time: '19:00:00' }
  ]);
  assert.deepEqual(cards.map(card => card.id), ['a', 'd']);
});

test('a successful model call clears an older persisted fallback', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE analytics_events (
      id bigserial PRIMARY KEY, event text, properties jsonb, created_at timestamptz DEFAULT now())`);
    await db.query(`INSERT INTO analytics_events (event, properties, created_at) VALUES ('concierge_chat', $1::jsonb, now() - interval '5 hours')`,
      [JSON.stringify({ source: 'directory', fallback: 'credit_balance_exhausted' })]);
    agent.resetUsageForTests();
    const stale = await agent.readPersistedFallback(db);
    assert.equal(agent.fallbackStatus(agent.usageSnapshot(), stale).fallback_active, true);
    agent.noteSuccess();
    const cleared = agent.fallbackStatus(agent.usageSnapshot(), stale);
    assert.equal(cleared.fallback_active, false);
    assert.equal(cleared.last_fallback_reason, null);
    assert.ok(cleared.last_llm_success_at);
    agent.resetUsageForTests();
    agent.noteFallback('timeout');
    const timed = agent.fallbackStatus(agent.usageSnapshot(), stale);
    assert.equal(timed.fallback_active, true);
    assert.equal(timed.last_fallback_reason, 'timeout');
    await db.query(`INSERT INTO analytics_events (event, properties, created_at) VALUES ('ai_search_parse', $1::jsonb, now())`,
      [JSON.stringify({ source: 'openai', fallback: null, model: 'gpt-6-luna' })]);
    agent.resetUsageForTests();
    const persistedSuccess = await agent.readPersistedFallback(db);
    const after = agent.fallbackStatus(agent.usageSnapshot(), persistedSuccess);
    assert.equal(after.fallback_active, false);
    assert.ok(after.last_llm_success_at);
  } finally { await db.close(); }
});

test('search migration 038 matches the query expression and stays additive', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/038_ai_search_fts.sql'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  assert.match(server, /038_/);
  assert.match(server, /Number\(number\[1\]\) >= 39/);
  const index = fs.readFileSync(path.join(__dirname, '../migrations/039_venue_neighborhood_reviews_idx.sql'), 'utf8');
  assert.match(index, /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venues_neighborhood_reviews/);
  assert.doesNotMatch(index, /\bBEGIN\b|\bCOMMIT\b/);
  assert.ok(sql.includes(SEARCH_DOCUMENT));
  assert.ok(sql.includes(EVENT_DOCUMENT));
  assert.match(sql, /idx_venues_search_tsv/);
  const code = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(code, /\bUPDATE\b|\bDELETE\b|\bDROP\b|CONCURRENTLY/i);
  assert.match(sql, /lock_timeout/);
});
