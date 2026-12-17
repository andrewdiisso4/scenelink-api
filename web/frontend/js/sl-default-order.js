/* SceneLink — default browse order for the Explore / Nightlife list (display order only; no ranking is invented).
   Photo tier from the API's own photo fields: 0 credited/licensed/website photos, 1 Google venue photo (thumbnail),
   2 Mapillary street view, 3 no photo. Then City of Boston (incl. its neighborhoods) before surrounding towns, then name. */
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
  function photoTier(v) {
    var D = window.SLVenueData || {};
    var lp = null;
    try { lp = D.licensedPhoto ? D.licensedPhoto(v) : (D.creditedPhoto ? D.creditedPhoto(v) : null); } catch (e) { lp = null; }
    if (lp && lp.kind !== 'mapillary') return 0;
    var kind = v && v.photo_credit && v.photo_credit.kind;
    if (!lp && (kind === 'venue_website' || kind === 'flickr_cc' || kind === 'wikimedia_commons')) return 0;
    if (v && v.photo_source === 'google_live' && v.thumbnail_url) return 1;
    if (lp || kind === 'mapillary' || v && v.photo_source === 'mapillary') return 2;
    return 3;
  }
  function inBoston(v) { return BOSTON[String(v && v.city || '').trim().toLowerCase()] ? 0 : 1; }
  function sort(list) {
    return list.map(function (v, i) { return { v: v, i: i, t: photoTier(v), b: inBoston(v) }; })
      .sort(function (a, b) { return a.t - b.t || a.b - b.b || String(a.v.name || '').localeCompare(String(b.v.name || '')) || a.i - b.i; })
      .map(function (x) { return x.v; });
  }
  window.SLDefaultOrder = { active: active, sort: sort, photoTier: photoTier };
})();
