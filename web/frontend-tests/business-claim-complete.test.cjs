'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../frontend');
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const reply = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

const owner = {
  id: 'owner-1',
  role: 'business',
  status: 'active',
  venue_id: '11111111-1111-4111-8111-111111111111',
  tier: 'starter',
  email: 'owner@harbortavern.test',
  venue_name: 'Harbor Tavern',
  venue: {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Harbor Tavern',
    neighborhood: 'Seaport',
    city: 'Boston',
    is_active: true,
    lat: 42.3519,
    lng: -71.0445,
  },
};

function mountBusiness(t, { url = '/business', storage = {}, handle } = {}) {
  const html = fs.readFileSync(path.join(root, 'business.html'), 'utf8');
  const w = new JSDOM(html, { url: 'https://scenelink.app' + url, runScripts: 'outside-only' }).window;
  t.after(() => w.close());
  w.TextEncoder = TextEncoder;
  w.confirm = () => true;
  Object.entries(storage).forEach(([k, v]) => w.localStorage.setItem(k, v));
  const calls = [];
  w.fetch = async (reqUrl, opts = {}) => {
    const c = { path: String(reqUrl), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null };
    calls.push(c);
    const hit = handle?.(c);
    if (hit !== undefined) return hit;
    if (c.path === '/api/business/me') return reply({ user: owner });
    if (c.path.includes('/listings/')) return reply({ ok: true, venue_id: owner.venue_id, window_days: 30, metrics: ['view'], counts: { view: 5 }, total: 5 });
    if (c.path.startsWith('/api/business/venues/search')) return reply({ venues: [{ id: owner.venue_id, name: 'Harbor Tavern', neighborhood: 'Seaport', address: '120 Seaport Blvd', claimed: false }] });
    if (c.path.includes('/venues')) return reply({ venues: [{ ...owner.venue, is_primary: true }] });
    if (c.path.includes('/photos')) return reply({ photos: [] });
    if (c.path.includes('/reviews')) return reply({ reviews: [] });
    if (c.path.includes('/promos')) return reply({ promos: [] });
    if (c.path.includes('/events')) return reply({ events: [] });
    return reply({ ok: true });
  };
  w.eval(fs.readFileSync(path.join(root, 'js/sl-business-access.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(root, 'js/sl-business-app.js'), 'utf8'));
  // Run inline tab switching script
  w.document.querySelectorAll('.bd-tab').forEach(tab => {
    tab.addEventListener('click', function () {
      w.document.querySelectorAll('.bd-tab').forEach(x => x.classList.remove('active'));
      w.document.querySelectorAll('.bd-panel').forEach(p => p.classList.remove('active'));
      this.classList.add('active');
      const panel = w.document.getElementById('panel-' + this.dataset.panel);
      if (panel) panel.classList.add('active');
    });
  });
  return { w, calls, el: id => w.document.getElementById(id) };
}

test('claim URL pre-selects venue_id and submits ownership verification fields', async t => {
  const { w, calls, el } = mountBusiness(t, {
    url: '/business?claim=Harbor%20Tavern&venue_id=' + owner.venue_id,
    handle: c => c.path === '/api/business/claim' ? reply({ ok: true, pending_review: true, user: { status: 'pending' } }, 202) : undefined,
  });
  assert.equal(el('bizLoginOverlay').classList.contains('active'), true);
  assert.equal(el('bzClaimVenueId').value, owner.venue_id);
  assert.equal(el('bzClaimName').value, 'Harbor Tavern');
  assert.equal(el('bzClaimSelectedChip').hidden, false);

  el('bzClaimEmail').value = 'alex@harbortavern.test';
  el('bzClaimPass').value = 'StrongPass123!';
  el('bzClaimOwnerName').value = 'Alex Rivera';
  el('bzClaimOwnerRole').value = 'General Manager';
  el('bzClaimPhone').value = '617-555-0142';
  el('bzClaimWebsite').value = 'https://harbortavern.test';
  el('bzClaimNote').value = 'Official GM email';

  el('bzFormClaim').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await tick(10);

  const claimCall = calls.find(c => c.path === '/api/business/claim');
  assert.ok(claimCall);
  assert.equal(claimCall.body.venue_id, owner.venue_id);
  assert.equal(claimCall.body.owner_name, 'Alex Rivera');
  assert.equal(claimCall.body.owner_role, 'General Manager');
  assert.equal(claimCall.body.phone, '617-555-0142');
  assert.equal(claimCall.body.website, 'https://harbortavern.test');
  assert.equal(claimCall.body.verification_note, 'Official GM email');
});

test('claim form live venue typeahead searches /api/business/venues/search and selects venue_id', async t => {
  const { w, calls, el } = mountBusiness(t);
  el('bizClaimBtn').click();
  el('bzClaimName').value = 'Harbor';
  el('bzClaimName').dispatchEvent(new w.Event('input', { bubbles: true }));
  await tick(260);

  assert.ok(calls.some(c => c.path.includes('/api/business/venues/search?q=Harbor')));
  assert.equal(el('bzClaimSearchResults').hidden, false);
  const firstOption = el('bzClaimSearchResults').querySelector('.bz-search-item');
  assert.ok(firstOption);
  firstOption.click();
  assert.equal(el('bzClaimVenueId').value, owner.venue_id);
  assert.equal(el('bzClaimSearchResults').hidden, true);
});

test('owner dashboard Events tab loads, creates, and cancels venue events', async t => {
  let eventsList = [];
  const { w, calls, el } = mountBusiness(t, {
    storage: { sl_biz_token: 'biz-tok' },
    handle: c => {
      if (c.path.startsWith('/api/business/events') && c.method === 'GET') return reply({ events: eventsList });
      if (c.path.startsWith('/api/business/events') && c.method === 'POST') {
        const created = { id: '22222222-2222-4222-8222-222222222222', ...c.body, lat: 42.3519, lng: -71.0445 };
        eventsList = [created];
        return reply({ ok: true, event: created }, 201);
      }
      if (c.path.startsWith('/api/business/events/') && c.method === 'DELETE') {
        eventsList = [];
        return reply({ ok: true, deleted: '22222222-2222-4222-8222-222222222222' });
      }
      return undefined;
    },
  });
  w.SLBizDashboard = () => { el('bizDashboard').classList.add('active'); };
  await w.SLBizAccess.restore();
  await tick(10);

  w.document.querySelector('.bd-tab[data-panel="events"]').click();
  await tick(10);
  assert.ok(calls.some(c => c.path.includes('/api/business/events') && c.method === 'GET'));

  el('bdNewEvent').click();
  el('bdEventTitle').value = 'Seaport Jazz Trio';
  el('bdEventDate').value = '2026-12-28';
  el('bdEventStart').value = '20:00';
  el('bdEventCategory').value = 'Live Music';
  el('bdEventForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await tick(20);

  assert.match(el('bdEventsList').textContent, /Seaport Jazz Trio/);
  assert.match(el('bdEventsList').textContent, /Map pin active/);

  el('bdEventsList').querySelector('.bd-event-del').click();
  await tick(20);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.path.includes('/api/business/events/22222222')));
});
