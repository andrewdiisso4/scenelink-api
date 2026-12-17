'use strict';
// Event images come only from the linked venue's own photo, never from ticketing feed artwork.
// Order (Andrew, Dec 17 2026): admin cover choice, then credited or licensed photo of the venue,
// then a credited Mapillary street view, then the venue's existing Google photo. No photo: the
// page shows the branded tile instead (null here).
const helpers = require('./venue-helpers');

const KINDS = ['admin_cover', 'licensed', 'credited', 'mapillary', 'google'];

/** Pick the image for an event from its linked venue row. allowGoogle:false for map surfaces. */
function eventVenuePhoto(venue, {allowGoogle = true} = {}) {
  if (!venue || typeof venue !== 'object' || venue.is_active === false) return null;
  const choice = venue.admin_photo;
  if (choice && typeof choice === 'object' && choice.mode === 'cover') {
    const cover = helpers.displayableImageUrl(choice.url);
    if (cover && (allowGoogle || !/\/api\/photo\?/.test(cover))) return {url: cover, kind: 'admin_cover', credited: null, licensed: null};
  }
  const row = helpers.applyAdminPhoto(venue);
  const licensed = helpers.licensedPhotoFor ? helpers.licensedPhotoFor(row) : null;
  if (licensed && licensed.url) return {url: licensed.url, kind: 'licensed', credited: null, licensed};
  const credited = helpers.creditedPhotoFor(row);
  if (credited && !credited.street_view) return {url: credited.url, kind: 'credited', credited, licensed: null};
  if (credited && credited.street_view) return {url: credited.url, kind: 'mapillary', credited, licensed: null};
  if (allowGoogle) {
    const google = helpers.googlePhotoUrl ? helpers.googlePhotoUrl(row) : null;
    if (google) return {url: google, kind: 'google', credited: null, licensed: null};
  }
  return null;
}

/** Public, credit-only shape for API responses. */
function publicEventPhoto(photo) {
  if (!photo) return null;
  const c = photo.credited, l = photo.licensed;
  return {
    url: photo.url, kind: photo.kind, street_view: photo.kind === 'mapillary',
    credit: c ? {kind: c.kind, text: c.credit_text, source_url: c.source_url, author: c.author, license: c.license, license_url: c.license_url, title: c.title}
      : l ? {kind: 'licensed', text: 'Photo: ' + l.title + ' by ' + l.author, source_url: l.source, author: l.author, license: l.license, license_url: l.licenseUrl, title: l.title}
      : photo.kind === 'google' ? {kind: 'google', text: 'Photo via Google', source_url: null} : null,
  };
}

/** Category icon key for the branded fallback tile. */
function eventTileKind(event) {
  const c = String((event && (event.category + ' ' + (event.event_class || ''))) || '').toLowerCase();
  if (/music|concert|jazz|dj/.test(c)) return 'music';
  if (/sport|hockey|basketball|baseball|football|soccer/.test(c)) return 'sports';
  if (/comedy/.test(c)) return 'comedy';
  if (/theat|art|museum|film|dance|opera|ballet/.test(c)) return 'arts';
  if (/food|drink|wine|beer|tasting/.test(c)) return 'food';
  return 'event';
}

module.exports = {eventVenuePhoto, publicEventPhoto, eventTileKind, KINDS};
