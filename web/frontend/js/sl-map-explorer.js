/* SceneLink interactive map: every plottable venue and upcoming event.
   Data: GET /api/map/points (stored venue coordinates or the event provider's own
   venue location; nothing is geocoded or invented client-side). Clustering is a
   small pixel-grid clusterer so the page has no extra map plugin dependency.
   Neighborhoods come from GET /api/neighborhoods (real counts only). */
(function () {
  'use strict';
  if (window.__SL_MAP_EXPLORER__) return;
  window.__SL_MAP_EXPLORER__ = true;
  var root = document.getElementById('slMapApp');
  if (!root) return;
  var BOSTON = [42.3555, -71.0655];
  var GREATER_BOSTON_BOUNDS = [[42.228, -71.192], [42.408, -70.992]];
  var MAX_MAP_BOUNDS = [[41.80, -71.85], [42.85, -70.35]];
  var BOSTON_VALID = { minLat: 42.10, maxLat: 42.58, minLng: -71.45, maxLng: -70.75 };
  var CITY_ZOOM = 13;
  var MIN_CITY_ZOOM = 11;
  var CAT_LABEL = { dining: 'Dining', cafes: 'Cafés', bars: 'Bars', nightlife: 'Nightlife', other: 'Venue' };
  var KIND_COLOR = { dining: '#ff7a59', cafes: '#b98b5e', bars: '#d4af37', nightlife: '#d84cf0', other: '#8c96a3', event: '#7c6cff' };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  // No Google Places photos on our own maps (they stay on venue pages with attribution).
  function mapImg(u) { if (window.SLMapCore && window.SLMapCore.mapImage) return window.SLMapCore.mapImage(u); return u && !/api\/photo(?:[?\/]|$)|googleapis\.com|googleusercontent\.com/i.test(String(u)) ? u : ''; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function inBostonRange(lat, lng) {
    var la = Number(lat), ln = Number(lng);
    return Number.isFinite(la) && Number.isFinite(ln) &&
      la >= BOSTON_VALID.minLat && la <= BOSTON_VALID.maxLat &&
      ln >= BOSTON_VALID.minLng && ln <= BOSTON_VALID.maxLng;
  }
  function time12(t) {
    var m = /^(\d{2}):(\d{2})/.exec(t || ''); if (!m) return '';
    var h = +m[1], ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + m[2] + ' ' + ap;
  }
  function dateLabel(d) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return '';
    var dt = new Date(d + 'T12:00:00');
    return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }
  // Never claim "Open now" when hours are unverified (hours_verified === false) or unknown.
  function verifiedOpenStatus(p) {
    if (!p || p.hours_verified === false) return 'unknown';
    if (p.open_now_status === 'open') return 'open';
    if (p.open_now_status === 'closed') return 'closed';
    return 'unknown';
  }
  function openLabel(p) {
    var s = typeof p === 'string' ? p : verifiedOpenStatus(p);
    return s === 'open' ? 'Open now' : s === 'closed' ? 'Closed now' : 'Hours unverified';
  }
  function prefersReduced() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }
  function isMobile() { try { return !!(window.matchMedia && window.matchMedia('(max-width: 760px)').matches); } catch (e) { return false; } }
  function venueCount(n) {
    var c = n && n.counts, v = c && Number(c.venues);
    return Number.isFinite(v) ? v : null;
  }
  // Branded fallback tile: a category icon on a category-themed dark/gold graphic (never a lone letter).
  var TILE_ICONS = {
    music: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    sports: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5.5a2.5 2.5 0 0 0 2.6 3.6M16 6h2.5a2.5 2.5 0 0 1-2.6 3.6M12 13v4M9 20h6M10 17h4v3h-4z"/>',
    arts: '<path d="M4 5h8v6a4 4 0 0 1-8 0zM12 9h8v6a4 4 0 0 1-8 0"/>',
    comedy: '<circle cx="12" cy="12" r="8.5"/><path d="M8 14.5c1 1.4 2.4 2 4 2s3-.6 4-2M9 10h.01M15 10h.01"/>',
    food: '<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M17 3c-1.7 1-2.5 3-2.5 6v3H17v9"/>',
    event: '<path d="M4 9a2 2 0 0 0 0 4v4h16v-4a2 2 0 0 0 0-4V5H4z"/>',
    dining: '<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M17 3c-1.7 1-2.5 3-2.5 6v3H17v9"/>',
    bars: '<path d="M5 4h14l-7 8zM12 12v8M8 20h8"/>',
    nightlife: '<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z"/>',
    cafes: '<path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3v3M12 3v3"/>',
    other: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>'
  };
  function tileKindFor(p) {
    if (p.kind === 'event') return TILE_ICONS[p.tile_kind] ? p.tile_kind : 'event';
    return TILE_ICONS[p.category] ? p.category : 'other';
  }
  function letterFor(p) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + TILE_ICONS[tileKindFor(p)] + '</svg>';
  }
  function categoryBadgeLabel(p) {
    if (p.kind === 'event') return 'Event';
    return CAT_LABEL[p.category] || 'Venue';
  }

  // ---------- state ----------
  var params = new URLSearchParams(location.search);
  var state = {
    kinds: ['all', 'venue', 'event'].indexOf(params.get('kinds')) >= 0 ? params.get('kinds') : 'all',
    category: params.get('category') || '',
    open: params.get('open') === '1',
    when: ['tonight', 'weekend'].indexOf(params.get('when')) >= 0 ? params.get('when') : '',
    date: /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') || '') ? params.get('date') : '',
    q: (params.get('q') || '').slice(0, 80),
    neighborhood: (params.get('neighborhood') || '').slice(0, 80),
    bbox: /^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/.test(params.get('bbox') || '') ? params.get('bbox') : '',
    focus: /^(venue|event):[A-Za-z0-9-]{1,200}$/.test(params.get('focus') || '') ? params.get('focus') : '',
    sort: ['featured', 'open', 'name'].indexOf(params.get('sort')) >= 0 ? params.get('sort') : 'featured'
  };
  var picks = (params.get('picks') || '').split(',').filter(function (k) { return /^(venue|event):[A-Za-z0-9-]{1,80}$/.test(k); }).slice(0, 12);
  var nearMe = false, programmatic = false, points = [], byKey = {}, highlighted = {}, map = null, L = null, layer = null, boundaryLayer = null, moved = false, pendingMove = false, generation = 0, lastData = null;
  var neighborhoods = [], geoCache = {}, hoverKey = '', openedFocus = '', frameGen = 0, viewGen = 0, viewTimer = null, moveTimer = null, lastResolveKey = '';
  var searchMove = (function () { try { return !!(window.matchMedia && window.matchMedia('(min-width: 761px)').matches); } catch (e) { return false; } })();
  var els = {
    q: $('#slmQ'), qClear: $('#slmQClear'), resetAll: $('#slmResetAll'), sort: $('#slmSort'),
    status: $('#slmStatus'), list: $('#slmList'), count: $('#slmCount'), coverage: $('#slmCoverage'),
    area: $('#slmArea'), areaClear: $('#slmAreaClear'), canvas: $('#slmCanvas'), date: $('#slmDate'), hint: $('#slmHint'),
    sheet: $('#slmPanel'), sheetToggle: $('#slmSheetToggle'), retry: $('#slmRetry'), mapNote: $('#slmMapNote'),
    hood: $('#slmHood'), hoodQ: $('#slmHoodQ'), hoodMenu: $('#slmHoodMenu'), hoodChips: $('#slmHoodChips'),
    viewing: $('#slmViewing'), viewingName: $('#slmViewingName'), viewingGuide: $('#slmViewingGuide'),
    searchMove: $('#slmSearchMove'), preview: $('#slmPreview'), previewBody: $('#slmPreviewBody'), navToggle: $('#slmNavToggle')
  };

  function hasActiveFilters() {
    return !!(state.q || state.category || state.open || state.when || state.date || state.neighborhood || state.bbox || state.kinds !== 'all');
  }
  function isCitywideDefault() {
    return !state.neighborhood && !state.q && !state.category && !state.open && !state.when && !state.date && state.kinds === 'all';
  }

  function syncUrl() {
    var p = new URLSearchParams();
    if (state.kinds !== 'all') p.set('kinds', state.kinds);
    if (state.category) p.set('category', state.category);
    if (state.open) p.set('open', '1');
    if (state.when) p.set('when', state.when);
    if (state.date) p.set('date', state.date);
    if (state.q) p.set('q', state.q);
    if (state.neighborhood) p.set('neighborhood', state.neighborhood);
    if (state.bbox) p.set('bbox', state.bbox);
    if (state.focus) p.set('focus', state.focus);
    if (state.sort && state.sort !== 'featured') p.set('sort', state.sort);
    var qs = p.toString();
    history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : ''));
  }
  function mapReturnValue() { return location.pathname + location.search + location.hash; }
  function rememberMapReturn() {
    var value = mapReturnValue();
    try { sessionStorage.setItem('sl-map-return', value); } catch (e) {}
    return value;
  }
  function withReturn(url) {
    if (!url || String(url).indexOf('/venues/') !== 0) return url || '';
    var base = String(url).split('#')[0].split('?')[0];
    return base + '?return=' + encodeURIComponent(rememberMapReturn());
  }
  function activeNeighborhoodName() {
    var n = neighborhoods.filter(function (x) { return x.slug === state.neighborhood; })[0];
    return n && n.name ? n.name : state.neighborhood;
  }

  function renderControls() {
    $$('[data-slm-kind]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.slmKind === state.kinds)); });
    $$('[data-slm-cat]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.slmCat === state.category)); });
    $$('[data-slm-when]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.slmWhen === state.when)); });
    var open = $('[data-slm-open]'); if (open) open.setAttribute('aria-pressed', String(state.open));
    if (els.date) els.date.value = state.date;
    if (els.q && document.activeElement !== els.q) els.q.value = state.q;
    if (els.qClear) els.qClear.hidden = !(els.q && els.q.value);
    if (els.resetAll) els.resetAll.hidden = !hasActiveFilters();
    if (els.sort) els.sort.value = state.sort || 'featured';
    if (els.areaClear) els.areaClear.hidden = !state.bbox;
    if (els.searchMove) els.searchMove.checked = searchMove;
    var hint = '';
    if (state.category || state.open) hint = 'Showing places only. Clear the filter to see events too.';
    else if (state.when || state.date) hint = 'Showing events only. Clear the date to see places too.';
    updateDateChip();
    if (lastData && lastData.neighborhood_unrecognized && state.neighborhood) hint = (hint ? hint + ' ' : '') + 'No neighborhood matches that name.';
    if (els.hint) els.hint.textContent = hint;
    renderHoods();
  }

  function hoodMatch(n, q) {
    if (!q) return true;
    if (String(n.name || '').toLowerCase().indexOf(q) >= 0 || String(n.slug || '').indexOf(q) >= 0) return true;
    return (n.aliases || []).some(function (a) { return String(a).toLowerCase().indexOf(q) >= 0; });
  }
  function chipNeighborhoods() {
    var ranked = neighborhoods.filter(function (n) { return venueCount(n) > 0; }).sort(function (a, b) {
      return venueCount(b) - venueCount(a) || (a.sort_order || 0) - (b.sort_order || 0) || String(a.name).localeCompare(String(b.name));
    });
    var featured = ranked.filter(function (n) { return n.is_featured; });
    var chips = (featured.length ? featured : ranked).slice(0, 12);
    if (featured.length && featured.length < 8) {
      ranked.forEach(function (n) {
        if (chips.length >= 12 || chips.some(function (c) { return c.slug === n.slug; })) return;
        chips.push(n);
      });
    }
    if (state.neighborhood && !chips.some(function (c) { return c.slug === state.neighborhood; })) {
      var current = neighborhoods.filter(function (n) { return n.slug === state.neighborhood; })[0];
      if (current && venueCount(current) !== 0) chips.unshift(current);
    }
    return chips;
  }
  function renderHoods() {
    if (!els.hoodChips) return;
    var chips = chipNeighborhoods();
    var wasExpanded = els.hoodChips.classList.contains('is-expanded');
    els.hoodChips.innerHTML = '<button type="button" class="slm-chip" data-slm-hood="" aria-pressed="' + (!state.neighborhood) + '">All Boston</button>' + chips.map(function (n) {
      var count = venueCount(n);
      return '<button type="button" class="slm-chip" data-slm-hood="' + esc(n.slug) + '" aria-pressed="' + (state.neighborhood === n.slug) + '">' + esc(n.name) + (count > 0 ? '<span class="slm-chip-count">' + count + '</span>' : '') + '</button>';
    }).join('');
    var more = document.createElement('button');
    more.type = 'button'; more.className = 'slm-chip slm-chip-more'; more.setAttribute('data-slm-hood-more', '');
    more.textContent = 'More neighborhoods'; more.setAttribute('aria-expanded', 'false');
    els.hoodChips.appendChild(more);
    if (wasExpanded) { toggleHoodChips(true); }
    if (els.hoodMenu && !els.hoodMenu.hidden) renderHoodMenu();
  }
  function toggleHoodChips(force) {
    if (!els.hoodChips) return;
    var open = typeof force === 'boolean' ? force : !els.hoodChips.classList.contains('is-expanded');
    els.hoodChips.classList.toggle('is-expanded', open);
    if (!open) { renderHoods(); return; }
    var have = {};
    els.hoodChips.querySelectorAll('[data-slm-hood]').forEach(function (b) { have[b.getAttribute('data-slm-hood')] = true; });
    var anchor = els.hoodChips.querySelector('[data-slm-hood-more]');
    neighborhoods.filter(function (n) { return venueCount(n) > 0 && !have[n.slug]; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }).forEach(function (n) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'slm-chip'; b.setAttribute('data-slm-hood', n.slug); b.setAttribute('aria-pressed', String(state.neighborhood === n.slug));
      b.appendChild(document.createTextNode(n.name));
      var c = document.createElement('span'); c.className = 'slm-chip-count'; c.textContent = String(venueCount(n)); b.appendChild(c);
      els.hoodChips.insertBefore(b, anchor);
    });
    if (anchor) { anchor.textContent = 'Fewer neighborhoods'; anchor.setAttribute('aria-expanded', 'true'); }
  }
  function renderHoodMenu() {
    if (!els.hoodMenu) return;
    var q = (els.hoodQ && els.hoodQ.value || '').trim().toLowerCase();
    var rows = neighborhoods.filter(function (n) { return venueCount(n) > 0 && hoodMatch(n, q); }).slice(0, 12);
    els.hoodMenu.innerHTML = rows.length ? rows.map(function (n) {
      return '<li role="presentation"><button type="button" role="option" data-slm-hood="' + esc(n.slug) + '">' + esc(n.name) + '<span>' + venueCount(n) + '</span></button></li>';
    }).join('') : '<li class="slm-hood-empty">No matching neighborhoods</li>';
  }
  function openHoodMenu() {
    if (!els.hoodMenu) return;
    renderHoodMenu();
    els.hoodMenu.hidden = false;
    if (els.hoodQ) els.hoodQ.setAttribute('aria-expanded', 'true');
  }
  function closeHoodMenu() {
    if (!els.hoodMenu) return;
    els.hoodMenu.hidden = true;
    if (els.hoodQ) els.hoodQ.setAttribute('aria-expanded', 'false');
  }

  function query() {
    var p = new URLSearchParams();
    var kinds = state.kinds === 'all' ? 'venue,event' : state.kinds;
    p.set('kinds', kinds);
    if (state.category) p.set('category', state.category);
    if (state.open) p.set('open_now', '1');
    if (state.when) p.set('when', state.when);
    if (state.date) p.set('date', state.date);
    if (state.q) p.set('q', state.q);
    if (state.neighborhood) p.set('neighborhood', state.neighborhood);
    if (state.bbox) p.set('bbox', state.bbox);
    return '/api/map/points?' + p.toString();
  }

  function loadNeighborhoods() {
    return fetch('/api/neighborhoods', { headers: { Accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      return r.json().catch(function () { return {}; });
    }).then(function (d) {
      neighborhoods = d && Array.isArray(d.neighborhoods) ? d.neighborhoods : [];
      renderHoods();
      if (map) draw();
    }).catch(function () { renderHoods(); });
  }

  function load() {
    var mine = ++generation;
    if (els.status) els.status.textContent = 'Loading map places…';
    if (els.retry) els.retry.hidden = true;
    root.setAttribute('aria-busy', 'true');
    return fetch(query(), { headers: { Accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d && d.error || 'HTTP ' + r.status); return d; });
    }).then(function (d) {
      if (mine !== generation) return;
      lastData = d;
      if (d.neighborhood_resolved && d.neighborhood_resolved.slug && state.neighborhood && state.neighborhood !== d.neighborhood_resolved.slug) {
        state.neighborhood = d.neighborhood_resolved.slug;
        syncUrl();
      }
      if (d.neighborhood_unrecognized) clearBoundary();
      else if (d.neighborhood_resolved && d.neighborhood_resolved.slug && state.neighborhood === d.neighborhood_resolved.slug) {
        if (geoCache[state.neighborhood]) paintFrame(geoCache[state.neighborhood]);
        else applyNeighborhoodFrame(state.neighborhood);
      }
      points = (d.venues || []).concat(d.events || []).filter(function (p) { return Number.isFinite(p.lat) && Number.isFinite(p.lng); });
      byKey = {}; points.forEach(function (p) { byKey[p.kind + ':' + p.id] = p; if (p.slug) byKey['venue:' + p.slug] = p; });
      var c = d.coverage || {};
      var missing = d.events_without_coords || 0;
      if (els.coverage) els.coverage.textContent = c.venues ? (c.venues.with_coords + ' of ' + c.venues.total + ' venues and ' + c.events.with_coords + ' of ' + c.events.total + ' upcoming event listings have a map location.' + (missing ? ' ' + missing + ' matching event' + (missing === 1 ? '' : 's') + ' can’t be pinned yet; find them on the Events page.' : '')) : '';
      if (d.venues_truncated && els.coverage) els.coverage.textContent += ' Showing the top ' + (d.venues || []).length + ' venues for this view; zoom in and choose “Search this area” to see every place there.';
      renderControls();
      draw();
      if (pendingMove && points.length && !searchMove) {
        pendingMove = false;
        moved = true;
        if (els.area) els.area.hidden = false;
      }
      if (state.focus) maybeOpenFocus(true);
      else if (!state.neighborhood && !state.bbox && map && points.length && moved === false) fitAll();
      if (picks.length) { var p0 = picks; picks = []; setTimeout(function () { try { window.dispatchEvent(new CustomEvent('sl-concierge-results', { detail: { venues: p0.filter(function (k) { return k.indexOf('venue:') === 0; }).map(function (k) { return { id: k.slice(6) }; }), events: p0.filter(function (k) { return k.indexOf('event:') === 0; }).map(function (k) { return { id: k.slice(6) }; }) } })); } catch (_) {} }, 0); }
      root.setAttribute('aria-busy', 'false');
    }).catch(function () {
      if (mine !== generation) return;
      root.setAttribute('aria-busy', 'false');
      if (els.status) els.status.textContent = 'Map places couldn’t load. Check your connection and retry.';
      if (els.retry) els.retry.hidden = false;
      points = []; drawList([]);
    });
  }

  function applyNeighborhoodFrame(slug) {
    slug = String(slug || '');
    if (!slug) { clearBoundary(); return Promise.resolve(); }
    if (geoCache[slug]) { paintFrame(geoCache[slug]); return Promise.resolve(geoCache[slug]); }
    var mine = ++frameGen;
    return fetch('/api/neighborhoods/' + encodeURIComponent(slug), { headers: { Accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      return r.json().catch(function () { return {}; });
    }).then(function (d) {
      if (mine !== frameGen || !d || d.found === false || !d.geojson) return;
      var key = d.slug || slug;
      geoCache[key] = d;
      if (state.neighborhood !== slug && state.neighborhood !== key) return;
      paintFrame(d);
    }).catch(function () {});
  }
  function paintFrame(d) {
    if (!d || !d.geojson) return;
    drawBoundary(d.geojson, d.slug);
    if (!map || state.bbox || !d.bbox) return;
    var b = d.bbox;
    var nums = [b.sw_lat, b.sw_lng, b.ne_lat, b.ne_lng].map(Number);
    if (!nums.every(function (n) { return Number.isFinite(n); })) return;
    if (!inBostonRange(nums[0], nums[1]) || !inBostonRange(nums[2], nums[3])) return;
    programmatic = true;
    map.fitBounds([[nums[0], nums[1]], [nums[2], nums[3]]], { padding: [28, 28], maxZoom: 16, animate: false });
  }
  function drawBoundary(geojson, slug) {
    clearBoundary();
    if (!map || !L || !L.geoJSON || !geojson) return;
    boundaryLayer = L.geoJSON(geojson, {
      style: function () { return { color: '#e3bc54', weight: 3, opacity: 1, fillColor: '#e3bc54', fillOpacity: 0.08, className: 'slm-boundary' }; }
    }).addTo(map);
    if (els.canvas) els.canvas.setAttribute('data-neighborhood-boundary', slug || '');
  }
  function clearBoundary() {
    if (boundaryLayer && map && map.removeLayer) { try { map.removeLayer(boundaryLayer); } catch (e) {} }
    boundaryLayer = null;
    if (els.canvas) els.canvas.removeAttribute('data-neighborhood-boundary');
  }
  function selectNeighborhood(slug) {
    slug = String(slug || '');
    state.neighborhood = slug;
    state.bbox = '';
    state.focus = '';
    openedFocus = '';
    moved = false;
    closePreview(true);
    if (els.area) els.area.hidden = true;
    if (!slug) clearBoundary();
    renderControls();
    syncUrl();
    closeHoodMenu();
    return load().then(function () {
      if (slug && state.neighborhood === slug) return applyNeighborhoodFrame(slug);
      if (!slug && map) fitAll();
    });
  }

  // ---------- map ----------
  // Always frame Greater Boston cleanly; never let outlier/corrupt coordinates zoom out to the world.
  function fitAll() {
    if (!map) return;
    moved = false;
    if (els.area) els.area.hidden = true;
    var valid = points.filter(function (p) { return inBostonRange(p.lat, p.lng); });
    if (isCitywideDefault() || !valid.length) {
      programmatic = true;
      map.fitBounds(GREATER_BOSTON_BOUNDS, { padding: [24, 24], maxZoom: 13, animate: false });
      if (typeof map.getZoom === 'function' && map.getZoom() < MIN_CITY_ZOOM) {
        programmatic = true;
        map.setView(BOSTON, 12, { animate: false });
      }
      return;
    }
    var b = L.latLngBounds(valid.map(function (p) { return [p.lat, p.lng]; }));
    programmatic = true;
    map.fitBounds(b.pad(0.08), { padding: [28, 28], maxZoom: 15, animate: false });
    if (typeof map.getZoom === 'function' && map.getZoom() < MIN_CITY_ZOOM) {
      programmatic = true;
      map.fitBounds(GREATER_BOSTON_BOUNDS, { padding: [24, 24], maxZoom: 13, animate: false });
    }
  }
  function pinHtml(p) {
    var color = p.kind === 'event' ? KIND_COLOR.event : (KIND_COLOR[p.category] || KIND_COLOR.other);
    var glyph = p.kind === 'event' ? '★' : '';
    var hot = highlighted[p.kind + ':' + p.id] ? ' slm-pin--picked' : '';
    return '<span class="slm-pin' + hot + '" style="--pin:' + color + '">' + glyph + (p.kind === 'event' && p.slot_count > 1 ? '<b>' + p.slot_count + '</b>' : '') + '</span>';
  }
  function heroGraphicHtml(p, cls) {
    var src = mapImg(p.thumbnail_url);
    var cat = p.kind === 'event' ? 'event' : (p.category || 'other');
    var tile = tileKindFor(p);
    var badge = '<span class="slm-graphic-badge">' + esc(categoryBadgeLabel(p)) + '</span>';
    var fallback = '<span class="' + cls + ' slm-thumb--empty" data-cat="' + esc(cat) + '" data-tile="' + esc(tile) + '" aria-hidden="true">' + letterFor(p) + '</span>';
    return '<div class="' + cls + '-wrap">' + fallback +
      (src ? '<img class="' + cls + '" src="' + esc(src) + '" alt="" loading="lazy" onerror="this.remove()">' : '') +
      badge + '</div>';
  }
  function popupHtml(p) {
    var graphic = heroGraphicHtml(p, 'slm-popup-photo');
    if (p.kind === 'event') {
      var slots = p.slots || [];
      var times = slots.length > 1
        ? '<details class="slm-times"><summary>See times (' + slots.length + ')</summary><ul>' + slots.map(function (s) {
            return '<li>' + (s.id ? '<a href="/events/' + encodeURIComponent(s.id) + '">' + esc(time12(s.start_time) || 'Time not listed') + '</a>' : esc(time12(s.start_time) || 'Time not listed')) + (s.event_url ? ' · <a href="' + esc(s.event_url) + '" target="_blank" rel="noopener sponsored">Tickets</a>' : '') + '</li>';
          }).join('') + '</ul></details>'
        : (p.event_url ? '<a class="slm-ext" href="' + esc(p.event_url) + '" target="_blank" rel="noopener sponsored">Tickets on Ticketmaster</a>' : '');
      return '<article class="slm-card">' + graphic + '<p class="slm-kicker">Event · ' + esc(dateLabel(p.date)) + (p.start_time && slots.length <= 1 ? ' · ' + esc(time12(p.start_time)) : '') + '</p>' +
        '<h3><a href="' + esc(p.url) + '">' + esc(p.title) + '</a></h3><p class="slm-meta">' + esc([p.venue_name, p.venue_neighborhood].filter(Boolean).join(' · ')) + '</p>' + times +
        '<p class="slm-actions"><a href="' + esc(p.url) + '">Event page</a><button type="button" data-sl-concierge="' + esc('Where should I eat or drink before ' + p.title + (p.venue_name ? ' at ' + p.venue_name : '') + '?') + '">Ask Concierge</button></p></article>';
    }
    return '<article class="slm-card">' + graphic +
      '<p class="slm-kicker">' + esc(CAT_LABEL[p.category] || 'Venue') + ' · ' + esc(openLabel(p)) + '</p>' +
      '<h3><a href="' + esc(withReturn(p.url)) + '">' + esc(p.name) + '</a></h3><p class="slm-meta">' + esc([p.cuisine, p.neighborhood].filter(Boolean).join(' · ') || 'Boston') + '</p>' +
      '<p class="slm-actions"><a href="' + esc(withReturn(p.url)) + '">Full details</a>' + saveButton(p) + '<button type="button" data-sl-concierge="' + esc('What pairs well with ' + p.name + ' nearby?') + '">Ask Concierge</button></p></article>';
  }
  function showBubbles() {
    return !!(map && map.getZoom() < CITY_ZOOM && !state.neighborhood && neighborhoods.length);
  }
  function cluster() {
    if (!map) return points.map(function (p) { return { items: [p] }; });
    var z = map.getZoom(), cell = z >= 17 ? 0 : (z >= 15 ? 44 : 60), groups = {}, out = [];
    var bounds = map.getBounds().pad(0.25);
    points.forEach(function (p) {
      if (!bounds.contains([p.lat, p.lng])) return;
      if (!cell) { out.push({ items: [p] }); return; }
      var pt = map.project([p.lat, p.lng], z), key = Math.floor(pt.x / cell) + ':' + Math.floor(pt.y / cell);
      (groups[key] = groups[key] || []).push(p);
    });
    Object.keys(groups).forEach(function (k) { out.push({ items: groups[k] }); });
    return out;
  }
  function addPin(p) {
    var name = p.kind === 'event' ? p.title : p.name;
    var key = p.kind + ':' + p.id;
    var m = L.marker([p.lat, p.lng], { icon: window.SLMapCore.pin(L, { item: p, category: p.kind === 'event' ? 'event' : (window.SLMapCore.categories[p.category] ? p.category : window.SLMapCore.categoryOf(p)), picked: !!highlighted[key], selected: state.focus === key || hoverKey === key, badge: p.kind === 'event' && p.slot_count > 1 ? p.slot_count : '' }), title: name, alt: name, keyboard: true, riseOnHover: true });
    m.__key = key;
    m.on('mouseover', function () { highlightKey(key, true); });
    m.on('mouseout', function () { highlightKey(state.focus || '', false); });
    m.on('click', function () { openPreview(p, false); });
    m.addTo(layer);
  }
  // Neighborhood bubbles overlap at city zoom. Place the busiest first with its full
  // label; a bubble that would cover one already placed tries a few nearby offsets, and
  // otherwise becomes a small count dot (its name stays in the DOM for assistive tech).
  // The busiest bubble always keeps its label, so a dot never hides the top area.
  var DOT = 30;
  function hits(box, placed) {
    for (var i = 0; i < placed.length; i++) {
      var o = placed[i];
      if (box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t) return true;
    }
    return false;
  }
  function placeBubble(ll, placed) {
    var pt = map.latLngToContainerPoint(ll), gap = 3;
    var w = 120, h = 46;
    var offsets = [[0, 0], [0, -(h + gap)], [0, h + gap], [-(w * 0.55), 0], [w * 0.55, 0]];
    for (var i = 0; i < offsets.length; i++) {
      if (!placed.length && i) break;
      var cx = pt.x + offsets[i][0], cy = pt.y + offsets[i][1];
      var box = { l: cx - w / 2 - gap, r: cx + w / 2 + gap, t: cy - h / 2 - gap, b: cy + h / 2 + gap };
      if (!hits(box, placed)) { placed.push(box); return { dx: offsets[i][0], dy: offsets[i][1], dot: false }; }
    }
    var d = { l: pt.x - DOT / 2 - gap, r: pt.x + DOT / 2 + gap, t: pt.y - DOT / 2 - gap, b: pt.y + DOT / 2 + gap };
    if (!hits(d, placed)) { placed.push(d); return { dx: 0, dy: 0, dot: true }; }
    return null;
  }
  function drawBubbles() {
    var bounds = map.getBounds();
    var placed = [];
    neighborhoods.slice().sort(function (a, b) { return venueCount(b) - venueCount(a); }).forEach(function (n) {
      var count = venueCount(n);
      if (!count || !n.center || !Number.isFinite(Number(n.center.lat)) || !Number.isFinite(Number(n.center.lng))) return;
      var ll = [Number(n.center.lat), Number(n.center.lng)];
      if (bounds && bounds.contains && !bounds.contains(ll)) return;
      var spot = typeof map.latLngToContainerPoint === 'function' ? placeBubble(ll, placed) : { dx: 0, dy: 0, dot: false };
      if (!spot) return;
      var icon = spot.dot
        ? L.divIcon({ className: 'slm-bubble-icon slm-bubble-icon--dot', html: '<span class="slm-bubble slm-bubble--dot"><strong class="slm-sr-only">' + esc(n.name) + '</strong><em>' + count + '</em></span>', iconSize: [DOT, DOT], iconAnchor: [DOT / 2, DOT / 2] })
        : L.divIcon({ className: 'slm-bubble-icon', html: '<span class="slm-bubble"><strong>' + esc(n.name) + '</strong><em>' + count + '</em></span>', iconSize: [120, 46], iconAnchor: [60 - spot.dx, 23 - spot.dy] });
      var m = L.marker(ll, { icon: icon, keyboard: true, title: n.name + ', ' + count + ' places', riseOnHover: true });
      m.on('click', function () { selectNeighborhood(n.slug); });
      m.addTo(layer);
    });
  }
  function draw() {
    if (map && layer) {
      layer.clearLayers();
      if (showBubbles()) drawBubbles();
      else cluster().forEach(function (c) {
        if (c.items.length === 1) addPin(c.items[0]);
        else {
          var lat = 0, lng = 0, ev = 0;
          c.items.forEach(function (p) { lat += p.lat; lng += p.lng; if (p.kind === 'event') ev++; });
          var n = c.items.length;
          var cm = L.marker([lat / n, lng / n], { icon: window.SLMapCore.clusterIcon(L, n, { events: ev === n }), title: n + ' places here. Zoom in', keyboard: true });
          cm.on('click keypress', function () {
            var b = L.latLngBounds(c.items.map(function (p) { return [p.lat, p.lng]; }));
            if (map.getZoom() >= 18 || b.getNorthEast().equals(b.getSouthWest())) { programmatic = true; map.setView(b.getCenter(), 19); }
            else { programmatic = true; map.fitBounds(b.pad(0.2), { maxZoom: 19 }); }
          });
          cm.addTo(layer);
        }
      });
    }
    drawList(visiblePoints());
    if (state.focus || hoverKey) highlightKey(hoverKey || state.focus, false);
  }
  function visiblePoints() {
    if (!map) return points;
    var b = map.getBounds();
    return points.filter(function (p) { return b.contains([p.lat, p.lng]); });
  }
  function thumb(p) {
    var src = mapImg(p.thumbnail_url);
    var cat = p.kind === 'event' ? 'event' : (p.category || 'other');
    var tile = tileKindFor(p);
    var color = KIND_COLOR[cat] || KIND_COLOR.other;
    var pip = '<span class="slm-thumb-pip" style="--pin:' + color + '" aria-hidden="true"></span>';
    var empty = '<span class="slm-thumb slm-thumb--empty" data-cat="' + esc(cat) + '" data-tile="' + esc(tile) + '" aria-hidden="true">' + letterFor(p) + '</span>';
    if (!src) return '<span class="slm-thumb-wrap">' + empty + pip + '</span>';
    return '<span class="slm-thumb-wrap">' + empty + '<img class="slm-thumb" src="' + esc(src) + '" alt="" width="64" height="64" loading="lazy" onerror="this.remove()">' + pip + '</span>';
  }
  function sortPoints(list, here, C) {
    if (here) return C.sortByDistance(list, function (p) { return [p.lat, p.lng]; });
    var mode = state.sort || 'featured';
    return list.slice().sort(function (a, b) {
      var ha = highlighted[a.kind + ':' + a.id] ? 0 : 1, hb = highlighted[b.kind + ':' + b.id] ? 0 : 1;
      if (ha !== hb) return ha - hb;
      if (mode === 'name') {
        var na = a.kind === 'event' ? a.title : a.name;
        var nb = b.kind === 'event' ? b.title : b.name;
        return String(na || '').localeCompare(String(nb || ''));
      }
      if (a.kind !== b.kind) return a.kind === 'event' ? -1 : 1;
      if (a.kind === 'event') return (a.date + (a.start_time || '')).localeCompare(b.date + (b.start_time || ''));
      if (mode === 'open') {
        var oa = verifiedOpenStatus(a) === 'open' ? 0 : 1;
        var ob = verifiedOpenStatus(b) === 'open' ? 0 : 1;
        if (oa !== ob) return oa - ob;
        return String(a.name || '').localeCompare(String(b.name || ''));
      }
      return (verifiedOpenStatus(a) === 'open' ? 0 : 1) - (verifiedOpenStatus(b) === 'open' ? 0 : 1) || String(a.name || '').localeCompare(String(b.name || ''));
    });
  }
  function drawList(list) {
    if (!els.list || !els.count) return;
    var v = list.filter(function (p) { return p.kind === 'venue'; }).length, e = list.length - v;
    var where = state.bbox ? ' in this area' : (map ? ' in view' : '');
    els.count.textContent = list.length ? (v ? v + ' venue' + (v === 1 ? '' : 's') : '') + (v && e ? ' · ' : '') + (e ? e + ' event' + (e === 1 ? '' : 's') : '') + where : (state.bbox ? '0 places in this area' : '');
    if (!points.length) {
      els.list.innerHTML = lastData ? '<li class="slm-empty"><p>No places match these filters.</p><button type="button" class="slm-chip" data-slm-reset>Clear filters</button></li>' : '';
      if (els.status) els.status.textContent = lastData ? 'No places match these filters.' : els.status.textContent;
      return;
    }
    if (els.status) els.status.textContent = points.length + ' places on the map.';
    if (!list.length) { els.list.innerHTML = '<li class="slm-empty"><p>Nothing in this part of the map. Zoom out or search this area.</p></li>'; return; }
    var C = window.SLMapCore, here = nearMe && C && C.origin();
    var sorted = sortPoints(list, here, C);
    if (sorted.length > 120) sorted = sorted.slice(0, 120);
    els.list.innerHTML = sorted.map(function (p) {
      var key = p.kind + ':' + p.id;
      var cls = 'slm-item' + (highlighted[key] ? ' slm-item--picked' : '') + (state.focus === key ? ' slm-item--focus' : '') + (hoverKey === key ? ' slm-item--hot' : '');
      if (p.kind === 'event') {
        var evMeta = [dateLabel(p.date), p.slot_count > 1 ? p.slot_count + ' times' : time12(p.start_time), p.venue_name].filter(Boolean).join(' · ');
        var evHood = p.venue_neighborhood ? '<span class="slm-mini-chip">' + esc(p.venue_neighborhood) + '</span>' : '';
        var evDist = here ? '<span class="slm-dist">' + esc(C.formatMi(p._mi)) + '</span>' : '';
        return '<li class="' + cls + '"><button type="button" class="slm-item-main" data-slm-focus="' + esc(key) + '">' + thumb(p) +
          '<span class="slm-item-copy"><strong>' + esc(p.title) + '</strong><small class="slm-item-sub">' + esc(evMeta) + '</small>' +
          (evHood || evDist ? '<span class="slm-item-tags">' + evHood + evDist + '</span>' : '') +
          '</span></button><a class="slm-item-link" href="' + esc(p.url) + '" aria-label="' + esc('Event page for ' + p.title) + '">›</a></li>';
      }
      var status = verifiedOpenStatus(p);
      var subBits = [CAT_LABEL[p.category] || 'Venue', p.cuisine].filter(Boolean).join(' · ');
      var statusPill = status === 'open'
        ? '<span class="slm-status-pill slm-status-pill--open">Open now</span>'
        : (status === 'closed' ? '<span class="slm-status-pill slm-status-pill--closed">Closed now</span>' : '');
      var hood = p.neighborhood ? '<span class="slm-mini-chip">' + esc(p.neighborhood) + '</span>' : '';
      var dist = here ? '<span class="slm-dist">' + esc(C.formatMi(p._mi)) + '</span>' : '';
      return '<li class="' + cls + '"><button type="button" class="slm-item-main" data-slm-focus="' + esc(key) + '">' + thumb(p) +
        '<span class="slm-item-copy"><strong>' + esc(p.name) + '</strong><small class="slm-item-sub">' + esc(subBits) + '</small>' +
        '<span class="slm-item-tags">' + hood + statusPill + dist + '</span></span></button>' +
        '<a class="slm-item-link" href="' + esc(withReturn(p.url)) + '" aria-label="' + esc('Venue page for ' + p.name) + '">›</a></li>';
    }).join('') + (list.length > sorted.length ? '<li class="slm-empty"><p>Showing 120 of ' + list.length + '. Zoom in to see the rest.</p></li>' : '');
  }
  function highlightKey(key, scroll) {
    hoverKey = key || '';
    if (layer && layer.eachLayer) {
      layer.eachLayer(function (m) {
        if (!m._icon) return;
        var on = !!hoverKey && m.__key === hoverKey;
        m._icon.classList.toggle('slm-marker--hot', on);
        var pin = m._icon.querySelector('.slmc-pin');
        if (pin) pin.classList.toggle('slmc-pin--on', on || (!!state.focus && m.__key === state.focus));
      });
    }
    if (!els.list) return;
    $$('.slm-item', els.list).forEach(function (row) {
      var btn = row.querySelector('[data-slm-focus]');
      var id = btn ? btn.getAttribute('data-slm-focus') : '';
      var on = !!hoverKey && id === hoverKey;
      row.classList.toggle('slm-item--hot', on);
      if (on && scroll && btn && btn.scrollIntoView) {
        try { btn.scrollIntoView({ block: 'nearest', behavior: prefersReduced() ? 'auto' : 'smooth' }); } catch (e) {}
      }
    });
  }
  function renderPreview(p) {
    if (!els.previewBody) return;
    var src = mapImg(p.thumbnail_url);
    var cat = p.kind === 'event' ? 'event' : (p.category || 'other');
    var tile = tileKindFor(p);
    var photo = '<div class="slm-preview-photo-wrap"><span class="slm-preview-photo slm-thumb--empty" data-cat="' + esc(cat) + '" data-tile="' + esc(tile) + '" aria-hidden="true">' + letterFor(p) + '</span>' +
      (src ? '<img class="slm-preview-photo" src="' + esc(src) + '" alt="" onerror="this.remove()">' : '') +
      '<span class="slm-graphic-badge">' + esc(categoryBadgeLabel(p)) + '</span></div>';
    var credit = src && p.photo_credit && p.photo_credit.text
      ? '<p class="slm-photo-credit">' + (p.photo_credit.source_url ? '<a href="' + esc(p.photo_credit.source_url) + '" target="_blank" rel="noopener noreferrer">' + esc(p.photo_credit.text) + '</a>' : esc(p.photo_credit.text)) + '</p>'
      : '';
    var title = p.kind === 'event' ? p.title : p.name;
    var status = p.kind === 'venue' ? verifiedOpenStatus(p) : '';
    var kicker = p.kind === 'event'
      ? 'Event · ' + [dateLabel(p.date), p.start_time ? time12(p.start_time) : ''].filter(Boolean).join(' · ')
      : [CAT_LABEL[p.category] || 'Venue', openLabel(p)].join(' · ');
    var place = p.kind === 'event' ? [p.venue_name, p.venue_neighborhood].filter(Boolean).join(' · ') : [p.cuisine, p.neighborhood].filter(Boolean).join(' · ');
    var details = p.kind === 'venue' ? withReturn(p.url) : (p.url || '');
    var planUrl = p.kind === 'event' && p.id && !p.venue_id ? '/plan-with-friends?event_id=' + encodeURIComponent(p.id) : (p.id && (p.kind === 'venue' || p.venue_id) ? '/plan-with-friends?venue_id=' + encodeURIComponent(p.kind === 'venue' ? p.id : p.venue_id) + (p.kind === 'event' && p.id ? '&event_id=' + encodeURIComponent(p.id) : '') : '');
    var directions = Number.isFinite(p.lat) && Number.isFinite(p.lng) ? 'https://www.openstreetmap.org/?mlat=' + encodeURIComponent(p.lat) + '&mlon=' + encodeURIComponent(p.lng) + '#map=17/' + p.lat + '/' + p.lng : '';
    var ask = p.kind === 'event'
      ? 'Where should I eat or drink before ' + p.title + (p.venue_name ? ' at ' + p.venue_name : '') + '?'
      : 'What pairs well with ' + p.name + ' nearby?';
    var times = '';
    if (p.kind === 'event' && p.slots && p.slots.length > 1) {
      times = '<details class="slm-times"><summary>See times (' + p.slots.length + ')</summary><ul>' + p.slots.map(function (s) {
        return '<li>' + (s.id ? '<a href="/events/' + encodeURIComponent(s.id) + '">' + esc(time12(s.start_time) || 'Time not listed') + '</a>' : esc(time12(s.start_time) || 'Time not listed')) + (s.event_url ? ' · <a href="' + esc(s.event_url) + '" target="_blank" rel="noopener sponsored">Tickets</a>' : '') + '</li>';
      }).join('') + '</ul></details>';
    }
    var statusCls = status === 'open' ? ' slm-kicker--open' : (status === 'unknown' ? ' slm-kicker--unverified' : '');
    els.previewBody.innerHTML = photo + credit + '<div class="slm-preview-copy"><p class="slm-kicker' + statusCls + '">' + esc(kicker) + '</p><h2 id="slmPreviewTitle">' + esc(title) + '</h2>' +
      (place ? '<p class="slm-meta">' + esc(place) + '</p>' : '') + times +
      '<p class="slm-actions">' + (details ? '<a class="slm-preview-details" href="' + esc(details) + '">Full details</a>' : '') +
      (p.kind === 'venue' ? saveButton(p) : '') +
      (planUrl ? '<a class="slm-action-pill" data-sl-action="plan" data-sl-venue-id="' + esc(p.kind === 'venue' ? p.id : p.venue_id) + '"' + (p.kind === 'event' ? ' data-sl-event-id="' + esc(p.id) + '"' : '') + ' href="' + esc(planUrl) + '">Plan with friends</a>' : '') +
      (p.kind === 'venue' && p.id ? '<button type="button" class="slm-action-pill" data-sl-action="share" data-sl-venue-id="' + esc(p.id) + '" data-sl-venue-name="' + esc(p.name || '') + '">Share</button>' : '') +
      (directions ? '<a class="slm-action-pill" href="' + esc(directions) + '" target="_blank" rel="noopener">Directions</a>' : '') +
      '<button type="button" data-sl-concierge="' + esc(ask) + '">Ask Concierge</button></p></div>';
  }
  // Saves go through the shared account module (sl-connected-actions.js), the same as every other surface.
  function saveButton(p) {
    if (!p || p.kind !== 'venue' || !p.id) return '';
    var saved = window.SLVenueActions && window.SLVenueActions.isSaved ? window.SLVenueActions.isSaved(p.id) === true : false;
    return '<button type="button" class="slm-save" data-sl-action="save" data-sl-venue-id="' + esc(p.id) + '" data-sl-venue-name="' + esc(p.name || '') + '"' + (p.slug ? ' data-sl-venue-slug="' + esc(p.slug) + '"' : '') + ' aria-pressed="' + saved + '"><span aria-hidden="true">♥</span> <span class="sl-btn-label">' + (saved ? 'Saved' : 'Save') + '</span></button>';
  }
  function openPreview(p, initial) {
    if (!p) { if (initial && els.status) els.status.textContent = 'That place has no map location yet.'; return; }
    state.focus = p.kind + ':' + p.id;
    openedFocus = state.focus;
    syncUrl();
    renderPreview(p);
    if (els.preview) els.preview.hidden = false;
    root.classList.add('slm-preview-open');
    highlightKey(state.focus, !initial);
    if (map) {
      programmatic = true;
      map.setView([p.lat, p.lng], Math.max(map.getZoom(), 16), { animate: !initial && !prefersReduced() });
    }
    if (isMobile()) setSheet(false);
  }
  function maybeOpenFocus(initial) {
    if (!state.focus || state.focus === openedFocus) return;
    var p = byKey[state.focus];
    if (!p) { if (initial && els.status) els.status.textContent = 'That place has no map location yet.'; return; }
    openPreview(p, initial);
  }
  function closePreview(keepFocus) {
    if (els.preview) els.preview.hidden = true;
    root.classList.remove('slm-preview-open');
    if (els.previewBody) els.previewBody.innerHTML = '';
    if (!keepFocus) { state.focus = ''; openedFocus = ''; syncUrl(); }
    highlightKey('', false);
  }
  var ICON_LIST = '<svg class="slm-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>';
  var ICON_MAP = '<svg class="slm-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4.5 3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/></svg>';
  function updateDateChip() {
    var chip = document.getElementById('slmDateChip'), label = document.getElementById('slmDateLabel');
    if (!chip || !label) return;
    var v = state.date, text = 'Pick a date';
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      try { text = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(v + 'T12:00:00Z')); } catch (e) { text = v; }
    }
    label.textContent = text;
    chip.classList.toggle('is-set', !!v);
  }
  // Map and list are two views of the same filters. The toggle is fixed bottom-center on phones,
  // outside every map overlay, and the browser back button returns from the list to the map.
  function setSheet(open, opts) {
    opts = opts || {};
    var was = root.classList.contains('slm-sheet-open');
    var wrap0 = els.canvas && els.canvas.parentNode;
    // List view keeps the map's size frozen off-screen so "in view" results stay the same list.
    if (wrap0 && open && !was) { var r0 = wrap0.getBoundingClientRect(); if (r0.width && r0.height) { wrap0.style.width = r0.width + 'px'; wrap0.style.height = r0.height + 'px'; } }
    if (wrap0 && !open) { wrap0.style.width = ''; wrap0.style.height = ''; }
    root.classList.toggle('slm-sheet-open', open);
    document.body.classList.toggle('slm-list-view', open);
    if (els.sheetToggle) {
      els.sheetToggle.setAttribute('aria-expanded', String(open));
      els.sheetToggle.setAttribute('data-view', open ? 'list' : 'map');
      els.sheetToggle.setAttribute('aria-label', open ? 'Show map' : 'Show list');
      els.sheetToggle.innerHTML = open ? ICON_MAP + '<span>Map</span>' : ICON_LIST + '<span>List</span>';
    }
    var wrap = els.canvas && els.canvas.parentNode;
    if (wrap && was && !open && !prefersReduced()) { wrap.classList.remove('is-returning'); void wrap.offsetWidth; wrap.classList.add('is-returning'); }
    if (open && els.sheet && !opts.keepScroll) els.sheet.scrollTop = 0;
    if (map && !open) { map.invalidateSize(); setTimeout(function () { if (map) map.invalidateSize(); }, 260); }
  }
  function toggleView() {
    var open = !root.classList.contains('slm-sheet-open');
    if (open) {
      setSheet(true);
      try { history.pushState({ slmView: 'list' }, '', location.href); } catch (e) {}
    } else if (history.state && history.state.slmView === 'list') {
      history.back();
    } else setSheet(false);
  }
  window.addEventListener('popstate', function (e) {
    var list = !!(e.state && e.state.slmView === 'list');
    if (list !== root.classList.contains('slm-sheet-open')) setSheet(list);
  });
  function bboxNumbers() {
    var b = map.getBounds();
    return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
  }
  function overlapRatio(a, b) {
    var lat = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
    var lng = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    var inter = lat * lng;
    var areaA = Math.max(0, (a[2] - a[0]) * (a[3] - a[1]));
    var areaB = Math.max(0, (b[2] - b[0]) * (b[3] - b[1]));
    var denom = Math.min(areaA, areaB);
    return denom ? inter / denom : 0;
  }
  function applySearchMove() {
    if (!map || !searchMove) return;
    var box = bboxNumbers();
    if (state.bbox) {
      var prev = state.bbox.split(',').map(Number);
      if (prev.length === 4 && overlapRatio(prev, box) > 0.9) return;
    }
    state.bbox = box.map(function (n) { return Number(n).toFixed(5); }).join(',');
    moved = true;
    if (els.area) els.area.hidden = true;
    syncUrl();
    load();
  }
  function scheduleMoveSearch() {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(applySearchMove, 300);
  }
  function showViewing(n) {
    if (!els.viewing || !els.viewingName) return;
    var name = n && n.name ? n.name : 'this area';
    els.viewingName.textContent = name;
    els.viewing.hidden = false;
    if (els.viewingGuide) {
      if (n && n.slug && n.has_page) {
        els.viewingGuide.hidden = false;
        els.viewingGuide.href = '/neighborhoods/' + encodeURIComponent(n.slug);
        els.viewingGuide.textContent = 'Open ' + n.name + ' guide';
      } else els.viewingGuide.hidden = true;
    }
  }
  function resolveViewing() {
    if (!map || !els.viewing) return;
    var c = map.getCenter();
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return;
    var key = c.lat.toFixed(4) + ',' + c.lng.toFixed(4);
    if (key === lastResolveKey) return;
    lastResolveKey = key;
    var mine = ++viewGen;
    fetch('/api/neighborhoods/resolve?lat=' + encodeURIComponent(c.lat) + '&lng=' + encodeURIComponent(c.lng), { headers: { Accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      return r.json().catch(function () { return {}; });
    }).then(function (d) {
      if (mine !== viewGen) return;
      showViewing(d && d.neighborhood);
    }).catch(function () { if (mine === viewGen) lastResolveKey = ''; });
  }
  function scheduleViewing() {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(resolveViewing, 300);
  }

  function boot() {
    var loader = window.SLLeaflet ? (window.SLMapCore ? window.SLLeaflet.load() : window.SLLeaflet.core()) : Promise.reject(new Error('no loader'));
    loader.then(function (lib) {
      L = lib;
      map = L.map(els.canvas, {
        center: BOSTON,
        zoom: CITY_ZOOM,
        minZoom: 10,
        maxZoom: 19,
        maxBounds: MAX_MAP_BOUNDS,
        maxBoundsViscosity: 0.85,
        zoomControl: false,
        attributionControl: true,
        keyboard: true,
        tap: true
      });
      // Zoom buttons join the right-hand control column; touch screens pinch instead.
      var coarse = false; try { coarse = window.matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) {}
      if (!coarse && L.control && L.control.zoom) L.control.zoom({ position: 'topright' }).addTo(map);
      window.SLMapCore.decorate(L, map, { label: 'Interactive map of Boston venues and events' });
      layer = L.layerGroup().addTo(map);
      if (state.bbox) { var n = state.bbox.split(',').map(Number); programmatic = true; map.fitBounds([[n[0], n[1]], [n[2], n[3]]]); moved = true; }
      // A drag is always the user moving the map. Layout resizes (for
      // example the phone list panel growing back after a venue preview closes)
      // mark the map programmatic for a short window, and that window can still
      // be open when the user's own move finishes, which used to swallow the pan.
      var userGesture = false, gestureActive = false;
      map.on('dragstart', function () { userGesture = true; gestureActive = true; });
      map.on('dragend', function () { gestureActive = false; });
      map.on('moveend', function () {
        draw();
        var dragged = userGesture && !gestureActive;
        if (dragged) userGesture = false;
        var prog = !dragged && (programmatic || map.__slmcProgrammatic);
        if (!gestureActive) programmatic = false;
        if (!prog) {
          // A pan can finish before the first points response. Remember it so
          // "Search this area" still appears once those places arrive.
          if (points.length) {
            moved = true;
            pendingMove = false;
            if (els.area) els.area.hidden = !!searchMove;
          } else pendingMove = true;
        }
        if (!prog && searchMove) scheduleMoveSearch();
        scheduleViewing();
      });
      if (els.mapNote) els.mapNote.hidden = true;
      draw();
      if (lastData) {
        if (state.focus) maybeOpenFocus(true);
        else if (!state.bbox && !state.neighborhood) fitAll();
        else if (state.neighborhood && geoCache[state.neighborhood]) paintFrame(geoCache[state.neighborhood]);
      }
      scheduleViewing();
    }).catch(function () {
      if (els.mapNote) {
        els.mapNote.hidden = false;
        els.mapNote.textContent = 'The map couldn’t load, so places are listed instead. Every venue and event link still works.';
      }
      setSheet(true);
    });
  }

  // ---------- events ----------
  var qTimer = null;
  if (els.q) els.q.addEventListener('input', function () {
    if (els.qClear) els.qClear.hidden = !els.q.value;
    clearTimeout(qTimer);
    qTimer = setTimeout(function () { state.q = els.q.value.trim().slice(0, 80); state.focus = ''; openedFocus = ''; syncUrl(); load(); }, 300);
  });
  if (els.q && els.q.form) els.q.form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(qTimer); state.q = els.q.value.trim().slice(0, 80); syncUrl(); load(); });
  if (els.qClear) els.qClear.addEventListener('click', function () {
    if (els.q) { els.q.value = ''; els.q.focus(); }
    els.qClear.hidden = true;
    clearTimeout(qTimer);
    state.q = ''; state.focus = ''; openedFocus = '';
    renderControls(); syncUrl(); load();
  });
  if (els.sort) els.sort.addEventListener('change', function () {
    state.sort = ['featured', 'open', 'name'].indexOf(els.sort.value) >= 0 ? els.sort.value : 'featured';
    syncUrl();
    drawList(visiblePoints());
  });
  if (els.hoodQ) {
    els.hoodQ.addEventListener('input', openHoodMenu);
    els.hoodQ.addEventListener('focus', openHoodMenu);
    els.hoodQ.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeHoodMenu(); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var first = els.hoodMenu && els.hoodMenu.querySelector('[data-slm-hood]');
      if (first) selectNeighborhood(first.getAttribute('data-slm-hood') || '');
    });
  }
  if (els.searchMove) els.searchMove.addEventListener('change', function () {
    searchMove = !!els.searchMove.checked;
    if (searchMove && els.area) els.area.hidden = true;
    else if (moved && els.area) els.area.hidden = false;
  });
  if (els.navToggle) els.navToggle.addEventListener('click', function () {
    var open = document.body.classList.toggle('slm-nav-open');
    els.navToggle.setAttribute('aria-expanded', String(open));
  });
  if (els.list) {
    els.list.addEventListener('mouseover', function (e) {
      var btn = e.target.closest('[data-slm-focus]');
      if (btn) highlightKey(btn.getAttribute('data-slm-focus'), false);
    });
    els.list.addEventListener('mouseout', function (e) {
      var btn = e.target.closest('[data-slm-focus]');
      if (!btn) return;
      var next = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-slm-focus]') : null;
      if (!next) highlightKey(state.focus || '', false);
    });
    els.list.addEventListener('focusin', function (e) {
      var btn = e.target.closest('[data-slm-focus]');
      if (btn) highlightKey(btn.getAttribute('data-slm-focus'), true);
    });
  }
  root.addEventListener('click', function (e) {
    var link = e.target.closest('a[href^="/venues/"]');
    if (link && root.contains(link)) {
      var base = link.getAttribute('href').split('?')[0].split('#')[0];
      link.setAttribute('href', base + '?return=' + encodeURIComponent(rememberMapReturn()));
    }
    var t = e.target.closest('[data-slm-kind],[data-slm-cat],[data-slm-when],[data-slm-open],[data-slm-focus],[data-slm-reset],[data-slm-hood],#slmArea,#slmAreaClear,#slmRetry,#slmSheetToggle,#slmFit,#slmAskArea,#slmPreviewClose,[data-slm-hood-more]');
    if (!t || !root.contains(t)) return;
    if (t.dataset.slmKind) { state.kinds = t.dataset.slmKind; if (state.kinds === 'event') { state.category = ''; state.open = false; } if (state.kinds === 'venue') { state.when = ''; state.date = ''; } }
    else if (t.hasAttribute('data-slm-cat')) { state.category = state.category === t.dataset.slmCat ? '' : t.dataset.slmCat; if (state.category) { state.when = ''; state.date = ''; if (state.kinds === 'event') state.kinds = 'all'; } }
    else if (t.hasAttribute('data-slm-open')) { state.open = !state.open; if (state.open) { state.when = ''; state.date = ''; if (state.kinds === 'event') state.kinds = 'all'; } }
    else if (t.dataset.slmWhen) { state.when = state.when === t.dataset.slmWhen ? '' : t.dataset.slmWhen; state.date = ''; if (state.when) { state.category = ''; state.open = false; if (state.kinds === 'venue') state.kinds = 'all'; } }
    else if (t.dataset.slmFocus) { var item = byKey[t.dataset.slmFocus]; if (item) openPreview(item, false); return; }
    else if (t.hasAttribute('data-slm-hood')) { selectNeighborhood(t.getAttribute('data-slm-hood') || ''); return; }
    else if (t.hasAttribute('data-slm-hood-more')) { toggleHoodChips(); var mb = els.hoodChips && els.hoodChips.querySelector('[data-slm-hood-more]'); if (mb) mb.focus(); return; }
    else if (t.hasAttribute('data-slm-reset')) { state = { kinds: 'all', category: '', open: false, when: '', date: '', q: '', neighborhood: '', bbox: '', focus: '', sort: 'featured' }; openedFocus = ''; clearBoundary(); closePreview(true); moved = false; }
    else if (t.id === 'slmArea') { if (!map) return; var box = bboxNumbers(); state.bbox = box.map(function (n) { return Number(n).toFixed(5); }).join(','); if (els.area) els.area.hidden = true; moved = true; }
    else if (t.id === 'slmAreaClear') { state.bbox = ''; moved = false; }
    else if (t.id === 'slmRetry') { load(); return; }
    else if (t.id === 'slmFit') { state.bbox = ''; state.neighborhood = ''; openedFocus = ''; clearBoundary(); closePreview(true); moved = false; fitAll(); renderControls(); syncUrl(); load(); return; }
    else if (t.id === 'slmSheetToggle') { toggleView(); return; }
    else if (t.id === 'slmPreviewClose') { closePreview(false); return; }
    else if (t.id === 'slmAskArea') {
      var area = activeNeighborhoodName();
      window.dispatchEvent(new CustomEvent('sl-concierge-draft', { detail: { prompt: area ? 'What should I do in ' + area + ' tonight?' : 'What’s good around this part of the map tonight?' } }));
      return;
    }
    state.focus = '';
    openedFocus = '';
    renderControls(); syncUrl(); load();
  }, true);
  document.addEventListener('click', function (e) {
    if (els.hood && !els.hood.contains(e.target)) closeHoodMenu();
  });
  if (els.date) els.date.addEventListener('change', function () {
    state.date = /^\d{4}-\d{2}-\d{2}$/.test(els.date.value) ? els.date.value : '';
    if (state.date) { state.when = ''; state.category = ''; state.open = false; if (state.kinds === 'venue') state.kinds = 'all'; }
    state.focus = ''; openedFocus = ''; renderControls(); syncUrl(); load();
  });
  window.addEventListener('sl-concierge-results', function (e) {
    var d = e.detail || {}; highlighted = {};
    (d.venues || []).forEach(function (v) { if (v && v.id) highlighted['venue:' + v.id] = true; });
    (d.events || []).forEach(function (v) { if (v && v.id) highlighted['event:' + v.id] = true; });
    var keys = Object.keys(highlighted).filter(function (k) { return byKey[k] && inBostonRange(byKey[k].lat, byKey[k].lng); });
    draw();
    if (map && keys.length) { programmatic = true; map.fitBounds(L.latLngBounds(keys.map(function (k) { return [byKey[k].lat, byKey[k].lng]; })).pad(0.3), { maxZoom: 16 }); }
    if (els.status) els.status.textContent = keys.length ? 'Showing ' + keys.length + ' Concierge pick' + (keys.length === 1 ? '' : 's') + ' on the map.' : els.status.textContent;
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (els.preview && !els.preview.hidden) { closePreview(false); return; }
    if (els.hoodMenu && !els.hoodMenu.hidden) { closeHoodMenu(); return; }
    if (document.body.classList.contains('slm-nav-open') && els.navToggle) { document.body.classList.remove('slm-nav-open'); els.navToggle.setAttribute('aria-expanded', 'false'); return; }
    if (map && map.closePopup) map.closePopup();
  });
  window.addEventListener('sl-map-located', function () { nearMe = true; if (map) draw(); });
  window.SLMapExplorer = {
    GREATER_BOSTON_BOUNDS: GREATER_BOSTON_BOUNDS,
    inBostonRange: inBostonRange,
    verifiedOpenStatus: verifiedOpenStatus,
    fitAll: fitAll,
    popupHtml: popupHtml,
    state: function () { return JSON.parse(JSON.stringify(state)); },
    points: function () { return points.slice(); },
    focus: function (k) { var p = byKey[k]; if (p) openPreview(p, false); },
    reload: load,
    selectNeighborhood: selectNeighborhood,
    map: function () { return map; }
  };

  renderControls(); syncUrl(); boot(); load(); loadNeighborhoods();
})();
