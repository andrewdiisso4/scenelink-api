'use strict';
// Photo names expire. Resolve them from a fresh, identity-checked Place Details
// response for each user request; never persist names, media URLs or responses.
const {HttpError} = require('../launch/shared');
const {present: verifyPlace, googleUrl} = require('./google-place-ratings');
const PLACE = /^[A-Za-z0-9_-]{10,255}$/;
const PHOTO = /^places\/([A-Za-z0-9_-]{10,255})\/photos\/[A-Za-z0-9_-]{1,4096}$/;
const FIELD_MASK = 'id,displayName,formattedAddress,addressComponents,businessStatus,googleMapsUri,attributions,photos';
const populated = value => typeof value === 'string' && value.trim().length > 0;
function enabled(env = process.env) {
  return populated(env.GOOGLE_PLACES_API_KEY) && env.GOOGLE_PLACE_PHOTOS_ENABLED !== 'false' && !env.ACCEPTANCE_MODE && !env.ACCEPTANCE_ENVIRONMENT_ID;
}
function linkedPlace(row = {}) {
  if (populated(row.google_place_id)) return PLACE.test(row.google_place_id) ? row.google_place_id : null;
  // Historical enrichment can have only photo references. Their place ID is
  // merely a lookup hint: fresh name, street, locality and state still must match.
  const hints = Array.isArray(row.google_photo_names) ? row.google_photo_names : [];
  let thumbnail;
  try { if (typeof row.thumbnail_url === 'string' && row.thumbnail_url.startsWith('/api/photo?')) thumbnail = new URL(row.thumbnail_url, 'https://scenelink.app').searchParams.get('name'); } catch (_) {}
  const ids = [...new Set([...hints, thumbnail].filter(value => typeof value === 'string').map(value => PHOTO.exec(value)?.[1]).filter(Boolean))];
  return ids.length === 1 ? ids[0] : null;
}
function capability(row = {}, env = process.env) {
  const available = enabled(env) && linkedPlace(row) && ['name','address','city','state'].every(key => populated(row[key])) && row.is_active !== false && row.venue_available !== false;
  return {source:'google_maps',status:available ? 'available' : 'unavailable',
    gallery_url:available && typeof row.id === 'string' ? '/venue-photos?venue=' + encodeURIComponent(row.id) : null};
}
function unavailable(status = 502) { return new HttpError(status, 'Venue photos could not be loaded. Please try again later.', 'GOOGLE_PHOTOS_UNAVAILABLE'); }
function imageUrl(value) {
  try {
    if (typeof value !== 'string' || value.length > 8192 || /[\s\x00-\x1f\x7f\\]/.test(value)) return null;
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.searchParams.has('key')) return null;
    if (url.hostname !== 'googleusercontent.com' && !url.hostname.endsWith('.googleusercontent.com')) return null;
    return url.href;
  } catch (_) { return null; }
}
function discard(body) { try { void body?.cancel().catch(() => {}); } catch (_) {} }
function bounded(promise, signal) {
  if (signal.aborted) return Promise.reject(unavailable());
  return new Promise((resolve,reject) => {
    const stop = () => reject(unavailable()); signal.addEventListener('abort',stop,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(() => signal.removeEventListener('abort',stop));
  });
}
async function jsonRequest(endpoint, {env, fetchImpl, signal}, maxBytes) {
  const pending = Promise.resolve(fetchImpl(endpoint, {headers:{'X-Goog-Api-Key':env.GOOGLE_PLACES_API_KEY,
    ...(endpoint.includes('/media?') ? {} : {'X-Goog-FieldMask':FIELD_MASK})},
    redirect:'error',signal,cache:'no-store',credentials:'omit'}));
  // A custom transport may resolve after cancellation; discard that late body too.
  pending.then(response => { if (signal.aborted) discard(response.body); }, () => {});
  const response = await bounded(pending,signal);
  if (!response.ok) { discard(response.body); throw unavailable(response.status === 429 ? 503 : 502); }
  if (response.redirected || response.url && response.url !== endpoint || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') || Number(response.headers.get('content-length')) > maxBytes || !response.body?.getReader) {
    discard(response.body); throw unavailable();
  }
  const reader = response.body.getReader(); let bytes = 0; const chunks = [];
  try {
    for (;;) {
      const part = await bounded(reader.read(),signal); if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw unavailable();
      chunks.push(Buffer.from(part.value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    discard(reader); throw error;
  } finally { try { reader.releaseLock(); } catch (_) {} }
}
async function fetchPhoto(row, {index = 0, width = 1200, env = process.env, fetchImpl = globalThis.fetch, now = () => new Date()} = {}) {
  if (!enabled(env)) throw new HttpError(503, 'Venue photos are not connected yet.', 'GOOGLE_PHOTOS_DISABLED');
  if (!Number.isInteger(index) || index < 0 || index > 9 || !Number.isInteger(width) || width < 100 || width > 1600) throw new HttpError(400, 'Invalid photo selection');
  const placeId = linkedPlace(row);
  if (!placeId || capability(row, env).status !== 'available') throw new HttpError(404, 'This venue has no confirmed photo connection.', 'GOOGLE_PLACE_UNLINKED');
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
  try {
    const args = {env,fetchImpl,signal:controller.signal};
    const place = await jsonRequest('https://places.googleapis.com/v1/places/' + encodeURIComponent(placeId), args, 131072);
    let identity;
    try { identity = verifyPlace({...row,google_place_id:placeId}, place, now().toISOString()); }
    catch (error) {
      if (error.code === 'GOOGLE_PLACE_IDENTITY_UNCONFIRMED') throw new HttpError(409, 'This venue’s photo connection needs an identity review.', error.code);
      throw unavailable();
    }
    if (place.photos !== undefined && (!Array.isArray(place.photos) || place.photos.length > 10)) throw unavailable();
    const photos = place.photos || [], selected = photos[index];
    if (!selected) throw new HttpError(404, 'No photo is available for this selection.', 'GOOGLE_PHOTOS_EMPTY');
    if (PHOTO.exec(selected.name)?.[1] !== placeId || !Array.isArray(selected.authorAttributions) || selected.authorAttributions.length > 20) throw unavailable();
    const source = googleUrl(selected.googleMapsUri);
    if (!source) throw unavailable();
    const authors = selected.authorAttributions.map(author => {
      if (!author || !populated(author.displayName) || author.displayName.length > 200) throw unavailable();
      const raw = typeof author.uri === 'string' && author.uri.startsWith('//') ? 'https:' + author.uri : author.uri;
      const url = googleUrl(raw);
      if (!url) throw unavailable();
      const avatar = author.photoUri ? imageUrl(author.photoUri.startsWith('//') ? 'https:' + author.photoUri : author.photoUri) : null;
      if (author.photoUri && !avatar) throw unavailable();
      return {name:author.displayName,url,avatar_url:avatar};
    });
    const media = await jsonRequest('https://places.googleapis.com/v1/' + selected.name + '/media?maxWidthPx=' + width + '&skipHttpRedirect=true', args, 32768);
    const url = imageUrl(media.photoUri);
    if (!url || media.name && media.name !== selected.name + '/media') throw unavailable();
    return {venue_id:row.id,name:row.name,source:'google_maps',status:'available',index,total:photos.length,
      photo:{url,source_url:source,authors},attributions:identity.attributions,fetched_at:identity.fetched_at,
      availability_confirmed:false};
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw unavailable();
  } finally { clearTimeout(timer); }
}
module.exports = {enabled,linkedPlace,capability,fetchPhoto,imageUrl,FIELD_MASK};
