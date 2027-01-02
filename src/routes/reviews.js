const express = require('express');
const pool = require('../config/database');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const H = require('../launch/shared');

const router = express.Router();

// GET /api/reviews?venue_id=xxx
// The launch router serves this path first. This copy stays strict so a
// mount-order change cannot publish hidden, blocked, private, or fixture reviews.
router.get('/', optionalAuth, async (req, res) => {
  try {
    const venue_id = req.query.venue_id;
    if (!venue_id) return res.status(400).json({ error: 'venue_id is required' });
    let vid;
    try { vid = H.id(venue_id, 'venue'); }
    catch (err) { return res.status(400).json({ error: 'Invalid venue_id format', reviews: [] }); }
    const result = await pool.query(
      `SELECT r.id, r.rating, r.content, r.created_at, u.display_name, u.avatar_url,
              COALESCE(to_jsonb(r)->'photo_urls','[]'::jsonb) AS photo_urls
       FROM reviews r JOIN users u ON r.user_id = u.id
       WHERE r.venue_id = $2 AND ${H.reviewAudienceSQL()} AND ${H.notMutedSQL()} AND ${H.reviewModerationSQL('r')} AND ${H.reviewReportSQL('r')}
       ORDER BY r.created_at DESC LIMIT 20`,
      [req.user?.id || null, vid]
    );
    res.json({ reviews: result.rows });
  } catch (err) {
    console.error('Reviews error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/reviews
// Member reviews never rewrite venues.rating or venues.review_count.
// The launch router handles the canonical insert, including Discover fields.
router.post('/', requireAuth, async (req, res) => {
  try {
    const { venue_id, rating, content } = req.body || {};
    if (!venue_id || rating == null || rating === '') return res.status(400).json({ error: 'venue_id and rating are required' });
    let vid, score;
    try {
      vid = H.id(venue_id, 'venue');
      score = Number(rating);
      if (!Number.isFinite(score) || score < 1 || score > 5) throw new H.HttpError(400, 'Rating must be between 1 and 5');
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || 'Invalid review' });
    }
    const actor = await pool.query(`SELECT id FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false AND NOT ${H.fixtureAccountSQL('u')}`, [req.user.id]);
    if (!actor.rows.length) return res.status(403).json({ error: 'This account cannot publish reviews' });
    const result = await pool.query(
      `INSERT INTO reviews (user_id, venue_id, rating, content) VALUES ($1, $2, $3, $4)
       RETURNING id, rating, content, created_at`,
      [req.user.id, vid, score, content || '']
    );
    try { await require('../loyalty/service').afterReview(pool, req.user.id, Object.assign({ venue_id: vid }, result.rows[0])); }
    catch (err) { console.error('[loyalty] review', err && err.message); }
    res.status(201).json({ review: result.rows[0] });
  } catch (err) {
    console.error('Create review error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
