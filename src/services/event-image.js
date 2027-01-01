'use strict';
// Ticketmaster Discovery images, used only when the provider URL is https on a
// Ticketmaster image host. Generic fallback art and unrelated feed URLs are ignored.
const { safePublicHttps } = require('./venue-helpers');

const HOST = /(^|\.)(ticketm\.net|ticketmaster\.com|livenation\.com)$/i;

function ticketmasterImageUrl(value) {
  const safe = safePublicHttps(value);
  if (!safe) return null;
  try {
    const host = new URL(safe).hostname.toLowerCase().replace(/\.$/, '');
    return HOST.test(host) ? safe : null;
  } catch (_) {
    return null;
  }
}

function pickTicketmasterImage(images) {
  const rows = Array.isArray(images) ? images : [];
  const usable = rows.map(img => {
    const url = ticketmasterImageUrl(img && img.url);
    if (!url || img.fallback === true) return null;
    const width = Number(img.width) || 0;
    const ratio = String(img.ratio || '');
    const score = (ratio === '16_9' ? 10000 : 0) + Math.min(width, 2048);
    return { url, width, ratio, score };
  }).filter(Boolean);
  usable.sort((a, b) => b.score - a.score || b.width - a.width);
  return usable[0] ? usable[0].url : null;
}

function publicProviderPhoto(url, source) {
  if (source && source !== 'ticketmaster') return null;
  const safe = ticketmasterImageUrl(url);
  if (!safe) return null;
  return {
    url: safe,
    kind: 'ticketmaster',
    street_view: false,
    credit: { kind: 'ticketmaster', text: 'Image via Ticketmaster', source_url: 'https://www.ticketmaster.com/', author: null, license: null, license_url: null, title: null },
  };
}

module.exports = { ticketmasterImageUrl, pickTicketmasterImage, publicProviderPhoto };
