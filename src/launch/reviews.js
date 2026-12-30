'use strict';
// Canonical member-review reads and author edit/delete. Writes that create a
// review stay on POST /reviews so older clients keep working. Owner responses
// are written only through the verified business routes.
const H = require('./shared');

function asList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
    catch (_) { return []; }
  }
  return [];
}
function usablePhoto(url) {
  if (typeof url !== 'string' || !url || /placeholder|unsplash\.com|pexels\.com/i.test(url)) return null;
  if (/^https:\/\//i.test(url)) return url;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  return null;
}
function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match ? match[1] : null;
}
function presentReview(row, viewerId) {
  const photos = asList(row.photo_urls).map(usablePhoto).filter(Boolean);
  const response = row.owner_response_id ? {
    id: row.owner_response_id,
    content: row.owner_response_content || '',
    created_at: row.owner_response_created_at,
    updated_at: row.owner_response_updated_at,
    venue_id: row.venue_id,
  } : null;
  return {
    id: row.id,
    user_id: row.user_id,
    venue_id: row.venue_id,
    rating: row.rating == null ? null : Number(row.rating),
    content: row.content || '',
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
    visit_date: dateOnly(row.visit_date),
    standout_dishes: asList(row.standout_dishes),
    vibe_tags: asList(row.vibe_tags),
    is_comped: row.is_comped === true,
    photo_urls: photos,
    username: row.username,
    display_name: row.display_name,
    avatar_url: usablePhoto(row.avatar_url),
    mine: !!(viewerId && row.user_id === viewerId),
    owner_response: response,
  };
}

const REVIEW_SELECT = `SELECT r.id, r.user_id, r.venue_id, r.rating, r.content, r.created_at,
    COALESCE((to_jsonb(r)->>'updated_at')::timestamptz, r.created_at) AS updated_at,
    to_jsonb(r)->>'visit_date' AS visit_date,
    COALESCE(to_jsonb(r)->'standout_dishes', '[]'::jsonb) AS standout_dishes,
    COALESCE(to_jsonb(r)->'vibe_tags', '[]'::jsonb) AS vibe_tags,
    COALESCE((to_jsonb(r)->>'is_comped')::boolean, false) AS is_comped,
    COALESCE(to_jsonb(r)->'photo_urls', '[]'::jsonb) AS photo_urls,
    u.username, u.display_name, u.avatar_url`;

async function attachOwnerResponses(pool, reviews) {
  if (!reviews.length) return reviews;
  try {
    const ids = reviews.map(row => row.id);
    const found = await pool.query(
      `SELECT id, review_id, venue_id, content, created_at, updated_at
         FROM review_owner_responses WHERE review_id = ANY($1::uuid[])`,
      [ids]
    );
    const byReview = new Map(found.rows.map(row => [row.review_id, row]));
    for (const review of reviews) {
      const row = byReview.get(review.id);
      review.owner_response = row ? {
        id: row.id, content: row.content, created_at: row.created_at,
        updated_at: row.updated_at, venue_id: row.venue_id,
      } : null;
    }
  } catch (_) {
    for (const review of reviews) if (review.owner_response === undefined) review.owner_response = null;
  }
  return reviews;
}

async function listVenueReviews(pool, viewerId, venueId) {
  const vid = H.id(venueId, 'venue');
  const audience = [viewerId || null, vid];
  const where = `r.venue_id = $2 AND ${H.reviewAudienceSQL()} AND ${H.notMutedSQL()} AND ${H.reviewModerationSQL('r')} AND ${H.reviewReportSQL('r')}`;
  const listed = await pool.query(
    `${REVIEW_SELECT}
       FROM reviews r JOIN users u ON u.id = r.user_id
      WHERE ${where}
      ORDER BY r.created_at DESC, r.id DESC LIMIT 50`,
    audience
  );
  const totals = await pool.query(
    `SELECT count(*)::int AS count, round(avg(r.rating)::numeric, 2) AS average
       FROM reviews r JOIN users u ON u.id = r.user_id
      WHERE ${where}`,
    audience
  );
  const count = totals.rows[0]?.count || 0;
  const average = count ? Number(totals.rows[0].average) : null;
  const reviews = listed.rows.map(row => presentReview(row, viewerId || null));
  await attachOwnerResponses(pool, reviews);
  return {
    reviews,
    summary: {
      count,
      average,
      community_rating: average,
      source: 'member_reviews',
    },
  };
}

function ratingOf(value) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^\d(\.\d{1,2})?$/.test(value) ? Number(value) : NaN);
  if (!Number.isFinite(n) || n < 1 || n > 5) throw new H.HttpError(400, 'Rating must be between 1 and 5');
  return Math.round(n * 100) / 100;
}
function reviewContent(value) {
  const content = H.text(value, 'review', 4000);
  if (!content) return '';
  if (content.length < 8) throw new H.HttpError(400, 'Write a little more, or leave the review text blank');
  const links = content.match(/https?:\/\//gi) || [];
  if (links.length >= 3) throw new H.HttpError(400, 'Reviews cannot include several links');
  if (/^(.)\1{19,}$/u.test(content.replace(/\s+/g, ''))) throw new H.HttpError(400, 'Please write a genuine review');
  return content;
}
function phraseList(value, name, max, pattern) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) throw new H.HttpError(400, `Invalid ${name}`);
  return value.map(item => {
    if (typeof item !== 'string') throw new H.HttpError(400, `Invalid ${name}`);
    const text = item.trim().replace(/\s+/g, ' ');
    if (!pattern.test(text)) throw new H.HttpError(400, `Invalid ${name}`);
    return text;
  });
}
function visitDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new H.HttpError(400, 'Invalid visit date');
  const day = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) throw new H.HttpError(400, 'Invalid visit date');
  const max = new Date();
  max.setUTCDate(max.getUTCDate() + 1);
  if (day.getTime() > max.getTime() || value < '2000-01-01') throw new H.HttpError(400, 'Invalid visit date');
  return value;
}
function flag(value, name) {
  if (value == null) return false;
  if (typeof value !== 'boolean') throw new H.HttpError(400, `${name} must be true or false`);
  return value;
}
async function ownedPhotos(db, me, value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 4) throw new H.HttpError(400, 'Add up to 4 photos');
  const urls = value.map(item => H.https(item));
  if (!urls.length) return [];
  let owned;
  try {
    owned = await db.query(
      `SELECT url FROM media_assets WHERE owner_id=$1 AND kind='review' AND url = ANY($2::text[])`,
      [me, urls]
    );
  } catch (_) {
    throw new H.HttpError(400, 'Upload review photos to your account first');
  }
  const have = new Set(owned.rows.map(row => row.url));
  if (urls.some(url => !have.has(url))) throw new H.HttpError(400, 'Upload review photos to your account first');
  return urls;
}

async function loadOwnReview(db, me, reviewId) {
  const id = H.id(reviewId, 'review');
  const row = await db.query(
    `SELECT r.id, r.user_id, r.venue_id FROM reviews r
      WHERE r.id=$1 AND r.user_id=$2
        AND COALESCE((to_jsonb(r)->>'is_hidden')::boolean, false) IS NOT TRUE`,
    [id, me]
  );
  if (!row.rows.length) throw new H.HttpError(404, 'Review unavailable');
  return row.rows[0];
}

function install({ router, pool, auth, write }) {
  router.patch('/reviews/:identifier', auth.requireAuth, H.noStore, write, H.wrap(async (req, res) => {
    const body = req.body || {};
    const review = await H.transaction(pool, async db => {
      const actor = await db.query(`SELECT id, is_private FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false AND NOT ${H.fixtureAccountSQL('u')}`, [req.user.id]);
      if (!actor.rows.length) throw new H.HttpError(403, 'This account cannot publish reviews');
      const current = await loadOwnReview(db, req.user.id, req.params.identifier);
      const rating = body.rating == null ? null : ratingOf(body.rating);
      const content = body.content === undefined ? null : reviewContent(body.content);
      const dishes = body.standout_dishes === undefined ? null : phraseList(body.standout_dishes, 'standout dishes', 6, /^[\p{L}\p{N}][\p{L}\p{N} '&.,-]{0,78}$/u);
      const tags = body.vibe_tags === undefined ? null : phraseList(body.vibe_tags, 'vibe tags', 8, /^[a-z0-9][a-z0-9 -]{0,31}$/i).map(tag => tag.toLowerCase());
      const visited = body.visit_date === undefined ? undefined : visitDate(body.visit_date);
      const comped = body.is_comped === undefined ? null : flag(body.is_comped, 'is_comped');
      const discover = body.discover_opt_in === undefined ? null : flag(body.discover_opt_in, 'discover_opt_in');
      if (discover && actor.rows[0].is_private) throw new H.HttpError(400, 'Public profiles can share reviews on Discover. Private profiles stay off Discover.');
      const photos = body.photo_urls === undefined ? null : await ownedPhotos(db, req.user.id, body.photo_urls);
      const updated = await db.query(
        `UPDATE reviews SET
            rating = COALESCE($3, rating),
            content = COALESCE($4, content),
            standout_dishes = COALESCE($5::jsonb, standout_dishes),
            vibe_tags = COALESCE($6::jsonb, vibe_tags),
            visit_date = CASE WHEN $7::boolean THEN $8::date ELSE visit_date END,
            is_comped = COALESCE($9, is_comped),
            discover_opt_in = COALESCE($10, discover_opt_in),
            photo_urls = COALESCE($11::jsonb, photo_urls),
            updated_at = clock_timestamp()
          WHERE id=$1 AND user_id=$2
          RETURNING id, venue_id, rating, content, created_at, updated_at, standout_dishes, vibe_tags, visit_date, is_comped, discover_opt_in, photo_urls`,
        [current.id, req.user.id, rating, content, dishes ? JSON.stringify(dishes) : null, tags ? JSON.stringify(tags) : null,
          visited !== undefined, visited === undefined ? null : visited, comped, discover, photos ? JSON.stringify(photos) : null]
      );
      if (!updated.rows.length) throw new H.HttpError(404, 'Review unavailable');
      return updated.rows[0];
    });
    res.json({ review });
  }));

  router.delete('/reviews/:identifier', auth.requireAuth, H.noStore, write, H.wrap(async (req, res) => {
    const reviewId = H.id(req.params.identifier, 'review');
    const deleted = await pool.query('DELETE FROM reviews WHERE id=$1 AND user_id=$2 RETURNING id, venue_id', [reviewId, req.user.id]);
    if (!deleted.rows.length) throw new H.HttpError(404, 'Review unavailable');
    res.json({ deleted: true, id: deleted.rows[0].id, venue_id: deleted.rows[0].venue_id });
  }));
}

module.exports = {
  install, listVenueReviews, presentReview, attachOwnerResponses,
  ratingOf, reviewContent, phraseList, visitDate, flag, ownedPhotos,
};
