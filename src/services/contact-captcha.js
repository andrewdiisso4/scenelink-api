/**
 * Self-hosted ALTCHA (v2 protocol) proof-of-work check for the contact form. No third-party service.
 * Challenge: SHA-256(salt + secretNumber) with salt carrying "?expires=<unix>", signed with
 * HMAC-SHA256(CONTACT_CAPTCHA_HMAC_KEY). Verification checks the signature, the work, expiry and
 * one-time use. Missing key = fail closed (the contact form refuses with a friendly error).
 */
const crypto = require('crypto');

const ALGORITHM = 'SHA-256';
const DEFAULT_MAX_NUMBER = 60000; // ~0.2-1s on a recent iPhone; raise if spam gets through
const TTL_SECONDS = 15 * 60;
const MAX_USED = 20000;
const used = new Map(); // signature -> expires (ms)

function key(env = process.env) {
  const k = typeof env.CONTACT_CAPTCHA_HMAC_KEY === 'string' ? env.CONTACT_CAPTCHA_HMAC_KEY.trim() : '';
  return k.length >= 16 ? k : '';
}
function isConfigured(env) { return Boolean(key(env)); }
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex');
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]+$/i.test(a + b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function createChallenge({ env, now = Date.now(), maxNumber = DEFAULT_MAX_NUMBER } = {}) {
  const k = key(env);
  if (!k) { const e = new Error('Spam check is not configured'); e.code = 'CAPTCHA_UNCONFIGURED'; throw e; }
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  const salt = crypto.randomBytes(12).toString('hex') + '?expires=' + expires;
  const number = crypto.randomInt(0, maxNumber + 1);
  const challenge = sha256(salt + number);
  return { algorithm: ALGORITHM, challenge, maxnumber: maxNumber, salt, signature: hmac(k, challenge) };
}

function prune(now) {
  if (used.size < MAX_USED) { for (const [s, exp] of used) { if (exp <= now) used.delete(s); else break; } return; }
  for (const [s, exp] of used) if (exp <= now) used.delete(s);
  while (used.size >= MAX_USED) used.delete(used.keys().next().value);
}

/** Returns { ok: true } or { ok: false, reason } . Marks the solution used on success. */
function verifySolution(payload, { env, now = Date.now() } = {}) {
  const k = key(env);
  if (!k) return { ok: false, reason: 'unconfigured' };
  if (typeof payload !== 'string' || !payload || payload.length > 2048) return { ok: false, reason: 'missing' };
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')); } catch (_) { return { ok: false, reason: 'malformed' }; }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'malformed' };
  const { algorithm, challenge, number, salt, signature } = data;
  if (algorithm !== ALGORITHM || typeof salt !== 'string' || salt.length > 200 || !Number.isInteger(number) || number < 0 || number > 10000000) return { ok: false, reason: 'malformed' };
  const m = /[?&]expires=(\d{9,12})(?:&|$)/.exec(salt);
  if (!m || Number(m[1]) * 1000 <= now) return { ok: false, reason: 'expired' };
  if (!safeEqualHex(signature, hmac(k, String(challenge)))) return { ok: false, reason: 'signature' };
  if (!safeEqualHex(challenge, sha256(salt + number))) return { ok: false, reason: 'work' };
  prune(now);
  if (used.has(signature)) return { ok: false, reason: 'replayed' };
  used.set(signature, Number(m[1]) * 1000);
  return { ok: true };
}

function solveForTests(ch) {
  for (let n = 0; n <= ch.maxnumber; n++) if (sha256(ch.salt + n) === ch.challenge) return Buffer.from(JSON.stringify({ algorithm: ch.algorithm, challenge: ch.challenge, number: n, salt: ch.salt, signature: ch.signature })).toString('base64');
  return null;
}

module.exports = { createChallenge, verifySolution, isConfigured, solveForTests, _used: used, TTL_SECONDS };
