/* SceneLink first-party analytics. Sends a small set of named events to POST /api/events/track.
   No third-party trackers, no cookies. Signed-in events carry the session token; signed-out visitors get a
   random per-tab id in sessionStorage. Honors Do Not Track / Global Privacy Control. */
(function () {
  'use strict';
  if (window.__SL_TRACK__) return;
  window.__SL_TRACK__ = true;
  var nav = window.navigator || {};
  if (nav.doNotTrack === '1' || window.doNotTrack === '1' || nav.globalPrivacyControl === true) { window.SLTrack = { track: function () {} }; return; }
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var queue = [], timer = null, websites = Object.create(null);
  function base() { var c = window.SL_CONFIG || {}; return String(c.API_BASE_URL || '/api').replace(/\/$/, ''); }
  function token() { try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; } }
  function sessionId() {
    try {
      var id = sessionStorage.getItem('sl_track_sid');
      if (!id) { var b = new Uint8Array(12); (window.crypto || {}).getRandomValues ? window.crypto.getRandomValues(b) : b.forEach(function (_, i) { b[i] = Math.floor(Math.random() * 256); }); id = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); sessionStorage.setItem('sl_track_sid', id); }
      return id;
    } catch (_) { return ''; }
  }
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  function flush() {
    timer = null;
    if (!queue.length || !origFetch) return;
    var batch = queue.splice(0, 20), t = token(), headers = { 'Content-Type': 'application/json' };
    if (t) headers.Authorization = 'Bearer ' + t;
    try { origFetch(base() + '/events/track', { method: 'POST', headers: headers, body: JSON.stringify({ session_id: sessionId(), events: batch }), keepalive: true, credentials: 'omit' }).catch(function () {}); } catch (_) {}
    if (queue.length) schedule();
  }
  function schedule() { if (!timer) timer = setTimeout(flush, 1500); }
  function track(event, props) { queue.push({ event: event, props: props || {}, path: location.pathname }); if (queue.length >= 20) flush(); else schedule(); }
  window.SLTrack = { track: track, flush: flush };
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);

  function apiPath(url) {
    try { var u = new URL(url, location.href); var b = new URL(base(), location.href); if (u.origin !== b.origin) return null; var p = u.pathname; if (p.indexOf(b.pathname) === 0) p = p.slice(b.pathname.length); else if (p.indexOf('/api/') === 0) p = p.slice(4); else return null; return { path: p.charAt(0) === '/' ? p : '/' + p, query: u.searchParams }; } catch (_) { return null; }
  }
  function countResults(data) {
    if (!data || typeof data !== 'object') return 0;
    var n = 0; Object.keys(data).forEach(function (k) { if (Array.isArray(data[k])) n += data[k].length; else if (data[k] && typeof data[k] === 'object' && Array.isArray(data[k].items)) n += data[k].items.length; });
    return n;
  }
  function inspect(url, init, res) {
    var a = apiPath(url); if (!a || !res || !res.ok) return;
    var method = String((init && init.method) || 'GET').toUpperCase(), p = a.path;
    if (p === '/events/track') return;
    var json = function () { return res.clone().json().catch(function () { return null; }); };
    var body = {}; try { body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {}; } catch (_) {}
    if (method === 'GET' && /^\/search(\/universal)?$/.test(p) && a.query.get('q')) {
      var q = a.query.get('q'); json().then(function (d) { track('search', { q: q, results: countResults(d), surface: p === '/search/universal' ? 'universal' : 'search' }); });
    } else if (method === 'GET' && /^\/venues\/[0-9a-f-]{36}$/i.test(p)) {
      var vid = p.split('/')[2]; json().then(function (d) { var v = d && (d.venue || d); if (v && v.website) websites[normUrl(v.website)] = vid; });
      track('venue_view', { venue_id: vid });
    } else if (method === 'POST' && /^\/favorites(\/toggle|\/[0-9a-f-]{36})?$/i.test(p)) {
      // The canonical save is POST /favorites/:venueId (idempotent); the body carries no id there.
      var fid = body.venue_id || body.venueId || (/^\/favorites\/[0-9a-f-]{36}$/i.test(p) ? p.split('/')[2] : '');
      if (/^\/favorites\/[0-9a-f-]{36}$/i.test(p)) { if (UUID.test(fid || '')) json().then(function (d) { if (d && d.favorited === true) track('venue_save', { venue_id: fid }); }); return; }
      if (UUID.test(fid || '')) { if (p === '/favorites') track('venue_save', { venue_id: fid }); else json().then(function (d) { if (d && (d.saved === true || d.favorited === true || d.is_favorite === true)) track('venue_save', { venue_id: fid }); }); }
    } else if (method === 'POST' && p === '/checkins') {
      if (UUID.test(body.venue_id || '')) track('checkin', { venue_id: body.venue_id });
    } else if (method === 'POST' && p === '/posts') {
      track('post', { has_photo: Boolean(body.image_url || body.upload_id || body.media_id || body.photo) });
    } else if (method === 'POST' && p === '/concierge/chat') {
      track('concierge_ask', { surface: /\/concierge/.test(location.pathname) ? 'page' : 'panel' });
    }
  }
  if (origFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var p = origFetch(input, init);
      try { p.then(function (res) { try { inspect(url, init || (typeof input === 'object' ? { method: input.method } : null), res); } catch (_) {} }, function () {}); } catch (_) {}
      return p;
    };
  }
  function normUrl(u) { try { var x = new URL(u, location.href); return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '')).toLowerCase(); } catch (_) { return ''; } }
  function ctxVenue() { try { var m = document.querySelector('meta[name="sl-page-context"]'); var c = m ? JSON.parse(m.getAttribute('content') || 'null') : null; return c && c.type === 'venue' && UUID.test(c.id || '') ? c.id : null; } catch (_) { return null; } }
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null; if (!a) return;
    var href = a.getAttribute('href') || ''; if (!/^https?:/i.test(href)) return;
    try { if (new URL(href).hostname === location.hostname) return; } catch (_) { return; }
    var vid = a.getAttribute('data-venue-id') || websites[normUrl(href)] || (/website/i.test((a.textContent || '') + ' ' + (a.getAttribute('aria-label') || '') + ' ' + (a.className || '')) ? ctxVenue() : null);
    if (vid && UUID.test(vid)) { track('website_click', { venue_id: vid }); flush(); }
  }, true);
  track('page_view', { path: location.pathname });
  var pv = ctxVenue(); if (pv) track('venue_view', { venue_id: pv });
})();
