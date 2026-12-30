/**
 * SceneLink OAuth Routes
 * POST /api/auth/google   — verify Google ID token, return SceneLink JWT
 * POST /api/auth/apple    — verify Apple identity token, return SceneLink JWT
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { generateToken } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimits');
const { verified } = require('../launch/verification');
const { noStore, transaction, flagTestSignup } = require('../launch/shared');
const welcome = require('../services/welcome');
const { validIdToken, oauthError, verifyProvider } = require('../services/oauth-errors');
router.use(noStore, authLimiter);
let appleJwksClient = null;
let appleJwksFactory = null;

// ── Google OAuth ──────────────────────────────────────────────────────────────
// Frontend sends: { id_token: "<google id token>" }
// Backend verifies with Google, upserts user, returns SceneLink JWT
router.post('/google', async (req, res) => {
    try {
        const { id_token, credential } = req.body;
        const token = id_token || credential;
        if (!validIdToken(token)) return res.status(400).json({ error: 'A valid id_token is required' });

        const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
        if (!GOOGLE_CLIENT_ID) {
            return res.status(503).json({ error: 'Google OAuth not configured on this server' });
        }

        // Verify the Google ID token
        const { OAuth2Client } = require('google-auth-library');
        const client = new OAuth2Client(GOOGLE_CLIENT_ID);
        const ticket = await verifyProvider(() => client.verifyIdToken({
            idToken: token,
            audience: GOOGLE_CLIENT_ID,
        }));
        const payload = ticket.getPayload();

        const { sub: googleId, email, name, picture } = payload || {};
        if (typeof googleId !== 'string' || !googleId) return res.status(401).json({error:'Invalid Google token'});
        if (typeof email !== 'string' || !email || payload.email_verified !== true) return res.status(401).json({ error: 'A verified Google email is required' });

        // Upsert user
        const user = await upsertOAuthUser({
            email,
            display_name: name || email.split('@')[0],
            avatar_url: picture || null,
            oauth_provider: 'google',
            oauth_id: googleId,
            // Google already asserted email_verified === true on this ID token.
            linkUnverified: true,
        });

        const slToken = generateToken(user, { provider: 'google', subject: googleId });
        delete user.auth_version; delete user.is_active; delete user.is_suspended;
        res.json({ token: slToken, user, is_new: user._is_new });
    } catch (err) {
        if(err.status===409)return res.status(409).json({error:err.message,code:'ACCOUNT_LINK_VERIFICATION_REQUIRED'});
        return sendOAuthError(res, 'google', err);
    }
});

// ── Apple Sign In ─────────────────────────────────────────────────────────────
// Frontend sends: { id_token, user: { name: { firstName, lastName }, email } }
// id_token is a JWT signed by Apple — we verify with Apple's public keys via jwks-rsa
router.post('/apple', async (req, res) => {
    try {
        const { id_token, user: appleUser } = req.body;
        if (!validIdToken(id_token)) return res.status(400).json({ error: 'A valid id_token is required' });

        const APPLE_CLIENT_ID = process.env.APPLE_CLIENT_ID || process.env.APPLE_SERVICE_ID;
        if (!APPLE_CLIENT_ID) {
            return res.status(503).json({ error: 'Apple Sign In not configured on this server' });
        }

        // Decode Apple JWT header to get kid
        const jwt = require('jsonwebtoken');
        const jwksClient = require('jwks-rsa');

        const decoded = jwt.decode(id_token, { complete: true });
        if (!decoded || !decoded.header) {
            return res.status(401).json({ error: 'Invalid Apple token format' });
        }

        // Reuse cached Apple JWKS client across requests (respecting test mocks if swapped)
        if (!appleJwksClient || appleJwksFactory !== jwksClient) {
            appleJwksFactory = jwksClient;
            appleJwksClient = jwksClient({
                jwksUri: 'https://appleid.apple.com/auth/keys',
                cache: true,
                cacheMaxEntries: 5,
                cacheMaxAge: 600000, // 10 min
            });
        }

        const key = await verifyProvider(() => new Promise((resolve, reject) => {
            appleJwksClient.getSigningKey(decoded.header.kid, (err, k) => {
                if (err) reject(err);
                else { try { resolve(k.getPublicKey()); } catch (error) { reject(error); } }
            });
        }));

        const audiences = APPLE_CLIENT_ID.split(',').map(s => s.trim()).filter(Boolean);
        const verified = await verifyProvider(() => jwt.verify(id_token, key, {
            algorithms: ['RS256'],
            issuer: 'https://appleid.apple.com',
            audience: audiences.length > 1 ? audiences : audiences[0],
        }));

        const appleId = verified.sub;
        if (typeof appleId !== 'string' || !appleId) return res.status(401).json({error:'Invalid Apple token'});
        // Apple only provides email on first sign-in
        const email = verified.email;
        if (typeof email !== 'string' || !email || ![true, 'true'].includes(verified.email_verified)) return res.status(401).json({error:'A verified Apple email is required'});
        const firstName = (appleUser && appleUser.name && appleUser.name.firstName) || '';
        const lastName = (appleUser && appleUser.name && appleUser.name.lastName) || '';
        const displayName = [firstName, lastName].filter(Boolean).join(' ') || email.split('@')[0];

        const user = await upsertOAuthUser({
            email,
            display_name: displayName,
            avatar_url: null,
            oauth_provider: 'apple',
            oauth_id: appleId,
        });

        const slToken = generateToken(user, { provider: 'apple', subject: appleId });
        delete user.auth_version; delete user.is_active; delete user.is_suspended;
        res.json({ token: slToken, user, is_new: user._is_new });
    } catch (err) {
        if(err.status===409)return res.status(409).json({error:err.message,code:'ACCOUNT_LINK_VERIFICATION_REQUIRED'});
        return sendOAuthError(res, 'apple', err);
    }
});


function sendOAuthError(res, provider, err) {
    const label = provider === 'google' ? 'Google' : 'Apple';
    if (err.code === 'OAUTH_TOKEN_INVALID') return res.status(401).json({error: `Invalid or expired ${label} token`});
    if (err.code === 'OAUTH_ACCOUNT_UNAVAILABLE') return res.status(403).json({error: 'Account unavailable'});
    if (err.code === 'OAUTH_PROVIDER_UNAVAILABLE') {
        console.error(`[oauth/${provider}]`, 'OAUTH_PROVIDER_UNAVAILABLE');
        return res.status(503).json({error: `${label} sign-in is temporarily unavailable. Please try again.`});
    }
    console.error(`[oauth/${provider}]`, 'OAUTH_ACCOUNT_FAILED');
    return res.status(500).json({error: `${label} sign-in failed. Please try again.`});
}

// ── Shared upsert helper ──────────────────────────────────────────────────────
const ACCOUNT_COLUMNS = 'id, email, display_name, username, avatar_url, bio, neighborhood, city, role, created_at, auth_version, is_active, is_suspended, email_verified_at, verified_email';

async function linkVerifiedAccount(user, oauth_provider, oauth_id) {
    user.email_verified = true;
    await pool.query(
        'UPDATE users SET oauth_provider = $1, oauth_id = $2, updated_at = NOW() WHERE id = $3',
        [oauth_provider, oauth_id, user.id]
    );
    user.oauth_provider = oauth_provider;
    user._is_new = false;
    return user;
}

async function upsertOAuthUser({ email, display_name, avatar_url, oauth_provider, oauth_id, linkUnverified = false }) {
    email = String(email || '').trim().toLowerCase();
    // 1. Try find by oauth_provider + oauth_id
    let result = await pool.query(
        `SELECT ${ACCOUNT_COLUMNS} FROM users WHERE oauth_provider = $1 AND oauth_id = $2`,
        [oauth_provider, oauth_id]
    );

    if (result.rows.length > 0) {
        const user = result.rows[0];
        if (!user.is_active || user.is_suspended) throw oauthError(403, 'OAUTH_ACCOUNT_UNAVAILABLE');
        if (user.email.toLowerCase() !== email.toLowerCase()) throw oauthError(401, 'OAUTH_TOKEN_INVALID');
        await pool.query('UPDATE users SET email_verified_at=NOW(),verified_email=lower(email) WHERE id=$1',[user.id]);
        user.email_verified=true;
        user._is_new = false;
        // Returning sign-in must preserve a chosen or intentionally removed
        // SceneLink photo. Provider photos only initialize a brand-new account.
        return user;
    }

    // 2. Try find by email (link existing account)
    result = await pool.query(
        `SELECT ${ACCOUNT_COLUMNS} FROM users WHERE lower(email) = lower($1)`,
        [email]
    );

    if (result.rows.length > 0) {
        const user = result.rows[0];
        if (!user.is_active || user.is_suspended) throw oauthError(403, 'OAUTH_ACCOUNT_UNAVAILABLE');
        // A verified password account keeps its password and session version.
        // An unverified one may be adopted only when the provider just proved
        // the address (Google). The pre-set password and old sessions are cleared.
        if (!verified(user)) {
            if (!linkUnverified) { const e=new Error('Verify your existing account email before linking this sign-in provider.');e.status=409;throw e; }
            const linked = await pool.query(
                `UPDATE users SET oauth_provider=$1, oauth_id=$2, password_hash=NULL,
                    email_verified_at=NOW(), verified_email=lower(email),
                    auth_version=auth_version+1, updated_at=NOW()
                 WHERE id=$3 AND is_active IS TRUE AND COALESCE(is_suspended,false)=false
                   AND NOT (email_verified_at IS NOT NULL AND lower(verified_email)=lower(email))
                 RETURNING ${ACCOUNT_COLUMNS}`,
                [oauth_provider, oauth_id, user.id]
            );
            if (linked.rows.length) {
                const adopted = linked.rows[0];
                adopted.email_verified = true;
                adopted.oauth_provider = oauth_provider;
                adopted._is_new = false;
                return adopted;
            }
            const current = (await pool.query(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id=$1`, [user.id])).rows[0];
            if (!current || !current.is_active || current.is_suspended) throw oauthError(403, 'OAUTH_ACCOUNT_UNAVAILABLE');
            if (!verified(current)) { const e=new Error('Verify your existing account email before linking this sign-in provider.');e.status=409;throw e; }
            return linkVerifiedAccount(current, oauth_provider, oauth_id);
        }
        return linkVerifiedAccount(user, oauth_provider, oauth_id);
    }

    // 3. Create new user
    const username = await makeUniqueOAuthUsername(email);
    const avatarFallback = `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(display_name || email)}`;

    const newUser = await transaction(pool, async db => {
      const insertResult = await db.query(
        `INSERT INTO users (email, password_hash, display_name, username, avatar_url, bio, neighborhood, oauth_provider, oauth_id, email_verified_at, verified_email)
         VALUES ($1::text, NULL, $2, $3, $4, '', 'Back Bay', $5, $6, NOW(), lower($1::text))
         RETURNING id, email, display_name, username, avatar_url, bio, neighborhood, city, role, created_at, auth_version, is_active, is_suspended`,
        [email, display_name, username, avatar_url || avatarFallback, oauth_provider, oauth_id]
    );

      const created = insertResult.rows[0];
      await flagTestSignup(db, created.id, email);
      await welcome.enqueue(db, created);
      return created;
    });
    welcome.kick();
    newUser.email_verified = true;
    newUser._is_new = true;
    return newUser;
}

function generateUsername(email) {
    const raw = String(email || '').split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    const base = (raw.length >= 2 ? raw : 'scenelink').slice(0, 18);
    const suffix = Math.random().toString(36).slice(2, 7).padEnd(5, '0');
    return (base + '_' + suffix).slice(0, 24);
}

async function makeUniqueOAuthUsername(email) {
    for (let i = 0; i < 8; i++) {
        const candidate = generateUsername(email);
        const exists = await pool.query('SELECT 1 FROM users WHERE lower(username) = lower($1) LIMIT 1', [candidate]);
        if (!exists.rows.length) return candidate;
    }
    return 'sl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

module.exports = router;
