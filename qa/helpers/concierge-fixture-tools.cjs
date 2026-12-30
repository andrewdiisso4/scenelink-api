'use strict';
// In-memory implementation of the Concierge tool interface over QA fixtures.
// Mirrors createConciergeTools() semantics closely enough for offline evals.
const path = require('node:path');
const { venueCard, eventCard, venueFacts, eventFacts, cleanLocation } = require('../../src/services/concierge-tools');
const { isOpenAt, bostonWallTime } = require('../../src/services/opening-hours');
const { parseNeighborhoods } = require('../../src/services/concierge-constraints');
const data = require(path.join(__dirname, '..', 'fixtures', 'concierge-venues.json'));

function bostonDate(now, offset) {
  const d = new Date(now.getTime() + offset * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function fixtureEvents(now = new Date()) {
  const byName = new Map(data.venues.map(v => [v.name, v]));
  return data.events.map(e => {
    const v = byName.get(e.venue);
    return { id: e.id, title: e.title, category: e.category, venue_id: v.id, venue_name: v.name, venue_slug: v.slug, venue_neighborhood: v.neighborhood,
      date: bostonDate(now, e.day_offset), start_time: e.start_time, image_url: null, event_url: 'https://example.org/qa-tickets/' + e.id.slice(0, 8), lat: v.lat, lng: v.lng,
      slots: e.slots ? e.slots.map((t, i) => ({ id: e.id, start_time: t, event_url: 'https://example.org/qa-tickets/' + e.id.slice(0, 8) + '/' + i })) : [] };
  });
}
function miles(a, b) {
  const R = 3958.8, r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const low = s => String(s || '').toLowerCase();

function createFixtureTools({ user = null, location = null, page = null, now = () => new Date(), personalize = true, rankings = [], lists = [] } = {}) {
  const origin = cleanLocation(location);
  const venues = data.venues;
  function hay(v) { return low([v.name, v.cuisine, v.category, v.type, v.short_desc, (v.tags || []).join(' ')].join(' ')); }
  async function searchVenues(args = {}) {
    if (args.near_me && !origin && !args.near_venue_id && !(page && page.type === 'venue')) return { venues: [], cards: [], needs_location: true, note: 'No location shared.' };
    const areas = (args.neighborhoods || []).flatMap(n => parseNeighborhoods(String(n))).filter(a => a !== 'Boston');
    const cuisines = (args.cuisines || []).map(low);
    const vibes = (args.vibes || []).map(low);
    const text = low(args.query_text || '');
    const exclude = new Set((args.exclude_ids || []).map(low));
    let from = null;
    if (args.near_venue_id) { const v = venues.find(x => x.id === args.near_venue_id); if (v) from = { lat: v.lat, lng: v.lng, from: 'venue' }; }
    if (!from && args.near_me && origin) from = { ...origin, from: 'user' };
    if (!from && args.near_me && page && page.type === 'venue') { const v = venues.find(x => x.id === page.id); if (v) from = { lat: v.lat, lng: v.lng, from: 'venue' }; }
    const typeOk = v => {
      const t = args.venue_type; if (!t) return true;
      const c = low(v.category), ty = low(v.type);
      if (t === 'restaurant') return ty === 'restaurant';
      if (t === 'cafe') return ty === 'cafe';
      if (t === 'nightlife') return ty === 'nightlife' || /club|music/.test(c);
      if (t === 'cocktail_bar') return ty === 'cocktail_bar' || /cocktail|speakeasy/.test(c);
      if (t === 'wine_bar') return /wine/.test(c + ' ' + ty + ' ' + low(v.name) + ' ' + (v.tags || []).join(' '));
      if (t === 'bar') return ['bar', 'cocktail_bar', 'nightlife'].includes(ty) || /bar|pub|lounge/.test(c);
      return true;
    };
    const base = venues.filter(v => (!areas.length || areas.some(a => low(v.neighborhood).includes(low(a))))
      && (!cuisines.length || cuisines.some(c => hay(v).includes(c)))
      && typeOk(v) && (!args.price_max || (v.price_level && v.price_level <= args.price_max)) && !exclude.has(low(v.id)));
    const soft = v => (!vibes.length || vibes.some(x => hay(v).includes(x))) && (!text || hay(v).includes(text));
    let rows = base.filter(soft); const relaxed = [];
    if (!rows.length && (vibes.length || text)) { rows = base; if (vibes.length) relaxed.push('vibes'); if (text) relaxed.push('query_text'); }
    rows = rows.map(v => ({ ...v, distance_mi: from ? miles(from, v) : null }));
    if (from && (args.near_me || args.near_venue_id)) rows = rows.filter(v => v.distance_mi <= (args.radius_miles || 1.5));
    if (from) rows.sort((a, b) => a.distance_mi - b.distance_mi); else rows.sort((a, b) => a.name.localeCompare(b.name));
    let note = '';
    const at = now();
    let when = null;
    if (args.open_at) { const m = /^(\d{1,2}):(\d{2})$/.exec(args.open_at); if (m) when = bostonWallTime(at, +m[1], +m[2]); }
    else if (args.open === 'now') when = at;
    else if (args.open === 'tonight') { const e = bostonWallTime(at, 20, 0); when = e > at ? e : at; }
    else if (args.open === 'late') { const e = bostonWallTime(at, 23, 0); when = e > at ? e : at; }
    if (when) { rows = rows.filter(v => isOpenAt(v.hours_json, v.hours_display, when) === true); note = 'Open per listed hours; confirm with the venue.'; }
    const cards = rows.slice(0, Math.min(8, args.limit || 6)).map(v => venueCard({ ...v, is_active: true }, { now: at, origin }));
    return { cards, venues: cards.map(venueFacts), relaxed, unrecognized: [], note, origin: from ? from.from : null };
  }
  async function getVenueDetails({ venue_id } = {}) {
    const v = venues.find(x => x.id === venue_id);
    if (!v) return { found: false, cards: [] };
    const card = venueCard(v, { now: now(), origin });
    const evs = fixtureEvents(now()).filter(e => e.venue_id === v.id).map(eventCard);
    return { found: true, cards: [card], event_cards: evs, venue: { ...venueFacts(card), address: v.address, description: v.short_desc, upcoming_events: evs.map(eventFacts) } };
  }
  async function searchEvents(args = {}) {
    let rows = fixtureEvents(now());
    const today = bostonDate(now(), 0);
    if (args.window === 'today' || args.window === 'tonight') rows = rows.filter(e => e.date === today);
    if (args.window === 'weekend') rows = rows.filter(e => { const d = new Date(e.date + 'T12:00:00Z').getUTCDay(); return d === 5 || d === 6 || d === 0; });
    if (args.window === 'date' && args.date) rows = rows.filter(e => e.date === args.date);
    if ((args.kinds || []).length) rows = rows.filter(e => args.kinds.includes(e.category));
    const areas = (args.neighborhoods || []).flatMap(n => parseNeighborhoods(String(n)));
    if (areas.length) rows = rows.filter(e => areas.some(a => low(e.venue_neighborhood).includes(low(a))));
    const cards = rows.slice(0, 6).map(eventCard);
    return { cards, events: cards.map(eventFacts), unrecognized: [], kinds_supported: ['concert', 'comedy', 'theater', 'dj', 'festival', 'lecture'] };
  }
  async function whatsOpenTonight(args = {}) {
    const v = await searchVenues({ neighborhoods: args.neighborhoods, venue_type: args.venue_type, open: args.after_time ? null : 'tonight', open_at: args.after_time || null, near_me: args.near_me });
    const e = await searchEvents({ window: 'tonight', neighborhoods: args.neighborhoods });
    return { cards: v.cards, event_cards: e.cards, venues: v.venues, events: e.events, note: v.note, needs_location: v.needs_location || false };
  }
  async function getMySaved() {
    if (!user) return { signed_in: false, lists: [], plans: [] };
    return { signed_in: true, lists: lists.map(l => ({ id: l.id, name: l.name, count: l.venue_ids.length, venues: l.venue_ids.map(id => venues.find(v => v.id === id)).filter(Boolean).map(v => ({ id: v.id, name: v.name, neighborhood: v.neighborhood, cuisine: v.cuisine })) })), plans: [] };
  }
  async function getMyTaste() {
    if (!user || !personalize) return { available: false };
    const loved = rankings.filter(r => r.tier === 'loved' && r.audience !== 'private').map(r => venues.find(v => v.id === r.venue_id)).filter(Boolean);
    const top = key => [...new Set(loved.map(v => v[key]))].slice(0, 4);
    return { available: true, ranked: rankings.length, loved: loved.map(v => ({ id: v.id, name: v.name, cuisine: v.cuisine, neighborhood: v.neighborhood })), favorite_cuisines: top('cuisine'), favorite_neighborhoods: top('neighborhood'), disliked_cuisines: [] };
  }
  async function venuesByIds(ids) { return (ids || []).map(id => venues.find(v => v.id === id)).filter(Boolean).map(v => venueCard(v, { now: now(), origin })); }
  async function knownVenueNames(candidates) { const names = new Set(venues.map(v => low(v.name))); return new Set((candidates || []).map(low).filter(c => names.has(c))); }
  return { searchVenues, getVenueDetails, searchEvents, whatsOpenTonight, getMySaved, getMyTaste, venuesByIds, knownVenueNames, signedIn: Boolean(user), hasLocation: Boolean(origin) };
}
module.exports = { createFixtureTools, fixtureEvents, fixtures: data };
