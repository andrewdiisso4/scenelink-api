'use strict';
/* On-demand Places data. No database writes, cache, scraping or legacy rating fallback. */
const {HttpError} = require('../launch/shared');
const PLACE_ID = /^[A-Za-z0-9_-]{10,255}$/;
const FIELD_MASK = 'id,displayName,formattedAddress,addressComponents,rating,userRatingCount,googleMapsUri,attributions,businessStatus';
const text = value => typeof value === 'string' && value.trim().length > 0;
function enabled(env = process.env) {
  return env.GOOGLE_PLACE_RATINGS_ENABLED === 'true' && text(env.GOOGLE_PLACES_API_KEY) && env.ACCEPTANCE_MODE !== 'isolated-synthetic';
}
function capability(row = {}, env = process.env) {
  return {source:'google_maps',status:enabled(env) && typeof row.google_place_id === 'string' && PLACE_ID.test(row.google_place_id) &&
    ['name','address','city','state'].every(key=>text(row[key])) && row.venue_available !== false && row.is_active !== false ? 'available' : 'unavailable'};
}
function googleUrl(value) {
  try {
    if (typeof value !== 'string' || !value || value.length > 2048 || /[\s\x00-\x1f\x7f\\]/.test(value)) return null;
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (u.hostname === 'www.google.com' && /^\/maps(?:\/|$)/.test(u.pathname)) return u.href;
    if (u.hostname === 'maps.google.com' && (u.pathname === '/' && /^\d+$/.test(u.searchParams.get('cid') || '') || /^\/maps(?:\/|$)/.test(u.pathname))) return u.href;
    if (u.hostname === 'maps.app.goo.gl' && /^\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)) return u.href;
    return null;
  } catch { return null; }
}
function safeAttribution(value) {
  try {
    if (typeof value !== 'string' || value.length > 2048 || /[\s\x00-\x1f\x7f\\]/.test(value)) return null;
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && u.hostname.includes('.') && !/^[\d.]+$/.test(u.hostname) && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(u.hostname) ? u.href : null;
  } catch { return null; }
}
function identity(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9 ]/g,' ').replace(/\b(street|road|avenue|boulevard|drive|place|square)\b/g,s=>({street:'st',road:'rd',avenue:'ave',boulevard:'blvd',drive:'dr',place:'pl',square:'sq'})[s]).replace(/\s+/g,' ').trim();
}
function unavailable() { return new HttpError(502,'Google ratings could not be loaded. Try again later.','GOOGLE_RATINGS_UNAVAILABLE'); }
function componentMatches(components, types, expected) {
  if (!Array.isArray(components)) return false;
  const found=components.filter(c=>c && Array.isArray(c.types) && c.types.some(type=>types.includes(type)));
  return found.length > 0 && found.every(c=>[c.longText,c.shortText].some(value=>text(value) && identity(value)===identity(expected)));
}
function present(row, data, fetchedAt) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !text(data.id) || !text(data.displayName?.text) || !text(data.formattedAddress)) throw unavailable();
  // An exact ID alone cannot validate a stale or incorrectly linked catalog row.
  // Street, locality and state must all agree; missing location facts fail closed.
  if (!['name','address','city','state'].every(key=>text(row[key])) || data.id !== row.google_place_id || identity(data.displayName.text) !== identity(row.name) ||
      identity(data.formattedAddress.split(',')[0]) !== identity(row.address.split(',')[0]) ||
      !componentMatches(data.addressComponents,['locality','postal_town'],row.city) ||
      !componentMatches(data.addressComponents,['administrative_area_level_1'],row.state) ||
      data.businessStatus === 'CLOSED_PERMANENTLY') {
    throw new HttpError(409, 'The Google place identity needs review before its rating can be shown.', 'GOOGLE_PLACE_IDENTITY_UNCONFIRMED');
  }
  const url = googleUrl(data.googleMapsUri);
  if (!url || data.rating != null && (typeof data.rating !== 'number' || !Number.isFinite(data.rating) || data.rating < 1 || data.rating > 5) ||
      data.userRatingCount != null && (!Number.isSafeInteger(data.userRatingCount) || data.userRatingCount < 0)) throw unavailable();
  const rating = typeof data.rating === 'number' ? data.rating : null;
  const count = Number.isSafeInteger(data.userRatingCount) && data.userRatingCount > 0 ? data.userRatingCount : null;
  // Attribution is a condition of display. Never silently drop an unsupported credit.
  if (data.attributions !== undefined && (!Array.isArray(data.attributions) || data.attributions.length > 20)) throw unavailable();
  const attributions = (data.attributions || []).map(a=>{
    if (!a || !text(a.provider) || a.provider.length > 200) throw unavailable();
    const source=safeAttribution(a.providerUri);if(!source)throw unavailable();
    return {name:a.provider,url:source};
  });
  return {venue_id:row.id,source:'google_maps',status:rating !== null && count ? 'available':'unrated',
    rating:rating !== null && count ? rating : null,review_count:rating !== null && count ? count : null,
    name:data.displayName.text,address:data.formattedAddress,source_url:url,attributions,fetched_at:fetchedAt,
    reservation_confirmed:false};
}
async function fetchRating(row, {env = process.env, fetchImpl = globalThis.fetch, now = () => new Date()} = {}) {
  if (!enabled(env)) throw new HttpError(503, 'Google ratings are not connected yet.', 'GOOGLE_RATINGS_DISABLED');
  if (capability(row, env).status !== 'available') throw new HttpError(404, 'This venue has no linked Google place.', 'GOOGLE_PLACE_UNLINKED');
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),6000);
  try {
    const endpoint='https://places.googleapis.com/v1/places/' + encodeURIComponent(row.google_place_id);
    const response = await fetchImpl(endpoint, {
      headers:{'X-Goog-Api-Key':env.GOOGLE_PLACES_API_KEY,'X-Goog-FieldMask':FIELD_MASK},
      redirect:'error',signal:controller.signal,cache:'no-store',credentials:'omit'
    });
    if (!response.ok) throw new HttpError(response.status === 429 ? 503 : 502, 'Google ratings are temporarily unavailable. Try again later.', 'GOOGLE_RATINGS_UNAVAILABLE');
    if (response.redirected || response.url && response.url !== endpoint || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) throw unavailable();
    // Bound the response while streaming; provider errors and keys never reach logs or the client.
    const reader = response.body.getReader(); let bytes = 0; const chunks = [];
    for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength;
      if (bytes > 32768) { await reader.cancel(); throw unavailable(); } chunks.push(Buffer.from(part.value)); }
    return present(row, JSON.parse(Buffer.concat(chunks).toString('utf8')), now().toISOString());
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw unavailable();
  } finally { clearTimeout(timeout); }
}
module.exports = {enabled,capability,fetchRating,present,googleUrl,FIELD_MASK};
