'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { groundingCheck, preferStoredName } = require('../src/services/concierge-agent');
const { venueCard, dedupeVenueRows, neighborhoodLabel, keepNearGarden } = require('../src/services/concierge-tools');

test('tool cards use the stored neighborhood, and the slug only when that text is empty', () => {
  assert.equal(neighborhoodLabel({ neighborhood: 'North End', neighborhood_slug: 'west-end' }), 'North End');
  assert.equal(neighborhoodLabel({ neighborhood: 'Downtown', neighborhood_slug: 'west-end' }), 'Downtown');
  assert.equal(neighborhoodLabel({ neighborhood: '', neighborhood_slug: 'west-end' }), 'West End');
  assert.equal(neighborhoodLabel({ neighborhood: '', neighborhood_slug: null }), null);
  const card = venueCard({ id: '11111111-1111-4111-8111-111111111111', name: 'Grand Canal', neighborhood: 'North End', neighborhood_slug: 'west-end', is_active: true });
  assert.equal(card.neighborhood, 'North End');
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
  const dated = groundingCheck('Holiday Pops is on Dec. 18 at Symphony Hall, Friday at 7:30 PM.', {
    knownText: ['Holiday Pops', 'Symphony Hall'],
    directoryNames: new Set(),
    userText: 'what is happening this weekend'
  });
  assert.equal(dated.ok, true, dated.reason + ' ' + dated.phrase);
  const invented = groundingCheck('Rooftop at Revere is the one for cocktails.', {
    knownText: ['QA South End Cocktail Bar', 'South End', 'cocktail bar'],
    directoryNames: new Set(),
    userText: 'cocktail bar South End'
  });
  assert.equal(invented.ok, false);
  assert.match(invented.phrase || '', /Rooftop at Revere/);
  const stored = preferStoredName('Try Rooftop at the Revere tonight.', [{ name: 'Rooftop at the Revere Hotel' }]);
  assert.match(stored, /Rooftop at the Revere Hotel/);
  assert.doesNotMatch(stored, /Rooftop at the Revere tonight/);
  const full = 'Jaho Coffee Roaster & Wine Bar is a South End match';
  assert.equal(preferStoredName(full, [{ name: 'Jaho Coffee Roaster & Wine Bar' }, { name: 'Jaho Coffee' }]), full);
  const pair = 'Spy Bar and Rooftop at Revere are also listed as cocktail bars';
  assert.equal(preferStoredName(pair, [{ name: 'Spy Bar' }, { name: 'Rooftop at Revere' }]), pair);
  const theatre = groundingCheck('Boch Center Shubert Theatre. Other Friday is another show.', {
    knownText: ['Boch Center Shubert Theatre', 'Boston Celtics vs. Utah Jazz'],
    directoryNames: new Set()
  });
  assert.equal(theatre.ok, true, theatre.reason + ' ' + theatre.phrase);
  const glued = groundingCheck('Boch Center Shubert Theatre. Other', {
    knownText: ['Boch Center Shubert Theatre'],
    directoryNames: new Set()
  });
  assert.equal(glued.ok, true, glued.reason + ' ' + glued.phrase);
  const opponent = groundingCheck('Utah on Friday is the next one.', {
    knownText: ['Boston Celtics vs. Utah Jazz', 'TD Garden'],
    directoryNames: new Set()
  });
  assert.equal(opponent.ok, true, opponent.reason + ' ' + opponent.phrase);
  for (const phrase of ['PM. All', 'PM. Other Friday', 'AM. Price']) {
    const clock = groundingCheck('Tip: ' + phrase + ' stays on the card.', { knownText: [], directoryNames: new Set() });
    assert.equal(clock.ok, true, phrase + ' ' + clock.phrase);
  }
});

test('near TD Garden keeps places within about 0.6 miles and prefers the West End', () => {
  const rows = keepNearGarden([
    { name: 'Warehouse Kitchen', neighborhood: 'Financial District', lat: 42.3573, lng: -71.0548 },
    { name: 'The Alley Bar', neighborhood: 'Downtown', lat: 42.3582, lng: -71.0565 },
    { name: 'Causeway Tap', neighborhood: 'West End', lat: 42.3665, lng: -71.0618 },
    { name: 'North Station Pub', neighborhood: 'North End', lat: 42.3669, lng: -71.0612 }
  ]);
  assert.equal(rows.some(row => row.name === 'Warehouse Kitchen'), false);
  assert.equal(rows.some(row => row.name === 'The Alley Bar'), false);
  assert.equal(rows.some(row => row.name === 'Causeway Tap'), true);
  assert.equal(rows[0].neighborhood, 'West End');
  assert.ok(rows.every(row => row.distance_mi == null || Number(row.distance_mi) <= 0.6));
});
