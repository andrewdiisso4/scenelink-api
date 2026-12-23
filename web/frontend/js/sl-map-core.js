/* SceneLink shared map layer: ONE tile style, branded pins, clusters, current-location control, status messages.
   Used by /map, Explore, Nightlife, Events, venue/event/neighborhood mini maps and the plan builder.
   Privacy: the visitor's position stays in this tab's memory. It is never sent to an API, URL or storage.
   Tiles: OSM-based, no key required. Swap the provider with window.SL_MAP_CONFIG = {tiles:{light:{url,attribution,subdomains,maxZoom},dark:{...}}}. */
(function () {
  'use strict';
  if (window.SLMapCore) return;
  var BOSTON = [42.3555, -71.0655];
  // Key-less default: OpenStreetMap standard tiles (works in browsers that send a Referer; usage policy applies).
  // CARTO basemaps now require an API key, so they are not the default. Swap provider with
  // window.SL_MAP_CONFIG = { tiles: { light: {url,subdomains,maxZoom}, dark: {...}, attribution } } (see docs/MAPS.md).
  // The default look is softened (light) or inverted (dark) with CSS filters; configured providers are shown unfiltered.
  var OSM = { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19 };
  // Second key-less OSM-based source, used only when the tile source above keeps failing (network, blocker, outage).
  var OSM_BACKUP = { url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png', maxZoom: 18, provider: 'osm-backup' };
  var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var DEFAULT_TILES = { light: OSM, dark: OSM, attribution: OSM_ATTR };
  // Optional premium basemaps (CARTO Positron light + Dark Matter dark, raster PNG for Leaflet).
  // Used only when a key is available from window.__SL_ENV.mapTilesKey (written by scripts/generate-env.js at
  // Netlify build time from the SL_MAP_TILES_KEY env var) or window.SL_MAP_CONFIG.key. The key is public but
  // domain-restricted in the provider dashboard. Without a key, or if the provider tiles fail, OSM is used.
  // An explicit window.SL_MAP_CONFIG.tiles = {light,dark,attribution} always wins (any provider).
  var CARTO_ATTR = OSM_ATTR + ', &copy; <a href="https://carto.com/attributions">CARTO</a>';
  var PROVIDERS = {
    carto: {
      light: { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png?key={key}', subdomains: 'abcd', maxZoom: 20 },
      dark: { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png?key={key}', subdomains: 'abcd', maxZoom: 20 },
      attribution: CARTO_ATTR
    }
  };
  var maps = [];
  var MESSAGES = {
    insecure: 'Location needs a secure (HTTPS) connection, so it is turned off on this page.',
    unsupported: 'This browser can\u2019t share your location. You can still browse and search the map.',
    denied: 'Location is blocked for SceneLink. Allow location in your browser or site settings, then try again.',
    unavailable: 'Your location isn\u2019t available right now. Check that location services are on and try again.',
    timeout: 'Finding your location took too long. Try again, or move the map yourself.',
    far: 'You appear to be outside the Boston area, so the map stays on Boston.',
    tiles: 'Map tiles are loading slowly or unavailable. Pins and the list still work.'
  };
  var CATS = {
    dining: { color: '#ff7a59', glyph: '<path d="M6 3v7a2.5 2.5 0 0 0 5 0V3M8.5 3v18M17 3c-2.4 2-2.8 6.3 0 8.6V21"/>' },
    cafes: { color: '#b98b5e', glyph: '<path d="M4 8h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8zM16 9.5h1.8a2.2 2.2 0 0 1 0 4.5H16M7.5 3v2.5M11.5 3v2.5"/>' },
    bars: { color: '#d4af37', glyph: '<path d="M4 4h16l-8 9.5L4 4zM12 13.5V20M8 20h8"/>' },
    nightlife: { color: '#d84cf0', glyph: '<path d="M9 17.5V5.5l10-2V15M9 17.5a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0zM19 15a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0z"/>' },
    event: { color: '#7c6cff', glyph: '<path d="M12 3l2.7 5.4 6 .9-4.3 4.2 1 5.9L12 16.6 6.6 19.4l1-5.9L3.3 9.3l6-.9z"/>' },
    stop: { color: '#d4af37', glyph: '' },
    other: { color: '#8c96a3', glyph: '<circle cx="12" cy="12" r="3.2"/>' }
  };
  var DROP = 'M17 1C8.2 1 1 8 1 16.7 1 28 17 41 17 41s16-13 16-24.3C33 8 25.8 1 17 1z';
  var listeners = [], origin = null, themeOverride = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function tileKey() {
    var c = window.SL_MAP_CONFIG || {}, env = window.__SL_ENV || {};
    var k = c.key || env.mapTilesKey || '';
    k = String(k).trim();
    return /^[A-Za-z0-9_.\-]{8,200}$/.test(k) ? k : '';
  }
  function cfg() {
    var all = window.SL_MAP_CONFIG || {}, c = all.tiles || {};
    var explicit = !!(c.light || c.dark || c.url);
    var provider = String(all.provider || 'carto').toLowerCase();
    var key = tileKey();
    var preset = !explicit && !forceOsm && key && PROVIDERS[provider];
    if (preset) {
      var fill = function (spec) { return { url: spec.url.replace('{key}', encodeURIComponent(key)), subdomains: spec.subdomains, maxZoom: spec.maxZoom }; };
      return { light: fill(preset.light), dark: fill(preset.dark), attribution: c.attribution || preset.attribution, filtered: false, provider: provider };
    }
    function one(t) { var d = DEFAULT_TILES[t], u = c[t] || (c.url ? c : null); return u ? { url: u.url || d.url, subdomains: u.subdomains || d.subdomains, maxZoom: u.maxZoom || d.maxZoom } : d; }
    return { light: one('light'), dark: one('dark'), attribution: c.attribution || DEFAULT_TILES.attribution, filtered: !explicit, provider: explicit ? 'custom' : 'osm' };
  }
  var forceOsm = false;
  function reduced() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function theme() {
    if (themeOverride) return themeOverride;
    var saved = null; try { saved = localStorage.getItem('sl_map_theme'); } catch (_) {}
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function setTheme(t) {
    if (t !== 'light' && t !== 'dark') return;
    themeOverride = t; try { localStorage.setItem('sl_map_theme', t); } catch (_) {}
    window.dispatchEvent(new CustomEvent('sl-map-theme', { detail: { theme: t } }));
  }
  function st(map) { return map.__slmc || (map.__slmc = { tiles: null, tileErrors: 0, tileOk: 0, me: null, circle: null, busy: false, status: null, statusTimer: 0, ctrl: null }); }

  // ---------- tiles + theme ----------
  function tileOptions(spec, opts, attribution) {
    var o = {
      maxZoom: Math.min(spec.maxZoom, opts.maxZoom || 19), attribution: attribution,
      detectRetina: false, updateWhenIdle: true, keepBuffer: 1, crossOrigin: false, referrerPolicy: 'strict-origin-when-cross-origin'
    };
    // Only pass subdomains when the template actually uses {s}.
    if (spec.url.indexOf('{s}') !== -1 && spec.subdomains) o.subdomains = spec.subdomains;
    return o;
  }
  function tileLayer(L, map, opts) {
    opts = opts || {};
    var s = st(map), c = cfg(), t = theme(), spec = c[t];
    var provider = c.provider;
    if (tileStage === 1 && provider !== 'custom') { spec = OSM; provider = 'osm'; }
    if (tileStage === 2 && provider !== 'custom') { spec = OSM_BACKUP; provider = OSM_BACKUP.provider; }
    var layer = L.tileLayer(spec.url, tileOptions(spec, opts, provider === c.provider ? c.attribution : OSM_ATTR));
    layer.on('tileload', function () { s.tileOk++; });
    layer.on('tileerror', function () {
      s.tileErrors++;
      // Tile source unreachable or blocked: step down the chain for every map on the page
      // (configured provider such as CARTO -> OpenStreetMap -> backup OSM mirror), then show a notice.
      if (c.provider !== 'custom' && s.tileErrors >= 3 && s.tileOk === 0 && tileStage < 2) { advanceTiles(); return; }
      if (s.tileErrors >= 3 && s.tileOk === 0) status(map, MESSAGES.tiles, 'warn', 0);
      map.fire('slmc:tileerror');
    });
    layer.addTo(map); s.tiles = layer; s.theme = t; s.attr = provider === c.provider ? c.attribution : OSM_ATTR;
    if (maps.indexOf(map) < 0) { maps.push(map); map.on('unload', function () { var i = maps.indexOf(map); if (i >= 0) maps.splice(i, 1); }); }
    var el = map.getContainer(); el.classList.add('slmc-map', 'slmc-' + t); el.classList.toggle('slmc-filtered', !!c.filtered || provider !== c.provider);
    el.setAttribute('data-slmc-provider', provider);
    var onTheme = function () { applyTheme(map); };
    window.addEventListener('sl-map-theme', onTheme);
    map.on('unload', function () { window.removeEventListener('sl-map-theme', onTheme); });
    keepSized(map);
    return layer;
  }
  var tileStage = 0; // 0 = configured/default source, 1 = OSM, 2 = backup mirror
  function advanceTiles() {
    var c = cfg();
    var next = tileStage + 1;
    if (next === 1 && c.provider === 'osm') next = 2; // already on OSM: go straight to the backup mirror
    if (next > 2 || next <= tileStage) return;
    tileStage = next;
    forceOsm = tileStage >= 1;
    var spec = tileStage === 1 ? OSM : OSM_BACKUP;
    maps.slice().forEach(function (m) {
      var s = m.__slmc; if (!s || !s.tiles) return;
      try {
        s.tiles.setUrl(spec.url);
        if (m.attributionControl && s.attr !== OSM_ATTR) { m.attributionControl.removeAttribution(s.attr || ''); m.attributionControl.addAttribution(OSM_ATTR); }
        s.attr = OSM_ATTR; s.tileErrors = 0; s.tileOk = 0;
        var el = m.getContainer(); el.classList.add('slmc-filtered'); el.setAttribute('data-slmc-provider', tileStage === 1 ? 'osm' : OSM_BACKUP.provider);
      } catch (_) {}
    });
  }
  function fallbackToOsm() { advanceTiles(); }
  // Tiles can render half-blank when the container had no size (hidden list view, rotation, late layout).
  // Re-measure whenever the container resizes, the viewport rotates, or the page becomes visible again.
  function keepSized(map) {
    if (map.__slmcSized) return; map.__slmcSized = true;
    var pending = 0;
    function refresh() {
      if (pending) return;
      pending = setTimeout(function () {
        pending = 0;
        try {
          var el = map.getContainer();
          if (!el || !el.isConnected || !el.clientWidth || !el.clientHeight) return;
          var size = el.clientWidth + 'x' + el.clientHeight;
          if (map.__slmcSize === size) return; // nothing changed; avoid needless moveend events
          map.__slmcSize = size;
          // A resize/rotation is not a user pan: tell pages that track moves (e.g. /map "Search this area").
          map.__slmcProgrammatic = true;
          try { map.invalidateSize({ pan: false, debounceMoveend: true }); } finally { setTimeout(function () { map.__slmcProgrammatic = false; }, 800); }
        } catch (_) {}
      }, 60);
    }
    [0, 150, 500].forEach(function (t) { setTimeout(refresh, t); });
    window.addEventListener('resize', refresh);
    window.addEventListener('orientationchange', function () { setTimeout(refresh, 200); setTimeout(refresh, 600); });
    window.addEventListener('pageshow', refresh);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', refresh);
    var ro = null;
    if (typeof ResizeObserver === 'function') { try { ro = new ResizeObserver(refresh); ro.observe(map.getContainer()); } catch (_) { ro = null; } }
    map.on('unload', function () {
      clearTimeout(pending);
      window.removeEventListener('resize', refresh);
      window.removeEventListener('pageshow', refresh);
      if (window.visualViewport) window.visualViewport.removeEventListener('resize', refresh);
      if (ro) ro.disconnect();
    });
  }
  function applyTheme(map) {
    var s = st(map), t = theme(), c = cfg();
    var el = map.getContainer(); el.classList.remove('slmc-light', 'slmc-dark'); el.classList.add('slmc-' + t);
    // After a tile fallback, stay on the fallback source (both themes share the OSM look).
    var fallback = tileStage > 0 && c.provider !== 'custom';
    if (s.tiles && s.theme !== t && !fallback) { if (c[t].url !== c[s.theme].url) s.tiles.setUrl(c[t].url); }
    s.theme = t;
    el.classList.toggle('slmc-filtered', !!c.filtered || fallback); el.setAttribute('data-slmc-provider', fallback ? (tileStage === 1 ? 'osm' : OSM_BACKUP.provider) : c.provider);
    if (s.ctrl) s.ctrl.syncTheme();
  }

  // ---------- status (aria-live) ----------
  function status(map, text, tone, ms) {
    var s = st(map), el = s.status;
    if (!el) {
      el = document.createElement('div'); el.className = 'slmc-status'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
      el.innerHTML = '<span class="slmc-status-text"></span><button type="button" class="slmc-status-x" aria-label="Dismiss message">\u00d7</button>';
      el.querySelector('button').addEventListener('click', function () { el.hidden = true; });
      map.getContainer().appendChild(el); s.status = el;
      L_DomEvent(el);
    }
    clearTimeout(s.statusTimer);
    if (!text) { el.hidden = true; return; }
    el.querySelector('.slmc-status-text').textContent = text; el.hidden = false; el.setAttribute('data-tone', tone || 'info');
    if (ms !== 0) s.statusTimer = setTimeout(function () { el.hidden = true; }, ms || 7000);
  }
  function L_DomEvent(el) { if (window.L && L.DomEvent) { L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el); } }

  // ---------- pins ----------
  function categoryOf(v) {
    if (!v) return 'other';
    if (v.kind === 'event') return 'event';
    var raw = String(v.category || v.type || v.cat || '').toLowerCase() + ' ' + String(v.cuisine || '').toLowerCase();
    if (CATS[v.category]) return v.category;
    if (/night|club|lounge|dj|music venue/.test(raw)) return 'nightlife';
    if (/cafe|caf\u00e9|coffee|bakery|tea/.test(raw)) return 'cafes';
    if (/bar|pub|brewery|cocktail|tavern|wine/.test(raw)) return 'bars';
    if (/restaurant|dining|food|eatery|kitchen|grill|pizza|sushi|steak/.test(raw)) return 'dining';
    return 'other';
  }
  function pinHtml(o) {
    var c = CATS[o.category] || CATS.other, label = o.stopNumber != null ? '<text x="17" y="22" text-anchor="middle" font-size="15" font-weight="700" fill="#17130a" font-family="system-ui,sans-serif">' + esc(o.stopNumber) + '</text>' : '';
    var glyph = o.stopNumber != null ? label : '<g transform="translate(9.5 8) scale(.62)" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' + c.glyph + '</g>';
    return '<span class="slmc-pin' + (o.selected ? ' slmc-pin--on' : '') + (o.picked ? ' slmc-pin--picked' : '') + '" style="--pin:' + c.color + '" data-cat="' + esc(o.category || 'other') + '">' +
      '<svg viewBox="0 0 34 42" width="34" height="42" aria-hidden="true" focusable="false"><path class="slmc-drop" d="' + DROP + '"/>' + glyph + '</svg>' +
      (o.badge ? '<b class="slmc-badge">' + esc(o.badge) + '</b>' : '') + '</span>';
  }
  function pin(L, o) { o = o || {}; o.category = o.category || categoryOf(o.item); return L.divIcon({ className: 'slmc-icon', html: pinHtml(o), iconSize: [34, 42], iconAnchor: [17, 41], popupAnchor: [0, -36], tooltipAnchor: [14, -26] }); }
  function clusterIcon(L, count, o) {
    o = o || {}; var size = count > 99 ? 52 : count > 20 ? 48 : 42;
    return L.divIcon({ className: 'slmc-icon', html: '<span class="slmc-cluster' + (o.events ? ' slmc-cluster--events' : '') + '" style="width:' + size + 'px;height:' + size + 'px"><span>' + count + '</span></span>', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
  }
  // hover (mouse) and tap (touch) preview: opens the popup on hover for fine pointers, tap works everywhere.
  function previewOnHover(marker) {
    // Leaflet toggles a popup on click, which would close a popup that hover just opened. Use open-only click instead.
    if (marker._popup && marker._openPopup) marker.off('click', marker._openPopup, marker);
    var timer, pinned = false;
    marker.on('click', function () { pinned = true; clearTimeout(timer); if (!marker.isPopupOpen()) marker.openPopup(); });
    marker.on('popupclose', function () { pinned = false; });
    if (!window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return marker;
    marker.on('mouseover', function () { clearTimeout(timer); if (!marker.isPopupOpen()) marker.openPopup(); });
    marker.on('mouseout', function () { timer = setTimeout(function () { if (!pinned && marker.isPopupOpen()) marker.closePopup(); }, 350); });
    return marker;
  }
  // Google Places photos are not shown on our own maps (Google prefers them next to Google maps); venue pages keep them with attribution.
  var GOOGLE_IMG = /(?:^|[\/\.])(?:api\/photo(?:[?\/]|$)|places\.googleapis\.com|maps\.googleapis\.com|maps\.gstatic\.com|lh\d*\.googleusercontent\.com|googleusercontent\.com)/i;
  function mapImage(url) { return url && !GOOGLE_IMG.test(String(url)) ? url : ''; }
  function previewCard(o) {
    o = Object.assign({}, o, { image: mapImage(o.image) });
    // Stored venue ratings have no source. Only a SceneLink member ranking is shown.
    var member = o.rating_source === 'member_rankings' ? Number(o.rating) : NaN;
    var stars = Number.isFinite(member) && member > 0 && member <= 10 ? '<span class="slmc-rate" aria-label="Rated ' + esc(member.toFixed(1)) + ' out of 10 by SceneLink members">\u2605 ' + esc(member.toFixed(1)) + '</span>' : '';
    return '<article class="slmc-card">' + (o.image ? '<img src="' + esc(o.image) + '" alt="" loading="lazy" onerror="this.remove()">' : '') +
      '<div class="slmc-card-body">' + (o.kicker ? '<p class="slmc-kicker">' + esc(o.kicker) + '</p>' : '') +
      '<h3>' + esc(o.name) + '</h3><p class="slmc-meta">' + [stars, esc(o.meta || '')].filter(Boolean).join(' <span aria-hidden="true">\u00b7</span> ') + '</p>' +
      (o.href ? '<a class="slmc-cta" href="' + esc(o.href) + '">' + esc(o.cta || 'View details') + '</a>' : '') + '</div></article>';
  }

  // ---------- current location ----------
  function secure() { return window.isSecureContext !== false && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || window.isSecureContext === true); }
  function miBetween(a, b) {
    var r = Math.PI / 180, x = (b[0] - a[0]) * r / 2, y = (b[1] - a[1]) * r / 2, h = Math.sin(x) * Math.sin(x) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(y) * Math.sin(y);
    return 2 * 3958.76 * Math.asin(Math.sqrt(Math.min(1, h)));
  }
  function fail(map, reason, resolve) {
    var text = MESSAGES[reason] || MESSAGES.unavailable;
    if (map) status(map, text, 'error', 10000);
    window.dispatchEvent(new CustomEvent('sl-map-locate-error', { detail: { reason: reason, message: text } }));
    resolve({ ok: false, reason: reason, message: text });
  }
  // A page can re-render (and remove the map) while the browser is still asking for a position.
  function alive(map) { return map._loaded !== false && map.getContainer().isConnected !== false; }
  function locate(map, opts) {
    opts = opts || {};
    var s = st(map), L = window.L;
    return new Promise(function (resolve) {
      if (s.busy) return resolve({ ok: false, reason: 'busy' });
      if (!secure()) return fail(map, 'insecure', resolve);
      var geo = navigator.geolocation;
      if (!geo || typeof geo.getCurrentPosition !== 'function') return fail(map, 'unsupported', resolve);
      s.busy = true; status(map, 'Finding your location\u2026', 'info', 0); map.fire('slmc:locating');
      var done = false, guard = setTimeout(function () { finish(null, { code: 3 }); }, 13000);
      function finish(pos, err) {
        if (done) return; done = true; clearTimeout(guard); s.busy = false; map.fire('slmc:located-end');
        if (!alive(map)) { window.dispatchEvent(new CustomEvent('sl-map-locate-error', { detail: { reason: 'removed', message: '' } })); return resolve({ ok: false, reason: 'removed' }); }
        if (!pos) return fail(map, err && err.code === 1 ? 'denied' : err && err.code === 3 ? 'timeout' : 'unavailable', resolve);
        var c = pos.coords, ll = [c.latitude, c.longitude], acc = Math.max(5, c.accuracy || 50);
        if (!isFinite(ll[0]) || !isFinite(ll[1])) return fail(map, 'unavailable', resolve);
        origin = { lat: ll[0], lng: ll[1], accuracy: acc };
        var far = miBetween(BOSTON, ll) > 60;
        if (s.me) { s.me.setLatLng(ll); s.circle.setLatLng(ll).setRadius(acc); }
        else {
          s.circle = L.circle(ll, { radius: acc, className: 'slmc-accuracy', color: '#2f80ff', weight: 1, fillColor: '#2f80ff', fillOpacity: 0.14, interactive: false }).addTo(map);
          s.me = L.marker(ll, { icon: L.divIcon({ className: 'slmc-icon', html: '<span class="slmc-me" role="img" aria-label="Your location"><i></i></span>', iconSize: [22, 22], iconAnchor: [11, 11] }), interactive: false, keyboard: false, zIndexOffset: 2000 }).addTo(map);
        }
        if (far) status(map, MESSAGES.far, 'info', 9000);
        else {
          status(map, 'Showing your location, accurate to about ' + (acc >= 1000 ? (acc / 1000).toFixed(1) + ' km' : Math.round(acc) + ' m') + '.', 'ok', 5000);
          if (opts.recenter !== false) {
            programmaticFly(map, ll, acc);
          }
        }
        window.dispatchEvent(new CustomEvent('sl-map-located', { detail: { lat: ll[0], lng: ll[1], accuracy: acc, far: far } }));
        resolve({ ok: true, lat: ll[0], lng: ll[1], accuracy: acc, far: far });
      }
      try { geo.getCurrentPosition(function (p) { finish(p); }, function (e) { finish(null, e || {}); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }); }
      catch (_) { finish(null, { code: 2 }); }
    });
  }
  function programmaticFly(map, ll, acc) {
    if (!alive(map)) return;
    map.__slmcProgrammatic = true;
    var zoom = Math.max(map.getZoom(), acc > 400 ? 14 : 16);
    if (reduced()) map.setView(ll, zoom, { animate: false }); else map.flyTo(ll, zoom, { duration: 0.9 });
    setTimeout(function () { map.__slmcProgrammatic = false; }, 1400);
  }
  function clearLocation(map) { var s = st(map); if (s.me) { map.removeLayer(s.me); map.removeLayer(s.circle); s.me = s.circle = null; } origin = null; }
  function bindLocate(map, btn, opts) {
    if (!btn || btn.__slmcBound) return;
    btn.__slmcBound = true;
    var set = function (on, busy) { btn.classList.toggle('is-active', !!on); btn.classList.toggle('is-busy', !!busy); btn.setAttribute('aria-busy', busy ? 'true' : 'false'); if (btn.hasAttribute('aria-pressed') || btn.classList.contains('slmc-btn')) btn.setAttribute('aria-pressed', on ? 'true' : 'false'); };
    map.on('slmc:locating', function () { set(false, true); });
    window.addEventListener('sl-map-located', function () { set(true, false); });
    window.addEventListener('sl-map-locate-error', function () { set(false, false); });
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); locate(map, opts).then(function (r) { if (opts && opts.after) opts.after(r); }); }, true);
  }

  // ---------- control stack ----------
  var ICON_LOCATE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="7.5"/><path d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3"/></svg>';
  var ICON_MOON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';
  var ICON_SUN = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/></svg>';
  function addControls(L, map, o) {
    o = o || {}; var s = st(map);
    var Ctl = L.Control.extend({
      options: { position: o.position || 'topright' },
      onAdd: function () {
        var box = L.DomUtil.create('div', 'slmc-ctrl leaflet-bar'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Map controls');
        L.DomEvent.disableClickPropagation(box); L.DomEvent.disableScrollPropagation(box);
        if (o.locate !== false) {
          var b = L.DomUtil.create('button', 'slmc-btn slmc-locate', box); b.type = 'button'; b.setAttribute('aria-label', 'Show my location'); b.title = 'Show my location'; b.setAttribute('aria-pressed', 'false'); b.innerHTML = ICON_LOCATE;
          bindLocate(map, b, o.locateOptions);
        }
        if (o.theme !== false) {
          var t = L.DomUtil.create('button', 'slmc-btn slmc-theme', box); t.type = 'button'; this._t = t;
          t.addEventListener('click', function (e) { e.preventDefault(); setTheme(theme() === 'dark' ? 'light' : 'dark'); });
        }
        this._box = box; this.syncTheme(); return box;
      },
      syncTheme: function () { if (!this._t) return; var d = theme() === 'dark'; this._t.innerHTML = d ? ICON_SUN : ICON_MOON; this._t.setAttribute('aria-label', d ? 'Switch to light map' : 'Switch to dark map'); this._t.title = d ? 'Light map' : 'Dark map'; }
    });
    var c = new Ctl(); c.addTo(map); s.ctrl = c; return c;
  }
  function decorate(L, map, o) {
    o = o || {}; var layer = tileLayer(L, map, o); if (o.controls !== false) addControls(L, map, o);
    if (o.keyboard !== false) map.getContainer().setAttribute('aria-label', o.label || 'Interactive map'); 
    return layer;
  }
  function sortByDistance(items, get) {
    if (!origin) return items.slice();
    return items.map(function (it) { var p = get(it); return { it: it, mi: p && isFinite(p[0]) && isFinite(p[1]) ? miBetween([origin.lat, origin.lng], p) : Infinity }; })
      .sort(function (a, b) { return a.mi - b.mi; }).map(function (x) { x.it._mi = x.mi; return x.it; });
  }
  function formatMi(mi) { return !isFinite(mi) ? '' : mi < 0.1 ? 'Under 0.1 mi' : mi.toFixed(1) + ' mi'; }

  window.SLMapCore = {
    BOSTON: BOSTON, messages: MESSAGES, categories: CATS, config: cfg, theme: theme, setTheme: setTheme,
    tileLayer: tileLayer, applyTheme: applyTheme, decorate: decorate, addControls: addControls, status: status,
    mapImage: mapImage, pin: pin, pinHtml: pinHtml, categoryOf: categoryOf, clusterIcon: clusterIcon, previewOnHover: previewOnHover, previewCard: previewCard,
    locate: locate, bindLocate: bindLocate, clearLocation: clearLocation, origin: function () { return origin ? { lat: origin.lat, lng: origin.lng, accuracy: origin.accuracy } : null; },
    sortByDistance: sortByDistance, formatMi: formatMi, miBetween: miBetween, tileErrors: function (map) { return st(map).tileErrors; }
  };
})();
