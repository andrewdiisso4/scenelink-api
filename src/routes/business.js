const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const { generateBusinessToken: generateToken, requireBusinessAuth } = require('../middleware/auth');
const operatorAuth = require('../business/operator-auth');
const requireAuth = operatorAuth.requireOperator;
const team = require('../business/team');
const H = require('../launch/shared');
const identity = require('../launch/identity');
const {businessVenue} = require('../services/business-venue-dto');
const entitlements = require('../business/entitlements');
const {upgradeInterestEmail} = require('../business/upgrade-email');

const router = express.Router();

// Rate limiters for sensitive endpoints
const { authLimiter, passwordResetLimiter, contactLimiter, businessSearchLimiter } = require('../middleware/rateLimits');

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

    // Admin claim review (approve/reject) notes. Migration 052 adds the same columns.
    await pool.query('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS claim_reviewed_at TIMESTAMPTZ');
    await pool.query('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS claim_reviewed_by UUID');
    await pool.query('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS claim_review_note TEXT');
    // Ownership verification fields (Migration 056)
    await pool.query('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS owner_name VARCHAR(255)');
    await pool.query('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS owner_role VARCHAR(100)');
    await pool.query('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS verification_note TEXT');
    try {
        await pool.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS created_by_business_id UUID');
        await pool.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION');
        await pool.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION');
    } catch (_) { /* events table may not exist in minimal fixtures */ }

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

    // Team tables are also created by migration 080. Keep startup idempotent for
    // fixtures that initialize the business router without running SQL files.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS venue_team_members (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            venue_id UUID REFERENCES venues(id) ON DELETE CASCADE,
            user_id UUID,
            business_user_id UUID REFERENCES business_users(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            invited_by_user_id UUID,
            invited_by_business_user_id UUID,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            removed_at TIMESTAMPTZ
        );
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS venue_team_invites (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            email TEXT NOT NULL,
            role TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            invited_by_user_id UUID,
            invited_by_business_user_id UUID,
            expires_at TIMESTAMPTZ NOT NULL,
            accepted_at TIMESTAMPTZ,
            accepted_by_user_id UUID,
            revoked_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS venue_team_invite_venues (
            invite_id UUID REFERENCES venue_team_invites(id) ON DELETE CASCADE,
            venue_id UUID REFERENCES venues(id) ON DELETE CASCADE,
            PRIMARY KEY (invite_id, venue_id)
        );
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS venue_team_audit (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            venue_id UUID,
            actor_user_id UUID,
            actor_business_user_id UUID,
            action TEXT NOT NULL,
            target_email TEXT,
            target_user_id UUID,
            target_business_user_id UUID,
            details JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    `);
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
    return operatorAuth.requireBusiness(req, res, next);
}

function accountId(req) {
    return operatorAuth.accountId(req);
}

async function guardVenue(req, permission) {
    const venueId = await resolveActiveVenueId(req);
    if (!venueId) return null;
    await operatorAuth.attachVenueAccess(req, venueId, permission);
    return venueId;
}

// Both creation routes share this lock so simultaneous requests cannot create
// unlinked listings or race the account's venue limit. Ownership approval does
// not publish newly submitted venue facts.
async function lockBusinessOwner(db, id) {
    const result = await db.query(
        'SELECT venue_id, venue_name, tier, status FROM business_users WHERE id=$1 FOR UPDATE', [id]
    );
    if (!result.rows.length) throw new H.HttpError(404, 'User not found');
    const owner = result.rows[0];
    if (owner.status !== 'active') throw new H.HttpError(403, 'Venue access requires an approved, active account');
    return owner;
}

function accountPlan(user) {
    const described = entitlements.describe(user && user.tier);
    return {...user, plan: described.id, entitlements: described};
}

async function requireVenueSlot(db, id, tier) {
    const plan = entitlements.describe(tier);
    const result = await db.query(
        `SELECT COUNT(*)::int AS n FROM (
            SELECT venue_id FROM business_users WHERE id=$1 AND venue_id IS NOT NULL
            UNION
            SELECT venue_id FROM business_venues WHERE business_user_id=$1
         ) a`, [id]
    );
    const current = result.rows[0].n;
    const max = plan.venues;
    if (current >= max) {
        const error = new H.HttpError(403, `Your ${plan.label} plan allows ${max} venue${max === 1 ? '' : 's'}. Upgrade to add more.`);
        error.venueLimit = {current, max, tier: plan.id};
        throw error;
    }
}

const LISTING_URL_FIELDS = new Set([
    'website', 'reservation_url', 'opentable_url', 'resy_url', 'cover_image_url', 'image_url',
]);

function listingHttpUrl(value, name) {
    if (value == null) return null;
    if (typeof value !== 'string') throw new H.HttpError(400, `Invalid ${name}`);
    const text = value.trim();
    if (!text) return null;
    if (text.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(text)) throw new H.HttpError(400, `Invalid ${name}`);
    let url;
    try { url = new URL(text); }
    catch (_) { throw new H.HttpError(400, `Invalid ${name}`); }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
        throw new H.HttpError(400, `Invalid ${name}`);
    }
    return url.href;
}

function listingNumber(value, name, min, max, integer) {
    if (value == null) return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    if (typeof value !== 'number' && typeof value !== 'string') throw new H.HttpError(400, `Invalid ${name}`);
    const n = typeof value === 'number' ? value : Number(value.trim());
    if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || n < min || n > max) {
        throw new H.HttpError(400, `Invalid ${name}`);
    }
    return n;
}

function clearedText(value, name, max) {
    if (value == null) return null;
    if (typeof value !== 'string') throw new H.HttpError(400, `${name} must be text`);
    const text = value.trim();
    if (!text) return null;
    if (text.length > max || /\u0000/.test(text)) throw new H.HttpError(400, `Invalid ${name}`);
    return text;
}

// ═══════════════════════════════════════════════════════════════════
// POST /api/business/claim — create business account + link/create venue
// ═══════════════════════════════════════════════════════════════════
router.post('/claim', authLimiter, async (req, res) => {
    try {
        const body = req.body || {};
        const venue_name = body.venue_name || body.venueName;
        const email = identity.email(body.email);
        const password = body.password;
        // Client-supplied tier is ignored. A browser request cannot grant business or group.
        const tier = entitlements.CLAIM_TIER;
        const phone = clearedText(body.phone, 'phone', 64);
        const website = body.website ? listingHttpUrl(body.website, 'website') : null;
        const owner_name = clearedText(body.owner_name || body.ownerName, 'owner name', 255);
        const owner_role = clearedText(body.owner_role || body.ownerRole, 'role', 100);
        const verification_note = clearedText(body.verification_note || body.verificationNote, 'verification note', 1000);
        const requestedVenueId = body.venue_id ? H.id(body.venue_id, 'venue_id') : null;

        if (!venue_name || !email || !password) {
            return res.status(400).json({ error: 'venue_name, email, and password are required' });
        }
        identity.password(password);
        H.text(venue_name, 'venue name', 255, {required:true});

        const existing = await pool.query('SELECT id FROM business_users WHERE LOWER(email)=LOWER($1)', [email]);
        if (existing.rows.length) {
            return res.status(409).json({ error: 'This email is already registered. Please sign in instead.' });
        }

        const password_hash = await bcrypt.hash(password, 12);

        // Prefer explicit venue_id picked from live search; fall back to best-effort exact name match.
        let venue_id = null;
        let matchedVenue = null;
        if (requestedVenueId) {
            try {
                const exact = await pool.query(
                    `SELECT id, name, neighborhood, type FROM venues WHERE id = $1 LIMIT 1`,
                    [requestedVenueId]
                );
                if (exact.rows.length) {
                    venue_id = exact.rows[0].id;
                    matchedVenue = exact.rows[0];
                }
            } catch (_) {}
        }
        if (!venue_id) {
            try {
                const match = await pool.query(
                    `SELECT id, name, neighborhood, type FROM venues WHERE name ILIKE $1 LIMIT 1`,
                    [H.like(String(venue_name).trim())]
                );
                if (match.rows.length) {
                    venue_id = match.rows[0].id;
                    matchedVenue = match.rows[0];
                }
            } catch (_) {}
        }

        const insert = await pool.query(
            `INSERT INTO business_users (email, password_hash, venue_name, venue_id, tier, phone, website, owner_name, owner_role, verification_note, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')
             RETURNING id, email, venue_name, venue_id, tier, status, owner_name, owner_role, created_at`,
            [email, password_hash, venue_name, venue_id, tier, phone, website, owner_name, owner_role, verification_note]
        );

        const user = insert.rows[0];

        // Send confirmation email to applicant + alert to SceneLink admin (non-blocking, graceful no-op if SMTP unconfigured)
        try {
            const mailer = require('../services/mailer');
            const displayVenue = (matchedVenue && matchedVenue.name) || venue_name;
            const sends = [];
            if (typeof mailer.sendMail === 'function' && typeof mailer.businessClaimReceivedEmail === 'function') {
                sends.push(
                    mailer.sendMail({
                        to: email,
                        ...mailer.businessClaimReceivedEmail({ ownerName: owner_name, venueName: displayVenue }),
                    }).catch(err => console.warn('[business/claim] applicant email failed:', err && err.message))
                );
            }
            if (typeof mailer.sendMail === 'function' && typeof mailer.businessClaimNotifyAdminEmail === 'function') {
                const adminTo = mailer.CONTACT_FORWARD_TO || mailer.SUPPORT_EMAIL || 'info@scenelink.app';
                sends.push(
                    mailer.sendMail({
                        to: adminTo,
                        ...mailer.businessClaimNotifyAdminEmail({
                            ownerName: owner_name,
                            ownerRole: owner_role,
                            venueName: venue_name,
                            matchedVenueName: matchedVenue ? matchedVenue.name : null,
                            email,
                            phone,
                            website,
                            verificationNote: verification_note,
                            claimId: user.id,
                        }),
                    }).catch(err => console.warn('[business/claim] admin email failed:', err && err.message))
                );
            }
            if (sends.length) await Promise.all(sends);
        } catch (mailErr) {
            console.warn('[business/claim] mailer hook skipped:', mailErr && mailErr.message);
        }

        // Matching a public venue name is not proof of ownership.
        res.status(202).json({
            ok: true,
            pending_review: true,
            message: 'Your claim was received. Venue access begins after ownership review.',
            user: {
                ...accountPlan({
                    id: user.id,
                    email: user.email,
                    venue_name: user.venue_name,
                    venue_id: user.venue_id,
                    tier: user.tier,
                    status: user.status,
                }),
                owner_name: user.owner_name || null,
                owner_role: user.owner_role || null,
                role: 'business',
                matched_venue: businessVenue(matchedVenue)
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
router.post('/login', authLimiter, H.noStore, async (req, res) => {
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
        if (typeof password !== 'string' || !password.length || Buffer.byteLength(password, 'utf8') > 72 || password.includes('\u0000')) return res.status(401).json({error:'Invalid email or password'});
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
                ...accountPlan({
                    id: user.id,
                    email: user.email,
                    venue_name: user.venue_name,
                    venue_id: user.venue_id,
                    tier: user.tier,
                    status: user.status,
                }),
                role: 'business',
                venue: businessVenue(venue)
            }
        });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/login]', err);
        res.status(500).json({ error: 'Login failed' });
    }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/business/logout — revoke this operator session before client cleanup
// ═══════════════════════════════════════════════════════════════════
router.post('/logout', requireBusinessAuth, H.noStore, H.wrap(async (req, res) => {
    await pool.query('INSERT INTO business_auth_revocations(token_hash,business_user_id,expires_at) VALUES($1,$2,to_timestamp($3)) ON CONFLICT(token_hash) DO NOTHING',[req.authTokenHash,req.user.id,req.authExpires]);
    res.json({ ok:true, revoked:true });
}));

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/me — current business user + linked venue
// ═══════════════════════════════════════════════════════════════════
router.get('/me', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const memberships = req.operator.memberships || await team.membershipsFor(pool, req.operator);
        const venueId = await resolveActiveVenueId(req);
        const membership = venueId ? memberships.find(row => row.venue_id === venueId) : memberships[0];
        const teamRole = membership ? membership.role : (req.operator.kind === 'business' ? 'owner' : null);
        const permissions = teamRole ? team.permissionsFor(teamRole) : [];
        if (req.operator.kind === 'user') {
            let venue = null;
            if (venueId) {
                const v = await pool.query(`SELECT * FROM venues WHERE id=$1`, [venueId]);
                if (v.rows.length) venue = v.rows[0];
            }
            return res.json({ user: {
                id: req.user.id, email: req.user.email, role: teamRole || 'staff', status: 'active',
                team: true, venue_id: venueId, venue: businessVenue(venue),
                permissions, team_role: teamRole,
            }});
        }
        const result = await pool.query(
            `SELECT id, email, venue_name, venue_id, tier, status, phone, website, owner_name, created_at, last_login
             FROM business_users WHERE id=$1`, [req.user.id]
        );
        if (!result.rows.length) return res.status(404).json({ error: 'User not found' });

        const user = result.rows[0];
        let venue = null;
        const activeId = venueId || user.venue_id;
        if (activeId) {
            try {
                const v = await pool.query(`SELECT * FROM venues WHERE id=$1`, [activeId]);
                if (v.rows.length) venue = v.rows[0];
            } catch (_) {}
        }
        res.json({ user: { ...accountPlan(user), role: 'business', venue_id: activeId, venue: businessVenue(venue),
            team_role: teamRole || 'owner', permissions } });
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
        const venueId = await guardVenue(req, 'listing.read');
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
            if (req.operator.kind !== 'business') throw new H.HttpError(403, 'Only the venue owner can create a listing');
            const owner = await lockBusinessOwner(db, req.user.id);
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
        const body = req.body || {};
        const expected = expectedActiveVenueId(req);
        // instagram is validated with the other links. venues has no instagram column,
        // so a valid value is not persisted (that would be a schema change).
        if (Object.hasOwn(body, 'instagram')) listingHttpUrl(body.instagram, 'instagram');

        const allowed = [
            'name', 'description', 'address', 'neighborhood', 'city',
            'phone', 'website', 'cover_image_url', 'image_url',
            'type', 'cuisine', 'price_level', 'price_label',
            'hours_display', 'tags', 'dress_code', 'vibe',
            'reservation_url', 'opentable_url', 'resy_url',
            'lat', 'lng'
        ];
        const textFields = {
            description: 8000, address: 500, neighborhood: 100, city: 100, phone: 64,
            price_label: 32, hours_display: 2000, dress_code: 100, vibe: 500, type: 50, cuisine: 100,
        };
        const updates = [];
        const values = [];
        let idx = 1;
        for (const key of allowed) {
            if (body[key] === undefined) continue;
            let val = body[key];
            if (key === 'name') {
                if (typeof val !== 'string' || !val.trim()) throw new H.HttpError(400, 'A venue name is required');
                val = H.text(val, 'name', 255, {required: true});
            } else if (key === 'tags') {
                let arr;
                if (Array.isArray(val)) arr = val.map(String);
                else if (typeof val === 'string' && val.trim()) arr = val.split(',').map(s => s.trim()).filter(Boolean);
                else arr = [];
                val = JSON.stringify(arr);
            } else if (key === 'price_level') {
                val = listingNumber(val, 'price_level', 1, 4, true);
            } else if (key === 'lat') {
                val = listingNumber(val, 'lat', -90, 90, false);
            } else if (key === 'lng') {
                val = listingNumber(val, 'lng', -180, 180, false);
            } else if (LISTING_URL_FIELDS.has(key)) {
                val = listingHttpUrl(val, key);
            } else if (Object.hasOwn(textFields, key)) {
                val = clearedText(val, key, textFields[key]);
            }
            updates.push(`${key} = $${idx++}`);
            values.push(val);
        }
        if (!updates.length) return res.status(400).json({ error: 'No valid fields to update' });
        const venue = await H.transaction(pool, async db => {
            const venueId = await resolveActiveVenueId(req, db);
            if (!venueId) throw new H.HttpError(404, 'No linked venue. Create a listing first.');
            await operatorAuth.attachVenueAccess(req, venueId, 'listing.write');
            const ownerAccount = accountId(req) || await team.venueAccountId(db, venueId);
            const owner = await lockBusinessOwner(db, ownerAccount);
            requireExpectedLocation(owner.venue_id, expected);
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
                await db.query('UPDATE business_users SET venue_name=$1 WHERE id=$2', [updated.name, ownerAccount]);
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
        const venueId = await guardVenue(req, 'analytics.read');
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
        const venue_id = await guardVenue(req, 'reviews.read');
        if (!venue_id) return res.json({reviews:[], linked:false});
        const limit = H.integer(req.query.limit, 20, 1, 50, 'limit');
        const result = await pool.query(
            `SELECT r.id, r.rating, r.content, r.created_at,
                    u.display_name AS user_display_name, u.username
             FROM reviews r
             JOIN users u ON u.id = r.user_id
             WHERE r.venue_id = $1 AND ${H.reviewAudienceSQL('u','NULL')} AND ${H.reviewModerationSQL('r')} AND ${H.reviewReportSQL('r')}
             ORDER BY r.created_at DESC
             LIMIT $2`,
            [venue_id, limit]
        );
        res.json({ reviews: await require('../services/review-owner-replies').dashboardReplies(pool,result.rows,accountId(req),venue_id), linked: true, venue_id });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/reviews]', err);
        res.status(500).json({ error: 'Failed to fetch reviews' });
    }
});

// Owner response lifecycle: authorization and ownership are checked again inside the transaction.
for (const [method,action] of [['post','create'],['patch','edit'],['delete','delete']]) {
  router[method]('/reviews/:reviewId/reply', H.noStore, requireAuth, requireBusiness, async(req,res)=>{
    try {
      const review=H.id(req.params.reviewId,'review'), body=req.body||{};
      const expected=action==='create'?null:H.integer(body.revision,null,0,2147483647,'revision');
      if(action!=='create'&&expected===null)throw new H.HttpError(400,'Reply revision required');
      const content=action==='delete'?null:H.text(body.content,'reply',2000,{required:true});
      const result=await H.transaction(pool,async db=>{
        const venue=await resolveActiveVenueId(req,db);
        if(!venue||!body.expected_active_venue_id)throw new H.HttpError(400,'Active venue required');
        await operatorAuth.attachVenueAccess(req, venue, 'reviews.write');
        const ownerAccount = accountId(req) || await team.venueAccountId(db, venue);
        await lockBusinessOwner(db,ownerAccount);
        requireExpectedLocation(venue,expectedActiveVenueId(req));
        return require('../services/review-owner-replies').mutate(db,{business:ownerAccount,venue,review,expected,content,action});
      });
      res.status(action==='create'&&!result.replayed?201:200).json(result);
    } catch(err) {
      if(err instanceof H.HttpError)return res.status(err.status).json({error:err.message,code:err.code});
      console.error('[business/reply]',err?.code||'error');
      res.status(500).json({error:'Could not save owner reply'});
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// GET /api/business/health — public health check
// ═══════════════════════════════════════════════════════════════════
router.get('/health', (req, res) => {
    res.json({ ok: true });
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
    const memberships = await team.membershipsFor(db, req.operator || {kind: req.user.role === 'business' ? 'business' : 'user', id: req.user.id});
    const ids = memberships.map(row => row.venue_id);
    if (requested !== undefined) {
        if (!ids.includes(requested)) throw new H.HttpError(403, 'You do not have access to this venue');
        return requested;
    }
    if (req.operator && req.operator.kind === 'business') {
        const current = await db.query('SELECT venue_id FROM business_users WHERE id=$1', [req.operator.id]);
        if (current.rows[0] && current.rows[0].venue_id && ids.includes(current.rows[0].venue_id)) {
            return current.rows[0].venue_id;
        }
    }
    return ids[0] ?? null;
}

// ═══════════════════════════════════════════════════════════════════
// MULTI-VENUE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════

// GET /api/business/venues — list all venues this business owns
router.get('/venues', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const memberships = await team.membershipsFor(pool, req.operator);
        const ids = memberships.map(row => row.venue_id);
        if (!ids.length) return res.json({ venues: [], count: 0 });
        const r = await pool.query(
            `SELECT v.id, v.name, v.type, v.neighborhood, v.city, v.image_url, v.cover_image_url,
                    v.is_active, v.is_claimed, v.needs_manual_review, v.rating, v.review_count,
                    (v.id = $2) AS is_primary
             FROM venues v
             WHERE v.id = ANY($1::uuid[])
             ORDER BY is_primary DESC, v.name`,
            [ids, req.operator.kind === 'business' ? (await pool.query('SELECT venue_id FROM business_users WHERE id=$1', [req.user.id])).rows[0]?.venue_id : ids[0]]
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
            if (req.operator.kind !== 'business') throw new H.HttpError(403, 'Only the venue owner can add a venue');
            const owner = await lockBusinessOwner(db, req.user.id);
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
            await operatorAuth.attachVenueAccess(req, venue_id, 'listing.read');
            if (req.operator.kind !== 'business') {
                return venue_id;
            }
            const owner = await lockBusinessOwner(db, req.user.id);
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
        const venue_id = await guardVenue(req, 'photos.read');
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
        const venue_id = await guardVenue(req, 'photos.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const { url, caption } = req.body || {};
        const photoUrl = listingHttpUrl(url, 'photo url');
        if (!photoUrl) return res.status(400).json({ error: 'url required' });
        const owner = await pool.query('SELECT tier FROM business_users WHERE id=$1', [accountId(req)]);
        const cap = entitlements.photoCap(owner.rows[0] && owner.rows[0].tier);
        const existing = await pool.query('SELECT COUNT(*)::int AS n FROM venue_photos WHERE venue_id=$1', [venue_id]);
        if (existing.rows[0].n >= cap) {
            return res.status(403).json({
                error: `Your ${entitlements.label(owner.rows[0] && owner.rows[0].tier)} plan allows ${cap} photos.`,
                photos: existing.rows[0].n,
                max: cap,
            });
        }

        // Determine next sort_order
        const s = await pool.query(
            `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM venue_photos WHERE venue_id=$1`,
            [venue_id]
        );
        const sort_order = s.rows[0].n;

        const r = await pool.query(
            `INSERT INTO venue_photos (venue_id, url, caption, sort_order, uploaded_by)
             VALUES ($1,$2,$3,$4,$5) RETURNING *`,
            [venue_id, photoUrl, caption || null, sort_order, accountId(req) || req.user.id]
        );
        res.json({ ok: true, photo: r.rows[0] });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/photos POST]', err);
        res.status(500).json({ error: 'Failed to add photo', detail: err.message });
    }
});

// PATCH /api/business/photos/:id — update caption or sort_order
router.patch('/photos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const { id } = req.params;
        const venue_id = await guardVenue(req, 'photos.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        // Verify ownership
        const own = await pool.query('SELECT 1 FROM venue_photos WHERE id=$1 AND venue_id=$2', [id, venue_id]);
        if (!own.rows.length) return res.status(403).json({ error: 'Photo not in your venue' });

        const allowed = ['caption', 'sort_order', 'url'];
        const updates = []; const values = []; let idx = 1;
        for (const k of allowed) {
            if (req.body[k] !== undefined) { updates.push(`${k}=$${idx++}`); values.push(req.body[k]); }
        }
        if (!updates.length) return res.status(400).json({ error: 'No fields to update' });
        values.push(id);
        const r = await pool.query(
            `UPDATE venue_photos SET ${updates.join(', ')} WHERE id=$${idx} RETURNING *`,
            values
        );
        res.json({ ok: true, photo: r.rows[0] });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/photos PATCH]', err);
        res.status(500).json({ error: 'Failed to update photo' });
    }
});

// DELETE /api/business/photos/:id
router.delete('/photos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const { id } = req.params;
        const venue_id = await guardVenue(req, 'photos.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const r = await pool.query(
            'DELETE FROM venue_photos WHERE id=$1 AND venue_id=$2 RETURNING id',
            [id, venue_id]
        );
        if (!r.rows.length) return res.status(404).json({ error: 'Photo not found' });
        res.json({ ok: true, deleted: r.rows[0].id });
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
        const venue_id = await guardVenue(req, 'promotions.read');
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
        const venue_id = await guardVenue(req, 'promotions.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const { title, description, image_url, starts_at, ends_at, is_active } = req.body || {};
        if (!title) return res.status(400).json({ error: 'title required' });
        const r = await pool.query(
            `INSERT INTO venue_promos
             (venue_id, title, description, image_url, starts_at, ends_at, is_active, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [venue_id, title, description || null, image_url || null,
             starts_at || null, ends_at || null,
             is_active === undefined ? true : !!is_active,
             accountId(req) || req.user.id]
        );
        res.json({ ok: true, promo: r.rows[0] });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/promos POST]', err);
        res.status(500).json({ error: 'Failed to create promotion', detail: err.message });
    }
});

// PATCH /api/business/promos/:id
router.patch('/promos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const { id } = req.params;
        const venue_id = await guardVenue(req, 'promotions.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const own = await pool.query('SELECT 1 FROM venue_promos WHERE id=$1 AND venue_id=$2', [id, venue_id]);
        if (!own.rows.length) return res.status(403).json({ error: 'Promo not in your venue' });
        const allowed = ['title', 'description', 'image_url', 'starts_at', 'ends_at', 'is_active'];
        const updates = []; const values = []; let idx = 1;
        for (const k of allowed) {
            if (req.body[k] !== undefined) { updates.push(`${k}=$${idx++}`); values.push(req.body[k]); }
        }
        if (!updates.length) return res.status(400).json({ error: 'No fields to update' });
        values.push(id);
        const r = await pool.query(
            `UPDATE venue_promos SET ${updates.join(', ')}, updated_at=NOW() WHERE id=$${idx} RETURNING *`,
            values
        );
        res.json({ ok: true, promo: r.rows[0] });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error:err.message});
        console.error('[business/promos PATCH]', err);
        res.status(500).json({ error: 'Failed to update promotion' });
    }
});

// DELETE /api/business/promos/:id
router.delete('/promos/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const { id } = req.params;
        const venue_id = await guardVenue(req, 'promotions.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const r = await pool.query(
            'DELETE FROM venue_promos WHERE id=$1 AND venue_id=$2 RETURNING id',
            [id, venue_id]
        );
        if (!r.rows.length) return res.status(404).json({ error: 'Promo not found' });
        res.json({ ok: true, deleted: r.rows[0].id });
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
// ═══════════════════════════════════════════════════════════════════
// OWNER EVENTS — create, list, and cancel/delete events for claimed venue
// ═══════════════════════════════════════════════════════════════════

function validateEventDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
        throw new H.HttpError(400, 'Valid event date (YYYY-MM-DD) is required');
    }
    const text = value.trim();
    const d = new Date(text + 'T12:00:00Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== text) {
        throw new H.HttpError(400, 'Valid event date (YYYY-MM-DD) is required');
    }
    return text;
}

// GET /api/business/events — list events for active venue
router.get('/events', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venue_id = await guardVenue(req, 'events.read');
        if (!venue_id) return res.json({ events: [], linked: false });
        const r = await pool.query(
            `SELECT e.id, e.title, e.description, e.category, e.venue_id,
                    e.venue_name, e.venue_slug, e.venue_neighborhood,
                    to_char(e.date, 'YYYY-MM-DD') AS date, e.start_time, e.end_time,
                    e.price, e.event_url, e.source, e.is_active,
                    COALESCE(e.lat, v.lat) AS lat, COALESCE(e.lng, v.lng) AS lng,
                    e.created_by_business_id, e.created_at
               FROM events e
               LEFT JOIN venues v ON v.id = e.venue_id
              WHERE e.venue_id = $1 AND e.is_active IS TRUE
              ORDER BY e.date ASC, e.start_time ASC NULLS LAST, e.created_at DESC
              LIMIT 100`,
            [venue_id]
        );
        res.json({ events: r.rows, linked: true, venue_id });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({ error: err.message });
        console.error('[business/events GET]', err);
        res.status(500).json({ error: 'Failed to load events' });
    }
});

// POST /api/business/events — create an event inheriting the venue's coordinates for map pins
router.post('/events', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const venue_id = await guardVenue(req, 'events.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const body = req.body || {};
        const title = H.text(body.title, 'title', 200, { required: true });
        const date = validateEventDate(body.date);
        const start_time = clearedText(body.start_time, 'start time', 40);
        const end_time = clearedText(body.end_time, 'end time', 40);
        const description = clearedText(body.description, 'description', 2000);
        const category = clearedText(body.category, 'category', 80) || 'Nightlife';
        const price = clearedText(body.price, 'price', 80);
        const event_url = body.event_url ? listingHttpUrl(body.event_url, 'event url') : null;
        if (event_url && !event_url.startsWith('https://')) {
            return res.status(400).json({ error: 'Ticket / RSVP URL must use https://' });
        }

        const vRes = await pool.query(
            `SELECT id, name, slug, neighborhood, lat, lng, website FROM venues WHERE id = $1 LIMIT 1`,
            [venue_id]
        );
        const venue = vRes.rows[0];
        if (!venue) return res.status(404).json({ error: 'Linked venue not found' });

        const venueWebsiteHttps = typeof venue.website === 'string' && venue.website.startsWith('https://')
            ? venue.website.trim() : null;
        const base = process.env.APP_BASE_URL || 'https://scenelink.app';
        const fallbackSource = venue.slug
            ? `${base.replace(/\/$/, '')}/venues/${encodeURIComponent(venue.slug)}`
            : `${base.replace(/\/$/, '')}/events`;
        const source_url = event_url || venueWebsiteHttps || fallbackSource;

        const r = await pool.query(
            `INSERT INTO events (
                title, description, category, venue_id, venue_name, venue_slug, venue_neighborhood,
                date, start_time, end_time, price, event_url,
                lat, lng, is_active, source, source_url,
                source_review_status, source_reviewed_at, created_by_business_id
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,
                $8::date,$9,$10,$11,$12,
                $13,$14,true,'official_venue',$15,
                'reviewed',NOW(),$16
            )
            RETURNING id, title, description, category, venue_id, venue_name, venue_slug, venue_neighborhood,
                      to_char(date, 'YYYY-MM-DD') AS date, start_time, end_time, price, event_url,
                      lat, lng, is_active, source, source_url, created_by_business_id, created_at`,
            [
                title, description, category, venue.id, venue.name, venue.slug || null, venue.neighborhood || null,
                date, start_time, end_time, price, event_url,
                venue.lat ?? null, venue.lng ?? null, source_url, accountId(req) || req.user.id
            ]
        );
        res.status(201).json({ ok: true, event: r.rows[0] });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({ error: err.message });
        console.error('[business/events POST]', err);
        res.status(500).json({ error: 'Failed to create event', detail: err.message });
    }
});

// DELETE /api/business/events/:id — cancel/delete an event for the active claimed venue
router.delete('/events/:id', H.noStore, requireAuth, requireBusiness, async (req, res) => {
    try {
        const id = H.id(req.params.id, 'event id');
        const venue_id = await guardVenue(req, 'events.write');
        if (!venue_id) return res.status(404).json({ error: 'No linked venue' });
        const del = await pool.query(
            `DELETE FROM events WHERE id = $1 AND venue_id = $2 RETURNING id`,
            [id, venue_id]
        );
        if (!del.rows.length) return res.status(404).json({ error: 'Event not found for your venue' });
        res.json({ ok: true, deleted: id });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({ error: err.message });
        console.error('[business/events DELETE]', err);
        res.status(500).json({ error: 'Failed to delete event' });
    }
});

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
router.get('/venues/search', businessSearchLimiter, async (req, res) => {
    try {
        const q = String(req.query.q || '').trim().slice(0, 80);
        if (q.length < 2) return res.json({ venues: [] });
        const escaped = H.like(q);
        const result = await pool.query(
            `SELECT v.id, v.slug, v.name, v.type, v.neighborhood, v.address,
                    EXISTS(SELECT 1 FROM business_users bu WHERE bu.venue_id=v.id AND bu.status='active') AS claimed
               FROM venues v
              WHERE v.is_active IS TRUE
                AND (v.name ILIKE $1 ESCAPE '\\' OR v.neighborhood ILIKE $1 ESCAPE '\\')
              ORDER BY (v.name ILIKE $2 ESCAPE '\\') DESC, v.name ASC
              LIMIT 20`,
            [`%${escaped}%`, `${escaped}%`]
        );
        res.json({
            venues: result.rows.map(row => ({
                id: row.id,
                slug: row.slug,
                name: row.name,
                type: row.type,
                neighborhood: row.neighborhood,
                address: row.address,
                claimed: row.claimed === true,
            })),
        });
    } catch (err) {
        if (err instanceof H.HttpError) return res.status(err.status).json({error: err.message});
        console.error('[business/venues/search]', err);
        res.status(500).json({ error: 'Venue search is unavailable' });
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
        const cleanVenue = String(venue_name || '').trim().slice(0, 255) || null;
        const cleanTier = String(desired_tier || '').trim().slice(0, 64) || null;
        const cleanMessage = String(message || '').trim().slice(0, 5000) || null;
        const result = await pool.query(
            `INSERT INTO business_upgrade_interest (business_user_id, email, venue_name, desired_tier, message)
             VALUES ($1,$2,$3,$4,$5)
             RETURNING id, created_at`,
            [
                business_user_id || null,
                cleanEmail,
                cleanVenue,
                cleanTier,
                cleanMessage,
            ]
        );

        const salesMail = upgradeInterestEmail({
            email: cleanEmail,
            venueName: cleanVenue,
            desiredTier: cleanTier,
            message: cleanMessage,
        });
        // Forward to sales (info@scenelink.app) — non-blocking
        setImmediate(async () => {
            try {
                const mailer = require('../services/mailer');
                await mailer.sendMail({
                    to: mailer.CONTACT_FORWARD_TO || salesMail.to,
                    replyTo: cleanEmail,
                    subject: salesMail.subject,
                    html: salesMail.html,
                });
                // Send acknowledgment to requester
                await mailer.sendMail({
                    to: cleanEmail,
                    subject: 'We got your SceneLink Business upgrade request',
                    html: `<div style="font-family:sans-serif;max-width:520px;padding:24px;background:#0d0d0d;color:#fff;border-radius:12px">
                        <h2 style="color:#D4AF37;margin:0 0 12px">Thanks, we'll be in touch.</h2>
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
        await operatorAuth.attachVenueAccess(req, venueId, 'analytics.read');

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
    const overview = await listingOverview(venueId, days, cols);

    return {
        ok: true,
        venue_id: venueId,
        window_days: days,
        metrics,
        counts,
        total,
        overview,
        empty_state: total === 0
            ? 'No tracked activity was recorded in this period.'
            : null,
    };
}

async function listingOverview(venueId, days, cols) {
    const collector = cols.has('event') && cols.has('properties') && cols.has('created_at');
    const cards = collector
        ? [
            {key:'view', event:'venue_view', label:'Profile views'},
            {key:'save', event:'venue_save', label:'Saves'},
            {key:'checkin', event:'checkin', label:'Check-ins'},
            {key:'website_click', event:'website_click', label:'Website clicks'},
        ]
        : [
            {key:'view', event:'view', label:'Profile views'},
            {key:'save', event:'save', label:'Saves'},
            {key:'plan_add', event:'plan_add', label:'Plans with your venue'},
            {key:'website_click', event:'website_click', label:'Website clicks'},
        ];
    const empty = {
        tracking_started: null,
        cards: cards.map(card => ({...card, value:0, previous:0, tracked:true})),
        series: [],
        plans_tracked: !collector,
    };
    try {
        if (collector) {
            const names = cards.map(card => card.event);
            const current = await pool.query(
                `SELECT event, COUNT(*)::int AS count FROM analytics_events
                  WHERE properties->>'venue_id'=$1 AND created_at >= NOW() - ($2 || ' days')::interval AND event=ANY($3::text[])
                  GROUP BY event`, [venueId, String(days), names]);
            const previous = await pool.query(
                `SELECT event, COUNT(*)::int AS count FROM analytics_events
                  WHERE properties->>'venue_id'=$1
                    AND created_at >= NOW() - ($2 || ' days')::interval
                    AND created_at < NOW() - ($3 || ' days')::interval
                    AND event=ANY($4::text[])
                  GROUP BY event`, [venueId, String(days * 2), String(days), names]);
            const started = await pool.query(
                `SELECT MIN(created_at) AS started FROM analytics_events WHERE properties->>'venue_id'=$1`, [venueId]);
            const daily = await pool.query(
                `SELECT (created_at AT TIME ZONE 'America/New_York')::date AS day, event, COUNT(*)::int AS count
                   FROM analytics_events
                  WHERE properties->>'venue_id'=$1 AND created_at >= NOW() - ($2 || ' days')::interval
                    AND event=ANY($3::text[])
                  GROUP BY 1, 2`, [venueId, String(days), ['venue_view','venue_save']]);
            return packOverview(cards, current.rows, previous.rows, started.rows[0] && started.rows[0].started, daily.rows, days, false);
        }
        const eventCol = cols.has('event_type') ? 'event_type' : cols.has('action') ? 'action' : null;
        if (!eventCol || !cols.has('venue_id') || !cols.has('created_at')) return empty;
        const names = cards.map(card => card.event);
        const current = await pool.query(
            `SELECT ${eventCol} AS event, COUNT(*)::int AS count FROM analytics_events
              WHERE venue_id=$1 AND created_at >= NOW() - ($2 || ' days')::interval AND ${eventCol}=ANY($3::text[])
              GROUP BY 1`, [venueId, String(days), names]);
        const previous = await pool.query(
            `SELECT ${eventCol} AS event, COUNT(*)::int AS count FROM analytics_events
              WHERE venue_id=$1
                AND created_at >= NOW() - ($2 || ' days')::interval
                AND created_at < NOW() - ($3 || ' days')::interval
                AND ${eventCol}=ANY($4::text[])
              GROUP BY 1`, [venueId, String(days * 2), String(days), names]);
        const started = await pool.query(
            `SELECT MIN(created_at) AS started FROM analytics_events WHERE venue_id=$1`, [venueId]);
        const daily = await pool.query(
            `SELECT (created_at AT TIME ZONE 'America/New_York')::date AS day, ${eventCol} AS event, COUNT(*)::int AS count
               FROM analytics_events
              WHERE venue_id=$1 AND created_at >= NOW() - ($2 || ' days')::interval AND ${eventCol}=ANY($3::text[])
              GROUP BY 1, 2`, [venueId, String(days), ['view','save']]);
        return packOverview(cards, current.rows, previous.rows, started.rows[0] && started.rows[0].started, daily.rows, days, true);
    } catch (_) {
        return null;
    }
}

function packOverview(cards, currentRows, previousRows, started, dailyRows, days, plansTracked) {
    const current = Object.fromEntries(currentRows.map(row => [row.event, row.count]));
    const previous = Object.fromEntries(previousRows.map(row => [row.event, row.count]));
    const byDay = new Map();
    for (const row of dailyRows) {
        const key = row.day instanceof Date ? row.day.toISOString().slice(0, 10) : String(row.day).slice(0, 10);
        const point = byDay.get(key) || {date:key, views:0, saves:0};
        if (row.event === 'venue_view' || row.event === 'view') point.views = row.count;
        if (row.event === 'venue_save' || row.event === 'save') point.saves = row.count;
        byDay.set(key, point);
    }
    const series = [];
    const boston = date => new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'}).format(date);
    for (let i = days - 1; i >= 0; i--) {
        const key = boston(new Date(Date.now() - i * 86400000));
        series.push(byDay.get(key) || {date:key, views:0, saves:0});
    }
    return {
        tracking_started: started ? new Date(started).toISOString() : null,
        plans_tracked: plansTracked,
        cards: cards.map(card => ({
            key: card.key,
            label: card.label,
            value: current[card.event] || 0,
            previous: previous[card.event] || 0,
            tracked: true,
        })),
        series,
    };
}

module.exports = router;
