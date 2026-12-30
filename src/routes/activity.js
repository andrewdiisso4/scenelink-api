const express = require('express');
const pool = require('../config/database');
const { optionalAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/activity
// Phase 7A truth fix: only return activities tied to a real, signed-up user.
// Previously this endpoint returned seed rows with user_id IS NULL, which
// surfaced as fabricated "friend activity" in the social feed. The directive
// forbids fake users / seed activity. Frontend has a polished empty state
// when activities=[].
router.get('/', optionalAuth, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 30, 100);
    const result = await pool.query(
      `SELECT a.id, a.user_id, a.user_name, a.user_display_name, a.user_avatar,
              a.type, a.venue_id, a.venue_name, a.venue_type, a.venue_neighborhood,
              a.venue_image, a.venue_rating, a.content, a.rating, a.likes, a.comments,
              a.created_at
       FROM activities a
       WHERE a.user_id IS NOT NULL
       ORDER BY a.created_at DESC
       LIMIT $1`,
      [limit]
    );
    // venue_rating is a copy of the unsourced venues.rating column. A member's own
    // activity rating, when present, stays on `rating`.
    res.json({ activities: result.rows.map(row => ({...row, venue_rating: null})), total: result.rows.length, source: 'real-users-only' });
  } catch (err) {
    console.error('Activity feed error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;