'use strict';

// Reviewable venue enrichment. Never writes the public venues table.
const FIELDS = ['hours', 'address', 'price', 'phone', 'website', 'photos', 'categories', 'reservation_link'];

function normName(value) {
  return String(value || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function namesMatch(a, b) {
  const left = normName(a), right = normName(b);
  return !!left && left === right;
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function hasHours(venue) {
  const json = venue && venue.hours_json;
  if (json && typeof json === 'object' && Array.isArray(json.periods) && json.periods.length) return true;
  return typeof venue?.hours_display === 'string' && venue.hours_display.trim().length > 0;
}

function hasStreetAddress(venue) {
  return typeof venue?.address === 'string' && /\d/.test(venue.address) && venue.address.trim().length > 4;
}

function hasPrice(venue) {
  return Number.isInteger(venue?.price_level) && venue.price_level >= 1 && venue.price_level <= 4;
}

function hasPhoto(venue) {
  if (venue?.has_real_photo === true) return true;
  if (Array.isArray(venue?.google_photo_names) && venue.google_photo_names.length) return true;
  const url = venue?.image_url || venue?.cover_image_url;
  return typeof url === 'string' && /^https:\/\//.test(url) && !/unsplash\.com|pexels\.com|placeholder-/i.test(url);
}

function hasReservation(venue) {
  return ['reservation_url', 'opentable_url', 'resy_url'].some(key => typeof venue?.[key] === 'string' && /^https:\/\//.test(venue[key]));
}

function present(venue) {
  return {
    hours: hasHours(venue),
    address: hasStreetAddress(venue),
    price: hasPrice(venue),
    phone: digits(venue?.phone).length >= 10,
    website: typeof venue?.website === 'string' && /^https?:\/\//.test(venue.website),
    photos: hasPhoto(venue),
    categories: Boolean(venue?.category || venue?.cuisine || venue?.type),
    reservation_link: hasReservation(venue),
  };
}

function neighborhoodOf(venue) {
  const name = typeof venue?.neighborhood === 'string' ? venue.neighborhood.trim() : '';
  return name || 'Unspecified';
}

function closedSignal(venue) {
  const status = String(venue?.business_status || '').toLowerCase().replace(/\s+/g, '_');
  return status.startsWith('closed') || status === 'temporarily_closed' || status === 'permanently_closed';
}

function dedupeKey(venue) {
  const name = normName(venue?.name);
  if (!name) return null;
  const phone = digits(venue?.phone);
  if (phone.length >= 10) return `${name}|phone|${phone.slice(-10)}`;
  const address = normName(venue?.address);
  if (address) return `${name}|addr|${address}`;
  const lat = Number(venue?.lat), lng = Number(venue?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng)) return `${name}|geo|${lat.toFixed(3)},${lng.toFixed(3)}`;
  return null;
}

function duplicateGroups(venues) {
  const buckets = new Map();
  for (const venue of venues) {
    const key = dedupeKey(venue);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(venue);
  }
  return [...buckets.values()].filter(group => group.length > 1).map(group => ({
    key: dedupeKey(group[0]),
    needs_review: true,
    venues: group.map(venue => ({id: venue.id || null, slug: venue.slug || null, name: venue.name})),
  }));
}

function missingReport(venues) {
  const by = {};
  for (const venue of venues) {
    const neighborhood = neighborhoodOf(venue);
    if (!by[neighborhood]) {
      by[neighborhood] = {venues: 0, missing: Object.fromEntries(FIELDS.map(field => [field, []]))};
    }
    const bucket = by[neighborhood];
    bucket.venues += 1;
    const flags = present(venue);
    for (const field of FIELDS) {
      if (!flags[field]) bucket.missing[field].push({id: venue.id || null, slug: venue.slug || null, name: venue.name || ''});
    }
  }
  return {venue_count: venues.length, fields: FIELDS, by_neighborhood: by};
}

function priceFromGoogle(level) {
  const map = {PRICE_LEVEL_INEXPENSIVE:1, PRICE_LEVEL_MODERATE:2, PRICE_LEVEL_EXPENSIVE:3, PRICE_LEVEL_VERY_EXPENSIVE:4, PRICE_LEVEL_FREE:1};
  return map[level] || null;
}

function priceFromMarks(value) {
  const marks = String(value || '').trim();
  return /^\${1,4}$/.test(marks) ? marks.length : null;
}

function field(name, value, source, verifiedAt, sourceUrl) {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return null;
  return {field: name, value, source, verified: true, verified_at: verifiedAt, source_url: sourceUrl || null};
}

function googleRecord(venue, place, verifiedAt) {
  if (!place || typeof place !== 'object') return null;
  const title = place.displayName && typeof place.displayName === 'object' ? place.displayName.text : place.displayName;
  if (!namesMatch(venue.name, title)) return null;
  const sourceUrl = typeof place.googleMapsUri === 'string' ? place.googleMapsUri : null;
  const hours = place.regularOpeningHours && Array.isArray(place.regularOpeningHours.periods) ? {periods: place.regularOpeningHours.periods} : null;
  const photos = Array.isArray(place.photos) ? place.photos.map(photo => photo && photo.name).filter(name => typeof name === 'string' && name.startsWith('places/')) : [];
  const fields = [
    field('address', place.formattedAddress, 'google_places', verifiedAt, sourceUrl),
    field('phone', place.nationalPhoneNumber, 'google_places', verifiedAt, sourceUrl),
    field('website', place.websiteUri, 'google_places', verifiedAt, sourceUrl),
    field('hours_json', hours, 'google_places', verifiedAt, sourceUrl),
    field('price_level', priceFromGoogle(place.priceLevel), 'google_places', verifiedAt, sourceUrl),
    field('categories', place.primaryType || (Array.isArray(place.types) ? place.types[0] : null), 'google_places', verifiedAt, sourceUrl),
    field('google_photo_names', photos, 'google_places', verifiedAt, sourceUrl),
    field('google_place_id', place.id, 'google_places', verifiedAt, sourceUrl),
  ].filter(Boolean);
  const status = place.businessStatus || '';
  return {venue_id: venue.id || null, slug: venue.slug || null, name: venue.name, source: 'google_places', closed: status === 'CLOSED_PERMANENTLY' || status === 'CLOSED_TEMPORARILY', business_status: status || null, fields};
}

function yelpRecord(venue, business, verifiedAt) {
  if (!business || !namesMatch(venue.name, business.name)) return null;
  const sourceUrl = typeof business.url === 'string' && business.url.startsWith('https://') ? business.url : null;
  const address = business.location && Array.isArray(business.location.display_address) ? business.location.display_address.join(', ') : null;
  const category = Array.isArray(business.categories) && business.categories[0] ? business.categories[0].title : null;
  const fields = [
    field('address', address, 'yelp', verifiedAt, sourceUrl),
    field('phone', business.display_phone || business.phone, 'yelp', verifiedAt, sourceUrl),
    field('price_level', priceFromMarks(business.price), 'yelp', verifiedAt, sourceUrl),
    field('categories', category, 'yelp', verifiedAt, sourceUrl),
    field('hours_json', business.hours && Array.isArray(business.hours) ? {yelp_hours: business.hours} : null, 'yelp', verifiedAt, sourceUrl),
  ].filter(Boolean);
  return {venue_id: venue.id || null, slug: venue.slug || null, name: venue.name, source: 'yelp', closed: business.is_closed === true, business_status: business.is_closed ? 'closed' : 'operational', fields};
}

function foursquareRecord(venue, place, verifiedAt) {
  if (!place || !namesMatch(venue.name, place.name)) return null;
  const sourceUrl = typeof place.link === 'string' ? place.link : null;
  const address = place.location && (place.location.formatted_address || place.location.address);
  const category = Array.isArray(place.categories) && place.categories[0] ? place.categories[0].name : null;
  const fields = [
    field('address', address, 'foursquare', verifiedAt, sourceUrl),
    field('phone', place.tel, 'foursquare', verifiedAt, sourceUrl),
    field('website', place.website, 'foursquare', verifiedAt, sourceUrl),
    field('categories', category, 'foursquare', verifiedAt, sourceUrl),
    field('hours_json', place.hours ? {foursquare_hours: place.hours} : null, 'foursquare', verifiedAt, sourceUrl),
    field('price_level', Number.isInteger(place.price) && place.price >= 1 && place.price <= 4 ? place.price : null, 'foursquare', verifiedAt, sourceUrl),
  ].filter(Boolean);
  const closed = place.closed_bucket === 'VeryLikelyClosed' || place.closed_bucket === 'LikelyClosed';
  return {venue_id: venue.id || null, slug: venue.slug || null, name: venue.name, source: 'foursquare', closed, business_status: place.closed_bucket || null, fields};
}

function buildDiff(venues, records = [], generatedAt = new Date().toISOString()) {
  const list = Array.isArray(venues) ? venues : [];
  return {
    generated_at: generatedAt,
    writes_production_venues: false,
    venue_count: list.length,
    missing: missingReport(list),
    duplicates: duplicateGroups(list),
    closed_candidates: list.filter(closedSignal).map(venue => ({id: venue.id || null, slug: venue.slug || null, name: venue.name, business_status: venue.business_status, source: 'stored_status'})),
    proposals: records.filter(Boolean),
  };
}

function assertStagingTarget(connection, env = process.env) {
  if (!connection || env.NODE_ENV === 'production' || env.SCENELINK_ALLOW_ENRICHMENT_STAGING !== 'yes') {
    throw new Error('REFUSED: enrichment staging requires SCENELINK_ALLOW_ENRICHMENT_STAGING=yes and a non-production database');
  }
  let url;
  try { url = new URL(connection); } catch { throw new Error('REFUSED: STAGING_DATABASE_URL is missing or invalid'); }
  const name = url.pathname;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const allowed = /^\/scenelink_(?:staging|import|test)_[a-z0-9_]+$/.test(name);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !local || !allowed || url.search || url.hash) {
    throw new Error('REFUSED: only a localhost scenelink_staging_*, scenelink_import_*, or scenelink_test_* database, with no connection overrides');
  }
  return url;
}

function stagingStatements(diff) {
  if (!diff || diff.writes_production_venues !== false || !Array.isArray(diff.proposals)) throw new Error('Refusing an unmarked enrichment diff');
  const batchId = diff.batch_id;
  if (!/^[0-9a-f-]{36}$/i.test(batchId || '')) throw new Error('Diff needs a batch_id before staging');
  const statements = [[
    `INSERT INTO venue_enrichment_batches(id, source_note, proposal_count, diff)
     VALUES ($1,$2,$3,$4::jsonb)`,
    [batchId, 'reviewable enrichment diff; public venues were not updated', diff.proposals.length, JSON.stringify(diff)],
  ]];
  for (const proposal of diff.proposals) {
    const fields = Array.isArray(proposal.fields) ? proposal.fields : [];
    if (proposal.closed) {
      statements.push([
        `INSERT INTO venue_enrichment_fields(id, batch_id, venue_id, venue_slug, field_name, proposed_value, source, verified, verified_at, closed_signal)
         VALUES (gen_random_uuid(), $1, $2, $3, 'business_status', $4::jsonb, $5, true, $6, true)`,
        [batchId, proposal.venue_id, proposal.slug, JSON.stringify(proposal.business_status), proposal.source, proposal.fields[0]?.verified_at || diff.generated_at],
      ]);
    }
    for (const item of fields) {
      statements.push([
        `INSERT INTO venue_enrichment_fields(id, batch_id, venue_id, venue_slug, field_name, proposed_value, source, verified, verified_at, source_url, closed_signal)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6, true, $7, $8, false)`,
        [batchId, proposal.venue_id, proposal.slug, item.field, JSON.stringify(item.value), item.source, item.verified_at, item.source_url],
      ]);
    }
  }
  for (const group of diff.duplicates || []) {
    statements.push([
      `INSERT INTO venue_enrichment_fields(id, batch_id, venue_id, venue_slug, field_name, proposed_value, source, verified, verified_at, duplicate_of, closed_signal)
       VALUES (gen_random_uuid(), $1, $2, $3, 'duplicate_candidate', $4::jsonb, 'dedupe', false, $5, $6, false)`,
      [batchId, group.venues[0]?.id || null, group.venues[0]?.slug || null, JSON.stringify(group), diff.generated_at, group.venues[1]?.id || null],
    ]);
  }
  return statements;
}

module.exports = {
  FIELDS, normName, namesMatch, present, missingReport, duplicateGroups, closedSignal,
  googleRecord, yelpRecord, foursquareRecord, buildDiff, assertStagingTarget, stagingStatements,
};
