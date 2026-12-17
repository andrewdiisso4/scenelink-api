'use strict';
// Reviewed event-venue coordinates (read-only lookup, no database writes).
// Ticketmaster venue coordinates are sometimes hundreds of metres off (e.g. Symphony Hall, Shubert Theatre).
// Each entry in ../data/event-venue-coords.json was checked against the venue's street address with
// OpenStreetMap Nominatim, inside the City of Boston. A linked SceneLink venue's own coordinates still win.
const data = require('../data/event-venue-coords.json');

const BBOX = data.bbox; // [south, west, north, east]

function normalizeVenueName(value) {
  return String(value || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function inBoston(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= BBOX[0] && lat <= BBOX[2] && lng >= BBOX[1] && lng <= BBOX[3];
}

function reviewedVenueCoords(name) {
  const hit = data.venues[normalizeVenueName(name)];
  if (!hit || !inBoston(hit.lat, hit.lng)) return null;
  return { lat: hit.lat, lng: hit.lng, address: hit.address || null };
}

// Applied to public event rows (API + map). Never invents a point: unknown venues keep whatever the row had.
function applyReviewedEventCoords(row) {
  if (!row || row.location_source === 'venue') return row;
  const hit = reviewedVenueCoords(row.venue_name);
  if (!hit) return row;
  return { ...row, lat: hit.lat.toFixed(6), lng: hit.lng.toFixed(6), location_source: 'reviewed_venue_address' };
}

module.exports = { normalizeVenueName, reviewedVenueCoords, applyReviewedEventCoords, inBoston };
