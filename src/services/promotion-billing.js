'use strict';

const crypto = require('crypto');
const H = require('../launch/shared');

function configured(env = process.env) {
  const secret = env.STRIPE_SECRET_KEY || '';
  const price = env.STRIPE_PROMOTED_PRICE_ID || '';
  const webhook = env.STRIPE_WEBHOOK_SECRET || '';
  const success = env.STRIPE_SUCCESS_URL || 'https://scenelink.app/business?promoted=return';
  const cancel = env.STRIPE_CANCEL_URL || 'https://scenelink.app/business?promoted=cancel';
  let successUrl = null, cancelUrl = null;
  try {
    const s = new URL(success), c = new URL(cancel);
    if (s.protocol === 'https:' && c.protocol === 'https:') { successUrl = s.href; cancelUrl = c.href; }
  } catch { /* leave null */ }
  const ready = Boolean(secret && price && webhook && successUrl && cancelUrl);
  return {
    ready,
    provider: ready ? 'stripe' : null,
    message: ready
      ? 'Promoted placement checkout can be started by a signed-in venue owner. A verified webhook marks the owned listing featured.'
      : 'Promoted placement billing is not configured. Set STRIPE_SECRET_KEY, STRIPE_PROMOTED_PRICE_ID, STRIPE_WEBHOOK_SECRET, and https STRIPE_SUCCESS_URL / STRIPE_CANCEL_URL. No charge is created until all of those are set.',
  };
}

function verifyStripeSignature(rawBody, header, secret, now = Date.now()) {
  if (!secret || typeof header !== 'string' || !Buffer.isBuffer(rawBody)) return false;
  const parts = Object.fromEntries(header.split(',').map(part => part.split('=').map(s => s.trim())).filter(pair => pair.length === 2));
  const timestamp = parts.t;
  const signature = parts.v1;
  if (!/^\d+$/.test(timestamp || '') || !/^[a-f0-9]{64}$/.test(signature || '')) return false;
  const age = Math.abs(now - (Number(timestamp) * 1000));
  if (age > 5 * 60 * 1000) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody.toString('utf8')}`).digest('hex');
  const left = Buffer.from(expected, 'utf8'), right = Buffer.from(signature, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function createCheckoutSession({fetchImpl = fetch, env = process.env, venueId, businessUserId}) {
  const config = configured(env);
  if (!config.ready) {
    const error = new Error(config.message);
    error.status = 503;
    throw error;
  }
  if (!/^[0-9a-f-]{36}$/i.test(venueId || '') || !/^[0-9a-f-]{36}$/i.test(businessUserId || '')) {
    const error = new Error('A venue and owner are required');
    error.status = 400;
    throw error;
  }
  const body = new URLSearchParams();
  body.set('mode', 'payment');
  body.set('line_items[0][price]', env.STRIPE_PROMOTED_PRICE_ID);
  body.set('line_items[0][quantity]', '1');
  body.set('success_url', env.STRIPE_SUCCESS_URL || 'https://scenelink.app/business?promoted=return');
  body.set('cancel_url', env.STRIPE_CANCEL_URL || 'https://scenelink.app/business?promoted=cancel');
  body.set('metadata[venue_id]', venueId);
  body.set('metadata[business_user_id]', businessUserId);
  body.set('client_reference_id', venueId);
  const response = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded'},
    body,
  });
  const payload = await response.json();
  if (!response.ok || typeof payload.url !== 'string' || !payload.url.startsWith('https://checkout.stripe.com/')) {
    const error = new Error('Stripe did not return a checkout session');
    error.status = 502;
    throw error;
  }
  return {url: payload.url, id: payload.id || null};
}

function eventDecision(event) {
  if (!event || event.type !== 'checkout.session.completed') return null;
  const session = event.data && event.data.object;
  if (!session || session.payment_status !== 'paid' || session.mode !== 'payment') return null;
  const venueId = session.metadata && session.metadata.venue_id;
  const ownerId = session.metadata && session.metadata.business_user_id;
  if (!/^[0-9a-f-]{36}$/i.test(venueId || '') || !/^[0-9a-f-]{36}$/i.test(ownerId || '')) return null;
  if (!/^[A-Za-z0-9_]{1,255}$/.test(event.id || '')) return null;
  return {eventId: event.id, venueId, ownerId};
}

async function applyPayment(db, decision) {
  const owned = await db.query(
    `SELECT 1 FROM business_users WHERE id=$1 AND venue_id=$2 AND status='active'`,
    [decision.ownerId, decision.venueId]
  );
  if (!owned.rows.length) return {applied: false, reason: 'owner_venue_mismatch'};
  const existing = await db.query(
    `SELECT 1 FROM promotion_payment_events WHERE event_id=$1`,
    [decision.eventId]
  );
  if (existing.rows.length) return {applied: false, reason: 'duplicate_event'};
  // Apply the feature before recording the event. A transient failure rolls
  // the insert back with the update, so Stripe can retry the same event id.
  const updated = await db.query(
    `UPDATE venues SET featured=true, updated_at=NOW() WHERE id=$1 AND is_claimed=true RETURNING id`,
    [decision.venueId]
  );
  if (!updated.rows.length) return {applied: false, reason: 'venue_not_updated'};
  const inserted = await db.query(
    `INSERT INTO promotion_payment_events(event_id, venue_id) VALUES ($1,$2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
    [decision.eventId, decision.venueId]
  );
  if (!inserted.rows.length) return {applied: false, reason: 'duplicate_event'};
  return {applied: true};
}

async function fulfill(pool, decision) {
  if (typeof pool.connect === 'function') return H.transaction(pool, db => applyPayment(db, decision));
  return applyPayment(pool, decision);
}

async function webhook(req, res, pool, env = process.env) {
  const config = configured(env);
  if (!config.ready) return res.status(503).json({error: config.message});
  const raw = Buffer.isBuffer(req.body) ? req.body : null;
  if (!verifyStripeSignature(raw, req.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET)) {
    return res.status(400).json({error: 'Invalid Stripe signature'});
  }
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({error: 'Invalid Stripe payload'}); }
  const decision = eventDecision(event);
  if (!decision) return res.json({received: true, applied: false});
  try {
    const result = await fulfill(pool, decision);
    return res.json({received: true, ...result});
  } catch (err) {
    console.error('[stripe-webhook]', err.message);
    return res.status(500).json({error: 'Payment event was not recorded'});
  }
}

module.exports = {configured, verifyStripeSignature, createCheckoutSession, eventDecision, fulfill, webhook};
