'use strict';
// Frontend tests for self-reported "Mark reserved" tracking on plan stops.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.resolve(__dirname, '../frontend/js/sl-connected-plans.js'), 'utf8');
const rid = 'a0000000-abcd-4000-8000-000000000010';
const V1 = 'd0000000-abcd-4000-8000-000000000011';
const V2 = 'd0000000-abcd-4000-8000-000000000012';
const tick = () => new Promise((r) => setTimeout(r, 30));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const XSS = '"><img src=x onerror=alert(1)>';

function makeRoom(over = {}) {
  return {
    id: rid, name: 'Back Bay Night Out', description: '', event_date: '2026-12-20', revision: 3, state: 'planning',
    is_owner: true, owner_name: 'Alex Host', owner_rsvp_status: 'going', my_rsvp: 'going',
    rsvp_summary: { going: 1, maybe: 0, cant_go: 0, pending: 0, total: 1 }, selected_venue_id: null, members: [],
    options: [
      { venue_id: V1, name: 'Fictional Oyster House', type: 'restaurant', neighborhood: 'Back Bay', address: '123 Newbury St', city: 'Boston', is_active: true,
        yes_count: 0, maybe_count: 0, no_count: 0, start_time: '19:00', note: '', reservation_url: 'https://resy.com/cities/bos/fictional-oyster', reservation_provider: 'Resy',
        reservation_tracking_available: true, reservation_status: null },
      { venue_id: V2, name: 'Fictional Jazz Room', type: 'bar', neighborhood: 'South End', address: '200 Tremont St', city: 'Boston', is_active: true,
        yes_count: 0, maybe_count: 0, no_count: 0, start_time: '21:00', note: '', reservation_url: 'https://www.opentable.com/r/fictional-jazz', reservation_provider: 'OpenTable',
        reservation_tracking_available: true, reservation_status: 'reserved', reservation_code: 'ABC123', reservation_time: '21:15', reservation_party_size: 4,
        reservation_booked_provider: 'OpenTable', reservation_confirmed_by_name: 'Sam Friend', reservation_confirmed_by_handle: 'samf' },
    ],
    ...over,
  };
}

async function setup(t, { room = makeRoom(), failSave = false } = {}) {
  const d = new JSDOM('<!doctype html><main id="slConnectedPlans"></main>', { url: 'https://scenelink.test/plan-with-friends?room_id=' + rid, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = d.window;
  t.after(() => w.close());
  const calls = [], downloads = [];
  const state = { room: structuredClone(room) };
  w.confirm = () => true;
  w.Blob = class TestBlob { constructor(parts) { this.parts = parts; } text() { return Promise.resolve(this.parts.join('')); } };
  w.URL.createObjectURL = (blob) => { downloads.push(blob); return 'blob:test'; };
  w.URL.revokeObjectURL = () => {};
  const request = async (p, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(JSON.stringify(opts.body)) : undefined;
    calls.push({ path: p, method, body });
    if (p.startsWith('/rooms?')) return { rooms: [{ id: rid, name: state.room.name, state: state.room.state, revision: state.room.revision, is_owner: true }], has_more: false };
    if (p === '/rooms/invitations') return { invitations: [] };
    if (p.startsWith('/friends?')) return { friends: [] };
    if (p === '/friends/pending') return { incoming: [], outgoing: [] };
    if (p.startsWith('/events/rsvps/mine')) return { rsvps: [], has_more: false };
    if (p === '/rooms/' + rid && method === 'GET') return { room: structuredClone(state.room) };
    const m = /^\/rooms\/([^/]+)\/options\/([^/]+)\/reservation$/.exec(p);
    if (m && method === 'PUT') {
      if (failSave) throw Object.assign(new Error('Reservation save failed'), { status: 500 });
      const stop = state.room.options.find(o => o.venue_id === m[2]);
      if (body.reserved) {
        Object.assign(stop, { reservation_status: 'reserved', reservation_code: body.confirmation_code, reservation_time: body.reservation_time, reservation_party_size: body.party_size,
          reservation_booked_provider: body.provider, reservation_confirmed_by_name: 'Alex Host' });
      } else {
        Object.assign(stop, { reservation_status: null, reservation_code: null, reservation_time: null, reservation_party_size: null, reservation_booked_provider: null, reservation_confirmed_by_name: null });
      }
      state.room.revision++;
      return { ok: true, revision: state.room.revision, reserved: body.reserved, stop: structuredClone(stop) };
    }
    throw Object.assign(new Error('Unexpected ' + method + ' ' + p), { status: 500 });
  };
  w.SLConnected = { esc, token: () => 'tok', user: () => ({ id: 'u' }), uuid: () => rid, request, once: (_k, fn) => fn() };
  w.SLVenueData = { list: async () => ({ venues: [], has_more: false }) };
  w.SLLeaflet = { core: async () => { throw new Error('no map'); }, load: async () => { throw new Error('no map'); } };
  w.eval(source);
  await tick(); await tick();
  const el = (s) => w.document.querySelector(s);
  const click = async (s) => { const x = typeof s === 'string' ? el(s) : s; assert(x, 'Missing ' + s); x.click(); await tick(); await tick(); await tick(); };
  const submit = async (form) => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await tick(); await tick(); await tick(); };
  return { w, calls, downloads, state, el, click, submit };
}

const stopSel = (v) => '.slp-stop[data-stop="' + v + '"]';

test('stops show Mark booked and a Booked badge with details, Edit and Clear; external Reserve link is labeled external', async (t) => {
  const h = await setup(t);
  assert(h.el(stopSel(V1) + ' [data-act="mark-reserved"]'), 'unreserved stop offers Mark booked');
  assert.equal(h.el(stopSel(V1) + ' .slp-resv-badge'), null);
  const done = h.el(stopSel(V2));
  assert.equal(done.querySelector('.slp-resv-badge'), null);
  assert.equal(done.querySelector('.slp-resv-details').textContent, 'OpenTable · 9:15 PM · Party of 4 · Conf #ABC123');
  assert.match(done.querySelector('a.slp-reserve-btn').textContent, /View on OpenTable/);
  assert(done.querySelector('[data-act="edit-reservation"]'));
  assert(done.querySelector('[data-act="clear-reservation"]'));
  assert.equal(done.querySelector('[data-act="mark-reserved"]'), null);

  const link = h.el(stopSel(V1) + ' a.slp-reserve-btn');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.match(link.getAttribute('aria-label'), /external link/);
  assert.match(link.getAttribute('aria-label'), /Resy/);
  assert.match(link.textContent, /Book on Resy/);
  assert.equal(link.querySelector('.slp-ext-tag'), null);
});

test('Mark reserved opens an inline form prefilled from the stop time; saving PUTs details and shows the badge', async (t) => {
  const h = await setup(t);
  await h.click(stopSel(V1) + ' [data-act="mark-reserved"]');
  const form = h.el(stopSel(V1) + ' form.slp-resv-form');
  assert(form, 'inline form opens');
  assert.equal(form.elements.reservation_time.value, '19:00');
  assert.equal(form.elements.provider.value, 'Resy');
  assert.match(form.textContent, /We’re booked/);
  form.elements.confirmation_code.value = 'R-778';
  form.elements.party_size.value = '3';
  await h.submit(form);
  const put = h.calls.find(c => c.method === 'PUT' && c.path.endsWith('/reservation'));
  assert.equal(put.path, '/rooms/' + rid + '/options/' + V1 + '/reservation');
  assert.deepEqual(put.body, { reserved: true, confirmation_code: 'R-778', reservation_time: '19:00', party_size: 3, provider: 'Resy', revision: 3 });
  assert.equal(h.el(stopSel(V1) + ' form.slp-resv-form'), null, 'form closes after save');
  assert.equal(h.el(stopSel(V1) + ' .slp-resv-badge'), null);
  assert.match(h.el('#slPlanToast').textContent, /Marked booked/);
  assert.equal(h.el(stopSel(V1) + ' .slp-resv-details').textContent, 'Resy · 7:00 PM · Party of 3 · Conf #R-778');
});

test('Edit prefills saved details and saves changes; Clear sends reserved:false and restores Mark reserved', async (t) => {
  const h = await setup(t);
  await h.click(stopSel(V2) + ' [data-act="edit-reservation"]');
  const form = h.el(stopSel(V2) + ' form.slp-resv-form');
  assert.equal(form.elements.confirmation_code.value, 'ABC123');
  assert.equal(form.elements.reservation_time.value, '21:15');
  assert.equal(form.elements.party_size.value, '4');
  assert.equal(form.elements.provider.value, 'OpenTable');
  form.elements.party_size.value = '5';
  form.elements.confirmation_code.value = 'NEW42';
  await h.submit(form);
  const edit = h.calls.find(c => c.method === 'PUT' && c.path.endsWith('/reservation'));
  assert.deepEqual(edit.body, { reserved: true, confirmation_code: 'NEW42', reservation_time: '21:15', party_size: 5, provider: 'OpenTable', revision: 3 });
  assert.equal(h.el(stopSel(V2) + ' .slp-resv-details').textContent, 'OpenTable · 9:15 PM · Party of 5 · Conf #NEW42');

  await h.click(stopSel(V2) + ' [data-act="clear-reservation"]');
  const clear = h.calls.filter(c => c.method === 'PUT' && c.path.endsWith('/reservation')).pop();
  assert.deepEqual(clear.body, { reserved: false, revision: 4 });
  assert.equal(h.el(stopSel(V2) + ' .slp-resv-badge'), null);
  assert(h.el(stopSel(V2) + ' [data-act="mark-reserved"]'));
});

test('client validation rejects bad party size without calling the API; failed save reports the error', async (t) => {
  const h = await setup(t);
  await h.click(stopSel(V1) + ' [data-act="mark-reserved"]');
  const form = h.el(stopSel(V1) + ' form.slp-resv-form');
  form.elements.party_size.value = '0';
  await h.submit(form);
  assert.equal(h.calls.filter(c => c.method === 'PUT').length, 0);
  assert.match(h.el('#slPlanStatus').textContent, /Party size must be a whole number from 1 to 99/);

  const bad = await setup(t, { failSave: true });
  await bad.click(stopSel(V1) + ' [data-act="mark-reserved"]');
  await bad.submit(bad.el(stopSel(V1) + ' form.slp-resv-form'));
  assert.match(bad.el('#slPlanStatus').textContent, /Reservation save failed/);
  assert.equal(bad.el(stopSel(V1) + ' .slp-resv-badge'), null);
});

test('Cancel and Escape close the inline form without saving', async (t) => {
  const h = await setup(t);
  await h.click(stopSel(V1) + ' [data-act="mark-reserved"]');
  await h.click(stopSel(V1) + ' [data-act="cancel-reservation"]');
  assert.equal(h.el('form.slp-resv-form'), null);
  await h.click(stopSel(V1) + ' [data-act="mark-reserved"]');
  const input = h.el(stopSel(V1) + ' input[name="confirmation_code"]');
  input.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tick();
  assert.equal(h.el('form.slp-resv-form'), null);
  assert.equal(h.calls.filter(c => c.method === 'PUT').length, 0);
});

test('reservation strings are escaped in the badge, form and confirmer name (XSS)', async (t) => {
  const room = makeRoom();
  Object.assign(room.options[1], { reservation_code: XSS, reservation_booked_provider: '<script>alert(2)<\/script>', reservation_confirmed_by_name: '<b>Evil</b>' });
  const h = await setup(t, { room });
  const done = h.el(stopSel(V2));
  assert.equal(done.querySelectorAll('img, script, b').length, 0);
  assert.match(done.querySelector('.slp-resv-details').textContent, /Conf #"><img/);
  await h.click(stopSel(V2) + ' [data-act="edit-reservation"]');
  const form = h.el(stopSel(V2) + ' form.slp-resv-form');
  assert.equal(form.querySelectorAll('img, script').length, 0);
  assert.equal(form.elements.confirmation_code.value, XSS);
  assert.equal(form.elements.provider.value, '<script>alert(2)<\/script>');
});

test('a booked plan keeps Edit and Clear in the stop overflow menu', async (t) => {
  const room = makeRoom({ state: 'confirmed', selected_venue_id: V2 });
  room.options[1].slug = 'fictional-jazz-room';
  room.options[1].photo_url = null;
  const h = await setup(t, { room });
  assert.match(h.el('.slp-book-note').textContent, /Booked by Sam Friend on OpenTable/);
  assert.equal(h.el('.slp-hero [data-act="edit-reservation"]'), null);
  assert.equal(h.el('.slp-hero [data-act="clear-reservation"]'), null);
  assert.equal(h.el('.slp-resv-actions'), null);
  assert(h.el(stopSel(V2) + ' .slp-more-menu [data-act="edit-reservation"]'));
  assert(h.el(stopSel(V2) + ' .slp-more-menu [data-act="clear-reservation"]'));
  assert.equal(h.el('.slp-venue-card')?.getAttribute('href'), '/venues/fictional-jazz-room');
  assert.match(h.el('.slp-venue-card').textContent, /Fictional Jazz Room/);
  assert.match(h.el('.slp-venue-card').textContent, /South End/);
  assert(h.el('.slp-venue-photo--empty'));
});

test('tracking controls are hidden when the API reports tracking unavailable or the plan is cancelled', async (t) => {
  const room = makeRoom();
  room.options.forEach(o => { o.reservation_tracking_available = false; });
  const h = await setup(t, { room });
  assert.equal(h.el('.slp-resv'), null);
  const c = await setup(t, { room: makeRoom({ state: 'cancelled' }) });
  assert.equal(c.el('.slp-resv'), null);
});

test('client .ics itinerary includes saved reservation details for reserved stops', async (t) => {
  const h = await setup(t);
  await h.click('[data-act="export-ics"]');
  assert.equal(h.downloads.length, 1);
  const ics = (await h.downloads[0].text()).replace(/\r\n /g, '');
  assert.match(ics, /2\. 21:00 Fictional Jazz Room \(200 Tremont St\) \(Reserved · OpenTable · 21:15 · Party of 4 · Conf #ABC123\)/);
  assert.match(ics, /1\. 19:00 Fictional Oyster House \(123 Newbury St\)\\n/);
});
