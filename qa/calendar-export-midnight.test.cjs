'use strict';
// Past-midnight calendar (.ics) export regressions for buildPlanIcs.
const test = require('node:test');
const assert = require('node:assert/strict');
const Rooms = require('../src/launch/rooms');

const stop = (n, start_time, extra = {}) => ({ venue_id: 'v' + n, name: 'Fictional Stop ' + n, start_time, ...extra });
function times(room) {
  const ics = Rooms.buildPlanIcs({ id: 'a0000000-abcd-4000-8000-00000000cafe', name: 'Night Out', ...room }, 'https://scenelink.app');
  const start = /DTSTART([^\r\n]*)/.exec(ics)[1];
  const end = /DTEND([^\r\n]*)/.exec(ics)[1];
  return { start, end, ics };
}

test('single timed stop before midnight ends after midnight on the next day', () => {
  const t = times({ event_date: '2026-12-18', selected_venue_id: 'v1', options: [stop(1, '22:30')] });
  assert.equal(t.start, ';TZID=America/New_York:20261218T223000');
  assert.equal(t.end, ';TZID=America/New_York:20261219T013000');
});

test('two-stop plan crossing midnight (22:00 -> 01:30) ends 03:30 the next day', () => {
  const t = times({ event_date: '2026-12-18', selected_venue_id: 'v1', options: [stop(1, '22:00'), stop(2, '01:30')] });
  assert.equal(t.start, ';TZID=America/New_York:20261218T220000');
  assert.equal(t.end, ';TZID=America/New_York:20261219T033000');
});

test('three-stop plan crossing midnight (20:00 -> 23:30 -> 01:00) ends 03:00 the next day', () => {
  const t = times({ event_date: '2026-12-18', selected_venue_id: 'v1', options: [stop(1, '20:00'), stop(2, '23:30'), stop(3, '01:00')] });
  assert.equal(t.start, ';TZID=America/New_York:20261218T200000');
  assert.equal(t.end, ';TZID=America/New_York:20261219T030000');
});

test('plan starts at the first itinerary stop even when a post-midnight stop is the selected venue', () => {
  const t = times({ event_date: '2026-12-18', selected_venue_id: 'v2', options: [stop(1, '21:00'), stop(2, '00:30')] });
  assert.equal(t.start, ';TZID=America/New_York:20261218T210000');
  assert.equal(t.end, ';TZID=America/New_York:20261219T023000');
});

test('plan starts at the first timed stop when earlier stops have no time', () => {
  const t = times({ event_date: '2026-12-18', selected_venue_id: 'v3', options: [stop(1, null), stop(2, '21:00'), stop(3, '00:30')] });
  assert.equal(t.start, ';TZID=America/New_York:20261218T210000');
  assert.equal(t.end, ';TZID=America/New_York:20261219T023000');
});

test('month-end and year-end rollover (2026-12-31 22:00 -> 01:30 on 2027-01-01, ends 03:30)', () => {
  const t = times({ event_date: '2026-12-31', selected_venue_id: 'v1', options: [stop(1, '22:00'), stop(2, '01:30')] });
  assert.equal(t.start, ';TZID=America/New_York:20261231T220000');
  assert.equal(t.end, ';TZID=America/New_York:20270101T033000');
  const single = times({ event_date: '2026-12-31', options: [stop(1, '23:00')] });
  assert.equal(single.end, ';TZID=America/New_York:20270101T020000');
});

test('month-end rollover within a month boundary and leap day', () => {
  const nov = times({ event_date: '2026-11-30', options: [stop(1, '21:00'), stop(2, '23:45'), stop(3, '00:15')] });
  assert.equal(nov.end, ';TZID=America/New_York:20261201T021500');
  const leap = times({ event_date: '2028-02-28', options: [stop(1, '22:00'), stop(2, '01:00')] });
  assert.equal(leap.end, ';TZID=America/New_York:20280229T030000');
  const nonLeap = times({ event_date: '2027-02-28', options: [stop(1, '22:30')] });
  assert.equal(nonLeap.end, ';TZID=America/New_York:20270301T013000');
});

test('same-day last stop whose end time passes midnight rolls the end to the next day', () => {
  const t = times({ event_date: '2026-12-18', options: [stop(1, '20:00'), stop(2, '23:30')] });
  assert.equal(t.end, ';TZID=America/New_York:20261219T013000');
});

test('same-day multi-stop plan does not roll over', () => {
  const t = times({ event_date: '2026-12-18', selected_venue_id: 'v2', options: [stop(1, '19:00'), stop(2, '21:30')] });
  assert.equal(t.start, ';TZID=America/New_York:20261218T190000');
  assert.equal(t.end, ';TZID=America/New_York:20261218T233000');
  const eq = times({ event_date: '2026-12-18', options: [stop(1, '19:00'), stop(2, '19:00')] });
  assert.equal(eq.end, ';TZID=America/New_York:20261218T210000');
});

test('all-day plan (no start_time) stays a DATE event ending the next day', () => {
  const t = times({ event_date: '2026-12-31', selected_venue_id: 'v1', options: [stop(1, null), stop(2, null)] });
  assert.equal(t.start, ';VALUE=DATE:20261231');
  assert.equal(t.end, ';VALUE=DATE:20270101');
});

test('date math is stable across US DST transitions', () => {
  // US DST ends 2026-11-01 and starts 2027-03-14.
  const fall = times({ event_date: '2026-10-31', options: [stop(1, '22:00'), stop(2, '01:30')] });
  assert.equal(fall.end, ';TZID=America/New_York:20261101T033000');
  const spring = times({ event_date: '2027-03-13', options: [stop(1, '22:00'), stop(2, '01:30')] });
  assert.equal(spring.end, ';TZID=America/New_York:20270314T033000');
});
