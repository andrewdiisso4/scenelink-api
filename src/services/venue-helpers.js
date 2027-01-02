/**
 * Venue import/enrichment helpers.
 * Pure functions where possible; DB-touching functions take a pool client.
 */
const fs = require('fs');
const path = require('path');
const {fieldEvidence, generatedDescription} = require('./venue-facts');
const { isEscortListing } = require('./escort-listing-filter');
// Postgres rejects a regex repetition above 255, and the photo proxy only serves
// a Places resource name or the live "latest" lookup for a place id of that length.
const PHOTO_RESOURCE = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;
const LATEST_PHOTO = /^places\/[A-Za-z0-9_-]{10,255}\/photos\/latest$/;
const PLACE_ID = /^[A-Za-z0-9_-]{10,255}$/;
let licensedCache;
// Non-owner photos that may only be shown next to their credit and a report link.
const CREDITED_PHOTO_KINDS = new Set(['venue_website', 'wikimedia_commons', 'flickr_cc', 'mapillary']);
// Licenses a reused Creative Commons Flickr photo may carry: attribution or public domain only (never NC/ND).
const OPEN_PHOTO_LICENSE = /^(CC BY(-SA)? [1-4]\.0|CC0 1\.0|Public Domain Mark 1\.0)$/;

/** A stored URL is a navigation link, never evidence of inventory or a booking.
 * These helpers do not fetch URLs or claim that a provider currently accepts bookings.
 * Keep them shared by discovery and both concierge paths so page choice cannot revive
 * legacy seeded metrics or misleading reservation_live flags.
 */
function safePublicHttps(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(text)) return null;
  let url;
  try { url = new URL(text); } catch (_) { return null; }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
  if (!host.includes('.') || host.includes(':') || /^[\d.]+$/.test(host) || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) return null;
  return url.href;
}
function publicVenueImage(value) {
  // The only relative image route emitted by the canonical catalog is its own
  // Google-photo proxy. Do not accept arbitrary protocol-relative/local URLs.
  if (typeof value === 'string' && /^\/api\/photo\?/.test(value) && !/[\u0000-\u0020\u007f\\]/.test(value)) return value;
  const safe = safePublicHttps(value);
  if (!safe) return null;
  const host = new URL(safe).hostname.toLowerCase().replace(/\.$/, '');
  if (['unsplash.com','pexels.com'].some(domain => host === domain || host.endsWith('.' + domain))) return null;
  return safe;
}
function photoProxyName(url) {
  try {
    const parsed = new URL(url, 'https://scenelink.local');
    if (parsed.pathname !== '/api/photo') return '';
    return parsed.searchParams.get('name') || '';
  } catch (_) { return ''; }
}
/** A URL the public catalog will actually hand to an <img>, using the same
 *  acceptance rules as the photo proxy and the list/detail thumbnail SQL. */
function displayableImageUrl(value) {
  const safe = publicVenueImage(value);
  if (!safe || /placeholder-/i.test(safe)) return null;
  if (safe.startsWith('/api/photo?') || safe.includes('/api/photo?')) {
    const name = photoProxyName(safe);
    if (!PHOTO_RESOURCE.test(name) && !LATEST_PHOTO.test(name)) return null;
  }
  return safe;
}
function googlePhotoUrl(row) {
  if (Array.isArray(row.google_photo_names)) {
    const name = row.google_photo_names.find(item => typeof item === 'string' && PHOTO_RESOURCE.test(item));
    if (name) return '/api/photo?name=' + name + '&w=600';
  }
  if (row && row.photo_source === 'google_live' && PLACE_ID.test(String(row.google_place_id || ''))) {
    return '/api/photo?name=places/' + row.google_place_id + '/photos/latest&w=600';
  }
  return null;
}
function identityText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}
function coordinate(value, limit) {
  if (typeof value === 'string') {
    value = value.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}
function licensedRegistry() {
  if (licensedCache) return licensedCache;
  try {
    licensedCache = JSON.parse(fs.readFileSync(path.join(__dirname, '../../web/frontend/images/venues/licensed-photos.json'), 'utf8'));
  } catch (_) { licensedCache = {}; }
  return licensedCache;
}
function licensedPhotoIds() {
  return Object.keys(licensedRegistry()).filter(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
}
/** Same identity check the browser uses before it will show a licensed photo. */
function licensedPhotoFor(row) {
  if (!row || row.is_active === false || !Object.hasOwn(licensedRegistry(), row.id)) return null;
  const photo = licensedRegistry()[row.id];
  if (!photo || ['name','address','city'].some(key => identityText(row[key]) !== identityText(photo[key]))) return null;
  const lat = coordinate(row.lat, 90), lng = coordinate(row.lng, 180);
  if (lat === null || lng === null || Math.abs(lat - photo.lat) > 0.000001 || Math.abs(lng - photo.lng) > 0.000001) return null;
  return photo;
}
/** A credited third-party photo (venue website, Wikimedia Commons, Creative Commons Flickr photo or Mapillary street view).
 *  Returns null unless the stored credit is complete, so no surface can show it uncredited. */
function creditedPhotoFor(row) {
  const credit = row && row.photo_credit;
  if (!credit || typeof credit !== 'object' || Array.isArray(credit) || row.is_active === false) return null;
  const kind = credit.kind;
  if (!CREDITED_PHOTO_KINDS.has(kind)) return null;
  if (row.photo_source != null && row.photo_source !== kind) return null;
  let url;
  if (kind === 'mapillary') {
    // Mapillary CDN links expire; the API resolves the stored image id at view time.
    // Hidden until the proxy is configured, so cards never point at a 503.
    if (!process.env.MAPILLARY_CLIENT_TOKEN) return null;
    url = /^[0-9]{5,20}$/.test(String(credit.image_id || '')) ? '/api/street-photo/' + credit.image_id : null;
  } else {
    url = publicVenueImage(credit.url);
    if (url && url.startsWith('/')) url = null;
  }
  const source = safePublicHttps(credit.source_url || credit.source);
  if (!url || !source) return null;
  const text = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300) : '';
  const out = {
    kind, url, source_url: source, source,
    credit_text: kind === 'venue_website' ? 'Photo via venue website'
      : kind === 'mapillary' ? 'Street view © Mapillary contributors, CC BY-SA 4.0'
      : kind === 'flickr_cc' ? 'Photo via Flickr (Creative Commons)' : 'Photo via Wikimedia Commons',
    street_view: kind === 'mapillary',
    title: text(credit.title) || null,
    author: text(credit.author) || null,
    license: text(credit.license) || null,
    license_url: safePublicHttps(credit.license_url) || null,
    observed_at: /^\d{4}-\d{2}-\d{2}$/.test(String(credit.observed_at || '')) ? credit.observed_at : null,
    report_url: '/contact.html?subject=photo&venue=' + encodeURIComponent(String(row.slug || row.id || '')),
  };
  if (kind !== 'venue_website' && (!out.author || !out.license)) return null;
  // A Flickr photo is reusable only under an attribution or public-domain license, credited to its flickr.com page.
  if (kind === 'flickr_cc' && (!OPEN_PHOTO_LICENSE.test(out.license) || !/^https:\/\/(www\.)?flickr\.com\/photos\//.test(source))) return null;
  return out;
}
/** SQL select for the stored credit. Reads the column once discoverySchema has seen it
 *  (migration 044); older schemas get NULL, so no per-row to_jsonb on list paths. */
function photoCreditSQL(alias = 'v', schema = null) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid SQL alias');
  return schema && schema.photo_credit ? `${alias}.photo_credit AS photo_credit` : 'NULL::jsonb AS photo_credit';
}
/** Admin cover choice (venues.admin_photo). cover: put one of the venue's own real photos first.
 *  suppress: drop one bad photo from every image field. Never touches stored image columns. */
function applyAdminPhoto(row) {
  const choice = row && row.admin_photo;
  if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return row;
  const target = displayableImageUrl(choice.url);
  if (!target) return row;
  const out = {...row};
  if (choice.mode === 'cover') { out.thumbnail_url = target; return out; }
  if (choice.mode !== 'suppress') return row;
  for (const key of ['image_url','cover_image_url','venue_image','thumbnail_url']) {
    if (displayableImageUrl(out[key]) === target) out[key] = null;
  }
  if (Array.isArray(out.image_urls)) out.image_urls = out.image_urls.filter(u => displayableImageUrl(u) !== target);
  if (googlePhotoUrl(out) === target) { out.google_photo_names = null; if (out.photo_source === 'google_live') out.photo_source = null; }
  const credited = creditedPhotoFor(out);
  if (credited && credited.url === target) out.photo_credit = null;
  return out;
}
function publicPhoto(row) {
  row = applyAdminPhoto(row);
  const source = row || {};
  const thumb = displayableImageUrl(source.thumbnail_url);
  const google = googlePhotoUrl(source);
  const stored = ['image_url','cover_image_url','venue_image'].map(key => displayableImageUrl(source[key])).find(Boolean) || null;
  const extra = Array.isArray(source.image_urls) ? source.image_urls.map(displayableImageUrl).find(Boolean) : null;
  const licensed = licensedPhotoFor(source);
  const credited = creditedPhotoFor(source);
  const url = thumb || google || stored || extra || (licensed ? licensed.url : null) || (credited ? credited.url : null);
  // A street view near the venue is shown with its label but is not a photo of the venue itself.
  const streetOnly = Boolean(credited && url === credited.url && credited.street_view);
  return {url: url || null, has_real_photo: Boolean(url) && !streetOnly, licensed: licensed && url === licensed.url ? licensed : null,
    credited: credited && url === credited.url ? credited : null};
}
function venueHasDisplayablePhoto(row) {
  return publicPhoto(row).has_real_photo;
}
function providerFromUrl(url) {
  if (!url) return null;
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  const matches = domain => host === domain || host.endsWith('.' + domain);
  if (matches('opentable.com')) return 'OpenTable';
  if (matches('resy.com')) return 'Resy';
  if (matches('exploretock.com') || matches('tock.com')) return 'Tock';
  if (matches('sevenrooms.com')) return 'SevenRooms';
  return 'External site';
}
function prefillBookingUrl(url, { party, date, time } = {}) {
  if (!url) return null;
  let parsed;
  try { parsed = new URL(url); } catch (_) { return url; }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const matches = domain => host === domain || host.endsWith('.' + domain);
  const partySize = Number.isInteger(party) && party >= 1 && party <= 99 ? String(party) : null;
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  const clock = typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : null;
  if (partySize) {
    if (matches('opentable.com') && !parsed.searchParams.has('covers')) parsed.searchParams.set('covers', partySize);
    if (matches('resy.com') && !parsed.searchParams.has('seats')) parsed.searchParams.set('seats', partySize);
    if ((matches('exploretock.com') || matches('tock.com')) && !parsed.searchParams.has('size')) parsed.searchParams.set('size', partySize);
    if (matches('sevenrooms.com') && !parsed.searchParams.has('party_size')) parsed.searchParams.set('party_size', partySize);
  }
  if (day) {
    if (matches('resy.com') && !parsed.searchParams.has('date')) parsed.searchParams.set('date', day);
    if ((matches('exploretock.com') || matches('tock.com')) && !parsed.searchParams.has('date')) parsed.searchParams.set('date', day);
    if (matches('sevenrooms.com') && !parsed.searchParams.has('date')) parsed.searchParams.set('date', day);
    if (matches('opentable.com') && clock && !parsed.searchParams.has('dateTime')) parsed.searchParams.set('dateTime', day + 'T' + clock);
  }
  if (clock && (matches('exploretock.com') || matches('tock.com')) && !parsed.searchParams.has('time')) parsed.searchParams.set('time', clock);
  return parsed.href;
}
function bookingLink(row = {}) {
  const url = ['reservation_url','opentable_url','resy_url'].map(key => safePublicHttps(row[key])).find(Boolean) || null;
  const provider = url ? providerFromUrl(url) : null;
  return {status:url ? 'external_link' : 'not_available',url,provider,
    requires_external_confirmation:true,reservation_confirmed:false};
}
function availableVenueSQL(alias = 'v') {
  const column = key => alias ? alias + '.' + key : key;
  return `${column('is_active')} IS TRUE AND COALESCE(${column('business_status')},'') NOT ILIKE 'CLOSED%'
    AND lower(COALESCE(${column('business_status')},'')) NOT IN ('temporarily_closed','permanently_closed')`;
}
function publicFieldEvidence(row) {
  return fieldEvidence(row || {}, safePublicHttps);
}

function publicVenue(row) {
  row = applyAdminPhoto(row);
  const venue = {...row};
  delete venue.admin_photo;
  // Operator review notes are not public venue content.
  delete venue.duplicate_review; delete venue.duplicate_of;
  const evidence = fieldEvidence(row, safePublicHttps);
  venue.field_provenance = evidence;
  venue.reviewed_fields = Object.keys(evidence).sort();
  // Legacy imports and schema defaults assigned $$ when price was unknown.
  // A source name, claimed listing, or a photo enrichment is not price evidence.
  if (!evidence.price_level || !Number.isInteger(row.price_level) || row.price_level < 1 || row.price_level > 4) {
    venue.price_level = null; venue.price_label = null; venue.price_status = 'unknown';
  } else {
    venue.price_level = row.price_level; venue.price_label = '$'.repeat(row.price_level); venue.price_status = 'source_checked';
  }
  if (generatedDescription(row)) venue.description = null;
  for (const key of ['website','reservation_url','opentable_url','resy_url','yelp_url','google_maps_url']) {
    if (Object.hasOwn(venue,key)) venue[key] = safePublicHttps(venue[key]);
  }
  for (const key of ['image_url','cover_image_url','venue_image','thumbnail_url']) {
    if (Object.hasOwn(venue,key)) venue[key] = displayableImageUrl(venue[key]);
  }
  if (Object.hasOwn(venue,'image_urls')) venue.image_urls = Array.isArray(venue.image_urls) ? venue.image_urls.map(displayableImageUrl).filter(Boolean) : [];
  // A licensed photo is rendered with its own credit. Do not copy that URL
  // into an image field that cards show without attribution.
  // Credited website/Commons/street-view photos travel only in photo_credit, with their credit.
  if (Object.hasOwn(venue,'photo_credit')) venue.photo_credit = creditedPhotoFor(row);
  if (Object.hasOwn(venue,'thumbnail_url') && !venue.thumbnail_url) {
    const derived = publicPhoto(venue);
    if (derived.url && !derived.licensed && !derived.credited) venue.thumbnail_url = derived.url;
  }
  delete venue.hidden_reason;
  if (Object.hasOwn(venue,'has_real_photo')) venue.has_real_photo = venueHasDisplayablePhoto(venue);
  const booking = bookingLink(venue);
  // Legacy imports manufactured these values. Until a separately reviewed factual
  // aggregate exists, neither consumers nor recommendation models receive them.
  return {...venue,rating:null,review_count:null,buzz_score:null,going_count:null,friends_going:null,
    trending:null,featured:null,spotlight:null,why_hot:null,score:null,is_open_now:null,
    metrics_status:'unverified',source_verification_status:venue.source ? 'source_record_unverified' : 'unknown',
    reservation_url:booking.url,reservation_provider:booking.provider,reservation_live:null,
    reservation_is_confirmed:false,booking};
}

/** Keep saved identities visible even when a catalog entry has been withdrawn. */
function savedVenue(row) {
  const available = row.venue_available === true;
  const venue = publicVenue({...row,...(!available ? {reservation_url:null,opentable_url:null,resy_url:null,website:null} : {})});
  return {...venue,venue_rating:null,venue_available:available,venue_status:available ? 'available' : 'unavailable'};
}

function slugify(s) {
  return String(s || '').toLowerCase()
    .replace(/['"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, 80);
}

function uniqueSlug(base) {
  const suffix = Math.random().toString(36).substring(2, 7);
  return (base || 'venue') + '-' + suffix;
}

function toBool(v) {
  if (v === true || v === false) return v;
  if (v == null) return null;
  const s = String(v).toLowerCase().trim();
  if (['true','1','yes','y'].includes(s)) return true;
  if (['false','0','no','n'].includes(s)) return false;
  return null;
}

function toNum(v) {
  if (v == null || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseVibeTags(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  const s = String(v).trim();
  if (!s) return [];
  // try JSON first
  try {
    const j = JSON.parse(s);
    if (Array.isArray(j)) return j.map(x => String(x).trim()).filter(Boolean);
  } catch(_) {}
  // csv / pipe / semicolon
  return s.split(/[,|;]/).map(x => x.trim()).filter(Boolean);
}

/**
 * Normalize one CSV row (with loose columns) into a venue payload.
 */
function normalizeCsvRow(row) {
  const pick = (...keys) => {
    for (const k of keys) {
      if (row[k] != null && row[k] !== '') return row[k];
      const lower = Object.keys(row).find(kk => kk.toLowerCase() === k.toLowerCase());
      if (lower && row[lower] != null && row[lower] !== '') return row[lower];
    }
    return null;
  };

  const name = String(pick('name','venue','title') || '').trim();
  const address = String(pick('address','street') || '').trim();
  const city = String(pick('city') || '').trim();
  const state = String(pick('state') || '').trim();
  const neighborhood = String(pick('neighborhood','nbhd') || '').trim() || null;
  const category = String(pick('category','type') || '').trim() || null;
  const description = String(pick('description','desc') || '').trim() || null;
  const lat = toNum(pick('latitude','lat'));
  const lng = toNum(pick('longitude','lng','lon'));
  const phone = String(pick('phone','tel') || '').trim() || null;
  const website = String(pick('website','website_url','url','site') || '').trim() || null;
  const reservation = String(pick('reservation_url','reservations','book') || '').trim() || null;
  const image = String(pick('image_url','image','photo','cover_image_url') || '').trim() || null;
  const hours = pick('hours','hours_display','hours_json');
  const price_level = toNum(pick('price_level','price'));
  const source = String(pick('source') || 'csv').trim();
  const external_id = pick('external_id','ext_id') || null;
  const vibe_tags = parseVibeTags(pick('vibe_tags','vibes','tags'));
  const type = inferType(category);

  return {
    name, address, city, state, neighborhood, category, description,
    lat, lng, phone, website, reservation_url: reservation, image_url: image,
    hours_raw: hours, price_level, source, external_id: external_id ? String(external_id) : null,
    vibe_tags, type
  };
}

function inferType(category) {
  if (!category) return 'restaurant';
  const c = String(category).toLowerCase();
  if (/bar|lounge|pub|brewery|cocktail|tavern|speakeasy/.test(c)) return 'bar';
  if (/club|nightclub/.test(c)) return 'club';
  if (/cafe|coffee|bakery|patisserie/.test(c)) return 'cafe';
  if (/music|concert|theater|theatre|arena|venue|hall|stage/.test(c)) return 'music';
  if (/event|festival|attraction/.test(c)) return 'event';
  return 'restaurant';
}

/**
 * Validate a normalized payload. Returns an array of errors (empty if valid).
 */
function validateVenue(v) {
  const errors = [];
  if (!v.name) errors.push('name is required');
  if (v.lat != null && (v.lat < -90 || v.lat > 90)) errors.push('latitude out of range');
  if (v.lng != null && (v.lng < -180 || v.lng > 180)) errors.push('longitude out of range');
  if (v.website && !/^https?:\/\//i.test(v.website)) errors.push('website must start with http(s)://');
  return errors;
}

/**
 * Compute data quality score 0-100 and status label.
 */
function computeQuality(v) {
  let score = 0;
  if (v.name) score += 10;
  if (v.address) score += 15;
  if (v.lat != null && v.lng != null) score += 20;
  if (v.category) score += 10;
  if (v.neighborhood) score += 10;
  if (v.image_url) score += 10;
  if (v.website) score += 10;
  if (v.phone) score += 5;
  if (v.description) score += 5;
  if (v.vibe_tags && v.vibe_tags.length) score += 5;

  let status = 'complete';
  if (v.lat == null || v.lng == null) status = 'needs_coordinates';
  else if (!v.category) status = 'needs_category';
  else if (!v.image_url) status = 'needs_image';
  else if (!v.neighborhood) status = 'needs_neighborhood';
  else if (!v.vibe_tags || !v.vibe_tags.length) status = 'needs_vibe_tags';
  if (score < 40) status = 'low_quality';
  return { score, status };
}

/**
 * Upsert a venue row. Dedupe strategy (in order):
 *   1. osm_id + osm_type
 *   2. source + external_id
 *   3. exact nonempty name + city + street address (never empty neighborhood)
 * Returns { action: 'inserted'|'updated'|'skipped', id, slug }
 */
async function upsertVenue(pool, v, opts = {}) {
  if (isEscortListing(v)) return { action: 'skipped', reason: 'escort_service' };
  const { ifExists = 'update' } = opts; // 'update' | 'skip'

  // Compose final record
  const vibe = Array.isArray(v.vibe_tags) ? v.vibe_tags : [];
  const quality = computeQuality(v);
  const hours_display = typeof v.hours_raw === 'string' ? v.hours_raw : null;
  const hours_json = (v.hours_raw && typeof v.hours_raw === 'object') ? v.hours_raw : null;

  // 1. Try match by OSM
  let existing = null;
  if (v.osm_id && v.osm_type) {
    const r = await pool.query('SELECT id, slug FROM venues WHERE osm_id=$1 AND osm_type=$2 LIMIT 1', [v.osm_id, v.osm_type]);
    existing = r.rows[0] || null;
  }
  // 2. Try match by external_id + source
  if (!existing && v.external_id && v.source) {
    const r = await pool.query('SELECT id, slug FROM venues WHERE external_id=$1 AND source=$2 LIMIT 1', [v.external_id, v.source]);
    existing = r.rows[0] || null;
  }
  // 3. Same-brand branches must not merge merely because neighborhoods match.
  if (!existing && v.name && String(v.city || '').trim() && String(v.address || '').trim()) {
    const r = await pool.query(
      `SELECT id, slug FROM venues
       WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))
         AND LOWER(TRIM(COALESCE(city,''))) = LOWER(TRIM($2))
         AND LOWER(TRIM(COALESCE(address,''))) = LOWER(TRIM($3))
       LIMIT 1`,
      [v.name, v.city, v.address]
    );
    existing = r.rows[0] || null;
  }

  if (existing) {
    if (ifExists === 'skip') {
      return { action: 'skipped', id: existing.id, slug: existing.slug };
    }
    // Update — only overwrite fields with non-null incoming values
    await pool.query(
      `UPDATE venues SET
         name            = COALESCE($2, name),
         address         = COALESCE($3, address),
         neighborhood    = COALESCE($4, neighborhood),
         city            = COALESCE($5, city),
         state           = COALESCE($6, state),
         lat             = COALESCE($7, lat),
         lng             = COALESCE($8, lng),
         category        = COALESCE($9, category),
         type            = COALESCE($10, type),
         description     = COALESCE($11, description),
         phone           = COALESCE($12, phone),
         website         = COALESCE($13, website),
         reservation_url = COALESCE($14, reservation_url),
         image_url       = COALESCE($15, image_url),
         cover_image_url = COALESCE($15, cover_image_url),
         hours_display   = COALESCE($16, hours_display),
         hours_json      = COALESCE($17, hours_json),
         price_level     = COALESCE($18, price_level),
         vibe_tags       = CASE WHEN jsonb_array_length(COALESCE(vibe_tags,'[]'::jsonb)) = 0
                                THEN $19::jsonb ELSE vibe_tags END,
         source          = COALESCE($20, source),
         external_id     = COALESCE($21, external_id),
         osm_id          = COALESCE($22, osm_id),
         osm_type        = COALESCE($23, osm_type),
         osm_tags        = COALESCE($24, osm_tags),
         data_quality    = $25,
         data_quality_score = $26,
         updated_at      = NOW()
       WHERE id=$1`,
      [
        existing.id, v.name, v.address, v.neighborhood, v.city, v.state,
        v.lat, v.lng, v.category, v.type, v.description, v.phone, v.website,
        v.reservation_url, v.image_url, hours_display, hours_json,
        v.price_level, JSON.stringify(vibe), v.source, v.external_id,
        v.osm_id || null, v.osm_type || null,
        v.osm_tags ? JSON.stringify(v.osm_tags) : null,
        quality.status, quality.score
      ]
    );
    return { action: 'updated', id: existing.id, slug: existing.slug };
  }

  // Insert
  const slug = uniqueSlug(slugify(v.name + ' ' + (v.city || '')));
  const r = await pool.query(
    `INSERT INTO venues (
       slug, name, type, category, address, neighborhood, city, state,
       lat, lng, description, phone, website, reservation_url,
       image_url, cover_image_url, hours_display, hours_json,
       price_level, vibe_tags, source, external_id,
       osm_id, osm_type, osm_tags, data_quality, data_quality_score,
       is_active, created_at, updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17,
             $18,$19,$20,$21,$22,$23,$24,$25,$26,true,NOW(),NOW())
     RETURNING id, slug`,
    [
      slug, v.name, v.type || 'restaurant', v.category || null,
      v.address || null, v.neighborhood || null, v.city || null, v.state || null,
      v.lat, v.lng, v.description || null, v.phone || null, v.website || null,
      v.reservation_url || null, v.image_url || null,
      hours_display, hours_json,
      v.price_level ?? null, JSON.stringify(vibe), v.source || 'csv', v.external_id || null,
      v.osm_id || null, v.osm_type || null,
      v.osm_tags ? JSON.stringify(v.osm_tags) : null,
      quality.status, quality.score
    ]
  );
  return { action: 'inserted', id: r.rows[0].id, slug: r.rows[0].slug };
}

module.exports = {
  safePublicHttps, publicVenueImage, displayableImageUrl, publicPhoto, applyAdminPhoto, creditedPhotoFor, licensedPhotoFor, googlePhotoUrl, photoCreditSQL, licensedPhotoIds, venueHasDisplayablePhoto, bookingLink, prefillBookingUrl, providerFromUrl, publicFieldEvidence, publicVenue, savedVenue, availableVenueSQL,
  slugify, uniqueSlug, toBool, toNum, parseVibeTags,
  normalizeCsvRow, validateVenue, computeQuality, upsertVenue, inferType
};
