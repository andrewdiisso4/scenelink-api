const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../config/database');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const H = require('../launch/shared');
const {verified} = require('../launch/verification');
const { availableVenueSQL } = require('../services/venue-helpers');

const router = express.Router();
const write = rateLimit({windowMs:60000, max:90, standardHeaders:true, legacyHeaders:false,
  keyGenerator:req => req.user.id, message:{error:'Too many actions. Wait a minute and try again.'}});

// UUID format validator
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/reviews?venue_id=xxx
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { venue_id } = req.query;
    if (!venue_id) return res.status(400).json({ error: 'venue_id is required' });
    if (!UUID_RE.test(venue_id)) return res.status(400).json({ error: 'Invalid venue_id format', reviews: [] });

    const result = await pool.query(
      `SELECT r.id, r.rating, r.content, r.created_at,
              u.display_name, u.avatar_url
       FROM reviews r JOIN users u ON r.user_id = u.id
       WHERE r.venue_id = $1 ORDER BY r.created_at DESC LIMIT 20`,
      [venue_id]
    );
    res.json({ reviews: result.rows });
  } catch (err) {
    console.error('Reviews error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/reviews
router.post('/', requireAuth, H.noStore, write, H.wrap(async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new H.HttpError(400, 'Expected a review');
  const venueId = H.id(body.venue_id, 'venue_id'), rating = body.rating;
  if (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 1 || rating > 5) {
    throw new H.HttpError(400, 'Rating must be a number between 1 and 5');
  }
  const content = H.text(body.content, 'review', 2000);
  // Optional for older clients; a current client retains this ID across an
  // uncertain response. Distinct IDs still allow multiple authored reviews.
  const reviewId = H.newId(body.client_id);
  const completion = await H.transaction(pool, async db => {
    // This legacy POST remains mounted after the canonical review read route.
    // Apply the same narrow fixture policy before either review or rating writes.
    const participant = await db.query(
      `SELECT u.id,u.email,u.auth_version,u.is_active,u.is_suspended,u.email_verified_at,u.verified_email,
        ${H.nonFixtureSQL()} AS may_review FROM users u WHERE u.id = $1 FOR UPDATE`,
      [req.user.id]
    );
    const author=participant.rows[0];
    if (!author || author.is_active!==true || author.is_suspended || Number(author.auth_version)!==Number(req.user.auth_version) ||
        !Number.isInteger(req.authExpires) || req.authExpires<=Math.floor(Date.now()/1000)) throw new H.HttpError(401,'Session expired or revoked','AUTH_SESSION_INVALID');
    const revoked=await db.query('SELECT 1 FROM auth_revocations WHERE token_hash=$1 AND expires_at>NOW()',[req.authTokenHash]);
    if (revoked.rows.length) throw new H.HttpError(401,'Session expired or revoked','AUTH_SESSION_INVALID');
    if (!author.may_review) throw new H.HttpError(403, 'Social participation unavailable');
    if (!verified(author)) throw new H.HttpError(403,'Verify your email before posting a review.','EMAIL_VERIFICATION_REQUIRED');

    async function previous() {
      // Never return another author's record or its contents on a collision.
      const found=await db.query(`SELECT id,user_id,venue_id,rating,content,created_at,
        (venue_id=$3::uuid AND rating=$4::numeric(3,2) AND COALESCE(content,'')=$5) AS same_request
        FROM reviews WHERE id=$1 AND user_id=$2`,[reviewId,author.id,venueId,rating,content]);
      const row=found.rows[0];
      if (row && !row.same_request) throw new H.HttpError(409,'This review request has already been used. Refresh your reviews before starting another.','REVIEW_REQUEST_CONFLICT');
      if (row) {delete row.same_request;return row;}
      return null;
    }
    const replay=await previous();
    // A committed receipt remains meaningful if a listing was withdrawn after
    // the first write. This does not restore its public visibility or aggregate.
    if (replay) return {review:replay,replayed:true};

    // Lock before inserting so concurrent reviews serialize their aggregate updates.
    // The availability check is re-evaluated if a venue update held this row first.
    const venue = await db.query(`SELECT id FROM venues WHERE id=$1 AND ${availableVenueSQL('')} FOR UPDATE`, [venueId]);
    if (!venue.rows.length) throw new H.HttpError(404, 'Venue unavailable');
    const result = await db.query(
      `INSERT INTO reviews (id, user_id, venue_id, rating, content) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING RETURNING id, user_id, venue_id, rating, content, created_at`,
      [reviewId, req.user.id, venueId, rating, content]
    );
    if (!result.rows.length) {
      const duplicate=await previous();
      if (!duplicate) throw new H.HttpError(409,'This review request has already been used. Refresh your reviews before starting another.','REVIEW_REQUEST_CONFLICT');
      return {review:duplicate,replayed:true};
    }

    // Update venue rating
    await db.query(
      `UPDATE venues SET
        rating = (SELECT COALESCE(AVG(rating), 0) FROM reviews WHERE venue_id = $1),
        review_count = (SELECT COUNT(*) FROM reviews WHERE venue_id = $1),
        updated_at = NOW()
       WHERE id = $1`,
      [venueId]
    );

    return {review:result.rows[0],replayed:false};
  });
  completion.review.rating=Number(completion.review.rating);
  completion.review.content=completion.review.content||'';
  res.status(completion.replayed?200:201).json(completion);
}));

module.exports = router;
