'use strict';

const {publicPhoto} = require('./venue-helpers');
const siteChrome = require('./site-chrome.json');
const ORIGIN = 'https://scenelink.app';
// Frontend asset revision; web/frontend-tools/finalize.py keeps it in sync with the Netlify build.
const ASSET_TAG = 'connected-20261216-saving-v1';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function jsonLd(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[/\u2028\u2029]/g, ch => ch === '/' ? '\\/' : ch === '\u2028' ? '\\u2028' : '\\u2029');
}

function reviewed(venue, field) {
  const evidence = venue && venue.field_provenance && venue.field_provenance[field];
  return evidence && evidence.status === 'reviewed' ? evidence : null;
}

function label(evidence) {
  return evidence ? `Verified ${evidence.observed_at}` : 'Unverified';
}

function placeType(type) {
  const value = String(type || '').toLowerCase();
  if (/bar|nightclub|lounge|pub|brewery/.test(value)) return 'BarOrPub';
  if (/cafe|coffee/.test(value)) return 'CafeOrCoffeeShop';
  if (/restaurant|dining/.test(value)) return 'Restaurant';
  return 'LocalBusiness';
}

function row(name, value, evidence) {
  return `<tr><th scope="row">${esc(name)}</th><td>${esc(value || 'Not provided')}</td><td>${esc(label(evidence))}</td></tr>`;
}

function renderVenuePage(venue) {
  if (!venue || typeof venue.name !== 'string' || !venue.name || typeof venue.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,200}$/.test(venue.slug)) {
    throw new Error('Venue page requires a name and slug');
  }
  const url = `${ORIGIN}/venues/${encodeURIComponent(venue.slug)}`;
  const where = [venue.neighborhood, venue.city || 'Boston'].filter(Boolean).join(', ');
  const title = `${venue.name}${where ? ` in ${where}` : ''} | SceneLink`;
  const description = [venue.name, venue.cuisine || venue.category || venue.type, where].filter(Boolean).join(' · ')
    + '. Hours, price, and contact details are shown only as stored, and each field is marked verified or unverified.';
  const addressEvidence = reviewed(venue, 'address');
  const phoneEvidence = reviewed(venue, 'phone');
  const hoursEvidence = reviewed(venue, 'hours_display') || reviewed(venue, 'hours_json');
  const priceEvidence = reviewed(venue, 'price_level');
  const website = typeof venue.website === 'string' && venue.website.startsWith('https://') ? venue.website : '';
  const price = priceEvidence && Number.isInteger(venue.price_level) ? '$'.repeat(venue.price_level) : (venue.price_label || '');
  const schema = {
    '@context': 'https://schema.org',
    '@type': placeType(venue.type),
    name: venue.name,
    url,
  };
  if (addressEvidence && venue.address) {
    schema.address = {'@type': 'PostalAddress', streetAddress: venue.address, addressLocality: venue.city || 'Boston', addressRegion: venue.state || 'MA', postalCode: venue.zip_code || undefined, addressCountry: 'US'};
  }
  if (phoneEvidence && venue.phone) schema.telephone = venue.phone;
  if (hoursEvidence && venue.hours_display) schema.openingHours = venue.hours_display;
  if (priceEvidence && price) schema.priceRange = price;
  if (website) schema.sameAs = website;
  const photo = publicPhoto(venue);
  const image = photo.url && (photo.url.startsWith('https://') || photo.url.startsWith('/api/photo?') || (photo.licensed && photo.url.startsWith('/images/venues/'))
    || (photo.credited && photo.credited.street_view && photo.url.startsWith('/api/street-photo/'))) ? photo.url : '';
  const imageUrl = image.startsWith('/') ? ORIGIN + image : image;
  const alt = photo.licensed ? `${venue.name} exterior, photographed ${photo.licensed.date}` : venue.name;
  const c = photo.credited;
  const report = c ? ` · <a href="${esc(c.report_url)}">Report this photo</a>` : '';
  const credit = c && image
    ? (c.kind === 'venue_website'
      ? `<p class="sl-photo-credit">Photo via <a href="${esc(c.source_url)}" rel="noopener noreferrer">venue website</a>${report}</p>`
      : c.kind === 'mapillary'
        ? `<p class="sl-photo-credit">Street view © <a href="${esc(c.source_url)}" rel="noopener noreferrer">Mapillary contributors</a>, <a href="${esc(c.license_url || 'https://creativecommons.org/licenses/by-sa/4.0/')}" rel="noopener noreferrer">CC BY-SA 4.0</a>. Street-level image near this address; it may not show the venue's current appearance.${report}</p>`
        : `<p class="sl-photo-credit">Photo: <a href="${esc(c.source_url)}" rel="noopener noreferrer">${esc(c.title || (c.kind === 'flickr_cc' ? 'Flickr photo' : 'Wikimedia Commons file'))} by ${esc(c.author)}</a> · ${c.license_url ? `<a href="${esc(c.license_url)}" rel="noopener noreferrer">${esc(c.license)}</a>` : esc(c.license)} (via ${c.kind === 'flickr_cc' ? 'Flickr' : 'Wikimedia Commons'})${report}</p>`)
    : photo.licensed && image
    ? `<p class="sl-photo-credit">Photo: <a href="${esc(photo.licensed.source)}" rel="noopener noreferrer">${esc(photo.licensed.title)} by ${esc(photo.licensed.author)}</a> · <a href="${esc(photo.licensed.licenseUrl)}" rel="noopener noreferrer">${esc(photo.licensed.license)}</a>. Photographed ${esc(photo.licensed.date)}. ${esc(photo.licensed.changes)}</p>`
    : '';
  if (imageUrl) schema.image = imageUrl;
  const lat = Number(venue.lat), lng = Number(venue.lng);
  const located = venue.lat != null && venue.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  if (located) schema.geo = {'@type': 'GeoCoordinates', latitude: lat, longitude: lng};
  const context = JSON.stringify({type: 'venue', id: venue.id || null, slug: venue.slug, name: venue.name, neighborhood: venue.neighborhood || null});
  const mapLink = '/map?focus=' + encodeURIComponent('venue:' + (venue.id || venue.slug));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:site_name" content="SceneLink">
${imageUrl ? `<meta property="og:image" content="${esc(imageUrl)}">` : ''}
<meta name="twitter:card" content="summary">
<script type="application/ld+json">${jsonLd(schema)}</script>
<meta name="sl-page-context" content="${esc(context)}">
<link rel="stylesheet" href="/css/sl-venue-page.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-auth-ui.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-global-discovery.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-footer.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-header.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-save-kit.css?v=${ASSET_TAG}">
<script src="/env.js"></script>
</head>
<body class="sl-venue-page">
${siteChrome.header.replace('/js/sl-header-boot.js', '/js/sl-header-boot.js?v=' + ASSET_TAG)}
<a id="slvBackMap" class="slv-back slv-back--bar" href="/map" hidden>← Back to map</a>
<main>
<p>Boston venue directory</p>
<h1>${esc(venue.name)}</h1>
<p>${esc([venue.type, venue.cuisine, where].filter(Boolean).join(' · ') || 'Boston')}</p>
${venue.id ? `<div class="slv-actions" data-sl-venue-id="${esc(venue.id)}"><button type="button" class="slv-action" data-sl-action="save" data-sl-venue-id="${esc(venue.id)}" data-sl-venue-name="${esc(venue.name)}" data-sl-venue-slug="${esc(venue.slug)}" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.8 4.5c2.1 0 3.6 1.2 5.2 3.1 1.6-1.9 3.1-3.1 5.2-3.1 3.8 0 5.9 3.9 4.4 7.3C19.5 16.4 12 21 12 21z"/></svg><span class="sl-btn-label">Save</span></button><button type="button" class="slv-action" data-sl-action="add-to-list" data-sl-venue-id="${esc(venue.id)}" data-sl-venue-name="${esc(venue.name)}"><span aria-hidden="true">＋</span><span>Add to list</span></button><button type="button" class="slv-action" data-sl-action="share" data-sl-venue-id="${esc(venue.id)}" data-sl-venue-name="${esc(venue.name)}" data-sl-venue-slug="${esc(venue.slug)}"><span aria-hidden="true">↗</span><span>Share</span></button></div>` : ''}
${imageUrl ? `<img src="${esc(imageUrl)}" alt="${esc(alt)}">${credit}` : '<p>No verified photo is stored for this venue.</p>'}
<table>
<thead><tr><th scope="col">Field</th><th scope="col">Stored value</th><th scope="col">Status</th></tr></thead>
<tbody>
${row('Address', [venue.address, venue.city, venue.state, venue.zip_code].filter(Boolean).join(', '), addressEvidence)}
${row('Hours', venue.hours_display, hoursEvidence)}
${row('Phone', venue.phone, phoneEvidence)}
${row('Price', price, priceEvidence)}
${row('Website', website, reviewed(venue, 'website'))}
${row('Reservation link', venue.reservation_url, reviewed(venue, 'reservation_url'))}
</tbody>
</table>
${located ? `<section class="slv-map" aria-labelledby="slvMapTitle"><h2 id="slvMapTitle">Location</h2><div class="sl-minimap" data-sl-minimap data-lat="${esc(lat)}" data-lng="${esc(lng)}" data-label="${esc(venue.name)}" data-kind="venue" role="img" aria-label="${esc('Map showing ' + venue.name)}"></div><p><a href="${esc(mapLink)}">Open on the SceneLink map</a> · <a href="${esc('https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lng + '#map=17/' + lat + '/' + lng)}" rel="noopener">OpenStreetMap</a></p></section>` : '<p>No map location is stored for this venue.</p>'}
<p><button type="button" class="slv-ask" data-sl-concierge="${esc('What should I pair with ' + venue.name + ' nearby?')}">Ask Concierge about ${esc(venue.name)}</button></p>
<p>Verified means a reviewed source still matches the stored value. Unverified values are not confirmed. Open-now status is ${esc(venue.open_now_status || 'unknown')} from listed hours only.</p>
<p><a href="${esc(ORIGIN + '/explore?venue=' + encodeURIComponent(venue.id || venue.slug))}">Open the interactive listing</a></p>
${website ? `<p><a href="${esc(website)}">Venue website</a></p>` : ''}
${siteChrome.venueCompact}
</main>
${siteChrome.footerSlim}
<script src="/js/config.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-api.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-auth-core.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-auth-ui.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-connected-api.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-connected-actions.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-global-discovery.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-newsletter-form.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-footer.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-header.js?v=${ASSET_TAG}" defer></script>
</body>
</html>
`;
}

function renderNotFound() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Venue not found | SceneLink</title><meta name="robots" content="noindex"></head><body><h1>Venue not found</h1><p>This listing is not in the active SceneLink directory.</p><p><a href="${ORIGIN}/explore">Browse venues</a></p></body></html>`;
}

function renderVenueSitemap(rows) {
  const body = (Array.isArray(rows) ? rows : []).map(row => {
    if (!row || !/^[A-Za-z0-9][A-Za-z0-9-]{0,200}$/.test(row.slug || '')) return '';
    const lastmod = row.updated_at && Number.isFinite(new Date(row.updated_at).getTime()) ? `<lastmod>${esc(new Date(row.updated_at).toISOString())}</lastmod>` : '';
    return `<url><loc>${esc(ORIGIN + '/venues/' + encodeURIComponent(row.slug))}</loc>${lastmod}</url>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>\n`;
}

module.exports = {renderVenuePage, renderNotFound, renderVenueSitemap, esc, ASSET_TAG, ORIGIN, siteChrome};
