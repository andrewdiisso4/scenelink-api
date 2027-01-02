'use strict';
// Plan builder UI: ordered stops, times/notes, search+add (venues and events), reorder, share, delete, empty/error states.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.resolve(__dirname, '../frontend/js/sl-connected-plans.js'), 'utf8');
const rid = 'a0000000-abcd-4000-8000-000000000001';
const V1 = 'd0000000-abcd-4000-8000-000000000001', V2 = 'd0000000-abcd-4000-8000-000000000002', V3 = 'd0000000-abcd-4000-8000-000000000003';
const EV = 'e0000000-abcd-4000-8000-000000000001';
const tick = () => new Promise((r) => setTimeout(r, 25));
const error = (message, status, code) => Object.assign(new Error(message), { status, code });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stop = (id, name, extra = {}) => ({ venue_id: id, name, type: 'bar', neighborhood: 'Back Bay', is_active: true, lat: 42.35, lng: -71.07, yes_count: 0, maybe_count: 0, no_count: 0, my_vote: null, start_time: null, note: '', event_id: null, ...extra });
const baseRoom = (over = {}) => ({ id: rid, name: 'Friday night', description: '', event_date: '2026-12-11', revision: 4, state: 'planning', is_owner: true, owner_name: 'Fictional owner', members: [], options: [], selected_venue_id: null, ...over });

async function harness(t, { room = baseRoom(), owner = true, venues = [], events = [], failSearch = false, clipboard = true, confirm = true } = {}) {
  const d = new JSDOM('<!doctype html><main id="slConnectedPlans"></main>', { url: 'https://scenelink.test/plan-with-friends?room_id=' + rid, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = d.window; t.after(() => w.close());
  const calls = [], state = { room: structuredClone(room), confirm }, copied = [];
  Object.defineProperty(w, 'isSecureContext', { value: true, configurable: true });
  if (clipboard) Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (x) => { copied.push(x); } }, configurable: true });
  const request = async (p, opts = {}) => {
    const call = { path: p, method: opts.method || 'GET', body: opts.body ? JSON.parse(JSON.stringify(opts.body)) : undefined }; calls.push(call);
    const r = state.room;
    if (p.startsWith('/rooms?')) return { rooms: r ? [{ id: r.id, name: r.name, state: r.state, event_date: r.event_date, revision: r.revision, is_owner: owner }] : [], has_more: false };
    if (p === '/rooms/invitations') return { invitations: [] };
    if (p.startsWith('/friends?')) return { friends: [] };
    if (p === '/friends/pending') return { incoming: [], outgoing: [] };
    if (p.startsWith('/events?')) { if (failSearch) throw error('Event search is down', 503); return { events }; }
    const m = /^\/rooms\/([^/]+)(.*)$/.exec(p); if (!m) throw error('Unexpected ' + p, 500);
    const s = m[2], b = opts.body || {}, method = opts.method || 'GET';
    if (!r) throw error('Plan unavailable', 404);
    if (s === '' && method === 'GET') return { room: { ...structuredClone(r), is_owner: owner } };
    if (s === '' && method === 'DELETE') { if (b.revision !== r.revision) throw error('stale', 409, 'STALE_ROOM'); state.room = null; return { ok: true }; }
    if (s === '/order') {
      if (b.revision !== r.revision) throw error('This plan changed. Refresh before trying again.', 409, 'STALE_ROOM');
      r.options = b.venue_ids.map((id, i) => ({ ...r.options.find((o) => o.venue_id === id), position: i + 1 })); r.revision++; return { ok: true, revision: r.revision };
    }
    let mm = /^\/options\/([^/]+)\/stop$/.exec(s);
    if (mm) { const o = r.options.find((x) => x.venue_id === mm[1]); o.start_time = b.start_time; o.note = b.note; r.revision++; return { ok: true, revision: r.revision }; }
    mm = /^\/options\/([^/]+)$/.exec(s);
    if (mm && method === 'PUT') { if (!r.options.some((o) => o.venue_id === mm[1])) r.options.push(stop(mm[1], 'Added ' + mm[1].slice(-2), { event_id: b.event_id || null, event_title: b.event_id ? 'Added event' : undefined })); r.revision++; return { ok: true, revision: r.revision }; }
    if (mm && method === 'DELETE') { r.options = r.options.filter((o) => o.venue_id !== mm[1]); r.revision++; return { ok: true, revision: r.revision }; }
    throw error('Unexpected ' + p, 500);
  };
  w.SLConnected = { token: () => 'FICTIONAL', esc, request, once: (k, fn) => fn() };
  w.SLVenueData = { list: async ({ q }) => { if (failSearch) throw error('Venue search is down', 503); return { venues: venues.filter((v) => v.name.toLowerCase().includes(q.toLowerCase())), has_more: false }; } };
  w.confirm = () => state.confirm;
  w.eval(source); await tick(); await tick();
  const el = (s) => w.document.querySelector(s), all = (s) => [...w.document.querySelectorAll(s)];
  const click = async (s) => { const x = typeof s === 'string' ? el(s) : s; assert(x, 'Missing ' + s); x.click(); await tick(); await tick(); };
  const search = async (kind, q) => { const f = el('#slVenueSearchForm'); f.elements.kind.value = kind; el('#slPlanVenueSearch').value = q; f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await tick(); await tick(); };
  return { w, state, calls, copied, el, all, click, search };
}
const names = (h) => h.all('.slp-stop h4').map((x) => x.textContent);

test('itinerary shows numbered stops with time, note and linked event; owner sees ordering tools', async (t) => {
  const room = baseRoom({ options: [stop(V1, 'Harbor <b>Bar</b>', { start_time: '19:30', note: 'Meet at the bar', event_id: EV, event_title: 'Live Jazz', event_date: '2026-12-11' }), stop(V2, 'Second Stop')] });
  const h = await harness(t, { room });
  assert.deepEqual(names(h), ['Harbor <b>Bar</b>', 'Second Stop']);
  assert(!h.el('.slp-stop h4 b'), 'names are escaped');
  assert.deepEqual(h.all('.slp-num').map((x) => x.textContent), ['1', '2']);
  const first = h.el('.slp-stop');
  assert.match(first.querySelector('.slp-time').textContent, /7:30 PM/);
  assert.match(first.querySelector('.slp-event').textContent, /Live Jazz/);
  assert.match(first.textContent, /Meet at the bar/);
  assert(h.el('[data-act=move-up][data-venue="' + V1 + '"]').disabled, 'first stop cannot move up');
  assert(!h.el('[data-act=move-down][data-venue="' + V1 + '"]').disabled);
  assert(h.el('[data-act=move-down][data-venue="' + V2 + '"]').disabled, 'last stop cannot move down');
  assert(h.el('#slPlanMap'), 'plan map region exists');
  assert.match(h.el('#slItinTitle').textContent, /2 stops/);
});

test('members who are not the owner cannot reorder, edit or delete', async (t) => {
  const room = baseRoom({ is_owner: false, options: [stop(V1, 'One'), stop(V2, 'Two')] });
  const h = await harness(t, { room, owner: false });
  for (const a of ['move-up', 'move-down', 'edit-stop', 'remove-option', 'delete-room', 'decide']) assert(!h.el('[data-act=' + a + ']'), a);
  assert(h.el('[data-act=leave-room]'));
  assert(h.el('[data-act=vote]'), 'members can still vote');
});

test('empty plan explains what to do and search is available', async (t) => {
  const h = await harness(t);
  assert.match(h.el('.slp-empty').textContent, /No stops yet/);
  assert(h.el('#slVenueSearchForm'));
  assert.equal(h.el('.slp-stops'), null);
});

test('moving a stop saves the complete order with the current revision and re-renders it', async (t) => {
  const h = await harness(t, { room: baseRoom({ options: [stop(V1, 'One'), stop(V2, 'Two'), stop(V3, 'Three')] }) });
  await h.click('[data-act=move-down][data-venue="' + V1 + '"]');
  const put = h.calls.find((c) => c.path.endsWith('/order'));
  assert.deepEqual(put.body, { venue_ids: [V2, V1, V3], revision: 4 });
  assert.deepEqual(names(h), ['Two', 'One', 'Three']);
  assert.match(h.el('#slPlanStatus').textContent, /order saved/i);
  await h.click('[data-act=move-up][data-venue="' + V3 + '"]');
  assert.deepEqual(names(h), ['Two', 'Three', 'One']);
});

test('a stale reorder is rejected by the server and the user sees a refresh message with fresh data', async (t) => {
  const h = await harness(t, { room: baseRoom({ options: [stop(V1, 'One'), stop(V2, 'Two')] }) });
  h.state.room.revision = 9; // someone else changed the plan
  await h.click('[data-act=move-down][data-venue="' + V1 + '"]');
  assert.match(h.el('#slPlanStatus').textContent, /plan changed/i);
  assert.deepEqual(names(h), ['One', 'Two'], 'order unchanged');
});

test('time and note: edit form saves, clears, and cancels without a request', async (t) => {
  const h = await harness(t, { room: baseRoom({ options: [stop(V1, 'One')] }) });
  await h.click('[data-act=edit-stop]');
  assert(h.el('#slStopForm')); assert.equal(h.w.document.activeElement.id, 'slStopTime');
  await h.click('[data-act=cancel-stop]');
  assert.equal(h.el('#slStopForm'), null);
  assert(!h.calls.some((c) => c.path.endsWith('/stop')));
  await h.click('[data-act=edit-stop]');
  h.el('#slStopTime').value = '20:15'; h.el('#slStopNote').value = '  Reserve under Sam '; 
  h.el('#slStopForm').dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  const put = h.calls.find((c) => c.path.endsWith('/stop'));
  assert.deepEqual(put.body, { start_time: '20:15', note: 'Reserve under Sam', revision: 4 });
  assert.match(h.el('.slp-time').textContent, /8:15 PM/); assert.match(h.el('.slp-note').textContent, /Reserve under Sam/);
});

test('venue search lists real results, add puts the venue in the plan; no-result and error states are shown', async (t) => {
  const h = await harness(t, { venues: [{ id: V1, name: 'Fictional Alehouse', neighborhood: 'Fenway', lat: 42.34, lng: -71.1 }] });
  await h.search('venue', 'ale');
  assert.match(h.el('#slPlanVenueResults').textContent, /Fictional Alehouse/);
  await h.click('#slPlanVenueResults [data-act=add-option]');
  assert.deepEqual(h.calls.find((c) => c.path === '/rooms/' + rid + '/options/' + V1).body, {});
  assert.equal(names(h).length, 1);
  await h.search('venue', 'zzz');
  assert.match(h.el('#slPlanVenueResults').textContent, /No venues match/);
});

test('event search only offers events at a SceneLink venue and sends event_id', async (t) => {
  const events = [{ id: EV, title: 'Live Jazz', date: '2026-12-11', start_time: '20:00:00', venue_id: V2, venue_name: 'Blue Room', lat: 42.35, lng: -71.06 }, { id: 'e0000000-abcd-4000-8000-000000000002', title: 'Pop-up with no venue', date: '2026-12-12', venue_id: null }];
  const h = await harness(t, { events });
  await h.search('event', 'jazz');
  const items = h.all('#slPlanVenueResults .sl-item');
  assert.equal(items.length, 2);
  assert(items[0].querySelector('[data-act=add-option][data-event="' + EV + '"]'));
  assert.match(items[0].textContent, /8:00 PM/);
  assert(!items[1].querySelector('[data-act=add-option]')); assert.match(items[1].textContent, /can.t be added/);
  await h.click(items[0].querySelector('[data-act=add-option]'));
  assert.deepEqual(h.calls.find((c) => c.path.endsWith('/options/' + V2)).body, { event_id: EV });
  assert.match(h.el('.slp-event').textContent, /Added event/);
});

test('search failures are reported, not swallowed', async (t) => {
  const h = await harness(t, { failSearch: true });
  await h.search('venue', 'bar');
  assert.match(h.el('#slPlanStatus').textContent, /Venue search is down/);
  await h.search('event', 'bar');
  assert.match(h.el('#slPlanStatus').textContent, /Event search is down/);
});

test('share: link points at this plan, never claims public access; copy link and itinerary text', async (t) => {
  const h = await harness(t, { room: baseRoom({ options: [stop(V1, 'One', { start_time: '18:00' }), stop(V2, 'Two', { event_title: 'Live Jazz', event_id: EV })] }) });
  assert.equal(h.el('#slPlanLink').value, 'https://scenelink.test/plan-with-friends?room_id=' + rid);
  assert.match(h.el('.slp-share').textContent, /never joins automatically/);
  await h.click('[data-act=copy-link]');
  assert.deepEqual(h.copied, ['https://scenelink.test/plan-with-friends?room_id=' + rid]);
  assert.match(h.el('#slShareStatus').textContent, /Link copied/);
  await h.click('[data-act=copy-itinerary]');
  assert.match(h.copied[1], /Friday night/); assert.match(h.copied[1], /1\. 6:00 PM One/); assert.match(h.copied[1], /2\. Two \(Back Bay\) — Live Jazz/); assert.match(h.copied[1], /not a reservation/);
});

test('share: copy failure gives a manual fallback message', async (t) => {
  const h = await harness(t, { clipboard: false });
  Object.defineProperty(h.w, 'isSecureContext', { value: false, configurable: true });
  await h.click('[data-act=copy-link]');
  assert.match(h.el('#slShareStatus').textContent, /Could not copy automatically/);
});

test('delete plan asks first; declining sends nothing, confirming deletes with the revision and returns to the list', async (t) => {
  const h = await harness(t, { room: baseRoom({ options: [stop(V1, 'One')] }), confirm: false });
  await h.click('[data-act=delete-room]');
  assert(!h.calls.some((c) => c.method === 'DELETE'));
  h.state.confirm = true;
  await h.click('[data-act=delete-room]');
  const del = h.calls.find((c) => c.method === 'DELETE');
  assert.equal(del.path, '/rooms/' + rid); assert.deepEqual(del.body, { revision: 4 });
  assert.match(h.el('#slPlanContent').textContent, /No private plans yet/);
  assert.equal(h.el('.slp-stops'), null);
});

test('no dead controls: every data-act in a rendered plan has a handler in the script', async (t) => {
  const h = await harness(t, { room: baseRoom({ options: [stop(V1, 'One'), stop(V2, 'Two')] }) });
  await h.click('[data-act=edit-stop]');
  const acts = new Set(h.all('[data-act]').map((b) => b.dataset.act));
  for (const a of acts) assert(source.includes("act==='" + a + "'") || source.includes("'" + a + "'") , 'handler missing for ' + a);
  assert(!/coming soon/i.test(source));
});
