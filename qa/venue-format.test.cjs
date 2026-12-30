'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {friendlyHours, friendlyPhone} = require('../src/services/venue-format');

test('OpenStreetMap hours read like a person wrote them', () => {
  assert.equal(friendlyHours('Mo-Fr 06:30-14:00 Sa-Su 07:00-14:00'), 'Mon–Fri 6:30 AM–2 PM · Sat–Sun 7 AM–2 PM');
  assert.equal(friendlyHours('Mo-Th 11:30-22:00; Fr-Sa 11:30-02:00; Su off'), 'Mon–Thu 11:30 AM–10 PM · Fri–Sat 11:30 AM–2 AM · Sun Closed');
  assert.equal(friendlyHours('Mo-Su 12:00-15:00,17:00-00:00'), 'Daily Noon–3 PM, 5 PM–Midnight');
  assert.equal(friendlyHours('Tu,Th 17:00-23:00'), 'Tue, Thu 5 PM–11 PM');
  assert.equal(friendlyHours('24/7'), 'Open 24 hours');
});

test('anything that does not parse is shown exactly as stored', () => {
  for (const raw of ['Daily 5pm-late', 'Mo-Fr 11:00-25:99', 'Call ahead', '']) assert.equal(friendlyHours(raw), raw);
  assert.equal(friendlyHours(null), '');
});

test('US phone numbers use the familiar format; others are untouched', () => {
  assert.equal(friendlyPhone('+1 617 5324600'), '(617) 532-4600');
  assert.equal(friendlyPhone('617-555-0100'), '(617) 555-0100');
  assert.equal(friendlyPhone('+44 20 7946 0958'), '+44 20 7946 0958');
  assert.equal(friendlyPhone('ext. 12'), 'ext. 12');
});

test('the venue page renders friendly hours and phone but keeps raw values in structured data', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/services/venue-html.js'), 'utf8');
  assert.match(src, /fact\('hours', 'Hours', friendlyHours\(venue\.hours_display\)/);
  assert.match(src, /fact\('phone', 'Phone', friendlyPhone\(venue\.phone\)/);
  assert.match(src, /schema\.openingHours = venue\.hours_display/);
});
