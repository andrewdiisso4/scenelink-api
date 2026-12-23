/* Shared async map lifecycle. Directory search and venue details never depend on a map. */
(function () {
  'use strict';
  window.SLDiscoveryMap = {
    map: null,
    mount: function (onReady) {
      var canvas = document.getElementById('slMapCanvas');
      if (!canvas) return;
      var map, tiles, loading = false, tileWarnTimer = 0;
      var controls = document.querySelectorAll('#slZoomIn,#slZoomOut,#slFitAll');
      var notice = document.createElement('div');
      notice.className = 'sl-map-status';
      notice.innerHTML = '<p role="status"></p><button type="button" data-map-list>Browse venue list</button> <button type="button" data-map-retry hidden>Retry map</button>';
      canvas.parentNode.appendChild(notice);
      var message = notice.querySelector('p'), retry = notice.querySelector('[data-map-retry]');
      function setEnabled(enabled) { controls.forEach(function (button) { button.disabled = !enabled; }); }
      notice.querySelector('[data-map-list]').onclick = function () {
        var button = document.querySelector('.sl-view-btn[data-view="list"]');
        if (button) button.click();
      };
      function load() {
        if (loading || map) return;
        loading = true; notice.hidden = false; retry.hidden = true; setEnabled(false);
        message.textContent = 'Loading map… Venue search and details are available in the list.';
        var library = window.SLLeaflet ? window.SLLeaflet.load() : Promise.reject(new Error('Map loader unavailable.'));
        library.then(function (L) {
          map = L.map(canvas, { center: [42.3555, -71.0655], zoom: 14, zoomControl: false, attributionControl: true });
          if (window.SLMapCore) {
            // One shared SceneLink style (js/sl-map-core.js). The page keeps its own zoom/fit/locate buttons.
            tiles = window.SLMapCore.decorate(L, map, { controls: false, label: 'Venue map' });
            window.SLMapCore.addControls(L, map, { locate: false, theme: true });
          } else {
            // Style layer unavailable: plain OSM tiles. Policy: https://operations.osmfoundation.org/policies/tiles/
            tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
              maxZoom: 19, updateWhenIdle: true, keepBuffer: 0, referrerPolicy: 'strict-origin-when-cross-origin',
              attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }).addTo(map);
          }
          window.SLDiscoveryMap.map = map;
          if (tiles && tiles.on) tiles.on('tileerror', function () {
            // A tile source can fail briefly while the shared map layer switches to its fallback source.
            // Only warn when no basemap tile is actually showing a moment later.
            clearTimeout(tileWarnTimer);
            tileWarnTimer = setTimeout(function () {
              if (!map || canvas.querySelector('img.leaflet-tile-loaded')) return;
              message.textContent = 'Map tiles unavailable. Venue pins may lack a basemap. Browse the list or retry tiles.';
              retry.hidden = false; notice.hidden = false;
            }, 3000);
          });
          if (tiles && tiles.on) tiles.on('tileload', function () {
            if (!notice.hidden && /Map tiles unavailable/.test(message.textContent)) { notice.hidden = true; retry.hidden = true; }
          });
          onReady(map);
          notice.hidden = true; setEnabled(true);
          setTimeout(function () { if (map) map.invalidateSize(); }, 0);
        }).catch(function () {
          if (map) { try { map.remove(); } catch (_) {} map = null; }
          message.textContent = 'Map unavailable. You can still search venues, open details and browse the list.';
          retry.hidden = false; notice.hidden = false; setEnabled(false);
        }).finally(function () { loading = false; });
      }
      retry.onclick = function () {
        if (map && tiles) {
          // Explicit retry only: no provider switching or retry/prefetch loop.
          notice.hidden = true;
          if (tiles.redraw) tiles.redraw();
        } else load();
      };
      load();
    }
  };
})();

/* Explicit viewport search. Pan/zoom never triggers network searches or location access. */
(function () {
  'use strict';
  function validBounds(value) {
    if (!value) return '';
    var parts = String(value).split(',');
    if (parts.length !== 4 || parts.some(function (p) { return !p.trim(); })) return '';
    var n = parts.map(Number);
    if (!n.every(Number.isFinite) || n[0] < -90 || n[2] > 90 || n[1] < -180 || n[3] > 180 || n[0] >= n[2] || n[1] >= n[3]) return '';
    return n.join(',');
  }
  window.SLDiscoveryArea = {
    create: function (search, restore) {
      var bbox = validBounds(new URLSearchParams(location.search).get('bbox')), map, observedSearch = location.search;
      var bar = document.createElement('div');
      bar.className = 'sl-area-search';
      bar.style.cssText = 'pointer-events:auto;padding:8px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:#15151a;color:#fff;font-size:12px';
      bar.innerHTML = '<button type="button" class="sl-btn" data-area-search disabled>Search this area</button><button type="button" class="sl-btn" data-area-clear hidden>Clear area</button><span role="status" data-area-status></span>';
      var canvas = document.getElementById('slMapCanvas');
      var toolbar = document.querySelector('.sl-map-toolbar');
      if (toolbar) toolbar.appendChild(bar);
      else if (canvas) canvas.parentNode.insertBefore(bar, canvas);
      var button = bar.querySelector('[data-area-search]'), clear = bar.querySelector('[data-area-clear]'), status = bar.querySelector('[data-area-status]');
      function describe(moved) {
        clear.hidden = !bbox;
        status.textContent = (moved ? 'Search this area to use the current map bounds. ' : bbox ? 'Results limited to the searched area. ' : 'Directory results, not all visible places. ') + 'Pins use supplied coordinates; accuracy is not verified. Load more in the list for remaining matches.';
      }
      button.onclick = function () {
        if (!map || !map.getBounds) return;
        var b = map.getBounds();
        var next = validBounds([Math.max(-90,b.getSouth()),Math.max(-180,b.getWest()),Math.min(90,b.getNorth()),Math.min(180,b.getEast())].join(','));
        if (!next) { status.textContent = 'This map area crosses the world boundary. Move to a smaller area and retry.'; return; }
        bbox = next; describe(false); search();
      };
      clear.onclick = function () { bbox = ''; describe(false); search(); };
      describe(false);
      window.addEventListener('popstate', function () {
        if (location.search === observedSearch) return;
        observedSearch = location.search;
        var params = new URLSearchParams(location.search);
        bbox = validBounds(params.get('bbox'));
        if (bbox && map) { var b = bbox.split(',').map(Number); map.fitBounds([[b[0],b[1]],[b[2],b[3]]]); }
        describe(false);
        if (restore) restore(params);
      });
      return {
        bbox: function () { return bbox; },
        syncURL: function (params) {
          var url = new URL(location.href);
          ['q','search','cat','type','cuisine','vibe','neighborhood','price_level','open_now','bbox'].forEach(function (key) { url.searchParams.delete(key); });
          Object.keys(params).forEach(function (key) { if (params[key] && params[key] !== 'all') url.searchParams.set(key, params[key]); });
          if (bbox) url.searchParams.set('bbox', bbox);
          history.replaceState(history.state, '', url);
          observedSearch = location.search;
        },
        mount: function (ready) {
          map = ready; button.disabled = false;
          if (bbox) {
            var b = bbox.split(',').map(Number);
            map.fitBounds([[b[0],b[1]],[b[2],b[3]]]);
          }
          if (map.on) map.on('moveend', function () { describe(true); });
        }
      };
    }
  };
})();

/* Optional local distance ranking. Never pass a user's position to a map, search URL or API. */
(function () {
  'use strict';
  function number(value) {
    return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  }
  function point(lat, lng) {
    lat = number(lat);
    lng = number(lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
  }
  function miles(from, venue) {
    var to = point(venue.lat, venue.lng);
    if (!to) return Infinity;
    var rad = Math.PI / 180, a = (to[0] - from[0]) * rad / 2, b = (to[1] - from[1]) * rad / 2;
    var h = Math.sin(a) ** 2 + Math.cos(from[0] * rad) * Math.cos(to[0] * rad) * Math.sin(b) ** 2;
    return 2 * 3958.76 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
  }
  var fallback = 'You can still browse Boston venues and filter by neighborhood.';
  var messages = {
    1: 'Location access was denied. ' + fallback,
    2: 'Location is unavailable. ' + fallback,
    3: 'Finding your location timed out. Try again or browse by neighborhood.'
  };
  window.SLDiscoveryNearby = {
    create: function (render) {
      var button = document.querySelector('[data-nearby-toggle]');
      var status = document.querySelector('[data-nearby-status]');
      var privacy = document.getElementById('slNearbyPrivacy');
      var list = document.querySelector('.sl-view-btn[data-view="list"]');
      var origin = null, pending = false, seq = 0, timer, resetOnRestore = false;
      if (!button || !status || !list) return null;
      button.hidden = false;
      if (privacy) privacy.hidden = false;
      function draw(message) {
        button.textContent = pending ? 'Cancel nearby search' : origin ? 'Clear distance sort' : 'Sort nearby';
        status.textContent = message || '';
      }
      function reset() {
        ++seq;
        window.clearTimeout(timer);
        pending = false;
        origin = null;
      }
      function start() {
        if (pending || origin) return;
        var geo = navigator.geolocation;
        if (!geo || typeof geo.getCurrentPosition !== 'function') {
          draw('This browser cannot provide your location. ' + fallback);
          return;
        }
        var run = ++seq;
        pending = true;
        draw('Finding your location…');
        function finish(next, error) {
          if (run !== seq || !pending) return;
          reset();
          if (!next) { draw(messages[error] || messages[2]); return; }
          origin = next;
          draw('Loaded results sorted by approximate straight-line distance. Load more to include more matches.');
          render();
        }
        timer = window.setTimeout(function () { finish(null, 3); }, 12000);
        try {
          geo.getCurrentPosition(function (pos) {
            var c = pos && pos.coords;
            finish(c && point(c.latitude, c.longitude), 2);
          }, function (error) { finish(null, error && error.code); },
          {enableHighAccuracy: false, maximumAge: 0, timeout: 10000});
        } catch (_) { finish(null, 2); }
      }
      button.addEventListener('click', function () {
        if (!pending && !origin) return start();
        var wasActive = !!origin;
        reset();
        draw(wasActive ? 'Distance sort cleared.' : 'Nearby search canceled.');
        if (wasActive) render();
      });
      var controls = document.querySelectorAll('#slSearchLoc,#slLocateBtn');
      controls.forEach(function (control) {
        control.addEventListener('click', function (event) {
          var map = window.SLDiscoveryMap && window.SLDiscoveryMap.map, core = window.SLMapCore;
          if (map && core) {
            // Map view stays put: blue dot + accuracy circle + recenter; the list sorts via the sl-map-located event.
            event.preventDefault();
            control.classList.add('is-busy'); control.setAttribute('aria-busy', 'true');
            core.locate(map).then(function () { control.classList.remove('is-busy'); control.setAttribute('aria-busy', 'false'); });
            return;
          }
          list.click();
          button.focus();
          start();
        });
      });
      window.addEventListener('sl-map-located', function (event) {
        var d = event.detail || {}, next = point(d.lat, d.lng);
        if (!next) return;
        reset(); origin = next; pending = false;
        controls.forEach(function (c) { c.classList.add('is-active'); c.setAttribute('aria-pressed', 'true'); });
        draw('Loaded results sorted by approximate straight-line distance. Load more to include more matches.');
        render();
      });
      window.addEventListener('sl-map-locate-error', function (event) {
        controls.forEach(function (c) { c.classList.remove('is-active', 'is-busy'); c.setAttribute('aria-pressed', 'false'); });
        draw((event.detail && event.detail.message) || '');
      });
      window.addEventListener('pagehide', function () {
        resetOnRestore = !!origin || pending;
        reset();
      });
      window.addEventListener('pageshow', function (event) {
        if (!event.persisted || !resetOnRestore) return;
        resetOnRestore = false;
        draw('');
        render();
      });
      return {
        sort: function (venues) {
          if (!origin) return venues;
          return venues.map(function (venue) { return {venue: venue, miles: miles(origin, venue)}; })
            .sort(function (a, b) { return (a.miles - b.miles) || 0; })
            .map(function (entry) { return entry.venue; });
        },
        distance: function (venue) {
          if (!origin) return '';
          var distance = miles(origin, venue);
          return Number.isFinite(distance) ? (distance < 0.1 ? 'Under 0.1 mi' : distance.toFixed(1) + ' mi') : 'Distance unavailable';
        }
      };
    }
  };
})();

/* Grid clusters for the current list only. Zoom 15 and closer keeps one pin per venue. */
(function () {
  'use strict';
  window.SLDiscoveryClusters = {
    groups: function (venues, zoom) {
      var list = Array.isArray(venues) ? venues : [];
      var z = Number(zoom);
      if (!Number.isFinite(z) || z >= 15) return list.map(function (venue) { return {venues: [venue], cluster: false}; });
      var size = 0.05 / Math.pow(2, Math.max(0, z - 12));
      var buckets = new Map();
      list.forEach(function (venue) {
        var lat = Number(venue.lat), lng = Number(venue.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        var key = Math.round(lat / size) + ':' + Math.round(lng / size);
        var bucket = buckets.get(key);
        if (!bucket) { bucket = []; buckets.set(key, bucket); }
        bucket.push(venue);
      });
      return Array.from(buckets.values()).map(function (group) { return {venues: group, cluster: group.length > 1}; });
    }
  };
})();
