'use strict';
// Admin portal upgrade panels and the first-party tracker, in JSDOM with stubbed API responses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const frontend = path.join(__dirname, '../frontend');
const html = fs.readFileSync(path.join(frontend, 'admin.html'), 'utf8');
const portal = fs.readFileSync(path.join(frontend, 'js/sl-admin-portal.js'), 'utf8');
const upgrade = fs.readFileSync(path.join(frontend, 'js/sl-admin-upgrade.js'), 'utf8');
const tracker = fs.readFileSync(path.join(frontend, 'js/sl-track.js'), 'utf8');
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

async function admin(t, routes = {}) {
  const calls = [];
  const d = new JSDOM(html, {url: 'https://scenelink.test/admin.html', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = d.window; t.after(() => w.close());
  w.confirm = () => true; w.prompt = () => 'No proof of ownership';
  w.SLAuth = {user: () => ({id: 'admin-1', role: 'admin', username: 'admin-fixture'}), token: () => 'fixture-token', async refresh() { return this.user(); }};
  w.fetch = async (url, req = {}) => {
    const u = new URL(url, w.location.origin), method = req.method || 'GET';
    const call = {path: u.pathname, query: Object.fromEntries(u.searchParams), method, body: req.body ? JSON.parse(req.body) : null}; calls.push(call);
    const key = method + ' ' + u.pathname;
    const hit = routes[key] ? routes[key](call) : (u.pathname === '/api/admin/stats' ? {users: {total: 3}} : {});
    const status = hit && hit.__status || 200;
    return {ok: status < 300, status, async json() { return hit; }, async text() { return JSON.stringify(hit); }};
  };
  w.eval(portal); w.eval(upgrade); await tick();
  return {w, $: s => w.document.querySelector(s), $$: s => [...w.document.querySelectorAll(s)], calls, click: s => w.document.querySelector(s).click()};
}
const days = n => Array.from({length: n}, (_, i) => '2026-12-' + String(10 + i).padStart(2, '0'));

test('analytics panel draws inline SVG charts and lists top venues, zero-result searches and click-throughs', async t => {
  const h = await admin(t, {'GET /api/admin/analytics': c => ({
    days: Number(c.query.days), generated_at: '2026-12-16T12:00:00Z', active: {dau: 4, wau: 9, mau: 20},
    daily_active: days(Number(c.query.days) === 30 ? 30 : 7).map((day, i) => ({day, active: i})), daily_signups: days(7).map(day => ({day, signups: 1})), signups_total: 7,
    events: {page_view: 40, search: 6}, searches: {total: 6, zero: 2},
    top_viewed: [{id: 'v1', slug: 'fixture-hall', name: 'Fixture Hall', n: 12}], top_saved: [], zero_result_searches: [{query: 'rooftop tacos', n: 2}],
    concierge: {total: 3, daily: days(7).map(day => ({day, asks: 0}))}, website_clicks: {total: 1, top: [{id: 'v1', slug: 'fixture-hall', name: 'Fixture Hall', n: 1}]}
  })});
  h.click('[data-section=analytics]'); await tick();
  assert.equal(h.$$('#analyticsBody svg.ae-chart').length, 3);
  assert.equal(h.$$('#analyticsBody svg.ae-chart')[0].querySelectorAll('circle').length, 7);
  const text = h.$('#analyticsBody').textContent;
  for (const s of ['Daily active (24h)', 'Fixture Hall', 'rooftop tacos', 'Website click-throughs', 'Concierge questions']) assert(text.includes(s), s);
  assert.equal(h.$('#analyticsBody a[href="/venues/fixture-hall"]') !== null, true);
  h.click('#section-analytics [data-days="30"]'); await tick();
  assert.equal(h.calls.filter(c => c.path === '/api/admin/analytics').at(-1).query.days, '30');
  assert.equal(h.$$('#analyticsBody svg.ae-chart')[0].querySelectorAll('circle').length, 30);
});

test('member drawer shows activity, badges and title; suspension requires a reason and is confirmed', async t => {
  const id = '11111111-1111-4111-8111-111111111111';
  const h = await admin(t, {
    'GET /api/admin/users': () => ({users: [{id, display_name: 'Fixture Member', email: 'm@example.invalid', role: 'user'}], total: 1, page: 1, limit: 25, pages: 1, search_supported: true}),
    ['GET /api/admin/users/' + id + '/detail']: () => ({user: {id, display_name: 'Fixture Member', email: 'm@example.invalid', role: 'user', is_suspended: false, email_verified_at: '2026-12-01', created_at: '2026-12-01T12:00:00Z'}, activity: {checkins: 8, distinct_venues: 6, reviews: 2, posts: 1, favorites: 4, reports_against: 0}, badges: [{badge: 'founding_member', granted_at: '2026-12-02'}], title: {id: 2, name: 'Regular', icon: '⭐', source: 'computed'}, audit: []}),
    'GET /api/admin/titles': () => ({titles: [{id: 2, name: 'Regular', icon: '⭐'}, {id: 3, name: 'Insider', icon: '🔑'}]}),
    ['POST /api/admin/users/' + id + '/suspend']: () => ({ok: true}),
  });
  h.click('[data-section=users]'); await tick();
  h.$('#usersRole').value = 'admin'; h.$('#usersRole').dispatchEvent(new h.w.Event('change')); await tick();
  assert.equal(h.calls.filter(c => c.path === '/api/admin/users').at(-1).query.role, 'admin');
  h.click('#usersTbody [data-manage-user]'); await tick();
  assert.equal(h.$('#userDrawer').hidden, false);
  const text = h.$('#userDrawer').textContent;
  for (const s of ['Fixture Member', 'Check-ins', 'founding_member', 'Regular', 'earned']) assert(text.includes(s), s);
  h.click('#udSuspend');
  assert.equal(h.calls.some(c => c.path.endsWith('/suspend')), false, 'no reason, no request');
  h.$('#udReason').value = 'Spam posts'; h.click('#udSuspend'); await tick();
  assert.deepEqual(h.calls.find(c => c.path.endsWith('/suspend')).body, {reason: 'Spam posts'});
});

test('staged CSV import: upload, dry-run preview, select rows, apply once, then roll back from history', async t => {
  const preview = {headers: ['Venue Name', 'Street Address', 'Image URL'], mapping: {name: 'Venue Name', address: 'Street Address'}, ignored_image_columns: ['Image URL'], total: 3, counts: {new: 1, update: 1, match: 0, error: 1},
    rows: [{row: 2, status: 'update', venue: {name: 'Fixture Hall'}, match: {id: 'a', name: 'Fixture Hall', address: '1 Main St', same_address: true, name_similarity: 1}, changes: {phone: {from: null, to: '617-555-0100', fill: true}}, errors: []},
      {row: 3, status: 'new', venue: {name: 'New Spot', address: '9 Import Way'}, changes: {}, errors: []},
      {row: 4, status: 'error', venue: {}, changes: {}, errors: ['name is required']}]};
  let history = [];
  const h = await admin(t, {
    'GET /api/admin/imports': () => ({imports: history, fields: ['name', 'address', 'city', 'website'], max_rows: 5000}),
    'POST /api/admin/imports/csv/preview': () => preview,
    'POST /api/admin/imports/csv/apply': c => { history = [{id: 'imp-1', file_name: c.body.file_name, rows_selected: 2, rows_total: 3, inserted_count: 1, updated_count: 1, skipped_count: 0, status: 'applied', admin_name: 'Admin', created_at: '2026-12-16T12:00:00Z'}]; return {import_id: 'imp-1', inserted: 1, updated: 1, skipped: 0, created_at: '2026-12-16T12:00:00Z'}; },
    'POST /api/admin/imports/imp-1/rollback': () => ({deleted: 1, hidden: 0, restored_fields: 1, kept_fields: 0}),
  });
  h.click('[data-section=csv-import]'); await tick();
  const file = new h.w.File(['Venue Name,Street Address,Image URL\nFixture Hall,1 Main St,x\nNew Spot,9 Import Way,\n,3 St,\n'], 'boston-bars.csv', {type: 'text/csv'});
  const input = h.$('#csvFile'); Object.defineProperty(input, 'files', {value: [file]}); input.dispatchEvent(new h.w.Event('change')); await tick(60);
  const pv = h.calls.find(c => c.path === '/api/admin/imports/csv/preview');
  assert.deepEqual(pv.body.mapping, {}); assert.match(pv.body.csv, /^Venue Name,Street Address/);
  assert.match(h.$('#csvImportBody').textContent, /Ignored image columns: Image URL/);
  assert.deepEqual(h.$$('#csvImportBody [data-row]').map(c => [c.dataset.row, c.checked, c.disabled]), [['2', true, false], ['3', true, false], ['4', false, true]]);
  assert(h.$('#section-csv-import .ae-steps li[data-step="3"]').classList.contains('is-current'));
  h.click('#csvApply'); await tick();
  const applies = h.calls.filter(c => c.path === '/api/admin/imports/csv/apply');
  assert.equal(applies.length, 1);
  assert.deepEqual(applies[0].body, {csv: pv.body.csv, mapping: preview.mapping, overwrite: false, rows: [2, 3], file_name: 'boston-bars.csv'});
  assert.match(h.$('#csvImportBody').textContent, /Import applied/);
  h.click('#csvToHistory'); await tick();
  assert.match(h.$('#importHistoryTbody').textContent, /boston-bars\.csv/);
  h.click('#importHistoryTbody [data-rollback]'); await tick();
  assert.equal(h.calls.filter(c => c.path === '/api/admin/imports/imp-1/rollback').length, 1);
});

test('moderation, claims, titles and shift notes panels load and send the right actions', async t => {
  const postId = '22222222-2222-4222-8222-222222222222', claimId = '33333333-3333-4333-8333-333333333333';
  const h = await admin(t, {
    'GET /api/admin/moderation': () => ({threshold: 3, items: [{target_type: 'post', target_id: postId, kind: 'photo', exists: true, is_hidden: true, has_open: true, reporter_count: 3, reasons: ['spam'], excerpt: 'Reported text', image_url: 'https://res.cloudinary.com/x.jpg'}]}),
    ['POST /api/admin/moderation/post/' + postId]: () => ({outcome: 'restored'}),
    'PUT /api/admin/moderation/settings': c => ({auto_hide_threshold: c.body.auto_hide_threshold}),
    'GET /api/admin/claims': () => ({claims: [{id: claimId, email: 'owner@example.invalid', venue_name: 'Fixture Hall', venue_id: 'v1', matched_venue_name: 'Fixture Hall', matched_venue_slug: 'fixture-hall', status: 'pending', created_at: '2026-12-15'}], counts: {pending: 1}}),
    ['POST /api/admin/claims/' + claimId + '/reject']: () => ({ok: true}),
    'GET /api/admin/titles': () => ({titles: [{id: 1, name: 'Explorer', icon: '🧭', metric: 'checkins', threshold: 0, sort_order: 10, is_active: true}], metrics: ['checkins', 'reviews', 'points']}),
    'PATCH /api/admin/titles/1': () => ({title: {}}),
    'GET /api/admin/notes': () => ({notes: [{id: 'n1', tag: 'ops', note_date: '2026-12-16', body: 'Restock the bar list', pinned: true, author_name: 'Admin', created_at: '2026-12-16T12:00:00Z', updated_at: '2026-12-16T12:00:00Z'}]}),
    'POST /api/admin/notes': () => ({note: {}}),
  });
  h.click('[data-section=moderation]'); await tick();
  assert.match(h.$('#moderationBody').textContent, /Photo post[\s\S]*Hidden[\s\S]*3 reporters/);
  h.click('#moderationBody [data-act=restore]'); await tick();
  assert.deepEqual(h.calls.find(c => c.path === '/api/admin/moderation/post/' + postId).body, {action: 'restore'});
  h.$('#moderationThreshold').value = '5'; h.click('#moderationThresholdSave'); await tick();
  assert.deepEqual(h.calls.find(c => c.method === 'PUT').body, {auto_hide_threshold: 5});
  h.click('[data-section=claims]'); await tick();
  assert.equal(h.$('#sb-claims-count').textContent, '1');
  h.click('#claimsBody [data-act=reject]'); await tick();
  assert.deepEqual(h.calls.find(c => c.path.endsWith('/reject')).body, {note: 'No proof of ownership'});
  h.click('[data-section=titles]'); await tick();
  h.$('#titlesTbody [name=threshold]').value = '2'; h.click('#titlesTbody [data-save]'); await tick();
  assert.equal(h.calls.find(c => c.method === 'PATCH').body.threshold, 2);
  h.click('[data-section=notes]'); await tick(); await tick(); await tick();
  assert.match(h.$('#notesBody').textContent, /Pinned[\s\S]*Restock the bar list/);
  h.click('#noteNewBtn'); h.$('#noteForm [name=body]').value = 'Patio closed tonight'; h.$('#noteForm [name=tag]').value = 'venue';
  h.$('#noteForm').dispatchEvent(new h.w.Event('submit', {cancelable: true})); await tick();
  const post = h.calls.find(c => c.method === 'POST' && c.path === '/api/admin/notes');
  assert.equal(post.body.body, 'Patio closed tonight'); assert.equal(post.body.tag, 'venue'); assert.equal(post.body.venue_id, null);
});

function trackerPage(t, opts = {}) {
  const sent = [];
  const d = new JSDOM('<!doctype html><body><a id="site" href="https://fixture-hall.example.invalid/">Venue website</a></body>', {url: 'https://scenelink.test/explore?q=private', runScripts: 'outside-only'});
  const w = d.window; t.after(() => w.close());
  if (opts.dnt) Object.defineProperty(w.navigator, 'doNotTrack', {value: '1'});
  if (opts.token) w.localStorage.setItem('sl_jwt_token', opts.token);
  w.SL_CONFIG = {API_BASE_URL: '/api'};
  const reply = data => { const r = {ok: true, status: 200, json: async () => data, clone: () => r}; return r; };
  w.fetch = async (url, init = {}) => {
    const u = new URL(url, w.location.href);
    if (u.pathname === '/api/events/track') { sent.push({body: JSON.parse(init.body), headers: init.headers, keepalive: init.keepalive}); return reply({ok: true}); }
    if (u.pathname === '/api/search/universal') return reply({venues: [], people: [], neighborhoods: []});
    if (u.pathname.startsWith('/api/venues/')) return reply({venue: {id: u.pathname.split('/')[3], website: 'https://fixture-hall.example.invalid/'}});
    return reply({});
  };
  w.eval(tracker);
  return {w, sent};
}

test('first-party tracker records page views, searches with result counts, venue views and website clicks', async t => {
  const {w, sent} = trackerPage(t);
  const vid = '44444444-4444-4444-8444-444444444444';
  await w.fetch('/api/search/universal?q=Rooftop%20tacos&limit=6');
  await w.fetch('/api/venues/' + vid);
  await tick();
  w.document.getElementById('site').dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true}));
  w.SLTrack.flush(); await tick();
  const events = sent.flatMap(s => s.body.events);
  assert.deepEqual(events.find(e => e.event === 'page_view').props, {path: '/explore'}, 'no query string');
  assert.deepEqual(events.find(e => e.event === 'search').props, {q: 'Rooftop tacos', results: 0, surface: 'universal'});
  assert.deepEqual(events.find(e => e.event === 'venue_view').props, {venue_id: vid});
  assert.deepEqual(events.find(e => e.event === 'website_click').props, {venue_id: vid});
  assert.match(sent[0].body.session_id, /^[0-9a-f]{24}$/);
  assert.equal(sent[0].headers.Authorization, undefined);
  assert.equal(sent[0].keepalive, true);
});

test('tracker sends the session token when signed in and sends nothing under Do Not Track', async t => {
  const signedIn = trackerPage(t, {token: 'header.payload.sig'});
  signedIn.w.SLTrack.flush(); await tick();
  assert.equal(signedIn.sent[0].headers.Authorization, 'Bearer header.payload.sig');
  const dnt = trackerPage(t, {dnt: true});
  await dnt.w.fetch('/api/search/universal?q=x'); dnt.w.SLTrack.track('page_view'); await tick();
  assert.equal(dnt.sent.length, 0);
});

test('sitewide discovery loads the tracker everywhere except the admin portal', () => {
  const src = fs.readFileSync(path.join(frontend, 'js/sl-global-discovery.js'), 'utf8');
  assert.match(src, /if \(!\/\^\\\/admin\(\\\.html\)\?\$\/\.test\(location\.pathname\)\) loadScript\('\/js\/sl-track\.js\?v=' \+ TAG\)/);
});
