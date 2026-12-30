'use strict';
/**
 * One curated neighborhood layer for assignment, filters, and /api/neighborhoods.
 * Polygons live in data/neighborhoods/boundaries.geojson. Generic "Boston" is a city, not a neighborhood.
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'data', 'neighborhoods', 'boundaries.geojson');
const PAGE_SLUGS = new Set(['back-bay', 'north-end', 'seaport', 'south-end', 'cambridge', 'fenway', 'beacon-hill', 'downtown']);
const REGIONS = [
  ['boston-core', 'Boston Core'],
  ['waterfront', 'Waterfront & Harbor'],
  ['cambridge-somerville', 'Cambridge & Somerville'],
  ['inner-suburbs', 'Inner Suburbs'],
  ['greater-boston', 'Greater Boston'],
];
const REGION_OF = {
  'back-bay': 'boston-core', 'beacon-hill': 'boston-core', 'downtown': 'boston-core', 'north-end': 'boston-core',
  'south-end': 'boston-core', 'fenway': 'boston-core', 'chinatown': 'boston-core', 'west-end': 'boston-core', 'mission-hill': 'boston-core',
  seaport: 'waterfront', 'south-boston': 'waterfront', 'east-boston': 'waterfront', charlestown: 'waterfront',
  chelsea: 'waterfront', revere: 'waterfront', winthrop: 'waterfront',
  cambridge: 'cambridge-somerville', 'kendall-square': 'cambridge-somerville', 'central-square': 'cambridge-somerville',
  'harvard-square': 'cambridge-somerville', 'inman-square': 'cambridge-somerville', 'north-cambridge': 'cambridge-somerville',
  'west-cambridge': 'cambridge-somerville', 'cambridge-highlands': 'cambridge-somerville', 'strawberry-hill': 'cambridge-somerville',
  baldwin: 'cambridge-somerville', somerville: 'cambridge-somerville',
  allston: 'inner-suburbs', brighton: 'inner-suburbs', brookline: 'inner-suburbs', 'jamaica-plain': 'inner-suburbs',
  roxbury: 'inner-suburbs', watertown: 'inner-suburbs', medford: 'inner-suburbs', arlington: 'inner-suburbs',
  belmont: 'inner-suburbs', everett: 'inner-suburbs', malden: 'inner-suburbs', newton: 'inner-suburbs',
};
const DINING = new Set(['restaurant', 'dining']);
const CAFES = new Set(['cafe', 'coffee', 'bakery', 'dessert']);
const BARS = new Set(['bar', 'lounge', 'pub', 'cocktail_bar', 'brewery', 'wine_bar', 'beer_hall', 'dive_bar', 'rooftop_bar']);
const NIGHTLIFE = new Set(['club', 'nightclub', 'music', 'entertainment', 'nightlife']);

let CACHE = null;

function inRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function polygonsOf(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}
function contains(polygons, lng, lat) {
  return polygons.some(rings => rings[0] && inRing(lng, lat, rings[0]) && !rings.slice(1).some(hole => inRing(lng, lat, hole)));
}
function bboxArea(b) {
  return Math.max(0, b.ne_lat - b.sw_lat) * Math.max(0, b.ne_lng - b.sw_lng);
}
function load() {
  if (CACHE) return CACHE;
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  CACHE = raw.features.map(feature => {
    const p = feature.properties;
    return {
      slug: p.slug,
      name: p.name,
      city: p.city,
      parent_slug: p.parent_slug || null,
      kind: p.kind,
      blurb: p.blurb || '',
      aliases: Array.isArray(p.aliases) ? p.aliases : [],
      center: p.center,
      bbox: p.bbox,
      sort_order: p.sort_order || 0,
      is_featured: Boolean(p.is_featured),
      // Every curated area has a neighborhood page. The original eight stay as
      // their own files; the rest use the shared /neighborhoods/:slug template.
      has_page: true,
      source: p.source || null,
      source_url: p.source_url || null,
      license: p.license || null,
      polygons: polygonsOf(feature.geometry),
      area: bboxArea(p.bbox),
    };
  });
  return CACHE;
}
function reload() { CACHE = null; return load(); }
function list() { return load().slice().sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)); }
function bySlug(slug) { return load().find(n => n.slug === slug) || null; }
function regionFor(slug) {
  const id = REGION_OF[slug] || 'greater-boston';
  const label = REGIONS.find(row => row[0] === id);
  return {id, label: label ? label[1] : 'Greater Boston'};
}
function regions() { return REGIONS.map(([id, label]) => ({id, label})); }
function childrenOf(slug) { return load().filter(n => n.parent_slug === slug); }
function sqDist(a, b) {
  const dx = a[0] - b[0], dy = a[1] - b[1];
  return dx * dx + dy * dy;
}
function sqSegDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return sqDist(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return sqDist(p, [a[0] + t * dx, a[1] + t * dy]);
}
function simplifyRing(ring, tolerance) {
  if (!ring || ring.length < 4) return [];
  if (ring.length <= 16) return ring;
  const tol2 = tolerance * tolerance;
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const pair = stack.pop();
    const start = pair[0], end = pair[1];
    let max = 0, index = -1;
    for (let i = start + 1; i < end; i++) {
      const dist = sqSegDist(ring[i], ring[start], ring[end]);
      if (dist > max) { max = dist; index = i; }
    }
    if (index !== -1 && max > tol2) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  const out = [];
  for (let i = 0; i < ring.length; i++) if (keep[i]) out.push(ring[i]);
  return out.length >= 4 ? out : ring;
}
/** Compact SVG path (viewBox 0 0 100 64) of the outer rings, for directory cards. */
function silhouette(n) {
  if (!n) return null;
  if (Object.hasOwn(n, '_silhouette')) return n._silhouette;
  const box = n.bbox;
  const spanX = box ? box.ne_lng - box.sw_lng : 0;
  const spanY = box ? box.ne_lat - box.sw_lat : 0;
  if (!box || !(spanX > 0) || !(spanY > 0) || !n.polygons || !n.polygons.length) {
    n._silhouette = null;
    return null;
  }
  const tolerance = Math.max(spanX, spanY) / 72;
  const pad = 8, innerW = 100 - pad * 2, innerH = 64 - pad * 2;
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const originX = pad + (innerW - spanX * scale) / 2;
  const originY = pad + (innerH - spanY * scale) / 2;
  const parts = [];
  for (const poly of n.polygons) {
    const ring = poly && poly[0];
    if (!ring || ring.length < 4) continue;
    const simple = simplifyRing(ring, tolerance);
    if (simple.length < 4) continue;
    let path = '';
    for (let i = 0; i < simple.length; i++) {
      const x = originX + (simple[i][0] - box.sw_lng) * scale;
      const y = originY + (box.ne_lat - simple[i][1]) * scale;
      path += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    parts.push(path + 'Z');
  }
  n._silhouette = parts.length ? parts.join('') : null;
  return n._silhouette;
}
function publicShape(n, extra = {}) {
  return {
    slug: n.slug, name: n.name, city: n.city, parent_slug: n.parent_slug, kind: n.kind, blurb: n.blurb,
    aliases: n.aliases, center: n.center, bbox: n.bbox, sort_order: n.sort_order, is_featured: n.is_featured,
    has_page: n.has_page, source: n.source, source_url: n.source_url, license: n.license,
    url: n.has_page ? '/neighborhoods/' + n.slug : '/map?neighborhood=' + encodeURIComponent(n.slug),
    ...extra,
  };
}

/** Point-in-polygon. The smallest matching subarea wins over a parent town. Null outside every polygon. */
function assignNeighborhood(lat, lng) {
  const y = Number(lat), x = Number(lng);
  if (!Number.isFinite(y) || !Number.isFinite(x)) return null;
  const hits = [];
  for (const n of load()) {
    const b = n.bbox;
    if (!b || y < b.sw_lat || y > b.ne_lat || x < b.sw_lng || x > b.ne_lng) continue;
    if (contains(n.polygons, x, y)) hits.push(n);
  }
  if (!hits.length) return null;
  const rank = {subarea: 0, neighborhood: 1, town: 2};
  hits.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9) || a.area - b.area || a.slug.localeCompare(b.slug));
  const n = hits[0];
  return {slug: n.slug, name: n.name, city: n.city, kind: n.kind, parent_slug: n.parent_slug};
}

function lookupKey(value) {
  const key = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key || key === 'all' || key === 'boston') return null;
  return key;
}
function index() {
  const map = new Map();
  for (const n of load()) {
    map.set(n.slug, n);
    map.set(n.name.toLowerCase(), n);
    for (const alias of n.aliases) map.set(String(alias).trim().toLowerCase(), n);
  }
  return map;
}

/**
 * Name, slug, or alias → the neighborhood plus its children when the query is a parent.
 * "Boston" is unrecognized on purpose.
 */
function expand(inputs) {
  const map = index();
  const slugs = new Set();
  const names = new Set();
  const matched = [];
  let recognized = false;
  const listIn = Array.isArray(inputs) ? inputs : [inputs];
  for (const raw of listIn) {
    const key = lookupKey(raw);
    if (!key) continue;
    const n = map.get(key);
    if (!n) continue;
    recognized = true;
    matched.push(n);
    for (const g of [n, ...childrenOf(n.slug)]) {
      slugs.add(g.slug);
      names.add(g.name);
      for (const alias of g.aliases) names.add(String(alias).trim());
    }
  }
  for (const name of [...names]) if (name.toLowerCase() === 'boston') names.delete(name);
  return {recognized, slugs: [...slugs], names: [...names], matches: matched};
}

/** Same curated region as the named areas (Boston Core, Waterfront, and so on). */
function regionPeers(inputs) {
  const expanded = expand(inputs);
  if (!expanded.recognized || !expanded.matches.length) return {recognized: false, slugs: [], names: [], matches: []};
  const ids = new Set(expanded.matches.map(n => regionFor(n.slug).id));
  const peers = load().filter(n => ids.has(regionFor(n.slug).id));
  return expand(peers.map(n => n.slug));
}

/** SQL fragment. `bind` pushes a value and returns its $n placeholder. Unrecognized queries match nothing. */
function venuePredicateSQL(alias, expanded, bind) {
  if (!expanded || !expanded.recognized) return 'FALSE';
  const p = alias ? alias + '.' : '';
  const slugs = bind(expanded.slugs);
  const names = bind(expanded.names);
  return `(${p}neighborhood_slug = ANY(${slugs}::text[]) OR (${p}neighborhood_slug IS NULL AND lower(btrim(COALESCE(${p}neighborhood,''))) IN (SELECT lower(item) FROM unnest(${names}::text[]) AS item)))`;
}

function groupSlugs(n) {
  return [n.slug, ...childrenOf(n.slug).map(c => c.slug)];
}
function legacyLabels(n) {
  const labels = new Set([n.name.toLowerCase(), ...n.aliases.map(a => String(a).trim().toLowerCase())]);
  for (const child of childrenOf(n.slug)) {
    labels.add(child.name.toLowerCase());
    for (const alias of child.aliases) labels.add(String(alias).trim().toLowerCase());
  }
  labels.delete('boston');
  return labels;
}

function emptyCounts() {
  return {venues: 0, restaurants: 0, cafes: 0, bars: 0, nightlife: 0, with_photo: 0, open_now: 0, events_upcoming: 0, events_tonight: 0};
}

function tallyVenue(counts, row, open) {
  const n = row.n == null ? 1 : Number(row.n) || 0;
  counts.venues += n;
  const type = String(row.type || '').toLowerCase();
  if (DINING.has(type)) counts.restaurants += n;
  if (CAFES.has(type)) counts.cafes += n;
  if (BARS.has(type)) counts.bars += n;
  if (NIGHTLIFE.has(type)) counts.nightlife += n;
  if (row.has_real_photo === true) counts.with_photo += n;
  if (open === true) counts.open_now += n;
}

function attachCounts(neighborhood, buckets, events) {
  const counts = emptyCounts();
  const slugs = new Set(groupSlugs(neighborhood));
  const labels = legacyLabels(neighborhood);
  for (const row of buckets) {
    const slug = row.neighborhood_slug || null;
    const label = String(row.label || '').trim().toLowerCase();
    const owned = slug ? slugs.has(slug) : labels.has(label) && label !== 'boston';
    if (!owned) continue;
    tallyVenue(counts, row, row.open_now === true);
  }
  for (const row of events) {
    const slug = row.neighborhood_slug || row.venue_slug || null;
    const label = String(row.label || '').trim().toLowerCase();
    const owned = slug ? slugs.has(slug) : labels.has(label) && label !== 'boston';
    if (!owned) continue;
    counts.events_upcoming++;
    if (row.tonight) counts.events_tonight++;
  }
  return counts;
}

function searchHits(query, buckets, limit) {
  const q = String(query || '').trim().toLowerCase();
  const scored = [];
  for (const n of list()) {
    if (n.name.toLowerCase() === 'boston' || n.slug === 'boston') continue;
    const aliases = n.aliases.map(a => String(a).toLowerCase());
    let rank = 9;
    if (!q) rank = n.is_featured ? 0 : 1;
    else if (n.name.toLowerCase() === q || n.slug === q || aliases.includes(q)) rank = 0;
    else if (n.name.toLowerCase().startsWith(q) || n.slug.startsWith(q) || aliases.some(a => a.startsWith(q))) rank = 1;
    else if (n.name.toLowerCase().includes(q) || aliases.some(a => a.includes(q))) rank = 2;
    else continue;
    const counts = attachCounts(n, buckets, []);
    scored.push({rank, sort: n.sort_order, venue_count: counts.venues, neighborhood: n});
  }
  scored.sort((a, b) => a.rank - b.rank || b.venue_count - a.venue_count || a.sort - b.sort || a.neighborhood.name.localeCompare(b.neighborhood.name));
  return scored.slice(0, limit).map(row => ({
    slug: row.neighborhood.slug,
    name: row.neighborhood.name,
    venue_count: row.venue_count,
    count: row.venue_count,
    has_page: row.neighborhood.has_page,
    url: row.neighborhood.has_page ? '/neighborhoods/' + row.neighborhood.slug : '/map?neighborhood=' + encodeURIComponent(row.neighborhood.slug),
  }));
}

function resolveQuery(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const exact = expand([q]);
  if (exact.recognized) {
    return exact.matches.map(n => publicShape(n));
  }
  return searchHits(q, [], 8).map(hit => publicShape(bySlug(hit.slug)));
}

const CONTESTED = [
  ['seaport', /seaport|south boston waterfront|fort point/],
  ['beacon_hill', /beacon hill/],
  ['downtown', /downtown|financial district|downtown crossing|theater district|theatre district/],
  ['cambridge', /cambridge|harvard square|kendall square|central square|inman square|porter square/],
];

function labelDiff(venues) {
  const changes = [];
  const assignments = [];
  const contested = {seaport: [], beacon_hill: [], downtown: [], cambridge: []};
  const transitions = {};
  let unassigned = 0;
  let unchanged = 0;
  for (const venue of venues || []) {
    const before = String(venue.neighborhood || '').trim();
    const lat = Number(venue.lat), lng = Number(venue.lng);
    const hit = assignNeighborhood(lat, lng);
    const after = hit ? hit.name : '';
    const changed = before.toLowerCase() !== after.toLowerCase();
    if (!hit) unassigned++;
    if (!changed) unchanged++;
    const row = {
      id: venue.id || null,
      name: venue.name || null,
      before: before || '(blank)',
      after: after || '(unassigned)',
      after_name: after || null,
      slug: hit ? hit.slug : null,
      changed,
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
    };
    assignments.push(row);
    const key = row.before + ' → ' + row.after;
    transitions[key] = (transitions[key] || 0) + 1;
    if (changed) changes.push(row);
    const blob = `${before} ${after} ${row.slug || ''}`.toLowerCase();
    for (const [name, pattern] of CONTESTED) if (pattern.test(blob)) contested[name].push(row);
  }
  changes.sort((a, b) => a.before.localeCompare(b.before) || String(a.name || '').localeCompare(String(b.name || '')));
  return {
    total: (venues || []).length,
    changed: changes.length,
    unchanged,
    unassigned,
    transitions,
    changes,
    contested,
    assignments,
  };
}

async function seed(db) {
  const features = list();
  const parents = features.filter(n => !n.parent_slug);
  const children = features.filter(n => n.parent_slug);
  const sql = `INSERT INTO neighborhoods (
      slug, name, city, parent_slug, kind, blurb, center_lat, center_lng,
      bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, geojson, aliases,
      sort_order, is_featured, source, source_url, license, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::text[],$15,$16,$17,$18,$19,NOW()
    )
    ON CONFLICT (slug) DO UPDATE SET
      name=EXCLUDED.name, city=EXCLUDED.city, parent_slug=EXCLUDED.parent_slug, kind=EXCLUDED.kind,
      blurb=EXCLUDED.blurb, center_lat=EXCLUDED.center_lat, center_lng=EXCLUDED.center_lng,
      bbox_sw_lat=EXCLUDED.bbox_sw_lat, bbox_sw_lng=EXCLUDED.bbox_sw_lng,
      bbox_ne_lat=EXCLUDED.bbox_ne_lat, bbox_ne_lng=EXCLUDED.bbox_ne_lng,
      geojson=EXCLUDED.geojson, aliases=EXCLUDED.aliases, sort_order=EXCLUDED.sort_order,
      is_featured=EXCLUDED.is_featured, source=EXCLUDED.source, source_url=EXCLUDED.source_url,
      license=EXCLUDED.license, updated_at=NOW()`;
  let upserted = 0;
  for (const n of [...parents, ...children]) {
    const geometry = n.polygons.length === 1 ? {type: 'Polygon', coordinates: n.polygons[0]} : {type: 'MultiPolygon', coordinates: n.polygons};
    await db.query(sql, [
      n.slug, n.name, n.city, n.parent_slug, n.kind, n.blurb, n.center.lat, n.center.lng,
      n.bbox.sw_lat, n.bbox.sw_lng, n.bbox.ne_lat, n.bbox.ne_lng, JSON.stringify(geometry), n.aliases,
      n.sort_order, n.is_featured, n.source, n.source_url, n.license,
    ]);
    upserted++;
  }
  return {upserted};
}

const bucketCache = new WeakMap();
async function countBuckets(pool) {
  const cached = bucketCache.get(pool);
  if (cached && Date.now() - cached.at < 60000) return cached.rows;
  const {availableVenueSQL} = require('./venue-helpers');
  const {visibleDiscoveryHotSQL, discoverySchema} = require('./venue-duplicate-discovery');
  // Neighborhood cards only need a count. Prod has no duplicate_of column;
  // the schema helper becomes TRUE there instead of erroring on the missing column.
  const active = `${availableVenueSQL('v')} AND (v.neighborhood_slug IS NOT NULL OR btrim(COALESCE(v.neighborhood,'')) <> '')`;
  const select = `SELECT v.neighborhood_slug, lower(btrim(COALESCE(v.neighborhood,''))) AS label, count(*)::int AS n FROM venues v WHERE`;
  let schema = {duplicate_of: false, duplicate_review: false};
  try { schema = await discoverySchema(pool); } catch (_) {}
  const rows = (await pool.query(`${select} ${active} AND ${visibleDiscoveryHotSQL('v', schema)} GROUP BY 1, 2`)).rows;
  bucketCache.set(pool, { at: Date.now(), rows });
  return rows;
}

async function suggest(pool, query, limit) {
  const rows = await countBuckets(pool);
  return searchHits(query, rows, limit);
}

module.exports = {
  FILE, PAGE_SLUGS, REGIONS, DINING, CAFES, BARS, NIGHTLIFE,
  load, reload, list, bySlug, regionFor, regions, childrenOf, publicShape, silhouette, assignNeighborhood, expand, regionPeers,
  venuePredicateSQL, groupSlugs, legacyLabels, attachCounts, searchHits, resolveQuery,
  labelDiff, seed, emptyCounts, countBuckets, suggest,
};
