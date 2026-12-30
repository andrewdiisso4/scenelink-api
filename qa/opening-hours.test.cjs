'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {isOpenAt, openNowStatus, openCheckTime, selectByListedHours} = require('../src/services/opening-hours');

const wednesdayEvening = new Date('2026-12-09T18:00:00-05:00');
const wednesdayLate = new Date('2026-12-09T23:30:00-05:00');
const tuesdayEvening = new Date('2026-12-08T18:00:00-05:00');
const fridayLate = new Date('2026-12-11T23:00:00-05:00');
const saturdayEarly = new Date('2026-12-12T01:00:00-05:00');

test('Google weekday periods are open only inside the listed span', () => {
  const hours = {periods: [{open: {day: 3, hour: 11, minute: 0}, close: {day: 3, hour: 22, minute: 0}}]};
  assert.equal(isOpenAt(hours, '', wednesdayEvening), true);
  assert.equal(isOpenAt(hours, '', wednesdayLate), false);
  assert.equal(isOpenAt(hours, '', tuesdayEvening), false);
  assert.equal(openNowStatus(hours, '', wednesdayEvening), 'open');
});

test('overnight Google periods stay open after midnight', () => {
  const hours = {periods: [{open: {day: 5, hour: 22, minute: 0}, close: {day: 6, hour: 2, minute: 0}}]};
  assert.equal(isOpenAt(hours, '', fridayLate), true);
  assert.equal(isOpenAt(hours, '', saturdayEarly), true);
  assert.equal(isOpenAt(hours, '', new Date('2026-12-12T03:00:00-05:00')), false);
});

test('simple OpenStreetMap hours are readable and unknown text is not treated as closed', () => {
  assert.equal(isOpenAt(null, 'Mo-Fr 11:00-22:00', wednesdayEvening), true);
  assert.equal(isOpenAt(null, 'Mo-Fr 11:00-22:00', new Date('2026-12-12T18:00:00-05:00')), false);
  assert.equal(isOpenAt(null, 'Fr 22:00-02:00', saturdayEarly), true);
  assert.equal(isOpenAt(null, '24/7', tuesdayEvening), true);
  assert.equal(isOpenAt(null, 'call for hours', tuesdayEvening), null);
  assert.equal(openNowStatus(null, '', tuesdayEvening), 'unknown');
});

test('a timed concierge match keeps only venues whose listed hours are open', () => {
  const rows = [
    {id: 'open', hours_json: {periods: [{open: {day: 3, hour: 11, minute: 0}, close: {day: 3, hour: 22, minute: 0}}]}},
    {id: 'unknown', hours_display: ''},
  ];
  const matched = selectByListedHours(rows, ['tonight'], wednesdayEvening);
  assert.equal(matched.matchedOpen, true);
  assert.deepEqual(matched.rows.map(row => row.id), ['open']);
  const none = selectByListedHours([{id: 'unknown'}], ['tonight'], wednesdayEvening);
  assert.equal(none.matchedOpen, false);
  assert.equal(none.rows.length, 1);
  assert.match(none.note, /None of these matches/);
  assert.equal(selectByListedHours(rows, [], wednesdayEvening).note, '');
});

test('an explicit after-10 request checks 22:00, and Sunday brunch checks Sunday at 11:00', () => {
  const wednesdayMorning = new Date('2026-12-09T09:00:00-05:00');
  const afterTen = openCheckTime(['tonight', 'after:22:00'], wednesdayMorning);
  assert.equal(isOpenAt({periods: [{open: {day: 3, hour: 17, minute: 0}, close: {day: 3, hour: 23, minute: 0}}]}, '', afterTen), true);
  assert.equal(isOpenAt({periods: [{open: {day: 3, hour: 11, minute: 0}, close: {day: 3, hour: 15, minute: 0}}]}, '', afterTen), false);
  const sundayBrunch = openCheckTime(['brunch', 'dow:0'], wednesdayMorning);
  assert.equal(isOpenAt({periods: [{open: {day: 0, hour: 10, minute: 0}, close: {day: 0, hour: 15, minute: 0}}]}, '', sundayBrunch), true);
  assert.equal(isOpenAt({periods: [{open: {day: 3, hour: 10, minute: 0}, close: {day: 3, hour: 15, minute: 0}}]}, '', sundayBrunch), false);
  assert.equal(isOpenAt(null, '', sundayBrunch), null);
});
