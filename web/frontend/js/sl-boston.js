/* SceneLink: the one City of Boston check shared by Home and Discover featured venues.
   Only rows whose city is Boston qualify, and a neighborhood label that belongs to another
   municipality (Cambridge squares, Somerville, Brookline, Newton, Quincy ...) disqualifies the row
   even when its city field says Boston. Load before sl-phase8-completion.js and sl-discover.js. */
(function () {
  'use strict';
  var NON_BOSTON_AREAS = /\b(cambridge|harvard sq(uare)?|kendall( sq(uare)?)?|central sq(uare)?|inman sq(uare)?|porter sq(uare)?|davis sq(uare)?|union sq(uare)?|assembly (row|sq(uare)?)|somerville|brookline|coolidge corner|newton|quincy|malden|medford|everett|chelsea|revere|watertown|waltham|braintree|arlington|lexington|winthrop|milton|dedham|needham|wellesley|belmont|lynn|salem|framingham|melrose)\b/i;
  function isCityOfBoston(v) {
    if (!v || String(v.city || '').trim().toLowerCase() !== 'boston') return false;
    return !NON_BOSTON_AREAS.test(String(v.neighborhood || '')) && !NON_BOSTON_AREAS.test(String(v.neighborhood_slug || '').replace(/-/g, ' '));
  }
  window.SLBoston = { isCityOfBoston: isCityOfBoston, NON_BOSTON_AREAS: NON_BOSTON_AREAS };
})();
