/* SceneLink discovery layout v1 (Explore + Nightlife).
   Layout only: the venue engine (explore-premium.js / nightlife-explore-match.js), the right-panel cards
   (sl-right-panel.js) and the map stay the source of truth. This file
   - desktop: puts search + filters at the top of a left list panel, map on the right;
   - phone: turns the list panel into a draggable bottom sheet (peek / half / full) over a full-height map;
   - keeps the selected venue in sync between map and list.
   No data requests, no invented content. */
(function () {
  'use strict';
  var root = document.documentElement;
  if (root.getAttribute('data-sl-layout') !== 'discovery-v1') return;
  var panel = document.getElementById('slRightPanel');
  var split = document.querySelector('.sl-split-layout');
  var mapArea = document.querySelector('.sl-map-area');
  if (!panel || !split || !mapArea) return;
  var page = root.getAttribute('data-sl-page') || 'explore';
  var phone = window.matchMedia ? window.matchMedia('(max-width: 1023px)') : { matches: false, addEventListener: function () {} };
  var STATES = ['peek', 'half', 'full'];
  var state = 'peek';

  // ---------- panel head: handle, title row, desktop search slot ----------
  var head = panel.querySelector('.sl-right-panel-header');
  var handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'sl-dl-handle';
  handle.setAttribute('aria-label', 'Show more of the list');
  handle.setAttribute('aria-expanded', 'false');
  handle.innerHTML = '<span aria-hidden="true"></span>';
  panel.insertBefore(handle, panel.firstChild);
  var slot = document.createElement('div');
  slot.className = 'sl-dl-toolbar-slot';
  panel.insertBefore(slot, head || handle.nextSibling);
  var toolbar = document.querySelector('.sl-map-toolbar');
  var toolbarHome = toolbar ? toolbar.parentNode : null;
  var toolbarAnchor = toolbar ? document.createComment('sl-map-toolbar-home') : null;
  if (toolbar) toolbarHome.insertBefore(toolbarAnchor, toolbar);

  // Full-map link joins the panel header instead of floating over the map.
  var fullMap = document.querySelector('.sl-fullmap-link');
  if (fullMap && head) { fullMap.classList.add('sl-dl-fullmap'); head.appendChild(fullMap); }
  function adoptFullMap() {
    var link = document.querySelector('.sl-fullmap-link:not(.sl-dl-fullmap)');
    if (link && head) { link.classList.add('sl-dl-fullmap'); head.appendChild(link); }
  }

  // Phone list/map toggle floating on the map.
  var toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'sl-dl-toggle';
  split.appendChild(toggle);

  function place() {
    if (!toolbar) return;
    if (phone.matches) { if (toolbar.parentNode !== toolbarHome) toolbarHome.insertBefore(toolbar, toolbarAnchor.nextSibling); }
    else if (toolbar.parentNode !== slot) slot.appendChild(toolbar);
    // "Search this area" belongs on the map, not inside the list.
    var area = document.querySelector('.sl-area-search');
    if (area && area.parentNode !== mapArea) { area.classList.add('sl-dl-area'); mapArea.appendChild(area); }
    adoptFullMap();
  }

  function setState(next, focusList) {
    if (STATES.indexOf(next) < 0) next = 'peek';
    state = next;
    panel.setAttribute('data-sheet', next);
    root.setAttribute('data-sl-sheet', phone.matches ? next : 'desktop');
    handle.setAttribute('aria-expanded', String(next !== 'peek'));
    handle.setAttribute('aria-label', next === 'full' ? 'Show the map' : 'Show more of the list');
    toggle.innerHTML = next === 'full' ? '<i class="fas fa-map" aria-hidden="true"></i> Map' : '<i class="fas fa-list" aria-hidden="true"></i> List';
    toggle.setAttribute('aria-label', next === 'full' ? 'Show map' : 'Show list');
    document.querySelectorAll('.sl-view-btn[data-view]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === (next === 'full' ? 'list' : 'map'));
    });
    if (focusList && next === 'full') { var cards = document.getElementById('slRightPanelCards'); if (cards) cards.scrollTop = 0; }
  }

  handle.addEventListener('click', function () {
    if (!phone.matches) return;
    if (dragMoved) { dragMoved = false; return; }
    setState(state === 'peek' ? 'half' : state === 'half' ? 'full' : 'peek');
  });
  toggle.addEventListener('click', function () { setState(state === 'full' ? 'peek' : 'full', true); });

  // The header Map/List buttons drive the sheet in this layout (capture phase, before the legacy list overlay).
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.sl-view-btn[data-view]');
    if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    setState(b.getAttribute('data-view') === 'list' ? 'full' : 'peek', true);
  }, true);

  // ---------- drag ----------
  var drag = null, dragMoved = false;
  function sheetHeight() { return panel.getBoundingClientRect().height || 1; }
  function startDrag(e) {
    if (!phone.matches) return;
    var y = e.touches ? e.touches[0].clientY : e.clientY;
    var cs = getComputedStyle(panel).transform, cur = 0;
    if (cs && cs !== 'none') { var m = cs.match(/matrix.*\((.+)\)/); if (m) { var parts = m[1].split(','); cur = parseFloat(parts[parts.length === 6 ? 5 : 13]) || 0; } }
    drag = { y: y, start: cur, h: sheetHeight(), last: y, t: Date.now(), v: 0 };
    panel.classList.add('sl-dl-dragging');
  }
  function moveDrag(e) {
    if (!drag) return;
    var y = e.touches ? e.touches[0].clientY : e.clientY;
    var dy = y - drag.y;
    if (Math.abs(dy) > 4) dragMoved = true;
    var now = Date.now(); drag.v = (y - drag.last) / Math.max(1, now - drag.t); drag.last = y; drag.t = now;
    var ty = Math.max(0, Math.min(drag.h - 96, drag.start + dy));
    panel.style.transform = 'translate3d(0,' + ty + 'px,0)';
    if (e.cancelable) e.preventDefault();
  }
  function endDrag() {
    if (!drag) return;
    panel.classList.remove('sl-dl-dragging');
    var cs = panel.style.transform.match(/,\s*([\d.]+)px/), ty = cs ? parseFloat(cs[1]) : drag.start;
    panel.style.transform = '';
    var frac = ty / drag.h, next;
    if (drag.v > 0.6) next = state === 'full' ? 'half' : 'peek';
    else if (drag.v < -0.6) next = state === 'peek' ? 'half' : 'full';
    else next = frac < 0.22 ? 'full' : frac < 0.68 ? 'half' : 'peek';
    drag = null;
    if (dragMoved) setState(next);
  }
  [handle, head].forEach(function (el) {
    if (!el) return;
    el.addEventListener('touchstart', startDrag, { passive: true });
    el.addEventListener('mousedown', function (e) { if (e.target.closest('a,button:not(.sl-dl-handle)')) return; startDrag(e); });
  });
  window.addEventListener('touchmove', moveDrag, { passive: false });
  window.addEventListener('mousemove', moveDrag);
  window.addEventListener('touchend', endDrag);
  window.addEventListener('mouseup', endDrag);

  // ---------- cards: credited photos fit a square thumbnail (credit line stays visible) ----------
  var cardsEl = document.getElementById('slRightPanelCards');
  function hashTone(str) { var h = 0; for (var k = 0; k < str.length; k++) h = (h * 31 + str.charCodeAt(k)) >>> 0; return h % 4; }
  function tidyCards() {
    if (!cardsEl) return;
    cardsEl.querySelectorAll('.sl-rp-card img[data-sl-licensed-photo][style]').forEach(function (img) { img.removeAttribute('style'); });
    cardsEl.querySelectorAll('.sl-rp-card[style]').forEach(function (c) { c.removeAttribute('style'); });
    // Display-only tidy: no "Location not provided" filler, and "cocktail_bar" reads as "cocktail bar".
    cardsEl.querySelectorAll('.sl-rp-card-meta:not([data-dl])').forEach(function (m) { m.setAttribute('data-dl', '1'); if (/^s*Location not provideds*$/i.test(m.textContent)) m.classList.add('sl-dl-hidden'); });
    // Photo-less cards: replace the dark placeholder box with a branded tile (type icon + initials on a gradient).
    cardsEl.querySelectorAll('.sl-rp-card').forEach(function (card) {
      var img = card.querySelector(':scope > img.sl-rp-card-img');
      var tile = card.querySelector(':scope > .sl-dl-tile');
      var noPhoto = img && (/placeholder-venue\.svg/.test(img.getAttribute('src') || '') || img.hidden);
      if (noPhoto && !tile) {
        var nameEl = card.querySelector('.sl-rp-card-name'), typeEl = card.querySelector('.sl-rp-card-type');
        var name = nameEl ? nameEl.textContent.trim() : '';
        var type = (typeEl ? typeEl.textContent : '').trim().toLowerCase().replace(/_/g, ' ');
        var words = name.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
        var initials = words.slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('') || 'SL';
        var icons = { restaurant: 'fa-utensils', cafe: 'fa-mug-hot', bakery: 'fa-bread-slice', dessert: 'fa-ice-cream', bar: 'fa-martini-glass', cocktail_bar: 'fa-martini-glass-citrus', 'cocktail bar': 'fa-martini-glass-citrus', pub: 'fa-beer-mug-empty', brewery: 'fa-beer-mug-empty', wine_bar: 'fa-wine-glass', 'wine bar': 'fa-wine-glass', lounge: 'fa-couch', nightclub: 'fa-compact-disc', club: 'fa-compact-disc', music: 'fa-music', entertainment: 'fa-masks-theater' };
        var rawType = (typeEl ? typeEl.textContent : '').trim().toLowerCase().split(' · ')[0].trim();
        var icon = icons[rawType] || icons[rawType.replace(/_/g, ' ')] || icons[rawType.replace(/ /g, '_')] || 'fa-location-dot';
        tile = document.createElement('div');
        tile.className = 'sl-dl-tile';
        tile.setAttribute('aria-hidden', 'true');
        tile.setAttribute('data-tone', String(hashTone(name)));
        var i = document.createElement('i'); i.className = 'fas ' + icon;
        var b = document.createElement('b'); b.textContent = initials;
        tile.appendChild(i); tile.appendChild(b);
        img.hidden = true;
        card.insertBefore(tile, img);
      } else if (tile && img && !noPhoto) { tile.remove(); img.hidden = false; }
    });
    cardsEl.querySelectorAll('.sl-rp-card-type:not([data-dl])').forEach(function (t) { t.setAttribute('data-dl', '1'); if (t.children.length === 0 && /_/.test(t.textContent)) t.textContent = t.textContent.replace(/_/g, ' '); });
  }
  if (cardsEl && window.MutationObserver) new MutationObserver(tidyCards).observe(cardsEl, { childList: true, subtree: true });
  if (cardsEl) tidyCards();

  // ---------- selection sync (map pin <-> list card) ----------
  var lastActive = null;
  function syncActive() {
    var data = window.__slExploreData;
    var id = data && typeof data.getActiveId === 'function' ? data.getActiveId() : null;
    if (!id || id === lastActive) return;
    lastActive = id;
    if (!cardsEl) return;
    var hit = null;
    cardsEl.querySelectorAll('.sl-rp-card').forEach(function (c) { var on = c.getAttribute('data-venue-id') === String(id); c.classList.toggle('active', on); c.setAttribute('aria-current', on ? 'true' : 'false'); if (on) hit = c; });
    if (hit) {
      var top = hit.offsetTop - cardsEl.offsetTop - 8;
      if (top < cardsEl.scrollTop || top > cardsEl.scrollTop + cardsEl.clientHeight - hit.offsetHeight) cardsEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
    if (phone.matches && state === 'full') setState('peek');
  }
  setInterval(syncActive, 250);
  if (cardsEl) cardsEl.addEventListener('click', function (e) {
    var card = e.target.closest('.sl-rp-card');
    if (!card || e.target.closest('button,a')) return;
    if (phone.matches) setState('peek');
  });

  // ---------- nightlife: open-now chip uses the existing filter form ----------
  if (page === 'nightlife') {
    var chips = document.querySelector('.sl-map-chips');
    var form = document.getElementById('slDiscoveryFilters');
    var filterBtn = document.getElementById('slFilterBtn');
    if (chips && form && filterBtn && form.elements.namedItem('open_now')) {
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'sl-chip-btn sl-dl-open-chip';
      open.setAttribute('aria-pressed', 'false');
      open.innerHTML = '<i class="fas fa-clock" aria-hidden="true"></i> Open now';
      chips.insertBefore(open, filterBtn);
      open.addEventListener('click', function () {
        var on = open.getAttribute('aria-pressed') !== 'true';
        filterBtn.click(); // loads the current filter values into the form
        form.elements.namedItem('open_now').value = on ? '1' : '';
        if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true }));
        open.setAttribute('aria-pressed', String(on));
      });
    }
  }


  // ---------- nightlife: tonight's events strip (real, source-reviewed listings only) ----------
  if (page === 'nightlife' && cardsEl) {
    var strip = document.createElement('section');
    strip.className = 'sl-dl-tonight';
    strip.setAttribute('aria-labelledby', 'slDlTonightTitle');
    strip.innerHTML = '<div class="sl-dl-tonight-head"><h2 id="slDlTonightTitle">Events tonight</h2><a href="/events">All events</a></div><div class="sl-dl-tonight-row" aria-busy="true"><span class="sl-dl-ev sl-dl-ev--skel"></span><span class="sl-dl-ev sl-dl-ev--skel"></span><span class="sl-dl-ev sl-dl-ev--skel"></span></div>';
    cardsEl.parentNode.insertBefore(strip, cardsEl);
    document.documentElement.classList.add('sl-dl-has-strip');
    var esc = function (v) { return window.SLConnected && window.SLConnected.esc ? window.SLConnected.esc(v) : String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var clock = function (t) { var m = /^(\d{2}):(\d{2})/.exec(t || ''); if (!m) return ''; var h = +m[1]; return (h % 12 || 12) + (m[2] === '00' ? '' : ':' + m[2]) + (h >= 12 ? ' PM' : ' AM'); };
    var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    var row = strip.querySelector('.sl-dl-tonight-row'), title = strip.querySelector('h2');
    var get = function (qs) {
      if (window.SLConnected && window.SLConnected.request) return window.SLConnected.request('/events?' + qs);
      return fetch('/api/events?' + qs, { headers: { Accept: 'application/json' } }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    };
    var ok = function (e) { return e && e.source_review_status === 'reviewed' && e.rsvp_is_reservation === false; };
    var draw = function (list, label) {
      title.textContent = label;
      row.removeAttribute('aria-busy');
      row.innerHTML = list.slice(0, 12).map(function (e) {
        var day = label === 'Events tonight' ? '' : new Date(e.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ';
        return '<a class="sl-dl-ev" href="/events#event=' + encodeURIComponent(e.id) + '"><span class="sl-dl-ev-when">' + esc(day + (clock(e.start_time) || 'Time TBA')) + '</span><span class="sl-dl-ev-title">' + esc(e.title) + '</span><span class="sl-dl-ev-venue">' + esc([e.venue_name, e.venue_neighborhood].filter(Boolean).join(' · ')) + '</span></a>';
      }).join('');
    };
    var start = function () {
      get('limit=24&group=slots&date=' + today).then(function (d) {
        var list = (d && Array.isArray(d.events) ? d.events : []).filter(ok);
        if (list.length) return draw(list, 'Events tonight');
        return get('limit=12&group=slots').then(function (d2) {
          var next = (d2 && Array.isArray(d2.events) ? d2.events : []).filter(ok);
          if (next.length) draw(next, 'Coming up');
          else { title.textContent = 'Events'; row.removeAttribute('aria-busy'); row.innerHTML = '<p class="sl-dl-ev-empty">No source-reviewed events are listed right now. <a href="/events">Browse events</a></p>'; }
        });
      }).catch(function () { title.textContent = 'Events'; row.removeAttribute('aria-busy'); row.innerHTML = '<p class="sl-dl-ev-empty">Events couldn’t load. <a href="/events">Open the events page</a></p>'; });
    };
    if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
  }

  // ---------- boot ----------
  function onMode() { place(); setState(phone.matches ? state : 'peek'); }
  if (phone.addEventListener) phone.addEventListener('change', onMode); else if (phone.addListener) phone.addListener(onMode);
  onMode();
  // Legacy modules add the area bar / full-map link after load.
  var tries = 0, t = setInterval(function () { place(); if (++tries > 40) clearInterval(t); }, 250);
  window.SLDiscoveryLayout = { setState: setState, state: function () { return state; } };
})();
