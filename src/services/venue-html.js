'use strict';

const {publicPhoto} = require('./venue-helpers');
const {friendlyHours, friendlyPhone} = require('./venue-format');
const siteChrome = require('./site-chrome.json');
const ORIGIN = 'https://scenelink.app';
// Frontend asset revision; web/frontend-tools/finalize.py keeps it in sync with the Netlify build.
const ASSET_TAG = 'connected-20270102-launch-complete';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function placeIcon(kind) {
  const paths = {
    save: '<path d="M12 20s-7-4.35-7-9.15C5 8.1 6.7 6.5 8.85 6.5c1.35 0 2.45.7 3.15 1.75.7-1.05 1.8-1.75 3.15-1.75C17.3 6.5 19 8.1 19 10.85 19 15.65 12 20 12 20z"/>',
    share: '<path d="M12 4v10"/><path d="m8 8 4-4 4 4"/><path d="M5 13v6h14v-6"/>',
    directions: '<path d="M12 21s6-5.1 6-10a6 6 0 1 0-12 0c0 5 6 10 6 10z"/><circle cx="12" cy="11" r="2"/>',
    call: '<path d="M7.2 3.8h2.6l1.3 3.4-1.7 1.2a11.2 11.2 0 0 0 5.2 5.2l1.2-1.7 3.4 1.3v2.6a1.8 1.8 0 0 1-1.9 1.8A14.6 14.6 0 0 1 5.4 5.7a1.8 1.8 0 0 1 1.8-1.9z"/>',
    more: '<circle cx="6.5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="17.5" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  };
  return `<svg class="sl-place-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths[kind] || ''}</svg>`;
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function friendlyDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${MONTHS[Number(m[2]) - 1] || m[2]} ${Number(m[3])}, ${m[1]}` : String(value || '');
}

const ICONS = {
  address: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
  hours: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  phone: '<path d="M6.6 3.5h2.6l1.4 4-1.9 1.3a11 11 0 0 0 6.5 6.5l1.3-1.9 4 1.4v2.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z"/>',
  price: '<path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1l8 8a1.4 1.4 0 0 1 0 2l-7.1 7.1a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.4"/>',
  website: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.4 5.2 3.4 8.5s-1 6.1-3.4 8.5c-2.4-2.4-3.4-5.2-3.4-8.5s1-6.1 3.4-8.5z"/>',
  reservation: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/>',
};

function hostOf(value) {
  try { return new URL(value).hostname.replace(/^www\./, ''); } catch (_) { return ''; }
}

function formatVenueAddress(venue) {
  const street = String((venue && venue.address) || '').trim();
  const city = String((venue && venue.city) || '').trim();
  const state = String((venue && venue.state) || '').trim();
  const zip = String((venue && venue.zip_code) || '').trim();
  if (!street) return [city, state, zip].filter(Boolean).join(', ');
  const low = street.toLowerCase();
  const parts = [street];
  if (city && !low.includes(city.toLowerCase())) parts.push(city);
  const escapedState = state.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (state && !new RegExp('(?:^|[,\\s])' + escapedState + '(?:$|[,\\s])', 'i').test(street)) parts.push(state);
  if (zip && !low.includes(zip.toLowerCase())) parts.push(zip);
  return parts.join(', ');
}

// One friendly, honest detail row: the value (linked when actionable) and its verification badge.
function fact(key, name, value, evidence, href) {
  const has = Boolean(value);
  const shown = has
    ? (href ? `<a href="${esc(href)}"${/^https:/.test(href) ? ' rel="noopener noreferrer" target="_blank"' : ''}>${esc(value)}</a>` : esc(value))
    : '<span class="slv-fact-empty">Not listed yet</span>';
  const badge = !has ? ''
    : evidence
      ? `<span class="slv-badge slv-badge--ok" title="${esc(label(evidence))}">Verified ${esc(friendlyDate(evidence.observed_at))}</span>`
      : '<span class="slv-badge" title="Unverified: from public listings, not yet checked against a reviewed source">Not yet verified</span>';
  return `<div class="slv-fact${has ? '' : ' slv-fact--empty'}"><dt><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[key]}</svg>${esc(name)}</dt><dd><span class="slv-fact-value">${shown}</span>${badge}</dd></div>`;
}

function placeType(type) {
  const value = String(type || '').toLowerCase();
  if (/bar|nightclub|lounge|pub|brewery/.test(value)) return 'BarOrPub';
  if (/cafe|coffee/.test(value)) return 'CafeOrCoffeeShop';
  if (/restaurant|dining/.test(value)) return 'Restaurant';
  return 'LocalBusiness';
}

function renderVenuePage(venue) {
  if (!venue || typeof venue.name !== 'string' || !venue.name || typeof venue.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,200}$/.test(venue.slug)) {
    throw new Error('Venue page requires a name and slug');
  }
  const url = `${ORIGIN}/venues/${encodeURIComponent(venue.slug)}`;
  const where = [venue.neighborhood, venue.city || 'Boston'].filter(Boolean).join(', ');
  // Tab titles keep the venue name first and use a pipe separator: "<Venue name> | SceneLink".
  const title = `${venue.name} | SceneLink`;
  const description = [venue.name, venue.cuisine || venue.category || venue.type, where].filter(Boolean).join(' · ')
    + '. Hours, price, and contact details are shown when SceneLink has them.';
  const addressEvidence = reviewed(venue, 'address');
  const phoneEvidence = reviewed(venue, 'phone');
  const hoursEvidence = reviewed(venue, 'hours_display') || reviewed(venue, 'hours_json');
  const priceEvidence = reviewed(venue, 'price_level');
  const reservation = (() => {
    const raw = typeof venue.reservation_url === 'string' && venue.reservation_url.startsWith('https://') ? venue.reservation_url : '';
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (/opentable\.com$/i.test(parsed.hostname) && /^\/s\/?$/.test(parsed.pathname)) return '';
      if (/resy\.com$/i.test(parsed.hostname) && /\/search/.test(parsed.pathname)) return '';
      return raw;
    } catch (_) { return ''; }
  })();
  const bookLabel = url => {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      if (/resy\.com$/i.test(host)) return 'Book on Resy';
      if (/opentable\.com$/i.test(host)) return 'Book on OpenTable';
      if (/(^|\.)exploretock\.com$/i.test(host) || /(^|\.)tock\.com$/i.test(host)) return 'Book on Tock';
      if (/sevenrooms\.com$/i.test(host)) return 'Book on SevenRooms';
      return 'Book';
    } catch (_) { return 'Book'; }
  };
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
  // Show the details we have as cards; list the ones we don't in one quiet line instead of empty boxes.
  const fullAddress = formatVenueAddress(venue);
  const directionsQuery = located ? (lat + ',' + lng) : [venue.name, fullAddress].filter(Boolean).join(' ');
  const directionsHref = (located || fullAddress) ? ('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(directionsQuery)) : '';
  const factList = [
    fact('address', 'Address', fullAddress, addressEvidence, located ? mapLink : ''),
    fact('hours', 'Hours', friendlyHours(venue.hours_display), hoursEvidence),
    fact('phone', 'Phone', friendlyPhone(venue.phone), phoneEvidence, venue.phone ? 'tel:' + String(venue.phone).replace(/[^0-9+]/g, '') : ''),
    fact('price', 'Price', price, priceEvidence),
    fact('website', 'Website', website ? (hostOf(website) || website) : '', reviewed(venue, 'website'), website),
    fact('reservation', 'Reservations', reservation ? (hostOf(reservation) || 'Reserve') : '', reviewed(venue, 'reservation_url'), reservation)
  ];
  const shownFacts = factList.filter(html => !html.includes('slv-fact--empty'));
  const missingFacts = factList.filter(html => html.includes('slv-fact--empty')).map(html => /<\/svg>([^<]+)<\/dt>/.exec(html)[1]);
  const missingText = missingFacts.length > 1 ? missingFacts.slice(0, -1).join(', ') + ' and ' + missingFacts[missingFacts.length - 1] : missingFacts.join('');
  const factsHtml = (shownFacts.length ? `<dl class="slv-facts">\n${shownFacts.join('\n')}\n</dl>` : '')
    ; // Fields we don't have are simply not shown (no "Not listed yet" line).
  void missingText;
  const isClaimed = venue.is_claimed === true;
  const ownerBadgeHtml = isClaimed
    ? ' <span class="slv-owner-badge" title="This listing is managed by its verified owner"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>Verified owner</span>'
    : '';
  const activePromos = Array.isArray(venue.active_promos) ? venue.active_promos.filter(p => p && p.title) : [];
  const promosHtml = activePromos.length
    ? `<section class="slv-promos" aria-labelledby="slvPromosTitle"><div class="slv-section-head"><h2 id="slvPromosTitle">Specials &amp; Promotions</h2><span class="slv-section-tag">From the owner</span></div><div class="slv-promo-grid">${activePromos.map(p => {
        const range = [p.starts_at ? friendlyDate(String(p.starts_at).slice(0, 10)) : '', p.ends_at ? friendlyDate(String(p.ends_at).slice(0, 10)) : ''].filter(Boolean).join(' – ');
        return `<article class="slv-promo-card"><h3>${esc(p.title)}</h3>${p.description ? `<p>${esc(p.description)}</p>` : ''}${range ? `<p class="slv-promo-dates">${esc(range)}</p>` : ''}</article>`;
      }).join('')}</div></section>`
    : '';
  const ownerPhotos = Array.isArray(venue.owner_photos) ? venue.owner_photos.filter(p => p && typeof p.url === 'string' && p.url.startsWith('https://')) : [];
  const galleryHtml = ownerPhotos.length
    ? `<section class="slv-gallery" aria-labelledby="slvGalleryTitle"><div class="slv-section-head"><h2 id="slvGalleryTitle">From the Owner</h2><span class="slv-section-tag">${ownerPhotos.length} photo${ownerPhotos.length === 1 ? '' : 's'}</span></div><div class="slv-gallery-grid">${ownerPhotos.map(p => `<figure class="slv-gallery-item"><img src="${esc(p.url)}" alt="${esc(p.caption || venue.name)}" loading="lazy" referrerpolicy="no-referrer">${p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : ''}</figure>`).join('')}</div></section>`
    : '';
  const claimHref = venue.id
    ? `/business?claim=${encodeURIComponent(venue.name)}&venue_id=${encodeURIComponent(venue.id)}`
    : `/business?claim=${encodeURIComponent(venue.name)}`;
  const claimBarHtml = !isClaimed
    ? `<p class="slv-claim-bar"><span>Own this venue?</span> <a href="${esc(claimHref)}">Claim it</a></p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="preload" href="/fonts/inter-latin-var.woff2" as="font" type="font/woff2" crossorigin><style id="sl-font-inter">@font-face{font-family:"Inter";font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-var.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}</style>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:site_name" content="SceneLink">
<meta property="og:image" content="${esc(imageUrl || ORIGIN + '/images/og/scenelink-og-1200x630.png')}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(imageUrl || ORIGIN + '/images/og/scenelink-og-1200x630.png')}">
<script type="application/ld+json">${jsonLd(schema)}</script>
<meta name="sl-page-context" content="${esc(context)}">
<link rel="stylesheet" href="/css/sl-venue-page.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-auth-ui.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-global-discovery.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-footer.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-header.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-motion.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-save-kit.css?v=${ASSET_TAG}">
<script src="/env.js"></script>
</head>
<body class="sl-venue-page">
${siteChrome.header.replace('/js/sl-header-boot.js', '/js/sl-header-boot.js?v=' + ASSET_TAG)}
<a id="slvBackMap" class="slv-back slv-back--bar" href="/map" hidden>← Back to map</a>
<main>
<p class="slv-eyebrow">${esc(where || 'Boston')}${ownerBadgeHtml}</p>
<h1>${esc(venue.name)}</h1>
<p class="slv-meta">${[venue.type, venue.cuisine, where].filter(Boolean).map(part => `<span>${esc(part)}</span>`).join('') || '<span>Boston</span>'}</p>
${venue.id ? `<div class="slv-actions sl-place-actions sl-place-actions--sheet" data-sl-venue-id="${esc(venue.id)}"><a class="sl-place-primary" data-sl-action="plan" data-sl-venue-id="${esc(venue.id)}" href="${esc('/plan-with-friends?venue_id=' + encodeURIComponent(venue.id))}">Plan with friends</a>${reservation ? `<a class="sl-place-book" href="${esc(reservation)}" target="_blank" rel="noopener noreferrer">${esc(bookLabel(reservation))} ↗</a>` : ''}<div class="sl-place-icons"><button type="button" class="sl-place-icon" data-sl-action="save" data-sl-venue-id="${esc(venue.id)}" data-sl-venue-name="${esc(venue.name)}" data-sl-venue-slug="${esc(venue.slug)}" aria-pressed="false" aria-label="${esc('Save ' + venue.name)}">${placeIcon('save')}</button><button type="button" class="sl-place-icon" data-sl-action="share" data-sl-venue-id="${esc(venue.id)}" data-sl-venue-name="${esc(venue.name)}" data-sl-venue-slug="${esc(venue.slug)}" aria-label="${esc('Share ' + venue.name)}">${placeIcon('share')}</button>${directionsHref ? `<a class="sl-place-icon" data-sl-directions data-lat="${located ? esc(lat) : ''}" data-lng="${located ? esc(lng) : ''}" data-name="${esc(venue.name)}" data-address="${esc(fullAddress)}" href="${esc(directionsHref)}" target="_blank" rel="noopener noreferrer" aria-label="${esc('Directions to ' + venue.name)}">${placeIcon('directions')}</a>` : ''}${venue.phone ? `<a class="sl-place-icon" href="${esc('tel:' + String(venue.phone).replace(/[^0-9+]/g, ''))}" aria-label="${esc('Call ' + venue.name)}">${placeIcon('call')}</a>` : ''}<button type="button" class="sl-place-icon" data-sl-more aria-expanded="false" aria-label="More actions">${placeIcon('more')}</button></div><div class="sl-place-menu" hidden><button type="button" data-review-venue>Write a review</button>${website ? `<a href="${esc(website)}" target="_blank" rel="noopener noreferrer">Venue website ↗</a>` : ''}</div></div>` : ''}
${imageUrl ? `<figure class="slv-hero" data-sl-venue-hero data-venue-name="${esc(venue.name)}" data-venue-type="${esc(venue.type || venue.category || 'Boston spot')}" data-venue-where="${esc(where)}"><img src="${esc(imageUrl)}" alt="${esc(alt)}">${credit ? `<figcaption>${credit}</figcaption>` : ''}</figure>` : '<p class="slv-nophoto">No photo yet for this venue.</p>'}
${promosHtml}
${galleryHtml}
<section class="slv-details" aria-labelledby="slvDetailsTitle">
<h2 id="slvDetailsTitle">Details</h2>
${factsHtml}
</section>
${located ? `<section class="slv-map" aria-labelledby="slvMapTitle"><h2 id="slvMapTitle">Location</h2><div class="sl-minimap" data-sl-minimap data-lat="${esc(lat)}" data-lng="${esc(lng)}" data-label="${esc(venue.name)}" data-kind="venue" role="img" aria-label="${esc('Map showing ' + venue.name)}"></div><p><a href="${esc(mapLink)}">Open on the SceneLink map</a></p></section>` : ''}
<section class="slv-cta"><div><h2>Planning a night out?</h2><p>Ask the Concierge what pairs well with ${esc(venue.name)} nearby.</p></div><button type="button" class="slv-ask" data-sl-concierge="${esc('What should I pair with ' + venue.name + ' nearby?')}">Ask Concierge</button></section>
${claimBarHtml}
<section class="slv-reviews" id="slVenueReviews" data-venue-id="${esc(venue.id || '')}" aria-labelledby="slvReviewsTitle">
<h2 id="slvReviewsTitle">Reviews</h2>
<div data-sl-venue-page-reviews><p>Loading reviews…</p></div>
</section>
<p class="slv-links">${venue.neighborhood ? `<a class="slv-more" href="${esc('/explore?neighborhood=' + encodeURIComponent(venue.neighborhood))}">More in ${esc(venue.neighborhood)} →</a>` : ''}<a href="${esc(ORIGIN + '/explore?venue=' + encodeURIComponent(venue.id || venue.slug))}">Open the interactive listing</a></p>
</main>
${siteChrome.footer}
<script src="/js/config.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-api.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-auth-core.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-auth-ui.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-connected-api.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-connected-actions.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-venue-activity-9a.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-review-modal.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-venue-page-reviews.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-global-discovery.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-newsletter-form.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-footer.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-header.js?v=${ASSET_TAG}" defer></script>
<script src="/js/sl-motion.js?v=${ASSET_TAG}" defer></script>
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
