'use strict';
const {fieldEvidence} = require('./venue-facts');
const {safePublicHttps, publicPhoto} = require('./venue-helpers');

/** Owner editing view, not the consumer display policy. Keep editable stored
 * values unchanged, but never expose internal review notes or duplicate links.
 * Apply at every business venue response, even today's narrow SELECTs, so later
 * projection changes cannot accidentally expose the review columns.
 */
/** The photo consumers see for this venue, for the owner dashboard header.
 * Google proxy URLs are skipped so the dashboard never triggers paid photo calls. */
function displayPhoto(row) {
  let p = null;
  try { p = publicPhoto(row); } catch (_) { return null; }
  if (!p || !p.url || !p.has_real_photo || String(p.url).startsWith('/api/photo')) return null;
  const c = p.credited, l = p.licensed;
  let credit = null;
  if (c && c.kind === 'website') credit = 'Photo via venue website';
  else if (c) credit = 'Photo: ' + (c.author || (c.kind === 'flickr_cc' ? 'Flickr' : 'Wikimedia Commons')) + (c.license ? ' · ' + c.license : '');
  else if (l) credit = 'Photo: ' + (l.author || 'licensed photo');
  return {url: p.url, credit};
}

function businessVenue(row) {
  if (row == null) return null;
  const venue = {...row};
  delete venue.duplicate_of;
  delete venue.duplicate_review;
  const evidence = fieldEvidence(row, safePublicHttps);
  venue.field_provenance = evidence;
  venue.reviewed_fields = Object.keys(evidence).sort();
  venue.display_photo = displayPhoto(row);
  return venue;
}
module.exports = {businessVenue};
