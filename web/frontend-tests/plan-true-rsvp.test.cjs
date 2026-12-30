'use strict';
// Frontend tests for Track B: Plan-level RSVP bar, headcounts, .ics calendar export,
// share sheet/fallback, clickable event stop + event RSVP sync, Event RSVPs tab, and Reserve links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.resolve(__dirname, '../frontend/js/sl-connected-plans.js'), 'utf8');
const rid = 'a0000000-abcd-4000-8000-000000000010';
const V1 = 'd0000000-abcd-4000-8000-000000000011';
const V2 = 'd0000000-abcd-4000-8000-000000000012';
const EV = 'e0000000-abcd-4000-8000-000000000011';
const U_OWNER = '10000000-abcd-4000-8000-000000000001';
const U_FRIEND = '10000000-abcd-4000-8000-000000000002';
const tick = () => new Promise((r) => setTimeout(r, 30));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function makeRoom(over = {}) {
  return {
    id: rid,
    name: 'Back Bay Night Out',
    description: 'Dinner and live music',
    event_date: '2026-12-20',
    revision: 3,
    state: 'confirmed',
    is_owner: true,
    owner_name: 'Alex Host',
    owner_rsvp_status: 'going',
    my_rsvp: 'going',
    rsvp_summary: { going: 2, maybe: 1, cant_go: 0, pending: 0, total: 3 },
    selected_venue_id: V1,
    members: [
      { id: U_FRIEND, status: 'accepted', rsvp_status: 'going', display_name: 'Sam Friend', username: 'samf' },
      { id: '10000000-abcd-4000-8000-000000000003', status: 'accepted', rsvp_status: 'maybe', display_name: 'Jordan Maybe', username: 'jordanm' },
    ],
    options: [
      {
        venue_id: V1, name: 'Fictional Oyster House', type: 'restaurant', neighborhood: 'Back Bay',
        address: '123 Newbury St', city: 'Boston', is_active: true, lat: 42.35, lng: -71.07,
        yes_count: 2, maybe_count: 1, no_count: 0, my_vote: 'yes', start_time: '19:00', note: 'Corner booth',
        reservation_url: 'https://resy.com/cities/bos/fictional-oyster', reservation_provider: 'Resy',
      },
      {
        venue_id: V2, name: 'Fictional Jazz Room', type: 'bar', neighborhood: 'South End',
        address: '200 Tremont St', city: 'Boston', is_active: true, lat: 42.345, lng: -71.068,
        yes_count: 2, maybe_count: 0, no_count: 0, my_vote: 'yes', start_time: '21:00', note: '',
        event_id: EV, event_title: 'Late Night Quartet', event_date: '2026-12-20', event_start_time: '21:00:00',
        my_event_rsvp: null,
        reservation_url: 'https://www.opentable.com/r/fictional-jazz', reservation_provider: 'OpenTable',
      },
    ],
    ...over,
  };
}

async function setup(t, { room = makeRoom(), myEventRsvps = [], failRsvp = false, nativeShare = false, holdRsvp = null } = {}) {
  const d = new JSDOM('<!doctype html><main id="slConnectedPlans"></main>', {
    url: 'https://scenelink.test/plan-with-friends?room_id=' + rid,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = d.window;
  t.after(() => w.close());
  const calls = [], copied = [], tracked = [], shared = [], downloads = [];
  const state = { room: structuredClone(room), rsvps: structuredClone(myEventRsvps) };

  Object.defineProperty(w, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (x) => { copied.push(x); } }, configurable: true });
  if (nativeShare) Object.defineProperty(w.navigator, 'share', { value: async (p) => { shared.push(p); }, configurable: true });

  w.Blob = class TestBlob { constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; } text() { return Promise.resolve(this.parts.join('')); } };
  w.URL.createObjectURL = (blob) => { downloads.push(blob); return 'blob:scenelink-test-ics'; };
  w.URL.revokeObjectURL = () => {};
  w.SLTrack = { track: (ev, props) => tracked.push({ ev, props }), flush: () => {} };

  const request = async (p, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(JSON.stringify(opts.body)) : undefined;
    calls.push({ path: p, method, body });
    if (p.startsWith('/rooms?')) return { rooms: [{ id: state.room.id, name: state.room.name, state: state.room.state, event_date: state.room.event_date, revision: state.room.revision, is_owner: state.room.is_owner, going_count: state.room.rsvp_summary.going, my_rsvp: state.room.my_rsvp }], has_more: false };
    if (p === '/rooms/invitations') return { invitations: [] };
    if (p.startsWith('/friends?')) return { friends: [] };
    if (p === '/friends/pending') return { incoming: [], outgoing: [] };
    if (p.startsWith('/events/rsvps/mine')) return { rsvps: structuredClone(state.rsvps), has_more: false };
    if (p === '/rooms/' + rid && method === 'GET') return { room: structuredClone(state.room) };
    if (p === '/rooms/' + rid + '/rsvp' && method === 'PUT') {
      if (holdRsvp) await holdRsvp;
      if (failRsvp) throw Object.assign(new Error('RSVP failed'), { status: 500 });
      state.room.owner_rsvp_status = body.status;
      state.room.my_rsvp = body.status;
      state.room.revision++;
      const sum = { going: body.status === 'going' ? 2 : 1, maybe: body.status === 'maybe' ? 2 : 1, cant_go: body.status === 'declined' ? 1 : 0, pending: 0, total: 3 };
      state.room.rsvp_summary = sum;
      return { ok: true, status: body.status, my_rsvp: body.status, owner_rsvp_status: body.status, rsvp_summary: sum, members: state.room.members, revision: state.room.revision };
    }
    const evMatch = /^\/events\/([^/]+)\/rsvp$/.exec(p);
    if (evMatch && method === 'PUT') {
      const evId = evMatch[1];
      const stop = state.room.options.find(o => o.event_id === evId);
      if (stop) stop.my_event_rsvp = body.status;
      const ex = state.rsvps.find(x => x.event_id === evId);
      if (ex) ex.status = body.status;
      else state.rsvps.push({ event_id: evId, status: body.status, event_available: true, title: 'Late Night Quartet', date: '2026-12-20', start_time: '21:00:00', venue_name: 'Fictional Jazz Room', neighborhood: 'South End' });
      return { rsvp: { event_id: evId, status: body.status }, my_rsvp: body.status, my_rsvp_revision: 1 };
    }
    if (evMatch && method === 'DELETE') {
      state.rsvps = state.rsvps.filter(x => x.event_id !== evMatch[1]);
      return { ok: true, removed: true };
    }
    throw Object.assign(new Error('Unexpected ' + method + ' ' + p), { status: 500 });
  };

  w.SLConnected = { esc, token: () => 'tok', user: () => ({ id: U_OWNER }), uuid: () => rid, request, once: (_k, fn) => fn() };
  w.SLVenueData = { list: async () => ({ venues: [], has_more: false }) };
  w.SLLeaflet = { core: async () => { throw new Error('no map in jsdom'); }, load: async () => { throw new Error('no map in jsdom'); } };

  w.eval(source);
  await tick(); await tick();
  const el = (s) => w.document.querySelector(s);
  const all = (s) => [...w.document.querySelectorAll(s)];
  const click = async (s) => { const x = typeof s === 'string' ? el(s) : s; assert(x, 'Missing ' + s); x.click(); await tick(); await tick(); };
  return { w, calls, copied, tracked, shared, downloads, el, all, click };
}

test('plan RSVP bar updates headcount optimistically, reconciles with server, and rolls back on error', async (t) => {
  const h = await setup(t);
  assert.match(h.el('#slHeadcountPill').textContent, /2 Going · 1 Maybe/);
  assert.equal(h.el('[data-act="plan-rsvp"][data-status="going"]').getAttribute('aria-pressed'), 'true');

  await h.click('[data-act="plan-rsvp"][data-status="maybe"]');
  const put = h.calls.find(c => c.path === '/rooms/' + rid + '/rsvp' && c.method === 'PUT');
  assert.deepEqual(put.body, { status: 'maybe' });
  assert.match(h.el('#slHeadcountPill').textContent, /1 Going · 2 Maybe/);
  assert.equal(h.el('[data-act="plan-rsvp"][data-status="maybe"]').getAttribute('aria-pressed'), 'true');

  const hFail = await setup(t, { failRsvp: true });
  await hFail.click('[data-act="plan-rsvp"][data-status="declined"]');
  assert.match(hFail.el('#slHeadcountPill').textContent, /2 Going · 1 Maybe/, 'headcount rolls back on failure');
  assert.match(hFail.el('#slPlanStatus').textContent, /RSVP failed/);
});

test('Add to Calendar downloads a valid RFC 5545 .ics file and Share works with native or clipboard fallback', async (t) => {
  const h = await setup(t);
  await h.click('[data-act="export-ics"]');
  assert.equal(h.downloads.length, 1);
  const icsText = await h.downloads[0].text();
  assert.match(icsText, /BEGIN:VCALENDAR/);
  assert.match(icsText, /SUMMARY:Back Bay Night Out/);
  assert.match(icsText, /LOCATION:Fictional Oyster House/);
  assert.match(icsText, /Late Night Quartet/);

  await h.click('[data-act="share-plan"]');
  assert.deepEqual(h.copied, ['https://scenelink.test/plan-with-friends?room_id=' + rid]);

  const hShare = await setup(t, { nativeShare: true });
  await hShare.click('[data-act="share-plan"]');
  assert.equal(hShare.shared.length, 1);
  assert.equal(hShare.shared[0].title, 'Back Bay Night Out');
});

test('event stop chip links to /events/:id, one-tap Event RSVP writes to /events/:id/rsvp and syncs with Event RSVPs tab', async (t) => {
  const h = await setup(t);
  const evLink = h.el('a.slp-event-link');
  assert(evLink, 'Event chip should be a clickable link');
  assert.equal(evLink.getAttribute('href'), '/events/' + EV);

  await h.click('[data-act="event-rsvp"][data-event="' + EV + '"][data-status="going"]');
  const put = h.calls.find(c => c.path === '/events/' + EV + '/rsvp' && c.method === 'PUT');
  assert.deepEqual(put.body, { status: 'going' });
  assert.equal(h.el('[data-act="event-rsvp"][data-event="' + EV + '"][data-status="going"]').getAttribute('aria-pressed'), 'true');

  // Switch to Event RSVPs tab and confirm synced event appears and can be removed
  await h.click('[data-act="switch-tab"][data-tab="rsvps"]');
  assert.match(h.el('#slPlanContent').textContent, /Late Night Quartet/);
  assert.equal(h.el('.slp-ev-title').getAttribute('href'), '/events/' + EV);
  await h.click('[data-act="remove-event-rsvp"][data-event="' + EV + '"]');
  assert(h.calls.some(c => c.path === '/events/' + EV + '/rsvp' && c.method === 'DELETE'));
  assert.match(h.el('#slPlanContent').textContent, /No event RSVPs yet/);
});

test('selected venue banner and stops render high-contrast outbound Reserve buttons and track booking clicks', async (t) => {
  const h = await setup(t);
  const bannerBtn = h.el('.slp-selected-banner a.slp-reserve-btn');
  assert(bannerBtn, 'Selected venue banner should show Reserve button');
  assert.equal(bannerBtn.getAttribute('href'), 'https://resy.com/cities/bos/fictional-oyster');
  assert.equal(bannerBtn.getAttribute('target'), '_blank');
  assert.equal(bannerBtn.getAttribute('rel'), 'noopener noreferrer');
  assert.match(bannerBtn.textContent, /Reserve · Resy/);

  const stopBtns = h.all('.slp-stop a.slp-reserve-btn');
  assert.equal(stopBtns.length, 2);
  assert.equal(stopBtns[1].getAttribute('href'), 'https://www.opentable.com/r/fictional-jazz');
  assert.match(stopBtns[1].textContent, /Reserve · OpenTable/);

  // Clicking fires booking_click analytics
  stopBtns[0].addEventListener('click', (e) => e.preventDefault());
  stopBtns[0].click();
  assert.deepEqual(JSON.parse(JSON.stringify(h.tracked)), [{ ev: 'website_click', props: { venue_id: V1 } }]);
});

test('rapid plan RSVP taps cannot send an out-of-order second request', async t => {
  let finish;
  const holdRsvp=new Promise(resolve=>{finish=resolve;});
  const h=await setup(t,{holdRsvp});
  h.el('[data-act="plan-rsvp"][data-status="maybe"]').click();
  const next=h.el('[data-act="plan-rsvp"][data-status="declined"]');
  assert.equal(next.disabled,true);
  next.click();
  assert.equal(h.calls.filter(c=>c.method==='PUT'&&c.path==='/rooms/'+rid+'/rsvp').length,1);
  finish(); await tick(); await tick();
  assert.equal(h.el('[data-act="plan-rsvp"][data-status="maybe"]').getAttribute('aria-pressed'),'true');
  assert.equal(h.el('[data-act="plan-rsvp"][data-status="declined"]').disabled,false);
});
