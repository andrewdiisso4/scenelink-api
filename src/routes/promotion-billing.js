'use strict';

const express = require('express');
const pool = require('../config/database');
const {requireBusinessAuth: requireAuth} = require('../middleware/auth');
const {configured, createCheckoutSession} = require('../services/promotion-billing');

const router = express.Router();

router.get('/promotion-billing', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(configured());
});

router.post('/promotion-checkout', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const status = configured();
  if (!status.ready) return res.status(503).json({error: status.message, configured: false});
  try {
    const venueId = req.body && req.body.venue_id;
    const owned = await pool.query(
      `SELECT venue_id FROM business_users WHERE id=$1 AND venue_id=$2 AND status='active'`,
      [req.user.id, venueId]
    );
    if (!req.user || req.user.role !== 'business' || !owned.rows.length) return res.status(403).json({error: 'You can only promote a venue your active business account owns'});
    const team = require('../business/team');
    try {
      await team.requireVenuePermission(pool, {kind:'business', id:req.user.id}, venueId, 'billing.manage');
    } catch (denied) {
      return res.status(denied.status || 403).json({error: denied.message || 'Only an owner can manage billing'});
    }
    const session = await createCheckoutSession({venueId, businessUserId: req.user.id});
    res.json({ok: true, url: session.url});
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('[promotion-checkout]', err.message);
    res.status(code).json({error: code === 502 ? 'Checkout provider did not start a session' : err.message});
  }
});

module.exports = router;
