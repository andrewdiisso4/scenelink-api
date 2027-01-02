'use strict';

const express = require('express');
const pool = require('../config/database');
const H = require('../launch/shared');
const keys = require('../services/developer-keys');
const {availableVenueSQL, publicVenue, displayableImageUrl} = require('../services/venue-helpers');
const {PUBLIC_EVENT, publicEvent} = require('../launch/events');
const neighborhoods = require('../services/neighborhoods');

const router = express.Router();

function apiError(res, status, code, message, extra) {
  return res.status(status).json({error: {code, message, ...extra}});
}

function publicPhotoUrl(value) {
  const url = displayableImageUrl(value);
  if (!url || String(url).startsWith('/api/photo')) return null;
  return url;
}

function catalogVenue(row, detail) {
  const venue = publicVenue(row);
  const image = publicPhotoUrl(venue.cover_image_url) || publicPhotoUrl(venue.image_url) || publicPhotoUrl(venue.thumbnail_url);
  const out = {
    id: venue.id,
    slug: venue.slug,
    name: venue.name,
    type: venue.type || venue.category || null,
    category: venue.category || venue.type || null,
    cuisine: venue.cuisine || null,
    neighborhood: venue.neighborhood || null,
    city: venue.city || null,
    address: detail ? venue.address || null : undefined,
    lat: venue.lat == null ? null : Number(venue.lat),
    lng: venue.lng == null ? null : Number(venue.lng),
    price_level: venue.price_level,
    website: venue.website || null,
    hours_display: venue.hours_display || null,
    image_url: image,
    url: venue.slug ? `/venues/${venue.slug}` : null,
  };
  if (detail) {
    out.description = venue.description || null;
    out.phone = venue.phone || null;
    out.reservation_url = venue.reservation_url || null;
    out.opentable_url = venue.opentable_url || null;
    out.resy_url = venue.resy_url || null;
  }
  Object.keys(out).forEach(key => { if (out[key] === undefined) delete out[key]; });
  return out;
}

function catalogEvent(row) {
  const event = publicEvent(row);
  return {
    id: event.id,
    title: event.title,
    description: event.description || null,
    category: event.category || null,
    venue_id: event.venue_id || null,
    venue_name: event.venue_name || null,
    venue_slug: event.venue_slug || null,
    neighborhood: event.venue_neighborhood || event.neighborhood || null,
    date: event.date,
    start_time: event.start_time || null,
    end_time: event.end_time || null,
    price: event.price || null,
    event_url: event.event_url || null,
    image_url: event.image_url && !String(event.image_url).startsWith('/api/photo') ? event.image_url : null,
    url: `/events/${event.id}`,
  };
}

async function requireApiKey(req, res, next) {
  res.setHeader('Cache-Control', 'public, max-age=30');
  const raw = keys.extractKey(req);
  if (!raw) return apiError(res, 401, 'missing_api_key', 'Send an API key in the X-Api-Key header.');
  try {
    const key = await keys.authenticateKey(pool, raw);
    if (!key) return apiError(res, 401, 'invalid_api_key', 'This API key is invalid or revoked.');
    const limit = keys.rateLimit(key.id);
    res.setHeader('RateLimit-Limit', String(limit.limit));
    res.setHeader('RateLimit-Remaining', String(limit.remaining));
    res.setHeader('RateLimit-Reset', String(limit.reset));
    res.setHeader('X-RateLimit-Limit', String(limit.limit));
    res.setHeader('X-RateLimit-Remaining', String(limit.remaining));
    res.setHeader('X-RateLimit-Reset', String(limit.reset));
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter));
      return apiError(res, 429, 'rate_limited', 'API key rate limit exceeded. Retry after the window resets.');
    }
    req.apiKey = key;
    return next();
  } catch (_) {
    return apiError(res, 503, 'unavailable', 'The public API is temporarily unavailable.');
  }
}

router.use(requireApiKey);

router.get('/', (req, res) => {
  res.json({
    name: 'SceneLink Public API',
    version: 'v1',
    docs: 'https://scenelink.app/developers',
    endpoints: [
      'GET /api/v1/public/venues',
      'GET /api/v1/public/venues/:id',
      'GET /api/v1/public/events',
      'GET /api/v1/public/events/:id',
      'GET /api/v1/public/areas',
      'GET /api/v1/public/categories',
    ],
  });
});

router.get('/venues', H.wrap(async (req, res) => {
  const limit = H.integer(req.query.limit, 20, 1, 50, 'limit');
  const cursor = req.query.cursor ? H.id(req.query.cursor, 'cursor') : null;
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const where = [
    availableVenueSQL('v'),
    `(to_jsonb(v)->>'hidden_at') IS NULL`,
  ];
  if (req.query.q) {
    const q = H.text(req.query.q, 'q', 80, {required: true});
    where.push(`(v.name ILIKE ${add('%' + H.like(q) + '%')} ESCAPE '\\' OR v.neighborhood ILIKE $${values.length} ESCAPE '\\')`);
  }
  if (req.query.neighborhood) where.push(`lower(v.neighborhood)=lower(${add(H.text(req.query.neighborhood, 'neighborhood', 100, {required: true}))})`);
  if (req.query.category) where.push(`lower(COALESCE(v.type, v.category, ''))=lower(${add(H.text(req.query.category, 'category', 50, {required: true}))})`);
  if (cursor) where.push(`v.id > ${add(cursor)}::uuid`);
  const rows = await pool.query(
    `SELECT v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.neighborhood, v.city,
            v.lat, v.lng, v.price_level, v.price_label, v.website, v.hours_display,
            v.image_url, v.cover_image_url, v.field_provenance
       FROM venues v
      WHERE ${where.join(' AND ')}
      ORDER BY v.id ASC
      LIMIT ${add(limit + 1)}`,
    values
  );
  const page = rows.rows.slice(0, limit);
  res.json({
    data: page.map(row => catalogVenue(row, false)),
    next_cursor: rows.rows.length > limit ? page[page.length - 1].id : null,
  });
}));

router.get('/venues/:id', H.wrap(async (req, res) => {
  const id = H.id(req.params.id, 'venue');
  const found = await pool.query(
    `SELECT v.* FROM venues v
      WHERE v.id=$1 AND ${availableVenueSQL('v')} AND (to_jsonb(v)->>'hidden_at') IS NULL`,
    [id]
  );
  if (!found.rows.length) return apiError(res, 404, 'not_found', 'Venue not found.');
  res.json({data: catalogVenue(found.rows[0], true)});
}));

router.get('/events', H.wrap(async (req, res) => {
  const limit = H.integer(req.query.limit, 20, 1, 50, 'limit');
  const cursor = req.query.cursor ? H.id(req.query.cursor, 'cursor') : null;
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const where = [PUBLIC_EVENT(), `e.date >= CURRENT_DATE`];
  if (req.query.venue_id) where.push(`e.venue_id=${add(H.id(req.query.venue_id, 'venue_id'))}::uuid`);
  if (req.query.category) where.push(`e.category ILIKE ${add('%' + H.like(H.text(req.query.category, 'category', 80, {required: true})) + '%')}`);
  if (cursor) where.push(`e.id > ${add(cursor)}::uuid`);
  const rows = await pool.query(
    `SELECT e.id, e.title, e.description, e.category, e.venue_id, e.venue_name, e.venue_slug,
            e.venue_neighborhood, e.image_url, to_char(e.date,'YYYY-MM-DD') AS date,
            e.start_time, e.end_time, e.price, e.event_url, e.source, e.source_url,
            e.source_review_status, e.source_reviewed_at, v.lat AS venue_lat, v.lng AS venue_lng,
            v.lat, v.lng, NULL::jsonb AS venue_photo_row
       FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE ${where.join(' AND ')}
      ORDER BY e.id ASC
      LIMIT ${add(limit + 1)}`,
    values
  );
  const page = rows.rows.slice(0, limit);
  res.json({
    data: page.map(catalogEvent),
    next_cursor: rows.rows.length > limit ? page[page.length - 1].id : null,
  });
}));

router.get('/events/:id', H.wrap(async (req, res) => {
  const id = H.id(req.params.id, 'event');
  const found = await pool.query(
    `SELECT e.id, e.title, e.description, e.category, e.venue_id, e.venue_name, e.venue_slug,
            e.venue_neighborhood, e.image_url, to_char(e.date,'YYYY-MM-DD') AS date,
            e.start_time, e.end_time, e.price, e.event_url, e.source, e.source_url,
            e.source_review_status, e.source_reviewed_at, v.lat, v.lng, NULL::jsonb AS venue_photo_row
       FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE e.id=$1 AND ${PUBLIC_EVENT()}`,
    [id]
  );
  if (!found.rows.length) return apiError(res, 404, 'not_found', 'Event not found.');
  res.json({data: catalogEvent(found.rows[0])});
}));

router.get('/areas', (req, res) => {
  const areas = neighborhoods.list().map(area => ({
    slug: area.slug,
    name: area.name,
    city: area.city || null,
    region: neighborhoods.regionFor(area.slug),
  }));
  res.json({data: areas});
});

router.get('/categories', H.wrap(async (req, res) => {
  const rows = await pool.query(
    `SELECT DISTINCT lower(COALESCE(NULLIF(v.type,''), v.category, 'venue')) AS id
       FROM venues v
      WHERE ${availableVenueSQL('v')} AND (to_jsonb(v)->>'hidden_at') IS NULL
      ORDER BY 1`
  );
  res.json({
    data: rows.rows.map(row => ({id: row.id, name: row.id.replace(/_/g, ' ')})),
  });
}));

router.use((req, res) => apiError(res, 404, 'not_found', 'Unknown public API endpoint.'));

router.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof H.HttpError ? err.status : 500;
  const code = status === 400 ? 'invalid_request' : status === 404 ? 'not_found' : 'unavailable';
  return apiError(res, status, code, status >= 500 ? 'The public API is temporarily unavailable.' : err.message);
});

module.exports = router;
