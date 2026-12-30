'use strict';
// Confirmed-date and linked-event regressions for browser calendar downloads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const Rooms = require('../../src/launch/rooms');

const source = fs.readFileSync(path.resolve(__dirname, '../frontend/js/sl-connected-plans.js'), 'utf8');
const rid = 'a0000000-abcd-4000-8000-000000000010';
const U_OWNER = '10000000-abcd-4000-8000-000000000001';
const tick = () => new Promise((r) => setTimeout(r, 30));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stop = (n, start_time) => ({ venue_id: 'v' + n, name: 'Fictional Stop ' + n, type: 'bar', neighborhood: 'Back Bay', address: n + ' Newbury St', city: 'Boston', is_active: true, start_time, note: '' });

function makeRoom(event_date, selected, options) {
  return {
    id: rid, name: 'Late Night Out', description: '', event_date, revision: 3, state: 'confirmed',
    is_owner: true, owner_name: 'Alex Host', owner_rsvp_status: 'going', my_rsvp: 'going',
    rsvp_summary: { going: 1, maybe: 0, cant_go: 0, pending: 0, total: 1 },
    selected_venue_id: selected, members: [], options,
  };
}


async function openCalendarRoom(t, room) {
  const d = new JSDOM('<!doctype html><main id="slConnectedPlans"></main>', {
    url: 'https://scenelink.test/plan-with-friends?room_id=' + rid, runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = d.window;
  t.after(() => w.close());
  const RealDate = w.Date;
  const fixed = RealDate.parse('2026-12-27T01:00:00Z'); // 8 p.m. EST, December 26
  w.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(fixed); }
    static now() { return fixed; }
  };
  const downloads = [];
  w.Blob = class TestBlob { constructor(parts) { this.parts = parts; } text() { return Promise.resolve(this.parts.join('')); } };
  w.URL.createObjectURL = blob => { downloads.push(blob); return 'blob:scenelink-test-ics'; };
  w.URL.revokeObjectURL = () => {};
  const request = async (p, opts = {}) => {
    if (p.startsWith('/rooms?')) return { rooms: [], has_more: false };
    if (p === '/rooms/invitations') return { invitations: [] };
    if (p.startsWith('/friends?')) return { friends: [] };
    if (p === '/friends/pending') return { incoming: [], outgoing: [] };
    if (p.startsWith('/events/rsvps/mine')) return { rsvps: [], has_more: false };
    if (p === '/rooms/' + rid) return { room: structuredClone(room) };
    if (p === '/rooms/' + rid + '/details') {
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
      room.name = body.name; room.description = body.description; room.event_date = body.event_date;
      room.revision++;
      return { ok: true, revision: room.revision };
    }
    throw Object.assign(new Error('Unexpected ' + p), { status: 500 });
  };
  w.SLConnected = { esc, token: () => 'tok', user: () => ({ id: U_OWNER }), uuid: () => rid, request, once: (_k, fn) => fn() };
  w.SLVenueData = { list: async () => ({ venues: [], has_more: false }) };
  w.SLLeaflet = { core: async () => { throw new Error('no map'); }, load: async () => { throw new Error('no map'); } };
  w.eval(source);
  await tick(); await tick();
  const button = () => w.document.querySelector('[data-act="export-ics"]');
  assert(button(), 'Missing export button');
  return { w, downloads, button };
}

test('undated plan UI requires a confirmed date before calendar export after 7 p.m. Boston time', async t => {
  const room = { ...makeRoom(null, null, [{
    ...stop(1, null), event_id: 'e1', event_title: 'Fictional Show', event_date: '2026-12-31',
    event_start_time: '21:15:00', event_end_time: '23:45:00',
  }]), state: 'planning' };
  const h = await openCalendarRoom(t, room);
  assert.equal(h.button().disabled, true);
  const hint = h.w.document.getElementById(h.button().getAttribute('aria-describedby'));
  assert(hint);
  assert.match(hint.textContent, /confirmed plan date is required before exporting to calendar/i);
  assert.match(hint.textContent, /Edit plan details/);

  // A synthetic event must not bypass the disabled control.
  h.button().dispatchEvent(new h.w.MouseEvent('click', { bubbles: true }));
  await tick();
  assert.equal(h.downloads.length, 0);
  assert.match(h.w.document.getElementById('slPlanStatus').textContent, /confirmed plan date is required/i);

  h.w.document.querySelector('[data-act="edit-room"]').click();
  await tick();
  const form = h.w.document.getElementById('slEditRoom');
  assert(form);
  form.elements.event_date.value = '2026-12-31';
  form.dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick(); await tick();
  assert.equal(h.button().disabled, false);
  assert.equal(h.w.document.getElementById('slCalendarDateRequired'), null);
  h.button().click();
  await tick(); await tick();
  assert.equal(h.downloads.length, 1);
  const ics = await h.downloads[0].text();
  assert.match(ics, /DTSTART;TZID=America\/New_York:20261231T211500/);
  assert.match(ics, /DTEND;TZID=America\/New_York:20261231T234500/);
});

test('undated shared plan tells invited members to ask the owner for a date', async t => {
  const h = await openCalendarRoom(t, { ...makeRoom(null, null, [stop(1, '20:00')]), is_owner: false });
  assert.equal(h.button().disabled, true);
  assert.match(h.w.document.getElementById('slCalendarDateRequired').textContent, /Ask the plan owner/);
  h.button().click(); await tick();
  assert.equal(h.downloads.length, 0);
});

test('browser and API calendar exports preserve linked showtimes across New Year', async t => {
  const room = makeRoom('2026-12-31', 'v1', [
    stop(1, '19:00'),
    { ...stop(2, '20:00'), event_id: 'e2', event_title: 'Fictional Show', event_date: '2026-12-31', event_start_time: '2027-01-01T01:15:00Z', event_end_time: '2027-01-01T03:00:00Z' },
    { ...stop(3, null), event_id: 'e3', event_title: 'Fictional After Show', event_date: '2027-01-01', event_start_time: '00:30', event_end_time: '02:00' },
  ]);
  const h = await openCalendarRoom(t, room);
  assert.equal(h.button().disabled, false);
  h.button().click(); await tick(); await tick();
  assert.equal(h.downloads.length, 1);
  const client = await h.downloads[0].text();
  const api = Rooms.buildPlanIcs(room, 'https://scenelink.test').replace(/\r\n /g, '');
  const schedule = ics => ics.match(/^DT(?:START|END)[^\r\n]*/gm);
  assert.deepEqual(schedule(client), [
    'DTSTART;TZID=America/New_York:20261231T190000',
    'DTEND;TZID=America/New_York:20270101T020000',
    'DTSTART;TZID=America/New_York:20261231T201500',
    'DTEND;TZID=America/New_York:20261231T220000',
    'DTSTART;TZID=America/New_York:20270101T003000',
    'DTEND;TZID=America/New_York:20270101T020000',
  ]);
  assert.deepEqual(schedule(client), schedule(api));
});

test('browser refuses a missing DST clock and keeps exact repeated-hour events distinct', async t => {
  const bad=await openCalendarRoom(t,makeRoom('2027-03-14','v1',[stop(1,'02:30')]));
  bad.button().click(); await tick();
  assert.equal(bad.downloads.length,0);
  assert.match(bad.w.document.body.textContent,/does not exist/);
  const room=makeRoom('2027-11-07','v1',[{...stop(1,null),event_id:'e1',event_title:'Fictional Show',event_date:'2027-11-07',event_start_time:'2027-11-07T05:30:00Z',event_end_time:'2027-11-07T06:30:00Z'}]);
  const good=await openCalendarRoom(t,room);good.button().click();await tick();
  assert.equal(good.downloads.length,1);
  const schedule=ics=>ics.match(/^DT(?:START|END)[^\r\n]*/gm);
  const client=await good.downloads[0].text();
  assert.deepEqual(schedule(client),['DTSTART:20271107T053000Z','DTEND:20271107T063000Z']);
  assert.deepEqual(schedule(client),schedule(Rooms.buildPlanIcs(room,'https://scenelink.test')));
});
