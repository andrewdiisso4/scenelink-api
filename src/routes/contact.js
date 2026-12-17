/**
 * SceneLink — Contact Form Backend (Phase 5D-C1, updated December 2026)
 * POST /api/contact  — stores message in DB + forwards to the SceneLink inbox (CONTACT_FORWARD_TO, default info@)
 * GET  /api/contact  — admin: list messages (requires x-admin-secret)
 *
 * Topics: general, support, business, press, privacy, report, photo. Topic-specific details
 * (venue, link, business role, privacy request type) are stored as a short header inside the
 * message text, so no schema change is needed.
 * Spam protection: per-IP rate limit (contactLimiter), a honeypot field, a minimum fill time, and a self-hosted
 * ALTCHA proof-of-work check (GET /api/contact/challenge, HMAC key CONTACT_CAPTCHA_HMAC_KEY; fails closed).
 *
 * Email: uses centralized /services/mailer.js.
 * Reply-To: set to user's email so admin "Reply" goes back to the sender.
 */

const express = require('express');
const pool = require('../config/database');
const { optionalAuth } = require('../middleware/auth');
const mailer = require('../services/mailer');
const router = express.Router();
const { contactLimiter } = require('../middleware/rateLimits');
const captcha = require('../services/contact-captcha');
const rateLimit = require('express-rate-limit');
// Challenges are cheap to issue but still capped per IP so the endpoint can't be used as a hash oracle at volume.
const challengeLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests. Please wait a few minutes.' } });
const CAPTCHA_UNAVAILABLE = 'The spam check is temporarily unavailable, so your message was not sent. Please email info@scenelink.app directly.';

const TOPICS = {
  general: 'General question or feedback',
  support: 'Account & support',
  business: 'Business / claim a venue',
  press: 'Press & partnerships',
  privacy: 'Privacy request',
  report: 'Report content',
  photo: 'Report or remove a venue photo',
};
const PRIVACY_REQUESTS = ['Access or copy of my data', 'Correct my data', 'Delete my data', 'Delete my data or account', 'Other privacy question'];
const MIN_FILL_MS = 2500;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const str = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\u0000/g, '').trim().slice(0, max);
const oneLine = (v, max) => str(v, max).replace(/[\r\n\t]+/g, ' ');

function bad(res, field, error) { return res.status(400).json({ error, field }); }

/** Validate and normalize a contact submission. Returns { error, field } or { value }. Exported for tests. */
function validateContact(body) {
  const b = body && typeof body === 'object' ? body : {};
  const name = oneLine(b.name, 255);
  const email = oneLine(b.email, 255).toLowerCase();
  const message = str(b.message, 5001);
  const topic = oneLine(b.topic, 40).toLowerCase();
  if (name.length < 2) return { error: 'Name is required (min 2 chars)', field: 'name' };
  if (!EMAIL_RE.test(email)) return { error: 'A valid email is required', field: 'email' };
  if (topic && !TOPICS[topic]) return { error: 'Choose a valid topic', field: 'topic' };
  if (message.length < 5) return { error: 'Message is required (min 5 chars)', field: 'message' };
  if (message.length > 5000) return { error: 'Message must be 5,000 characters or fewer', field: 'message' };

  const link = oneLine(b.link, 500);
  if (link) {
    let ok = false;
    try { const u = new URL(link); ok = (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname; } catch (_) { ok = false; }
    if (!ok) return { error: 'Enter a full link starting with https://', field: 'link' };
  }
  const privacy = oneLine(b.privacy_request, 60);
  return { value: {
    name, email, message, topic,
    subject: topic ? TOPICS[topic] : oneLine(b.subject, 255),
    venue: oneLine(b.venue, 200),
    link,
    business_role: oneLine(b.business_role, 60),
    privacy_request: PRIVACY_REQUESTS.includes(privacy) ? privacy : '',
    source: oneLine(b.source, 100) || 'contact-page',
  } };
}

/** Honeypot filled, or the form was submitted implausibly fast: treat as spam. */
function looksAutomated(body, now = Date.now()) {
  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.company_website === 'string' && b.company_website.trim()) return true;
  const started = Number(b.form_started_at);
  if (Number.isFinite(started) && started > 0 && now - started >= 0 && now - started < MIN_FILL_MS) return true;
  return false;
}

function composeMessage(v) {
  const lines = [];
  if (v.topic) lines.push('Topic: ' + TOPICS[v.topic]);
  if (v.venue) lines.push('Venue: ' + v.venue);
  if (v.business_role) lines.push('Role: ' + v.business_role);
  if (v.privacy_request) lines.push('Privacy request: ' + v.privacy_request);
  if (v.link) lines.push('Link: ' + v.link);
  return lines.length ? lines.join('\n') + '\n\n' + v.message : v.message;
}

async function forwardContactToAdmin(msg) {
  const to = mailer.CONTACT_FORWARD_TO;
  const tpl = mailer.contactNotifyAdminEmail({
    name: msg.name, email: msg.email,
    subject: msg.subject || 'New contact form submission',
    message: msg.message,
  });
  const r = await mailer.sendMail({
    to,
    replyTo: msg.email,
    subject: tpl.subject,
    html: tpl.html,
  });
  if (r.skipped) {
    console.log('[contact/forward-skipped] mailer disabled. Stored msg id=' + msg.id + ' from=' + msg.email);
  }
  return r.ok;
}

async function sendUserAck(msg) {
  const tpl = mailer.contactAckEmail({ name: msg.name });
  const r = await mailer.sendMail({ to: msg.email, ...tpl });
  return r.ok;
}

let tableReady = null;
function ensureTable() {
  if (!tableReady) {
    tableReady = pool.query([
      'CREATE TABLE IF NOT EXISTS contact_messages (',
      '  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),',
      '  name VARCHAR(255) NOT NULL,',
      '  email VARCHAR(255) NOT NULL,',
      '  subject VARCHAR(255),',
      '  message TEXT NOT NULL,',
      "  source VARCHAR(100) DEFAULT 'contact-page',",
      '  user_id UUID REFERENCES users(id) ON DELETE SET NULL,',
      "  status VARCHAR(32) DEFAULT 'new',",
      '  created_at TIMESTAMPTZ DEFAULT NOW()',
      ')',
    ].join('\n')).catch((err) => { tableReady = null; throw err; });
  }
  return tableReady;
}

router.get('/challenge', challengeLimiter, (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(captcha.createChallenge()); }
  catch (_) { res.status(503).json({ error: CAPTCHA_UNAVAILABLE, code: 'CAPTCHA_UNAVAILABLE' }); }
});

router.post('/', contactLimiter, optionalAuth, async (req, res) => {
  try {
    const body = req.body || {};
    // Bots get the same success response, but nothing is stored or emailed.
    if (looksAutomated(body)) {
      return res.json({ ok: true, message: 'Your message has been received.', email_confirmation: false });
    }
    const human = captcha.verifySolution(body.altcha);
    if (!human.ok) {
      if (human.reason === 'unconfigured') return res.status(503).json({ error: CAPTCHA_UNAVAILABLE, code: 'CAPTCHA_UNAVAILABLE' });
      return res.status(400).json({ error: human.reason === 'expired' || human.reason === 'replayed' ? 'The spam check expired. Please verify again and resend.' : 'Please complete the spam check before sending.', field: 'altcha', code: 'CAPTCHA_FAILED' });
    }
    const checked = validateContact(body);
    if (checked.error) return bad(res, checked.field, checked.error);
    const v = checked.value;
    const stored = composeMessage(v);

    await ensureTable();
    const result = await pool.query(
      'INSERT INTO contact_messages (name, email, subject, message, source, user_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at',
      [v.name, v.email, v.subject || null, stored, v.source, req.user ? req.user.id : null]
    );

    const row = result.rows[0];
    const msgObj = { id: row.id, name: v.name, email: v.email, subject: v.subject || '', message: stored, source: v.source };

    Promise.all([forwardContactToAdmin(msgObj), sendUserAck(msgObj)]).catch(() => {});

    res.json({
      ok: true,
      id: row.id,
      reference: 'SL-' + String(row.id).replace(/-/g, '').slice(0, 8).toUpperCase(),
      message: 'Your message has been received.',
      email_confirmation: mailer.isReady(),
    });
  } catch (err) {
    console.error('[contact/POST]', err);
    res.status(500).json({ error: 'Failed to send message. Please email ' + mailer.SUPPORT_EMAIL + ' directly.' });
  }
});

router.get('/', async (req, res) => {
  const secret = req.headers['x-admin-secret'] || req.query.secret;
  if (!process.env.ADMIN_SECRET || secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const limit = Math.min(200, parseInt(req.query.limit) || 50);
    const status = req.query.status || null;
    const params = [limit];
    const where = status ? 'WHERE status = $2' : '';
    if (status) params.push(status);

    const result = await pool.query(
      'SELECT id, name, email, subject, LEFT(message, 200) as preview, source, status, created_at FROM contact_messages ' + where + ' ORDER BY created_at DESC LIMIT $1',
      params
    );
    const count = await pool.query('SELECT COUNT(*) as total FROM contact_messages' + (status ? ' WHERE status=$1' : ''), status ? [status] : []);
    res.json({ messages: result.rows, total: parseInt(count.rows[0].total) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id', async (req, res) => {
  const secret = req.headers['x-admin-secret'] || req.query.secret;
  if (!process.env.ADMIN_SECRET || secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const { status } = req.body || {};
    if (!['new', 'read', 'resolved'].includes(status)) {
      return res.status(400).json({ error: 'status must be new|read|resolved' });
    }
    await pool.query('UPDATE contact_messages SET status=$1 WHERE id=$2', [status, req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.validateContact = validateContact;
module.exports.looksAutomated = looksAutomated;
module.exports.composeMessage = composeMessage;
module.exports.TOPICS = TOPICS;
