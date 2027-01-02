'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../src/services/venue-expansion');

test('legacy osm rows match later openstreetmap node ids so expansion links instead of inserting a twin', () => {
  const existing = {
    id: 'osm-legacy',
    slug: 'beehive-5029868021',
    name: 'Beehive',
    source: 'osm',
    source_id: null,
    place_id: 'osm:5029868021',
    lat: 42.344373,
    lng: -71.071381,
    links: new Set(),
  };
  const index = new X.GeoIndex();
  index.add(existing);
  const incoming = X.clusterCandidates([
    X.normalizeOsm({type: 'node', id: 5029868021, lat: 42.344373, lon: -71.071381, tags: {name: 'Beehive', amenity: 'restaurant', 'addr:housenumber': '541', 'addr:street': 'Tremont Street'}}),
  ])[0];
  const matched = X.matchExisting(incoming, index);
  assert.equal(matched && matched.id, 'osm-legacy');
  assert.deepEqual([...X.osmNodeIds(existing)], ['5029868021']);
});

test('osm identity match still works when the legacy row has no coordinates', () => {
  const existing = {id: 'claimed-or-legacy', slug: 'blu-2469567948', name: 'Blu', source: 'osm', lat: NaN, lng: NaN, links: new Set()};
  const index = new X.GeoIndex();
  index.add(existing);
  const incoming = X.clusterCandidates([
    X.normalizeOsm({type: 'node', id: 2469567948, lat: 42.353147, lon: -71.063037, tags: {name: 'Blu', amenity: 'restaurant', 'addr:housenumber': '4', 'addr:street': 'Avery Street'}}),
  ])[0];
  assert.equal(X.matchExisting(incoming, index).id, 'claimed-or-legacy');
});

test('different OSM nodes at the same name stay unmatched by identity', () => {
  const existing = {id: 'other', slug: 'beehive-1', name: 'Beehive', source: 'osm', lat: 42.1, lng: -71.1, links: new Set()};
  const index = new X.GeoIndex();
  index.add(existing);
  const incoming = X.clusterCandidates([
    X.normalizeOsm({type: 'node', id: 5029868021, lat: 42.344373, lon: -71.071381, tags: {name: 'Beehive', amenity: 'restaurant'}}),
  ])[0];
  assert.equal(X.matchExisting(incoming, index), null);
});
