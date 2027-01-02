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
const { visibleDiscoveryHotSQL, discoverySchema } = require('../services/venue-duplicate-discovery');
const { uniqueDiscoveryVenueSQL } = require('../services/venue-discovery-dedupe');
const { availableVenueSQL, publicVenueImage, publicFieldEvidence, photoCreditSQL, applyAdminPhoto } = require('../services/venue-helpers');
const { openNowStatus } = require('../services/opening-hours');
const { PUBLIC_EVENT, publicEvent } = require('../launch/events');
const { eventVenuePhoto, publicEventPhoto } = require('../services/event-photo');
const { EVENT_TODAY_SQL, EVENT_STILL_LISTED_SQL } = require('../services/event-calendar');
const { groupEventSlots } = require('../services/event-grouping');
const { expand, venuePredicateSQL, bySlug } = require('../services/neighborhoods');
const { parseQuery, textClause, eventRecall, eventWindowSQL, eventMusicSQL, trgmReady, wantsEvents, searchIndexed } = require('../services/ai-search');

const router = express.Router();

const CATEGORY_TYPES = Object.freeze({
  dining: ['restaurant', 'dining'],
  cafes: ['cafe', 'coffee', 'bakery', 'dessert'],
  bars: ['bar', 'lounge', 'pub', 'cocktail_bar', 'brewery', 'wine_bar'],
  nightlife: ['club', 'nightclub', 'music', 'entertainment', 'nightlife'],
});

const VENUE_POINT_LIMIT = 6000;
const GOOGLE_IMAGE_RE = /^\/api\/photo(?:[?\/]|$)|googleapis\.com|googleusercontent\.com/i;

// Map cards do not need attending_count, descriptions, or a to_jsonb projection.
const MAP_EVENT_COLUMNS = `e.id, e.title, e.category, e.venue_id,
  CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END AS venue_name,
  CASE WHEN e.venue_id IS NOT NULL THEN v.slug ELSE e.venue_slug END AS venue_slug,
  CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END AS venue_neighborhood,
  to_char(e.date,'YYYY-MM-DD') AS date, e.start_time, e.end_time, e.price, e.event_url, e.image_url,
  e.attraction_key, e.event_class,
  COALESCE(v.lat, e.lat) AS lat, COALESCE(v.lng, e.lng) AS lng,
  CASE WHEN v.lat IS NOT NULL THEN 'venue' WHEN e.lat IS NOT NULL THEN 'provider_venue' ELSE NULL END AS location_source,
  CASE WHEN v.id IS NOT NULL THEN to_jsonb(v) ELSE NULL END AS venue_photo_row`;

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

function validCoordPair(lat, lng) {
  if (lat === null || lng === null) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  // Reject Null Island (0, 0) from null-coerced or corrupt imports.
  if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) return false;
  return true;
}

function inBox(lat, lng, box) {
  return !box || (lat >= box[0] && lat <= box[2] && lng >= box[1] && lng <= box[3]);
}

function text(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

/** Matches venue detail page verification: hours are verified only when
 *  field_provenance has a reviewed record for hours_display or hours_json
 *  whose value still matches the stored column. */
function hasVerifiedHours(row) {
  const evidence = publicFieldEvidence(row);
  return Boolean(evidence && (evidence.hours_display || evidence.hours_json));
}

/** Pick the best map-safe (non-Google) photo for a venue: admin cover, licensed,
 *  credited (venue website / Wikimedia Commons / Flickr CC / Mapillary), or
 *  non-Google image_url. Google Places photos stay on venue detail pages with attribution. */
function mapSafeVenuePhoto(row) {
  const picked = eventVenuePhoto(row, { allowGoogle: false });
  if (picked && picked.url && !GOOGLE_IMAGE_RE.test(picked.url)) {
    const pub = publicEventPhoto(picked);
    return { url: picked.url, credit: pub ? pub.credit : null };
  }
  const adjusted = applyAdminPhoto(row);
  const img = publicVenueImage(adjusted && adjusted.image_url);
  if (img && !GOOGLE_IMAGE_RE.test(img)) return { url: img, credit: null };
  return { url: null, credit: null };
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
    const expanded = neighborhood ? expand([neighborhood]) : null;
    const resolved = expanded && expanded.recognized ? expanded.matches[0] : null;
    const openNow = req.query.open_now === '1' || req.query.open_now === 'true';
    const now = new Date();
    const schema = await discoverySchema(pool);
    // One pin per place: thinner duplicates of a listed venue are left out (read-time only).
    const visible = '(' + visibleDiscoveryHotSQL('v', schema) + ' AND ' + await uniqueDiscoveryVenueSQL(pool, 'v', schema) + ')';

    const out = { venues: [], events: [], filters: { kinds: [...kinds], category: category || 'all', open_now: openNow, when: when || null, date: date || null, q: q || null, neighborhood: resolved ? resolved.slug : (neighborhood || null), bbox: box || null } };
    if (neighborhood) {
      out.neighborhood_unrecognized = !expanded.recognized;
      out.neighborhood_resolved = resolved ? { slug: resolved.slug, name: resolved.name, bbox: resolved.bbox, center: resolved.center } : null;
      if (resolved) { out.center = resolved.center; out.neighborhood_bbox = resolved.bbox; }
    }

    const totals = await pool.query(`SELECT
        venue_counts.venues_total,
        venue_counts.venues_with_coords,
        (SELECT count(*)::int FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL}) AS events_total,
        (SELECT count(*)::int FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL}
            AND COALESCE(v.lat,e.lat) IS NOT NULL AND COALESCE(v.lng,e.lng) IS NOT NULL) AS events_with_coords
      FROM (
        SELECT
          count(*) FILTER (WHERE ${availableVenueSQL('v')} AND ${visible})::int AS venues_total,
          count(*) FILTER (WHERE ${availableVenueSQL('v')} AND ${visible} AND v.lat IS NOT NULL AND v.lng IS NOT NULL)::int AS venues_with_coords
        FROM venues v
      ) venue_counts`);
    const t = totals.rows[0];
    out.coverage = {
      venues: { total: t.venues_total, with_coords: t.venues_with_coords, without_coords: t.venues_total - t.venues_with_coords },
      events: { total: t.events_total, with_coords: t.events_with_coords, without_coords: t.events_total - t.events_with_coords },
    };

    // Event-only time filters scope venues only when the user asks for open now.
    if (kinds.has('venue') && !date && !(when && when !== 'upcoming')) {
      const values = [];
      const bind = v => { values.push(v); return '$' + values.length; };
      const where = [availableVenueSQL('v'), visible, 'v.lat IS NOT NULL', 'v.lng IS NOT NULL'];
      if (category && category !== 'all') where.push(`lower(COALESCE(NULLIF(v.type,''), v.category, '')) = ANY(${bind(CATEGORY_TYPES[category])}::text[])`);
      if (neighborhood) where.push(expanded.recognized ? venuePredicateSQL('v', expanded, bind) : 'FALSE');
      if (box) where.push(`v.lat BETWEEN ${bind(box[0])} AND ${bind(box[2])}`, `v.lng BETWEEN ${bind(box[1])} AND ${bind(box[3])}`);
      let order = 'v.buzz_score DESC NULLS LAST, v.name, v.id';
      if (q) {
        const parsed = parseQuery(q);
        const indexed = await searchIndexed(pool);
        const text = textClause(parsed, bind, { trgm: await trgmReady(pool), vector: indexed.venue });
        if (text.where) where.push(text.where);
        for (const filter of text.filters) where.push(filter);
        if (!text.where && !text.filters.length) where.push('FALSE');
        order = '(' + text.score.join(' + ') + ') DESC, v.name, v.id';
      }
      const provenanceCol = schema && schema.field_provenance ? 'v.field_provenance' : 'NULL::jsonb AS field_provenance';
      const adminPhotoCol = schema && schema.admin_photo ? 'v.admin_photo' : 'NULL::jsonb AS admin_photo';
      const photoMetaCols = schema && schema.photo_credit ? 'v.address, v.city, v.photo_source' : 'NULL::text AS address, NULL::text AS city, NULL::text AS photo_source';
      const r = await pool.query(`SELECT v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.neighborhood, v.neighborhood_slug,
          v.lat, v.lng, v.hours_json, v.hours_display, v.image_url, ${photoMetaCols},
          ${provenanceCol}, ${photoCreditSQL('v', schema)}, ${adminPhotoCol}
        FROM venues v WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${VENUE_POINT_LIMIT + 1}`, values);
      // 5-15k venues: the full city returns the top VENUE_POINT_LIMIT; viewport (bbox) queries
      // are filtered in SQL so zoomed-in views stay complete. Clients cluster pins.
      out.venues_truncated = r.rows.length > VENUE_POINT_LIMIT;
      if (out.venues_truncated) r.rows.length = VENUE_POINT_LIMIT;
      for (const row of r.rows) {
        const lat = coord(row.lat), lng = coord(row.lng);
        if (!validCoordPair(lat, lng) || !inBox(lat, lng, box)) continue;
        // Only claim Open now / Closed now when hours are verified via field_provenance,
        // matching the venue detail page's verified/unverified rule.
        const hoursVerified = hasVerifiedHours(row);
        const openStatus = hoursVerified ? openNowStatus(row.hours_json, row.hours_display, now) : 'unknown';
        if (openNow && openStatus !== 'open') continue;
        const photo = mapSafeVenuePhoto(row);
        out.venues.push({
          kind: 'venue', id: row.id, slug: row.slug, name: row.name, type: row.type || row.category || null,
          category: categoryOf(row.type, row.category), cuisine: row.cuisine || null, neighborhood: row.neighborhood || null,
          neighborhood_slug: row.neighborhood_slug || null,
          lat, lng, open_now_status: openStatus, hours_verified: hoursVerified,
          thumbnail_url: photo.url || null, photo_credit: photo.credit || null,
          // Stored venues.rating is an unsourced import (random seed or an uncited
          // hand entry). Member rankings live in venue_rankings and are not this column.
          rating: null,
          url: row.slug ? '/venues/' + encodeURIComponent(row.slug) : '/explore?venue=' + encodeURIComponent(row.id),
        });
      }
    }

    if (kinds.has('event') && !openNow && !(category && category !== 'all')) {
      const values = [];
      const bind = v => { values.push(v); return '$' + values.length; };
      const where = [PUBLIC_EVENT(), EVENT_STILL_LISTED_SQL];
      if (date) where.push(`e.date = ${bind(date)}::date`);
      else if (when === 'tonight' || when === 'today') where.push(`e.date = ${EVENT_TODAY_SQL}`);
      else if (when === 'weekend') {
        const dow = `EXTRACT(ISODOW FROM ${EVENT_TODAY_SQL})::integer`;
        where.push(`e.date BETWEEN (${EVENT_TODAY_SQL} + GREATEST(5 - ${dow}, 0)) AND (${EVENT_TODAY_SQL} + (7 - ${dow}))`);
      }
      if (neighborhood) {
        if (!expanded.recognized) where.push('FALSE');
        else {
          const slugs = bind(expanded.slugs);
          const names = bind(expanded.names);
          where.push(`(COALESCE(e.neighborhood_slug, v.neighborhood_slug) = ANY(${slugs}::text[]) OR (e.neighborhood_slug IS NULL AND v.neighborhood_slug IS NULL AND lower(btrim(COALESCE(CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END,''))) = ANY(${names}::text[])))`);
        }
      }
      if (q) {
        const parsed = parseQuery(q);
        if (!wantsEvents(parsed)) where.push('FALSE');
        else {
          const recall = eventRecall(parsed, bind, { vector: (await searchIndexed(pool)).event });
          const windowSql = eventWindowSQL(parsed);
          if (recall.sql) where.push(recall.sql);
          else if (recall.neighborhoodSql) where.push(recall.neighborhoodSql);
          else if (!windowSql) where.push('FALSE');
          if (windowSql) where.push(windowSql);
          const musicSql = eventMusicSQL(parsed);
          if (musicSql) where.push(musicSql);
        }
      }
      const r = await pool.query(`SELECT ${MAP_EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
        WHERE ${where.join(' AND ')} ORDER BY e.date, e.start_time NULLS LAST, e.id LIMIT 3000`, values);
      // Map thumbnails follow the map rule (no Google photos): credited, then Mapillary, else the branded tile.
      const mapPhoto = new Map(r.rows.map(row => [row.id, eventVenuePhoto(row.venue_photo_row, {allowGoogle: false})]));
      const cards = groupEventSlots(r.rows.map(publicEvent));
      out.events_without_coords = 0;
      for (const card of cards) {
        const lat = coord(card.lat), lng = coord(card.lng);
        if (!validCoordPair(lat, lng)) { out.events_without_coords++; continue; }
        if (!inBox(lat, lng, box)) continue;
        const evPhoto = mapPhoto.get(card.id) || null;
        const evPub = evPhoto ? publicEventPhoto(evPhoto) : null;
        out.events.push({
          kind: 'event', id: card.id, title: card.title, category: card.category || null, date: card.date,
          start_time: card.start_time || null, venue_name: card.venue_name || null, venue_slug: card.venue_slug || null,
          venue_neighborhood: card.venue_neighborhood || null, lat, lng, location_source: card.location_source || null,
          grouped: card.grouped, slot_count: card.slot_count,
          slots: card.slots.map(s => ({ id: s.id, start_time: s.start_time, event_url: s.event_url })),
          event_url: card.event_url || null, url: '/events/' + card.id,
          thumbnail_url: (evPhoto && evPhoto.url) || null, photo_credit: evPub ? evPub.credit : null,
          tile_kind: card.tile_kind || null,
        });
      }
    }
    out.counts_by_category = { dining: 0, cafes: 0, bars: 0, nightlife: 0, other: 0, venues: out.venues.length, events: out.events.length };
    for (const venue of out.venues) out.counts_by_category[venue.category] = (out.counts_by_category[venue.category] || 0) + 1;
    out.directory_venue_count = out.venues.length;
    out.total = out.venues.length + out.events.length;
    if (resolved) {
      const record = bySlug(resolved.slug);
      if (record) { out.center = record.center; out.neighborhood_bbox = record.bbox; }
    }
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
module.exports.hasVerifiedHours = hasVerifiedHours;
module.exports.mapSafeVenuePhoto = mapSafeVenuePhoto;
module.exports.validCoordPair = validCoordPair;
