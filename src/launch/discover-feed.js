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
function reviewContent(value) {
  const text = H.text(value, 'review', 4000);
  if (text && /(.)\1{12,}/u.test(text)) throw new H.HttpError(400, 'Please write a real review instead of repeated characters');
  if ((text.match(/https?:\/\//gi) || []).length > 3) throw new H.HttpError(400, 'Reviews can include at most 3 links');
  return text;
}
async function ownedPhotos(db, me, value) {
  const urls = photoList(value);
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

  // One current review per member and venue. Identical retries reuse the existing row;
  // different text must go through author-owned, versioned editing. Soft delete keeps a tombstone.
  const fields = 'id, user_id, venue_id, rating, content, created_at, edited_at, review_revision, author_deleted_at, is_hidden, moderation_status, standout_dishes, vibe_tags, visit_date, is_comped, discover_opt_in, photo_urls';
  const lockReview = (db, member, venue) => db.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    ['scenelink:review:' + member + ':' + venue]);
  async function reviewActor(db, member) {
    const actor = await db.query(`SELECT id, is_private FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false AND NOT ${H.fixtureAccountSQL('u')} FOR SHARE`, [member]);
    if (!actor.rows.length) throw new H.HttpError(403, 'This account cannot publish reviews');
    return actor.rows[0];
  }
  async function reviewInput(db, me, body, previous = {}) {
    const take = name => body[name] === undefined ? previous[name] : body[name];
    return {
      rating: ratingOf(take('rating')),
      content: reviewContent(take('content')),
      standout_dishes: phraseList(take('standout_dishes'), 'standout dishes', 6, /^[\p{L}\p{N}][\p{L}\p{N} '&.,-]{0,78}$/u),
      vibe_tags: phraseList(take('vibe_tags'), 'vibe tags', 8, /^[a-z0-9][a-z0-9 -]{0,31}$/i).map(tag => tag.toLowerCase()),
      visit_date: visitDate(body.visit_date === undefined ? dateOnly(previous.visit_date) : body.visit_date),
      is_comped: flag(take('is_comped'), 'is_comped'),
      discover_opt_in: flag(take('discover_opt_in'), 'discover_opt_in'),
      photo_urls: body.photo_urls === undefined && previous.photo_urls !== undefined ? asList(previous.photo_urls) : await ownedPhotos(db, me, take('photo_urls'))
    };
  }
  function reviewValues(input) {
    return [input.rating, input.content || '', JSON.stringify(input.standout_dishes), JSON.stringify(input.vibe_tags), input.visit_date, input.is_comped, input.discover_opt_in, JSON.stringify(input.photo_urls)];
  }
  function matchesInput(row, input) {
    return Number(row.rating) === input.rating &&
      (row.content || '') === input.content && dateOnly(row.visit_date) === input.visit_date &&
      Boolean(row.is_comped) === input.is_comped && Boolean(row.discover_opt_in) === input.discover_opt_in &&
      ['standout_dishes','vibe_tags','photo_urls'].every(k => JSON.stringify(asList(row[k])) === JSON.stringify(input[k]));
  }
  function revision(body) {
    if (!Number.isSafeInteger(body.review_revision) || body.review_revision < 0) throw new H.HttpError(400, 'Review revision is required');
    return body.review_revision;
  }
  async function ownReview(db, me, rid) {
    const found = await db.query('SELECT ' + fields + ' FROM reviews WHERE id=$1 AND user_id=$2', [rid, me]);
    if (!found.rows.length) throw new H.HttpError(404, 'Review unavailable');
    return found.rows[0];
  }
  async function canChange(db, id) {
    const r = await db.query(`SELECT 1 FROM reviews r WHERE id=$1 AND ${H.reviewModerationSQL('r')} AND ${H.reviewReportSQL('r')}`, [id]);
    return r.rows.length > 0;
  }
  async function setReview(db, id, me, input) {
    const result = await db.query(`UPDATE reviews SET rating=$3, content=$4, standout_dishes=$5::jsonb, vibe_tags=$6::jsonb,
      visit_date=$7, is_comped=$8, discover_opt_in=$9, photo_urls=$10::jsonb, edited_at=NOW(), review_revision=review_revision+1
      WHERE id=$1 AND user_id=$2 RETURNING ${fields}`, [id, me, ...reviewValues(input)]);
    return result.rows[0];
  }
  router.post('/reviews', auth.requireAuth, H.noStore, write, H.wrap(async (req, res) => {
    const body = req.body || {}, me=req.user.id;
    const venue = H.id(body.venue_id, 'venue');
    const result = await H.transaction(pool, async db => {
      await lockReview(db, me, venue);
      const actor = await reviewActor(db, me);
      const input = await reviewInput(db, me, body);
      if (input.discover_opt_in && actor.is_private) throw new H.HttpError(400, 'Public profiles can share reviews on Discover. Private profiles stay off Discover.');
      const venueRow = await db.query(`SELECT id FROM venues v WHERE id=$1 AND is_active IS TRUE AND COALESCE(business_status,'') NOT ILIKE 'CLOSED%' AND lower(COALESCE(business_status,'')) NOT IN ('temporarily_closed','permanently_closed') AND (to_jsonb(v)->>'hidden_at') IS NULL`, [venue]);
      if (!venueRow.rows.length) throw new H.HttpError(404, 'Venue unavailable');
      const recent = await db.query(`SELECT count(*)::int AS n FROM reviews WHERE user_id=$1 AND created_at > NOW() - interval '1 hour' AND (to_jsonb(reviews)->>'author_deleted_at') IS NULL`, [me]);
      if ((recent.rows[0]?.n || 0) >= 8) throw new H.HttpError(429, 'Too many reviews just now. Try again later.');
      const existing = await db.query('SELECT ' + fields + ' FROM reviews WHERE user_id=$1 AND venue_id=$2 ORDER BY created_at DESC,id DESC FOR UPDATE', [me,venue]);
      const current = existing.rows.find(r => !r.author_deleted_at);
      if (current) {
        if (matchesInput(current,input) && await canChange(db,current.id)) return {review:current,replayed:true};
        throw new H.HttpError(409, 'You already have a review for this venue. Edit your existing review instead.', 'REVIEW_ALREADY_EXISTS');
      }
      const deleted = existing.rows[0];
      if (deleted) {
        const reports = await db.query(`SELECT 1 FROM content_reports WHERE target_type='review' AND target_id=$1 LIMIT 1`,[deleted.id]);
        if (deleted.moderation_status !== 'visible' || reports.rows.length) throw new H.HttpError(409, 'This review cannot be republished.', 'REVIEW_MODERATION_REQUIRED');
        if (Date.now()-new Date(deleted.author_deleted_at).getTime() < 86400000) throw new H.HttpError(409, 'Please wait 24 hours before reviewing this venue again.', 'REVIEW_COOLDOWN');
        const restored = await db.query(`UPDATE reviews SET author_deleted_at=NULL,is_hidden=false,created_at=NOW()
          WHERE id=$1 AND user_id=$2 RETURNING id`, [deleted.id,me]);
        return {review:await setReview(db,restored.rows[0].id,me,input),replayed:false};
      }
      const inserted = await db.query(`INSERT INTO reviews (user_id, venue_id, rating, content, standout_dishes, vibe_tags, visit_date, is_comped, discover_opt_in, photo_urls)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10::jsonb) RETURNING ${fields}`,
        [me, venue, ...reviewValues(input)]);
      return {review:inserted.rows[0],replayed:false};
    });
    if (!result.replayed) try { await require('../loyalty/service').afterReview(pool, me, Object.assign({venue_id:venue},result.review)); }
    catch (err) { console.error('[loyalty] review', err && err.message); }
    res.status(result.replayed ? 200 : 201).json(result);
  }));
  router.patch('/reviews/:reviewId', auth.requireAuth, H.noStore, write, H.wrap(async(req,res) => {
    const body=req.body||{}, me=req.user.id, rid=H.id(req.params.reviewId,'review'), expected=revision(body);
    const review=await H.transaction(pool, async db=>{
      const venue=(await ownReview(db,me,rid)).venue_id;
      await lockReview(db,me,venue);
      const actor=await reviewActor(db,me), current=await ownReview(db,me,rid);
      if (current.author_deleted_at) throw new H.HttpError(404,'Review unavailable');
      if (current.review_revision!==expected) throw new H.HttpError(409,'Review changed. Reload before editing.','STALE_REVIEW');
      if (!await canChange(db,rid)) throw new H.HttpError(409,'A hidden or moderated review cannot be edited. You can remove it.','REVIEW_MODERATION_REQUIRED');
      const input=await reviewInput(db,me,body,current);
      if(input.discover_opt_in && actor.is_private)throw new H.HttpError(400,'Public profiles can share reviews on Discover. Private profiles stay off Discover.');
      return matchesInput(current,input)?current:setReview(db,rid,me,input);
    });
    res.json({review});
  }));
  router.delete('/reviews/:reviewId', auth.requireAuth, H.noStore, write, H.wrap(async(req,res) => {
    const me=req.user.id, rid=H.id(req.params.reviewId,'review'), expected=revision(req.body||{});
    const result=await H.transaction(pool,async db=>{
      const venue=(await ownReview(db,me,rid)).venue_id;
      await lockReview(db,me,venue);
      const current=await ownReview(db,me,rid);
      if(current.author_deleted_at)return {deleted:true,replayed:true};
      if(current.review_revision!==expected)throw new H.HttpError(409,'Review changed. Reload before removing.','STALE_REVIEW');
      const eligible=await canChange(db,rid);
      await db.query(`UPDATE reviews SET content='',photo_urls='[]'::jsonb,standout_dishes='[]'::jsonb,vibe_tags='[]'::jsonb,
        visit_date=NULL,is_comped=false,discover_opt_in=false,is_hidden=true,author_deleted_at=NOW(),review_revision=review_revision+1,
        moderation_status=CASE WHEN $3 THEN moderation_status ELSE 'hidden' END
        WHERE id=$1 AND user_id=$2`,[rid,me,eligible]);
      return {deleted:true,replayed:false};
    });
    res.json(result);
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
