'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applyReviewedEventCoords, normalizeVenueName, inBoston } = require('../src/services/event-venue-coords');
const { publicEvent } = require('../src/launch/events');

const backend = fs.readFileSync(path.join(__dirname, '../src/data/event-venue-coords.json'), 'utf8');
const frontend = fs.readFileSync(path.join(__dirname, '../web/frontend/data/event-venue-coords.json'), 'utf8');

test('frontend and backend share one reviewed event-venue lookup', () => { assert.equal(backend, frontend); });

test('every reviewed venue point is inside the City of Boston box, sourced and addressed', () => {
  const data = JSON.parse(backend);
  for (const [key, v] of Object.entries(data.venues)) {
    assert.equal(key, normalizeVenueName(v.name));
    assert(inBoston(v.lat, v.lng), v.name);
    assert.match(v.source, /^openstreetmap_nominatim_(poi|address)$/);
    assert.match(v.address, /Boston, MA 02\d{3}$/, v.name);
    assert.match(v.osm_match, /Boston/, v.name);
  }
});

test('provider coordinates are replaced by the reviewed point; linked venues and unknown venues are untouched', () => {
  const row = { venue_name: 'Boston Symphony Hall', lat: '42.341000', lng: '-71.094803', location_source: 'provider_venue' };
  const fixed = applyReviewedEventCoords(row);
  assert.equal(fixed.location_source, 'reviewed_venue_address');
  assert(Math.abs(Number(fixed.lat) - 42.3428) < 0.001 && Math.abs(Number(fixed.lng) + 71.0857) < 0.001);
  const linked = { venue_name: 'The Wilbur', lat: '42.35', lng: '-71.06', location_source: 'venue' };
  assert.equal(applyReviewedEventCoords(linked), linked);
  const unknown = { venue_name: 'Somewhere New', lat: null, lng: null, location_source: null };
  assert.deepEqual(applyReviewedEventCoords(unknown), unknown);
  assert.equal(publicEvent({ ...row, event_url: null, source_url: null, image_url: null }).location_source, 'reviewed_venue_address');
});
