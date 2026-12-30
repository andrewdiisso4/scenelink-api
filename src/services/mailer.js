'use strict';

/**
 * SceneLink centralized mailer (Phase 5D-C1)
 *
 * Replaces ad-hoc Gmail/SendGrid setups in auth.js, contact.js, newsletter.js
 * with a single GoDaddy-compatible nodemailer transport.
 *
 * Configuration via env (NEVER hardcode):
 *   EMAIL_PROVIDER       godaddy | godaddy-m365 | smtp | disabled (default: smtp)
 *   SMTP_HOST            smtpout.secureserver.net | smtp.office365.com | etc.
 *   SMTP_PORT            465 | 587
 *   SMTP_SECURE          true (port 465) | false (port 587 STARTTLS)
 *   SMTP_USER            info@scenelink.app
 *   SMTP_PASS            (Render env only, never committed)
 *   FROM_EMAIL           info@scenelink.app
 *   FROM_NAME            SceneLink
 *   SUPPORT_EMAIL        info@scenelink.app
 *   CONTACT_FORWARD_TO   info@scenelink.app
 *   APP_BASE_URL         https://scenelink.app
 *
 * EMAIL_PROVIDER=godaddy preset (Professional Email / Titan via GoDaddy):
 *   SMTP_HOST=smtpout.secureserver.net SMTP_PORT=465 SMTP_SECURE=true
 *
 * EMAIL_PROVIDER=godaddy-m365 preset (Microsoft 365 from GoDaddy):
 *   SMTP_HOST=smtp.office365.com SMTP_PORT=587 SMTP_SECURE=false (STARTTLS)
 *   Requires "SMTP Authentication" enabled in GoDaddy Email & Office dashboard.
 */

let nodemailer;
try { nodemailer = require('nodemailer'); }
catch (e) { console.warn('[mailer] nodemailer not installed:', e.message); }

const APP_BASE_URL = process.env.APP_BASE_URL || 'https://scenelink.app';
const FROM_EMAIL   = process.env.FROM_EMAIL   || process.env.SMTP_FROM || process.env.SMTP_USER || 'info@scenelink.app';
const FROM_NAME    = process.env.FROM_NAME    || 'SceneLink';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'info@scenelink.app';
const CONTACT_FORWARD_TO = process.env.CONTACT_FORWARD_TO || SUPPORT_EMAIL;

// One mailbox, no display-name or header folding. Read at send time so
// FROM_EMAIL / SMTP_FROM / REPLY_TO_EMAIL stay the operator's settings.
function mailbox(value) {
  const address = String(value || '').trim();
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address) || /[^\x21-\x7e]/.test(address)) return '';
  return address;
}
function headerName(value) {
  const name = String(value || 'SceneLink').replace(/[\r\n<>"]/g, '').trim().slice(0, 80);
  return name || 'SceneLink';
}
function fromAddress() {
  return mailbox(process.env.FROM_EMAIL) || mailbox(process.env.SMTP_FROM) || mailbox(process.env.SMTP_USER) || 'info@scenelink.app';
}
function replyAddress() {
  return mailbox(process.env.REPLY_TO_EMAIL) || mailbox(process.env.SUPPORT_EMAIL) || SUPPORT_EMAIL;
}

// ── Transport selection (preset-aware) ──────────────────────────────────────
function buildTransportOptions() {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();

  // Apply provider presets (allow individual SMTP_* env vars to override).
  if (provider === 'godaddy') {
    return {
      host: process.env.SMTP_HOST || 'smtpout.secureserver.net',
      port: parseInt(process.env.SMTP_PORT || '465', 10),
      secure: process.env.SMTP_SECURE != null ? process.env.SMTP_SECURE === 'true' : true,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    };
  }
  if (provider === 'godaddy-m365' || provider === 'office365' || provider === 'm365') {
    return {
      host: process.env.SMTP_HOST || 'smtp.office365.com',
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true', // STARTTLS, leave secure=false
      requireTLS: true,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      tls: { ciphers: 'TLSv1.2' },
    };
  }
  if (provider === 'disabled') return null;

  // Generic SMTP (works for any vendor; defaults port 587 STARTTLS).
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return null;
  }
  return {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  };
}

const signupResend = require('./resend-signup').create();
let transport = null;
let transportReady = false;
let transportError = null;

// ── In-process mailer concurrency cap (Phase 5G) ──────────────────────────
// Microsoft 365 enforces a ~3-concurrent-connections cap per authenticated
// SMTP user (`432 4.3.2 Concurrent connections limit exceeded`). To stay
// safely under that limit we serialise outbound sends through a tiny
// async semaphore with a configurable concurrency cap (default: 2).
//
// All callers go through `sendMail()` which acquires before transport
// activity and releases in a `finally`. The cap NEVER blocks the HTTP
// request thread because routes already invoke the mailer from
// `setImmediate` / `await` continuations in the background.
//
// Override via env: MAILER_MAX_CONCURRENCY (integer, default "2").
const MAILER_MAX_CONCURRENCY = (() => {
  const n = parseInt(process.env.MAILER_MAX_CONCURRENCY || '2', 10);
  return Number.isFinite(n) && n >= 1 && n <= 10 ? n : 2;
})();

let _inflight = 0;
const _waiters = []; // FIFO queue of resolve()s

function _acquireSlot() {
  if (_inflight < MAILER_MAX_CONCURRENCY) {
    _inflight++;
    return Promise.resolve();
  }
  return new Promise((resolve) => _waiters.push(resolve));
}

function _releaseSlot() {
  if (_waiters.length > 0) {
    const next = _waiters.shift();
    // _inflight stays the same — we hand the slot directly to the next waiter
    next();
  } else {
    _inflight = Math.max(0, _inflight - 1);
  }
}

// Sleep helper for retry backoff.
function _sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Detect M365 "432 4.3.2 Concurrent connections limit exceeded" and similar
// transient SMTP errors that benefit from a short backoff + retry.
function _isTransientSmtp(err) {
  if (!err) return false;
  const msg = String(err.message || err.response || '').toLowerCase();
  if (err.responseCode === 432) return true;
  if (/4\.3\.2.*concurrent connections/i.test(err.response || '')) return true;
  if (msg.includes('concurrent connections limit')) return true;
  if (msg.includes('too many concurrent')) return true;
  // 421 4.7.x (server busy / try again) is also transient
  if (err.responseCode === 421) return true;
  return false;
}

function warnIfUnconfigured() {
  // Production sends through SMTP. The optional Resend switch already exists;
  // when it is selected but not ready it replaces SMTP for welcome only.
  if (process.env.SIGNUP_MAIL_TRANSPORT === 'resend' && !signupResend.ready('signup-welcome')) {
    console.warn('[mailer] SIGNUP_MAIL_TRANSPORT=resend is set, but that optional transport is not ready. Welcome mail will not use SMTP until SIGNUP_MAIL_TRANSPORT is removed. Signup still succeeds.');
  }
  if (!transportReady) {
    console.warn('[mailer] SMTP is not configured — welcome, verification, and password reset emails are skipped and signup still succeeds. Set EMAIL_PROVIDER, SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS.');
  }
}

function initTransport() {
  if (!nodemailer) {
    console.warn('[mailer] nodemailer is not installed. Email will be skipped and signup will still succeed.');
    warnIfUnconfigured();
    return;
  }
  const opts = buildTransportOptions();
  if (!opts || !opts.auth || !opts.auth.user || !opts.auth.pass) {
    warnIfUnconfigured();
    return;
  }
  try {
    transport = nodemailer.createTransport(opts);
    transportReady = true;
    // NEVER log SMTP_PASS. Log host/port/user only.
    console.log(`[mailer] ready — provider=${process.env.EMAIL_PROVIDER || 'smtp'} host=${opts.host} port=${opts.port} secure=${opts.secure} user=${opts.auth.user} maxConcurrency=${MAILER_MAX_CONCURRENCY}`);
    if (Number(opts.port) === 25) {
      console.warn('[mailer] SMTP port 25 is blocked on every Render service. Use port 587 or 465.');
    }
    startupSmtpAuthCheck(opts);
  } catch (e) {
    transportError = e.message;
    console.error('[mailer] init failed:', e.message);
  }
  warnIfUnconfigured();
}
initTransport();

// One login-only SMTP check at startup (EHLO + AUTH, no message, no recipient).
// Asynchronous and non-blocking: a failure only logs and never stops the server.
function startupSmtpAuthCheck(opts) {
  if (!transport || typeof transport.verify !== 'function') return;
  const where = `host=${opts.host} port=${opts.port}`;
  Promise.resolve()
    .then(() => transport.verify())
    .then(() => console.log(`[mailer] smtp-auth ok ${where}`))
    .catch((e) => console.error(`[mailer] smtp-auth failed ${where} ${smtpErrorDetails(e)}`));
}

// SMTP diagnostics for logs: error code, server reply code and command, plus
// the first 200 chars of the server reply. Email addresses and SMTP_PASS are
// redacted, and recipients are never included.
function smtpErrorDetails(e) {
  const err = e || {};
  let response = String(err.response || err.message || '').replace(/\s+/g, ' ').trim();
  const pass = process.env.SMTP_PASS;
  if (pass) response = response.split(pass).join('[redacted]');
  response = response.replace(/[^\s<>@,"']+@[^\s<>@,"']+/g, '[redacted-email]').slice(0, 200);
  const field = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').slice(0, 60));
  return `code=${field(err.code)} responseCode=${field(err.responseCode)} command=${field(err.command)} response=${response}`;
}

// ── Public API ──────────────────────────────────────────────────────────────
function isReady() { return transportReady && !!transport; }

function isReadyFor(purpose) {
  if (signupResend.selects(purpose)) return signupResend.ready(purpose);
  return isReady();
}

async function verify() {
  if (!transport) return { ok: false, error: 'transport not initialized' };
  try { await transport.verify(); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Send an email. Never throws upstream — returns {ok, error}.
 * @param {object} opts
 *   @param {string|string[]} opts.to
 *   @param {string} opts.subject
 *   @param {string} [opts.html]
 *   @param {string} [opts.text]
 *   @param {string} [opts.replyTo]
 *   @param {string} [opts.from]            override from address (rarely needed)
 *   @param {string} [opts.fromName]        override display name
 *   @param {boolean} [opts.retry]          false disables transport retries
 *   @param {boolean} [opts.privateLog]     omit recipients, subjects and provider errors from send logs
 */
async function sendMail(opts) {
  if (signupResend.selects(opts.purpose)) {
    if (!signupResend.ready(opts.purpose)) return { ok: false, skipped: true, reason: 'mailer-not-ready' };
    await _acquireSlot();
    try { return await signupResend.send(opts); }
    finally { _releaseSlot(); }
  }
  if (!isReady()) {
    return { ok: false, skipped: true, reason: 'mailer-not-ready' };
  }
  const fromEmail = mailbox(opts.from) || fromAddress();
  const fromName  = headerName(opts.fromName || FROM_NAME);

  // Acquire concurrency slot (Phase 5G — caps M365 outbound parallelism).
  await _acquireSlot();

  // Up to 2 retries on transient 432 4.3.2 / 421 errors with exponential backoff.
  const maxAttempts = opts.retry === false ? 1 : 3;
  let lastErr = null;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const info = await transport.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: opts.to,
          subject: opts.subject,
          html: opts.html,
          text: opts.text || stripHtml(opts.html || ''),
          replyTo: mailbox(opts.replyTo) || replyAddress(),
        });
        if (Array.isArray(info.accepted) && info.accepted.length === 0) {
          if (opts.privateLog) console.error('[mailer] transactional-email-not-accepted');
          return { ok: false, error: 'SMTP did not accept recipient', attempts: attempt };
        }
        // Don't log full message id stack; just confirm.
        if (opts.privateLog) console.log('[mailer] transactional-email-accepted');
        else console.log(`[mailer] sent → ${Array.isArray(opts.to) ? opts.to.join(',') : opts.to} subject="${opts.subject}"${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
        return { ok: true, messageId: info.messageId, attempts: attempt };
      } catch (e) {
        lastErr = e;
        if (attempt < maxAttempts && _isTransientSmtp(e)) {
          // Backoff: 250ms, 750ms, 2.25s ...  (250 * 3^(attempt-1))
          const backoffMs = 250 * Math.pow(3, attempt - 1);
          if (opts.privateLog) console.warn('[mailer] transactional-email-retry');
          else console.warn(`[mailer] transient SMTP error (attempt ${attempt}/${maxAttempts}) — retry in ${backoffMs}ms: ${e.message}`);
          await _sleep(backoffMs);
          continue;
        }
        // Non-transient or out of attempts.
        if (opts.privateLog) console.error(`[mailer] transactional-email-outcome-unknown ${smtpErrorDetails(e)}`);
        else console.error(`[mailer] send failed → ${opts.to}: ${e.message}`);
        return { ok: false, error: e.message, attempts: attempt };
      }
    }
    // Should never reach here, but be defensive.
    return { ok: false, error: lastErr ? lastErr.message : 'unknown', attempts: maxAttempts };
  } finally {
    _releaseSlot();
  }
}

function stripHtml(s) {
  return String(s || '').replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

// ── Branded layout used by all SceneLink emails ─────────────────────────────
function brandedLayout({ title, bodyHtml, ctaUrl, ctaLabel }) {
  const cta = ctaUrl
    ? `<div style="text-align:center;margin:32px 0">
         <a href="${escapeHtml(ctaUrl)}" style="background:#D4AF37;color:#000;text-decoration:none;padding:14px 32px;border-radius:8px;font-weight:700;font-size:15px;display:inline-block">${escapeHtml(ctaLabel || 'Open SceneLink')} →</a>
       </div>
       <p style="color:#888;font-size:12px;line-height:1.6;word-break:break-all">${escapeHtml(ctaUrl)}</p>` : '';
  return `<div style="font-family:Inter,Helvetica,Arial,sans-serif;background:#000;padding:24px 0">
    <div style="max-width:560px;margin:0 auto;padding:32px 28px;background:#0d0d0d;color:#fff;border-radius:14px;border:1px solid #1a1a1a">
      <div style="text-align:center;margin-bottom:24px">
        <span style="font-size:24px;font-weight:700;color:#D4AF37;letter-spacing:0.5px">SceneLink</span>
        <div style="color:#888;font-size:11px;letter-spacing:1px;text-transform:uppercase;margin-top:2px">Eat · Drink · Discover</div>
      </div>
      ${title ? `<h2 style="color:#fff;font-size:22px;margin:0 0 12px;font-weight:700">${title}</h2>` : ''}
      <div style="color:#ccc;font-size:15px;line-height:1.7">${bodyHtml}</div>
      ${cta}
      <hr style="border:0;border-top:1px solid #1a1a1a;margin:28px 0 20px"/>
      <div style="color:#666;font-size:11px;text-align:center;line-height:1.7">
        <a href="${APP_BASE_URL}/privacy.html" style="color:#888;text-decoration:none;margin:0 8px">Privacy</a>·
        <a href="${APP_BASE_URL}/terms.html" style="color:#888;text-decoration:none;margin:0 8px">Terms</a>·
        <a href="${APP_BASE_URL}/contact.html" style="color:#888;text-decoration:none;margin:0 8px">Contact</a>
        <div style="margin-top:8px">SceneLink · Boston, MA · <a href="mailto:${SUPPORT_EMAIL}" style="color:#888;text-decoration:none">${SUPPORT_EMAIL}</a></div>
      </div>
    </div>
  </div>`;
}

// ── Templates ───────────────────────────────────────────────────────────────
function welcomeEmail(user = {}) {
  // Unverified signup fields must not become attacker-supplied email content.
  const name = user.email_verified === true ? String(user.display_name || '').trim().slice(0, 80) : '';
  const greeting = name ? `Welcome, ${name}.` : 'Welcome to SceneLink.';
  const verification = user.email_verified === true
    ? '' : 'To post, connect with friends and send messages, sign in and verify your email first. Use the verification option in your account to request a separate confirmation link.';
  const origin = new URL(APP_BASE_URL);
  if (origin.username || origin.password || (origin.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && origin.protocol === 'http:' && ['127.0.0.1','[::1]','localhost'].includes(origin.hostname)))) throw new Error('Welcome email origin is misconfigured');
  const homeUrl = new URL('/', origin).href;
  const exploreUrl = new URL('/explore.html', origin).href;
  const listsUrl = new URL('/my-lists', origin).href;
  const profileUrl = new URL('/profile', origin).href;
  const contactUrl = new URL('/contact.html', origin).href;
  const privacyUrl = new URL('/privacy.html', origin).href;
  const termsUrl = new URL('/terms.html', origin).href;
  const logoUrl = new URL('/images/brand/scenelink-full.png', origin).href;
  const introduction = 'Thanks for creating a SceneLink account. Discover Boston restaurants, bars, and nightlife. Confirm current details with each venue.';
  const conciergeCopy = 'Ask AI Concierge for venue ideas. Open it from the SceneLink app.';
  const listsCopy = 'Save venues to lists and plan nights with friends.';
  const profileCopy = 'Add a name and bio, then choose how people can find and message you.';
  // Welcome has its own email-safe layout; other transactional templates and
  // the signup-only dispatcher retain their existing behavior.
  return {
    subject: 'Welcome to SceneLink',
    replyTo: replyAddress(),
    text: `${greeting}\n\n${introduction}\n\nOpen SceneLink: ${homeUrl}\nExplore Boston: ${exploreUrl}\n\n${conciergeCopy}\n${homeUrl}\n\n${listsCopy}\nMy Lists: ${listsUrl}\n\n${verification ? verification + '\n\n' : ''}Make SceneLink yours. ${profileCopy}\nComplete your profile: ${profileUrl}\n\nNeed a hand? Contact ${SUPPORT_EMAIL} or visit ${contactUrl}\n\nPrivacy: ${privacyUrl}\nTerms: ${termsUrl}\n\nSceneLink · Boston, MA\nYou are receiving this because a SceneLink account was created with your email address. If you did not create this account, you can ignore this email.\nAccount preferences: ${profileUrl}`,
    html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>Welcome to SceneLink</title></head>
<body style="margin:0;padding:0;width:100%;background-color:#f4f1e8;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">Discover Boston venues, ask AI Concierge for ideas, and save lists.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f1e8" style="width:100%;border-collapse:collapse">
    <tr><td align="center" style="padding:24px 12px">
      <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#1a1d1e" style="width:100%;max-width:600px;border-collapse:separate;border-spacing:0;border:1px solid #42484a;border-radius:16px;color:#f5f2e8">
        <tr><td align="center" style="padding:16px 28px 0">
          <a href="${escapeHtml(exploreUrl)}" style="color:#e3bc54;text-decoration:none"><img src="${escapeHtml(logoUrl)}" width="184" height="184" alt="SceneLink — Eat. Drink. Discover." style="display:block;width:184px;max-width:100%;height:auto;border:0;color:#e3bc54;font-family:Arial,Helvetica,sans-serif;font-size:22px;font-weight:bold"></a>
        </td></tr>
        <tr><td style="padding:0 28px 28px;overflow-wrap:break-word;word-break:break-word">
          <h1 style="margin:0 0 16px;color:#f5f2e8;font-family:Arial,Helvetica,sans-serif;font-size:32px;font-weight:700;line-height:1.2">${escapeHtml(greeting)}</h1>
          <p style="margin:0;color:#c4c9cc;font-size:16px;line-height:26px">${introduction}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:26px 0 0">
            <tr><td align="center" bgcolor="#e3bc54" style="border-radius:9px;mso-padding-alt:15px 24px"><a href="${escapeHtml(exploreUrl)}" style="display:inline-block;padding:15px 24px;border:1px solid #e3bc54;border-radius:9px;color:#18150d;font-size:16px;font-weight:bold;line-height:20px;text-align:center;text-decoration:none;mso-padding-alt:0">Explore Boston</a></td></tr>
          </table>
        </td></tr>
        <tr><td style="padding:0 28px 8px">
          <h2 style="margin:0 0 8px;color:#f5f2e8;font-size:20px;line-height:27px">AI Concierge</h2>
          <p style="margin:0 0 12px;color:#c4c9cc;font-size:15px;line-height:24px">${conciergeCopy}</p>
          <a href="${escapeHtml(homeUrl)}" style="display:inline-block;padding:8px 0;color:#e3bc54;font-size:15px;font-weight:bold;line-height:24px;text-decoration:underline">Open SceneLink</a>
        </td></tr>
        <tr><td style="padding:0 28px 28px">
          <h2 style="margin:0 0 8px;color:#f5f2e8;font-size:20px;line-height:27px">Lists</h2>
          <p style="margin:0 0 12px;color:#c4c9cc;font-size:15px;line-height:24px">${listsCopy}</p>
          <a href="${escapeHtml(listsUrl)}" style="display:inline-block;padding:8px 0;color:#e3bc54;font-size:15px;font-weight:bold;line-height:24px;text-decoration:underline">My Lists</a>
        </td></tr>
        ${verification ? `<tr><td style="padding:0 28px 26px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#252a2c" style="width:100%;border-collapse:separate;border-left:3px solid #e3bc54;border-radius:0 8px 8px 0">
            <tr><td style="padding:18px 20px"><h2 style="margin:0 0 8px;color:#f5f2e8;font-size:17px;line-height:24px">Before you connect</h2><p style="margin:0;color:#c4c9cc;font-size:14px;line-height:23px">${escapeHtml(verification)}</p></td></tr>
          </table>
        </td></tr>` : ''}
        <tr><td style="padding:0 28px 28px">
          <h2 style="margin:0 0 8px;color:#f5f2e8;font-size:20px;line-height:27px">Make SceneLink yours</h2>
          <p style="margin:0 0 12px;color:#c4c9cc;font-size:15px;line-height:24px">${profileCopy}</p>
          <a href="${escapeHtml(profileUrl)}" style="display:inline-block;padding:8px 0;color:#e3bc54;font-size:15px;font-weight:bold;line-height:24px;text-decoration:underline">Complete your profile</a>
        </td></tr>
        <tr><td style="padding:24px 28px;border-top:1px solid #42484a">
          <p style="margin:0 0 8px;color:#f5f2e8;font-size:16px;font-weight:bold;line-height:24px">Need a hand?</p>
          <p style="margin:0;color:#c4c9cc;font-size:14px;line-height:23px">Visit <a href="${escapeHtml(contactUrl)}" style="color:#e3bc54;text-decoration:underline">SceneLink support</a> or reply to this email. We are here to help.</p>
          <p style="margin:8px 0 0;font-size:14px;line-height:23px;overflow-wrap:break-word"><a href="mailto:${escapeHtml(SUPPORT_EMAIL)}" style="color:#e3bc54;text-decoration:underline">${escapeHtml(SUPPORT_EMAIL)}</a></p>
        </td></tr>
        <tr><td style="padding:0 28px 28px;color:#b9c1ca;font-size:12px;line-height:20px">
          <p style="margin:0 0 12px"><a href="${escapeHtml(privacyUrl)}" style="color:#c4c9cc;text-decoration:underline">Privacy</a><span aria-hidden="true"> &nbsp;·&nbsp; </span><a href="${escapeHtml(termsUrl)}" style="color:#c4c9cc;text-decoration:underline">Terms</a></p>
          <p style="margin:0 0 8px">SceneLink · Boston, MA</p>
          <p style="margin:0">You are receiving this because a SceneLink account was created with your email address. If you did not create this account, you can ignore this email.</p>
          <p style="margin:8px 0 0"><a href="${escapeHtml(profileUrl)}" style="color:#c4c9cc;text-decoration:underline">Account preferences</a></p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`,
  };
}

function newsletterConfirmEmail(token) {
  const origin = new URL(APP_BASE_URL);
  if (origin.username || origin.password || (origin.protocol !== 'https:' &&
      !(process.env.NODE_ENV !== 'production' && origin.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(origin.hostname))))
    throw new Error('Newsletter origin is misconfigured');
  const url = mode => {
    const link = new URL('/newsletter-email.html',origin);
    link.hash = new URLSearchParams({mode,token}).toString();
    return link.href;
  };
  const confirmUrl = url('confirm');
  const unsubscribeUrl = url('unsubscribe');
  return {
    subject:'Confirm your SceneLink newsletter signup',
    text:`Confirm within 24 hours: ${confirmUrl}

If you did not request this, ignore this email or cancel here: ${unsubscribeUrl}`,
    html:newsletterConfirmationLayout({ origin, confirmUrl, unsubscribeUrl }),
  };
}

// Inline styles and a font-color fallback keep Outlook from using its default
// blue on the dark background. The email does not depend on a stylesheet.
function newsletterConfirmationLayout({ origin, confirmUrl, unsubscribeUrl }) {
  const publicLink = (path, label) =>
    `<a href="${escapeHtml(new URL(path,origin).href)}" style="color:#F7D786;text-decoration:underline"><font color="#F7D786">${label}</font></a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Confirm your SceneLink newsletter signup</title></head>
<body style="margin:0;padding:0;background-color:#0B0B10">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#0B0B10" style="background-color:#0B0B10;font-family:Arial,Helvetica,sans-serif">
<tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="560" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#15151C" style="max-width:560px;background-color:#15151C;border:1px solid #34333E;border-radius:16px;text-align:left">
<tr><td style="padding:28px 24px 24px">
  <p style="margin:0 0 4px;color:#F7D786;font-size:23px;font-weight:700;line-height:1.2">SceneLink</p>
  <p style="margin:0 0 24px;color:#C9C6CF;font-size:12px;letter-spacing:1.1px;line-height:1.5">BOSTON NIGHTLIFE &amp; DINING</p>
  <h1 style="margin:0 0 12px;color:#FAF9FC;font-size:26px;font-weight:700;line-height:1.25">Confirm your newsletter signup</h1>
  <p style="margin:0 0 22px;color:#ECEAF0;font-size:16px;line-height:1.6">Get Boston venue picks and SceneLink updates. Your confirmation link expires in 24 hours.</p>
  <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr>
    <td bgcolor="#F7D786" style="background-color:#F7D786;border-radius:8px">
      <a href="${escapeHtml(confirmUrl)}" style="display:inline-block;border:1px solid #F7D786;padding:13px 18px;border-radius:8px;color:#21170B;text-decoration:none;font-size:16px;font-weight:700;line-height:1.2"><font color="#21170B">Confirm newsletter signup</font></a>
    </td>
  </tr></table>
  <p style="margin:0;color:#D7D4DE;font-size:15px;line-height:1.6">Didn’t request this? You can ignore this email or <a href="${escapeHtml(unsubscribeUrl)}" style="color:#F7D786;text-decoration:underline;font-weight:700"><font color="#F7D786">cancel this signup or unsubscribe</font></a>.</p>
</td></tr>
<tr><td style="padding:16px 24px 20px;border-top:1px solid #34333E;color:#C9C6CF;font-size:13px;line-height:1.8">
  ${publicLink('/privacy.html','Privacy')} &nbsp;·&nbsp; ${publicLink('/terms.html','Terms')} &nbsp;·&nbsp; ${publicLink('/contact.html','Contact')}
  <br>SceneLink · Boston, MA
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

function contactNotifyAdminEmail({ name, email, message, subject }) {
  const safeName = escapeHtml(name || 'Anonymous');
  const safeEmail = escapeHtml(email || '');
  const safeSubject = escapeHtml(subject || 'New contact form submission');
  const safeMessage = escapeHtml(message || '').replace(/\n/g, '<br>');
  return {
    subject: `[Contact] ${safeSubject}`,
    html: brandedLayout({
      title: 'New contact form submission',
      bodyHtml: `
        <table style="width:100%;color:#ccc;font-size:14px;border-collapse:collapse">
          <tr><td style="padding:6px 0;color:#888;width:90px">From</td><td><strong style="color:#fff">${safeName}</strong></td></tr>
          <tr><td style="padding:6px 0;color:#888">Email</td><td><a href="mailto:${safeEmail}" style="color:#D4AF37;text-decoration:none">${safeEmail}</a></td></tr>
          <tr><td style="padding:6px 0;color:#888;vertical-align:top">Subject</td><td>${safeSubject}</td></tr>
        </table>
        <hr style="border:0;border-top:1px solid #1a1a1a;margin:18px 0"/>
        <div style="color:#fff;font-size:14px;line-height:1.7;white-space:pre-wrap">${safeMessage}</div>`,
    }),
  };
}

function contactAckEmail({ name }) {
  const safeName = escapeHtml(name || 'friend');
  return {
    subject: "We got your message — SceneLink",
    html: brandedLayout({
      title: `Thanks, ${safeName}.`,
      bodyHtml: `
        <p>Your message landed in our inbox at <a href="mailto:${SUPPORT_EMAIL}" style="color:#D4AF37">${SUPPORT_EMAIL}</a>. A real human on the SceneLink team will get back to you shortly — usually within 1–2 business days.</p>
        <p style="color:#888;font-size:13px">In the meantime, you can keep exploring Boston's best at <a href="${APP_BASE_URL}" style="color:#D4AF37">scenelink.app</a>.</p>`,
    }),
  };
}

function passwordResetEmail({ name, resetUrl }) {
  const safeName = escapeHtml(name || 'friend');
  const plainName = String(name || 'friend').replace(/[\r\n]/g, ' ').slice(0, 80);
  const url = String(resetUrl || '');
  return {
    subject: 'Reset your SceneLink password',
    replyTo: replyAddress(),
    text: `Hi ${plainName},\n\nA password reset was requested for your SceneLink account. This link expires in 1 hour:\n${url}\n\nIf you did not request this, you can ignore this email.\n`,
    html: brandedLayout({
      title: 'Reset your password',
      bodyHtml: `
        <p>Hi ${safeName}, you (or someone) requested a password reset for your SceneLink account.</p>
        <p>Use the link below to set a new password. The link expires in 1 hour.</p>
        <p style="color:#666;font-size:12px;margin-top:18px">If you didn't request this, you can safely ignore this email.</p>`,
      ctaUrl: url,
      ctaLabel: 'Reset password',
    }),
  };
}

function verificationEmail({ verifyUrl }) {
  const url = String(verifyUrl || '');
  return {
    subject: 'Verify your SceneLink email',
    replyTo: replyAddress(),
    // The verify URL stays the first link. The account-verification gate reads it from the text part.
    text: `Confirm your email to participate on SceneLink. This link expires in 24 hours: ${url}\nIf you did not request this, ignore this email.`,
    html: brandedLayout({
      title: 'Verify your email',
      bodyHtml: `<p>Confirm your email to participate on SceneLink. This link expires in 24 hours.</p><p style="color:#666;font-size:12px;margin-top:18px">If you did not request this, you can ignore this email.</p>`,
      ctaUrl: url,
      ctaLabel: 'Verify email',
    }),
  };
}

function businessClaimReceivedEmail({ ownerName, venueName }) {
  const safeOwner = escapeHtml(ownerName || 'there');
  const safeVenue = escapeHtml(venueName || 'your venue');
  const base = process.env.APP_BASE_URL || APP_BASE_URL;
  return {
    subject: `We received your SceneLink claim for ${String(venueName || 'your venue').slice(0, 120)}`,
    replyTo: replyAddress(),
    text: `Hi ${ownerName || 'there'},\n\nWe received your ownership claim for ${venueName || 'your venue'} on SceneLink and will review it shortly. Once approved, you'll receive an email with your sign-in link to manage your listing, photos, promotions, and events.\n\n— The SceneLink Team`,
    html: brandedLayout({
      title: 'Claim received',
      bodyHtml: `
        <p>Hi ${safeOwner},</p>
        <p>We received your ownership claim for <strong>${safeVenue}</strong> on SceneLink and will review it shortly.</p>
        <p>Once approved, we'll email you a direct link to sign in and manage your listing details, photos, specials, and venue events.</p>
        <p style="color:#666;font-size:12px;margin-top:18px">Questions? Reply to this email or reach us at ${escapeHtml(SUPPORT_EMAIL)}.</p>`,
      ctaUrl: `${base}/business`,
      ctaLabel: 'View SceneLink for Business',
    }),
  };
}

function businessClaimNotifyAdminEmail({ ownerName, ownerRole, venueName, matchedVenueName, email, phone, website, verificationNote, claimId }) {
  const base = process.env.APP_BASE_URL || APP_BASE_URL;
  const rows = [
    ['Applicant', ownerName || '—'],
    ['Role / Title', ownerRole || '—'],
    ['Email', email || '—'],
    ['Submitted Venue', venueName || '—'],
    ['Matched Listing', matchedVenueName || 'Not yet matched'],
    ['Phone', phone || '—'],
    ['Website', website || '—'],
    ['Verification Note', verificationNote || '—'],
    ['Claim ID', claimId || '—'],
  ];
  const tableHtml = '<table style="width:100%;border-collapse:collapse;margin:16px 0">' +
    rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#888;font-size:13px;vertical-align:top;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 0;color:#f5f5f5;font-size:13px">${escapeHtml(v)}</td></tr>`).join('') +
    '</table>';
  const textLines = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
  return {
    subject: `[SceneLink Claim] ${String(venueName || 'Venue').slice(0, 100)} — ${String(ownerName || email || '').slice(0, 80)}`,
    replyTo: email || replyAddress(),
    text: `A new venue ownership claim was submitted on SceneLink:\n\n${textLines}\n\nReview claims: ${base}/admin`,
    html: brandedLayout({
      title: 'New venue claim to review',
      bodyHtml: `<p>A new venue ownership claim is waiting in the SceneLink Admin queue.</p>${tableHtml}`,
      ctaUrl: `${base}/admin`,
      ctaLabel: 'Review in Admin',
    }),
  };
}

function businessClaimApprovedEmail({ ownerName, venueName, loginUrl }) {
  const safeOwner = escapeHtml(ownerName || 'there');
  const safeVenue = escapeHtml(venueName || 'your venue');
  const url = String(loginUrl || `${process.env.APP_BASE_URL || APP_BASE_URL}/business/login`);
  return {
    subject: `Your SceneLink claim for ${String(venueName || 'your venue').slice(0, 120)} is approved`,
    replyTo: replyAddress(),
    text: `Hi ${ownerName || 'there'},\n\nGreat news — your ownership claim for ${venueName || 'your venue'} on SceneLink has been approved!\n\nSign in to your Business Dashboard to update your listing, upload photos, post specials, and publish events:\n${url}\n\n— The SceneLink Team`,
    html: brandedLayout({
      title: 'Your venue claim is approved',
      bodyHtml: `
        <p>Hi ${safeOwner},</p>
        <p>Your ownership claim for <strong>${safeVenue}</strong> has been approved.</p>
        <p>Sign in to your Business Dashboard to update hours and details, showcase owner photos, post specials, and create events that appear on the SceneLink map.</p>`,
      ctaUrl: url,
      ctaLabel: 'Sign in to Business Dashboard',
    }),
  };
}

function businessClaimRejectedEmail({ ownerName, venueName, reason }) {
  const safeOwner = escapeHtml(ownerName || 'there');
  const safeVenue = escapeHtml(venueName || 'your venue');
  const safeReason = escapeHtml(reason || 'We were unable to verify ownership with the details provided.');
  return {
    subject: `Update on your SceneLink claim for ${String(venueName || 'your venue').slice(0, 120)}`,
    replyTo: replyAddress(),
    text: `Hi ${ownerName || 'there'},\n\nThank you for submitting a claim for ${venueName || 'your venue'} on SceneLink. We weren't able to approve this request right now.\n\nReason: ${reason || 'We were unable to verify ownership with the details provided.'}\n\nIf you believe this was a mistake or can share additional verification details, please reply to this email or write to ${SUPPORT_EMAIL}.\n\n— The SceneLink Team`,
    html: brandedLayout({
      title: 'Update on your venue claim',
      bodyHtml: `
        <p>Hi ${safeOwner},</p>
        <p>Thank you for submitting an ownership claim for <strong>${safeVenue}</strong> on SceneLink. We weren't able to approve this request right now.</p>
        <p style="background:rgba(255,255,255,0.05);border-left:3px solid #D4AF37;padding:12px 14px;border-radius:6px;margin:16px 0"><strong>Reviewer note:</strong> ${safeReason}</p>
        <p>If you'd like to share additional verification details, just reply to this email or contact us at ${escapeHtml(SUPPORT_EMAIL)}.</p>`,
    }),
  };
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

module.exports = {
  isReady, isReadyFor, verify, sendMail,
  welcomeNotBefore: signupResend.welcomeNotBefore,
  // templates
  welcomeEmail, newsletterConfirmEmail,
  contactNotifyAdminEmail, contactAckEmail, passwordResetEmail, verificationEmail,
  businessClaimReceivedEmail, businessClaimNotifyAdminEmail, businessClaimApprovedEmail, businessClaimRejectedEmail,
  // constants
  APP_BASE_URL, FROM_EMAIL, FROM_NAME, SUPPORT_EMAIL, CONTACT_FORWARD_TO,
  // Phase 5G — observability for the in-process queue (no PII, no creds).
  queueStats: () => ({
    inflight: _inflight,
    waiting: _waiters.length,
    maxConcurrency: MAILER_MAX_CONCURRENCY,
  }),
};
