'use strict';
// "Plan a night at [Venue]" hand-off: /plan-with-friends?venue_id=... shows the venue in the
// create-plan form and the created plan starts with that venue as Stop 1.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const read = (f) => fs.readFileSync(path.resolve(__dirname, '../frontend', f), 'utf8');
const source = read('js/sl-connected-plans.js');
const RID = 'a0000000-abcd-4000-8000-000000000009';
const CARM = 'd0000000-abcd-4000-8000-00000000ca11';
const tick = () => new Promise((r) => setTimeout(r, 25));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function open(t, { url = '/plan-with-friends?venue_id=' + CARM, signedIn = true, serverAddsStop = true, venueMissing = false } = {}) {
  const d = new JSDOM('<!doctype html><main id="slConnectedPlans"></main>', { url: 'https://scenelink.test' + url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = d.window; t.after(() => w.close());
  const calls = []; let room = null;
  const request = async (p, opts = {}) => {
    const method = opts.method || 'GET', body = opts.body ? JSON.parse(JSON.stringify(opts.body)) : undefined;
    calls.push({ path: p, method, body });
    if (p.startsWith('/venues/')) { if (venueMissing) throw Object.assign(new Error('Venue not found'), { status: 404 }); return { id: CARM, name: "Carmelina's", neighborhood: 'North End' }; }
    if (p.startsWith('/events/') && !p.includes('/rsvp')) return { event: { id: p.slice(8), title: 'Late Night Quartet', date: '2027-01-03', venue_id: CARM, venue_name: "Carmelina's", venue_neighborhood: 'North End' } };
    if (p.startsWith('/rooms/invite/')) return { invite: { room_id: RID, name: 'Row 34 night', owner_name: 'Journey Host', owner_avatar_url: null, event_date: '2027-01-03', start_time: '19:30', venue_name: 'Row 34', venue_neighborhood: 'Seaport', venue_type: 'restaurant', venue_slug: 'row-34', venue_photo_url: 'https://cdn.example.com/row34.jpg', going_count: 2, membership: null }, joins_automatically: false };
    if (p.startsWith('/rooms?')) return { rooms: room ? [{ id: room.id, name: room.name, state: 'planning', revision: 1, is_owner: true }] : [], has_more: false };
    if (p === '/rooms/invitations') return { invitations: [] };
    if (p.startsWith('/friends?')) return { friends: [] };
    if (p === '/friends/pending') return { incoming: [], outgoing: [] };
    if (p.startsWith('/events/rsvps')) return { rsvps: [] };
    if (p === '/rooms' && method === 'POST') {
      room = { id: RID, name: body.name, description: body.description, event_date: body.event_date, revision: 1, state: 'planning', is_owner: true, owner_name: 'QA', members: [], selected_venue_id: null,
        options: serverAddsStop && body.venue_id ? [{ venue_id: body.venue_id, name: "Carmelina's", neighborhood: 'North End', position: 1, yes_count: 0, maybe_count: 0, no_count: 0, my_vote: null, start_time: null, note: '' }] : [] };
      return { room: structuredClone(room) };
    }
    if (p === '/rooms/' + RID && method === 'GET') return { room: structuredClone(room) };
    const add = new RegExp('^/rooms/' + RID + '/options/([^/]+)$').exec(p);
    if (add && method === 'PUT') { const existing = room.options.find((o) => o.venue_id === add[1]); if (existing) { if (body && body.event_id) existing.event_id = body.event_id; } else room.options.push({ venue_id: add[1], name: "Carmelina's", position: 1, yes_count: 0, maybe_count: 0, no_count: 0, event_id: body && body.event_id || null }); return { ok: true, revision: 2 }; }
    if (p.startsWith('/rooms/' + RID + '/manage-members')) return { members: [] };
    throw Object.assign(new Error('Unexpected ' + method + ' ' + p), { status: 500 });
  };
  let token = signedIn ? 'FICTIONAL' : '';
  w.SLConnected = { token: () => token, esc, request, once: (k, fn) => fn() };
  w.SLVenueData = { detail: async (id) => { calls.push({ path: '/venues/' + id, method: 'GET' }); if (venueMissing) throw Object.assign(new Error('Venue not found'), { status: 404 }); return { id, name: "Carmelina's", neighborhood: 'North End' }; }, list: async () => ({ venues: [], has_more: false }) };
  w.eval(source);
  for (let i = 0; i < 6; i++) await tick();
  const el = (s) => w.document.querySelector(s);
  return { w, calls, el, all: (s) => [...w.document.querySelectorAll(s)], signIn: async () => { token = 'FICTIONAL'; w.dispatchEvent(new w.Event('sl-auth-changed')); for (let i = 0; i < 6; i++) await tick(); } };
}
async function createPlan(h, name) {
  const form = h.el('#slCreateRoom'); assert(form, 'create form');
  if (name !== undefined) form.querySelector('#slRoomName').value = name;
  form.dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true }));
  for (let i = 0; i < 8; i++) await tick();
}

test('saved-list "Plan" link carries the venue: the create form shows it and the new plan starts with it as Stop 1', async (t) => {
  const lists = read('js/sl-connected-lists.js');
  assert(lists.includes('/plan-with-friends?venue_id=') && lists.includes('Plan a night at '), 'saved lists Plan link carries venue_id');
  const h = await open(t);
  const carried = h.el('#slCarriedVenue');
  assert(carried, 'pre-selected venue is shown in the create-plan form');
  assert.match(carried.textContent, /Carmelina's/);
  assert.match(carried.textContent, /Stop 1/);
  assert.equal(h.el('#slRoomName').value, "Night at Carmelina's", 'plan name is prefilled from the venue');
  await createPlan(h);
  const post = h.calls.find((c) => c.path === '/rooms' && c.method === 'POST');
  assert(post, 'plan created');
  assert.equal(post.body.venue_id, CARM, 'venue_id is sent with plan creation');
  const stops = h.all('.slp-stop');
  assert.equal(stops.length, 1, 'created plan has exactly one stop, never 0');
  assert.equal(stops[0].dataset.stop, CARM);
  assert.match(h.el('#slPlanStatus').textContent, /Stop 1/);
  assert(!new URL(h.w.location.href).searchParams.has('venue_id'), 'hand-off is consumed after creation');
});

test('if the server does not return the stop, the client adds the carried venue before opening the plan', async (t) => {
  const h = await open(t, { serverAddsStop: false });
  await createPlan(h, 'Friday');
  assert(h.calls.some((c) => c.path === '/rooms/' + RID + '/options/' + CARM && c.method === 'PUT'), 'fallback add');
});

test('signed-out visitor sees the carried venue, and it survives signing in on the same page', async (t) => {
  const h = await open(t, { signedIn: false });
  assert(h.el('#slCarriedVenue'), 'venue shown while signed out');
  await h.signIn();
  assert.match(h.el('#slCarriedVenue').textContent, /Carmelina's/);
  await createPlan(h);
  assert.equal(h.calls.find((c) => c.path === '/rooms' && c.method === 'POST').body.venue_id, CARM);
  assert.equal(h.all('.slp-stop').length, 1);
});

test('removing the carried venue creates a plan without it; a plain Plans visit sends no venue', async (t) => {
  const h = await open(t);
  h.el('[data-act="drop-carried-venue"]').click(); await tick();
  assert.equal(h.el('#slCarriedVenue'), null);
  await createPlan(h, 'Plain');
  assert.equal(h.calls.find((c) => c.path === '/rooms' && c.method === 'POST').body.venue_id, undefined);
  const plain = await open(t, { url: '/plan-with-friends' });
  assert.equal(plain.el('#slCarriedVenue'), null);
});

test('every "Plan a night" entry point links with venue_id', () => {
  for (const f of ['js/sl-connected-lists.js', 'js/sl-venue-detail.js', 'js/sl-connected-actions.js', 'js/explore-premium.js', 'js/nightlife-explore-match.js', 'js/tonight-v2.js', 'js/ai-concierge-v5.js', 'js/sl-map-explorer.js', 'js/sl-map-popup-premium.js', 'js/sl-right-panel.js', 'js/sl-events.js']) {
    assert.match(read(f), /plan-with-friends\?venue_id=/, f);
  }
  assert.match(read('js/sl-map-explorer.js'), /plan-with-friends\?event_id=/);
  assert.match(fs.readFileSync(path.resolve(__dirname, '../../src/services/event-html.js'), 'utf8'), /plan-with-friends\?event_id=/);
});

test('map slug hand-off and event hand-off both prefill Stop 1', async (t) => {
  const slug = await open(t, { url: '/plan-with-friends?venue=camelinas' });
  assert.match(slug.el('#slCarriedVenue').textContent, /Carmelina's/);
  await createPlan(slug);
  assert.equal(slug.calls.find((c) => c.path === '/rooms' && c.method === 'POST').body.venue_id, CARM);

  const eventId = 'e0000000-abcd-4000-8000-000000000011';
  const ev = await open(t, { url: '/plan-with-friends?event_id=' + eventId });
  assert.match(ev.el('#slCarriedVenue').textContent, /Late Night Quartet/);
  await createPlan(ev);
  assert.equal(ev.calls.find((c) => c.path === '/rooms' && c.method === 'POST').body.venue_id, CARM);
  assert(ev.calls.some((c) => c.method === 'PUT' && c.body && c.body.event_id === eventId), 'created plan attaches the event');
});

test('signed-out invite landing shows the plan and keeps the invite through sign-in', async (t) => {
  const h = await open(t, { url: '/plan-with-friends?invite=share-token', signedIn: false });
  assert.match(h.el('#slPlanContent').textContent, /You’re invited|You're invited/);
  assert.match(h.el('#slPlanContent').textContent, /Row 34 night/);
  assert.match(h.el('#slPlanContent').textContent, /Sign up to join/);
  assert.match(h.el('#slPlanContent').textContent, /Already have an account/);
  assert.match(h.el('#slPlanContent').textContent, /Row 34/);
  assert.match(h.el('#slPlanContent').textContent, /2 going/);
  assert.equal(h.el('#slPlanContent img.slp-venue-photo')?.getAttribute('src'), 'https://cdn.example.com/row34.jpg');
  assert.equal(h.el('#slPlanContent .slp-venue-card')?.getAttribute('href'), '/venues/row-34');
  assert.equal(h.el('#slPlanContent [data-act="signup"]')?.textContent, 'Sign up to join');
  assert(h.el('#slPlanContent [data-act="signup"]').classList.contains('sl-btn-primary'));
  assert.doesNotMatch(h.el('#slPlanContent').textContent, /does not add you automatically/);
  await h.signIn();
  assert.match(h.el('#slRoomDetail').textContent, /Row 34 night/);
  assert.match(h.el('#slRoomDetail').textContent, /Ask to join/);
});
