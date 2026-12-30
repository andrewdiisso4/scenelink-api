/**
 * sl-perf-loader.js — Phase 7A real perf fix
 *
 * Goals:
 *  1) Lazy-load Leaflet only when an element with [data-needs-leaflet]
 *     enters the viewport.
 *  2) Lazy-load FontAwesome by swapping its <link rel="preload" as="style">
 *     to rel="stylesheet" only after the page is interactive.
 *  3) Lazy-load AI Concierge JS+CSS only on first user interaction
 *     with [data-sl-concierge].
 *  4) Defer non-critical JS by 1500ms after `load`.
 *
 * This file is intentionally small and dependency-free.
 */
(function () {
  'use strict';

  // -- 1. Lazy Leaflet ----------------------------------------------------
  // Leaflet is self-hosted (/vendor/leaflet, 1.9.4) so maps never depend on unpkg.com being reachable
  // (CDN outages, content blockers, strict networks, WKWebView). unpkg stays only as a last-resort fallback.
  var LEAFLET_SOURCES = [
    { css: '/vendor/leaflet/leaflet.css', js: '/vendor/leaflet/leaflet.js' },
    { css: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', js: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js' }
  ];
  var leafletPromise = null;
  function loadLeafletSource(src, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var settled = false, cssReady = false, jsReady = !!(window.L && window.L.map);
      var css = document.createElement('link'), script = null;
      var timer = setTimeout(function () { finish(new Error('Map loading timed out.')); }, timeoutMs);
      function finish(error) {
        if (settled || (!error && !(cssReady && jsReady))) return;
        settled = true; clearTimeout(timer);
        css.onload = css.onerror = null;
        if (script) script.onload = script.onerror = null;
        if (error) {
          css.remove();
          if (script) script.remove();
          reject(error);
        } else resolve(window.L);
      }
      css.rel = 'stylesheet'; css.dataset.slLeaflet = 'true'; css.href = src.css;
      css.onload = function () { cssReady = true; css.dataset.slLeafletState = 'ready'; finish(); };
      css.onerror = function () { finish(new Error('Map stylesheet unavailable.')); };
      document.head.appendChild(css);
      if (!jsReady) {
        script = document.createElement('script');
        script.src = src.js; script.async = true; script.dataset.slLeaflet = 'true';
        script.onload = function () {
          jsReady = !!(window.L && window.L.map);
          finish(jsReady ? null : new Error('Map library unavailable.'));
        };
        script.onerror = function () { finish(new Error('Map loading failed.')); };
        document.head.appendChild(script);
      }
      // A stylesheet that was already cached can be complete before onload is attached.
      try { if (css.sheet) { cssReady = true; css.dataset.slLeafletState = 'ready'; } } catch (e) {}
      finish();
    });
  }
  function alreadyLoaded() {
    if (!(window.L && window.L.map)) return false;
    var links = document.querySelectorAll('link[data-sl-leaflet]');
    for (var i = 0; i < links.length; i++) { if (links[i].dataset.slLeafletState === 'ready' || links[i].sheet) return true; }
    return false;
  }
  function loadLeaflet() {
    if (alreadyLoaded()) return Promise.resolve(window.L);
    if (leafletPromise) return leafletPromise;
    var attempt = function (i) {
      return loadLeafletSource(LEAFLET_SOURCES[i], i === 0 ? 8000 : 12000).catch(function (err) {
        if (i + 1 < LEAFLET_SOURCES.length) return attempt(i + 1);
        throw err;
      });
    };
    leafletPromise = attempt(0).catch(function (err) { leafletPromise = null; throw err; });
    return leafletPromise;
  }
  // The shared SceneLink map layer (tiles, pins, location button) loads right after Leaflet.
  var corePromise = null;
  function assetVersion() {
    var me = document.querySelector('script[src*="sl-perf-loader"]');
    var m = me && /[?&]v=([^&]+)/.exec(me.getAttribute('src') || '');
    return m ? m[1] : 'connected-20261222-launch-v4';
  }
  function loadCore(L) {
    if (window.SLMapCore) return Promise.resolve(L);
    if (corePromise) return corePromise.then(function () { return L; });
    var v = '?v=' + encodeURIComponent(assetVersion());
    corePromise = new Promise(function (resolve, reject) {
      if (!document.querySelector('link[data-sl-map-core], link[href*="sl-map-core.css"]')) {
        var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/css/sl-map-core.css' + v; css.dataset.slMapCore = '1'; document.head.appendChild(css);
      }
      var s = document.createElement('script'); s.src = '/js/sl-map-core.js' + v; s.async = true;
      s.onload = function () { window.SLMapCore ? resolve() : reject(new Error('Map style unavailable.')); };
      s.onerror = function () { corePromise = null; s.remove(); reject(new Error('Map style failed to load.')); };
      document.head.appendChild(s);
    });
    return corePromise.then(function () { return L; });
  }
  // Pages that draw SceneLink pins include sl-map-core statically; load() stays Leaflet-only so an unavailable
  // style layer can never block a map. core() is for pages without the static include.
  window.SLLeaflet = { load: loadLeaflet, core: function () { return loadLeaflet().then(loadCore); } };
  function maybeBootLeafletObserver() {
    var targets = document.querySelectorAll('[data-needs-leaflet]');
    if (!targets.length) return;
    if (!('IntersectionObserver' in window)) {
      // Full-screen discovery pages do not scroll. Load immediately without an observer.
      loadLeaflet().catch(function () {});
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].isIntersecting) {
          loadLeaflet().catch(function () {});
          io.disconnect();
          break;
        }
      }
    }, { rootMargin: '200px' });
    targets.forEach(function (t) { io.observe(t); });
  }

  // -- 2. Lazy FontAwesome ------------------------------------------------
  function activateLazyFA() {
    var lazyFA = document.querySelector('link[data-lazy-fa]');
    if (lazyFA) {
      lazyFA.rel = 'stylesheet';
      lazyFA.removeAttribute('data-lazy-fa');
    }
  }

  // Concierge entry is owned by sl-phase8d-recovery.js (one loader/handler).

  // -- Boot ----------------------------------------------------------------
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      maybeBootLeafletObserver();
    });
  } else {
    maybeBootLeafletObserver();
  }

  // After main load, kick FA and yield to user
  if (document.readyState === 'complete') {
    setTimeout(activateLazyFA, 250);
  } else {
    window.addEventListener('load', function () {
      setTimeout(activateLazyFA, 250);
    });
  }
})();
