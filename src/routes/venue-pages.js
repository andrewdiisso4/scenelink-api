'use strict';

const express = require('express');
const pool = require('../config/database');
const {visibleDiscoveryVenueSQL, discoverySchema, directReadableVenueSQL} = require('../services/venue-duplicate-discovery');
const {availableVenueSQL, publicFieldEvidence} = require('../services/venue-helpers');
const {openNowStatus} = require('../services/opening-hours');
const {renderVenuePage, renderNotFound, renderVenueSitemap} = require('../services/venue-html');
const {loadOwnerContent} = require('../services/venue-owner-content');

const router = express.Router();
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,200}$/;

router.get('/sitemap-venues.xml', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT v.slug, v.updated_at FROM venues v
        WHERE ${availableVenueSQL('v')} AND ${visibleDiscoveryVenueSQL('v')}
        ORDER BY v.slug ASC LIMIT 50000`
    );
    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(renderVenueSitemap(result.rows));
  } catch (err) {
    console.error('[sitemap-venues]', err.message);
    res.status(503).type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>');
  }
});

router.get('/venues/:slug', async (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.set('X-Robots-Tag', 'index, follow');
  if (!SLUG.test(req.params.slug)) return res.status(404).type('html').send(renderNotFound());
  try {
    const schema = await discoverySchema(pool).catch(() => null);
    const result = await pool.query(
      `SELECT to_jsonb(v) AS venue FROM venues v
        WHERE v.slug=$1 AND ${availableVenueSQL('v')} AND ${directReadableVenueSQL('v', schema)}
        LIMIT 1`,
      [req.params.slug]
    );
    const venue = result.rows[0] && result.rows[0].venue;
    if (!venue) return res.status(404).type('html').send(renderNotFound());
    venue.field_provenance = publicFieldEvidence(venue);
    venue.open_now_status = openNowStatus(venue.hours_json, venue.hours_display, new Date());
    const ownerContent = await loadOwnerContent(pool, venue.id, venue.is_claimed);
    venue.owner_photos = ownerContent.owner_photos;
    venue.active_promos = ownerContent.active_promos;
    res.type('html').send(renderVenuePage(venue));
  } catch (err) {
    console.error('[venue-page]', err.message);
    res.status(503).type('html').send('<!DOCTYPE html><html lang="en"><title>Venue unavailable | SceneLink</title><body><h1>Venue page unavailable</h1><p>The directory could not be read. No substitute listing is shown.</p></body></html>');
  }
});

module.exports = router;
