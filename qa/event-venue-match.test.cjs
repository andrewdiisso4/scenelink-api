'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { indexDirectory, matchVenue, normalizeVenueName } = require('../src/services/event-venue-match');
const { pickTicketmasterImage, ticketmasterImageUrl } = require('../src/services/event-image');

const directory = indexDirectory([
  { id: '1', slug: 'house-of-blues-1712242953', name: 'House of Blues', address: '15 Lansdowne Street', lat: 42.347411, lng: -71.095597 },
  { id: '2', slug: 'brighton-music-hall-boston-b062c6', name: 'Brighton Music Hall', address: '158 Brighton Avenue', lat: 42.352717, lng: -71.132626 },
  { id: '3', slug: 'bowery-boston-boston-3bff03', name: 'Bowery Boston', address: 'Royale, 279 Tremont St', lat: 42.349991, lng: -71.065670 },
  { id: '4', slug: 'the-grand-boston-yxlmi', name: 'The Grand Boston', address: '29 Northern Avenue', lat: 42.353174, lng: -71.047540 },
  { id: '5', slug: 'scorpion-bar-boston-6s8nm', name: 'Scorpion Bar', address: '58 Seaport Boulevard', lat: 42.353053, lng: -71.047511 },
  { id: '6', slug: 'wang-theater-z6779', name: 'Wang Theater', address: null, lat: 42.350388, lng: -71.064389 },
  { id: '7', slug: 'charles-playhouse-fm1be', name: 'Charles Playhouse', address: null, lat: 42.349969, lng: -71.066099 },
  { id: '8', slug: 'the-wilbur-boston-4ee775', name: 'The Wilbur', address: '246 Tremont St', lat: 42.350712, lng: -71.064861 },
  { id: '9', slug: 'track-zero-taproom-7818703208', name: 'Track Zero Taproom', address: '100 Legends Way', lat: 42.366284, lng: -71.061841 },
  { id: '10', slug: 'hurricanes-at-the-garden-2708165893', name: "Hurricane's at the Garden", address: '150 Canal Street', lat: 42.364842, lng: -71.060733 },
  { id: '11', slug: 'paradise-bar', name: 'Paradise', address: '180 Massachusetts Ave', lat: 42.360882, lng: -71.096264 },
]);

test('aliases and normalized names link confirmed directory venues only', () => {
  assert.equal(matchVenue(directory, { venue_name: 'Citizens House of Blues Boston', lat: 42.347184, lng: -71.095704 }).slug, 'house-of-blues-1712242953');
  assert.equal(matchVenue(directory, { venue_name: 'Brighton Music Hall presented by Citizens' }).slug, 'brighton-music-hall-boston-b062c6');
  assert.equal(matchVenue(directory, { venue_name: 'Royale Boston', address: '279 Tremont Street' }).slug, 'bowery-boston-boston-3bff03');
  assert.equal(matchVenue(directory, { venue_name: 'The Grand (Boston)' }).slug, 'the-grand-boston-yxlmi');
  assert.equal(matchVenue(directory, { venue_name: 'Scorpion Bar Boston' }).slug, 'scorpion-bar-boston-6s8nm');
  assert.equal(matchVenue(directory, { venue_name: 'Boch Center Wang Theatre' }).slug, 'wang-theater-z6779');
  assert.equal(matchVenue(directory, { venue_name: 'Charles Playhouse Theater 2' }).slug, 'charles-playhouse-fm1be');
  assert.equal(matchVenue(directory, { venue_name: 'The Wilbur' }).reason, 'normalized_name');
  assert.equal(normalizeVenueName('The Grand (Boston)'), 'the grand boston');
});

test('missing directory venues and nearby lookalikes stay unlinked', () => {
  assert.equal(matchVenue(directory, { venue_name: 'TD Garden', lat: 42.366299, lng: -71.062162, address: '100 Legends Way' }), null);
  assert.equal(matchVenue(directory, { venue_name: 'Agganis Arena', lat: 42.352223, lng: -71.11773 }), null);
  assert.equal(matchVenue(directory, { venue_name: 'Big Night Live' }), null);
  assert.equal(matchVenue(directory, { venue_name: 'Paradise Rock Club presented by Citizens', lat: 42.35183, lng: -71.119499 }), null);
  assert.equal(matchVenue(directory, { venue_name: 'MGM Music Hall at Fenway' }), null);
});

test('coordinates far from the directory row reject an otherwise named match', () => {
  assert.equal(matchVenue(directory, { venue_name: 'The Wilbur', lat: 42.40, lng: -71.10 }), null);
});

test('Ticketmaster images must be https on a provider host, preferring 16:9 art', () => {
  assert.equal(ticketmasterImageUrl('https://feed.example/a.jpg'), null);
  assert.equal(ticketmasterImageUrl('http://s1.ticketm.net/a.jpg'), null);
  assert.equal(pickTicketmasterImage([
    { url: 'https://s1.ticketm.net/dam/a/small.jpg', width: 100, ratio: '16_9' },
    { url: 'https://s1.ticketm.net/dam/a/wide.jpg', width: 1024, ratio: '16_9' },
    { url: 'https://s1.ticketm.net/dam/a/fallback.jpg', width: 2048, ratio: '16_9', fallback: true },
  ]), 'https://s1.ticketm.net/dam/a/wide.jpg');
});
