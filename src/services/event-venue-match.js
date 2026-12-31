'use strict';
// Match a Ticketmaster venue to one SceneLink directory row.
// Allowed signals, in order: explicit alias slug, unique normalized name,
// unique name after stripping a known sponsor suffix, unique street address.
// Coordinates and street numbers can reject a candidate. They never create a
// match on their own, and similar names are never guessed.
const { availableVenueSQL } = require('./venue-helpers');
const aliases = require('../data/event-venue-aliases.json');

const MAX_METERS = 1500;

function normalizeVenueName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function stripSponsor(name) {
  return normalizeVenueName(name)
    .replace(/\bpresented by citizens\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function streetNumber(address) {
  const m = /^\s*(\d+[a-z]?)\b/i.exec(String(address || ''));
  return m ? m[1].toLowerCase() : null;
}

function meters(aLat, aLng, bLat, bLng) {
  const lat1 = Number(aLat), lng1 = Number(aLng), lat2 = Number(bLat), lng2 = Number(bLng);
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return null;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function coordsDisagree(event, venue) {
  const d = meters(event.lat, event.lng, venue.lat, venue.lng);
  return d != null && d > MAX_METERS;
}

function addressDisagrees(event, venue) {
  const a = streetNumber(event.address), b = streetNumber(venue.address);
  return !!(a && b && a !== b);
}

function unique(rows) {
  return rows.length === 1 ? rows[0] : null;
}

function indexDirectory(rows) {
  const bySlug = new Map();
  const byName = new Map();
  const byStreet = new Map();
  for (const row of rows || []) {
    if (!row || !row.id) continue;
    if (row.slug) bySlug.set(String(row.slug), row);
    const name = normalizeVenueName(row.name);
    if (name) {
      const list = byName.get(name) || [];
      list.push(row);
      byName.set(name, list);
    }
    const num = streetNumber(row.address);
    if (num) {
      const key = num + '|' + normalizeVenueName(String(row.address).replace(/^\s*\d+[a-z]?\b/i, ''));
      const list = byStreet.get(key) || [];
      list.push(row);
      byStreet.set(key, list);
    }
  }
  return { bySlug, byName, byStreet, rows: rows || [] };
}

function accept(event, venue, reason) {
  if (!venue) return null;
  if (coordsDisagree(event, venue) || addressDisagrees(event, venue)) return null;
  return { id: venue.id, slug: venue.slug || null, name: venue.name, reason };
}

function matchVenue(directory, event) {
  const index = directory && directory.bySlug ? directory : indexDirectory(directory);
  const name = normalizeVenueName(event && event.venue_name);
  if (!name) return null;

  const aliasSlug = aliases.aliases[name];
  if (aliasSlug) {
    const hit = accept(event, index.bySlug.get(aliasSlug), 'alias');
    if (hit) return hit;
  }

  const exact = unique(index.byName.get(name) || []);
  const exactHit = accept(event, exact, 'normalized_name');
  if (exactHit) return exactHit;

  const stripped = stripSponsor(event.venue_name);
  if (stripped && stripped !== name) {
    const strippedHit = accept(event, unique(index.byName.get(stripped) || []), 'sponsor_suffix');
    if (strippedHit) return strippedHit;
  }

  const withoutCity = name.replace(/ boston$/, '');
  if (withoutCity && withoutCity !== name && withoutCity.length >= 6) {
    const cityHit = accept(event, unique(index.byName.get(withoutCity) || []), 'city_suffix');
    if (cityHit) return cityHit;
  }

  const num = streetNumber(event.address);
  if (num && event.address) {
    const key = num + '|' + normalizeVenueName(String(event.address).replace(/^\s*\d+[a-z]?\b/i, ''));
    const streetHit = unique(index.byStreet.get(key) || []);
    // Address-only matches still need the directory name to share a distinctive token
    // with the provider name, so a taproom at the same street number cannot win.
    if (streetHit) {
      const venueTokens = new Set(normalizeVenueName(streetHit.name).split(' ').filter(t => t.length > 3));
      const eventTokens = name.split(' ').filter(t => t.length > 3);
      if (eventTokens.some(t => venueTokens.has(t))) {
        const hit = accept(event, streetHit, 'street_address');
        if (hit) return hit;
      }
    }
  }
  return null;
}

async function loadDirectory(db) {
  const r = await db.query(`SELECT v.id, v.slug, v.name, v.address, v.lat, v.lng
    FROM venues v WHERE ${availableVenueSQL('v')}`);
  return indexDirectory(r.rows);
}

async function relinkUnmatchedEvents(db, directory) {
  const index = directory && directory.bySlug ? directory : await loadDirectory(db);
  const events = await db.query(`SELECT id, venue_name, lat, lng FROM events
    WHERE venue_id IS NULL AND is_active IS TRUE AND venue_name IS NOT NULL`);
  let linked = 0;
  for (const event of events.rows) {
    const hit = matchVenue(index, event);
    if (!hit) continue;
    const up = await db.query('UPDATE events SET venue_id=$2, updated_at=NOW() WHERE id=$1 AND venue_id IS NULL', [event.id, hit.id]);
    linked += up.rowCount;
  }
  return { checked: events.rows.length, linked };
}

module.exports = {
  normalizeVenueName, stripSponsor, streetNumber, meters, indexDirectory,
  matchVenue, loadDirectory, relinkUnmatchedEvents, MAX_METERS,
};
