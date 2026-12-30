'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { googleCalendarUrl, outlookCalendarUrl, buildEventIcs, directionsLinks, rideshareLinks, nearbyBox } = require('../src/services/event-actions');
const { renderEventPage } = require('../src/services/event-html');

const event = {
  id: '33333333-3333-4333-8333-333333333333',
  title: 'Fictional Hockey Night',
  date: '2026-12-31',
  start_time: '19:00:00',
  venue_name: 'Fictional Arena',
  venue_neighborhood: 'West End',
  lat: 42.3663,
  lng: -71.0622,
};

test('calendar, maps, and rideshare links use only stored event facts', () => {
  const google = googleCalendarUrl(event);
  assert.match(google, /^https:\/\/calendar\.google\.com\/calendar\/render\?/);
  assert.match(google, /ctz=America%2FNew_York/);
  assert.match(google, /20261231T190000/);
  assert.match(outlookCalendarUrl(event), /^https:\/\/outlook\.live\.com\/calendar\/0\/deeplink\/compose\?/);
  const ics = buildEventIcs(event);
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /DTSTART;TZID=America\/New_York:20261231T190000/);
  assert.match(ics, /RSVP is not a ticket/);
  assert.doesNotMatch(ics, /DTEND/);
  const dirs = directionsLinks(event);
  assert.match(dirs.google, /destination=42\.3663,-71\.0622/);
  assert.match(dirs.apple, /daddr=42\.3663,-71\.0622/);
  const ride = rideshareLinks(event);
  assert.match(ride.uber, /dropoff\[latitude\]=42\.3663/);
  assert.match(ride.lyft, /destination\[latitude\]=42\.3663/);
  assert.equal(rideshareLinks({ ...event, lat: null, lng: null }), null);
  const box = nearbyBox(event);
  assert.ok(box[0] < 42.3663 && box[2] > 42.3663);
});

test('event page offers working calendar, directions, rideshare, and plan links', () => {
  const html = renderEventPage({ ...event, category: 'Sports', venue_slug: 'fictional-arena', event_url: 'https://tickets.example/e/1', source: 'ticketmaster', venue_photo: null, tile_kind: 'sports' });
  assert.match(html, /\/api\/events\/33333333-3333-4333-8333-333333333333\/calendar\.ics/);
  assert.match(html, /calendar\.google\.com/);
  assert.match(html, /outlook\.live\.com/);
  assert.match(html, /google\.com\/maps\/dir/);
  assert.match(html, /maps\.apple\.com/);
  assert.match(html, /m\.uber\.com/);
  assert.match(html, /lyft\.com\/ride/);
  assert.match(html, /\/plan-with-friends/);
  assert.match(html, /id="sleNearby"/);
  assert.match(html, /id="sleFriendsGoing"/);
  assert.doesNotMatch(html, /book now|buy tickets in app|guaranteed entry/i);
});
