'use strict';
// Past-midnight regressions for the browser-side "Add to Calendar" .ics download (sl-connected-plans.js).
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

async function download(t, room) {
  const d = new JSDOM('<!doctype html><main id="slConnectedPlans"></main>', {
    url: 'https://scenelink.test/plan-with-friends?room_id=' + rid, runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = d.window;
  t.after(() => w.close());
  const downloads = [];
  w.Blob = class TestBlob { constructor(parts) { this.parts = parts; } text() { return Promise.resolve(this.parts.join('')); } };
  w.URL.createObjectURL = (blob) => { downloads.push(blob); return 'blob:scenelink-test-ics'; };
  w.URL.revokeObjectURL = () => {};
  const request = async (p) => {
    if (p.startsWith('/rooms?')) return { rooms: [], has_more: false };
    if (p === '/rooms/invitations') return { invitations: [] };
    if (p.startsWith('/friends?')) return { friends: [] };
    if (p === '/friends/pending') return { incoming: [], outgoing: [] };
    if (p.startsWith('/events/rsvps/mine')) return { rsvps: [], has_more: false };
    if (p === '/rooms/' + rid) return { room: structuredClone(room) };
    throw Object.assign(new Error('Unexpected ' + p), { status: 500 });
  };
  w.SLConnected = { esc, token: () => 'tok', user: () => ({ id: U_OWNER }), uuid: () => rid, request, once: (_k, fn) => fn() };
  w.SLVenueData = { list: async () => ({ venues: [], has_more: false }) };
  w.SLLeaflet = { core: async () => { throw new Error('no map'); }, load: async () => { throw new Error('no map'); } };
  w.eval(source);
  await tick(); await tick();
  const btn = w.document.querySelector('[data-act="export-ics"]');
  assert(btn, 'Missing export button');
  btn.click(); await tick(); await tick();
  assert.equal(downloads.length, 1);
  const ics = await downloads[0].text();
  return { start: /DTSTART([^\r\n]*)/.exec(ics)[1], end: /DTEND([^\r\n]*)/.exec(ics)[1], ics };
}

const cases = [
  ['single stop 22:30 ends next day 01:30', '2026-12-18', 'v1', [stop(1, '22:30')], ';TZID=America/New_York:20261218T223000', ';TZID=America/New_York:20261219T013000'],
  ['two stops 22:00 -> 01:30 end next day 03:30', '2026-12-18', 'v1', [stop(1, '22:00'), stop(2, '01:30')], ';TZID=America/New_York:20261218T220000', ';TZID=America/New_York:20261219T033000'],
  ['three stops 20:00 -> 23:30 -> 01:00 end next day 03:00', '2026-12-18', 'v1', [stop(1, '20:00'), stop(2, '23:30'), stop(3, '01:00')], ';TZID=America/New_York:20261218T200000', ';TZID=America/New_York:20261219T030000'],
  ['selected post-midnight stop 2 does not move the start', '2026-12-18', 'v2', [stop(1, '21:00'), stop(2, '00:30')], ';TZID=America/New_York:20261218T210000', ';TZID=America/New_York:20261219T023000'],
  ['year-end rollover', '2026-12-31', 'v1', [stop(1, '22:00'), stop(2, '01:30')], ';TZID=America/New_York:20261231T220000', ';TZID=America/New_York:20270101T033000'],
  ['month-end rollover', '2026-11-30', 'v1', [stop(1, '21:00'), stop(2, '00:15')], ';TZID=America/New_York:20261130T210000', ';TZID=America/New_York:20261201T021500'],
  ['leap day rollover', '2028-02-28', 'v1', [stop(1, '22:00'), stop(2, '01:00')], ';TZID=America/New_York:20280228T220000', ';TZID=America/New_York:20280229T030000'],
  ['same-day multi-stop plan does not roll over', '2026-12-18', 'v2', [stop(1, '19:00'), stop(2, '21:30')], ';TZID=America/New_York:20261218T190000', ';TZID=America/New_York:20261218T233000'],
  ['all-day plan stays a DATE event', '2026-12-31', 'v1', [stop(1, null)], ';VALUE=DATE:20261231', ';VALUE=DATE:20270101'],
];

for (const [name, date, sel, options, start, end] of cases) {
  test('client .ics: ' + name, async (t) => {
    const got = await download(t, makeRoom(date, sel, options));
    assert.equal(got.start, start);
    assert.equal(got.end, end);
    // Browser download and API export must agree.
    const api = Rooms.buildPlanIcs(makeRoom(date, sel, options), 'https://scenelink.test');
    assert.equal(/DTSTART([^\r\n]*)/.exec(api)[1], start);
    assert.equal(/DTEND([^\r\n]*)/.exec(api)[1], end);
  });
}
