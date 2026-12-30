const express = require('express');
const pool = require('../config/database');
const { fts, profileText } = require('../services/venue-search-sql');
const { understandMessage } = require('../services/concierge-query-understanding');
const {visibleDiscoveryHotSQL, discoverySchema} = require('../services/venue-duplicate-discovery');
const {availableVenueSQL, publicVenue, photoCreditSQL} = require('../services/venue-helpers');
const CARD_CREDIT_SLOT = 'NULL::jsonb AS photo_credit';
const {isOpenAt, openNowStatus} = require('../services/opening-hours');
const { optionalAuth } = require('../middleware/auth');
const { loadOwnerContent } = require('../services/venue-owner-content');

const router = express.Router();

/**
 * ------------------------------------------------------------------
 * Payload tiers (performance optimisation pass 2026-05-08)
 * ------------------------------------------------------------------
 *  - CARD_COLUMNS     ~400 B/venue  — list/grid views
 *  - MAP_COLUMNS      ~120 B/venue  — map markers (bounded queries)
 *  - DETAIL_COLUMNS   ~2 KB/venue   — venue-details page only
 *
 * The legacy /api/venues route returns CARD tier by default; passing
 * ?view=detail keeps backwards compatibility for pages that still read
 * the full object.
 * ------------------------------------------------------------------
 */

// Thumbnail (single best photo) — derived from google_photo_names[0] when present,
// else a non-stock image_url, else null so the client falls back to category SVG.
const THUMB_EXPR = `
  CASE
    WHEN v.google_photo_names IS NOT NULL
         AND jsonb_array_length(v.google_photo_names) > 0
      THEN '/api/photo?name=' ||
           (v.google_photo_names->>0)
           || '&w=600'
    WHEN v.photo_source = 'google_live' AND v.google_place_id ~ '^[A-Za-z0-9_-]{10,255}$' THEN '/api/photo?name=places/' || v.google_place_id || '/photos/latest&w=600'
    WHEN v.image_url IS NOT NULL
         AND v.image_url NOT LIKE '%unsplash.com%'
         AND v.image_url NOT LIKE '%pexels.com%'
      THEN v.image_url
    ELSE NULL
  END AS thumbnail_url
`;

// Card payload — ONLY fields needed to render a list/grid card
const CARD_COLUMNS = `
  v.id, v.slug, v.name,
  v.type, v.category, v.cuisine,
  v.neighborhood,
  v.price_level, v.price_label,
  v.rating, v.review_count,
  v.lat, v.lng,
  -- Phase 7A: hours_json is at 0% coverage in production, so is_open_now from the
  -- DB is unreliable (it was randomly seeded by merge_venues.js). Force NULL until
  -- real hours data is ingested system-wide. This guarantees the FE never shows an
  -- Open Now pill backed by random data, even by accident.
  CASE
    WHEN v.hours_json IS NOT NULL AND v.hours_json::text NOT IN ('null','{}','[]','""')
      THEN v.is_open_now
    ELSE NULL
  END AS is_open_now,
  v.has_real_photo,
  v.trending, v.featured, v.spotlight,
  v.reservation_url, v.reservation_live, v.reservation_provider,
  v.website, v.hours_display, v.hours_json,
  ${THUMB_EXPR},
  NULL::jsonb AS photo_credit
`;

// Map-marker payload — bare minimum for clustering + popup
const MAP_COLUMNS = `
  v.id, v.slug, v.name,
  v.type, v.category,
  v.lat, v.lng,
  v.rating, v.buzz_score
`;

// Full venue detail (used only by /api/venues/:id and ?view=detail)
const DETAIL_COLUMNS = `
  v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.genre,
  v.address, v.neighborhood, v.city, v.state, v.zip_code,
  v.lat, v.lng, v.description, v.short_desc, v.phone, v.website, v.email,
  v.price_level, v.price_label, v.hours_json, v.hours_display,
  CASE
    WHEN v.hours_json IS NOT NULL AND v.hours_json::text NOT IN ('null','{}','[]','""')
      THEN v.is_open_now
    ELSE NULL
  END AS is_open_now,
  v.image_url, v.image_urls, v.cover_image_url,
  v.rating, v.review_count, v.buzz_score, v.going_count, v.friends_going,
  v.cover_charge, v.dress_code, v.tags, v.badges, v.features,
  v.vibe, v.vibe_tags, v.highlight, v.why_hot, v.pair_with,
  v.spotlight, v.trending, v.featured, v.time_slot,
  v.is_active, v.is_claimed,
  v.reservation_url, v.opentable_url, v.resy_url, v.yelp_url,
  v.google_maps_url, v.place_id, v.source,
  to_jsonb(v)->'field_provenance' AS field_provenance,
  v.google_place_id, v.google_photo_names, v.has_real_photo, v.photo_source,
  to_jsonb(v)->'photo_credit' AS photo_credit,
  v.website_live, v.reservation_live, v.reservation_provider,
  v.business_status, v.needs_manual_review, v.review_reasons, v.data_quality_score,
  v.enriched_at,
  v.created_at, v.updated_at,
  ${THUMB_EXPR}
`;

function pageLimit(value, fallback, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}
function pageOffset(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.min(n, 100000);
}

function columnsForView(view) {
  if (view === 'detail') return DETAIL_COLUMNS;
  if (view === 'map')    return MAP_COLUMNS;
  return CARD_COLUMNS;
}

// ------------------------------------------------------------------
// Filters
// ------------------------------------------------------------------
function buildVenueFilters(query, schema) {
  const conditions = [];
  const values = [];
  let idx = 1;

  if (query.type && query.type !== 'all') {
    conditions.push(`v.type = $${idx++}`);
    values.push(query.type);
  }
  if (query.cuisine && query.cuisine !== 'all') {
    conditions.push(`lower(COALESCE(v.cuisine,'')) ILIKE $${idx++}`);
    values.push(`%${String(query.cuisine).toLowerCase()}%`);
  }
  if (query.neighborhood && query.neighborhood !== 'all') {
    conditions.push(`lower(COALESCE(v.neighborhood,'')) ILIKE $${idx++}`);
    values.push(`%${String(query.neighborhood).toLowerCase()}%`);
  }
  if (query.price_level) {
    conditions.push(`v.price_level = $${idx++}`);
    values.push(parseInt(query.price_level));
  }
  if (query.vibe) {
    conditions.push(`lower(COALESCE(v.vibe,'')) ILIKE $${idx++}`);
    values.push(`%${String(query.vibe).toLowerCase()}%`);
  }
  if (query.time_slot && query.time_slot !== 'all') {
    conditions.push(`v.time_slot = $${idx++}`);
    values.push(query.time_slot);
  }
  if (query.q || query.search) {
    const term = String(query.q || query.search);
    const plan = understandMessage(term);
    const adjectives = new Set(['trendy','hip','stylish','chic','buzzy','cozy','intimate','quiet','lively','rowdy','upscale','fancy','romantic','chill','casual','relaxed']);
    const tokens = term.toLowerCase().split(/\s+/).map(token => token.replace(/^[^a-z0-9%]+|[^a-z0-9%]+$/g, '')).filter(token => token && token !== '_' && !adjectives.has(token) && !['in','near','the','and','a','an','of','with','for','me','to'].includes(token));
    for (const cuisine of plan.cuisines) if (!tokens.includes(cuisine)) tokens.push(cuisine);
    for (const word of tokens) {
      const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(`(${fts('v')} @@ plainto_tsquery('simple', $${idx}) OR lower(v.name) ILIKE $${idx + 1} OR lower(COALESCE(v.cuisine,'')) ILIKE $${idx + 1} OR lower(COALESCE(v.neighborhood,'')) ILIKE $${idx + 1} OR lower(COALESCE(v.category,'')) ILIKE $${idx + 1} OR lower(COALESCE(v.description,'')) ILIKE $${idx + 1} OR ${profileText('v')} ILIKE $${idx + 1})`);
      values.push(word, like);
      idx += 2;
    }
  }

  // Geospatial bounding box for map views: "sw_lat,sw_lng,ne_lat,ne_lng"
  const bbox = query.bbox;
  if (bbox) {
    const parts = String(bbox).split(',').map(parseFloat);
    if (parts.length === 4 && parts.every(n => Number.isFinite(n))) {
      conditions.push(`v.lat BETWEEN $${idx} AND $${idx + 1}`);
      values.push(parts[0], parts[2]); idx += 2;
      conditions.push(`v.lng BETWEEN $${idx} AND $${idx + 1}`);
      values.push(parts[1], parts[3]); idx += 2;
    }
  }

  conditions.push(availableVenueSQL('v'), visibleDiscoveryHotSQL('v', schema));
  return {
    where: conditions.length ? 'WHERE ' + conditions.join(' AND ') : `WHERE ${availableVenueSQL('v')}`,
    values
  };
}

async function prepareFilters(query) {
  const schema = await discoverySchema(pool);
  const built = buildVenueFilters(query, schema);
  built.schema = schema;
  if (query.open_now !== '1' && query.open_now !== 'true') return built;
  const at = query.at ? new Date(query.at) : new Date();
  if (query.at && !Number.isFinite(at.getTime())) return {error: 'Invalid open-now time'};
  const found = await pool.query(`SELECT v.id, v.hours_json, v.hours_display FROM venues v ${built.where}`, built.values);
  const ids = found.rows.filter(row => isOpenAt(row.hours_json, row.hours_display, at) === true).map(row => row.id);
  return {schema, where: `${built.where} AND v.id = ANY($${built.values.length + 1}::uuid[])`, values: [...built.values, ids]};
}

function presentVenue(row, detail) {
  if (!row || typeof row !== 'object') return row;
  const venue = publicVenue(row);
  venue.open_now_status = openNowStatus(row.hours_json, row.hours_display, new Date());
  venue.is_open_now = null;
  if (!detail) delete venue.hours_json;
  return venue;
}

function sendCached(res, seconds = 60) {
  res.setHeader('Cache-Control', `public, max-age=${seconds}, s-maxage=${seconds}, stale-while-revalidate=30`);
}

// ------------------------------------------------------------------
// Routes (ordered — specific routes BEFORE /:id)
// ------------------------------------------------------------------

router.get('/', optionalAuth, async (req, res) => {
  try {
    const built = await prepareFilters(req.query);
    if (built.error) return res.status(400).json({error: built.error});
    const { where, values } = built;
    const view = req.query.view === 'detail' ? 'detail' : 'card';
    const creditSchema = built && built.schema && built.schema.photo_credit ? built.schema : null;
    const columns = view === 'detail'
      ? (creditSchema ? DETAIL_COLUMNS.replace("to_jsonb(v)->'photo_credit' AS photo_credit", photoCreditSQL('v', creditSchema)) : DETAIL_COLUMNS)
      : CARD_COLUMNS.replace(CARD_CREDIT_SLOT, photoCreditSQL('v', creditSchema));
    const limit = pageLimit(req.query.limit, 30, 100);
    const offset = pageOffset(req.query.offset);

    // Snapshot values for count query BEFORE pushing pagination params
    const countValues = [...values];
    const rowValues  = [...values, limit, offset];
    const pIdx = rowValues.length;

    const [countQ, result] = await Promise.all([
      pool.query(`SELECT COUNT(*) FROM venues v ${where}`, countValues),
      pool.query(
        `SELECT ${columns} FROM venues v ${where} ORDER BY v.rating DESC NULLS LAST, v.buzz_score DESC NULLS LAST, v.id LIMIT $${pIdx - 1} OFFSET $${pIdx}`,
        rowValues
      ),
    ]);
    const total = parseInt(countQ.rows[0].count);

    sendCached(res, 60);
    res.json({ venues: result.rows.map(row => presentVenue(row, view === 'detail')), total, limit, offset, view });
  } catch (err) {
    console.error('Venues list error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/map', optionalAuth, async (req, res) => {
  try {
    const built = await prepareFilters(req.query);
    if (built.error) return res.status(400).json({error: built.error});
    const { where, values } = built;
    const limit = pageLimit(req.query.limit, 500, 1000);
    values.push(limit);
    const result = await pool.query(
      `SELECT ${MAP_COLUMNS} FROM venues v ${where} AND v.lat IS NOT NULL AND v.lng IS NOT NULL ORDER BY v.buzz_score DESC NULLS LAST, v.id LIMIT $${values.length}`,
      values
    );
    sendCached(res, 120);
    res.json({ venues: result.rows.map(row => presentVenue(row, false)), total: result.rows.length });
  } catch (err) {
    console.error('Map error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/tonight', optionalAuth, async (req, res) => {
  try {
    const built = await prepareFilters(req.query);
    if (built.error) return res.status(400).json({error: built.error});
    const { where, values } = built;
    const limit = pageLimit(req.query.limit, 24, 60);
    values.push(limit);
    const result = await pool.query(
      `SELECT ${CARD_COLUMNS} FROM venues v ${where} AND (v.trending = true OR v.featured = true OR v.spotlight = true OR v.buzz_score >= 50) ORDER BY v.buzz_score DESC NULLS LAST, v.rating DESC NULLS LAST, v.id LIMIT $${values.length}`,
      values
    );
    sendCached(res, 60);
    res.json({ venues: result.rows.map(row => presentVenue(row, false)), total: result.rows.length });
  } catch (err) {
    console.error('Tonight error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/explore', optionalAuth, async (req, res) => {
  try {
    const built = await prepareFilters(req.query);
    if (built.error) return res.status(400).json({error: built.error});
    const { where, values } = built;
    const limit = pageLimit(req.query.limit, 30, 100);
    const offset = pageOffset(req.query.offset);
    values.push(limit, offset);
    const result = await pool.query(
      `SELECT ${CARD_COLUMNS} FROM venues v ${where} ORDER BY v.rating DESC NULLS LAST, v.review_count DESC NULLS LAST, v.id LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );
    sendCached(res, 60);
    res.json({ venues: result.rows.map(row => presentVenue(row, false)), total: result.rows.length, limit, offset });
  } catch (err) {
    console.error('Explore error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/nightlife', optionalAuth, async (req, res) => {
  try {
    const baseFilters = await prepareFilters(req.query);
    if (baseFilters.error) return res.status(400).json({error: baseFilters.error});
    const nightlifeTypes = ['bar', 'nightclub', 'lounge', 'cocktail_bar', 'brewery', 'beer_hall', 'dive_bar', 'rooftop_bar'];
    const typePlaceholders = nightlifeTypes.map((_, i) => `$${baseFilters.values.length + i + 1}`).join(',');
    const where = baseFilters.where + ` AND v.type IN (${typePlaceholders})`;
    const values = [...baseFilters.values, ...nightlifeTypes];
    const limit = pageLimit(req.query.limit, 30, 100);
    const offset = pageOffset(req.query.offset);
    values.push(limit, offset);
    const result = await pool.query(
      `SELECT ${CARD_COLUMNS} FROM venues v ${where} ORDER BY v.buzz_score DESC NULLS LAST, v.rating DESC NULLS LAST, v.id LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );
    sendCached(res, 60);
    res.json({ venues: result.rows.map(row => presentVenue(row, false)), total: result.rows.length, limit, offset });
  } catch (err) {
    console.error('Nightlife error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/featured', optionalAuth, async (req, res) => {
  try {
    const schema = await discoverySchema(pool);
    const limit = pageLimit(req.query.limit, 12, 30);
    const result = await pool.query(
      `SELECT ${CARD_COLUMNS} FROM venues v WHERE ${availableVenueSQL('v')} AND ${visibleDiscoveryHotSQL('v', schema)} AND (v.featured = true OR v.trending = true OR v.spotlight = true) ORDER BY v.rating DESC NULLS LAST, v.id LIMIT $1`,
      [limit]
    );
    sendCached(res, 120);
    res.json({ venues: result.rows.map(row => presentVenue(row, false)), total: result.rows.length });
  } catch (err) {
    console.error('Featured error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/search', optionalAuth, async (req, res) => {
  try {
    const built = await prepareFilters(req.query);
    if (built.error) return res.status(400).json({error: built.error});
    const { where, values } = built;
    const limit = pageLimit(req.query.limit, 30, 100);
    values.push(limit);
    const result = await pool.query(
      `SELECT ${CARD_COLUMNS} FROM venues v ${where} ORDER BY v.rating DESC NULLS LAST, v.id LIMIT $${values.length}`,
      values
    );
    sendCached(res, 30);
    res.json({ venues: result.rows.map(row => presentVenue(row, false)), total: result.rows.length });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/slug/:slug', optionalAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${DETAIL_COLUMNS} FROM venues v WHERE v.slug = $1 AND ${availableVenueSQL('v')} LIMIT 1`,
      [req.params.slug]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Venue not found' });
    const row = result.rows[0];
    const ownerContent = await loadOwnerContent(pool, row.id, row.is_claimed);
    sendCached(res, 300);
    res.json({ ...presentVenue(row, true), ...ownerContent });
  } catch (err) {
    console.error('Venue slug error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const idOrSlug = req.params.id;
    // Accept UUID or slug — frontend passes slugs, admin may pass UUIDs
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
    const whereClause = isUuid ? 'v.id = $1' : 'v.slug = $1';
    const result = await pool.query(
      `SELECT ${DETAIL_COLUMNS} FROM venues v WHERE ${whereClause} AND ${availableVenueSQL('v')} LIMIT 1`,
      [idOrSlug]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Venue not found' });
    const row = result.rows[0];
    const ownerContent = await loadOwnerContent(pool, row.id, row.is_claimed);
    sendCached(res, 300);
    res.json({ ...presentVenue(row, true), ...ownerContent });
  } catch (err) {
    console.error('Venue detail error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/venues/:id/activity — Phase 9A: real social activity at a venue
// Returns recent check-ins + posts + reviews tied to this venue (real users only).
// If caller is authenticated, flags which actors are their friends.
router.get('/:id/activity', optionalAuth, async (req, res) => {
  try {
    const idOrSlug = req.params.id;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
    const vR = await pool.query(
      `SELECT id FROM venues WHERE ${isUuid ? 'id' : 'slug'} = $1 AND ${availableVenueSQL('')} LIMIT 1`,
      [idOrSlug]
    );
    if (!vR.rows[0]) return res.status(404).json({ error: 'Venue not found' });
    const venueId = vR.rows[0].id;
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);
    const me = req.user && req.user.id;

    const ci = await pool.query(
      `SELECT c.id, 'checkin' AS kind, c.note AS body, c.created_at,
              u.id AS user_id, u.username, u.display_name, u.avatar_url
         FROM checkins c JOIN users u ON u.id = c.user_id
        WHERE c.venue_id = $1
        ORDER BY c.created_at DESC LIMIT $2`,
      [venueId, limit]
    );
    const po = await pool.query(
      `SELECT p.id, 'post' AS kind, p.body, p.created_at,
              u.id AS user_id, u.username, u.display_name, u.avatar_url
         FROM posts p JOIN users u ON u.id = p.user_id
        WHERE p.venue_id = $1 AND p.is_public = true
        ORDER BY p.created_at DESC LIMIT $2`,
      [venueId, limit]
    );

    let friendIds = new Set();
    if (me) {
      const fr = await pool.query(
        `SELECT CASE WHEN user_a_id=$1 THEN user_b_id ELSE user_a_id END AS fid
           FROM friendships WHERE status='accepted' AND (user_a_id=$1 OR user_b_id=$1)`,
        [me]
      );
      friendIds = new Set(fr.rows.map(r => r.fid));
    }

    const items = [...ci.rows, ...po.rows]
      .map(x => ({ ...x, is_friend: friendIds.has(x.user_id) }))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, limit);

    const friendsHere = items.filter(x => x.is_friend);
    res.json({ venue_id: venueId, items, friends_active: friendsHere.length, total: items.length });
  } catch (err) {
    console.error('[venues] activity error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;