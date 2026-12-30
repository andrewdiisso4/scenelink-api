'use strict';
const H = require('./shared');
const ROLES = new Set(['all', 'editor', 'critic', 'influencer', 'explorer']);
const ROLE_SQL = {
  all: 'TRUE',
  editor: "EXISTS (SELECT 1 FROM account_badges b WHERE b.user_id=u.id AND b.badge='editor' AND b.revoked_at IS NULL)",
  critic: "EXISTS (SELECT 1 FROM account_badges b WHERE b.user_id=u.id AND b.badge='critic' AND b.revoked_at IS NULL)",
  influencer: "EXISTS (SELECT 1 FROM account_badges b WHERE b.user_id=u.id AND b.badge='influencer' AND b.revoked_at IS NULL)",
  explorer: "NOT EXISTS (SELECT 1 FROM account_badges b WHERE b.user_id=u.id AND b.revoked_at IS NULL AND b.badge IN ('editor','critic','influencer'))",
};

function flag(value, name) {
  if (value == null) return false;
  if (typeof value !== 'boolean') throw new H.HttpError(400, `${name} must be true or false`);
  return value;
}
function ratingOf(value) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^\d(\.\d{1,2})?$/.test(value) ? Number(value) : NaN);
  if (!Number.isFinite(n) || n < 1 || n > 5) throw new H.HttpError(400, 'Rating must be between 1 and 5');
  return Math.round(n * 100) / 100;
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
function photoList(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 4) throw new H.HttpError(400, 'Add up to 4 photos');
  return value.map(item => H.https(item));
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
function asList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch (_) { return []; } }
  return [];
}
function present(row) {
  const slug = String(row.venue_slug || '');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug)) return null;
  const badges = asList(row.badges).filter(badge => ROLE_SQL[badge]);
  const photos = asList(row.photo_urls).map(usablePhoto).filter(Boolean);
  const venuePhoto = row.has_real_photo === true ? usablePhoto(row.image_url) : null;
  return {
    id: row.id,
    kind: 'review',
    rating: row.rating == null ? null : Number(row.rating),
    content: row.content || '',
    created_at: row.created_at,
    visit_date: dateOnly(row.visit_date),
    standout_dishes: asList(row.standout_dishes),
    vibe_tags: asList(row.vibe_tags),
    is_comped: row.is_comped === true,
    photo_urls: photos,
    author: {
      id: row.user_id,
      username: row.username,
      display_name: row.display_name,
      avatar_url: usablePhoto(row.avatar_url),
      badges,
      explorer: badges.length === 0,
    },
    venue: {
      id: row.venue_id,
      name: row.venue_name,
      slug: slug.toLowerCase(),
      href: '/venues/' + slug.toLowerCase(),
      neighborhood: row.venue_neighborhood,
      neighborhood_slug: row.neighborhood_slug,
      photo_url: venuePhoto,
    },
  };
}

function install({ router, pool, auth, write }) {
  router.get('/discover', auth.optionalAuth, H.noStore, H.wrap(async (req, res) => {
    const role = req.query.role == null || req.query.role === '' ? 'all' : String(req.query.role);
    if (!ROLES.has(role)) throw new H.HttpError(400, 'Role must be all, editor, critic, influencer, or explorer');
    const neighborhood = req.query.neighborhood == null || req.query.neighborhood === '' ? null : String(req.query.neighborhood);
    if (neighborhood && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(neighborhood)) throw new H.HttpError(400, 'Invalid neighborhood');
    const limit = H.integer(req.query.limit, 12, 1, 24);
    const scope = 'discover:' + role + ':' + (neighborhood || '');
    const cur = H.cursor(req.query.cursor, scope);
    const rows = await pool.query(`SELECT r.id, r.rating, r.content, r.created_at, r.visit_date, r.standout_dishes, r.vibe_tags, r.is_comped, r.photo_urls,
        ${H.timeSQL('r')}, 'review'::text AS kind,
        u.id AS user_id, u.username, u.display_name, u.avatar_url,
        COALESCE((SELECT jsonb_agg(b.badge ORDER BY b.badge) FROM account_badges b WHERE b.user_id=u.id AND b.revoked_at IS NULL), '[]'::jsonb) AS badges,
        v.id AS venue_id, v.slug AS venue_slug, v.name AS venue_name, v.neighborhood AS venue_neighborhood, v.neighborhood_slug, v.image_url, v.has_real_photo
      FROM reviews r
      JOIN users u ON u.id=r.user_id
      JOIN venues v ON v.id=r.venue_id AND v.is_active IS TRUE AND v.slug IS NOT NULL
        AND COALESCE(v.business_status,'') NOT ILIKE 'CLOSED%'
        AND lower(COALESCE(v.business_status,'')) NOT IN ('temporarily_closed','permanently_closed')
      WHERE COALESCE((to_jsonb(r)->>'discover_opt_in')::boolean, false) IS TRUE
        AND ${H.reviewAudienceSQL()}
        AND ${H.notMutedSQL()}
        AND COALESCE(u.is_private, false) = false
        AND ${H.reviewModerationSQL('r')}
        AND ${H.reviewReportSQL('r')}
        AND ${ROLE_SQL[role]}
        AND ($2::text IS NULL OR v.neighborhood_slug = $2)
        AND ($3::timestamptz IS NULL OR (r.created_at, r.id) < ($3::timestamptz, $4::uuid))
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT $5`, [req.user?.id || null, neighborhood, cur?.t || null, cur?.i || null, limit + 1]);
    const page = H.page(rows.rows, limit, scope);
    res.json({ items: page.items.map(present).filter(Boolean), has_more: page.has_more, next_cursor: page.next_cursor, role, neighborhood });
  }));

  router.post('/reviews', auth.requireAuth, H.noStore, write, H.wrap(async (req, res) => {
    const body = req.body || {};
    const venueId = H.id(body.venue_id, 'venue');
    const rating = ratingOf(body.rating);
    const Reviews = require('./reviews');
    const content = Reviews.reviewContent(body.content);
    const dishes = phraseList(body.standout_dishes, 'standout dishes', 6, /^[\p{L}\p{N}][\p{L}\p{N} '&.,-]{0,78}$/u);
    const tags = phraseList(body.vibe_tags, 'vibe tags', 8, /^[a-z0-9][a-z0-9 -]{0,31}$/i).map(tag => tag.toLowerCase());
    const visited = visitDate(body.visit_date);
    const comped = flag(body.is_comped, 'is_comped');
    const discover = flag(body.discover_opt_in, 'discover_opt_in');
    const review = await H.transaction(pool, async db => {
      const actor = await db.query(`SELECT id, is_private FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false AND NOT ${H.fixtureAccountSQL('u')}`, [req.user.id]);
      if (!actor.rows.length) throw new H.HttpError(403, 'This account cannot publish reviews');
      if (discover && actor.rows[0].is_private) throw new H.HttpError(400, 'Public profiles can share reviews on Discover. Private profiles stay off Discover.');
      const venue = await db.query(`SELECT id FROM venues WHERE id=$1 AND is_active IS TRUE AND COALESCE(business_status,'') NOT ILIKE 'CLOSED%' AND lower(COALESCE(business_status,'')) NOT IN ('temporarily_closed','permanently_closed')`, [venueId]);
      if (!venue.rows.length) throw new H.HttpError(404, 'Venue unavailable');
      const photos = await Reviews.ownedPhotos(db, req.user.id, body.photo_urls);
      const existing = await db.query('SELECT id FROM reviews WHERE user_id=$1 AND venue_id=$2 LIMIT 1', [req.user.id, venueId]);
      if (existing.rows.length) throw new H.HttpError(409, 'You already reviewed this venue. Edit your review instead.', 'REVIEW_EXISTS');
      const recent = await db.query(`SELECT count(*)::int AS n FROM reviews WHERE user_id=$1 AND created_at > NOW() - interval '1 hour'`, [req.user.id]);
      if ((recent.rows[0]?.n || 0) >= 8) throw new H.HttpError(429, 'Too many reviews just now. Try again later.');
      try {
        const inserted = await db.query(`INSERT INTO reviews (user_id, venue_id, rating, content, standout_dishes, vibe_tags, visit_date, is_comped, discover_opt_in, photo_urls)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10::jsonb)
        RETURNING id, rating, content, created_at, standout_dishes, vibe_tags, visit_date, is_comped, discover_opt_in, photo_urls`,
        [req.user.id, venueId, rating, content || '', JSON.stringify(dishes), JSON.stringify(tags), visited, comped, discover, JSON.stringify(photos)]);
        return inserted.rows[0];
      } catch (err) {
        if (err && err.code === '23505') throw new H.HttpError(409, 'You already reviewed this venue. Edit your review instead.', 'REVIEW_EXISTS');
        throw err;
      }
    });
    try { await require('../loyalty/service').afterReview(pool, req.user.id, Object.assign({ venue_id: venueId }, review)); }
    catch (err) { console.error('[loyalty] review', err && err.message); }
    res.status(201).json({ review });
  }));

  router.post('/badge-applications', auth.requireAuth, H.noStore, write, H.wrap(async (req, res) => {
    const badge = req.body?.badge;
    if (!['editor', 'critic', 'influencer'].includes(badge)) throw new H.HttpError(400, 'Apply for editor, critic, or influencer');
    const statement = H.text(req.body?.statement, 'statement', 2000, { required: true });
    if (statement.length < 20) throw new H.HttpError(400, 'Tell us a bit more (at least 20 characters)');
    const saved = await H.transaction(pool, async db => {
      const actor = await db.query(`SELECT id FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false AND NOT ${H.fixtureAccountSQL('u')}`, [req.user.id]);
      if (!actor.rows.length) throw new H.HttpError(403, 'This account cannot apply for a badge');
      const held = await db.query('SELECT id FROM account_badges WHERE user_id=$1 AND badge=$2 AND revoked_at IS NULL', [req.user.id, badge]);
      if (held.rows.length) throw new H.HttpError(409, 'You already have this badge');
      const open = await db.query(`SELECT id FROM badge_applications WHERE user_id=$1 AND badge=$2 AND status='pending'`, [req.user.id, badge]);
      if (open.rows.length) return { already_applied: true, badge };
      const inserted = await db.query(`INSERT INTO badge_applications(user_id, badge, statement)
        VALUES ($1,$2,$3) RETURNING id, badge, status, created_at`, [req.user.id, badge, statement]);
      return { application: inserted.rows[0] };
    });
    res.status(saved.already_applied ? 200 : 201).json(saved);
  }));
}

module.exports = { install, present };
