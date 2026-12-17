/* SceneLink — default browse order for the Explore / Nightlife list (display order only; no ranking is invented).
   Fallback order when the API does not support sort=curated (same ranking, applied to the loaded venues). */
(function () {
  'use strict';
  var FILTER_KEYS = ['q', 'search', 'cat', 'type', 'cuisine', 'vibe', 'neighborhood', 'price_level', 'open_now', 'bbox', 'sort', 'venue', 'lat', 'lng', 'near'];
  var BOSTON = { boston: 1, 'east boston': 1, dorchester: 1, 'jamaica plain': 1, allston: 1, 'south boston': 1, brighton: 1, charlestown: 1, roxbury: 1, mattapan: 1, 'hyde park': 1, 'west roxbury': 1, roslindale: 1 };
  function active() {
    var p = new URLSearchParams(location.search);
    for (var i = 0; i < FILTER_KEYS.length; i++) { var v = p.get(FILTER_KEYS[i]); if (v && v !== 'all') return false; }
    var chip = document.querySelector('.sl-map-chips .sl-chip-btn.active, .sl-map-chips .sl-chip-btn[aria-pressed="true"]');
    if (chip && chip.getAttribute('data-cat') && chip.getAttribute('data-cat') !== 'all') return false;
    return true;
  }
  // Rank mirrors the backend sort=curated order:
  //   0 Boston + credited/licensed/website photo, 1 Boston + Mapillary, 2 other towns + credited,
  //   3 other towns + Mapillary, 4 Google venue photo (Boston first), 5 no photo (Boston first).
  // Google photos are never ranked ahead of credited or Mapillary photos.
  function photoClass(v) {
    var D = window.SLVenueData || {};
    var lp = null;
    try { lp = D.licensedPhoto ? D.licensedPhoto(v) : (D.creditedPhoto ? D.creditedPhoto(v) : null); } catch (e) { lp = null; }
    if (lp && lp.kind !== 'mapillary') return 'credited';
    var kind = v && v.photo_credit && v.photo_credit.kind;
    var src = v && v.photo_source;
    if (kind === 'venue_website' || kind === 'flickr_cc' || kind === 'wikimedia_commons' || src === 'venue_website' || src === 'flickr_cc' || src === 'wikimedia_commons') return 'credited';
    if (lp || kind === 'mapillary' || src === 'mapillary') return 'mapillary';
    if (src === 'google_live' && v.thumbnail_url && !/placeholder-venue\.svg/.test(v.thumbnail_url)) return 'google';
    return 'none';
  }
  function inBoston(v) { return BOSTON[String(v && v.city || '').trim().toLowerCase()] ? 0 : 1; }
  function photoTier(v) {
    var c = photoClass(v), b = inBoston(v);
    if (c === 'credited') return b ? 2 : 0;
    if (c === 'mapillary') return b ? 3 : 1;
    return c === 'google' ? 4 : 5;
  }
  function sort(list) {
    return list.map(function (v, i) { return { v: v, i: i, t: photoTier(v), b: inBoston(v) }; })
      .sort(function (a, b) { return a.t - b.t || a.b - b.b || String(a.v.name || '').localeCompare(String(b.v.name || '')) || a.i - b.i; })
      .map(function (x) { return x.v; });
  }
  // Server sort for the default browse. Once a server rejects sort=curated (older backend), stop asking for it
  // and let the list fall back to the same order applied on the loaded venues.
  var unsupported = false;
  try { unsupported = sessionStorage.getItem('sl_curated_unsupported') === '1'; } catch (e) {}
  function serverSort() { return active() && !unsupported ? 'curated' : ''; }
  function markUnsupported() { unsupported = true; try { sessionStorage.setItem('sl_curated_unsupported', '1'); } catch (e) {} }
  function isCuratedResponse(d) { return d && d.sort_applied === 'curated'; }
  window.SLDefaultOrder = { active: active, sort: sort, photoTier: photoTier, serverSort: serverSort, markUnsupported: markUnsupported, isCuratedResponse: isCuratedResponse };
})();
