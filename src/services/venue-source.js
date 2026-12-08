'use strict';

// One public identity label per provider. `osm` is the legacy spelling of
// OpenStreetMap, not a second source. This does not verify a venue.
const CANONICAL_SOURCES = Object.freeze({
  osm: 'openstreetmap',
  openstreetmap: 'openstreetmap',
  curated: 'curated',
  overture: 'overture',
  csv: 'csv'
});

function canonicalVenueSource(source) {
  if (source == null) return null;
  const key = String(source).trim().toLowerCase();
  if (!key) return null;
  return CANONICAL_SOURCES[key] || key;
}

function isOpenStreetMapSource(source) {
  return canonicalVenueSource(source) === 'openstreetmap';
}

// Stable ledger key for one OSM element. Not a Google place id.
function osmExternalId(element) {
  if (!element || element.id == null || element.type == null) return null;
  const type = String(element.type);
  if (type !== 'node' && type !== 'way' && type !== 'relation') return null;
  const id = String(element.id);
  if (!/^[0-9]+$/.test(id)) return null;
  return type + '/' + id;
}

module.exports = {canonicalVenueSource, isOpenStreetMapSource, osmExternalId};
