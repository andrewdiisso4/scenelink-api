'use strict';
/**
 * GET /api/neighborhoods
 * GET /api/neighborhoods/resolve?lat=&lng=  or  ?q=
 * GET /api/neighborhoods/:slug
 * GET /api/neighborhoods/:slug/venues
 * Counts use the same neighborhood predicate as /api/venues and /api/map/points.
 * Unknown slugs return a friendly payload, not a 404.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const pool = require('../config/database');
const {publicVenue, publicPhoto, licensedPhotoIds, availableVenueSQL} = require('../services/venue-helpers');
const {visibleDiscoveryVenueSQL, visibleDiscoveryHotSQL, discoverySchema} = require('../services/venue-duplicate-discovery');
const {uniqueDiscoveryVenueSQL} = require('../services/venue-discovery-dedupe');
const {isOpenAt} = require('../services/opening-hours');
const {PUBLIC_EVENT} = require('../launch/events');
const {EVENT_TODAY_SQL, EVENT_STILL_LISTED_SQL} = require('../services/event-calendar');
const N = require('../services/neighborhoods');

const router = express.Router();
const CACHE_MS = 5 * 60 * 1000;
const REFRESH_BACKOFF_MS = 5000;
const CATEGORY_GROUPS = {restaurant: N.DINING, cafe: N.CAFES, bar: N.BARS, nightlife: N.NIGHTLIFE};
const DIRECTORY_COLUMNS = [
  'vibe', 'vibe_tags', 'featured', 'image_url', 'cover_image_url', 'venue_image',
  'image_urls', 'google_photo_names', 'google_place_id', 'photo_source',
  'duplicate_of', 'duplicate_review', 'hidden_at',
];
// One rebuild at a time. After the first success, callers keep the last good copy while a refresh runs.
let directoryCache = {at: 0, value: null};
let directoryInflight = null;
let directoryGeneration = 0;
let directoryBuilds = 0;
let refreshNotBefore = 0;

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return [];
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}

const VENUE_IMAGE = /^\/images\/venues\/[a-z0-9][a-z0-9._-]{8,180}\.(?:jpe?g|webp|png)$/i;
function localVenuePhoto(url) {
  if (typeof url !== 'string' || !VENUE_IMAGE.test(url) || /placeholder/i.test(url)) return null;
  const root = path.resolve(__dirname, '../../web/frontend/images/venues');
  const file = path.resolve(root, path.basename(url));
  if (path.basename(url) !== url.slice('/images/venues/'.length)) return null;
  try {
    if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) return null;
  } catch (_) { return null; }
  return '/images/venues/' + path.basename(url);
}
const PREVIEW_LIMIT = 6;
function isGoogleUrl(url) {
  if (typeof url !== 'string') return false;
  if (/(?:^|\/)api\/photo(?:[?/]|$)/i.test(url)) return true;
  try {
    const host = new URL(url, 'https://scenelink.local').hostname.toLowerCase().replace(/\.$/, '');
    return ['googleapis.com', 'googleusercontent.com', 'gstatic.com'].some(domain => host === domain || host.endsWith('.' + domain));
  } catch (_) { return false; }
}
function isBlockedStock(url) {
  if (typeof url !== 'string' || /placeholder-/i.test(url)) return true;
  try {
    const host = new URL(url, 'https://scenelink.local').hostname.toLowerCase().replace(/\.$/, '');
    return ['unsplash.com', 'pexels.com'].some(domain => host === domain || host.endsWith('.' + domain));
  } catch (_) { return false; }
}
function photoWidth(url) {
  if (typeof url !== 'string') return 0;
  let best = 0;
  for (const re of [/(?:^|[?&,/])w[_=](\d{2,5})\b/gi, /[?&](?:width|maxWidthPx)=(\d{2,5})\b/gi]) {
    let match;
    while ((match = re.exec(url))) {
      const n = Number(match[1]);
      if (n > best && n <= 20000) best = n;
    }
  }
  return best;
}
function creditFor(photo, url) {
  if (!photo || !photo.licensed || photo.licensed.url !== url) return null;
  return {
    url,
    author: photo.licensed.author || null,
    license: photo.licensed.license || null,
    source: photo.licensed.source || null,
  };
}
function withoutGoogle(source) {
  return {
    ...source,
    thumbnail_url: isGoogleUrl(source.thumbnail_url) ? null : source.thumbnail_url,
    image_url: isGoogleUrl(source.image_url) ? null : source.image_url,
    cover_image_url: isGoogleUrl(source.cover_image_url) ? null : source.cover_image_url,
    venue_image: isGoogleUrl(source.venue_image) ? null : source.venue_image,
    image_urls: asList(source.image_urls).filter(url => !isGoogleUrl(url)),
    google_photo_names: [],
    photo_source: source.photo_source === 'google_live' ? null : source.photo_source,
  };
}
function photoFrom(row) {
  const source = {
    ...row,
    image_urls: asList(row.image_urls),
    google_photo_names: asList(row.google_photo_names),
    is_active: row.is_active !== false,
  };
  // Stored, owner, Cloudinary, and licensed files outrank the Google photo proxy.
  const storedPhoto = publicPhoto(withoutGoogle(source));
  const storedUrl = storedPhoto && storedPhoto.url && !isGoogleUrl(storedPhoto.url) ? storedPhoto.url : null;
  const local = storedUrl ? null : (
    localVenuePhoto(source.image_url) || localVenuePhoto(source.cover_image_url) || localVenuePhoto(source.venue_image)
  );
  const full = storedUrl || local ? null : publicPhoto(source);
  const url = storedUrl || local || (full && full.url) || null;
  if (!url || isBlockedStock(url)) return null;
  return {
    url,
    credit: creditFor(storedUrl ? storedPhoto : full, url),
    venue_name: row.name || null,
    venue_slug: row.slug || null,
    featured: row.featured === true || row.featured === 't' || row.featured === 'true',
    google: isGoogleUrl(url),
    width: photoWidth(url),
    id: String(row.id || ''),
  };
}

function topCategories(counts) {
  return [
    counts.restaurants ? {key: 'restaurant', label: 'Restaurants', count: counts.restaurants} : null,
    counts.bars ? {key: 'bar', label: 'Bars', count: counts.bars} : null,
    counts.cafes ? {key: 'cafe', label: 'Cafés', count: counts.cafes} : null,
    counts.nightlife ? {key: 'nightlife', label: 'Nightlife', count: counts.nightlife} : null,
  ].filter(Boolean);
}

function clearDirectoryCache() {
  directoryGeneration += 1;
  directoryCache = {at: 0, value: null};
  directoryInflight = null;
  directoryBuilds = 0;
  refreshNotBefore = 0;
}
function expireDirectoryCache() {
  if (directoryCache.value) directoryCache.at = 0;
  refreshNotBefore = 0;
}
function directoryBuildCount() { return directoryBuilds; }
function whenDirectoryIdle() {
  if (!directoryInflight) return Promise.resolve();
  return directoryInflight.then(() => {}, () => {});
}

function clamp(value, fallback, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function todayInBoston(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'}).format(now);
}

function directoryErrorCode(err) {
  return err && /^[A-Z0-9_]{1,40}$/.test(String(err.code || '')) ? err.code : 'directory_error';
}
function columnExpr(columns, name, cast) {
  return columns.has(name) ? `v.${name}` : `NULL::${cast}`;
}
function jsonbListGate(column) {
  return `CASE
      WHEN jsonb_typeof(v.${column}) = 'array' THEN jsonb_array_length(v.${column}) > 0
      WHEN jsonb_typeof(v.${column}) = 'string' THEN length(v.${column} #>> '{}') > 2
      ELSE false
    END`;
}
async function directoryColumns(db) {
  const result = await db.query(`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'venues' AND column_name = ANY($1::text[])
      AND table_schema NOT IN ('pg_catalog', 'information_schema')`, [DIRECTORY_COLUMNS]);
  const found = new Set();
  for (const row of result.rows || []) if (DIRECTORY_COLUMNS.includes(row.column_name)) found.add(row.column_name);
  return found;
}
function directoryWhere(columns) {
  const schema = {
    duplicate_of: columns.has('duplicate_of'),
    duplicate_review: columns.has('duplicate_review'),
    // Hidden (closed, unverifiable) venues stay out of neighborhood counts and the home total.
    hidden_at: columns.has('hidden_at'),
  };
  return `${availableVenueSQL('v')} AND ${visibleDiscoveryHotSQL('v', schema)}`;
}
function venueDirectorySQL(columns, where) {
  return `-- directory-venues
    SELECT v.id, v.neighborhood_slug, lower(btrim(COALESCE(v.neighborhood,''))) AS label,
      lower(COALESCE(NULLIF(v.type,''), v.category, '')) AS type,
      v.has_real_photo, v.hours_json, v.hours_display, NULLIF(btrim(COALESCE(v.cuisine,'')),'') AS cuisine,
      v.price_level, v.updated_at,
      ${columnExpr(columns, 'vibe', 'text')} AS vibe,
      ${columnExpr(columns, 'vibe_tags', 'jsonb')} AS vibe_tags
    FROM venues v
    WHERE ${where} AND (v.neighborhood_slug IS NOT NULL OR btrim(COALESCE(v.neighborhood,'')) <> '')`;
}
function photoDirectorySQL(columns, where, licensedIds) {
  const located = `(v.neighborhood_slug IS NOT NULL
      OR btrim(COALESCE(v.neighborhood,'')) <> ''
      OR (v.lat IS NOT NULL AND v.lng IS NOT NULL))`;
  const signals = [];
  if (columns.has('image_url')) signals.push(`NULLIF(btrim(v.image_url), '') IS NOT NULL`);
  if (columns.has('cover_image_url')) signals.push(`NULLIF(btrim(v.cover_image_url), '') IS NOT NULL`);
  if (columns.has('venue_image')) signals.push(`NULLIF(btrim(v.venue_image), '') IS NOT NULL`);
  if (columns.has('image_urls')) signals.push(jsonbListGate('image_urls'));
  if (columns.has('google_photo_names')) signals.push(jsonbListGate('google_photo_names'));
  if (columns.has('photo_source') && columns.has('google_place_id')) {
    signals.push(`(v.photo_source = 'google_live' AND NULLIF(btrim(v.google_place_id), '') IS NOT NULL)`);
  }
  const params = [];
  if (licensedIds.length) {
    params.push(licensedIds);
    signals.push(`v.id = ANY($${params.length}::uuid[])`);
  }
  const gate = signals.length ? ` AND (${signals.join(' OR ')})` : '';
  const featured = columns.has('featured') ? '(v.featured IS TRUE) AS featured' : 'FALSE AS featured';
  const sql = `-- directory-photos
    SELECT v.id, v.slug, v.name, v.address, v.city, v.lat, v.lng, v.is_active,
      v.neighborhood_slug, lower(btrim(COALESCE(v.neighborhood,''))) AS label,
      ${featured},
      ${columnExpr(columns, 'image_url', 'text')} AS image_url,
      ${columnExpr(columns, 'cover_image_url', 'text')} AS cover_image_url,
      ${columnExpr(columns, 'venue_image', 'text')} AS venue_image,
      ${columnExpr(columns, 'image_urls', 'jsonb')} AS image_urls,
      ${columnExpr(columns, 'google_photo_names', 'jsonb')} AS google_photo_names,
      ${columnExpr(columns, 'google_place_id', 'text')} AS google_place_id,
      ${columnExpr(columns, 'photo_source', 'text')} AS photo_source
    FROM venues v
    WHERE ${where} AND ${located}${gate}`;
  return {sql, params};
}
async function directoryEvents(db) {
  try {
    const result = await db.query(`-- directory-events
      SELECT COALESCE(e.neighborhood_slug, v.neighborhood_slug) AS neighborhood_slug,
        lower(btrim(COALESCE(CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END,''))) AS label,
        to_char(e.date,'YYYY-MM-DD') AS date,
        (e.date = ${EVENT_TODAY_SQL}) AS tonight,
        e.id, e.title, e.category, e.start_time, e.venue_id,
        CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END AS venue_name,
        e.attraction_key, e.event_class
      FROM events e LEFT JOIN venues v ON v.id = e.venue_id
      WHERE ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL}`);
    return result.rows.map(row => ({...row, tonight: row.tonight === true || row.tonight === 't'}));
  } catch (err) {
    if (!err || (err.code !== '42P01' && err.code !== '42703')) throw err;
    return [];
  }
}
async function buildDirectory(db) {
  const columns = await directoryColumns(db);
  const where = directoryWhere(columns);
  const photos = photoDirectorySQL(columns, where, licensedPhotoIds());
  const [venues, photoRows, events] = await Promise.all([
    db.query(venueDirectorySQL(columns, where)),
    db.query(photos.sql, photos.params),
    directoryEvents(db),
  ]);
  const now = new Date();
  const rows = venues.rows.map(row => ({
    ...row,
    open_now: isOpenAt(row.hours_json, row.hours_display, now) === true,
    has_real_photo: row.has_real_photo === true,
  }));
  return {rows, events, photoIndex: indexPhotos(photoRows.rows), loaded_at: now.toISOString()};
}
function startDirectoryBuild(db) {
  if (directoryInflight) return directoryInflight;
  const generation = directoryGeneration;
  directoryBuilds += 1;
  const run = buildDirectory(db).then(value => {
    if (generation === directoryGeneration) {
      directoryCache = {at: Date.now(), value};
      refreshNotBefore = 0;
    }
    return value;
  });
  directoryInflight = run;
  // finally() returns its own promise. Swallow that copy so a failed refresh is not an unhandled rejection.
  run.finally(() => {
    if (directoryInflight === run) directoryInflight = null;
  }).catch(() => {});
  run.catch(() => {
    if (generation === directoryGeneration && directoryCache.value) refreshNotBefore = Date.now() + REFRESH_BACKOFF_MS;
  });
  return run;
}
async function loadDirectory(db = pool) {
  if (directoryCache.value && Date.now() - directoryCache.at < CACHE_MS) return directoryCache.value;
  if (directoryCache.value) {
    if (!directoryInflight && Date.now() >= refreshNotBefore) {
      startDirectoryBuild(db).catch(err => {
        console.error('[neighborhoods] directory refresh failed:', directoryErrorCode(err));
      });
    }
    return directoryCache.value;
  }
  return startDirectoryBuild(db);
}
async function warmDirectory(db = pool) {
  const started = Date.now();
  try {
    await loadDirectory(db);
    console.log('✅ Neighborhood directory cached in ' + (Date.now() - started) + 'ms');
    return true;
  } catch (err) {
    console.error('[neighborhoods] directory cache warm failed:', directoryErrorCode(err));
    return false;
  }
}

function coordinatePair(row) {
  if (row.lat == null || row.lat === '' || row.lng == null || row.lng === '') return null;
  const lat = Number(row.lat), lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return {lat, lng};
}
function photoTargets(row, prepared) {
  const coords = coordinatePair(row);
  if (coords) {
    const hit = N.assignNeighborhood(coords.lat, coords.lng);
    if (!hit) return [];
    const slugs = [hit.slug];
    if (hit.parent_slug && hit.parent_slug !== hit.slug) slugs.push(hit.parent_slug);
    return slugs;
  }
  const slug = row.neighborhood_slug || null;
  const label = String(row.label || '').trim().toLowerCase();
  const targets = [];
  for (const area of prepared) {
    const owned = slug ? area.slugs.has(slug) : Boolean(label) && label !== 'boston' && area.labels.has(label);
    if (owned) targets.push(area.slug);
  }
  return targets;
}
function comparePhotos(a, b) {
  return Number(b.featured === true) - Number(a.featured === true)
    || Number(a.google === true) - Number(b.google === true)
    || (b.width - a.width)
    || String(a.venue_name || '').localeCompare(String(b.venue_name || ''))
    || String(a.id || '').localeCompare(String(b.id || ''));
}
function indexPhotos(photoRows) {
  const prepared = N.list().map(area => ({
    slug: area.slug,
    slugs: new Set(N.groupSlugs(area)),
    labels: N.legacyLabels(area),
  }));
  const buckets = new Map(prepared.map(area => [area.slug, []]));
  const ranked = [];
  for (const row of photoRows) {
    const photo = photoFrom(row);
    if (photo) ranked.push({row, photo});
  }
  ranked.sort((a, b) => comparePhotos(a.photo, b.photo));
  for (const item of ranked) {
    for (const slug of photoTargets(item.row, prepared)) {
      const list = buckets.get(slug);
      if (!list || list.length >= PREVIEW_LIMIT) continue;
      if (list.some(entry => entry.url === item.photo.url || (item.photo.venue_slug && entry.venue_slug === item.photo.venue_slug))) continue;
      list.push(item.photo);
    }
  }
  return buckets;
}

function countsFor(neighborhood, directory) {
  return N.attachCounts(neighborhood, directory.rows, directory.events);
}

function topValues(rows, key, minimum) {
  const counts = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n >= minimum).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

function vibeList(row) {
  const out = [];
  if (row.vibe) out.push(String(row.vibe).trim());
  const tags = row.vibe_tags;
  if (Array.isArray(tags)) out.push(...tags.map(tag => String(tag || '').trim()).filter(Boolean));
  return out;
}

function rowsFor(neighborhood, directory) {
  const slugs = new Set(N.groupSlugs(neighborhood));
  const labels = N.legacyLabels(neighborhood);
  return directory.rows.filter(row => {
    if (row.neighborhood_slug) return slugs.has(row.neighborhood_slug);
    const label = String(row.label || '');
    return label && label !== 'boston' && labels.has(label);
  });
}

function summary(neighborhood, directory, {detail = false} = {}) {
  const counts = countsFor(neighborhood, directory);
  const photos = (directory.photoIndex && directory.photoIndex.get(neighborhood.slug)) || [];
  const region = N.regionFor(neighborhood.slug);
  const hero = photos[0] || null;
  const body = N.publicShape(neighborhood, {
    counts,
    region: region.id,
    region_label: region.label,
    hero_photo_url: hero ? hero.url : null,
    hero_mode: hero ? 'photo' : 'map',
    silhouette: N.silhouette(neighborhood),
    preview_photos: photos.map(photo => ({
      url: photo.url,
      venue_name: photo.venue_name || null,
      venue_slug: photo.venue_slug || null,
    })),
    photo_credits: photos.map(photo => photo.credit).filter(Boolean),
    top_categories: topCategories(counts),
  });
  if (!detail) return body;
  const mine = rowsFor(neighborhood, directory);
  const cuisines = topValues(mine, 'cuisine', 3).slice(0, 8).map(([name, count]) => ({name, count}));
  const vibeCounts = new Map();
  for (const row of mine) for (const vibe of vibeList(row)) {
    const key = vibe.toLowerCase();
    if (!key) continue;
    vibeCounts.set(key, (vibeCounts.get(key) || 0) + 1);
  }
  const vibes = [...vibeCounts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({name, count}));
  const prices = [...new Set(mine.map(row => Number(row.price_level)).filter(n => Number.isInteger(n) && n >= 1 && n <= 4))].sort((a, b) => a - b);
  const updated = mine.map(row => row.updated_at).filter(Boolean).sort().at(-1) || null;
  const { groupEventSlots } = require('../services/event-grouping');
  const tonight = groupEventSlots(directory.events.filter(row => row.tonight && (
    (row.neighborhood_slug && N.groupSlugs(neighborhood).includes(row.neighborhood_slug))
    || (!row.neighborhood_slug && N.legacyLabels(neighborhood).has(String(row.label || '')))
  ))).slice(0, 6).map(row => ({
    id: row.id, title: row.title, category: row.category || null, date: row.date,
    start_time: row.start_time || null, venue_name: row.venue_name || null,
    grouped: !!row.grouped, slot_count: row.slot_count || 1,
  }));
  const geometry = neighborhood.polygons.length === 1
    ? {type: 'Polygon', coordinates: neighborhood.polygons[0]}
    : {type: 'MultiPolygon', coordinates: neighborhood.polygons};
  return {
    ...body,
    geojson: geometry,
    top_cuisines: cuisines,
    top_types: [
      counts.restaurants ? {type: 'restaurant', count: counts.restaurants} : null,
      counts.cafes ? {type: 'cafe', count: counts.cafes} : null,
      counts.bars ? {type: 'bar', count: counts.bars} : null,
      counts.nightlife ? {type: 'nightlife', count: counts.nightlife} : null,
    ].filter(Boolean),
    facets: {cuisines, vibes, price_levels: prices},
    directory_updated_at: updated,
    featured_events_tonight: tonight,
    directory_loaded_at: directory.loaded_at,
  };
}

function unknown(slug) {
  return {
    found: false,
    slug: slug || null,
    message: 'No SceneLink neighborhood matches that name.',
    suggestions: N.list().filter(n => n.is_featured).slice(0, 12).map(n => N.publicShape(n)),
  };
}

router.get('/', async (req, res, next) => {
  try {
    const directory = await loadDirectory();
    const neighborhoods = N.list().map(n => summary(n, directory));
    const withVenues = neighborhoods.filter(n => n.counts && n.counts.venues > 0);
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
    res.json({
      neighborhoods,
      totals: {
        neighborhoods: neighborhoods.length,
        with_venues: withVenues.length,
        venues: directory.rows.length,
      },
      regions: [{id: 'all', label: 'All'}, ...N.regions()],
      directory_loaded_at: directory.loaded_at,
    });
  } catch (err) { next(err); }
});

router.get('/resolve', async (req, res, next) => {
  try {
    const lat = req.query.lat == null || req.query.lat === '' ? null : Number(req.query.lat);
    const lng = req.query.lng == null || req.query.lng === '' ? null : Number(req.query.lng);
    if ((req.query.lat != null && req.query.lat !== '') || (req.query.lng != null && req.query.lng !== '')) {
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        return res.status(400).json({error: 'Invalid coordinates'});
      }
      const hit = N.assignNeighborhood(lat, lng);
      return res.json({query: {lat, lng}, neighborhood: hit ? N.publicShape(N.bySlug(hit.slug)) : null});
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    if (!q) return res.json({query: '', matches: []});
    if (q.toLowerCase() === 'boston') return res.json({query: q, matches: [], retired: 'Boston is a city, not a neighborhood.'});
    const directory = await loadDirectory();
    const expanded = N.expand([q]);
    const list = expanded.recognized
      ? expanded.matches.map(n => {
        const counts = countsFor(n, directory);
        return N.publicShape(n, {counts, venue_count: counts.venues});
      })
      : N.searchHits(q, directory.rows, 8).map(hit => {
        const n = N.bySlug(hit.slug);
        return N.publicShape(n, {counts: countsFor(n, directory), venue_count: hit.venue_count});
      });
    res.json({query: q, matches: list});
  } catch (err) { next(err); }
});

router.get('/:slug/venues', async (req, res, next) => {
  try {
    const neighborhood = N.bySlug(String(req.query.slug || req.params.slug || '').toLowerCase());
    if (!neighborhood) return res.json({...unknown(req.params.slug), venues: [], total: 0, limit: clamp(req.query.limit, 24, 100)});
    const expanded = N.expand([neighborhood.slug]);
    const values = [];
    const bind = value => { values.push(value); return '$' + values.length; };
    const where = [availableVenueSQL('v'), visibleDiscoveryVenueSQL('v'), await uniqueDiscoveryVenueSQL(pool, 'v', await discoverySchema(pool).catch(() => null)), N.venuePredicateSQL('v', expanded, bind)];
    if (req.query.category && req.query.category !== 'all') {
      const group = CATEGORY_GROUPS[String(req.query.category).toLowerCase()];
      if (!group) return res.status(400).json({error: 'Invalid category'});
      where.push(`lower(COALESCE(NULLIF(v.type,''), v.category, '')) = ANY(${bind([...group])}::text[])`);
    } else if (req.query.type && req.query.type !== 'all') {
      const type = String(req.query.type).toLowerCase().slice(0, 40);
      if (!/^[a-z_ -]+$/.test(type)) return res.status(400).json({error: 'Invalid category'});
      where.push(`lower(COALESCE(NULLIF(v.type,''), v.category, '')) = ${bind(type)}`);
    }
    if (req.query.cuisine && req.query.cuisine !== 'all') where.push(`lower(COALESCE(v.cuisine,'')) = ${bind(String(req.query.cuisine).toLowerCase().slice(0, 80))}`);
    if (req.query.has_photo === '1' || req.query.has_photo === 'true') where.push('v.has_real_photo IS TRUE');
    const limit = clamp(req.query.limit, 24, 100);
    const offset = Math.min(100000, Math.max(0, parseInt(req.query.offset, 10) || 0));
    const sort = String(req.query.sort || 'name');
    if (!['name', 'featured', 'open', 'nearby', 'photo'].includes(sort)) return res.status(400).json({error: 'Invalid sort'});
    let order = 'lower(v.name) ASC, v.id ASC';
    if (sort === 'photo') order = '(v.has_real_photo IS NOT TRUE), lower(v.name) ASC, v.id ASC';
    if (sort === 'nearby') {
      const lat = Number(req.query.lat), lng = Number(req.query.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({error: 'nearby sort needs lat and lng'});
      const la = bind(lat), ln = bind(lng);
      order = `(v.lat IS NULL), ((v.lat - ${la}) ^ 2 + (v.lng - ${ln}) ^ 2) ASC, lower(v.name) ASC, v.id ASC`;
    }
    const countValues = values.slice();
    const [counts, result] = await Promise.all([
      pool.query(`SELECT count(*)::int AS total FROM venues v WHERE ${where.join(' AND ')}`, countValues),
      pool.query(`SELECT v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.neighborhood, v.neighborhood_slug, v.city, v.address,
          v.lat, v.lng, v.price_level, v.price_label, v.has_real_photo, v.is_active, v.hours_json, v.hours_display, NULL::numeric AS rating,
          to_jsonb(v)->>'image_url' AS image_url,
          to_jsonb(v)->>'cover_image_url' AS cover_image_url,
          to_jsonb(v)->>'venue_image' AS venue_image,
          to_jsonb(v)->'image_urls' AS image_urls,
          to_jsonb(v)->'google_photo_names' AS google_photo_names,
          to_jsonb(v)->>'google_place_id' AS google_place_id,
          to_jsonb(v)->>'photo_source' AS photo_source
        FROM venues v WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${bind(limit)} OFFSET ${bind(offset)}`, values),
    ]);
    const at = new Date();
    const venues = result.rows.map(row => {
      const photo = photoFrom(row);
      const venue = publicVenue(row);
      venue.neighborhood_slug = row.neighborhood_slug || null;
      venue.thumbnail_url = photo ? photo.url : null;
      venue.photo_credit = photo && photo.credit ? photo.credit : null;
      venue.has_real_photo = Boolean(photo);
      venue.open_now_status = isOpenAt(row.hours_json, row.hours_display, at) === true ? 'open' : (row.hours_json || row.hours_display ? 'closed' : 'unknown');
      venue.rating = null;
      delete venue.hours_json;
      delete venue.hours_display;
      return venue;
    });
    const ordered = sort === 'open'
      ? venues.slice().sort((a, b) => Number(b.open_now_status === 'open') - Number(a.open_now_status === 'open') || String(a.name).localeCompare(String(b.name)))
      : venues;
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60');
    res.json({
      found: true, slug: neighborhood.slug, name: neighborhood.name, venues: ordered,
      total: counts.rows[0].total, limit, offset, has_more: offset + ordered.length < counts.rows[0].total,
      sort_applied: sort === 'featured' ? 'name' : sort,
      category_applied: req.query.category && req.query.category !== 'all' ? String(req.query.category).toLowerCase() : null,
    });
  } catch (err) { next(err); }
});

router.get('/:slug', async (req, res, next) => {
  try {
    const neighborhood = N.bySlug(String(req.params.slug || '').toLowerCase());
    if (!neighborhood) return res.json(unknown(req.params.slug));
    const directory = await loadDirectory();
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
    res.json({found: true, ...summary(neighborhood, directory, {detail: true})});
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.clearDirectoryCache = clearDirectoryCache;
module.exports.expireDirectoryCache = expireDirectoryCache;
module.exports.loadDirectory = loadDirectory;
module.exports.warmDirectory = warmDirectory;
module.exports.directoryBuildCount = directoryBuildCount;
module.exports.whenDirectoryIdle = whenDirectoryIdle;
