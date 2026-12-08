'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const {JSDOM} = require('jsdom'), {encodeCursor} = require('../../src/launch/shared');
const root = path.resolve(__dirname, '../frontend');
const ID = '10000000-0000-4000-8000-000000000001', B = '10000000-0000-4000-8000-000000000002';
const P = '20000000-0000-4000-8000-000000000001', Q = '20000000-0000-4000-8000-000000000002', R = '20000000-0000-4000-8000-000000000003';
const F = '30000000-0000-4000-8000-000000000001', G = '30000000-0000-4000-8000-000000000002', H = '30000000-0000-4000-8000-000000000003';
const user = {id: ID, username: 'fixture_owner', display_name: 'Fictional owner', profile_revision: 1, social_links: [], is_private: true, allow_messages: 'friends', discoverable: true, show_achievements: false, share_read_receipts: false};
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const held = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve}; };
const person = (id, label) => ({id, username: 'fixture_' + id.slice(-3), display_name: label, can_message: false});
const request = (id, friendship, label, direction = 'incoming') => ({...person(id, label), other_user_id: id, friendship_id: friendship, status: 'pending', direction});
const cursor = (scope, id, kind = 'friendship') => encodeCursor({id, kind, cursor_at: '2040-03-02T12:00:00.000001Z'}, scope);
const pendingPage = (direction, rows = [], next = null) => ({incoming: direction === 'incoming' ? rows : [], outgoing: direction === 'outgoing' ? rows : [], direction, has_more: !!next, next_cursor: next});
const blockedPage = (rows = [], next = null) => ({blocked: rows, has_more: !!next, next_cursor: next});
async function make(t, {tab = 'friends', handle} = {}) {
  const d = new JSDOM('<!doctype html><main id="slSocialProfile"></main>', {url: 'https://scenelink.test/profile#' + tab, runScripts: 'outside-only'}), w = d.window, calls = [];
  t.after(() => w.close()); w.AbortController = AbortController; w.confirm = () => true; w.localStorage.setItem('sl_jwt_token', 'account-a');
  w.fetch = async (input, options = {}) => {
    const url = new URL(String(input), w.location.origin), call = {url: url.pathname + url.search, path: url.pathname, params: url.searchParams, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined, token: options.headers?.Authorization}; calls.push(call);
    const custom = await handle?.(call, w); let body = custom?.body, status = custom?.status || 200;
    if (!custom) {
      if (call.path === '/api/users/me') body = {user: {...user, ...(call.token === 'Bearer account-b' ? {id: B, display_name: 'Other account'} : {})}};
      else if (call.path === '/api/users/me/achievements') body = {source: 'persisted_scenelink_activity', counts: {}, badges: [], points: null};
      else if (call.path === '/api/friends') body = {friends: [], has_more: false, next_offset: 0};
      else if (call.path === '/api/friends/pending') body = pendingPage(call.params.get('direction'));
      else if (call.path === '/api/users/blocked') body = blockedPage();
      else if (call.path === '/api/users/search') body = {results: [], has_more: false, next_offset: 0};
      else { status = 404; body = {error: 'No fixture for ' + call.url}; }
    }
    return new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  };
  for (const file of ['sl-connected-api.js', 'sl-social-profile.js']) w.eval(fs.readFileSync(path.join(root, 'js', file), 'utf8'));
  await tick();
  return {w, calls, $: id => w.document.getElementById(id), click(selector, focus = false) { const button = w.document.querySelector(selector); assert(button, selector); if (focus) button.focus(); button.click(); }, switch(token) { w.localStorage.setItem('sl_jwt_token', token); w.dispatchEvent(new w.Event('sl-auth-changed')); }};
}
const requestMore = direction => '[data-action="requests-more"][data-direction="' + direction + '"]';

test('incoming and sent requests paginate independently while the other first page is still loading', async t => {
  const incoming = held(), sentCursor = cursor('pending:' + ID + ':outgoing', F);
  const m = await make(t, {handle: call => {
    if (call.path !== '/api/friends/pending') return;
    if (call.params.get('direction') === 'incoming') return incoming.promise;
    return {body: call.params.has('cursor') ? pendingPage('outgoing', [request(Q, G, 'Later sent', 'outgoing')]) : pendingPage('outgoing', [request(P, F, 'First sent', 'outgoing')], sentCursor)};
  }});
  assert.equal(m.$('slspIncomingRequests').getAttribute('aria-busy'), 'true'); assert.doesNotMatch(m.$('slspIncomingRequests').textContent, /No incoming requests/);
  assert.match(m.$('slspOutgoingRequests').textContent, /First sent/); m.click(requestMore('outgoing')); await tick();
  assert.match(m.$('slspOutgoingRequests').textContent, /Later sent/);
  assert.equal(m.calls.filter(c => c.path === '/api/friends/pending' && c.params.get('direction') === 'incoming').length, 1);
  assert.equal(m.calls.filter(c => c.params.has('cursor'))[0].params.get('cursor'), sentCursor);
  incoming.resolve({body: pendingPage('incoming', [request(R, H, 'Incoming finally loaded')])}); await tick();
  assert.match(m.$('slspIncomingRequests').textContent, /Incoming finally loaded/); assert.match(m.$('slspOutgoingRequests').textContent, /Later sent/);
});

for (const outcome of ['success', 'error']) test('refresh invalidates an older incoming page ' + outcome + ' without releasing a newer page request', async t => {
  const oldPage = held(), currentPage = held(), firstCursor = cursor('pending:' + ID + ':incoming', F), freshCursor = cursor('pending:' + ID + ':incoming', G); let firstPages = 0;
  const m = await make(t, {handle: call => {
    if (call.path !== '/api/friends/pending' || call.params.get('direction') !== 'incoming') return;
    if (call.params.get('cursor') === firstCursor) return oldPage.promise;
    if (call.params.get('cursor') === freshCursor) return currentPage.promise;
    return {body: ++firstPages === 1 ? pendingPage('incoming', [request(P, F, 'Original first')], firstCursor) : pendingPage('incoming', [request(Q, G, 'Refreshed first')], freshCursor)};
  }});
  m.click(requestMore('incoming')); await tick(); m.click('[data-action="friends"]'); await tick(); m.click(requestMore('incoming')); await tick();
  oldPage.resolve(outcome === 'success' ? {body: pendingPage('incoming', [request(P, F, 'Stale page')])} : {status: 503, body: {error: 'Stale error'}}); await tick();
  assert.match(m.$('slspIncomingRequests').textContent, /Refreshed first/); assert.doesNotMatch(m.$('slspIncomingRequests').textContent, /Stale page|Stale error/);
  assert(m.w.document.querySelector(requestMore('incoming')).disabled); assert.equal(m.$('slspIncomingRequests').getAttribute('aria-busy'), 'true');
  currentPage.resolve({body: pendingPage('incoming', [request(R, H, 'Current second')])}); await tick();
  assert.match(m.$('slspIncomingRequests').textContent, /Current second/); assert.doesNotMatch(m.$('slspIncomingRequests').textContent, /Stale page|Stale error/);
});

test('blocked page failure retries the same cursor, retains earlier rows and preserves privacy drafts', async t => {
  const next = cursor('blocked:' + ID, F, 'block'); let pages = 0;
  const m = await make(t, {tab: 'settings', handle: call => {
    if (call.path !== '/api/users/blocked') return;
    if (!call.params.has('cursor')) return {body: blockedPage([person(P, 'Earlier block')], next)};
    assert.equal(call.params.get('cursor'), next);
    return ++pages === 1 ? {status: 503, body: {error: 'Temporary blocked-page failure'}} : {body: blockedPage([person(P, 'Earlier block'), person(Q, 'Later block')])};
  }});
  const form = m.$('slspSettingsForm'); form.elements.discoverable.checked = false;
  m.click('[data-action="blocked-more"]', true); await tick(); assert.match(m.$('slspBlocked').textContent, /Earlier block/); assert.match(m.$('slspBlocked').textContent, /Temporary blocked-page failure/);
  assert.equal(m.w.document.activeElement, m.w.document.querySelector('[data-action="blocked-more"]'));
  m.click('[data-action="blocked-more"]'); await tick(); assert.equal(pages, 2); assert.equal(m.$('slspBlocked').querySelectorAll('[data-person]').length, 2);
  assert.equal(m.w.document.activeElement, m.$('slspBlocked').querySelector('[data-person="' + Q + '"] button'));
  assert.equal(m.$('slspBlocked').querySelectorAll('a').length, 0); assert.equal(m.$('slspSettingsForm'), form); assert.equal(form.elements.discoverable.checked, false);
});

test('confirmed unblock supersedes stale pagination and a failed readback cannot restore its removed person', async t => {
  const older = held(), mutation = held(), next = cursor('blocked:' + ID, F, 'block'); let confirmed = false;
  const m = await make(t, {tab: 'settings', handle: call => {
    if (call.method === 'DELETE') return mutation.promise;
    if (call.path !== '/api/users/blocked') return;
    if (confirmed) return {status: 503, body: {error: 'Fresh blocked read failed'}};
    if (call.params.has('cursor')) return older.promise;
    return {body: blockedPage([person(P, 'Remove this block'), person(Q, 'Keep this block')], next)};
  }});
  m.click('[data-action="blocked-more"]'); await tick(); m.click('[data-action="unblock"][data-id="' + P + '"]'); await tick();
  m.click('[data-action="blocked"]'); await tick(); const rerendered = m.w.document.querySelector('[data-action="unblock"][data-id="' + P + '"]');
  assert(rerendered.disabled); rerendered.click(); assert.equal(m.calls.filter(c => c.method === 'DELETE').length, 1);
  confirmed = true; mutation.resolve({body: {success: true, unblocked_id: P}}); await tick(); await tick();
  older.resolve({body: blockedPage([person(P, 'Stale removed block'), person(R, 'Stale older block')])}); await tick();
  assert.doesNotMatch(m.$('slspBlocked').textContent, /Remove this block|Stale removed block|Stale older block/); assert.match(m.$('slspBlocked').textContent, /Keep this block/);
  assert.match(m.$('slspBlocked').textContent, /Fresh blocked read failed/); assert.match(m.$('slspActionStatus').textContent, /Member unblocked/);
});

test('friend and search pagination advance by server offsets after deduplicating overlapping pages', async t => {
  const offsets = {friends: [], search: []};
  const m = await make(t, {handle: call => {
    const kind = call.path === '/api/friends' ? 'friends' : call.path === '/api/users/search' ? 'search' : null; if (!kind) return;
    const offset = Number(call.params.get('offset')); offsets[kind].push(offset);
    const rows = offset === 0 ? [person(P, 'First member')] : offset === 1 ? [person(P, 'First member'), person(Q, 'Second member')] : [person(R, 'Third member')];
    return {body: {[kind === 'friends' ? 'friends' : 'results']: rows, has_more: offset < 3, next_offset: offset === 0 ? 1 : offset === 1 ? 3 : 4}};
  }});
  m.click('[data-action="friends-more"]'); await tick(); m.click('[data-action="friends-more"]'); await tick(); assert.deepEqual(offsets.friends, [0, 1, 3]);
  assert.equal(m.$('slspFriends').querySelectorAll('[data-person]').length, 3);
  m.$('slspSearchInput').value = 'fixture'; m.$('slspSearchForm').dispatchEvent(new m.w.Event('submit', {bubbles: true, cancelable: true})); await tick();
  m.click('[data-action="search-more"]'); await tick(); m.click('[data-action="search-more"]'); await tick(); assert.deepEqual(offsets.search, [0, 1, 3]);
  assert.equal(m.$('slspSearchResults').querySelectorAll('[data-person]').length, 3);
});

test('A to B to A account transitions prevent an old mutation finally from unlocking a newer same-person action', async t => {
  const original = held(), latest = held(); let actions = 0, accepted = false;
  const m = await make(t, {handle: call => {
    if (call.path === '/api/friends/accept') return ++actions === 1 ? original.promise : latest.promise;
    if (call.path === '/api/friends/pending' && call.params.get('direction') === 'incoming') return {body: pendingPage('incoming', accepted ? [] : [request(P, F, 'Same person in current session')])};
  }});
  m.click('[data-action="accept"]'); await tick(); m.switch('account-b'); await tick(); m.switch('account-a'); await tick();
  m.click('[data-action="accept"]'); await tick(); assert.equal(actions, 2);
  original.resolve({body: {friendship_id: F, status: 'accepted'}}); await tick();
  const current = m.w.document.querySelector('[data-action="accept"]'); assert(current.disabled); current.click(); assert.equal(actions, 2);
  assert.match(m.$('slspActionStatus').textContent, /Saving your choice/); assert.doesNotMatch(m.$('slspActionStatus').textContent, /accepted/);
  accepted = true; latest.resolve({body: {friendship_id: F, status: 'accepted'}}); await tick(); await tick(); assert.match(m.$('slspActionStatus').textContent, /request accepted/);
});

test('a late request page from an earlier A session cannot replace the newer A session after an account round trip', async t => {
  const old = held(); let aReads = 0;
  const m = await make(t, {handle: call => {
    if (call.path !== '/api/friends/pending' || call.params.get('direction') !== 'incoming') return;
    if (call.token === 'Bearer account-a' && ++aReads === 1) return old.promise;
    return {body: pendingPage('incoming', [request(Q, G, call.token === 'Bearer account-a' ? 'Current A request' : 'B request')])};
  }});
  m.switch('account-b'); await tick(); m.switch('account-a'); await tick(); old.resolve({body: pendingPage('incoming', [request(P, F, 'Old A private request')])}); await tick();
  assert.match(m.$('slspIncomingRequests').textContent, /Current A request/); assert.doesNotMatch(m.$('slSocialProfile').textContent, /Old A private request|B request/);
});

for (const kind of ['friends', 'incoming', 'blocked', 'search']) test(kind + ' pagination parks keyboard focus while loading and then reaches the first new person', async t => {
  const later = held(), next = cursor(kind === 'blocked' ? 'blocked:' + ID : 'pending:' + ID + ':incoming', F, kind === 'blocked' ? 'block' : 'friendship');
  const config = {
    friends: {path: '/api/friends', target: 'slspFriends', selector: '[data-action="friends-more"]'},
    incoming: {path: '/api/friends/pending', target: 'slspIncomingRequests', selector: requestMore('incoming')},
    blocked: {path: '/api/users/blocked', target: 'slspBlocked', selector: '[data-action="blocked-more"]'},
    search: {path: '/api/users/search', target: 'slspSearchResults', selector: '[data-action="search-more"]'}
  }[kind];
  const data = (id, friendship, more) => {
    const row = person(id, more ? 'Earlier person' : 'New person');
    if (kind === 'incoming') return pendingPage('incoming', [request(id, friendship, row.display_name)], more ? next : null);
    if (kind === 'blocked') return blockedPage([row], more ? next : null);
    return {[kind === 'friends' ? 'friends' : 'results']: [row], has_more: more, next_offset: more ? 1 : 2};
  };
  const m = await make(t, {tab: kind === 'blocked' ? 'settings' : 'friends', handle: call => {
    if (call.path !== config.path || kind === 'incoming' && call.params.get('direction') !== 'incoming') return;
    return call.params.has('cursor') || Number(call.params.get('offset')) > 0 ? later.promise : {body: data(P, F, true)};
  }});
  if (kind === 'search') { m.$('slspSearchInput').value = 'fixture'; m.$('slspSearchForm').dispatchEvent(new m.w.Event('submit', {bubbles: true, cancelable: true})); await tick(); }
  m.click(config.selector, true); assert.equal(m.w.document.activeElement, m.$(config.target));
  later.resolve({body: data(Q, G, false)}); await tick();
  const target = m.$(config.target).querySelector('[data-person="' + Q + '"] ' + (kind === 'blocked' ? 'button' : 'a'));
  assert(target); assert.equal(m.w.document.activeElement, target); assert.equal(target.closest('[hidden]'), null);
});

for (const destination of ['search field', 'another tab']) test('finishing request pagination does not steal focus after the user moves to ' + destination, async t => {
  const later = held(), next = cursor('pending:' + ID + ':incoming', F);
  const m = await make(t, {handle: call => call.path === '/api/friends/pending' && call.params.get('direction') === 'incoming' ? call.params.has('cursor') ? later.promise : {body: pendingPage('incoming', [request(P, F, 'Earlier request')], next)} : undefined});
  m.click(requestMore('incoming'), true);
  const target = destination === 'search field' ? m.$('slspSearchInput') : m.w.document.querySelector('[data-tab="settings"]');
  target.focus(); if (destination === 'another tab') target.click();
  later.resolve({body: pendingPage('incoming', [request(Q, G, 'Newer request')])}); await tick();
  assert.equal(m.w.document.activeElement, target); assert.equal(target.closest('[hidden]'), null);
});

test('unblocking the final person keeps keyboard focus in the visible Settings panel', async t => {
  let unblocked = false;
  const m = await make(t, {tab: 'settings', handle: call => {
    if (call.method === 'DELETE') { unblocked = true; return {body: {success: true, unblocked_id: P}}; }
    if (call.path === '/api/users/blocked') return {body: blockedPage(unblocked ? [] : [person(P, 'Final blocked person')])};
  }});
  m.click('[data-action="unblock"]', true); await tick(); await tick();
  const target = m.$('slspPanelSettings').querySelector('[data-action="blocked"]');
  assert.equal(m.w.document.activeElement, target); assert.equal(m.w.document.activeElement.closest('[hidden]'), null);
});
