'use strict';
// Server-rendered, shareable event page: /events/<id>. Facts come only from the reviewed event row and
// its linked venue. The hero is a Ticketmaster image when the provider supplied one, otherwise the
// venue's own photo, otherwise a branded category tile.
const {esc, ASSET_TAG, ORIGIN, siteChrome} = require('./venue-html');
const {eventTileKind} = require('./event-photo');
const {googleCalendarUrl, outlookCalendarUrl, directionsLinks, rideshareLinks} = require('./event-actions');

const OG_DEFAULT = ORIGIN + '/images/og/scenelink-og-1200x630.png';
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const CAT = {music: 'Live music', sports: 'Sports', arts: 'Arts & theater', comedy: 'Comedy', food: 'Food & drink', event: 'Event'};

function jsonLd(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ch => ch === '\u2028' ? '\\u2028' : '\\u2029');
}
function parts(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  return {y: +m[1], mo: +m[2], d: +m[3], wd: d.getUTCDay()};
}
function longDate(date) {
  const p = parts(date);
  return p ? DAYS[p.wd] + ', ' + MONTHS[p.mo - 1] + ' ' + p.d + ', ' + p.y : '';
}
function shortDate(date) {
  const p = parts(date);
  return p ? DAYS[p.wd].slice(0, 3) + ', ' + MONTHS[p.mo - 1].slice(0, 3) + ' ' + p.d : '';
}
function clock(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return '';
  const h = +m[1], min = m[2];
  return (h % 12 || 12) + (min === '00' ? '' : ':' + min) + ' ' + (h < 12 ? 'AM' : 'PM');
}
/** ISO start with the Boston offset for that day (EST -05:00 / EDT -04:00). */
function isoStart(date, time) {
  const p = parts(date);
  if (!p) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  if (!m) return date;
  let offset = '-05:00';
  try {
    const name = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', timeZoneName: 'shortOffset'})
      .formatToParts(new Date(Date.UTC(p.y, p.mo - 1, p.d, 17))).find(x => x.type === 'timeZoneName');
    const o = name && /GMT([+-])(\d{1,2})/.exec(name.value);
    if (o) offset = o[1] + String(o[2]).padStart(2, '0') + ':00';
  } catch (_) {}
  return date + 'T' + String(m[1]).padStart(2, '0') + ':' + m[2] + ':00' + offset;
}
function host(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; }
}
function ticketHost(event) {
  const u = event.event_url || event.source_url || '';
  if (/ticketmaster|universe\.com|livenation/i.test(u)) return 'Ticketmaster';
  if (/eventbrite/i.test(u)) return 'Eventbrite';
  return host(u) || 'the event site';
}

const TILE_ICONS = {
  music: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  sports: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5.5a2.5 2.5 0 0 0 2.6 3.6M16 6h2.5a2.5 2.5 0 0 1-2.6 3.6M12 13v4M9 20h6M10 17h4v3h-4z"/>',
  arts: '<path d="M4 5h8v6a4 4 0 0 1-8 0zM12 9h8v6a4 4 0 0 1-8 0"/><path d="M6.5 8.5h.01M9.5 8.5h.01M14.5 12.5h.01M17.5 12.5h.01"/>',
  comedy: '<circle cx="12" cy="12" r="8.5"/><path d="M8 14.5c1 1.4 2.4 2 4 2s3-.6 4-2M9 10h.01M15 10h.01"/>',
  food: '<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M17 3c-1.7 1-2.5 3-2.5 6v3H17v9"/>',
  event: '<path d="M4 9a2 2 0 0 0 0 4v4h16v-4a2 2 0 0 0 0-4V5H4z"/><path d="M14 5v14" stroke-dasharray="2 2"/>',
};
/** Branded fallback tile: category icon on the gold gradient (no lone letter). */
function tile(kind, label, cls) {
  const k = TILE_ICONS[kind] ? kind : 'event';
  return '<div class="' + (cls || 'sle-tile') + ' sle-tile--' + k + '" role="img" aria-label="' + esc(label || CAT[k]) + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + TILE_ICONS[k] + '</svg><span class="sle-tile-label">' + esc(CAT[k]) + '</span></div>';
}
function eventPhoto(event) {
  if (event && event.hero_photo && event.hero_photo.url) return event.hero_photo;
  if (event && event.provider_photo && event.provider_photo.url) return event.provider_photo;
  if (event && event.venue_photo && event.venue_photo.url) return event.venue_photo;
  return null;
}
function photoCredit(photo) {
  const c = photo && photo.credit;
  if (!c) return '';
  if (c.kind === 'ticketmaster') return '<figcaption class="sl-photo-credit">Image via Ticketmaster</figcaption>';
  if (c.kind === 'google') return '<figcaption class="sl-photo-credit">Venue photo via Google</figcaption>';
  if (c.kind === 'venue_website') return '<figcaption class="sl-photo-credit">Venue photo via <a href="' + esc(c.source_url) + '" rel="noopener noreferrer">venue website</a></figcaption>';
  if (c.kind === 'mapillary') return '<figcaption class="sl-photo-credit">Street view near the venue © <a href="' + esc(c.source_url) + '" rel="noopener noreferrer">Mapillary contributors</a>, CC BY-SA 4.0</figcaption>';
  return '<figcaption class="sl-photo-credit">Venue photo: <a href="' + esc(c.source_url) + '" rel="noopener noreferrer">' + esc(c.title || 'source') + (c.author ? ' by ' + esc(c.author) : '') + '</a>' + (c.license ? ' · ' + (c.license_url ? '<a href="' + esc(c.license_url) + '" rel="noopener noreferrer">' + esc(c.license) + '</a>' : esc(c.license)) : '') + '</figcaption>';
}
function moreCard(e) {
  const photo = eventPhoto(e);
  const kind = e.tile_kind || eventTileKind(e);
  const media = photo
    ? '<span class="sle-more-media sl-img-wrap"><img src="' + esc(photo.url) + '" alt="" loading="lazy" decoding="async" width="320" height="200"' + (photo.street_view ? ' class="is-street"' : '') + '></span>'
    : '<span class="sle-more-media">' + tile(kind, CAT[kind], 'sle-tile sle-tile--sm') + '</span>';
  return '<li><a class="sle-more-card sl-press" href="/events/' + esc(e.id) + '">' + media + '<span class="sle-more-copy"><span class="sle-more-when">' + esc([shortDate(e.date), clock(e.start_time)].filter(Boolean).join(' · ')) + '</span><strong>' + esc(e.title) + '</strong><span class="sle-more-venue">' + esc(e.venue_name || '') + '</span></span></a></li>';
}

function renderEventPage(event, {more = []} = {}) {
  if (!event || !event.id || !event.title) throw new Error('Event page requires an id and title');
  const url = ORIGIN + '/events/' + encodeURIComponent(event.id);
  const kind = event.tile_kind || eventTileKind(event);
  const when = [longDate(event.date), clock(event.start_time)].filter(Boolean).join(' · ');
  const where = [event.venue_name, event.venue_neighborhood].filter(Boolean).join(', ');
  const title = event.title + (event.date ? ' · ' + shortDate(event.date) : '') + ' | SceneLink';
  const description = [event.title, when, where ? 'at ' + where : ''].filter(Boolean).join(' · ') + '. RSVP on SceneLink and get tickets from ' + ticketHost(event) + '.';
  const photo = eventPhoto(event);
  const absPhoto = photo ? (photo.url.startsWith('/') ? ORIGIN + photo.url : photo.url) : '';
  const ticket = event.booking && event.booking.url ? event.booking.url : (event.event_url || '');
  const lat = Number(event.lat), lng = Number(event.lng);
  const located = event.lat != null && event.lng != null && Number.isFinite(lat) && Number.isFinite(lng);
  const schema = {
    '@context': 'https://schema.org', '@type': 'Event', name: event.title, url,
    startDate: isoStart(event.date, event.start_time) || undefined,
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {'@type': 'Place', name: event.venue_name || 'Boston', address: {'@type': 'PostalAddress', addressLocality: 'Boston', addressRegion: 'MA', addressCountry: 'US'}},
    image: [absPhoto || OG_DEFAULT],
  };
  if (event.description) schema.description = String(event.description).slice(0, 500);
  if (located) schema.location.geo = {'@type': 'GeoCoordinates', latitude: lat, longitude: lng};
  if (event.end_time && event.date) schema.endDate = isoStart(event.date, event.end_time);
  if (ticket) schema.offers = {'@type': 'Offer', url: ticket};
  const context = JSON.stringify({type: 'event', id: event.id, name: event.title, neighborhood: event.venue_neighborhood || null});
  const slots = Array.isArray(event.slots) && event.slots.length > 1 ? event.slots : [];
  const hero = photo
    ? '<figure class="sle-hero sl-img-wrap"><img src="' + esc(photo.url) + '" alt="' + esc(event.title + (photo.kind === 'ticketmaster' ? '' : ' — venue photo')) + '" width="1200" height="675" fetchpriority="high" decoding="async"' + (photo.street_view ? ' class="is-street"' : '') + '>' + photoCredit(photo) + '</figure>'
    : '<figure class="sle-hero sle-hero--tile">' + tile(kind, CAT[kind] + ' event', 'sle-tile sle-tile--hero') + '</figure>';
  const venueLink = event.venue_slug ? '/venues/' + encodeURIComponent(event.venue_slug) : '';
  const mapLink = '/map?focus=' + encodeURIComponent('event:' + event.id);
  const about = event.description
    ? '<p>' + esc(event.description) + '</p>'
    : '<p>' + esc(CAT[kind]) + (event.venue_name ? ' at ' + esc(event.venue_name) : '') + (when ? ', ' + esc(when) : '') + '. Seating, prices and age limits are listed on ' + esc(ticketHost(event)) + '.</p>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="preload" href="/fonts/inter-latin-var.woff2" as="font" type="font/woff2" crossorigin><style id="sl-font-inter">@font-face{font-family:"Inter";font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-var.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}</style>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(event.title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:site_name" content="SceneLink">
<meta property="og:image" content="${esc(absPhoto || OG_DEFAULT)}">
${absPhoto ? '' : '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(event.title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(absPhoto || OG_DEFAULT)}">
<meta name="theme-color" content="#0b0d10">
<link rel="manifest" href="/manifest.json">
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
${photo ? '<link rel="preload" as="image" href="' + esc(photo.url) + '" fetchpriority="high">' : ''}
<script type="application/ld+json">${jsonLd(schema)}<\/script>
<meta name="sl-page-context" content="${esc(context)}">
<link rel="stylesheet" href="/css/sl-motion.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-event-page.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-auth-ui.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-global-discovery.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-footer.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-header.css?v=${ASSET_TAG}">
<link rel="stylesheet" href="/css/sl-save-kit.css?v=${ASSET_TAG}">
<script src="/env.js"><\/script>
</head>
<body class="sl-event-page">
${siteChrome.header.replace('/js/sl-header-boot.js', '/js/sl-header-boot.js?v=' + ASSET_TAG)}
<main id="slMain" class="sle-page" data-sl-event-id="${esc(event.id)}" data-sl-event-title="${esc(event.title)}" data-my-rsvp="${esc(event.my_rsvp || '')}" data-rsvp-revision="${esc(event.my_rsvp_revision || 0)}">
<a class="sle-back" href="/events">← All events</a>
${hero}
<div class="sle-head">
<p class="sle-kicker"><span class="sle-chip sle-chip--${esc(kind)}">${esc(CAT[kind])}</span>${event.date ? '<span class="sle-chip sle-chip--date">' + esc(shortDate(event.date)) + '</span>' : ''}</p>
<h1>${esc(event.title)}</h1>
<ul class="sle-facts">
${when ? '<li><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/></svg><span>' + esc(when) + '</span></li>' : ''}
${where ? '<li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg><span>' + (venueLink ? '<a href="' + esc(venueLink) + '">' + esc(where) + '</a>' : esc(where)) + '</span></li>' : ''}
${Number(event.attending_count) > 0 ? '<li><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5.5 5.5 0 0 1 3.5 6"/></svg><span>' + esc(event.attending_count) + ' going on SceneLink</span></li>' : ''}
${event.price ? '<li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 3 4.5 3 4.5 1.3 4.5 3-2 3-4.5 3-4.5-1.3-4.5-3"/></svg><span>' + esc(event.price) + ' listed by the provider</span></li>' : ''}
</ul>
<div class="sle-cta">
${ticket ? '<a class="sle-btn sle-btn--primary sl-press" href="' + esc(ticket) + '" target="_blank" rel="noopener noreferrer sponsored">Get tickets <span aria-hidden="true">↗</span></a>' : ''}
<div class="sle-rsvp" role="group" aria-label="Your RSVP">
<button type="button" class="sle-btn sl-press" data-sle-rsvp="going" aria-pressed="${event.my_rsvp === 'going'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>Going</button>
<button type="button" class="sle-btn sl-press" data-sle-rsvp="interested" aria-pressed="${event.my_rsvp === 'interested'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>Interested</button>
<button type="button" class="sle-btn sl-press" data-sle-rsvp="not_going" aria-pressed="${event.my_rsvp === 'not_going'}">Not going</button>
</div>
<button type="button" class="sle-btn sle-btn--icon sl-press" data-sle-share aria-label="Share this event"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3.5M7.5 8 12 3.5 16.5 8M5 12.5V20h14v-7.5"/></svg><span>Share</span></button>
</div>
<p class="sle-fineprint">RSVPs are saved on SceneLink only and are private unless you choose otherwise. Tickets are sold by ${esc(ticketHost(event))}.</p>
${actionLinks(event)}
<div class="sle-social" id="sleFriendsGoing" hidden></div>
</div>
${slots.length ? '<section class="sle-section" aria-labelledby="sleTimes"><h2 id="sleTimes">More times on ' + esc(shortDate(event.date)) + '</h2><ul class="sle-times">' + slots.map(s => '<li><a class="sl-press" href="/events/' + esc(encodeURIComponent(s.id)) + '"' + (s.id === event.id ? ' aria-current="page"' : '') + '>' + esc(clock(s.start_time) || 'Time TBA') + '</a></li>').join('') + '</ul></section>' : ''}
<section class="sle-section" aria-labelledby="sleAbout"><h2 id="sleAbout">About</h2>${about}</section>
${event.venue_name ? '<section class="sle-section sle-venue" aria-labelledby="sleVenue"><h2 id="sleVenue">Venue</h2><div class="sle-venue-card">' + (located ? '<div class="sl-minimap sle-minimap" data-sl-minimap data-lat="' + esc(lat) + '" data-lng="' + esc(lng) + '" data-label="' + esc(event.venue_name) + '" data-kind="event" role="img" aria-label="' + esc('Map showing ' + event.venue_name) + '"></div>' : '') + '<div class="sle-venue-copy"><strong>' + esc(event.venue_name) + '</strong>' + (event.venue_neighborhood ? '<span>' + esc(event.venue_neighborhood) + ', Boston</span>' : '') + '<p>' + (venueLink ? '<a href="' + esc(venueLink) + '">Venue page</a> · ' : '') + (located ? '<a href="' + esc(mapLink) + '">Open on the SceneLink map</a>' : '') + '</p></div></div></section>' : ''}
<section class="sle-section" id="sleNearby" hidden aria-labelledby="sleNearbyTitle"><h2 id="sleNearbyTitle">Eat or drink nearby</h2><p class="sle-nearby-note">Listed SceneLink places within walking distance. Hours and availability are not confirmed here.</p><ul class="sle-nearby" id="sleNearbyList"></ul></section>
${more.length ? '<section class="sle-section" aria-labelledby="sleMore"><div class="sle-section-head"><h2 id="sleMore">More like this</h2><a href="/events">See all</a></div><ul class="sle-more">' + more.map(moreCard).join('') + '</ul></section>' : ''}
</main>
${siteChrome.footer}
<script src="/js/config.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-api.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-auth-core.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-auth-ui.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-connected-api.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-connected-actions.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-global-discovery.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-newsletter-form.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-footer.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-header.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-motion.js?v=${ASSET_TAG}" defer><\/script>
<script src="/js/sl-event-page.js?v=${ASSET_TAG}" defer><\/script>
</body>
</html>
`;
}

function menu(label, items) {
  if (!items.length) return '';
  return '<details class="sle-menu"><summary class="sle-btn sl-press">' + esc(label) + '</summary><div class="sle-menu-panel" role="group" aria-label="' + esc(label) + '">' + items.join('') + '</div></details>';
}
function actionLinks(event) {
  const google = googleCalendarUrl(event), outlook = outlookCalendarUrl(event);
  const dirs = directionsLinks(event), ride = rideshareLinks(event);
  const calendar = [];
  if (event.id) calendar.push('<a class="sle-menu-link" href="/api/events/' + esc(encodeURIComponent(event.id)) + '/calendar.ics">Apple / .ics calendar</a>');
  if (google) calendar.push('<a class="sle-menu-link" href="' + esc(google) + '" target="_blank" rel="noopener noreferrer">Google Calendar</a>');
  if (outlook) calendar.push('<a class="sle-menu-link" href="' + esc(outlook) + '" target="_blank" rel="noopener noreferrer">Outlook</a>');
  const there = [];
  if (dirs) {
    there.push('<a class="sle-menu-link" href="' + esc(dirs.google) + '" target="_blank" rel="noopener noreferrer">Google Maps</a>');
    there.push('<a class="sle-menu-link" href="' + esc(dirs.apple) + '" target="_blank" rel="noopener noreferrer">Apple Maps</a>');
  }
  if (ride) {
    there.push('<a class="sle-menu-link" href="' + esc(ride.uber) + '" target="_blank" rel="noopener noreferrer">Uber</a>');
    there.push('<a class="sle-menu-link" href="' + esc(ride.lyft) + '" target="_blank" rel="noopener noreferrer">Lyft</a>');
  }
  const follow = [];
  if (event.venue_id) follow.push('<button type="button" class="sle-menu-link" data-sle-follow="venue" data-follow-key="' + esc(event.venue_id) + '" data-follow-label="' + esc(event.venue_name || 'Venue') + '">Follow venue</button>');
  if (event.attraction_key) follow.push('<button type="button" class="sle-menu-link" data-sle-follow="attraction" data-follow-key="' + esc(event.attraction_key) + '" data-follow-label="' + esc(event.attraction_name || event.title) + '">Follow artist</button>');
  follow.push('<button type="button" class="sle-menu-link" data-sle-remind>Remind me</button>');
  return '<div class="sle-actions-extra" aria-label="Calendar, directions, and planning">' +
    menu('Add to calendar', calendar) + menu('Get there', there) +
    '<a class="sle-btn sl-press" href="' + esc(event.venue_id ? '/plan-with-friends?venue_id=' + encodeURIComponent(event.venue_id) + (event.id ? '&event_id=' + encodeURIComponent(event.id) : '') : (event.id ? '/plan-with-friends?event_id=' + encodeURIComponent(event.id) : '/plan-with-friends')) + '">Plan with friends</a>' +
    '</div><div class="sle-retain" aria-label="Reminders and follows">' + follow.join('') + '</div>';
}

function renderEventNotFound() {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Event not found | SceneLink</title><meta name="robots" content="noindex"></head><body style="background:#0b0d10;color:#f5f6f7;font-family:system-ui;padding:40px 20px"><h1>Event not found</h1><p>This event has ended or is no longer listed.</p><p><a style="color:#e3bc54" href="' + ORIGIN + '/events">See upcoming events</a></p></body></html>';
}

module.exports = {renderEventPage, renderEventNotFound, isoStart, longDate, clock, tile, TILE_ICONS, actionLinks};
