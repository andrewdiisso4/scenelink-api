'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const guest = require('../src/services/concierge-guest-copy');
const agent = require('../src/services/concierge-agent');
const { formatEventWhen, eventFacts } = require('../src/services/concierge-tools');
const { parseQuery, search, textFilters } = require('../src/services/ai-search');
const { build } = require('../src/launch/discovery');
const { createFixtureTools } = require('./helpers/concierge-fixture-tools.cjs');

const BANNED = /\b(?:price_level|shown_price|neighborhood_slug|listed_price_level|field_provenance|fallback_reason|duplicate_of|strict_type|query_text)\b/;
const ROOT = path.join(__dirname, '..');

function quoted(line) {
  const parts = [];
  const re = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
  let match;
  while ((match = re.exec(line))) parts.push(match[0].slice(1, -1));
  return parts;
}
function guestHits(rel) {
  const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
  const hits = [];
  const guestFile = rel.endsWith('concierge-guest-copy.js');
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) return;
    if (/console\.(info|log|warn|error)/.test(line)) return;
    const sentences = quoted(line).filter(text => text.length > 12);
    if (!sentences.length) return;
    if (!guestFile && !/(reply|note|broaden_note|notice)\s*[:=]/.test(line) && !/safeReply\(/.test(line)) return;
    for (const text of sentences) if (BANNED.test(text)) hits.push((index + 1) + ': ' + text);
  });
  return hits;
}

test('guest fallback copy stays in everyday language', () => {
  const miss = guest.cheaperMissReply({ typeLabel: 'wine_bar', area: 'South End' });
  assert.equal(miss, 'I couldn’t find a cheaper wine bar in the South End than those. Want me to look at cheaper cozy bars nearby?');
  assert.match(guest.cheaperMissReply({ typeLabel: 'cocktail bar', area: 'Cambridge' }), /in Cambridge/);
  assert.match(guest.cheaperBroadenNote({ typeLabel: 'wine bar', area: 'South End' }), /cheaper nearby option/);
  assert.match(guest.cheaperFoundNote(), /a bit cheaper/);
  assert.match(guest.shownPriceNote(), /already on screen/);
  assert.match(guest.unverifiedPriceNote(), /listed price/);
  for (const text of [miss, guest.cheaperBroadenNote({ typeLabel: 'wine bar', area: 'South End' }), guest.cheaperFoundNote(), guest.shownPriceNote(), guest.unverifiedPriceNote(), guest.relaxedPriceNote()]) {
    assert.doesNotMatch(text, BANNED, text);
  }
  const files = [
    'src/services/concierge-guest-copy.js',
    'src/routes/concierge-chat.js',
    'src/services/concierge-agent.js',
    'src/services/concierge-tools.js'
  ];
  const hits = files.flatMap(file => guestHits(file).map(hit => file + ' ' + hit));
  assert.deepEqual(hits, []);
});

test('event times are Boston-local phrases in tool facts and directory text', () => {
  const event = {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Holiday Pops',
    date: '2026-12-18',
    start_time: '15:00:00',
    venue_name: 'Symphony Hall',
    slots: []
  };
  assert.equal(formatEventWhen(event), 'Fri, Dec 18, 3:00 PM at Symphony Hall');
  const facts = eventFacts(event);
  assert.equal(facts.when, 'Fri, Dec 18, 3:00 PM at Symphony Hall');
  assert.deepEqual(facts.start_times, ['3:00 PM']);
  assert.equal(facts.date, '2026-12-18');
  assert.equal(JSON.stringify(facts).includes('15:00'), false);
  const reply = agent.safeReply([], [event], {});
  assert.match(reply, /Holiday Pops \(Fri, Dec 18, 3:00 PM at Symphony Hall\)/);
  assert.equal(reply.includes('15:00:00'), false);
  const two = formatEventWhen({ date: '2026-12-18', start_time: '14:00:00', venue_name: 'Symphony Hall', slots: [{ start_time: '14:00:00' }, { start_time: '19:30:00' }] });
  assert.equal(two, 'Fri, Dec 18, 2:00 PM and 7:30 PM at Symphony Hall');
});

test('a cheaper follow-up stops after two model rounds', async () => {
  const bodies = [];
  const transport = async body => {
    bodies.push(body);
    if (body.tool_choice === 'none') {
      const text = JSON.stringify({
        reply: 'Here is a less expensive wine bar nearby.',
        venue_ids: [], event_ids: [], suggestions: ['Show on map'],
        needs_location: false, show_on_map: false,
        action: { type: 'none', venue_ids: [], name: null }
      });
      return { output: [{ type: 'message', content: [{ type: 'output_text', text }] }], output_text: text, usage: { input_tokens: 1, output_tokens: 1 } };
    }
    return {
      output: [{ type: 'function_call', call_id: 'call_' + bodies.length, name: 'search_venues', arguments: '{}' }],
      usage: { input_tokens: 1, output_tokens: 1 }
    };
  };
  const result = await agent.runConciergeAgent({ message: 'something a bit cheaper?', tools: createFixtureTools(), transport });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].tool_choice, 'auto');
  assert.equal(bodies[1].tool_choice, 'none');
  assert.equal(result.rounds, 2);
});

test('a full venue name wins over the town inside it', async () => {
  const parsed = parseQuery('Rooftop at Revere');
  assert.ok(parsed.neighborhoods.some(name => /revere/i.test(name)));
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const sql = textFilters(parsed, add, { trgm: true });
  assert.match(sql.where, /lower\(v\.name\) ILIKE/);
  assert.equal(sql.where.includes('similarity('), false);
  const listed = build({ q: 'Rooftop at Revere' }, 'all', { duplicate_of: false, duplicate_review: false }, { trgm: false });
  assert.match(listed.where, /lower\(v\.name\) ILIKE/);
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
  await db.exec(`INSERT INTO venues (id, slug, name, type, category, neighborhood, neighborhood_slug, city, description, is_active, tags, vibe_tags, features, badges, google_photo_names)
    VALUES
      ('11111111-1111-4111-8111-111111111111','rooftop-at-revere','Rooftop at Revere','cocktail_bar','cocktail bar','South End','south-end','Boston','A South End cocktail bar',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('22222222-2222-4222-8222-222222222222','revere-beach','Revere Beach Rooftop','bar','rooftop bar','Revere','revere','Revere','A rooftop in Revere',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb),
      ('33333333-3333-4333-8333-333333333333','harbor-house','Harbor House','bar','bar','Quincy','quincy','Quincy','A bar in Quincy',true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)`);
  const opts = { allowLlm: false, schema: { duplicate_of: false, duplicate_review: false, field_provenance: true }, trgm: false, indexed: { venue: null, event: null } };
  const named = await search(db, { ...opts, q: 'Rooftop at Revere' });
  assert.equal(named.venues[0] && named.venues[0].name, 'Rooftop at Revere');
  assert.equal(named.venues[0].neighborhood, 'South End');
  const town = await search(db, { ...opts, q: 'Quincy' });
  assert.ok(town.venues.some(venue => venue.name === 'Harbor House'));
});
