'use strict';
// Server-rendered share page for a public list: crawlable, readable while signed out, with an
// Open Graph preview built from the list venues' own photos. Private and friends-only lists render
// a neutral page that names nothing about the list.
const {publicPhoto} = require('./venue-helpers');
const {esc, ASSET_TAG, ORIGIN, siteChrome} = require('./venue-html');

function jsonLd(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ch => ch === '\u2028' ? '\\u2028' : '\\u2029');
}
// Same acceptance rules as the venue page: only displayable, credited or proxied real photos.
function photoFor(venue) {
  const photo = publicPhoto(venue);
  const url = photo.url && (photo.url.startsWith('https://') || photo.url.startsWith('/api/photo?') || (photo.licensed && photo.url.startsWith('/images/venues/'))
    || (photo.credited && photo.credited.street_view && photo.url.startsWith('/api/street-photo/'))) ? photo.url : '';
  if (!url) return null;
  const c = photo.credited, l = photo.licensed;
  const credit = c ? (c.kind === 'venue_website' ? {text: 'Photo via venue website', href: c.source_url}
      : c.kind === 'mapillary' ? {text: 'Street view © Mapillary contributors, CC BY-SA 4.0', href: c.source_url}
      : {text: (c.title || (c.kind === 'flickr_cc' ? 'Flickr photo' : 'Wikimedia Commons file')) + ' by ' + (c.author || 'unknown') + ' · ' + (c.license || ''), href: c.source_url})
    : l ? {text: l.title + ' by ' + l.author + ' · ' + l.license, href: l.source} : null;
  return {url, absolute: url.startsWith('/') ? ORIGIN + url : url, credit, report: c && c.report_url};
}
function shell({title, description, url, image, robots, body, context}) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<link rel="preload" href="/fonts/inter-latin-var.woff2" as="font" type="font/woff2" crossorigin><style id="sl-font-inter">@font-face{font-family:"Inter";font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-var.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}</style>\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
    + '<title>' + esc(title) + '</title>\n<meta name="description" content="' + esc(description) + '">\n<meta name="robots" content="' + esc(robots) + '">\n'
    + (url ? '<link rel="canonical" href="' + esc(url) + '">\n<meta property="og:url" content="' + esc(url) + '">\n' : '')
    + '<meta property="og:type" content="website">\n<meta property="og:site_name" content="SceneLink">\n<meta property="og:title" content="' + esc(title) + '">\n<meta property="og:description" content="' + esc(description) + '">\n'
    + (image ? '<meta property="og:image" content="' + esc(image) + '">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="' + esc(image) + '">\n' : '<meta property="og:image" content="' + ORIGIN + '/images/og/scenelink-og-1200x630.png">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="' + ORIGIN + '/images/og/scenelink-og-1200x630.png">\n')
    + (context ? '<meta name="sl-page-context" content="' + esc(JSON.stringify(context)) + '">\n' : '')
    + ['sl-venue-page', 'sl-auth-ui', 'sl-global-discovery', 'sl-footer', 'sl-header', 'sl-motion', 'sl-save-kit', 'sl-list-page'].map(n => '<link rel="stylesheet" href="/css/' + n + '.css?v=' + ASSET_TAG + '">').join('\n')
    + '\n<script src="/env.js"><\/script>\n</head>\n<body class="sl-venue-page sl-list-share-page">\n'
    + siteChrome.header.replace('/js/sl-header-boot.js', '/js/sl-header-boot.js?v=' + ASSET_TAG) + '\n'
    + body + '\n' + siteChrome.footer + '\n'
    + ['config', 'sl-api', 'sl-auth-core', 'sl-auth-ui', 'sl-connected-api', 'sl-connected-actions', 'sl-global-discovery', 'sl-newsletter-form', 'sl-footer', 'sl-header', 'sl-motion'].map(n => '<script src="/js/' + n + '.js?v=' + ASSET_TAG + '" defer><\/script>').join('\n')
    + '\n</body>\n</html>\n';
}
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.8 4.5c2.1 0 3.6 1.2 5.2 3.1 1.6-1.9 3.1-3.1 5.2-3.1 3.8 0 5.9 3.9 4.4 7.3C19.5 16.4 12 21 12 21z"/></svg>';
function renderListPage(list) {
  const venues = (list.venues || []).filter(v => v && v.name && v.slug);
  const owner = list.owner_name || list.owner_username || 'A SceneLink member';
  const url = ORIGIN + '/lists/' + encodeURIComponent(list.id);
  const photos = venues.map(photoFor);
  const coverPhotos = photos.filter(Boolean).slice(0, 4);
  // Tab title: "<List name> | SceneLink" (the owner stays in the description).
  const title = list.name + ' | SceneLink';
  const places = venues.length + (venues.length === 1 ? ' place' : ' places');
  const hoods = [...new Set(venues.map(v => v.neighborhood).filter(Boolean))].slice(0, 3);
  const description = list.description ? String(list.description).slice(0, 180) : places + ' in Boston' + (hoods.length ? ' — ' + hoods.join(', ') : '') + '. Save the list and share it with friends on SceneLink.';
  const ogImage = (coverPhotos.find(p => p.absolute.startsWith('https://') && !p.url.startsWith('/api/photo?')) || {}).absolute || '';
  const cover = coverPhotos.length
    ? '<div class="sl-lp-cover n' + coverPhotos.length + '" aria-hidden="true">' + coverPhotos.map(p => '<img src="' + esc(p.url) + '" alt="" referrerpolicy="no-referrer">').join('') + (list.emoji ? '<b>' + esc(list.emoji) + '</b>' : '') + '</div>'
    : '<div class="sl-lp-cover sl-lp-cover--empty" aria-hidden="true">' + esc(list.emoji || '📍') + '</div>';
  const coverCredits = coverPhotos.filter(p => p.credit).map(p => '<a href="' + esc(p.credit.href) + '" rel="noopener noreferrer">' + esc(p.credit.text) + '</a>');
  const cards = venues.map((v, i) => {
    const p = photos[i];
    const meta = [v.cuisine || v.type, v.neighborhood].filter(Boolean).join(' · ');
    const href = '/venues/' + encodeURIComponent(v.slug);
    return '<li class="sl-lp-item" data-sl-venue-id="' + esc(v.id) + '">'
      + '<a class="sl-lp-thumb" href="' + esc(href) + '">' + (p ? '<img src="' + esc(p.url) + '" alt="' + esc(v.name) + '" loading="lazy" referrerpolicy="no-referrer">' : '<span aria-hidden="true">' + esc(list.emoji || '📍') + '</span>') + '</a>'
      + '<div class="sl-lp-info"><span class="sl-lp-rank">' + (i + 1) + '</span><h2><a href="' + esc(href) + '">' + esc(v.name) + '</a></h2>' + (meta ? '<p>' + esc(meta) + '</p>' : '')
      + (p && p.credit ? '<p class="sl-lp-credit"><a href="' + esc(p.credit.href) + '" rel="noopener noreferrer">' + esc(p.credit.text) + '</a>' + (p.report ? ' · <a href="' + esc(p.report) + '">Report photo</a>' : '') + '</p>' : '') + '</div>'
      + '<div class="sl-lp-actions"><button type="button" class="sl-lp-icon" data-sl-action="save" data-sl-venue-id="' + esc(v.id) + '" data-sl-venue-name="' + esc(v.name) + '" data-sl-venue-slug="' + esc(v.slug) + '" aria-pressed="false" aria-label="' + esc('Save ' + v.name) + '">' + HEART + '</button>'
      + '<button type="button" class="sl-lp-icon" data-sl-action="add-to-list" data-sl-venue-id="' + esc(v.id) + '" data-sl-venue-name="' + esc(v.name) + '" aria-label="' + esc('Add ' + v.name + ' to a list') + '">＋</button></div></li>';
  }).join('');
  const schema = {'@context': 'https://schema.org', '@type': 'ItemList', name: list.name, url, numberOfItems: venues.length,
    itemListElement: venues.map((v, i) => ({'@type': 'ListItem', position: i + 1, url: ORIGIN + '/venues/' + encodeURIComponent(v.slug), name: v.name}))};
  const body = '<main class="sl-lp">\n<header class="sl-lp-hero">' + cover + '<div class="sl-lp-headline"><p class="sl-lp-kicker">🌐 Public list</p>'
    + '<h1>' + (list.emoji ? '<span class="sl-lp-emoji">' + esc(list.emoji) + '</span> ' : '') + esc(list.name) + '</h1>'
    + '<p class="sl-lp-by">By ' + esc(owner) + ' · ' + esc(places) + (hoods.length ? ' · ' + esc(hoods.join(', ')) : '') + '</p>'
    + (list.description ? '<p class="sl-lp-desc">' + esc(list.description) + '</p>' : '')
    + '<div class="sl-lp-cta"><a class="sl-lp-primary" href="/my-lists?list=' + esc(encodeURIComponent(list.id)) + '">Open in SceneLink</a>'
    + '<button type="button" class="sl-lp-ghost" data-sl-action="share" data-sl-share-kind="list" data-sl-list-id="' + esc(list.id) + '" data-sl-share-title="' + esc(list.name) + '">Share</button></div>'
    + (coverCredits.length ? '<p class="sl-lp-credit">Cover photos: ' + coverCredits.join(' · ') + '</p>' : '') + '</div></header>\n'
    + (cards ? '<ol class="sl-lp-list">' + cards + '</ol>' : '<section class="sl-lp-empty"><p>This list doesn’t have any places yet.</p><a class="sl-lp-ghost" href="/explore">Explore Boston</a></section>')
    + '\n<script type="application/ld+json">' + jsonLd(schema) + '<\/script>\n</main>';
  return shell({title, description, url, image: ogImage, robots: 'index, follow', body, context: {type: 'list', id: list.id, name: list.name}});
}
function renderListUnavailable(id) {
  const body = '<main class="sl-lp sl-lp--locked"><div class="sl-lp-lock" aria-hidden="true">🔒</div><h1>This list isn’t available</h1>'
    + '<p>It may be private, shared only with friends, or deleted. If a friend sent it to you, sign in to open it.</p>'
    + '<div class="sl-lp-cta"><a class="sl-lp-primary" href="/my-lists' + (id ? '?list=' + esc(encodeURIComponent(id)) : '') + '">Open in SceneLink</a><a class="sl-lp-ghost" href="/explore">Explore Boston</a></div></main>';
  return shell({title: 'List unavailable | SceneLink', description: 'This SceneLink list is not available.', url: '', image: '', robots: 'noindex', body, context: null});
}
module.exports = {renderListPage, renderListUnavailable, photoFor};
