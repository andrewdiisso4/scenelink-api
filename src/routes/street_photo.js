/** Mapillary street-view proxy. Stored venue credits keep only the image id because
 *  Mapillary CDN links expire; this resolves a fresh thumbnail and redirects to it. */
'use strict';
const express = require('express');
const pool = require('../config/database');
const router = express.Router();
const ID = /^[0-9]{5,20}$/;
const cache = new Map(); // id -> {url, at}
const TTL_MS = 3 * 3600 * 1000, MAX = 5000;
function allowed(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') &&
      (u.hostname.endsWith('.fbcdn.net') || u.hostname.endsWith('.mapillary.com'));
  } catch (_) { return false; }
}
router.get('/:id', async (req, res) => {
  res.set({'X-Content-Type-Options': 'nosniff'});
  const id = String(req.params.id || '');
  const fail = status => res.status(status).set('Cache-Control', 'no-store').json({error: 'photo unavailable'});
  if (!ID.test(id)) return fail(400);
  const token = process.env.MAPILLARY_CLIENT_TOKEN;
  if (!token) return fail(503);
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return res.set('Cache-Control', 'public, max-age=1800').redirect(302, hit.url);
  try {
    // Only ids a venue credit points to; this is not an open Mapillary proxy.
    const known = await pool.query("SELECT 1 FROM venues WHERE photo_source = 'mapillary' AND photo_credit->>'image_id' = $1 LIMIT 1", [id]);
    if (!known.rows.length) return fail(404);
    const r = await fetch('https://graph.mapillary.com/' + id + '?fields=thumb_1024_url', {
      headers: {Authorization: 'OAuth ' + token}, signal: AbortSignal.timeout(6000)});
    if (!r.ok) return fail(r.status === 404 ? 404 : 502);
    const body = await r.json();
    const url = body && body.thumb_1024_url;
    if (!allowed(url)) return fail(502);
    if (cache.size >= MAX) cache.delete(cache.keys().next().value);
    cache.set(id, {url, at: Date.now()});
    res.set('Cache-Control', 'public, max-age=1800').redirect(302, url);
  } catch (_) { return fail(502); }
});
module.exports = router;
