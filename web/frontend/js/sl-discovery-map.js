/* Shared async map lifecycle. Directory search and venue details never depend on a map. */
(function () {
  'use strict';
  window.SLDiscoveryMap = {
    prefersReducedMotion: function () {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    },
    createVenueMarker: function (map, point, html, label, onSelect) {
      if (!Array.isArray(point) || point.length !== 2 || !point.every(function (value) { return typeof value === 'number' && Number.isFinite(value); }) ||
          Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) throw new TypeError('A venue marker needs supplied, valid coordinates.');
      var icon = L.divIcon({ html: html, className: 'sl-discovery-marker', iconSize: [44,48], iconAnchor: [22,46] });
      var marker = L.marker(point, { icon: icon, keyboard: true, title: label, alt: label, autoPanOnFocus: false, bubblingMouseEvents: false }).addTo(map);
      var element = marker.getElement && marker.getElement();
      marker.on('click', onSelect); // Pointer and keyboard activation share one selection path.
      if (element) {
        var spaceDown = false;
        element.setAttribute('role', 'button');
        element.setAttribute('aria-label', label);
        element.setAttribute('aria-pressed', 'false');
        element.style.touchAction = 'manipulation';
        element.addEventListener('focus', function () {
          // A pointer target must stay still between down and up. Bring a pin
          // into view for keyboard focus, without selecting or searching.
          if (element.matches(':focus-visible') && map.panInside) map.panInside(point, {padding: [44,48], animate: !window.SLDiscoveryMap.prefersReducedMotion()});
        });
        element.addEventListener('blur', function () { spaceDown = false; });
        element.addEventListener('keydown', function (event) {
          if (event.key === 'Enter') {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault(); event.stopPropagation();
            if (!event.repeat) marker.fire('click', {originalEvent:event});
            return;
          }
          if (event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey) return;
          spaceDown = true;
          event.preventDefault(); // Do not scroll the page or pan the map.
          event.stopPropagation();
        });
        element.addEventListener('keyup', function (event) {
          if (event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          if (!spaceDown) return;
          spaceDown = false;
          marker.fire('click', {originalEvent: event});
        });
      }
      return marker;
    },
    setVenueMarkerSelected: function (marker, selected) {
      if (!marker) return;
      selected = selected === true;
      var element = marker.getElement && marker.getElement();
      if (element) {
        element.setAttribute('aria-pressed', String(selected));
        if (selected) element.setAttribute('aria-current', 'true');
        else element.removeAttribute('aria-current');
        var pin = element.querySelector('.sl-pin');
        if (pin) pin.classList.toggle('active', selected); // Existing premium preview resolves this pin by ID.
      }
      if (marker.setZIndexOffset) marker.setZIndexOffset(selected ? 1000 : 0);
    },
    mount: function (onReady) {
      var canvas = document.getElementById('slMapCanvas');
      if (!canvas) return;
      var map = null, tiles = null, loading = false, tileTimer, resetTileBatch, sizeObserver;
      var baseState = 'loading', baseMessage = 'Loading map… Venue search and details are available in the list.';
      var source = {state: 'ready', message: '', retry: null}, sourceBusy = false;
      var controls = document.querySelectorAll('#slZoomIn,#slZoomOut,#slFitAll');
      var notice = document.createElement('div');
      notice.className = 'sl-map-status';
      // Explore gives recovery actions their own flow row above the viewport.
      // The shared List-view rule still hides this direct map-area child.
      notice.innerHTML = '<div data-map-base-status><p role="status" aria-live="polite" aria-atomic="true"></p><button type="button" data-map-retry hidden>Retry map</button></div>' +
        '<div data-map-source-status hidden><p role="status" aria-live="polite" aria-atomic="true"></p><button type="button" data-map-source-retry hidden>Retry venue loading</button></div>' +
        '<button type="button" data-map-list>Browse venue list</button>';
      var viewport = canvas.parentNode;
      if (viewport.classList.contains('sl-map-viewport')) viewport.parentNode.insertBefore(notice, viewport);
      else viewport.appendChild(notice);
      var baseNotice = notice.querySelector('[data-map-base-status]'), message = baseNotice.querySelector('p'), retry = notice.querySelector('[data-map-retry]');
      var sourceNotice = notice.querySelector('[data-map-source-status]'), sourceMessage = sourceNotice.querySelector('p'), sourceRetry = notice.querySelector('[data-map-source-retry]');
      var labels = {slZoomIn:'Zoom in',slZoomOut:'Zoom out',slFitAll:'Fit loaded venues on the map'};
      controls.forEach(function (button) {
        button.type = 'button';
        button.setAttribute('aria-controls', 'slMapCanvas');
        if (!button.getAttribute('aria-label')) button.setAttribute('aria-label', labels[button.id]);
        button.style.minWidth = '44px'; button.style.minHeight = '44px';
      });
      notice.querySelectorAll('button').forEach(function (button) { button.style.minWidth = '44px'; button.style.minHeight = '44px'; });
      canvas.setAttribute('tabindex', '0');
      // Leaflet 1.9 focuses the canvas on mousedown and restores only window
      // scroll. Focus it first without scrolling our nested results area, so
      // Leaflet's keyboard handler sees it focused and leaves the target still.
      canvas.addEventListener('mousedown', function () { canvas.focus({preventScroll:true}); }, true);
      function setEnabled(enabled) { controls.forEach(function (button) { button.disabled = !enabled; }); }
      function renderStatus() {
        message.textContent = baseMessage;
        baseNotice.hidden = baseState === 'ready';
        retry.hidden = baseState !== 'error';
        retry.textContent = map && tiles ? 'Retry map tiles' : 'Retry map';
        sourceMessage.textContent = source.message;
        sourceNotice.hidden = source.state === 'ready' && !source.message;
        sourceRetry.hidden = source.state !== 'error' || typeof source.retry !== 'function';
        sourceRetry.disabled = sourceBusy;
        notice.dataset.mapState = baseState; notice.dataset.sourceState = source.state;
        notice.hidden = baseNotice.hidden && sourceNotice.hidden;
        canvas.setAttribute('aria-busy', String(baseState === 'loading' || source.state === 'loading'));
        // A completed retry must not leave keyboard focus on a now-hidden button.
        if (document.activeElement === retry && retry.hidden || document.activeElement === sourceRetry && sourceRetry.hidden) {
          var list = document.getElementById('slListView');
          var target = list && list.classList.contains('active') ? document.querySelector('.sl-view-btn[data-view="list"]') : canvas;
          if (target) target.focus({preventScroll: true});
        }
      }
      function tileFailure(messageText) {
        clearTimeout(tileTimer); baseState = 'error';
        baseMessage = messageText || 'Map tiles unavailable. Venue pins may lack a basemap. Browse the list or retry tiles.';
        renderStatus();
      }
      function waitForTiles() {
        clearTimeout(tileTimer);
        tileTimer = setTimeout(function () {
          tileFailure('Map tiles did not finish loading. Venue pins may lack a basemap. Browse the list or retry tiles.');
        }, 12000);
      }
      notice.querySelector('[data-map-list]').onclick = function () {
        var button = document.querySelector('.sl-view-btn[data-view="list"]');
        if (button) { button.click(); button.focus({preventScroll: true}); }
      };
      function load() {
        if (loading || map) return;
        loading = true; baseState = 'loading'; setEnabled(false);
        baseMessage = 'Loading map… Venue search and details are available in the list.'; renderStatus();
        var library = Promise.resolve().then(function () {
          if (!window.SLLeaflet) throw new Error('Map loader unavailable.');
          return window.SLLeaflet.load();
        });
        library.then(function (L) {
          var animate = !window.SLDiscoveryMap.prefersReducedMotion();
          map = L.map(canvas, { center: [42.3555, -71.0655], zoom: 14, zoomControl: false, attributionControl: true,
            zoomAnimation: animate, fadeAnimation: animate, markerZoomAnimation: animate, inertia: animate });
          var currentMap = map, batchFailed = false;
          if (window.ResizeObserver) {
            var lastWidth = 0, lastHeight = 0;
            sizeObserver = new ResizeObserver(function () {
              var width = canvas.clientWidth, height = canvas.clientHeight;
              // Filters and recovery rows can resize the map without a window
              // resize. Ignore a hidden List canvas; never animate or refit here.
              if (map !== currentMap || !width || !height || width === lastWidth && height === lastHeight) return;
              lastWidth = width; lastHeight = height;
              currentMap.invalidateSize({pan:false, debounceMoveend:true});
            });
            sizeObserver.observe(canvas);
          }
          resetTileBatch = function () { batchFailed = false; };
          baseState = 'loading'; baseMessage = 'Loading map tiles… Venue pins and the venue list remain available.';
          // Standard OSM is best-effort. Only request the visible viewport; no offline/prefetch cache.
          // Policy: https://operations.osmfoundation.org/policies/tiles/
          tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            updateWhenIdle: true,
            keepBuffer: 0,
            referrerPolicy: 'strict-origin-when-cross-origin',
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          });
          var currentTiles = tiles;
          function current() { return map === currentMap && tiles === currentTiles; }
          // Register before addTo so even immediate failures remain visible after onReady.
          if (tiles && tiles.on) {
            tiles.on('loading', function () { if (current()) batchFailed = false; });
            tiles.on('tileerror', function () { if (current()) { batchFailed = true; tileFailure(); } });
            tiles.on('load', function () {
              if (!current()) return;
              clearTimeout(tileTimer);
              if (batchFailed) return; // Leaflet also emits load after failed tiles settle.
              baseState = 'ready'; baseMessage = ''; renderStatus();
            });
          }
          tiles.addTo(map);
          if (typeof onReady === 'function') onReady(map);
          setEnabled(true); renderStatus();
          if (baseState === 'loading') waitForTiles();
          setTimeout(function () { if (map) map.invalidateSize(); }, 0);
        }).catch(function () {
          clearTimeout(tileTimer);
          if (sizeObserver) { sizeObserver.disconnect(); sizeObserver = null; }
          if (map) { try { map.remove(); } catch (_) {} map = null; }
          tiles = null; resetTileBatch = null; baseState = 'error';
          baseMessage = 'Map unavailable. You can still search venues, open details and browse the list.';
          renderStatus(); setEnabled(false);
        }).finally(function () { loading = false; });
      }
      retry.onclick = function () {
        if (map && tiles) {
          // Explicit retry only: no provider switching or retry/prefetch loop.
          if (resetTileBatch) resetTileBatch();
          baseState = 'loading'; baseMessage = 'Retrying map tiles…'; renderStatus(); waitForTiles();
          try {
            if (!tiles.redraw) throw new Error('Tile retry unavailable.');
            tiles.redraw();
          } catch (_) { tileFailure(); }
        } else load();
      };
      sourceRetry.onclick = function () {
        if (sourceBusy || source.state !== 'error' || typeof source.retry !== 'function') return;
        var attempt = source;
        sourceBusy = true; renderStatus();
        Promise.resolve().then(function () { if (source === attempt) return attempt.retry(); }).catch(function () {
          if (source !== attempt) return;
          source.message = 'Venue loading could not be confirmed. Please retry or browse the list.';
        }).finally(function () { if (source === attempt) { sourceBusy = false; renderStatus(); } });
      };
      var lifecycle = {
        // Venue-source status is independent of Leaflet and tile health. A successful
        // data request must never claim that failed map tiles recovered.
        setSourceState: function (next) {
          if (!next || !['loading','ready','empty','error'].includes(next.state)) return false;
          var defaults = {loading:'Loading venue locations…',ready:'',empty:'No matching venue locations are available on this map.',error:'Venue locations could not be loaded. Browse the list or retry.'};
          source = {state: next.state, message: typeof next.message === 'string' ? next.message : defaults[next.state], retry: typeof next.retry === 'function' ? next.retry : null};
          sourceBusy = false; renderStatus(); return true;
        },
        clearSourceState: function () { source = {state:'ready',message:'',retry:null}; sourceBusy = false; renderStatus(); },
        getMap: function () { return map; }
      };
      load();
      return lifecycle;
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
      var defaultResultDescription = 'Pins use supplied coordinates; accuracy is not verified. Load more in the list for remaining matches.';
      var resultDescription = defaultResultDescription, movedSinceSearch = false;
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
        movedSinceSearch = !!moved;
        clear.hidden = !bbox;
        status.textContent = (moved ? 'Search this area to use the current map bounds. ' : bbox ? 'Results limited to the searched area. ' : 'Directory results, not all visible places. ') + resultDescription;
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
        if (bbox && map) { var b = bbox.split(',').map(Number); map.fitBounds([[b[0],b[1]],[b[2],b[3]]], {animate: window.SLDiscoveryMap.prefersReducedMotion() ? false : undefined}); }
        describe(false);
        if (restore) restore(params);
      });
      return {
        bbox: function () { return bbox; },
        setResultDescription: function (text) {
          resultDescription = typeof text === 'string' && text.trim() ? text.trim() : defaultResultDescription;
          describe(movedSinceSearch);
        },
        syncURL: function (params) {
          var url = new URL(location.href);
          ['q','search','cat','type','cuisine','vibe','neighborhood','price_level','features','bbox'].forEach(function (key) { url.searchParams.delete(key); });
          Object.keys(params).forEach(function (key) { if (params[key] && params[key] !== 'all') url.searchParams.set(key, params[key]); });
          if (bbox) url.searchParams.set('bbox', bbox);
          history.replaceState(history.state, '', url);
          observedSearch = location.search;
        },
        mount: function (ready) {
          map = ready; button.disabled = false;
          if (bbox) {
            var b = bbox.split(',').map(Number);
            map.fitBounds([[b[0],b[1]],[b[2],b[3]]], {animate: window.SLDiscoveryMap.prefersReducedMotion() ? false : undefined});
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
      document.querySelectorAll('#slSearchLoc,#slLocateBtn').forEach(function (control) {
        control.addEventListener('click', function () {
          list.click();
          button.focus();
          start();
        });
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
