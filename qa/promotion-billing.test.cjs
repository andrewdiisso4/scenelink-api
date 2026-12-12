'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const billing = require('../src/services/promotion-billing');

test('promoted placement stays unpaid until Stripe is fully configured', () => {
  const status = billing.configured({});
  assert.equal(status.ready, false);
  assert.match(status.message, /STRIPE_SECRET_KEY/);
  assert.equal(status.provider, null);
});

test('checkout is refused without configuration and does not call Stripe', async () => {
  let called = false;
  await assert.rejects(() => billing.createCheckoutSession({
    fetchImpl: async () => { called = true; return {ok: true, json: async () => ({})}; },
    env: {}, venueId: '11111111-1111-4111-8111-111111111111', businessUserId: '22222222-2222-4222-8222-222222222222',
  }), error => error.status === 503);
  assert.equal(called, false);
});

test('a verified paid checkout can be recognized and a bad signature cannot', () => {
  const secret = 'whsec_test';
  const body = Buffer.from(JSON.stringify({id: 'evt_1', type: 'checkout.session.completed', data: {object: {
    mode: 'payment', payment_status: 'paid', metadata: {venue_id: '11111111-1111-4111-8111-111111111111', business_user_id: '22222222-2222-4222-8222-222222222222'},
  }}}));
  const timestamp = '1700000000';
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${body.toString('utf8')}`).digest('hex');
  assert.equal(billing.verifyStripeSignature(body, `t=${timestamp},v1=${signature}`, secret, 1700000000 * 1000), true);
  assert.equal(billing.verifyStripeSignature(body, `t=${timestamp},v1=${'0'.repeat(64)}`, secret, 1700000000 * 1000), false);
  const decision = billing.eventDecision(JSON.parse(body.toString('utf8')));
  assert.equal(decision.venueId, '11111111-1111-4111-8111-111111111111');
  assert.equal(billing.eventDecision({type: 'checkout.session.completed', data: {object: {payment_status: 'unpaid', mode: 'payment', metadata: {}}}}), null);
});

function paymentPool(step) {
  const sql = [];
  const client = {
    async query(text) {
      sql.push(text);
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK' || text.startsWith('SET LOCAL')) return {rows: []};
      if (text.includes('FROM business_users')) return {rows: [{ok: 1}]};
      if (text.startsWith('SELECT 1 FROM promotion_payment_events')) return {rows: []};
      if (text.startsWith('UPDATE venues')) {
        if (step === 'fail-update') throw new Error('transient featured write failed');
        if (step === 'miss-update') return {rows: []};
        return {rows: [{id: '11111111-1111-4111-8111-111111111111'}]};
      }
      if (text.startsWith('INSERT INTO promotion_payment_events')) {
        if (step === 'fail-update' || step === 'miss-update') throw new Error('event was consumed before the feature applied');
        return {rows: [{event_id: 'evt_1'}]};
      }
      return {rows: []};
    },
    release() {},
  };
  return {sql, async connect() { return client; }};
}

const decision = {
  eventId: 'evt_1',
  venueId: '11111111-1111-4111-8111-111111111111',
  ownerId: '22222222-2222-4222-8222-222222222222',
};

test('stripe applies the venue feature before the webhook event is consumed', async () => {
  const pool = paymentPool('ok');
  const result = await billing.fulfill(pool, decision);
  assert.deepEqual(result, {applied: true});
  const updateAt = pool.sql.findIndex(sql => sql.startsWith('UPDATE venues'));
  const insertAt = pool.sql.findIndex(sql => sql.startsWith('INSERT INTO promotion_payment_events'));
  assert(updateAt > 0 && insertAt > updateAt);
  assert.equal(pool.sql.at(-1), 'COMMIT');
});

test('a failed stripe feature update does not consume the webhook event', async () => {
  const pool = paymentPool('fail-update');
  await assert.rejects(() => billing.fulfill(pool, decision), /transient featured write failed/);
  assert(pool.sql.some(sql => sql.startsWith('UPDATE venues')));
  assert.equal(pool.sql.some(sql => sql.startsWith('INSERT INTO promotion_payment_events')), false);
  assert.equal(pool.sql.at(-1), 'ROLLBACK');
});

test('a stripe event is not consumed when the venue feature is not applied', async () => {
  const pool = paymentPool('miss-update');
  const result = await billing.fulfill(pool, decision);
  assert.deepEqual(result, {applied: false, reason: 'venue_not_updated'});
  assert.equal(pool.sql.some(sql => sql.startsWith('INSERT INTO promotion_payment_events')), false);
  assert.equal(pool.sql.at(-1), 'COMMIT');
});
