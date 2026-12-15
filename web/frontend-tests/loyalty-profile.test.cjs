'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../frontend');
const tick = () => new Promise(resolve => setTimeout(resolve, 30));
const empty = {
  source: 'loyalty_account',
  balance: 0,
  lifetime_points: 0,
  tier: { key: 'newcomer', display_name: 'Newcomer', rank: 1, min_lifetime: 0 },
  next_tier: { key: 'regular', display_name: 'Regular', min_lifetime: 250, points_remaining: 250 },
  progress: { current: 0, span: 250, ratio: 0 },
  caps: { daily: { limit: 120, used: 0, remaining: 120 }, weekly: { limit: 500, used: 0, remaining: 500 } },
  achievements: {
    earned: [],
    in_progress: [],
    locked: [{ key: 'first_checkin', title: 'First Check-In', description: 'Check in at one venue.', threshold: 1, progress: 0 }],
  },
  entries: [],
};

async function mount(t, loyalty) {
  const dom = new JSDOM('<!doctype html><html><body><main id="slSocialProfile"></main></body></html>', {
    url: 'https://scenelink.test/profile', runScripts: 'outside-only',
  });
  const w = dom.window;
  t.after(() => w.close());
  w.AbortController = AbortController;
  w.localStorage.setItem('sl_jwt_token', 'test-session');
  w.fetch = async input => {
    const url = String(input);
    let body = { error: 'missing' }, status = 404;
    if (url === '/api/users/me') body = { user: { id: '00000000-0000-4000-8000-000000000001', username: 'test_member', display_name: 'TEST member', profile_revision: 1, social_links: [], allow_messages: 'friends' } }, status = 200;
    else if (url === '/api/users/me/achievements') body = { source: 'persisted_scenelink_activity', counts: { saved_venues: 0, friends: 0, shared_posts: 0, collaborative_plans: 0 }, badges: [], points: null }, status = 200;
    else if (url === '/api/users/me/ranks') body = { source: 'distinct_venue_checkins', earned: [], status_only: true, redeemable: false }, status = 200;
    else if (url === '/api/media/capability') body = { enabled: false }, status = 200;
    else if (url === '/api/loyalty/me') body = loyalty === undefined ? { error: 'Loyalty is down' } : loyalty, status = loyalty === undefined ? 503 : 200;
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
  w.eval(fs.readFileSync(path.join(root, 'js/sl-connected-api.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(root, 'js/sl-social-profile.js'), 'utf8'));
  await tick();
  return w;
}

test('a new member sees 0 pts and Newcomer from the loyalty account, with no invented balance', async t => {
  const w = await mount(t, empty);
  const card = w.document.getElementById('slLoyalty');
  assert.ok(card);
  assert.match(card.textContent, /0\s+pts/);
  assert.match(card.textContent, /Newcomer/);
  assert.match(card.textContent, /0 of 250 pts toward Regular/);
  assert.match(card.textContent, /Today 0 of 120 pts/);
  assert.match(card.textContent, /This week 0 of 500 pts/);
  assert.match(card.textContent, /No achievements earned yet/);
  assert.match(card.textContent, /No activity yet/);
  assert.match(card.textContent, /First Check-In/);
  assert.equal(card.querySelector('[data-state=earned]'), null);
  const meters = [...card.querySelectorAll('progress')];
  assert.equal(meters[0].getAttribute('value'), '0');
  assert.equal(meters[0].getAttribute('max'), '250');
  assert.equal(meters[1].getAttribute('value'), '0');
  assert.equal(meters[1].getAttribute('max'), '120');
  assert.doesNotMatch(card.textContent, /VIP|Level 1|9,?999/);
});

test('the loyalty card renders returned activity and leaves a failed account blank', async t => {
  const populated = {
    source: 'loyalty_account',
    balance: 40,
    lifetime_points: 40,
    tier: { key: 'newcomer', display_name: 'Newcomer', rank: 1, min_lifetime: 0 },
    next_tier: { key: 'regular', display_name: 'Regular', min_lifetime: 250, points_remaining: 210 },
    progress: { current: 40, span: 250, ratio: 0.16 },
    caps: { daily: { limit: 120, used: 40, remaining: 80 }, weekly: { limit: 500, used: 40, remaining: 460 } },
    achievements: {
      earned: [{ key: 'first_checkin', title: 'First Check-In', description: 'Check in at one venue.', threshold: 1, progress: 1 }],
      in_progress: [{ key: 'neighborhood_explorer_3', title: 'Neighborhood Explorer (3)', description: 'Check in across 3 neighborhoods.', threshold: 3, progress: 1 }],
      locked: [],
    },
    entries: [{ id: '1', event_type: 'checkin', balance_delta: 10, lifetime_delta: 10, created_at: '2026-06-02T15:00:00.000Z' }],
  };
  const w = await mount(t, populated);
  const card = w.document.getElementById('slLoyalty');
  assert.match(card.textContent, /40\s+pts/);
  assert.match(card.textContent, /40 of 250 pts toward Regular/);
  assert.match(card.textContent, /Today 40 of 120 pts/);
  assert.equal(card.querySelector('[data-state=earned] h3').textContent, 'First Check-In');
  assert.equal(card.querySelector('[data-state=progress] h3').textContent, 'Neighborhood Explorer (3)');
  assert.match(card.querySelector('.sl-loyalty-list').textContent, /Check-in/);
  assert.match(card.querySelector('.sl-loyalty-list').textContent, /\+10 pts/);
  assert.doesNotMatch(card.textContent, /999/);

  const failed = await mount(t, undefined);
  const down = failed.document.getElementById('slLoyalty');
  assert.match(down.textContent, /Loyalty activity is unavailable/);
  assert.equal(down.querySelector('progress'), null);
  assert.doesNotMatch(down.textContent, /Newcomer|120 pts/);
});
