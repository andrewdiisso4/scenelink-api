'use strict';
/**
 * Greater Boston venue expansion pipeline (pure logic + guarded I/O helpers).
 *
 * Source policy (see docs/VENUE_EXPANSION.md):
 *  - Stored venue facts come ONLY from open, storable sources:
 *      OpenStreetMap (ODbL, "© OpenStreetMap contributors"),
 *      Overture Maps Places (CDLA-Permissive-2.0, "© Overture Maps Foundation"),
 *      City of Boston licences (ODC-PDDL) for corroboration / closed signals.
 *  - Google Places is used for the place ID only (exempt from caching limits) via the
 *    free "IDs Only" SKUs, plus an optional transient Pro check that is never stored.
 *    Google names, addresses, ratings, hours, coordinates and photo names are NOT stored.
 *  - Photos: Google photos are fetched at render time through /api/photo with
 *    attribution; nothing from Google is cached long-term.
 * Never fabricates venues, ratings, prices or photos: missing facts stay null.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {assignNeighborhood} = require('./neighborhoods');
const {isEscortListing} = require('./escort-listing-filter');

// ---------------------------------------------------------------- pricing
// Google Maps Platform list prices, USD per 1,000 billable events, first paid tier,
// and monthly free caps (developers.google.com/maps/billing-and-pricing/pricing, checked 2026-12-09).
const GOOGLE_SKUS = Object.freeze({
  text_search_ids_only:   {per1k: 0,  free: Infinity, label: 'Text Search Essentials (IDs Only)'},
  place_details_ids_only: {per1k: 0,  free: Infinity, label: 'Place Details Essentials (IDs Only) - includes photos[] + attributions'},
  place_details_pro:      {per1k: 17, free: 5000,     label: 'Place Details Pro (displayName, location, businessStatus)'},
  text_search_pro:        {per1k: 32, free: 5000,     label: 'Text Search Pro'},
  nearby_search_pro:      {per1k: 32, free: 5000,     label: 'Nearby Search Pro'},
  place_details_enterprise:{per1k: 20, free: 1000,    label: 'Place Details Enterprise (rating, hours, phone, website, price)'},
  place_photo:            {per1k: 7,  free: 1000,     label: 'Place Details Photos (media)'},
});

function skuCost(sku, count, {useFreeTier = false} = {}) {
  const s = GOOGLE_SKUS[sku];
  if (!s) throw new Error('Unknown SKU ' + sku);
  const billable = useFreeTier ? Math.max(0, count - (Number.isFinite(s.free) ? s.free : count)) : count;
  return Math.round(billable * s.per1k / 1000 * 100) / 100;
}

class BudgetExceededError extends Error {
  constructor(message, state) { super(message); this.name = 'BudgetExceededError'; this.state = state; }
}

/** Hard request/$ cap. Charged BEFORE each call, at list price with no free tier (conservative). */
class Budget {
  constructor({maxRequests = 0, maxUsd = 0, initial = null} = {}) {
    if (!Number.isInteger(maxRequests) || maxRequests < 0) throw new Error('maxRequests must be a non-negative integer');
    if (!(Number(maxUsd) >= 0)) throw new Error('maxUsd must be >= 0');
    this.maxRequests = maxRequests; this.maxUsd = Number(maxUsd);
    this.requests = initial ? initial.requests : 0;
    this.usd = initial ? initial.usd : 0;
    this.bySku = initial ? {...initial.bySku} : {};
  }
  check(sku) {
    const s = GOOGLE_SKUS[sku];
    if (!s) throw new Error('Unknown SKU ' + sku);
    const nextReq = this.requests + 1, nextUsd = this.usd + s.per1k / 1000;
    if (nextReq > this.maxRequests) throw new BudgetExceededError(`request cap ${this.maxRequests} reached`, this.toJSON());
    if (nextUsd > this.maxUsd + 1e-9) throw new BudgetExceededError(`spend cap $${this.maxUsd} reached`, this.toJSON());
    return {nextReq, nextUsd};
  }
  charge(sku) {
    const {nextReq, nextUsd} = this.check(sku);
    this.requests = nextReq; this.usd = Math.round(nextUsd * 1e6) / 1e6;
    this.bySku[sku] = (this.bySku[sku] || 0) + 1;
  }
  toJSON() { return {maxRequests: this.maxRequests, maxUsd: this.maxUsd, requests: this.requests, usd: Math.round(this.usd * 100) / 100, bySku: {...this.bySku}}; }
}

/** Minimum spacing between calls (default 5 QPS, well under Places quotas). */
function rateLimiter(qps = 5, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now()) {
  const gap = 1000 / qps; let next = 0;
  return async () => { const t = now(); const wait = Math.max(0, next - t); next = Math.max(t, next) + gap; if (wait) await sleep(wait); };
}

// ---------------------------------------------------------------- text + geo
const STOP = new Set(['the','restaurant','bar','cafe','café','and','boston','cambridge','somerville','grill','kitchen','co','company','llc','inc']);
function normalizeName(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function nameTokens(s) { return normalizeName(s).split(' ').filter(t => t && !STOP.has(t)); }
function bigrams(s) { const t = normalizeName(s).replace(/ /g, ''); const out = []; for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2)); return out; }
/** 0..1 similarity: max of token Jaccard (stop words removed) and bigram Dice. */
function nameSimilarity(a, b) {
  const na = normalizeName(a), nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(nameTokens(a)), tb = new Set(nameTokens(b));
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  const jac = ta.size && tb.size ? inter / (ta.size + tb.size - inter) : 0;
  const ba = bigrams(a), bb = bigrams(b); const counts = new Map();
  for (const g of ba) counts.set(g, (counts.get(g) || 0) + 1);
  let hit = 0; for (const g of bb) { const c = counts.get(g); if (c) { hit++; counts.set(g, c - 1); } }
  const dice = ba.length + bb.length ? (2 * hit) / (ba.length + bb.length) : 0;
  const ja = [...ta].join(' '), jb = [...tb].join(' ');
  const contain = ja && jb && ja.length >= 4 && jb.length >= 4 && (ja.includes(jb) || jb.includes(ja)) ? 0.9 : 0;
  return Math.max(jac, dice, contain);
}
function haversineM(a, b) {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function digits(p) { const d = String(p || '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d; }
function normalizePhone(p) {
  const d = digits(String(p || '').split(/[;,]/)[0]);
  return d.length === 10 ? `+1-${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : null;
}
function normalizeWebsite(u) {
  const raw = String(u || '').split(/[;\s]/)[0].trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || !url.hostname.includes('.')) return null;
    return url.href.length <= 500 ? url.href : null;
  } catch { return null; }
}
const GENERIC_HOSTS = /(^|\.)(facebook|instagram|yelp|google|toasttab|squareup|square\.site|wixsite|linktr|doordash|grubhub|ubereats|opentable|resy|tripadvisor|business\.site)\./;
function websiteHost(u) {
  try { const h = new URL(u).hostname.toLowerCase().replace(/^www\./, ''); return GENERIC_HOSTS.test('.' + h + '.') ? null : h; } catch { return null; }
}

// ---------------------------------------------------------------- areas
let AREAS = null;
function loadAreas(file = path.join(__dirname, '..', '..', 'data', 'venue-expansion', 'greater-boston-areas.json')) {
  if (!AREAS) AREAS = JSON.parse(fs.readFileSync(file, 'utf8'));
  return AREAS;
}
function inRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function inPolygons(lng, lat, polygons) {
  return polygons.some(rings => inRing(lng, lat, rings[0]) && !rings.slice(1).some(h => inRing(lng, lat, h)));
}
/** Town (+ Boston neighborhood) from OPEN-DATA coordinates. Null when outside coverage. */
function assignArea(lat, lng, areas = loadAreas()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const town = areas.towns.find(t => inPolygons(lng, lat, t.polygons));
  const curated = assignNeighborhood(lat, lng);
  if (curated) return {city: town ? town.name : curated.city, neighborhood: curated.name, neighborhood_slug: curated.slug};
  if (!town) return null;
  if (town.name !== 'Boston') return {city: town.name, neighborhood: town.name, neighborhood_slug: null};
  const n = areas.boston_neighborhoods.find(b => inPolygons(lng, lat, b.polygons));
  return {city: 'Boston', neighborhood: n ? n.name : null, neighborhood_slug: null};
}
function areaBounds(areas = loadAreas()) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const t of areas.towns) for (const p of t.polygons) for (const [x, y] of p[0]) { s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x); }
  return {s, w, n, e};
}
/** Square discovery tiles (~sizeM) whose centre lies inside the coverage towns. */
function discoveryTiles(sizeM = 600, areas = loadAreas()) {
  const b = areaBounds(areas); const dLat = sizeM / 111320; const tiles = [];
  for (let lat = b.s + dLat / 2; lat < b.n; lat += dLat) {
    const dLng = sizeM / (111320 * Math.cos(lat * Math.PI / 180));
    for (let lng = b.w + dLng / 2; lng < b.e; lng += dLng) {
      const a = assignArea(lat, lng, areas);
      if (a) tiles.push({lat: +lat.toFixed(5), lng: +lng.toFixed(5), radius: Math.ceil(sizeM * 0.7072), city: a.city});
    }
  }
  return tiles;
}

// ---------------------------------------------------------------- categories
// SceneLink venue types. Map UI groups: dining | cafes | bars | nightlife (src/routes/map.js).
const SCENELINK_TYPES = ['restaurant','cafe','bakery','dessert','bar','pub','cocktail_bar','wine_bar','brewery','nightclub','music','lounge','entertainment'];
const CHAIN_NAMES = /^(dunkin|starbucks|mcdonald|burger king|wendy|subway|taco bell|kfc|domino|papa john|pizza hut|little caesars|panera|chipotle|dominos|7.?eleven|cumberland farms|honey dew|dairy queen|popeyes|five guys|jersey mike|jimmy john|qdoba|sweetgreen|cava|chick.?fil|shake shack|au bon pain|boston market|wingstop|tim hortons|krispy kreme|baskin|cold stone|tropical smoothie|smoothie king|jamba|potbelly|bertucci|uno pizzeria|applebee|chili'?s|olive garden|ihop|denny|99 restaurant|friendly'?s|papa gino|d'?angelo|bruegger|einstein|caribou|peet)/i;
function isChain(rec) { return CHAIN_NAMES.test(normalizeName(rec.name).replace(/ /g, ' ')) || CHAIN_NAMES.test(String(rec.brand || '')); }

function cuisineLabel(c) {
  const v = String(c || '').split(/[;,]/)[0].trim().replace(/_/g, ' ');
  return v ? v.replace(/\b\w/g, ch => ch.toUpperCase()).slice(0, 100) : null;
}
/** OSM tags -> {type, cuisine, tags} or null when out of scope (fast food chains are filtered later). */
function mapOsmCategory(tags = {}) {
  const a = tags.amenity, shop = tags.shop, craft = tags.craft, extra = [];
  if (tags['live_music'] === 'yes') extra.push('live_music');
  if (tags.rooftop === 'yes' || /rooftop|roof deck/i.test(tags.name || '')) extra.push('rooftop');
  if (tags.outdoor_seating === 'yes') extra.push('outdoor_seating');
  const cuisine = cuisineLabel(tags.cuisine);
  let type = null;
  if (a === 'restaurant' || a === 'food_court') type = 'restaurant';
  else if (a === 'fast_food') type = 'restaurant', extra.push('quick_bite');
  else if (a === 'cafe') type = /coffee|tea/i.test(tags.cuisine || '') || !tags.cuisine ? 'cafe' : 'cafe';
  else if (a === 'ice_cream' || shop === 'confectionery' || shop === 'chocolate') type = 'dessert';
  else if (shop === 'bakery' || shop === 'pastry') type = 'bakery';
  else if (a === 'pub' || a === 'biergarten') type = 'pub';
  else if (a === 'bar') type = /wine/i.test(tags.bar || tags.drink || tags.name || '') ? 'wine_bar' : /cocktail/i.test(tags.bar || tags.name || '') ? 'cocktail_bar' : 'bar';
  else if (a === 'nightclub') type = 'nightclub';
  else if (a === 'music_venue') type = 'music';
  else if (craft === 'brewery' || tags.microbrewery === 'yes') type = 'brewery';
  else if (craft === 'winery' || craft === 'distillery') type = 'bar';
  if (!type) return null;
  if (type === 'restaurant' && /dessert|ice_cream|frozen_yogurt/i.test(tags.cuisine || '')) type = 'dessert';
  return {type, cuisine: type === 'restaurant' || type === 'dessert' ? cuisine : null, tags: extra};
}
const OVERTURE_DIRECT = {
  coffee_shop: 'cafe', cafe: 'cafe', tea_room: 'cafe', bubble_tea: 'cafe', bakery: 'bakery', bagel_shop: 'bakery', donut_shop: 'bakery', patisserie: 'bakery',
  dessert_shop: 'dessert', ice_cream_shop: 'dessert', frozen_yogurt_shop: 'dessert', chocolatier: 'dessert', candy_store: 'dessert', gelato: 'dessert',
  bar: 'bar', pub: 'pub', sports_bar: 'bar', dive_bar: 'bar', cocktail_bar: 'cocktail_bar', wine_bar: 'wine_bar', beer_bar: 'bar', beer_garden: 'pub', irish_pub: 'pub', speakeasy: 'cocktail_bar', hotel_bar: 'bar', tiki_bar: 'cocktail_bar', whiskey_bar: 'cocktail_bar', gay_bar: 'bar', karaoke: 'entertainment',
  lounge: 'lounge', hookah_bar: 'lounge', cigar_bar: 'lounge',
  brewery: 'brewery', brewpub: 'brewery', winery: 'bar', distillery: 'bar', taproom: 'brewery',
  dance_club: 'nightclub', night_club: 'nightclub', nightlife_venue: 'nightclub',
  music_venue: 'music', jazz_and_blues: 'music', comedy_club: 'entertainment',
};
const OVERTURE_SKIP = /(delivery|shipping|courier|parcel|_service$|organization|festival|orchestra|association|school|agency|management|^event_)|^(food_truck|food_bank|food_delivery|grocery|convenience|supermarket|caterer|catering|personal_chef|food_and_beverage_store|liquor_store|beer_wine_and_spirits|butcher|seafood_market|farmers_market|vending|cafeteria|social_club|country_club|sport|internet_cafe|pet_cafe|cat_cafe|music_school|musical_instrument|books_music|recording|music_production|dj_service|event_planning|wedding)/;
/** Overture taxonomy -> {type, cuisine, tags} or null. */
function mapOvertureCategory(row = {}) {
  const tx = row.taxonomy || {}; const primary = String(tx.primary || (row.categories && row.categories.primary) || row.basic_category || '');
  const hierarchy = Array.isArray(tx.hierarchy) ? tx.hierarchy.map(String) : [];
  if (!primary || OVERTURE_SKIP.test(primary)) return null;
  const tags = [];
  if (/rooftop/.test(primary)) tags.push('rooftop');
  if (OVERTURE_DIRECT[primary]) return {type: OVERTURE_DIRECT[primary], cuisine: null, tags};
  if (/_bar$/.test(primary) && !/juice|smoothie|salad|oyster|sushi|raw|nail|oxygen|bar_and_grill/.test(primary)) return {type: 'bar', cuisine: null, tags};
  if (primary === 'fast_food_restaurant') return {type: 'restaurant', cuisine: null, tags: [...tags, 'quick_bite']};
  if (/restaurant$|^restaurant|bistro|diner|steakhouse|gastropub|brasserie|trattoria|pizzeria|bar_and_grill|eatery|noodle|ramen|sushi|taqueria|bbq|barbecue|oyster|(^|_)deli($|_)|sandwich|burger|pizza|tapas|dim_sum/.test(primary) || hierarchy.includes('restaurant')) {
    const cuisine = primary.replace(/_restaurant$/, '').replace(/^restaurant$/, '');
    return {type: primary === 'gastropub' ? 'pub' : 'restaurant', cuisine: cuisine && cuisine !== 'fast_food' ? cuisineLabel(cuisine) : null, tags};
  }
  if (hierarchy.includes('bar') || hierarchy.includes('nightlife') || hierarchy.includes('nightlife_venue')) return {type: 'bar', cuisine: null, tags};
  if (/juice|smoothie/.test(primary)) return {type: 'cafe', cuisine: null, tags};
  return null;
}

// ---------------------------------------------------------------- source normalizers
const OSM_HOURS = /^[A-Za-z0-9 ,;:+\-\[\]"\/.]{3,255}$/;
function normalizeOsmHours(v) {
  const s = String(v || '').trim();
  if (!s || !OSM_HOURS.test(s) || /^(24\/7)$/i.test(s) === false && !/(Mo|Tu|We|Th|Fr|Sa|Su|PH|\d\d:\d\d)/.test(s)) return null;
  return s.slice(0, 255);
}
function osmAddress(t) {
  const line = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  return line ? line.slice(0, 500) : null;
}
function normalizeOsm(el) {
  const t = el && el.tags || {};
  const lat = Number(el.lat != null ? el.lat : el.center && el.center.lat), lng = Number(el.lon != null ? el.lon : el.center && el.center.lon);
  const name = String(t.name || '').trim();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const cat = mapOsmCategory(t);
  if (!cat) return null;
  return {
    source: 'openstreetmap', source_id: `${el.type}/${el.id}`, name: name.slice(0, 255), lat, lng,
    address: osmAddress(t), zip: t['addr:postcode'] ? String(t['addr:postcode']).slice(0, 20) : null,
    phone: normalizePhone(t.phone || t['contact:phone']), website: normalizeWebsite(t.website || t['contact:website']),
    hours_display: normalizeOsmHours(t.opening_hours), brand: t.brand || null, ...cat,
    closed: Boolean(t['disused:amenity'] || t['was:amenity'] || t.opening_hours === 'closed'),
    confidence: null, chain: Boolean(t.brand || t['brand:wikidata']) && (cat.tags.includes('quick_bite') || CHAIN_NAMES.test(name)),
  };
}
function normalizeOverture(row) {
  if (!row) return null;
  const names = row.names || {}; const name = String(names.primary || '').trim();
  const lat = Number(row.lat), lng = Number(row.lng);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const cat = mapOvertureCategory(row);
  if (!cat) return null;
  const addr = Array.isArray(row.addresses) && row.addresses[0] || {};
  const brand = row.brand && row.brand.names && row.brand.names.primary || null;
  const status = row.operating_status || null;
  return {
    source: 'overture', source_id: String(row.id), name: name.slice(0, 255), lat, lng,
    address: addr.freeform ? String(addr.freeform).slice(0, 500) : null, zip: addr.postcode ? String(addr.postcode).slice(0, 20) : null,
    phone: normalizePhone(Array.isArray(row.phones) && row.phones[0]), website: normalizeWebsite(Array.isArray(row.websites) && row.websites[0]),
    hours_display: null, brand, ...cat,
    closed: status === 'permanently_closed' || status === 'temporarily_closed', operating_status: status,
    confidence: Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : null,
    chain: Boolean(brand) && (cat.tags.includes('quick_bite') || CHAIN_NAMES.test(name)),
  };
}
/** Boston active food licence (ODC-PDDL) -> corroboration record; never imported on its own. */
function normalizeBostonLicense(row) {
  const lat = Number(row.latitude), lng = Number(row.longitude);
  const name = String(row.dbaname || row.businessname || '').trim();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) < 1) return null;
  return {source: 'boston_license', source_id: `${row.property_id || ''}:${normalizeName(row.businessname)}`.slice(0, 200), name, alt_name: row.businessname || null, lat, lng,
    address: row.address || null, zip: row.zip || null, phone: normalizePhone(row.dayphn_cleaned), active: String(row.licstatus || '').toLowerCase() === 'active', corroboration_only: true};
}

// ---------------------------------------------------------------- dedupe
/** Same real-world venue? Conservative: ambiguous pairs stay separate (reviewable later). */
function isSameVenue(a, b) {
  if (a.source === b.source && a.source_id && a.source_id === b.source_id) return true;
  if (a.google_place_id && b.google_place_id) return a.google_place_id === b.google_place_id;
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return false;
  const d = haversineM(a, b); if (d > 250) return false;
  const sim = nameSimilarity(a.name, b.name);
  if (d <= 40 && sim >= 0.6) return true;
  if (d <= 120 && sim >= 0.85) return true;
  const pa = digits(a.phone), pb = digits(b.phone);
  if (pa && pa.length === 10 && pa === pb && sim >= 0.4) return true;
  const ha = a.website && websiteHost(a.website), hb = b.website && websiteHost(b.website);
  if (ha && ha === hb && d <= 150 && sim >= 0.3) return true;
  return false;
}
function cellKey(lat, lng) { return Math.floor(lat / 0.0025) + ':' + Math.floor(lng / 0.0033); }
/** Legacy seed rows used source "osm" and slugs ending in the OSM node id.
 * Later expansion rows use source "openstreetmap" and source_id "node/<id>".
 * Treat those as the same OpenStreetMap object so a second ingest cannot insert a twin. */
function osmNodeIds(row) {
  const ids = new Set();
  const add = value => {
    const m = /^(?:node\/)?(\d+)$/.exec(String(value || '').trim());
    if (m) ids.add(m[1]);
  };
  const source = String(row && row.source || '');
  if (source === 'osm' || source === 'openstreetmap') add(row.source_id);
  const place = String(row && row.place_id || '');
  if (place.startsWith('osm:')) add(place.slice(4));
  if (source === 'osm') {
    const slug = /-(\d{6,})$/.exec(String(row.slug || ''));
    if (slug) ids.add(slug[1]);
  }
  for (const link of row && row.links || []) {
    const text = String(link);
    if (text.startsWith('openstreetmap:')) add(text.slice('openstreetmap:'.length));
    else if (text.startsWith('osm:')) add(text.slice(4));
  }
  return ids;
}
class GeoIndex {
  constructor() { this.cells = new Map(); this.osm = new Map(); this.unlocated = []; }
  add(item) {
    for (const id of osmNodeIds(item)) if (!this.osm.has(id)) this.osm.set(id, item);
    if (!Number.isFinite(item.lat) || !Number.isFinite(item.lng)) { this.unlocated.push(item); return; }
    const k = cellKey(item.lat, item.lng); if (!this.cells.has(k)) this.cells.set(k, []); this.cells.get(k).push(item);
  }
  near(lat, lng) {
    const [y, x] = cellKey(lat, lng).split(':').map(Number); const out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const c = this.cells.get((y + dy) + ':' + (x + dx)); if (c) out.push(...c); }
    return out;
  }
}
const SOURCE_RANK = {openstreetmap: 1, overture: 2};
/** Cluster candidate records into venues. Deterministic for a given input order-independent set. */
function clusterCandidates(records) {
  const sorted = records.filter(Boolean).slice().sort((a, b) => (SOURCE_RANK[a.source] || 9) - (SOURCE_RANK[b.source] || 9) || String(a.source_id).localeCompare(String(b.source_id)));
  const index = new GeoIndex(); const clusters = [];
  for (const rec of sorted) {
    let match = null;
    for (const c of index.near(rec.lat, rec.lng)) {
      if (rec.corroboration_only && c.records.every(r => r.corroboration_only)) continue;
      if (c.records.some(r => r.source === rec.source && !r.corroboration_only && !rec.corroboration_only)) {
        if (!isSameVenue(c.primary, rec) || haversineM(c.primary, rec) > 60 || nameSimilarity(c.primary.name, rec.name) < 0.9) continue;
      }
      if (isSameVenue(c.primary, rec)) { match = c; break; }
    }
    if (match) match.records.push(rec);
    else if (!rec.corroboration_only) { const c = {primary: rec, records: [rec], lat: rec.lat, lng: rec.lng}; clusters.push(c); index.add(c); }
  }
  return clusters.map(mergeCluster);
}
function first(records, key) { for (const r of records) if (r[key] != null && r[key] !== '') return r[key]; return null; }
function mergeCluster(c) {
  const recs = c.records.filter(r => !r.corroboration_only), lic = c.records.filter(r => r.corroboration_only);
  const p = recs[0];
  const tags = [...new Set(recs.flatMap(r => r.tags || []))];
  return {
    key: `${p.source}:${p.source_id}`, source: p.source, source_id: p.source_id, name: p.name, lat: p.lat, lng: p.lng,
    type: p.type, cuisine: first(recs, 'cuisine'), tags, address: first(recs, 'address'), zip: first(recs, 'zip'),
    phone: first(recs, 'phone'), website: first(recs, 'website'), hours_display: first(recs, 'hours_display'),
    closed: recs.some(r => r.closed), chain: recs.some(r => r.chain) || isChain(p),
    confidence: Math.max(0, ...recs.map(r => r.confidence || 0)) || null,
    sources: recs.map(r => ({source: r.source, source_id: r.source_id})),
    license_active: lic.some(l => l.active), license_count: lic.length,
  };
}

// ---------------------------------------------------------------- quality gate
const CORPORATE_NAME = /\b(inc|llc|l\.l\.c|corp|corporation|ltd|development|holdings|group sales|management|enterprises|partners|associates|realty|properties)\.?$|\b(group sales|development|holdings)\b/i;
/** 'publish' | 'review' | reject reason string. */
function qualityDecision(v, {includeChains = false, minOvertureConfidence = 0.8} = {}) {
  if (isEscortListing(v)) return 'reject:escort_service';
  if (v.closed) return 'reject:closed';
  if (!v.area) return 'reject:outside_coverage';
  if (!SCENELINK_TYPES.includes(v.type)) return 'reject:category';
  if (v.chain && !includeChains) return 'reject:chain';
  if (v.tags.includes('quick_bite') && !v.website && !v.hours_display) return 'reject:quick_bite_without_details';
  const distinctSources = new Set(v.sources.map(s => s.source)).size;
  if (distinctSources >= 2) return 'publish';
  // Business-entity names and single-source nightlife/music listings (often organisations,
  // festivals or promoters rather than venues) need a second source or a human review.
  if (CORPORATE_NAME.test(v.name)) return v.license_active ? 'publish' : 'review';
  if (['music', 'nightclub', 'entertainment', 'lounge'].includes(v.type)) return v.license_active ? 'publish' : 'review';
  if (v.license_active) return 'publish';
  if (v.source === 'overture' && (v.confidence || 0) >= minOvertureConfidence && (v.website || v.phone)) return 'publish';
  if (v.source === 'openstreetmap' && (v.website || v.phone || v.hours_display) && v.address) return 'publish';
  return 'review';
}

// ---------------------------------------------------------------- existing-venue matching
function matchExisting(v, existingIndex) {
  for (const s of v.sources || []) {
    if (s.source !== 'openstreetmap' && s.source !== 'osm') continue;
    for (const id of osmNodeIds({source: 'openstreetmap', source_id: s.source_id, links: [`${s.source}:${s.source_id}`]})) {
      if (existingIndex.osm && existingIndex.osm.has(id)) return existingIndex.osm.get(id);
    }
  }
  let best = null;
  for (const e of existingIndex.near(v.lat, v.lng)) {
    if (v.sources.some(s => e.links && (e.links.has(`${s.source}:${s.source_id}`) || (s.source === 'openstreetmap' && e.links.has(`osm:${String(s.source_id || '').replace(/^node\//, '')}`))))) return e;
    if (isSameVenue(v, e)) { const sim = nameSimilarity(v.name, e.name); if (!best || sim > best.sim) best = {e, sim}; }
  }
  return best ? best.e : null;
}

// ---------------------------------------------------------------- persistence
function slugFor(v) {
  const base = normalizeName(`${v.name} ${v.area && v.area.city || ''}`).replace(/ /g, '-').slice(0, 70) || 'venue';
  const h = crypto.createHash('sha256').update(`${v.source}:${v.source_id}`).digest('hex').slice(0, 6);
  return `${base}-${h}`;
}
const ATTRIBUTION = {
  openstreetmap: {text: '© OpenStreetMap contributors', license: 'ODbL-1.0', url: 'https://www.openstreetmap.org/copyright'},
  overture: {text: '© Overture Maps Foundation', license: 'CDLA-Permissive-2.0', url: 'https://docs.overturemaps.org/attribution/'},
};
function venueRow(v) {
  const srcs = [...new Set(v.sources.map(s => s.source))];
  return {
    slug: slugFor(v), name: v.name, type: v.type, category: v.type, cuisine: v.cuisine, address: v.address,
    neighborhood: v.area.neighborhood, neighborhood_slug: v.area.neighborhood_slug || null, city: v.area.city, state: 'MA', zip_code: v.zip, lat: +v.lat.toFixed(6), lng: +v.lng.toFixed(6),
    phone: v.phone, website: v.website, hours_display: v.hours_display, tags: v.tags, source: v.source, source_id: v.source_id,
    data_attribution: srcs.map(s => ATTRIBUTION[s]).filter(Boolean),
  };
}
const FILL_FIELDS = ['address', 'zip_code', 'phone', 'website', 'hours_display', 'cuisine'];

/**
 * Idempotent write of one merged venue. New venue: INSERT ... ON CONFLICT (source, source_id).
 * Existing venue: link sources and fill NULL fields only (never overwrite curated data).
 * Returns 'inserted' | 'updated' | 'unchanged' | 'linked'.
 */
async function upsertVenue(db, v, {runId, existing = null, active = true, fill = true} = {}) {
  const row = venueRow(v);
  let venueId, outcome;
  if (existing) {
    venueId = existing.id;
    const sets = [], vals = [venueId];
    if (fill) for (const f of FILL_FIELDS) if ((existing[f] == null || existing[f] === '') && row[f] != null) { vals.push(row[f]); sets.push(`${f} = $${vals.length}`); }
    if (sets.length) {
      await db.query(`UPDATE venues SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
      for (const s of sets) existing[s.split(' ')[0]] = vals[sets.indexOf(s) + 1];
      outcome = 'updated';
    } else outcome = 'linked';
  } else {
    const prior = (await db.query(`SELECT id, ${FILL_FIELDS.join(', ')} FROM venues WHERE source = $1 AND source_id = $2`, [row.source, row.source_id])).rows[0];
    if (prior) {
      venueId = prior.id;
      const sets = [], vals = [venueId];
      for (const f of FILL_FIELDS) if ((prior[f] == null || prior[f] === '') && row[f] != null) { vals.push(row[f]); sets.push(`${f} = $${vals.length}`); }
      if (sets.length) await db.query(`UPDATE venues SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
      outcome = sets.length ? 'updated' : 'unchanged';
    } else {
      const cols = Object.keys(row);
      const vals = cols.map(c => (c === 'tags' || c === 'data_attribution') ? JSON.stringify(row[c]) : row[c]);
      const r = await db.query(
        `INSERT INTO venues (${cols.join(', ')}, is_active, needs_manual_review, price_level, rating, review_count, created_at, updated_at)
         VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')}, $${cols.length + 1}, $${cols.length + 2}, NULL, NULL, NULL, NOW(), NOW())
         ON CONFLICT (source, source_id) WHERE source_id IS NOT NULL DO NOTHING RETURNING id`,
        [...vals, active, !active]);
      if (!r.rows[0]) return upsertVenue(db, v, {runId, existing, active, fill});
      venueId = r.rows[0].id; outcome = 'inserted';
    }
  }
  for (const s of v.sources) {
    await db.query(`INSERT INTO venue_source_links (venue_id, source, source_id, run_id) VALUES ($1, $2, $3, $4)
      ON CONFLICT (source, source_id) DO UPDATE SET last_seen_at = NOW(), run_id = EXCLUDED.run_id`, [venueId, s.source, s.source_id, runId || null]);
  }
  if (v.google_place_id && PLACE_ID.test(v.google_place_id)) {
    const g = await db.query(`UPDATE venues SET google_place_id = $2, google_place_id_checked_at = NOW(), photo_source = COALESCE(photo_source, 'google_live')
      WHERE id = $1 AND google_place_id IS NULL RETURNING id`, [venueId, v.google_place_id]);
    if (g.rows.length && outcome === 'unchanged') outcome = 'updated';
    if (g.rows.length && outcome === 'linked') outcome = 'updated';
  }
  return {venueId, outcome};
}

// ---------------------------------------------------------------- Google (IDs only)
const PLACE_ID = /^[A-Za-z0-9_-]{10,300}$/;
class GooglePlacesClient {
  /** apiKey is read by the caller from env and never logged or returned. */
  constructor({apiKey = null, budget, limiter = rateLimiter(5), fetchImpl = globalThis.fetch} = {}) {
    if (!budget) throw new Error('budget required');
    Object.defineProperty(this, 'key', {value: apiKey || null, enumerable: false});
    this.budget = budget; this.limiter = limiter; this.fetch = fetchImpl; this.stubbed = 0;
  }
  get live() { return Boolean(this.key); }
  async call(sku, url, init) {
    this.budget.charge(sku);
    if (!this.live) { this.stubbed++; return null; }
    await this.limiter();
    const res = await this.fetch(url, {...init, headers: {...(init.headers || {}), 'X-Goog-Api-Key': this.key}});
    if (!res.ok) { const err = new Error(`Places HTTP ${res.status}`); err.status = res.status; throw err; }
    return res.json();
  }
  /** Free SKU: field mask places.id only. Returns place IDs (storable indefinitely). */
  async textSearchIds({textQuery, lat, lng, radius = 150, pageSize = 1, includedType = null, pageToken = null}) {
    const body = {textQuery, pageSize, locationBias: {circle: {center: {latitude: lat, longitude: lng}, radius}}};
    if (includedType) body.includedType = includedType;
    if (pageToken) body.pageToken = pageToken;
    const j = await this.call('text_search_ids_only', 'https://places.googleapis.com/v1/places:searchText', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Goog-FieldMask': 'places.id,nextPageToken'}, body: JSON.stringify(body)});
    if (!j) return {ids: [], nextPageToken: null};
    return {ids: (j.places || []).map(p => p.id).filter(id => PLACE_ID.test(id)), nextPageToken: j.nextPageToken || null};
  }
  /** Paid (Pro) transient check used ONLY to confirm a match. The response is never stored. */
  async verifyMatch(placeId, candidate) {
    if (!PLACE_ID.test(placeId)) return {ok: false, reason: 'bad_id'};
    const j = await this.call('place_details_pro', `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
      method: 'GET', headers: {'X-Goog-FieldMask': 'id,displayName,location,businessStatus'}});
    if (!j) return {ok: null, reason: 'stubbed'};
    const name = j.displayName && j.displayName.text, loc = j.location || {};
    const sim = nameSimilarity(name, candidate.name);
    const d = Number.isFinite(loc.latitude) ? haversineM({lat: loc.latitude, lng: loc.longitude}, candidate) : Infinity;
    if (j.businessStatus && j.businessStatus !== 'OPERATIONAL') return {ok: false, reason: 'not_operational'};
    return {ok: sim >= 0.6 && d <= 150, reason: sim >= 0.6 ? (d <= 150 ? 'match' : 'too_far') : 'name_mismatch'};
  }
}

// ---------------------------------------------------------------- estimate
function estimate({newVenues, existingToMatch = 0, tiles = 0, discoveryQueriesPerTile = 0, pagesPerQuery = 1, verify = true, monthlyPhotoViews = 0, monthlyNewVenues = 0, qps = 5}) {
  const matchCalls = newVenues + existingToMatch;
  const calls = {
    text_search_ids_only: matchCalls + tiles * discoveryQueriesPerTile * pagesPerQuery,
    place_details_pro: verify ? matchCalls : 0,
  };
  const oneTime = {calls, list_usd: 0, with_free_tier_usd: 0};
  for (const [k, n] of Object.entries(calls)) { oneTime.list_usd += skuCost(k, n); oneTime.with_free_tier_usd += skuCost(k, n, {useFreeTier: true}); }
  const totalCalls = Object.values(calls).reduce((a, b) => a + b, 0);
  const monthly = {
    refresh_calls: {text_search_ids_only: monthlyNewVenues, place_details_pro: verify ? monthlyNewVenues : 0, place_details_ids_only: Math.ceil((newVenues + existingToMatch) / 12)},
    photo_media_calls: monthlyPhotoViews,
  };
  monthly.list_usd = skuCost('place_details_pro', monthly.refresh_calls.place_details_pro) + skuCost('place_photo', monthlyPhotoViews);
  monthly.with_free_tier_usd = skuCost('place_details_pro', monthly.refresh_calls.place_details_pro, {useFreeTier: true}) + skuCost('place_photo', monthlyPhotoViews, {useFreeTier: true});
  const r2 = x => Math.round(x * 100) / 100;
  oneTime.list_usd = r2(oneTime.list_usd); oneTime.with_free_tier_usd = r2(oneTime.with_free_tier_usd);
  return {one_time: oneTime, monthly, runtime_minutes: Math.ceil(totalCalls / qps / 60)};
}

module.exports = {
  GOOGLE_SKUS, skuCost, Budget, BudgetExceededError, rateLimiter,
  normalizeName, nameSimilarity, haversineM, normalizePhone, normalizeWebsite, websiteHost,
  loadAreas, assignArea, discoveryTiles, inPolygons,
  SCENELINK_TYPES, mapOsmCategory, mapOvertureCategory, isChain,
  normalizeOsm, normalizeOverture, normalizeBostonLicense, normalizeOsmHours,
  isSameVenue, GeoIndex, clusterCandidates, qualityDecision, matchExisting, osmNodeIds,
  slugFor, venueRow, upsertVenue, ATTRIBUTION, GooglePlacesClient, estimate, PLACE_ID,
};
