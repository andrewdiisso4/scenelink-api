'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {canonicalVenueSource, isOpenStreetMapSource, osmExternalId} = require('../src/services/venue-source');

test('osm and openstreetmap are one venue source', () => {
  assert.equal(canonicalVenueSource('osm'), 'openstreetmap');
  assert.equal(canonicalVenueSource(' OpenStreetMap '), 'openstreetmap');
  assert.equal(isOpenStreetMapSource('osm'), true);
  assert.equal(canonicalVenueSource('curated'), 'curated');
  assert.equal(canonicalVenueSource('overture'), 'overture');
  assert.equal(canonicalVenueSource('csv'), 'csv');
  assert.equal(canonicalVenueSource(''), null);
  assert.equal(canonicalVenueSource(null), null);
});

test('an OSM ledger id is the element type plus a numeric id', () => {
  assert.equal(osmExternalId({type:'node', id:123}), 'node/123');
  assert.equal(osmExternalId({type:'way', id:'9'}), 'way/9');
  assert.equal(osmExternalId({type:'relation', id:4}), 'relation/4');
  assert.equal(osmExternalId({type:'changeset', id:1}), null);
  assert.equal(osmExternalId({type:'node', id:'12a'}), null);
  assert.equal(osmExternalId(null), null);
});
