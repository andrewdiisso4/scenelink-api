/* SceneLink interactive map: every plottable venue and upcoming event.
   Data: GET /api/map/points (stored venue coordinates or the event provider's own
   venue location; nothing is geocoded or invented client-side). Clustering is a
   small pixel-grid clusterer so the page has no extra map plugin dependency. */
(function () {
  'use strict';
  if (window.__SL_MAP_EXPLORER__) return;
  window.__SL_MAP_EXPLORER__ = true;
  var root = document.getElementById('slMapApp');
  if (!root) return;
  var BOSTON = [42.3555, -71.0655];
  var CAT_LABEL = { dining: 'Dining', cafes: 'Cafés', bars: 'Bars', nightlife: 'Nightlife', other: 'Venue' };
  var KIND_COLOR = { dining: '#ff8a65', cafes: '#c8a27a', bars: '#d4af37', nightlife: '#e040fb', other: '#9aa0a6', event: '#7c6cff' };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  // No Google Places photos on our own maps (they stay on venue pages with attribution).
  function mapImg(u) { if (window.SLMapCore && window.SLMapCore.mapImage) return window.SLMapCore.mapImage(u); return u && !/api\/photo(?:[?\/]|$)|googleapis\.com|googleusercontent\.com/i.test(String(u)) ? u : ''; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function time12(t) {
    var m = /^(\d{2}):(\d{2})/.exec(t || ''); if (!m) return '';
    var h = +m[1], ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + m[2] + ' ' + ap;
  }
  function dateLabel(d) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return '';
    var dt = new Date(d + 'T12:00:00');
    return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function openLabel(s) { return s === 'open' ? 'Open now' : s === 'closed' ? 'Closed now' : 'Hours not confirmed'; }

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
    focus: /^(venue|event):[A-Za-z0-9-]{1,200}$/.test(params.get('focus') || '') ? params.get('focus') : ''
  };
  // Concierge hand-off: /map?picks=venue:<id>,event:<id> highlights those picks once after the first load.
  var picks = (params.get('picks') || '').split(',').filter(function (k) { return /^(venue|event):[A-Za-z0-9-]{1,80}$/.test(k); }).slice(0, 12);
  var nearMe = false, programmatic = false, points = [], byKey = {}, highlighted = {}, map = null, L = null, layer = null, moved = false, generation = 0, lastData = null;
  var els = {
    q: $('#slmQ'), status: $('#slmStatus'), list: $('#slmList'), count: $('#slmCount'), coverage: $('#slmCoverage'),
    area: $('#slmArea'), areaClear: $('#slmAreaClear'), canvas: $('#slmCanvas'), date: $('#slmDate'), hint: $('#slmHint'),
    sheet: $('#slmPanel'), sheetToggle: $('#slmSheetToggle'), retry: $('#slmRetry'), mapNote: $('#slmMapNote')
  };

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
    var qs = p.toString();
    history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : ''));
  }

  function renderControls() {
    $$('[data-slm-kind]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.slmKind === state.kinds)); });
    $$('[data-slm-cat]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.slmCat === state.category)); });
    $$('[data-slm-when]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.slmWhen === state.when)); });
    var open = $('[data-slm-open]'); if (open) open.setAttribute('aria-pressed', String(state.open));
    if (els.date) els.date.value = state.date;
    if (els.q && document.activeElement !== els.q) els.q.value = state.q;
    els.areaClear.hidden = !state.bbox;
    var hint = '';
    if (state.category || state.open) hint = 'Category and Open now filter venues, so events are hidden.';
    else if (state.when || state.date) hint = 'Tonight, weekend and date filter events, so venues are hidden.';
    if (state.neighborhood) hint = (hint ? hint + ' ' : '') + 'Neighborhood: ' + state.neighborhood + '.';
    els.hint.textContent = hint;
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

  function load() {
    var mine = ++generation;
    els.status.textContent = 'Loading map places…';
    els.retry.hidden = true;
    root.setAttribute('aria-busy', 'true');
    return fetch(query(), { headers: { Accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d && d.error || 'HTTP ' + r.status); return d; });
    }).then(function (d) {
      if (mine !== generation) return;
      lastData = d;
      points = (d.venues || []).concat(d.events || []).filter(function (p) { return Number.isFinite(p.lat) && Number.isFinite(p.lng); });
      byKey = {}; points.forEach(function (p) { byKey[p.kind + ':' + p.id] = p; if (p.slug) byKey['venue:' + p.slug] = p; });
      var c = d.coverage || {};
      var missing = d.events_without_coords || 0;
      els.coverage.textContent = c.venues ? (c.venues.with_coords + ' of ' + c.venues.total + ' venues and ' + c.events.with_coords + ' of ' + c.events.total + ' upcoming event listings have a map location.' + (missing ? ' ' + missing + ' matching event' + (missing === 1 ? '' : 's') + ' can’t be pinned yet; find them on the Events page.' : '')) : '';
      if (d.venues_truncated) els.coverage.textContent += ' Showing the top ' + (d.venues || []).length + ' venues for this view; zoom in and choose “Search this area” to see every place there.';
      draw();
      if (state.focus) focusKey(state.focus, true);
      else if (!state.bbox && map && points.length && moved === false) fitAll();
      if (picks.length) { var p0 = picks; picks = []; setTimeout(function () { try { window.dispatchEvent(new CustomEvent('sl-concierge-results', { detail: { venues: p0.filter(function (k) { return k.indexOf('venue:') === 0; }).map(function (k) { return { id: k.slice(6) }; }), events: p0.filter(function (k) { return k.indexOf('event:') === 0; }).map(function (k) { return { id: k.slice(6) }; }) } })); } catch (_) {} }, 0); }
      root.setAttribute('aria-busy', 'false');
    }).catch(function () {
      if (mine !== generation) return;
      root.setAttribute('aria-busy', 'false');
      els.status.textContent = 'Map places couldn’t load. Check your connection and retry.';
      els.retry.hidden = false;
      points = []; drawList([]);
    });
  }

  // ---------- map ----------
  function fitAll() {
    if (!map || !points.length) return;
    var b = L.latLngBounds(points.map(function (p) { return [p.lat, p.lng]; }));
    programmatic = true;
    map.fitBounds(b.pad(0.05), { maxZoom: 15, animate: false });
    moved = false; els.area.hidden = true;
  }
  function pinHtml(p) {
    var color = p.kind === 'event' ? KIND_COLOR.event : (KIND_COLOR[p.category] || KIND_COLOR.other);
    var glyph = p.kind === 'event' ? '★' : '';
    var hot = highlighted[p.kind + ':' + p.id] ? ' slm-pin--picked' : '';
    return '<span class="slm-pin' + hot + '" style="--pin:' + color + '">' + glyph + (p.kind === 'event' && p.slot_count > 1 ? '<b>' + p.slot_count + '</b>' : '') + '</span>';
  }
  function popupHtml(p) {
    if (p.kind === 'event') {
      var slots = p.slots || [];
      var times = slots.length > 1
        ? '<details class="slm-times"><summary>See times (' + slots.length + ')</summary><ul>' + slots.map(function (s) {
            return '<li>' + esc(time12(s.start_time) || 'Time not listed') + (s.event_url ? ' · <a href="' + esc(s.event_url) + '" target="_blank" rel="noopener sponsored">Tickets</a>' : '') + '</li>';
          }).join('') + '</ul></details>'
        : (p.event_url ? '<a class="slm-ext" href="' + esc(p.event_url) + '" target="_blank" rel="noopener sponsored">Tickets on Ticketmaster</a>' : '');
      return '<article class="slm-card"><p class="slm-kicker">Event · ' + esc(dateLabel(p.date)) + (p.start_time && slots.length <= 1 ? ' · ' + esc(time12(p.start_time)) : '') + '</p>' +
        '<h3><a href="' + esc(p.url) + '">' + esc(p.title) + '</a></h3><p class="slm-meta">' + esc([p.venue_name, p.venue_neighborhood].filter(Boolean).join(' · ')) + '</p>' + times +
        '<p class="slm-actions"><a href="' + esc(p.url) + '">Event page</a><button type="button" data-sl-concierge="' + esc('Where should I eat or drink before ' + p.title + (p.venue_name ? ' at ' + p.venue_name : '') + '?') + '">Ask Concierge</button></p></article>';
    }
    return '<article class="slm-card">' + (mapImg(p.thumbnail_url) ? '<img src="' + esc(mapImg(p.thumbnail_url)) + '" alt="" loading="lazy" onerror="this.remove()">' : '') +
      '<p class="slm-kicker">' + esc(CAT_LABEL[p.category] || 'Venue') + ' · ' + esc(openLabel(p.open_now_status)) + '</p>' +
      '<h3><a href="' + esc(p.url) + '">' + esc(p.name) + '</a></h3><p class="slm-meta">' + (p.rating ? '<b class="slm-rate">★ ' + p.rating.toFixed(1) + '</b> · ' : '') + esc([p.cuisine, p.neighborhood].filter(Boolean).join(' · ') || 'Boston') + '</p>' +
      '<p class="slm-actions"><a href="' + esc(p.url) + '">Venue page</a><button type="button" data-sl-concierge="' + esc('What pairs well with ' + p.name + ' nearby?') + '">Ask Concierge</button></p></article>';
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
  function draw() {
    if (map && layer) {
      layer.clearLayers();
      cluster().forEach(function (c) {
        if (c.items.length === 1) {
          var p = c.items[0];
          var name = p.kind === 'event' ? p.title : p.name;
          var m = L.marker([p.lat, p.lng], { icon: window.SLMapCore.pin(L, { item: p, category: p.kind === 'event' ? 'event' : (window.SLMapCore.categories[p.category] ? p.category : window.SLMapCore.categoryOf(p)), picked: !!highlighted[p.kind + ':' + p.id], badge: p.kind === 'event' && p.slot_count > 1 ? p.slot_count : '' }), title: name, alt: name, keyboard: true, riseOnHover: true });
          m.bindPopup(popupHtml(p), { maxWidth: 300, minWidth: 220, autoPanPadding: [24, 80] });
          window.SLMapCore.previewOnHover(m);
          m.__key = p.kind + ':' + p.id;
          m.addTo(layer);
        } else {
          var lat = 0, lng = 0, ev = 0;
          c.items.forEach(function (p) { lat += p.lat; lng += p.lng; if (p.kind === 'event') ev++; });
          var n = c.items.length, size = n < 10 ? 34 : n < 100 ? 40 : 48;
          var cm = L.marker([lat / n, lng / n], { icon: window.SLMapCore.clusterIcon(L, n, { events: ev === n }), title: n + ' places here. Zoom in', keyboard: true });
          cm.on('click keypress', function () {
            var b = L.latLngBounds(c.items.map(function (p) { return [p.lat, p.lng]; }));
            if (map.getZoom() >= 18 || b.getNorthEast().equals(b.getSouthWest())) { map.setView(b.getCenter(), 19); }
            else map.fitBounds(b.pad(0.2), { maxZoom: 19 });
          });
          cm.addTo(layer);
        }
      });
    }
    drawList(visiblePoints());
  }
  function visiblePoints() {
    if (!map) return points;
    var b = map.getBounds();
    return points.filter(function (p) { return b.contains([p.lat, p.lng]); });
  }
  function drawList(list) {
    var v = list.filter(function (p) { return p.kind === 'venue'; }).length, e = list.length - v;
    els.count.textContent = list.length ? (v ? v + ' venue' + (v === 1 ? '' : 's') : '') + (v && e ? ' · ' : '') + (e ? e + ' event' + (e === 1 ? '' : 's') : '') + (map ? ' in view' : '') : '';
    if (!points.length) {
      els.list.innerHTML = lastData ? '<li class="slm-empty"><p>No places match these filters.</p><button type="button" data-slm-reset>Clear filters</button></li>' : '';
      els.status.textContent = lastData ? 'No places match these filters.' : els.status.textContent;
      return;
    }
    els.status.textContent = points.length + ' places on the map.';
    if (!list.length) { els.list.innerHTML = '<li class="slm-empty"><p>Nothing in this part of the map. Zoom out or search this area.</p></li>'; return; }
    var C = window.SLMapCore, here = nearMe && C && C.origin();
    var sorted = here ? C.sortByDistance(list, function (p) { return [p.lat, p.lng]; }) : list.slice().sort(function (a, b) {
      var ha = highlighted[a.kind + ':' + a.id] ? 0 : 1, hb = highlighted[b.kind + ':' + b.id] ? 0 : 1;
      if (ha !== hb) return ha - hb;
      if (a.kind !== b.kind) return a.kind === 'event' ? -1 : 1;
      if (a.kind === 'event') return (a.date + (a.start_time || '')).localeCompare(b.date + (b.start_time || ''));
      return (a.open_now_status === 'open' ? 0 : 1) - (b.open_now_status === 'open' ? 0 : 1) || String(a.name).localeCompare(String(b.name));
    });
    if (sorted.length > 120) sorted = sorted.slice(0, 120);
    els.list.innerHTML = sorted.map(function (p) {
      var key = p.kind + ':' + p.id, picked = highlighted[key] ? ' slm-item--picked' : '';
      if (p.kind === 'event') {
        return '<li class="slm-item' + picked + '"><button type="button" class="slm-item-main" data-slm-focus="' + esc(key) + '"><span class="slm-dot" style="--pin:' + KIND_COLOR.event + '"></span><span><strong>' + esc(p.title) + '</strong><small>' + esc([dateLabel(p.date), p.slot_count > 1 ? p.slot_count + ' times' : time12(p.start_time), p.venue_name, here ? C.formatMi(p._mi) : ''].filter(Boolean).join(' · ')) + '</small></span></button><a class="slm-item-link" href="' + esc(p.url) + '" aria-label="' + esc('Event page for ' + p.title) + '">›</a></li>';
      }
      return '<li class="slm-item' + picked + '"><button type="button" class="slm-item-main" data-slm-focus="' + esc(key) + '"><span class="slm-dot" style="--pin:' + (KIND_COLOR[p.category] || KIND_COLOR.other) + '"></span><span><strong>' + esc(p.name) + '</strong><small>' + esc([CAT_LABEL[p.category], p.neighborhood, p.open_now_status === 'open' ? 'Open now' : '', here ? C.formatMi(p._mi) : ''].filter(Boolean).join(' · ')) + '</small></span></button><a class="slm-item-link" href="' + esc(p.url) + '" aria-label="' + esc('Venue page for ' + p.name) + '">›</a></li>';
    }).join('') + (list.length > sorted.length ? '<li class="slm-empty"><p>Showing 120 of ' + list.length + '. Zoom in to see the rest.</p></li>' : '');
  }
  function focusKey(key, initial) {
    var p = byKey[key];
    if (!p) { if (initial) els.status.textContent = 'That place has no map location yet.'; return; }
    if (!map) return;
    programmatic = true;
    map.setView([p.lat, p.lng], Math.max(map.getZoom(), 17), { animate: !initial });
    setTimeout(function () {
      layer.eachLayer(function (m) { if (m.__key === p.kind + ':' + p.id) m.openPopup(); });
    }, initial ? 50 : 350);
    if (window.matchMedia('(max-width: 760px)').matches) setSheet(false);
  }
  function setSheet(open) {
    root.classList.toggle('slm-sheet-open', open);
    els.sheetToggle.setAttribute('aria-expanded', String(open));
    els.sheetToggle.textContent = open ? 'Show map' : 'Show list';
    if (map) setTimeout(function () { map.invalidateSize(); }, 220);
  }

  function boot() {
    var loader = window.SLLeaflet ? (window.SLMapCore ? window.SLLeaflet.load() : window.SLLeaflet.core()) : Promise.reject(new Error('no loader'));
    loader.then(function (lib) {
      L = lib;
      map = L.map(els.canvas, { center: BOSTON, zoom: 13, zoomControl: true, attributionControl: true, keyboard: true, tap: true });
      window.SLMapCore.decorate(L, map, { label: 'Interactive map of Boston venues and events' });
      layer = L.layerGroup().addTo(map);
      if (state.bbox) { var n = state.bbox.split(',').map(Number); programmatic = true; map.fitBounds([[n[0], n[1]], [n[2], n[3]]]); moved = true; }
      map.on('moveend', function () { draw(); if (!programmatic && !map.__slmcProgrammatic && points.length) { moved = true; els.area.hidden = false; } programmatic = false; });
      els.mapNote.hidden = true;
      draw();
      if (lastData) { if (state.focus) focusKey(state.focus, true); else if (!state.bbox) fitAll(); }
    }).catch(function () {
      els.mapNote.hidden = false;
      els.mapNote.textContent = 'The map couldn’t load, so places are listed instead. Every venue and event link still works.';
      setSheet(true);
    });
  }

  // ---------- events ----------
  var qTimer = null;
  els.q.addEventListener('input', function () {
    clearTimeout(qTimer);
    qTimer = setTimeout(function () { state.q = els.q.value.trim().slice(0, 80); state.focus = ''; syncUrl(); load(); }, 300);
  });
  els.q.form && els.q.form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(qTimer); state.q = els.q.value.trim().slice(0, 80); syncUrl(); load(); });
  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-slm-kind],[data-slm-cat],[data-slm-when],[data-slm-open],[data-slm-focus],[data-slm-reset],#slmArea,#slmAreaClear,#slmRetry,#slmSheetToggle,#slmFit,#slmAskArea');
    if (!t) return;
    if (t.dataset.slmKind) { state.kinds = t.dataset.slmKind; if (state.kinds === 'event') { state.category = ''; state.open = false; } if (state.kinds === 'venue') { state.when = ''; state.date = ''; } }
    else if (t.hasAttribute('data-slm-cat')) { state.category = state.category === t.dataset.slmCat ? '' : t.dataset.slmCat; if (state.category) { state.when = ''; state.date = ''; if (state.kinds === 'event') state.kinds = 'all'; } }
    else if (t.hasAttribute('data-slm-open')) { state.open = !state.open; if (state.open) { state.when = ''; state.date = ''; if (state.kinds === 'event') state.kinds = 'all'; } }
    else if (t.dataset.slmWhen) { state.when = state.when === t.dataset.slmWhen ? '' : t.dataset.slmWhen; state.date = ''; if (state.when) { state.category = ''; state.open = false; if (state.kinds === 'venue') state.kinds = 'all'; } }
    else if (t.dataset.slmFocus) { state.focus = t.dataset.slmFocus; syncUrl(); focusKey(t.dataset.slmFocus, false); return; }
    else if (t.hasAttribute('data-slm-reset')) { state = { kinds: 'all', category: '', open: false, when: '', date: '', q: '', neighborhood: '', bbox: '', focus: '' }; }
    else if (t.id === 'slmArea') { if (!map) return; var b = map.getBounds(); state.bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(function (n) { return n.toFixed(5); }).join(','); els.area.hidden = true; moved = true; }
    else if (t.id === 'slmAreaClear') { state.bbox = ''; moved = false; }
    else if (t.id === 'slmRetry') { load(); return; }
    else if (t.id === 'slmFit') { fitAll(); return; }
    else if (t.id === 'slmSheetToggle') { setSheet(!root.classList.contains('slm-sheet-open')); return; }
    else if (t.id === 'slmAskArea') {
      var c = map ? map.getCenter() : null;
      var area = state.neighborhood || '';
      window.dispatchEvent(new CustomEvent('sl-concierge-draft', { detail: { prompt: area ? 'What should I do in ' + area + ' tonight?' : 'What’s good around this part of the map tonight?' } }));
      return;
    }
    state.focus = '';
    renderControls(); syncUrl(); load();
  });
  if (els.date) els.date.addEventListener('change', function () {
    state.date = /^\d{4}-\d{2}-\d{2}$/.test(els.date.value) ? els.date.value : '';
    if (state.date) { state.when = ''; state.category = ''; state.open = false; if (state.kinds === 'venue') state.kinds = 'all'; }
    state.focus = ''; renderControls(); syncUrl(); load();
  });
  // Concierge answers can be shown on the map: highlight returned venues/events.
  window.addEventListener('sl-concierge-results', function (e) {
    var d = e.detail || {}; highlighted = {};
    (d.venues || []).forEach(function (v) { if (v && v.id) highlighted['venue:' + v.id] = true; });
    (d.events || []).forEach(function (v) { if (v && v.id) highlighted['event:' + v.id] = true; });
    var keys = Object.keys(highlighted).filter(function (k) { return byKey[k]; });
    draw();
    if (map && keys.length) programmatic = true;
    if (map && keys.length) map.fitBounds(L.latLngBounds(keys.map(function (k) { return [byKey[k].lat, byKey[k].lng]; })).pad(0.3), { maxZoom: 16 });
    els.status.textContent = keys.length ? 'Showing ' + keys.length + ' Concierge pick' + (keys.length === 1 ? '' : 's') + ' on the map.' : els.status.textContent;
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && map) map.closePopup(); });
  // Current location: the map shows the blue dot; the list sorts by distance for this tab only (never sent anywhere).
  window.addEventListener('sl-map-located', function () { nearMe = true; if (map) draw(); });
  window.SLMapExplorer = { state: function () { return JSON.parse(JSON.stringify(state)); }, points: function () { return points.slice(); }, focus: function (k) { focusKey(k, false); }, reload: load };

  renderControls(); syncUrl(); boot(); load();
})();
