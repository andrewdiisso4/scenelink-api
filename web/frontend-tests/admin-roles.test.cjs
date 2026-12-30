'use strict';
// Users panel: saved titles show in the table and drawer without a reload, and role changes are confirmed and reflected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const frontend = path.join(__dirname, '../frontend');
const html = fs.readFileSync(path.join(frontend, 'admin.html'), 'utf8');
const portal = fs.readFileSync(path.join(frontend, 'js/sl-admin-portal.js'), 'utf8');
const upgrade = fs.readFileSync(path.join(frontend, 'js/sl-admin-upgrade.js'), 'utf8');
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms));
const id = '11111111-1111-4111-8111-111111111111';

async function admin(t, routes = {}, me = {id: 'admin-1', role: 'admin', username: 'admin-fixture'}) {
  const calls = [];
  const d = new JSDOM(html, {url: 'https://scenelink.test/admin.html', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = d.window; t.after(() => w.close());
  w.confirm = () => true;
  w.SLAuth = {user: () => me, token: () => 'fixture-token', async refresh() { return this.user(); }};
  w.fetch = async (url, req = {}) => {
    const u = new URL(url, w.location.origin), method = req.method || 'GET';
    const call = {path: u.pathname, query: Object.fromEntries(u.searchParams), method, body: req.body ? JSON.parse(req.body) : null}; calls.push(call);
    const hit = routes[method + ' ' + u.pathname] ? routes[method + ' ' + u.pathname](call) : (u.pathname === '/api/admin/stats' ? {users: {total: 1}} : {});
    const status = hit && hit.__status || 200;
    return {ok: status < 300, status, async json() { return hit; }, async text() { return JSON.stringify(hit); }};
  };
  w.eval(portal); w.eval(upgrade); await tick();
  return {w, $: s => w.document.querySelector(s), $$: s => [...w.document.querySelectorAll(s)], calls, click: s => w.document.querySelector(s).click()};
}

function fixtures() {
  const state = {title: {id: 1, name: 'Explorer', icon: '🧭', source: 'computed'}, role: 'user'};
  const routes = {
    'GET /api/admin/users': () => ({users: [{id, display_name: 'Fixture Member', email: 'm@example.invalid', username: 'fixture', role: state.role, venue_owner: false, title: state.title}], total: 1, page: 1, limit: 25, pages: 1, search_supported: true}),
    ['GET /api/admin/users/' + id + '/detail']: () => ({user: {id, display_name: 'Fixture Member', email: 'm@example.invalid', role: state.role, title_override_id: state.title.source === 'override' ? state.title.id : null, is_suspended: false, email_verified_at: '2026-12-01', created_at: '2026-12-01T12:00:00Z'}, activity: {}, badges: [], title: state.title, active_admins: 2, audit: state.role === 'moderator' ? [{action: 'user.role_change', details: {from: 'user', to: 'moderator', reason: 'Helps moderate'}, created_at: '2026-12-16T12:00:00Z'}] : []}),
    'GET /api/admin/titles': () => ({titles: [{id: 1, name: 'Explorer', icon: '🧭'}, {id: 4, name: 'Local Legend', icon: '👑'}]}),
    ['PUT /api/admin/users/' + id + '/title']: () => { state.title = {id: 4, name: 'Local Legend', icon: '👑', source: 'override'}; return {ok: true, title_override_id: 4, title: state.title}; },
    ['PUT /api/admin/users/' + id + '/role']: c => { state.role = c.body.role; return {ok: true, role: state.role}; },
  };
  return {state, routes};
}

test('saving a title updates the drawer header and the Users table row right away', async t => {
  const f = fixtures();
  const h = await admin(t, f.routes);
  h.click('[data-section=users]'); await tick();
  assert.match(h.$('#usersTbody tr[data-user-id] [data-user-title]').textContent, /Explorer/);
  assert(h.$('#section-users thead').textContent.includes('Title'));
  h.click('#usersTbody [data-manage-user]'); await tick();
  h.$('#udTitle').value = '4'; h.click('#udTitleSave'); await tick(60);
  assert.match(h.$('#userDrawer .ae-dhead').textContent, /Local Legend/, 'drawer header shows the new title');
  assert.match(h.$('#usersTbody tr[data-user-id] [data-user-title]').textContent, /Local Legend/, 'table row shows the new title');
});

test('granting moderator asks for confirmation and a reason, then updates the role pill', async t => {
  const f = fixtures();
  const h = await admin(t, f.routes);
  h.click('[data-section=users]'); await tick();
  h.click('#usersTbody [data-manage-user]'); await tick();
  assert(h.$('#udRoleCard'), 'role section exists');
  h.$('#udRole').value = 'moderator';
  h.click('#udRoleSave'); await tick();
  assert.equal(h.calls.some(c => c.path.endsWith('/role')), false, 'no reason, no request');
  h.$('#udRoleReason').value = 'Helps moderate';
  h.click('#udRoleSave'); await tick();
  const dialog = h.$('.ae-confirm');
  assert(dialog, 'confirm dialog shown for moderator');
  assert.match(dialog.textContent, /moderator/i);
  assert.equal(h.calls.some(c => c.path.endsWith('/role')), false, 'nothing sent before confirming');
  h.click('.ae-confirm [data-ok]'); await tick(60);
  assert.deepEqual(h.calls.find(c => c.path.endsWith('/role')).body, {role: 'moderator', reason: 'Helps moderate'});
  const pill = h.$('#usersTbody tr[data-user-id] [data-user-role] .chip');
  assert.equal(pill.dataset.role, 'moderator');
  assert.match(h.$('#userDrawer').textContent, /user → moderator/);
});

test('moderators see moderation sections only and cannot change roles or titles', async t => {
  const f = fixtures();
  const h = await admin(t, f.routes, {id: 'mod-1', role: 'moderator', username: 'mod-fixture'});
  const visible = h.$$('.sidebar-nav a[data-section]').filter(a => !a.hidden).map(a => a.getAttribute('data-section')).sort();
  assert.deepEqual(visible, ['moderation', 'reports', 'users']);
  h.click('[data-section=users]'); await tick();
  h.click('#usersTbody [data-manage-user]'); await tick();
  assert.equal(h.$('#udRole'), null);
  assert.match(h.$('#udRoleCard').textContent, /Only admins can change roles/);
  assert.equal(h.$('#udTitleSave'), null);
});
