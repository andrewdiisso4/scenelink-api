'use strict';

const crypto = require('node:crypto');
const H = require('../launch/shared');

const KEY_PREFIX = 'slk_';
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60 * 1000;
const buckets = new Map();

function hashKey(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function mintKey() {
  const secret = crypto.randomBytes(24).toString('hex');
  const raw = KEY_PREFIX + secret;
  return {raw, prefix: raw.slice(0, 12), hash: hashKey(raw)};
}

function publicKey(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    revoked_at: row.revoked_at,
  };
}

async function listKeys(db, owner) {
  const column = owner.kind === 'business' ? 'business_user_id' : 'user_id';
  const r = await db.query(
    `SELECT id, name, key_prefix, last_used_at, created_at, revoked_at
       FROM developer_api_keys WHERE ${column}=$1
       ORDER BY created_at DESC`,
    [owner.id]
  );
  return r.rows.map(publicKey);
}

async function createKey(db, owner, name) {
  const label = H.text(name, 'name', 80, {required: true});
  const minted = mintKey();
  const r = await db.query(
    `INSERT INTO developer_api_keys (user_id, business_user_id, name, key_prefix, key_hash)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING id, name, key_prefix, last_used_at, created_at, revoked_at`,
    [owner.kind === 'user' ? owner.id : null, owner.kind === 'business' ? owner.id : null, label, minted.prefix, minted.hash]
  );
  return {key: minted.raw, record: publicKey(r.rows[0])};
}

async function revokeKey(db, owner, id) {
  const column = owner.kind === 'business' ? 'business_user_id' : 'user_id';
  const r = await db.query(
    `UPDATE developer_api_keys SET revoked_at=NOW()
      WHERE id=$1 AND ${column}=$2 AND revoked_at IS NULL
      RETURNING id, name, key_prefix, last_used_at, created_at, revoked_at`,
    [H.id(id, 'key'), owner.id]
  );
  if (!r.rows.length) throw new H.HttpError(404, 'API key not found');
  return publicKey(r.rows[0]);
}

async function authenticateKey(db, raw) {
  if (typeof raw !== 'string' || !raw.startsWith(KEY_PREFIX) || raw.length < 20 || raw.length > 80) {
    return null;
  }
  const r = await db.query(
    `SELECT id, user_id, business_user_id, name, key_prefix, revoked_at
       FROM developer_api_keys WHERE key_hash=$1`,
    [hashKey(raw)]
  );
  const row = r.rows[0];
  if (!row || row.revoked_at) return null;
  db.query('UPDATE developer_api_keys SET last_used_at=NOW() WHERE id=$1', [row.id]).catch(() => {});
  return row;
}

function extractKey(req) {
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) return headerKey.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer slk_[^\s]+$/.test(auth)) return auth.slice(7);
  return null;
}

function rateLimit(keyId) {
  const now = Date.now();
  let bucket = buckets.get(keyId);
  if (!bucket || now >= bucket.reset) {
    bucket = {count: 0, reset: now + RATE_WINDOW_MS};
    buckets.set(keyId, bucket);
  }
  bucket.count += 1;
  const remaining = Math.max(0, RATE_LIMIT - bucket.count);
  return {
    allowed: bucket.count <= RATE_LIMIT,
    limit: RATE_LIMIT,
    remaining,
    reset: Math.ceil(bucket.reset / 1000),
    retryAfter: Math.max(1, Math.ceil((bucket.reset - now) / 1000)),
  };
}

function resetRateLimits() {
  buckets.clear();
}

module.exports = {
  KEY_PREFIX, RATE_LIMIT, RATE_WINDOW_MS, hashKey, mintKey, publicKey,
  listKeys, createKey, revokeKey, authenticateKey, extractKey, rateLimit, resetRateLimits,
};
