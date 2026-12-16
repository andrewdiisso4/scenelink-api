'use strict';
// GET /lists/:id — public share page for a list (proxied by Netlify like /venues/*).
const express = require('express');
const pool = require('../config/database');
const H = require('../launch/shared');
const L = require('../services/list-membership');
const {availableVenueSQL} = require('../services/venue-helpers');
const {renderListPage, renderListUnavailable} = require('../services/list-html');
const router = express.Router();
router.get('/lists/:id', async (req, res) => {
  // Rendered as a signed-out viewer, so the cached page is the same for everyone and only public lists show content.
  res.set('Cache-Control', 'public, max-age=120');
  if (!H.UUID.test(String(req.params.id || ''))) { res.set('X-Robots-Tag', 'noindex'); return res.status(404).type('html').send(renderListUnavailable('')); }
  try {
    const head = await L.head(pool, null, req.params.id).catch(e => { if (e.status === 404) return null; throw e; });
    if (!head || head.visibility !== 'public') { res.set('X-Robots-Tag', 'noindex'); return res.status(404).type('html').send(renderListUnavailable(req.params.id)); }
    const venues = (await pool.query(`SELECT to_jsonb(v) AS venue FROM list_venues lv JOIN venues v ON v.id=lv.venue_id
      WHERE lv.list_id=$1 AND ${availableVenueSQL('v')} ORDER BY (to_jsonb(lv)->>'position')::int ASC NULLS FIRST, lv.added_at DESC, v.id LIMIT 200`, [req.params.id])).rows.map(r => r.venue);
    res.type('html').send(renderListPage({...head, venues}));
  } catch (err) {
    console.error('[list-page]', err.message);
    res.status(503).type('html').send('<!DOCTYPE html><html lang="en"><title>List unavailable | SceneLink</title><body><h1>List page unavailable</h1><p>The list could not be read. Try again in a moment.</p></body></html>');
  }
});
module.exports = router;
