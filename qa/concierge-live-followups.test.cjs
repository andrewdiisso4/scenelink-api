'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { groundingCheck } = require('../src/services/concierge-agent');
const { venueCard, dedupeVenueRows, neighborhoodLabel } = require('../src/services/concierge-tools');

test('neighborhood labels come from neighborhood_slug', () => {
  assert.equal(neighborhoodLabel({ neighborhood: 'Downtown', neighborhood_slug: 'west-end' }), 'West End');
  assert.equal(neighborhoodLabel({ neighborhood: 'Back Bay', neighborhood_slug: 'south-end' }), 'South End');
  assert.equal(neighborhoodLabel({ neighborhood: 'Downtown', neighborhood_slug: null }), 'Downtown');
  assert.equal(neighborhoodLabel({ neighborhood: '', neighborhood_slug: null }), null);
  const card = venueCard({ id: '11111111-1111-4111-8111-111111111111', name: 'The Harp', neighborhood: 'Downtown', neighborhood_slug: 'west-end', is_active: true });
  assert.equal(card.neighborhood, 'West End');
});

test('concierge venue rows collapse Wink & Nod with Wink and Nod at the same address', () => {
  const rows = dedupeVenueRows([
    { id: '1', name: 'Wink & Nod', address: '3 Appleton St', neighborhood_slug: 'south-end', review_count: 10 },
    { id: '2', name: 'Wink and Nod', address: '3 Appleton Street', neighborhood_slug: 'south-end', review_count: 40 }
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, '2');
});

test('event titles and a previously shown venue stay grounded', () => {
  const events = groundingCheck('The Celtics play the Jazz on December 16 and the Pistons on December 20 at TD Garden.', {
    knownText: ['Boston Celtics vs. Utah Jazz', 'Boston Celtics vs. Detroit Pistons', 'TD Garden'],
    directoryNames: new Set(['td garden'])
  });
  assert.equal(events.ok, true, events.reason + ' ' + events.phrase);
  const more = groundingCheck('Five Horses Tavern is the livelier of the two, and DeLux Café is the quieter room.', {
    knownText: ['Five Horses Tavern', 'DeLux Cafe'],
    directoryNames: new Set(['five horses tavern', 'delux cafe'])
  });
  assert.equal(more.ok, true, more.reason + ' ' + more.phrase);
});
