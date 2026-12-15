'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 30));
const ME = '10000000-0000-4000-8000-000000000001';
const PEER = '10000000-0000-4000-8000-000000000002';
const user = { id: ME, username: 'test_member', display_name: 'TEST member', bio: '', profile_revision: 1, avatar_url: null, social_links: [], is_private: false, allow_messages: 'everyone', discoverable: true, show_achievements: false, share_read_receipts: false, saved_visibility: 'private', visits_visibility: 'public' };

test('saving a profile updates the header name from the confirmed account', async t => {
  const d = new JSDOM('<!doctype html><html><body><header class="header-enhanced"><div class="nav-right"><button class="sl-auth-trigger">Log in / Sign up</button></div></header><main id="slSocialProfile"></main></body></html>', { url: 'https://scenelink.test/profile', runScripts: 'outside-only' });
  t.after(() => d.window.close());
  const w = d.window;
  w.SL_AVATAR = { local: () => '/fixture-avatar.svg' };
  w.AbortController = AbortController;
  w.confirm = () => true;
  w.localStorage.setItem('sl_jwt_token', 'session');
  w.localStorage.setItem('sl_user_cache', JSON.stringify({ user }));
  let current = { ...user };
  w.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    const pathName = String(url);
    let payload = { user: current };
    if (pathName === '/api/auth/profile' && options.method === 'PUT') {
      current = { ...current, ...body, profile_revision: 2 };
      if (body.username) current.username = String(body.username).toLowerCase();
      payload = { user: current, replayed: false };
    } else if (pathName.startsWith('/api/profiles/')) payload = { saved_venues: [], recent_visits: [], can_view: true };
    else if (pathName === '/api/neighborhoods') payload = { neighborhoods: [{ name: 'Back Bay' }] };
    else if (pathName === '/api/users/me/achievements') payload = { source: 'persisted_scenelink_activity', counts: { saved_venues: 0, friends: 0, shared_posts: 0, collaborative_plans: 0 }, badges: [], points: null, real_world_attendance_verified: false };
    else if (pathName === '/api/users/me/ranks') payload = { source: 'distinct_venue_checkins', earned: [], status_only: true, redeemable: false };
    else if (pathName === '/api/media/capability') payload = { enabled: false };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  for (const file of ['js/sl-auth-core.js', 'js/sl-nav-gate.js', 'js/sl-connected-api.js', 'js/sl-social-profile.js']) w.eval(read(file));
  await tick();
  assert.equal(w.document.querySelector('.sl-ud-name').textContent, 'TEST member');
  w.document.querySelector('[data-action=edit]').click();
  await tick();
  assert.equal(w.document.getElementById('slspNeighborhoods').querySelector('option').value, 'Back Bay');
  const form = w.document.getElementById('slspEditForm');
  form.elements.display_name.value = 'Updated Header Name';
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(w.document.querySelector('.sl-ud-name').textContent, 'Updated Header Name');
  assert.equal(JSON.parse(w.localStorage.getItem('sl_user_cache')).user.display_name, 'Updated Header Name');
  w.document.querySelector('[data-tab=settings]').click();
  await tick();
  const settings = w.document.getElementById('slspSettingsForm');
  assert.equal(settings.elements.saved_visibility.value, 'private');
  assert.equal(settings.elements.visits_visibility.value, 'public');
});

test('signed-out social preview uses real public posts and asks for sign-in', async t => {
  const html = '<div id="socialLanding"><div id="slHeroActivityFeed"><p>Friend activity arrives once you connect</p><p>saved places stay private</p></div></div><div id="socialFeed"></div>';
  async function boot(items) {
    const d = new JSDOM(html, { url: 'https://scenelink.test/social-feed', runScripts: 'outside-only' });
    t.after(() => d.window.close());
    const w = d.window;
    w.AbortController = AbortController;
    const calls = [];
    w.fetch = async url => {
      calls.push(String(url));
      const data = String(url).includes('/posts/feed') ? { items, has_more: false } : {};
      return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    w.eval(read('js/sl-social-core.js'));
    w.eval(read('js/sl-social-feed-9a.js'));
    await tick();
    return { w, calls };
  }
  const empty = await boot([]);
  assert.match(empty.w.document.getElementById('slHeroActivityFeed').textContent, /saved places stay private/i);
  assert.equal(empty.w.document.querySelector('[data-guest-action]'), null);
  const live = await boot([{ id: 'post-1', kind: 'post', user_id: PEER, display_name: 'Real Member', body: 'A real public note', created_at: '2026-12-12T00:00:00Z' }]);
  const preview = live.w.document.getElementById('slHeroActivityFeed');
  assert.match(preview.textContent, /A real public note/);
  assert.equal(preview.querySelectorAll('[data-guest-action]').length, 2);
  let opened = false;
  live.w.SLAuth = { openLogin() { opened = true; } };
  preview.querySelector('[data-guest-action=like]').click();
  assert.equal(opened, true);
  assert.equal(live.w.document.getElementById('socialFeed').style.display, 'none');
});

test('feed block and mute remove that member and send the matching request', async t => {
  const d = new JSDOM('<div id="socialLanding"></div><div id="socialFeed"><div id="sfFeedContent"></div><button class="sf-tab active" data-tab="all"></button></div>', { url: 'https://scenelink.test/social-feed', runScripts: 'outside-only' });
  t.after(() => d.window.close());
  const w = d.window;
  w.AbortController = AbortController;
  w.confirm = () => true;
  w.localStorage.setItem('sl_jwt_token', 'session');
  const calls = [];
  const post = { id: 'post-1', kind: 'post', user_id: PEER, display_name: 'Peer', username: 'peer', body: 'Hello', created_at: '2026-12-12T00:00:00Z', like_count: 0, comment_count: 0 };
  w.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    let data = {};
    if (String(url).includes('/users/me')) data = { user: { id: ME, display_name: 'Me' } };
    else if (String(url).includes('/posts/feed')) data = { items: [post], has_more: false };
    else if (String(url).includes('/block')) data = { success: true, blocked_id: PEER };
    else if (String(url).includes('/mute')) data = { success: true, muted_id: PEER };
    else if (String(url).includes('/conversations')) data = { conversations: [] };
    else if (String(url).includes('/friends/pending')) data = { incoming: [], outgoing: [] };
    else if (String(url).includes('/suggestions')) data = { suggestions: [] };
    else if (String(url).includes('/social/summary')) data = {};
    else if (String(url).includes('/media/capability')) data = { enabled: false };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  w.eval(read('js/sl-social-core.js'));
  w.eval(read('js/sl-social-feed-9a.js'));
  await tick();
  assert.equal(w.document.querySelectorAll('.sf-block').length, 1);
  w.document.querySelector('.sf-mute').click();
  await tick();
  assert.equal(calls.some(call => call.method === 'POST' && call.url.includes('/users/' + PEER + '/mute')), true);
  assert.equal(w.document.querySelector('.sf-card'), null);
});
