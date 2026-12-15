'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { parseQuery, search, textFilters, textScore } = require('../src/services/ai-search');
const { build } = require('../src/launch/discovery');

test('a landmark that starts with a town stays one phrase, and a town word still filters', () => {
  const market = parseQuery('Quincy Market');
  assert.deepEqual(market.neighborhoods, []);
  assert.ok(market.keywords.includes('quincy'));
  assert.ok(market.keywords.includes('market'));
  const town = parseQuery('Quincy');
  assert.ok(town.neighborhoods.some(name => /quincy/i.test(name)));
  assert.equal(town.keywords.includes('quincy'), false);
  const restaurants = parseQuery('Quincy restaurants');
  assert.ok(restaurants.neighborhoods.some(name => /quincy/i.test(name)));
  assert.equal(restaurants.venueType, 'restaurant');
  assert.ok(parseQuery('near Fenway').neighborhoods.some(name => /fenway/i.test(name)));
  assert.ok(parseQuery('in the South End').neighborhoods.some(name => /south end/i.test(name)));
  const fenway = parseQuery('cheap late night food near Fenway');
  assert.ok(fenway.neighborhoods.some(name => /fenway/i.test(name)));
  assert.equal(fenway.keywords.includes('fenway'), false);
});

test('name and landmark phrases rank first, and a town word also matches venue names', async () => {
  const market = parseQuery('Quincy Market');
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const filters = textFilters(market, add, { trgm: false });
  const where = [filters.where, ...(filters.filters || [])].filter(Boolean).join(' AND ');
  assert.match(where, /to_tsquery/);
  assert.match(values.join(' '), /quincy & market|quincy/);
  assert.match(values.join(' '), /market/);
  const scoreValues = [];
  const scoreAdd = value => { scoreValues.push(value); return '$' + scoreValues.length; };
  const score = textScore(market, scoreAdd, { trgm: false }).join(' ');
  assert.match(score, /THEN 1000/);
  assert.ok(scoreValues.some(value => String(value).toLowerCase().includes('quincy market')));
  const listed = build({ q: 'Quincy Market' }, 'all', { duplicate_of: false, duplicate_review: false }, { trgm: false });
  assert.ok(listed.values.some(value => String(value).toLowerCase().includes('quincy')));
  assert.match(listed.order, /THEN 1000/);
  const revereSql = build({ q: 'Revere' }, 'all', { duplicate_of: false, duplicate_review: false }, { trgm: false });
  assert.match(revereSql.where, /lower\(v\.name\) ~/);
  assert.match(revereSql.order, /THEN 900/);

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
  await db.exec(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, is_active, review_count, tags, vibe_tags, features, badges, google_photo_names)
    VALUES
      ('11111111-1111-4111-8111-111111111111','kong','Kong Dog Quincy Market','restaurant','restaurant','Downtown','downtown','Boston','Korean hot dogs',true,2,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('22222222-2222-4222-8222-222222222222','public-market','Quincy Public Market','market','market','Downtown','downtown','Boston','A public market',true,400,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('33333333-3333-4333-8333-333333333333','boston-market','Boston Market','restaurant','restaurant','Fenway','fenway','Boston','A market restaurant',true,900,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('44444444-4444-4444-8444-444444444444','harbor','Harbor House','bar','bar','Quincy','quincy','Quincy','A bar in Quincy',true,50,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('55555555-5555-4555-8555-555555555555','revere-roof','Rooftop at Revere','cocktail_bar','cocktail bar','South End','south-end','Boston','A South End cocktail bar',true,1,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('66666666-6666-4666-8666-666666666666','revere-beach','Revere Beach Bar','bar','bar','Revere','revere','Revere','A bar in Revere',true,800,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('99999999-9999-4999-8999-999999999999','beach-house','Beach House','bar','bar','Revere','revere','Revere','A busy bar in Revere',true,5000,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('77777777-7777-4777-8777-777777777777','fenway-kitchen','Fenway Late Kitchen','restaurant','restaurant','Fenway','fenway','Boston','Late plates',true,10,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('88888888-8888-4888-8888-888888888888','south-end-bar','South End Wine Bar','wine_bar','wine bar','South End','south-end','Boston','Wine',true,10,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
  const opts = { allowLlm: false, schema: { duplicate_of: false, duplicate_review: false, field_provenance: true }, trgm: false, indexed: { venue: null, event: null } };
  const named = await search(db, { ...opts, q: 'Quincy Market' });
  assert.equal(named.venues[0] && named.venues[0].name, 'Kong Dog Quincy Market');
  assert.equal(named.venues.some(venue => venue.name === 'Boston Market'), false);
  const quincy = await search(db, { ...opts, q: 'Quincy' });
  assert.ok(quincy.venues.some(venue => venue.name === 'Harbor House'));
  const revere = await search(db, { ...opts, q: 'Revere' });
  const revereNames = revere.venues.map(venue => venue.name);
  assert.ok(revereNames.indexOf('Rooftop at Revere') >= 0 && revereNames.indexOf('Rooftop at Revere') < revereNames.indexOf('Beach House'));
  assert.ok(revereNames.indexOf('Rooftop at Revere') < 3);
  assert.ok(revereNames.includes('Revere Beach Bar'));
  const fenway = await search(db, { ...opts, q: 'near Fenway' });
  assert.equal(fenway.venues[0] && fenway.venues[0].neighborhood, 'Fenway');
  assert.ok(fenway.venues.some(venue => venue.name === 'Fenway Late Kitchen'));
  const south = await search(db, { ...opts, q: 'in the South End' });
  assert.equal(south.venues[0] && south.venues[0].neighborhood, 'South End');
  assert.ok(south.venues.some(venue => venue.name === 'South End Wine Bar'));
});
