'use strict';
/**
 * GET /api/map/points — every plottable public venue and upcoming event for the
 * interactive map. Coordinates are only those stored for the venue, or the event
 * provider's own venue location; nothing is geocoded or invented here.
 * Query: kinds=venue,event  category=dining|cafes|bars|nightlife  open_now=1
 *        when=tonight|weekend  date=YYYY-MM-DD  q=text  neighborhood=Name
 *        bbox=sw_lat,sw_lng,ne_lat,ne_lng
 */
const express = require('express');
const pool = require('../config/database');
const { optionalAuth } = require('../middleware/auth');
const { visibleDiscoveryVenueSQL } = require('../services/venue-duplicate-discovery');
const { publicVenueImage } = require('../services/venue-helpers');
const { openNowStatus, isOpenAt } = require('../services/opening-hours');
const { PUBLIC_EVENT, EVENT_COLUMNS, publicEvent } = require('../launch/events');
const { EVENT_TODAY_SQL } = require('../services/event-calendar');
const { groupEventSlots } = require('../services/event-grouping');

const router = express.Router();

const CATEGORY_TYPES = Object.freeze({
  dining: ['restaurant', 'dining'],
  cafes: ['cafe', 'coffee', 'bakery', 'dessert'],
  bars: ['bar', 'lounge', 'pub', 'cocktail_bar', 'brewery', 'wine_bar'],
  nightlife: ['club', 'nightclub', 'music', 'entertainment', 'nightlife'],
});

const VENUE_POINT_LIMIT = 6000;

function categoryOf(type, category) {
  const t = String(type || category || '').toLowerCase();
  for (const [key, list] of Object.entries(CATEGORY_TYPES)) if (list.includes(t)) return key;
  return 'other';
}

function parseBbox(value) {
  if (!value) return null;
  const n = String(value).split(',').map(Number);
  if (n.length !== 4 || !n.every(Number.isFinite) || n[0] >= n[2] || n[1] >= n[3] || n[0] < -90 || n[2] > 90 || n[1] < -180 || n[3] > 180) return undefined;
  return n;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function coord(value) {
  const n = Number(value);
  return value === null || value === undefined || value === '' || !Number.isFinite(n) ? null : n;
}

function inBox(lat, lng, box) {
  return !box || (lat >= box[0] && lat <= box[2] && lng >= box[1] && lng <= box[3]);
}

function text(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function like(value) {
  return '%' + value.replace(/[\\%_]/g, ch => '\\' + ch).toLowerCase() + '%';
}

router.get('/points', optionalAuth, async (req, res) => {
  try {
    const kinds = new Set(String(req.query.kinds || 'venue,event').split(',').map(k => k.trim()).filter(k => k === 'venue' || k === 'event'));
    const category = text(req.query.category, 30).toLowerCase();
    if (category && category !== 'all' && !CATEGORY_TYPES[category]) return res.status(400).json({ error: 'Unknown category' });
    const box = parseBbox(req.query.bbox);
    if (box === undefined) return res.status(400).json({ error: 'Invalid bbox' });
    const when = text(req.query.when, 20).toLowerCase();
    if (when && !['tonight', 'today', 'weekend', 'upcoming'].includes(when)) return res.status(400).json({ error: 'Invalid when' });
    const date = req.query.date ? String(req.query.date) : '';
    if (date && !validDate(date)) return res.status(400).json({ error: 'Invalid date' });
    const q = text(req.query.q, 80);
    const neighborhood = text(req.query.neighborhood, 80);
    const openNow = req.query.open_now === '1' || req.query.open_now === 'true';
    const now = new Date();

    const out = { venues: [], events: [], filters: { kinds: [...kinds], category: category || 'all', open_now: openNow, when: when || null, date: date || null, q: q || null, neighborhood: neighborhood || null, bbox: box || null } };

    const totals = await pool.query(`SELECT
        (SELECT count(*)::int FROM venues v WHERE v.is_active = true AND ${visibleDiscoveryVenueSQL('v')}) AS venues_total,
        (SELECT count(*)::int FROM venues v WHERE v.is_active = true AND ${visibleDiscoveryVenueSQL('v')} AND v.lat IS NOT NULL AND v.lng IS NOT NULL) AS venues_with_coords,
        (SELECT count(*)::int FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE ${PUBLIC_EVENT()} AND e.date >= ${EVENT_TODAY_SQL}) AS events_total,
        (SELECT count(*)::int FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE ${PUBLIC_EVENT()} AND e.date >= ${EVENT_TODAY_SQL}
            AND COALESCE(v.lat,e.lat) IS NOT NULL AND COALESCE(v.lng,e.lng) IS NOT NULL) AS events_with_coords`);
    const t = totals.rows[0];
    out.coverage = {
      venues: { total: t.venues_total, with_coords: t.venues_with_coords, without_coords: t.venues_total - t.venues_with_coords },
      events: { total: t.events_total, with_coords: t.events_with_coords, without_coords: t.events_total - t.events_with_coords },
    };

    // Event-only time filters scope venues only when the user asks for open now.
    if (kinds.has('venue') && !date && !(when && when !== 'upcoming')) {
      const values = [];
      const bind = v => { values.push(v); return '$' + values.length; };
      const where = ['v.is_active = true', visibleDiscoveryVenueSQL('v'), 'v.lat IS NOT NULL', 'v.lng IS NOT NULL'];
      if (category && category !== 'all') where.push(`lower(COALESCE(NULLIF(v.type,''), v.category, '')) = ANY(${bind(CATEGORY_TYPES[category])}::text[])`);
      if (neighborhood) where.push(`lower(COALESCE(v.neighborhood,'')) = ${bind(neighborhood.toLowerCase())}`);
      if (box) where.push(`v.lat BETWEEN ${bind(box[0])} AND ${bind(box[2])}`, `v.lng BETWEEN ${bind(box[1])} AND ${bind(box[3])}`);
      if (q) {
        const p = bind(like(q));
        where.push(`(lower(v.name) LIKE ${p} OR lower(COALESCE(v.cuisine,'')) LIKE ${p} OR lower(COALESCE(v.neighborhood,'')) LIKE ${p} OR lower(COALESCE(v.type,'')) LIKE ${p} OR lower(COALESCE(v.category,'')) LIKE ${p})`);
      }
      const r = await pool.query(`SELECT v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.neighborhood, v.lat, v.lng,
          v.hours_json, v.hours_display, v.image_url, v.google_photo_names, v.rating, v.google_place_id, to_jsonb(v)->>'photo_source' AS photo_source
        FROM venues v WHERE ${where.join(' AND ')} ORDER BY v.buzz_score DESC NULLS LAST, v.name LIMIT ${VENUE_POINT_LIMIT + 1}`, values);
      // 5-15k venues: the full city returns the top VENUE_POINT_LIMIT; viewport (bbox) queries
      // are filtered in SQL so zoomed-in views stay complete. Clients cluster pins.
      out.venues_truncated = r.rows.length > VENUE_POINT_LIMIT;
      if (out.venues_truncated) r.rows.length = VENUE_POINT_LIMIT;
      for (const row of r.rows) {
        const lat = coord(row.lat), lng = coord(row.lng);
        if (lat === null || lng === null || !inBox(lat, lng, box)) continue;
        if (openNow && isOpenAt(row.hours_json, row.hours_display, now) !== true) continue;
        const photo = Array.isArray(row.google_photo_names) && row.google_photo_names.length
          ? '/api/photo?name=' + row.google_photo_names[0] + '&w=320'
          : row.photo_source === 'google_live' && /^[A-Za-z0-9_-]{10,300}$/.test(row.google_place_id || '')
            ? '/api/photo?name=places/' + row.google_place_id + '/photos/latest&w=320' : publicVenueImage(row.image_url);
        out.venues.push({
          kind: 'venue', id: row.id, slug: row.slug, name: row.name, type: row.type || row.category || null,
          category: categoryOf(row.type, row.category), cuisine: row.cuisine || null, neighborhood: row.neighborhood || null,
          lat, lng, open_now_status: openNowStatus(row.hours_json, row.hours_display, now), thumbnail_url: photo || null,
          rating: Number(row.rating) > 0 && Number(row.rating) <= 5 ? Number(row.rating) : null,
          url: row.slug ? '/venues/' + encodeURIComponent(row.slug) : '/explore?venue=' + encodeURIComponent(row.id),
        });
      }
    }

    if (kinds.has('event') && !openNow && !(category && category !== 'all')) {
      const values = [];
      const bind = v => { values.push(v); return '$' + values.length; };
      const where = [PUBLIC_EVENT(), `e.date >= ${EVENT_TODAY_SQL}`];
      if (date) where.push(`e.date = ${bind(date)}::date`);
      else if (when === 'tonight' || when === 'today') where.push(`e.date = ${EVENT_TODAY_SQL}`);
      else if (when === 'weekend') {
        const dow = `EXTRACT(ISODOW FROM ${EVENT_TODAY_SQL})::integer`;
        where.push(`e.date BETWEEN (${EVENT_TODAY_SQL} + GREATEST(5 - ${dow}, 0)) AND (${EVENT_TODAY_SQL} + (7 - ${dow}))`);
      }
      if (neighborhood) where.push(`lower(COALESCE(CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END,'')) = ${bind(neighborhood.toLowerCase())}`);
      if (q) where.push(`lower(concat_ws(' ', e.title, e.category, CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END)) LIKE ${bind(like(q))}`);
      const r = await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
        WHERE ${where.join(' AND ')} ORDER BY e.date, e.start_time NULLS LAST, e.id LIMIT 3000`, values);
      const cards = groupEventSlots(r.rows.map(publicEvent));
      out.events_without_coords = 0;
      for (const card of cards) {
        const lat = coord(card.lat), lng = coord(card.lng);
        if (lat === null || lng === null) { out.events_without_coords++; continue; }
        if (!inBox(lat, lng, box)) continue;
        out.events.push({
          kind: 'event', id: card.id, title: card.title, category: card.category || null, date: card.date,
          start_time: card.start_time || null, venue_name: card.venue_name || null, venue_slug: card.venue_slug || null,
          venue_neighborhood: card.venue_neighborhood || null, lat, lng, location_source: card.location_source || null,
          grouped: card.grouped, slot_count: card.slot_count,
          slots: card.slots.map(s => ({ id: s.id, start_time: s.start_time, event_url: s.event_url })),
          event_url: card.event_url || null, url: '/events#event=' + card.id,
        });
      }
    }
    out.total = out.venues.length + out.events.length;
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=60');
    res.json(out);
  } catch (err) {
    console.error('[map] points error:', err.message);
    res.status(500).json({ error: 'Map data unavailable' });
  }
});

module.exports = router;
module.exports.categoryOf = categoryOf;
module.exports.CATEGORY_TYPES = CATEGORY_TYPES;
