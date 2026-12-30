/** Server-side Places photo proxy. Never cache provider errors or expose keys. */
const express = require('express');
const https = require('https');
const router = express.Router();
const PHOTO_NAME = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
function allowedRedirect(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') &&
      (u.hostname === 'lh3.googleusercontent.com' || u.hostname.endsWith('.googleusercontent.com'));
  } catch { return false; }
}
// Places (New) photo resource names are not stable and must not be cached long-term:
// names stored at enrichment time expire, and Google answers 400/404 for them.
// On that answer we look up the place's current first photo once (Place Details (New),
// fields=photos) and serve it; nothing is written back to venue data.
// Place Details with photos carries attributions for up to 10 photos; it is far larger than an error body.
const DETAILS_MAX = 262144;
const fresh = new Map(); // placeId -> {name, at}
const FRESH_TTL_MS = 12 * 3600 * 1000, FRESH_MAX = 5000;
const logged = new Map();
function logUpstream(kind, status, reason) {
  const key = kind + ':' + status + ':' + reason, now = Date.now();
  if (logged.has(key) && now - logged.get(key) < 600000) return;
  logged.set(key, now);
  console.warn(`[photo] upstream ${kind} status=${status} reason=${reason}`);
}
// Only enum-like provider codes are logged (e.g. INVALID_ARGUMENT, API_KEY_INVALID); never messages or URLs.
function reasonOf(body) {
  try {
    const e = JSON.parse(body).error || {};
    const codes = [e.status, ...(Array.isArray(e.details) ? e.details.map(d => d && d.reason) : [])]
      .filter(x => typeof x === 'string' && /^[A-Z_]{3,40}$/.test(x));
    return codes.join('/') || 'unknown';
  } catch { return 'unknown'; }
}
function readSmall(stream, cb, max = 4096) {
  let body = '', done = false;
  const finish = () => { if (!done) { done = true; cb(body); } };
  stream.on('data', chunk => { if (body.length < max) body += chunk; });
  stream.on('end', finish); stream.on('error', finish); stream.on('aborted', finish);
}
function rememberFresh(placeId, name) {
  if (fresh.size >= FRESH_MAX) fresh.delete(fresh.keys().next().value);
  fresh.set(placeId, {name, at: Date.now()});
}
router.get('/', (req, res) => {
  res.set({'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'});
  const name = String(req.query.name || '');
  const width = Math.min(1600, Math.max(100, parseInt(req.query.w || 800, 10) || 800));
  const fail = status => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.status(status).type('application/json').json({error:'photo unavailable'});
  };
  if (!PHOTO_NAME.test(name)) return fail(400);
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) return fail(503);
  let active;
  const requests = new Set();
  res.on('close', () => {
    for (const owner of requests) {
      owner.retired = true;
      owner.request.destroy();
    }
    requests.clear();
  });
  function load(url, redirected = false, onStale = null) {
    const owner = {request: null, retired: false};
    active = owner;
    const current = () => active === owner && !owner.retired && !res.destroyed && !res.writableEnded;
    const failed = status => { if (current()) fail(status); };
    try {
      owner.request = https.get(url, upstream => {
        // Every response needs listeners, even when its body is discarded.
        // A retired redirect must never fail or cancel the newer CDN request.
        upstream.on('error', () => failed(502));
        upstream.on('aborted', () => failed(502));
        const discard = () => {
          owner.retired = true;
          owner.request.setTimeout(0);
          upstream.destroy();
          owner.request.destroy();
          requests.delete(owner);
        };
        if (!current()) return discard();
        const status = upstream.statusCode || 502;
        if (!redirected && status >= 300 && status < 400 && allowedRedirect(upstream.headers.location)) {
          discard();
          return load(upstream.headers.location, true, null);
        }
        const type = String(upstream.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (status !== 200 || !IMAGE_TYPES.has(type)) {
          const stale = !redirected && (status === 400 || status === 404 || status === 410);
          if (status !== 200 && !redirected) {
            readSmall(upstream, body => logUpstream(onStale ? 'media' : 'media-fresh', status, reasonOf(body)));
            owner.retired = true; owner.request.setTimeout(0); requests.delete(owner);
          } else discard();
          if (stale && onStale) return onStale();
          return fail(status === 400 || status === 404 || status === 410 ? 404 : 502);
        }
        res.type(type);
        upstream.pipe(res);
      });
      requests.add(owner);
      owner.request.setTimeout(10000, () => {
        failed(504);
        owner.request.destroy();
      });
      owner.request.on('error', () => failed(502));
    } catch { failed(502); }
  }
  const media = photoName => `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=${width}&key=${encodeURIComponent(key)}`;
  const placeId = name.split('/')[1];
  function refresh() {
    if (res.destroyed || res.writableEnded) return;
    const owner = {request: null, retired: false};
    active = owner;
    const current = () => active === owner && !owner.retired && !res.destroyed && !res.writableEnded;
    try {
      owner.request = https.get(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?fields=photos&key=${encodeURIComponent(key)}`, upstream => {
        const status = upstream.statusCode || 502;
        readSmall(upstream, body => {
          requests.delete(owner);
          if (!current()) return;
          if (status !== 200) { logUpstream('details', status, reasonOf(body)); return fail(status === 400 || status === 404 ? 404 : 502); }
          let next = null, parsed = false;
          try { const photos = JSON.parse(body).photos; parsed = true; next = Array.isArray(photos) && photos[0] && photos[0].name; } catch {}
          if (typeof next !== 'string' || !PHOTO_NAME.test(next) || next.split('/')[1] !== placeId || next === name) {
            logUpstream('details', status, parsed ? 'NO_USABLE_PHOTO' : 'UNPARSEABLE');
            return fail(404);
          }
          rememberFresh(placeId, next);
          load(media(next), false, null);
        }, DETAILS_MAX);
      });
      requests.add(owner);
      owner.request.setTimeout(10000, () => { if (current()) fail(504); owner.request.destroy(); });
      owner.request.on('error', () => { if (current()) fail(502); });
    } catch { fail(502); }
  }
  const cached = fresh.get(placeId);
  if (cached && Date.now() - cached.at < FRESH_TTL_MS && cached.name !== name) return load(media(cached.name), false, null);
  // 'places/<id>/photos/latest' = venue stores only its place ID (the one Google field that may be
  // stored indefinitely). Resolve the current first photo with Place Details IDs Only (fields=photos,
  // a no-charge SKU), then fetch the media (billed per photo).
  if (name.endsWith('/photos/latest')) return refresh();
  load(media(name), false, refresh);
});

// Google requires photo author attribution and a link to the photo on Google Maps.
// Place Details IDs Only (fields=photos) is a no-charge SKU. Nothing is stored or cached.
const PLACE = /^[A-Za-z0-9_-]{10,300}$/;
router.get('/attribution', (req, res) => {
  res.set({'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
  const placeId = String(req.query.place || '');
  if (!PLACE.test(placeId)) return res.status(400).json({error: 'invalid place'});
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) return res.status(503).json({error: 'photo attribution unavailable'});
  let done = false;
  const finish = (status, body) => { if (!done && !res.headersSent) { done = true; res.status(status).json(body); } };
  try {
    const request = https.get(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?fields=photos&key=${encodeURIComponent(key)}`, upstream => {
      readSmall(upstream, body => {
        if (upstream.statusCode !== 200) { logUpstream('attribution', upstream.statusCode, reasonOf(body)); return finish(upstream.statusCode === 404 ? 404 : 502, {error: 'photo attribution unavailable'}); }
        let photo = null;
        try { const photos = JSON.parse(body).photos; photo = Array.isArray(photos) ? photos[0] : null; } catch {}
        if (!photo) return finish(404, {error: 'no photo'});
        const safe = u => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(google\.com|googleusercontent\.com|goo\.gl)$/.test(x.hostname) ? x.href : null; } catch { return null; } };
        const authors = (Array.isArray(photo.authorAttributions) ? photo.authorAttributions : []).slice(0, 3)
          .map(a => ({name: String(a.displayName || '').slice(0, 120), uri: safe(a.uri)})).filter(a => a.name);
        finish(200, {provider: 'Google Maps', authors, google_maps_uri: safe(photo.googleMapsUri), flag_content_uri: safe(photo.flagContentUri)});
      }, DETAILS_MAX);
    });
    request.setTimeout(10000, () => { finish(504, {error: 'photo attribution unavailable'}); request.destroy(); });
    request.on('error', () => finish(502, {error: 'photo attribution unavailable'}));
    res.on('close', () => request.destroy());
  } catch { finish(502, {error: 'photo attribution unavailable'}); }
});
module.exports = router;
