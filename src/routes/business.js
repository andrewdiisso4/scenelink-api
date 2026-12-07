const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const { generateBusinessToken: generateToken, requireBusinessAuth: requireAuth } = require('../middleware/auth');
const H = require('../launch/shared');
const identity = require('../launch/identity');
const {businessVenue} = require('../services/business-venue-dto');
const {availableVenueSQL} = require('../services/venue-helpers');
const {visibleDiscoveryVenueSQL} = require('../services/venue-duplicate-discovery');

const router = express.Router();

// Rate limiters for sensitive endpoints
const { authLimiter, passwordResetLimiter, contactLimiter } = require('../middleware/rateLimits');

// ═══════════════════════════════════════════════════════════════════
// Ensure business_users table exists (idempotent)
// ═══════════════════════════════════════════════════════════════════
async function ensureBusinessTables() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS business_users (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            email VARCHAR(255) UNIQUE NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            venue_name VARCHAR(255) NOT NULL,
            venue_id UUID REFERENCES venues(id) ON DELETE SET NULL,
            tier VARCHAR(32) DEFAULT 'starter',
            phone VARCHAR(64),
            website VARCHAR(255),
            status VARCHAR(32) DEFAULT 'pending',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            last_login TIMESTAMPTZ
        );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bu_email ON business_users(email);`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bu_venue ON business_users(venue_id);`);

    // Ensure reset-token columns exist (idempotent)
    try {
        await pool.query(`ALTER TABLE business_users ADD COLUMN IF NOT EXISTS reset_token VARCHAR(128);`);
        await pool.query(`ALTER TABLE business_users ADD COLUMN IF NOT EXISTS reset_token_expires TIMESTAMPTZ;`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_bu_reset_token ON business_users(reset_token);`);
    } catch (e) { /* ignore */ }

    // Multi-venue join table (enterprise tier supports many)
    await pool.query(`
        CREATE TABLE IF NOT EXISTS business_venues (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            business_user_id UUID REFERENCES business_users(id) ON DELETE CASCADE,
            venue_id UUID REFERENCES venues(id) ON DELETE CASCADE,
            is_primary BOOLEAN DEFAULT false,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            UNIQUE(business_user_id, venue_id)
        );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bv_user ON business_venues(business_user_id);`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bv_venue ON business_venues(venue_id);`);

    // Venue photos gallery
    await pool.query(`
        CREATE TABLE IF NOT EXISTS venue_photos (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            venue_id UUID REFERENCES venues(id) ON DELETE CASCADE,
            url TEXT NOT NULL,
            caption TEXT,
            sort_order INT DEFAULT 0,
            uploaded_by UUID,
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_vph_venue ON venue_photos(venue_id, sort_order);`);

    // Venue promotions
    await pool.query(`
        CREATE TABLE IF NOT EXISTS venue_promos (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            venue_id UUID REFERENCES venues(id) ON DELETE CASCADE,
            title VARCHAR(255) NOT NULL,
            description TEXT,
            image_url TEXT,
            starts_at TIMESTAMPTZ,
            ends_at TIMESTAMPTZ,
            is_active BOOLEAN DEFAULT true,
            created_by UUID,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_promo_venue ON venue_promos(venue_id, is_active);`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_promo_dates ON venue_promos(starts_at, ends_at);`);
}
// Called after schema migrations and awaited before accepting traffic.
router.initialize = ensureBusinessTables;

// ─── Helpers ──────────────────────────────────────────────────────
function slugify(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .substring(0, 80) + '-' + Math.random().toString(36).substring(2, 8);
}

function requireBusiness(req, res, next) {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (req.user.role !== 'business') {
        return res.status(403).json({ error: 'Business account required' });
    }
    next();
}

// Both creation routes share this lock so simultaneous requests cannot create
// unlinked listings or race the account's venue limit. Ownership approval does
// not publish newly submitted venue facts.
async function lockBusinessOwner(db, req) {
    const result = await db.query(
        'SELECT venue_id, venue_name, tier, status, auth_version FROM business_users WHERE id=$1 FOR UPDATE', [req.user.id]
    );
    if (!result.rows.length) throw new H.HttpError(404, 'User not found');
    const owner = result.rows[0];
    if (owner.status !== 'active') throw new H.HttpError(403, 'Venue access requires an approved, active account');
    // Approval/revocation may commit after middleware authenticates this request
    // but before its owner lock is acquired. Never let that old session write.
    if (owner.auth_version !== req.user.auth_version || !Number.isInteger(req.authExpires) || req.authExpires * 1000 <= Date.now() ||
        (await db.query('SELECT 1 FROM business_auth_revocations WHERE token_hash=$1 AND expires_at>NOW()', [req.authTokenHash])).rows.length)
        throw new H.HttpError(401, 'Business session expired or revoked. Sign in again.');
    return owner;
}

async function requireVenueSlot(db, id, tier) {
    tier = tier || 'starter';
    const result = await db.query(
        `SELECT COUNT(*)::int AS n FROM (
            SELECT venue_id FROM business_users WHERE id=$1 AND venue_id IS NOT NULL
            UNION
            SELECT venue_id FROM business_venues WHERE business_user_id=$1
         ) a`, [id]
    );
    const current = result.rows[0].n;
    const max = tier === 'enterprise' ? 99 : (tier === 'pro' ? 3 : 1);
    if (current >= max) {
        const error = new H.HttpError(403, `Your ${tier} plan allows ${max} venue${max === 1 ? '' : 's'}. Upgrade to add more.`);
        error.venueLimit = {current, max, tier};
        throw error;
    }
}

// ═══════════════════════════════════════════════════════════════════
// POST /api/business/claim — record an unassigned ownership-review request
// ═══════════════════════════════════════════════════════════════════
router.post('/claim', authLimiter, async (req, res) => {
    try {
        const body = req.body || {};
        const venue_name = H.text(body.venue_name || body.venueName, 'venue name', 255, {required:true});
        const email = identity.email(body.email);
        const password = body.password;
        const tier = body.tier;
        const phone = body.phone;
        const website = body.website;
        if (!venue_name || !email || !password) {
            return res.status(400).json({ error: 'venue_name, email, and password are required' });
        }
        identity.password(password);

        const existing = await pool.query('SELECT id FROM business_users WHERE LOWER(email)=LOWER($1)', [email]);
        if (existing.rows.length) {
            return res.status(409).json({ error: 'This email is already registered. Please sign in instead.' });
        }

        const password_hash = await bcrypt.hash(password, 12);

        // A name, a submitted venue ID, or a search result is claimant intent,
        // not ownership evidence. Keep the access-bearing link empty until a
        // separate review verifies the operator and the exact location.
        const insert = await pool.query(
            `INSERT INTO business_users (email, password_hash, venue_name, venue_id, tier, phone, website, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'pending')
             RETURNING id, email, venue_name, venue_id, tier, status, created_at`,
            [email, password_hash, venue_name, null, tier || 'starter', phone || null, website || null]
        );

        const user = insert.rows[0];
        // Matching a public venue name is not proof of ownership.
        res.status(202).json({
            ok: true,
            pending_review: true,
            message: 'Your claim was received. Venue access begins after ownership review.',
            user: {
                id: user.id,
                email: user.email,
                venue_name: user.venue_name,
                venue_id: user.venue_id,
                tier: user.tier,
                status: user.status,
                role: 'business',
                matched_venue: null
            }
        });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/claim]', err);
        res.status(500).json({ error: 'Failed to claim venue', detail: err.message });
    }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/business/login
// ═══════════════════════════════════════════════════════════════════
router.post('/login', authLimiter, async (req, res) => {
    try {
        const { email, password } = req.body || {};
        if (!email || !password) {
            return res.status(400).json({ error: 'Email and password are required' });
        }

        const result = await pool.query(
            `SELECT id, email, password_hash, venue_name, venue_id, tier, status, auth_version FROM business_users WHERE LOWER(email)=LOWER($1)`,
            [String(email).trim()]
        );
        if (!result.rows.length) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }

        const user = result.rows[0];
        if (typeof password !== 'string' || Buffer.byteLength(password) > 72) return res.status(401).json({error:'Invalid email or password'});
        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }

        if (user.status !== 'active') return res.status(403).json({error:'Venue access requires an approved, active account'});

        pool.query('UPDATE business_users SET last_login=NOW() WHERE id=$1', [user.id]).catch(()=>{});

        let venue = null;
        if (user.venue_id) {
            try {
                const v = await pool.query(
                    `SELECT id, name, slug, type, neighborhood, city, address, rating, cover_image_url, image_url
                     FROM venues WHERE id=$1`, [user.venue_id]
                );
                if (v.rows.length) venue = v.rows[0];
            } catch (_) {}
        }

        const token = generateToken(user);

        res.json({
            ok: true,
            token,
            user: {
                id: user.id,
                email: user.email,
                venue_name: user.venue_name,
                venue_id: user.venue_id,
                tier: user.tier,
                status: user.status,
                role: 'business',
                venue: businessVenue(venue)
            }
        });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/login]', err);
        res.status(500).json({ error: 'Login failed', detail: err.message });
    }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/business/logout — revoke this operator session before client cleanup
// ═══════════════════════════════════════════════════════════════════
router.post('/logout', requireAuth, H.noStore, H.wrap(async (req, res) => {
    await pool.query('INSERT INTO business_auth_revocations(token_hash,business_user_id,expires_at) VALUES($1,$2,to_timestamp($3)) ON CONFLICT(token_hash) DO NOTHING',[req.authTokenHash,req.user.id,req.authExpires]);
    res.json({ ok:true, revoked:true });
}));

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/me — current business user + linked venue
// ═══════════════════════════════════════════════════════════════════
router.get('/me', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, email, venue_name, venue_id, tier, status, phone, website, created_at, last_login
             FROM business_users WHERE id=$1`, [req.user.id]
        );
        if (!result.rows.length) return res.status(404).json({ error: 'User not found' });

        const user = result.rows[0];
        let venue = null;
        if (user.venue_id) {
            try {
                const v = await pool.query(`SELECT * FROM venues WHERE id=$1`, [user.venue_id]);
                if (v.rows.length) venue = v.rows[0];
            } catch (_) {}
        }
        res.json({ user: { ...user, role: 'business', venue: businessVenue(venue) } });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/me]', err);
        res.status(500).json({ error: 'Failed to fetch business profile' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/venue — fetch the claimed venue
// ═══════════════════════════════════════════════════════════════════
router.get('/venue', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venueId = await resolveActiveVenueId(req);
        if (!venueId) return res.status(404).json({ error: 'No linked venue', linked: false });
        const v = await pool.query('SELECT * FROM venues WHERE id=$1', [venueId]);
        if (!v.rows.length) return res.status(404).json({ error: 'Venue not found' });
        res.json({ ok: true, venue: businessVenue(v.rows[0]) });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/venue GET]', err);
        res.status(500).json({ error: 'Failed to fetch venue' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/business/venue — CREATE a new venue listing and link it
// Used when user has no matched venue yet
// ═══════════════════════════════════════════════════════════════════
router.post('/venue', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const {
            name, description, address, neighborhood, city,
            type, cuisine, phone, website, price_level, price_label,
            cover_image_url, image_url, lat, lng, hours_display, tags,
            reservation_url, opentable_url, resy_url
        } = req.body || {};

        const venueName = H.text(name, 'name', 255, {required: true});

        // Coerce tags into jsonb (venues.tags is jsonb)
        let tagsJson = null;
        if (Array.isArray(tags)) tagsJson = JSON.stringify(tags.map(String));
        else if (typeof tags === 'string' && tags.trim()) tagsJson = JSON.stringify(tags.split(',').map(s => s.trim()).filter(Boolean));

        const venue = await H.transaction(pool, async db => {
            const owner = await lockBusinessOwner(db, req);
            if (owner.venue_id) {
                throw new H.HttpError(409, 'You already have a linked venue. Use the edit endpoint to update it.');
            }
            await requireVenueSlot(db, req.user.id, owner.tier);
            const slug = slugify(venueName);
            const insertRes = await db.query(
                `INSERT INTO venues
                 (slug, name, type, cuisine, description, address, neighborhood, city, state,
                  lat, lng, phone, website, price_level, price_label,
                  cover_image_url, image_url, hours_display, tags,
                  reservation_url, opentable_url, resy_url,
                  rating, review_count, is_active, is_claimed, needs_manual_review, created_at, updated_at)
                 VALUES
                 ($1, $2, $3, $4, $5, $6, $7, COALESCE($8,'Boston'), 'MA',
                  $9, $10, $11, $12, $13, $14,
                  $15, $16, $17, $18,
                  $19, $20, $21,
                  0, 0, false, true, true, NOW(), NOW())
                 RETURNING *`,
                [
                    slug, venueName, type || 'restaurant', cuisine || null, description || null,
                    address || null, neighborhood || null, city || null,
                    lat || null, lng || null, phone || null, website || null,
                    price_level || null, price_label || null,
                    cover_image_url || null, image_url || null,
                    hours_display || null, tagsJson,
                    reservation_url || null, opentable_url || null, resy_url || null
                ]
            );
            const created = insertRes.rows[0];
            await db.query(
                'UPDATE business_users SET venue_id=$1, venue_name=$2 WHERE id=$3',
                [created.id, created.name, req.user.id]
            );
            return created;
        });

        res.status(202).json({ ok: true, pending_review: true, venue: businessVenue(venue),
            message: 'Listing saved for review. You can edit it, but it is not publicly visible until approved.' });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message, ...err.venueLimit});
        console.error('[business/venue POST]', err);
        res.status(500).json({ error: 'Failed to create listing', detail: err.message });
    }
});

// ═══════════════════════════════════════════════════════════════════
// PUT /api/business/venue — full update (alias for PATCH with more fields)
// PATCH /api/business/venue — partial update
// ═══════════════════════════════════════════════════════════════════
async function handleVenueUpdate(req, res) {
    try {
        const expected = expectedActiveVenueId(req);

        const allowed = [
            'name', 'description', 'address', 'neighborhood', 'city',
            'phone', 'website', 'cover_image_url', 'image_url',
            'type', 'cuisine', 'price_level', 'price_label',
            'hours_display', 'tags', 'dress_code', 'vibe',
            'reservation_url', 'opentable_url', 'resy_url',
            'lat', 'lng'
        ];
        const updates = [];
        const values = [];
        let idx = 1;
        for (const key of allowed) {
            if (req.body[key] !== undefined) {
                let val = req.body[key];
                // Coerce tags into jsonb (column is jsonb). Accept array or comma string.
                if (key === 'tags') {
                    let arr;
                    if (Array.isArray(val)) arr = val.map(String);
                    else if (typeof val === 'string' && val.trim()) arr = val.split(',').map(s => s.trim()).filter(Boolean);
                    else arr = [];
                    val = JSON.stringify(arr);
                }
                // Coerce numeric fields
                if (['price_level', 'lat', 'lng'].includes(key) && val !== null && val !== '') {
                    val = Number(val);
                    if (Number.isNaN(val)) continue;
                }
                updates.push(`${key} = $${idx++}`);
                values.push(val);
            }
        }
        if (!updates.length) return res.status(400).json({ error: 'No valid fields to update' });
        const venue = await H.transaction(pool, async db => {
            const owner = await lockBusinessOwner(db, req);
            requireExpectedLocation(owner.venue_id, expected);
            const venueId = await resolveActiveVenueId(req, db);
            if (!venueId) throw new H.HttpError(404, 'No linked venue. Create a listing first.');
            if (expected !== undefined && venueId !== expected) {
                throw new H.HttpError(409, 'The listing is not in the active location. Reload before editing.');
            }
            const result = await db.query(
                `UPDATE venues SET ${updates.join(', ')}, updated_at=NOW() WHERE id=$${idx} RETURNING *`,
                [...values, venueId]
            );
            const updated = result.rows[0];
            if (!updated) throw new H.HttpError(404, 'Location not found');
            if (Object.hasOwn(req.body, 'name') && owner.venue_id === venueId) {
                await db.query('UPDATE business_users SET venue_name=$1 WHERE id=$2', [updated.name, req.user.id]);
            }
            return updated;
        });
        res.json({ ok: true, venue: businessVenue(venue) });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/venue UPDATE]', err);
        res.status(500).json({ error: 'Failed to update venue' });
    }
}
router.patch('/venue', H.noStore, requireAuth, requireBusiness, handleVenueUpdate);
router.put('/venue', H.noStore, requireAuth, requireBusiness, handleVenueUpdate);

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/analytics — compatibility endpoint for the active listing.
router.get('/analytics', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venueId = await resolveActiveVenueId(req);
        if (!venueId) return res.json({linked:false, views:null, saves:null, checkins:null, plans:null, engagement:null});
        const activity = await listingActivity(venueId, H.integer(req.query.days, 30, 1, 90, 'days'));
        res.json({
            ...activity,
            linked:true,
            views:activity.counts.view ?? null,
            saves:activity.counts.save ?? null,
            checkins:activity.counts.checkin ?? null,
            plans:activity.counts.plan_add ?? null,
            engagement:null,
        });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/analytics]', err);
        res.status(500).json({ error: 'Failed to fetch analytics' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/reviews — reviews for the linked venue
// ═══════════════════════════════════════════════════════════════════
router.get('/reviews', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venue_id = await resolveActiveVenueId(req);
        if (!venue_id) return res.json({reviews:[], linked:false});
        const limit = H.integer(req.query.limit, 20, 1, 50, 'limit');
        // A business session is not a consumer identity, even if an email or
        // UUID matches. Ownership grants public-review access, not private
        // profile/friend access or permission to read moderated content.
        const result = await pool.query(
            `SELECT r.id, r.rating, r.content, r.created_at,
                    u.display_name AS user_display_name, u.username
             FROM reviews r
             JOIN users u ON u.id = r.user_id
             WHERE r.venue_id = $1 AND ${H.nonFixtureSQL()}
               AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false
               AND COALESCE(u.is_private,false)=false
               AND COALESCE(to_jsonb(r)->>'is_hidden','false') <> 'true'
             ORDER BY r.created_at DESC,r.id DESC
             LIMIT $2`,
            [venue_id, limit]
        );
        res.json({ reviews: result.rows, linked: true, venue_id });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/reviews]', err);
        res.status(500).json({ error: 'Failed to fetch reviews' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/health — public health check
// ═══════════════════════════════════════════════════════════════════
router.get('/health', async (req, res) => {
    try {
        const r = await pool.query('SELECT COUNT(*)::int AS n FROM business_users');
        res.json({ ok: true, service: 'business', accounts: r.rows[0].n });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        res.status(500).json({ ok: false, error: err.message });
    }
});

// ─── Helper: resolve the "active" venue for this business user ─────
// Priority: explicit ?venue_id= query param (must be owned) → business_users.venue_id → first business_venues row
function expectedActiveVenueId(req) {
    const value = req.body?.expected_active_venue_id;
    return value === undefined || value === null ? value : H.id(value, 'expected_active_venue_id');
}

function requireExpectedLocation(current, expected) {
    if (expected !== undefined && current !== expected) {
        throw new H.HttpError(409, 'The active location changed in another tab. Reload your dashboard before continuing.');
    }
}

async function resolveActiveVenueId(req, db = pool) {
    const raw = req.query?.venue_id ?? req.body?.venue_id;
    const requested = raw === undefined ? undefined : H.id(raw, 'venue_id');
    const owned = await db.query(
        `SELECT venue_id, 0 AS rank FROM business_users WHERE id=$1 AND venue_id IS NOT NULL
         UNION ALL
         SELECT venue_id, 1 AS rank FROM business_venues WHERE business_user_id=$1 AND venue_id IS NOT NULL
         ORDER BY rank, venue_id`, [req.user.id]
    );
    const ids = owned.rows.map(row => row.venue_id);
    if (requested !== undefined) {
        if (!ids.includes(requested)) throw new H.HttpError(403, 'You do not own this venue');
        return requested;
    }
    return ids[0] ?? null;
}

// Lock the same owner row as a location switch, so a dashboard write based on
// the old active location is rejected rather than retargeted in another tab.
async function mutateVenueAsset(req, operation) {
    const expected = expectedActiveVenueId(req);
    return H.transaction(pool, async db => {
        const owner = await lockBusinessOwner(db, req);
        requireExpectedLocation(owner.venue_id, expected);
        const venueId = await resolveActiveVenueId(req, db);
        if (!venueId) throw new H.HttpError(404, 'No linked venue');
        if (expected !== undefined && venueId !== expected)
            throw new H.HttpError(409, 'The listing is not in the active location. Reload before editing.');
        return operation(db, venueId);
    });
}

// ═══════════════════════════════════════════════════════════════════
// MULTI-VENUE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════

// GET /api/business/venues — list all venues this business owns
router.get('/venues', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const r = await pool.query(
            `WITH all_ids AS (
                SELECT venue_id, true AS is_primary FROM business_users WHERE id=$1 AND venue_id IS NOT NULL
                UNION
                SELECT venue_id, COALESCE(is_primary,false) FROM business_venues WHERE business_user_id=$1
             )
             SELECT v.id, v.name, v.type, v.neighborhood, v.city, v.image_url, v.cover_image_url,
                    v.is_active, v.is_claimed, v.needs_manual_review, v.rating, v.review_count,
                    BOOL_OR(a.is_primary) AS is_primary
             FROM all_ids a JOIN venues v ON v.id=a.venue_id
             GROUP BY v.id
             ORDER BY is_primary DESC, v.name`,
            [req.user.id]
        );
        res.json({ venues: r.rows.map(businessVenue), count: r.rows.length });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/venues list]', err);
        res.status(500).json({ error: 'Failed to list venues' });
    }
});

// POST /api/business/venues/add — Enterprise tier: claim/create an additional venue
router.post('/venues/add', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const { name, description, address, neighborhood, city, type, price_level, phone, website, cover_image_url, image_url, existing_venue_id } = req.body || {};
        const venueName = existing_venue_id ? null : H.text(name, 'name', 255, {required: true});
        const venue = await H.transaction(pool, async db => {
            const owner = await lockBusinessOwner(db, req);
            let selected;
            if (existing_venue_id) {
                // Existing approved associations stay idempotent, including at
                // the plan limit. Linking again never activates a pending venue.
                const owned = await db.query(`SELECT venue_id FROM business_users WHERE id=$1 AND venue_id=$2
                  UNION SELECT venue_id FROM business_venues WHERE business_user_id=$1 AND venue_id=$2`,[req.user.id,existing_venue_id]);
                if (!owned.rows.length) throw new H.HttpError(403, 'Ownership review is required before adding this venue');
                const found = await db.query('SELECT * FROM venues WHERE id=$1', [existing_venue_id]);
                if (!found.rows.length) throw new H.HttpError(404, 'Venue not found');
                selected = found.rows[0];
                await db.query('UPDATE venues SET is_claimed=true, updated_at=NOW() WHERE id=$1', [selected.id]);
            } else {
                await requireVenueSlot(db, req.user.id, owner.tier);
                const slug = slugify(venueName);
                const inserted = await db.query(
                    `INSERT INTO venues
                     (slug, name, type, description, address, neighborhood, city, state,
                      phone, website, price_level, cover_image_url, image_url,
                      rating, review_count, is_active, is_claimed, needs_manual_review, created_at, updated_at)
                     VALUES
                     ($1,$2,$3,$4,$5,$6,COALESCE($7,'Boston'),'MA',
                      $8,$9,$10,$11,$12,
                      0,0,false,true,true,NOW(),NOW())
                     RETURNING *`,
                    [slug, venueName, type || 'restaurant', description || null, address || null,
                     neighborhood || null, city || null, phone || null, website || null,
                     price_level || null, cover_image_url || null, image_url || null]
                );
                selected = inserted.rows[0];
            }

            // An owner can reach this route before having a primary listing.
            // Establish that first primary in the same transaction so ordinary
            // /venue edits work immediately after submission and after reload.
            const firstPrimary = !owner.venue_id;
            if (firstPrimary) {
                await db.query('UPDATE business_venues SET is_primary=false WHERE business_user_id=$1 AND is_primary', [req.user.id]);
            }
            await db.query(
                `INSERT INTO business_venues (business_user_id, venue_id, is_primary)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (business_user_id, venue_id) DO UPDATE SET is_primary=EXCLUDED.is_primary`,
                [req.user.id, selected.id, firstPrimary || owner.venue_id === selected.id]
            );
            if (firstPrimary) {
                await db.query('UPDATE business_users SET venue_id=$1, venue_name=$2 WHERE id=$3',
                    [selected.id, selected.name, req.user.id]);
            }
            return selected;
        });
        const pending = venue.is_active !== true && venue.needs_manual_review === true;
        res.status(existing_venue_id ? 200 : 202).json({ ok: true, pending_review: pending, venue: businessVenue(venue),
            message: pending ? 'Venue saved for review. You can edit it, but it is not publicly visible until approved.' : 'Venue added to your account' });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message, ...err.venueLimit});
        console.error('[business/venues add]', err);
        res.status(500).json({ error: 'Failed to add venue', detail: err.message });
    }
});

// POST /api/business/venues/switch — change primary/active venue
router.post('/venues/switch', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venue_id = H.id(req.body?.venue_id, 'venue_id');
        const expected = expectedActiveVenueId(req);
        const activeVenueId = await H.transaction(pool, async db => {
            const owner = await lockBusinessOwner(db, req);
            const previous = owner.venue_id;
            requireExpectedLocation(previous, expected);
            if (previous !== venue_id) {
                const owned = await db.query('SELECT 1 FROM business_venues WHERE business_user_id=$1 AND venue_id=$2',[req.user.id,venue_id]);
                if (!owned.rows.length) throw new H.HttpError(403,'You do not own this venue');
            }
            // Older accounts can have their only ownership record on business_users.
            if (previous && previous !== venue_id) {
                await db.query('INSERT INTO business_venues(business_user_id,venue_id,is_primary) VALUES($1,$2,false) ON CONFLICT(business_user_id,venue_id) DO NOTHING',[req.user.id,previous]);
            }
            await db.query('UPDATE business_venues SET is_primary=false WHERE business_user_id=$1 AND is_primary',[req.user.id]);
            await db.query('INSERT INTO business_venues(business_user_id,venue_id,is_primary) VALUES($1,$2,true) ON CONFLICT(business_user_id,venue_id) DO UPDATE SET is_primary=true',[req.user.id,venue_id]);
            const updated = await db.query('UPDATE business_users SET venue_id=v.id,venue_name=v.name FROM venues v WHERE business_users.id=$1 AND v.id=$2 RETURNING business_users.venue_id',[req.user.id,venue_id]);
            if (updated.rows[0]?.venue_id !== venue_id) throw new H.HttpError(404, 'Location not found');
            return updated.rows[0].venue_id;
        });

        res.json({ ok: true, active_venue_id: activeVenueId });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/venues switch]', err);
        res.status(500).json({ error: 'Failed to switch venue' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// PHOTOS
// ═══════════════════════════════════════════════════════════════════

// GET /api/business/photos — list photos for active venue
router.get('/photos', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venue_id = await resolveActiveVenueId(req);
        if (!venue_id) return res.json({ photos: [], linked: false });
        const r = await pool.query(
            `SELECT id, url, caption, sort_order, created_at
             FROM venue_photos WHERE venue_id=$1
             ORDER BY sort_order ASC, created_at DESC`,
            [venue_id]
        );
        res.json({ photos: r.rows, linked: true, venue_id });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/photos GET]', err);
        res.status(500).json({ error: 'Failed to load photos' });
    }
});

// POST /api/business/photos — add a photo (by URL)
router.post('/photos', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const result = await mutateVenueAsset(req, async (db, venue_id) => {
            const { url, caption } = req.body || {};
            if (!url || typeof url !== 'string') throw new H.HttpError(400, 'url required');
            if (url.length > 2000) throw new H.HttpError(400, 'url too long');

            // Determine next sort_order
            const s = await db.query(
                `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM venue_photos WHERE venue_id=$1`,
                [venue_id]
            );
            const sort_order = s.rows[0].n;

            const r = await db.query(
                `INSERT INTO venue_photos (venue_id, url, caption, sort_order, uploaded_by)
                 VALUES ($1,$2,$3,$4,$5) RETURNING *`,
                [venue_id, url, caption || null, sort_order, req.user.id]
            );
            return { ok: true, photo: r.rows[0] };
        });
        res.json(result);
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/photos POST]', err);
        res.status(500).json({ error: 'Failed to add photo', detail: err.message });
    }
});

// PATCH /api/business/photos/:id — update caption or sort_order
router.patch('/photos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const id = H.id(req.params.id, 'asset_id');
        const result = await mutateVenueAsset(req, async (db, venue_id) => {
            const allowed = ['caption', 'sort_order', 'url'];
            const updates = []; const values = []; let idx = 1;
            for (const k of allowed) {
                if (req.body[k] !== undefined) { updates.push(`${k}=$${idx++}`); values.push(req.body[k]); }
            }
            if (!updates.length) throw new H.HttpError(400, 'No fields to update');
            values.push(id,venue_id);
            const r = await db.query(
                `UPDATE venue_photos SET ${updates.join(', ')} WHERE id=$${idx} AND venue_id=$${idx+1} RETURNING *`,
                values
            );
            if (!r.rows.length) throw new H.HttpError(403, 'Asset not in your venue');
            return { ok: true, photo: r.rows[0] };
        });
        res.json(result);
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/photos PATCH]', err);
        res.status(500).json({ error: 'Failed to update photo' });
    }
});

// DELETE /api/business/photos/:id
router.delete('/photos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const id = H.id(req.params.id, 'asset_id');
        const result = await mutateVenueAsset(req, async (db, venue_id) => {
            const r = await db.query(
                'DELETE FROM venue_photos WHERE id=$1 AND venue_id=$2 RETURNING id',
                [id, venue_id]
            );
            if (!r.rows.length) throw new H.HttpError(404, 'Photo not found');
            return { ok: true, deleted: r.rows[0].id };
        });
        res.json(result);
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/photos DELETE]', err);
        res.status(500).json({ error: 'Failed to delete photo' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// PROMOTIONS
// ═══════════════════════════════════════════════════════════════════

// GET /api/business/promos — list promos for active venue
router.get('/promos', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venue_id = await resolveActiveVenueId(req);
        if (!venue_id) return res.json({ promos: [], linked: false });
        const r = await pool.query(
            `SELECT * FROM venue_promos WHERE venue_id=$1 ORDER BY created_at DESC`,
            [venue_id]
        );
        res.json({ promos: r.rows, linked: true, venue_id });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/promos GET]', err);
        res.status(500).json({ error: 'Failed to load promotions' });
    }
});

// POST /api/business/promos
router.post('/promos', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const result = await mutateVenueAsset(req, async (db, venue_id) => {
            const { title, description, image_url, starts_at, ends_at, is_active } = req.body || {};
            if (!title) throw new H.HttpError(400, 'title required');
            const r = await db.query(
                `INSERT INTO venue_promos
                 (venue_id, title, description, image_url, starts_at, ends_at, is_active, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
                [venue_id, title, description || null, image_url || null,
                 starts_at || null, ends_at || null,
                 is_active === undefined ? true : !!is_active,
                 req.user.id]
            );
            return { ok: true, promo: r.rows[0] };
        });
        res.json(result);
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/promos POST]', err);
        res.status(500).json({ error: 'Failed to create promotion', detail: err.message });
    }
});

// PATCH /api/business/promos/:id
router.patch('/promos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const id = H.id(req.params.id, 'asset_id');
        const result = await mutateVenueAsset(req, async (db, venue_id) => {
            const allowed = ['title', 'description', 'image_url', 'starts_at', 'ends_at', 'is_active'];
            const updates = []; const values = []; let idx = 1;
            for (const k of allowed) {
                if (req.body[k] !== undefined) { updates.push(`${k}=$${idx++}`); values.push(req.body[k]); }
            }
            if (!updates.length) throw new H.HttpError(400, 'No fields to update');
            values.push(id,venue_id);
            const r = await db.query(
                `UPDATE venue_promos SET ${updates.join(', ')}, updated_at=NOW() WHERE id=$${idx} AND venue_id=$${idx+1} RETURNING *`,
                values
            );
            if (!r.rows.length) throw new H.HttpError(403, 'Asset not in your venue');
            return { ok: true, promo: r.rows[0] };
        });
        res.json(result);
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/promos PATCH]', err);
        res.status(500).json({ error: 'Failed to update promotion' });
    }
});

// DELETE /api/business/promos/:id
router.delete('/promos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const id = H.id(req.params.id, 'asset_id');
        const result = await mutateVenueAsset(req, async (db, venue_id) => {
            const r = await db.query(
                'DELETE FROM venue_promos WHERE id=$1 AND venue_id=$2 RETURNING id',
                [id, venue_id]
            );
            if (!r.rows.length) throw new H.HttpError(404, 'Promo not found');
            return { ok: true, deleted: r.rows[0].id };
        });
        res.json(result);
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/promos DELETE]', err);
        res.status(500).json({ error: 'Failed to delete promotion' });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// PASSWORD RESET (Business)
// ═══════════════════════════════════════════════════════════════════════════

// Phase 5D-C1: legacy bizEmailTransporter replaced with centralized mailer.
const mailer = require('../services/mailer');

// POST /api/business/forgot-password
router.post('/forgot-password', passwordResetLimiter, H.noStore, H.wrap(async (req,res) => {
    const email = identity.email(req.body?.email);
    const mailer = require('../services/mailer');
    if (!mailer.isReady()) throw new H.HttpError(503,'Password recovery email is not configured');
    const crypto = require('node:crypto');
    const raw = crypto.randomBytes(32).toString('hex');
    const result = await pool.query("UPDATE business_users SET reset_token=$1,reset_token_expires=NOW()+INTERVAL '1 hour' WHERE lower(email)=$2 AND status='active' RETURNING email,venue_name",[identity.digest(raw),email]);
    if(result.rows.length) {
        const base = new URL(process.env.APP_BASE_URL || 'https://scenelink.app');
        if (base.protocol !== 'https:' && process.env.NODE_ENV === 'production') throw new H.HttpError(503,'Password recovery origin is misconfigured');
        const link = new URL('/business-reset-password.html',base);link.hash='token='+raw;
        try { const sent = await mailer.sendMail({to:email,...mailer.passwordResetEmail({name:result.rows[0].venue_name,resetUrl:link.href})});if(!sent.ok)console.error('[business] reset-mail-not-delivered'); }
        catch (_) { console.error('[business] reset-mail-failed'); }
    }
    res.status(202).json({ok:true,message:'If this account is eligible, a password reset email has been requested.'});
}));
router.post('/reset-password', passwordResetLimiter, H.noStore, H.wrap(async (req,res) => {
    const token=H.text(req.body?.token,'reset token',64,{required:true});
    if(!/^[0-9a-f]{64}$/.test(token))throw new H.HttpError(400,'Invalid or expired reset link');
    const hash=await bcrypt.hash(identity.password(req.body?.password),12);
    const result=await pool.query("UPDATE business_users SET password_hash=$1,reset_token=NULL,reset_token_expires=NULL,auth_version=auth_version+1 WHERE reset_token=$2 AND reset_token_expires>NOW() AND status='active' RETURNING id",[hash,identity.digest(token)]);
    if(!result.rows.length)throw new H.HttpError(400,'Invalid or expired reset link');
    res.json({ok:true,message:'Password updated. Sign in again.'});
}));

// ══════════════════════════════════════════════════════════════════════════
// PHASE 5D-C3 — VENUE SEARCH (for claim flow)
// GET /api/business/venues/search?q=name
// Public — used by the "Claim your venue" flow to find an existing listing.
// ══════════════════════════════════════════════════════════════════════════
router.get('/venues/search', async (req, res) => {
    try {
        const q = H.text(req.query.q, 'search', 160);
        if (q.length < 2) return res.json({ venues: [] });
        const result = await pool.query(
            `SELECT v.id, v.slug, v.name, v.type, v.neighborhood, v.address,
                    EXISTS(
                        SELECT 1 FROM business_users bu
                        WHERE bu.status='active' AND (
                            bu.venue_id=v.id OR EXISTS (
                                SELECT 1 FROM business_venues bv
                                WHERE bv.business_user_id=bu.id AND bv.venue_id=v.id
                            )
                        )
                    ) AS claimed
               FROM venues v
              WHERE ${availableVenueSQL('v')} AND ${visibleDiscoveryVenueSQL('v')}
                AND (v.name ILIKE $1 OR v.neighborhood ILIKE $1)
              ORDER BY (v.name ILIKE $2) DESC, v.name ASC, v.id ASC
              LIMIT 20`,
            [`%${H.like(q)}%`, `${H.like(q)}%`]
        );
        res.json({ venues: result.rows.map(businessVenue) });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/venues/search]', err);
        res.status(500).json({ error: err.message });
    }
});

// ══════════════════════════════════════════════════════════════════════════
// PHASE 5D-C3 — UPGRADE INTEREST FORM
// POST /api/business/upgrade-interest
// No fake checkout. Captures a sales-interest message and forwards to info@.
// ══════════════════════════════════════════════════════════════════════════
router.post('/upgrade-interest', contactLimiter, async (req, res) => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS business_upgrade_interest (
                id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
                business_user_id UUID REFERENCES business_users(id) ON DELETE SET NULL,
                email VARCHAR(255) NOT NULL,
                venue_name VARCHAR(255),
                desired_tier VARCHAR(64),
                message TEXT,
                status VARCHAR(32) DEFAULT 'new',
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `).catch(() => {});

        const { email, venue_name, desired_tier, message, business_user_id } = req.body || {};
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
            return res.status(400).json({ error: 'A valid email is required' });
        }

        const cleanEmail = String(email).trim().toLowerCase();
        const result = await pool.query(
            `INSERT INTO business_upgrade_interest (business_user_id, email, venue_name, desired_tier, message)
             VALUES ($1,$2,$3,$4,$5)
             RETURNING id, created_at`,
            [
                business_user_id || null,
                cleanEmail,
                String(venue_name || '').trim().slice(0, 255) || null,
                String(desired_tier || '').trim().slice(0, 64) || null,
                String(message || '').trim().slice(0, 5000) || null,
            ]
        );

        // Forward to sales (info@scenelink.app) — non-blocking
        setImmediate(async () => {
            try {
                const mailer = require('../services/mailer');
                await mailer.sendMail({
                    to: mailer.CONTACT_FORWARD_TO,
                    replyTo: cleanEmail,
                    subject: `[Business Upgrade] ${venue_name || cleanEmail} → ${desired_tier || 'tier inquiry'}`,
                    html: `<div style="font-family:sans-serif;max-width:520px;padding:24px;background:#0d0d0d;color:#fff;border-radius:12px">
                        <h3 style="color:#D4AF37;margin:0 0 12px">New business upgrade interest</h3>
                        <table style="width:100%;color:#ccc;font-size:14px;border-collapse:collapse">
                          <tr><td style="padding:6px 0;color:#888">Email</td><td><a href="mailto:${cleanEmail}" style="color:#D4AF37">${cleanEmail}</a></td></tr>
                          <tr><td style="padding:6px 0;color:#888">Venue</td><td>${venue_name || '(not provided)'}</td></tr>
                          <tr><td style="padding:6px 0;color:#888">Desired tier</td><td>${desired_tier || '(not specified)'}</td></tr>
                        </table>
                        ${message ? `<div style="margin-top:16px;padding:14px;background:#111;border:1px solid #1a1a1a;border-radius:8px;color:#fff;line-height:1.6;white-space:pre-wrap">${String(message).replace(/[<>&]/g, c=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]))}</div>` : ''}
                      </div>`,
                });
                // Send acknowledgment to requester
                await mailer.sendMail({
                    to: cleanEmail,
                    subject: 'We got your SceneLink Business upgrade request',
                    html: `<div style="font-family:sans-serif;max-width:520px;padding:24px;background:#0d0d0d;color:#fff;border-radius:12px">
                        <h2 style="color:#D4AF37;margin:0 0 12px">Thanks — we'll be in touch.</h2>
                        <p style="color:#ccc;line-height:1.6">Our business team will review your request and reach out within 1–2 business days. In the meantime, you can keep using your current SceneLink Business account at <a href="https://scenelink.app/business.html" style="color:#D4AF37">scenelink.app/business.html</a>.</p>
                      </div>`,
                });
            } catch (e) {
                console.warn('[business/upgrade-interest] email failed:', e.message);
            }
        });

        res.json({
            ok: true,
            id: result.rows[0].id,
            message: "Thanks — our business team will review your request and reach out within 1–2 business days.",
        });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/upgrade-interest]', err);
        res.status(500).json({ error: 'Failed to submit upgrade request' });
    }
});

// ══════════════════════════════════════════════════════════════════════════
// PHASE 5D-C3 — PER-LISTING ANALYTICS (owner-scoped, real events)
// GET /api/business/listings/:id/analytics
// Returns real event counts from analytics_events table for owned listing.
// Uses honest empty state when no events recorded yet.
// ══════════════════════════════════════════════════════════════════════════
router.get('/listings/:id/analytics', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        // Verify ownership FIRST (before any analytics work)
        const venueId = H.id(req.params.id, 'venue_id');
        const owned = await pool.query(
            'SELECT 1 FROM business_users WHERE id=$1 AND venue_id=$2 UNION SELECT 1 FROM business_venues WHERE business_user_id=$1 AND venue_id=$2',
            [req.user.id, venueId]
        );
        if (!owned.rows.length) return res.status(403).json({error:'You do not own this listing'});

        const days = Math.min(90, Math.max(1, parseInt(req.query.days) || 30));

        res.json(await listingActivity(venueId, days));
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/listings/:id/analytics]', err);
        res.status(500).json({ error: 'Failed to load analytics' });
    }
});

async function listingActivity(venueId, days) {
    // Determine if analytics_events exists and what shape it has.
    // We support two known shapes:
    //   (a) (venue_id, event_type, created_at)
    //   (b) (venue_id, action, created_at)  — older shape
    // Unavailable tracking is a distinct state from a measured zero.
    const colCheck = await pool.query(`
        SELECT column_name
          FROM information_schema.columns
         WHERE table_schema='public' AND table_name='analytics_events'
    `);
    const cols = new Set(colCheck.rows.map(r => r.column_name));

    let counts;
    let metrics = ['view','save','plan_add','website_click'];
    const windowSQL = "created_at >= NOW() - ($2 || ' days')::interval";
    const args = [venueId, String(days)];
    let result;
    if (cols.has('event') && cols.has('properties') && cols.has('created_at')) {
        // The current collector records these venue-specific events with a venue_id in JSON.
        // Page views and generic plan creations do not identify a venue reliably.
        const names = {venue_save:'save',checkin:'checkin',review_post:'review_post',booking_click:'booking_click'};
        metrics = Object.values(names);
        counts = Object.fromEntries(metrics.map(key => [key, 0]));
        result = await pool.query(
            `SELECT event, COUNT(*)::int AS count FROM analytics_events
             WHERE properties->>'venue_id'=$1 AND ${windowSQL} AND event=ANY($3::text[])
             GROUP BY event`, [...args,Object.keys(names)]);
        for (const row of result.rows) counts[names[row.event]] = row.count;
    } else {
        const eventCol = cols.has('event_type') ? 'event_type' : cols.has('action') ? 'action' : null;
        if (!eventCol || !cols.has('venue_id') || !cols.has('created_at')) {
            throw new H.HttpError(503, 'Venue activity tracking is unavailable');
        }
        metrics = [...metrics, 'call_click', 'direction_click'];
        counts = Object.fromEntries(metrics.map(key => [key, 0]));
        result = await pool.query(
            `SELECT ${eventCol} AS event_type, COUNT(*)::int AS count FROM analytics_events
             WHERE venue_id=$1 AND ${windowSQL} GROUP BY ${eventCol}`, args);
        for (const row of result.rows) {
            if (Object.hasOwn(counts,row.event_type)) counts[row.event_type] = row.count;
        }
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);

    return {
        ok: true,
        venue_id: venueId,
        window_days: days,
        metrics,
        counts,
        total,
        empty_state: total === 0
            ? 'No tracked activity was recorded in this period.'
            : null,
    };
}

module.exports = router;
