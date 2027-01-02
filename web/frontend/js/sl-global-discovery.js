/* SceneLink sitewide discovery layer, loaded on every page:
   - window.SLPageContext(): what the user is looking at (venue, event, neighborhood),
     sent to Concierge as a pointer only; the API re-reads every fact.
   - one consistent header search (loads the universal search where a page lacks it),
   - an always-reachable Concierge button (hands off to the shared Concierge panel),
   - a Map link in the primary nav, and mini maps for [data-sl-minimap]. */
(function () {
  'use strict';
  if (window.__SL_GLOBAL_DISCOVERY__) return;
  window.__SL_GLOBAL_DISCOVERY__ = true;
  var TAG = 'connected-20270102-launch-complete';
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var bare = src.split('?')[0];
      if ($$('script[src]').some(function (s) { return s.getAttribute('src').split('?')[0].replace(/^\//, '') === bare.replace(/^\//, ''); })) return resolve();
      var s = document.createElement('script'); s.src = src; s.defer = true; s.onload = resolve; s.onerror = reject; document.head.appendChild(s);
    });
  }
  function loadCss(href) {
    var bare = href.split('?')[0];
    if ($$('link[rel=stylesheet]').some(function (l) { return (l.getAttribute('href') || '').split('?')[0].replace(/^\//, '') === bare.replace(/^\//, ''); })) return;
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
  }

  // First-party analytics (POST /api/events/track). Skipped on the admin portal.
  if (!/^\/admin(\.html)?$/.test(location.pathname)) loadScript('/js/sl-track.js?v=' + TAG).catch(function () {});

  // ---------- page context ----------
  function pageContext() {
    var meta = $('meta[name="sl-page-context"]');
    if (meta) { try { var c = JSON.parse(meta.getAttribute('content') || 'null'); if (c && c.type) return c; } catch (_) {} }
    var hash = /^#event=([0-9a-f-]{36})$/i.exec(location.hash || '');
    if (hash && /\/events(\.html)?$/.test(location.pathname)) return { type: 'event', id: hash[1].toLowerCase() };
    var nb = $('#sl-neighborhood-results[data-neighborhood]');
    if (nb) return { type: 'neighborhood', name: nb.getAttribute('data-neighborhood') };
    var p = new URLSearchParams(location.search);
    var venue = p.get('venue') || p.get('venue_id');
    if (venue && /\/(explore|nightlife)(\.html)?$/.test(location.pathname)) return UUID.test(venue) ? { type: 'venue', id: venue } : { type: 'venue', slug: venue.slice(0, 200) };
    var hood = p.get('neighborhood');
    if (hood) return { type: 'neighborhood', name: hood.slice(0, 80) };
    return null;
  }
  window.SLPageContext = pageContext;

  // ---------- search + concierge ----------
  // Concierge first, so the shared search can attach its floating Concierge launcher.
  var ASK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M10 3.5 12 9l5.5 2-5.5 2-2 5.5L8 13l-5.5-2L8 9zM18.5 3l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg>';
  function ensureSearchAndConcierge() {
    var concierge = window.__SL_PHASE8D_RECOVERY__ ? Promise.resolve() : loadScript('/js/sl-phase8d-recovery.js?v=' + TAG);
    return concierge.catch(function () {}).then(function () {
      if ($('.sl-universal-search') || window.__SL_UNIVERSAL_SEARCH_BOOTED__) return;
      loadCss('/css/sl-universal-search.css?v=' + TAG);
      return loadScript('/js/sl-universal-search.js?v=' + TAG).catch(function () {});
    }).then(function () { setTimeout(ensureDock, 400); });
  }
  // A floating Concierge button on every page. The shared search adds one where it
  // runs with the Concierge loader; this covers every other page (venue pages,
  // neighborhoods, pages where the loader came later).
  function ensureDock() {
    if (/\/(?:admin|offline|404)(?:\.html)?\/?$/.test(location.pathname)) return;
    if (/^\/(?:business(?:-dashboard|\/dashboard|\/login|\/team)?|for-business|pricing|claim)\/?$/.test(location.pathname)) return;
    if ($('.sl-concierge-launcher') || $('.slc-dock-btn')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slc-dock-btn';
    btn.setAttribute('data-sl-concierge', '');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-label', 'Ask SceneLink Concierge');
    btn.innerHTML = ASK + '<span>Ask Concierge</span>';
    btn.addEventListener('click', function (e) {
      if (!window.__SL_PHASE8D_RECOVERY__) { e.preventDefault(); location.href = '/explore?ask='; }
    });
    document.body.appendChild(btn);
    function sync() {
      btn.hidden = !!($('.sl-concierge-launcher') || $('.sl-concierge-fab-v5'));
      if ($('.sl-bottom-tabs,#slBottomTabs')) document.body.classList.add('sl-has-bottom-tabs');
    }
    sync();
    new MutationObserver(sync).observe(document.body, { childList: true });
  }

  // ---------- nav ----------
  // List markup keeps one link per <li>. Inserting beside the <a> stacks
  // "Explore" above "Map" inside a single shrinking item.
  function insertNavItem(model, link) {
    var li = model.parentElement && model.parentElement.tagName === 'LI' ? model.parentElement : null;
    if (li) {
      var item = document.createElement('li');
      item.appendChild(link);
      li.insertAdjacentElement('afterend', item);
      return;
    }
    model.insertAdjacentElement('afterend', link);
  }
  function ensureMapLink() {
    if (/^\/map(\.html)?$/.test(location.pathname)) return;
    function isMapHref(href) {
      if (!href) return false;
      if (href === '/map' || href === '/map.html' || href === 'map.html') return true;
      try {
        var path = new URL(href, location.origin).pathname;
        return path === '/map' || path === '/map.html';
      } catch (_) { return false; }
    }
    var navs = $$('.sl-header-nav, #phase8NavLinks, .sl-phase8-links, .slv-nav, .nav-links, .nav-menu, header nav');
    navs.forEach(function (nav) {
      if (nav.__slMapLink || $$('a', nav).some(function (a) { return isMapHref(a.getAttribute('href')); })) return;
      var anchors = $$('a', nav);
      if (!anchors.length) return;
      nav.__slMapLink = true;
      var model = anchors.filter(function (a) { return /explore|events/i.test(a.getAttribute('href') || ''); })[0];
      if (!model) return;
      var a = document.createElement('a');
      a.href = '/map';
      a.className = (model.className || '').replace(/\bactive\b/g, '').trim() + ' sl-map-nav-link';
      a.setAttribute('data-page', 'map');
      a.textContent = 'Map';
      insertNavItem(model, a);
    });
  }

  // ---------- explore/nightlife: link the paged list map to the full map ----------
  function ensureFullMapLink() {
    var canvas = $('#slMapCanvas');
    if (!canvas || $('.sl-fullmap-link')) return;
    var a = document.createElement('a');
    a.className = 'sl-fullmap-link sl-fullmap-link--float';
    var cat = /nightlife/.test(location.pathname) ? '?category=nightlife' : '';
    a.href = '/map' + cat;
    a.textContent = /nightlife/.test(location.pathname) ? 'Full nightlife map' : 'Full map: every venue + event';
    var host = canvas.parentNode;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(a);
  }

  // ---------- mini maps ----------
  var leafletPromise = null, coreP = null;
  function core(L) {
    if (window.SLMapCore) return Promise.resolve(L);
    if (!coreP) coreP = new Promise(function (resolve, reject) {
      loadCss('/css/sl-map-core.css?v=' + TAG);
      var s = document.createElement('script'); s.src = '/js/sl-map-core.js?v=' + TAG; s.async = true;
      s.onload = function () { window.SLMapCore ? resolve() : reject(new Error('Map style unavailable')); };
      s.onerror = function () { coreP = null; reject(new Error('Map style failed')); };
      document.head.appendChild(s);
    });
    return coreP.then(function () { return L; });
  }
  function leaflet() {
    if (window.SLLeaflet) return window.SLLeaflet.load();
    if (window.L && window.L.map) return core(window.L);
    if (leafletPromise) return leafletPromise;
    // Self-hosted Leaflet first; unpkg only if the local copy cannot load.
    var sources = [['/vendor/leaflet/leaflet.css', '/vendor/leaflet/leaflet.js'], ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js']];
    var attempt = function (i) {
      return new Promise(function (resolve, reject) {
        loadCss(sources[i][0]);
        if (window.L && window.L.map) return resolve(window.L);
        var s = document.createElement('script');
        s.src = sources[i][1];
        s.async = true;
        s.onload = function () { window.L && window.L.map ? resolve(window.L) : reject(new Error('Leaflet unavailable')); };
        s.onerror = function () { s.remove(); reject(new Error('Leaflet failed')); };
        document.head.appendChild(s);
      }).catch(function (err) { if (i + 1 < sources.length) return attempt(i + 1); throw err; });
    };
    leafletPromise = attempt(0).then(core, function (err) { leafletPromise = null; throw err; });
    return leafletPromise;
  }
  function mountMiniMap(el) {
    if (el.__slMini) return; el.__slMini = true;
    var rawLat = el.getAttribute('data-lat'), rawLng = el.getAttribute('data-lng');
    var hasPoint = rawLat != null && rawLng != null && rawLat.trim() !== '' && rawLng.trim() !== '';
    var lat = hasPoint ? Number(rawLat) : NaN, lng = hasPoint ? Number(rawLng) : NaN;
    var hood = el.getAttribute('data-neighborhood');
    leaflet().then(function (L) {
      var C = window.SLMapCore;
      var map = L.map(el, { scrollWheelZoom: false, zoomControl: true, attributionControl: true, dragging: !L.Browser.mobile, tap: false, zoomSnap: 0.5 });
      C.decorate(L, map, { label: (el.getAttribute('data-label') || hood || 'Location') + ' map' });
      if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) {
        var isEvent = el.getAttribute('data-kind') === 'event';
        L.marker([lat, lng], { icon: C.pin(L, { category: isEvent ? 'event' : (el.getAttribute('data-category') || 'other'), selected: true }), title: el.getAttribute('data-label') || 'Location', alt: el.getAttribute('data-label') || 'Location', keyboard: true }).addTo(map);
        map.setView([lat, lng], 16);
        return;
      }
      if (hood) {
        map.setView(C.BOSTON, 13);
        fetch('/api/map/points?kinds=venue,event&neighborhood=' + encodeURIComponent(hood), { headers: { Accept: 'application/json' } })
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then(function (d) {
            var pts = (d.venues || []).concat(d.events || []);
            if (!pts.length) return;
            pts.forEach(function (p) {
              var name = p.name || p.title;
              var m = L.marker([p.lat, p.lng], { icon: C.pin(L, { item: p, category: p.kind === 'event' ? 'event' : C.categoryOf(p) }), title: name, alt: name, keyboard: true })
                .bindPopup(C.previewCard({ name: name, image: p.thumbnail_url, kicker: p.kind === 'event' ? 'Event' : (p.category || 'Venue'), meta: [p.cuisine, p.neighborhood || p.venue_neighborhood].filter(Boolean).join(' \u00b7 '), href: p.url, cta: p.kind === 'event' ? 'Event page' : 'Venue page' }), { closeButton: true }).addTo(map);
              C.previewOnHover(m);
            });
            map.fitBounds(L.latLngBounds(pts.map(function (p) { return [p.lat, p.lng]; })).pad(0.1), { maxZoom: 16 });
          }).catch(function () { C.status(map, 'Places in this area couldn\u2019t load. Try again in a moment.', 'warn', 6000); });
      }
    }).catch(function () {
      el.innerHTML = '<p class="sl-minimap-fallback">The map couldn\u2019t load. ' + (Number.isFinite(lat) ? '<a href="https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lng + '#map=17/' + lat + '/' + lng + '" rel="noopener">Open in OpenStreetMap</a>' : '') + '</p>';
    });
  }
  function mountMiniMaps(root) {
    var els = $$('[data-sl-minimap]', root);
    if (!els.length) return;
    if (!('IntersectionObserver' in window)) { els.forEach(mountMiniMap); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { io.unobserve(e.target); mountMiniMap(e.target); } });
    }, { rootMargin: '200px' });
    els.forEach(function (el) { if (!el.__slMini) io.observe(el); });
  }
  window.SLMiniMap = { mount: mountMiniMaps };

  // Only a same-origin /map URL may come back from a venue page. Anything else stays hidden.
  function safeMapReturn(raw) {
    if (typeof raw !== 'string') return '';
    var value = raw.trim();
    if (!value || value.length > 2000 || /[\u0000-\u001f\\]/.test(value)) return '';
    if (value.indexOf('//') === 0 || value.charAt(0) !== '/') return '';
    try {
      var u = new URL(value, location.origin);
      if (u.origin !== location.origin) return '';
      if (u.pathname !== '/map' && u.pathname !== '/map.html') return '';
      return u.pathname + u.search + u.hash;
    } catch (e) { return ''; }
  }
  function ensureMapReturn() {
    var bar = document.getElementById('slvBackMap');
    if (!bar) return;
    var params = new URLSearchParams(location.search);
    var dest = safeMapReturn(params.get('return') || '');
    if (!dest) { try { dest = safeMapReturn(sessionStorage.getItem('sl-map-return') || ''); } catch (e) { dest = ''; } }
    if (!dest) return;
    bar.setAttribute('href', dest);
    bar.hidden = false;
    try { sessionStorage.setItem('sl-map-return', dest); } catch (e) {}
  }
  window.SLMapReturn = { safe: safeMapReturn };

  function ensureDiscoverLink() {
    if (/^\/discover(\.html)?$/.test(location.pathname)) return;
    var navs = $$('.sl-header-nav, #phase8NavLinks, .sl-phase8-links, .slv-nav');
    navs.forEach(function (nav) {
      if ($$('a', nav).some(function (a) {
        var href = a.getAttribute('href') || '';
        return href === '/discover' || href === '/discover.html';
      })) return;
      var model = $$('a', nav).filter(function (a) { return /\/(?:social-feed|neighborhoods|explore)(?:\.html)?$/.test(a.getAttribute('href') || ''); })[0];
      if (!model) return;
      if (nav.classList.contains('slv-nav')) {
        model.insertAdjacentHTML('afterend', ' · <a href="/discover">Discover</a>');
        return;
      }
      var link = document.createElement('a');
      link.href = '/discover';
      link.className = (model.className || '').replace(/\bactive\b/g, '').trim();
      link.setAttribute('data-page', 'discover');
      link.textContent = 'Discover';
      insertNavItem(model, link);
    });
  }
  function ensureDiscoverRail() {
    if (/^\/(?:discover|admin|offline|404)(?:\.html)?\/?$/.test(location.pathname)) return;
    if (document.body && document.body.hasAttribute('data-sl-discover-page')) return;
    loadScript('/js/sl-discover-rail.js?v=' + TAG).catch(function () {});
  }
  function editorOpen() {
    return ['#slspEdit', '#slspSettings'].some(function (sel) {
      var el = $(sel);
      return !!(el && !el.hidden && !(el.closest && el.closest('[hidden]')));
    });
  }
  function fieldFocused() {
    var el = document.activeElement;
    if (!el || !el.matches) return false;
    if (el.closest && el.closest('.sl-concierge-panel, .sl-concierge-panel-v5, #slConciergePanel, .sl-universal-search, header, .sl-phase8-nav, .header-enhanced, .sl-explore-header, .slm-header')) return false;
    if (el.matches('input[type="search"], .slus-input')) return false;
    return el.matches('textarea, select, input') && !/^(hidden|button|checkbox|radio|file|submit|reset|search)$/.test(el.type || '');
  }
  function syncChrome() {
    var narrow = !!(window.matchMedia && window.matchMedia('(max-width: 860px)').matches);
    var formPage = editorOpen();
    var keyboard = false;
    if (narrow && fieldFocused() && window.visualViewport) {
      keyboard = (window.innerHeight - window.visualViewport.height) > 80;
    }
    if (narrow && fieldFocused()) keyboard = true;
    document.body.classList.toggle('sl-form-page', formPage);
    document.body.classList.toggle('sl-keyboard-open', keyboard);
    document.body.classList.toggle('sl-hide-concierge', formPage || keyboard);
    if ($('.sl-bottom-tabs, #slBottomTabs')) document.body.classList.add('sl-has-bottom-tabs');
  }
  function watchChrome() {
    syncChrome();
    document.addEventListener('focusin', syncChrome);
    document.addEventListener('focusout', function () { setTimeout(syncChrome, 60); });
    document.addEventListener('click', function () { setTimeout(syncChrome, 0); });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncChrome);
      window.visualViewport.addEventListener('scroll', syncChrome);
    }
  }
  // ---------- UX pass v4: Smart Share, Apple/Google Directions & Venue Hero Fallback ----------
  function showToast(msg) {
    if (window.SLVenueActions && typeof window.SLVenueActions.toast === 'function') {
      window.SLVenueActions.toast(msg, 'info');
      return;
    }
    var el = document.getElementById('slGlobalToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'slGlobalToast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.style.cssText = 'position:fixed;left:50%;bottom:calc(82px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2600;padding:10px 18px;border-radius:999px;background:#161b22;border:1px solid rgba(227,188,84,.48);color:#f5f6f7;font:600 13.5px/1.3 Inter,system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.55);transition:opacity .18s ease;pointer-events:none;white-space:nowrap;';
      document.body.appendChild(el);
    }
    el.textContent = String(msg || 'Done');
    el.style.opacity = '1';
    clearTimeout(el.__t);
    el.__t = setTimeout(function () { el.style.opacity = '0'; }, 2600);
  }

  function slShare(opts) {
    opts = opts || {};
    var url = String(opts.url || location.href);
    var title = String(opts.title || document.title || 'SceneLink');
    var text = String(opts.text || title);
    if (navigator.share) {
      return navigator.share({ title: title, text: text, url: url }).then(function () {
        return { method: 'native' };
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return { method: 'cancelled' };
        return copyLinkFallback(url);
      });
    }
    return copyLinkFallback(url);
  }
  function copyLinkFallback(url) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(url).then(function () {
        showToast('Link copied to clipboard');
        return { method: 'clipboard' };
      }).catch(function () { return execCopyFallback(url); });
    }
    return Promise.resolve(execCopyFallback(url));
  }
  function execCopyFallback(url) {
    try {
      var ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('Link copied to clipboard');
      return { method: 'clipboard' };
    } catch (_) {
      showToast('Copy link from address bar');
      return { method: 'none' };
    }
  }
  window.SLShare = slShare;

  function isApplePlatform() {
    try {
      var ua = (navigator.userAgent || '') + ' ' + (navigator.platform || '');
      if (/iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua)) return true;
      if (navigator.maxTouchPoints > 1 && /Mac/i.test(ua)) return true;
    } catch (_) {}
    return false;
  }

  function upgradeDirectionLinks(root) {
    if (!isApplePlatform()) return;
    $$('a[data-sl-directions]', root).forEach(function (a) {
      var lat = a.getAttribute('data-lat');
      var lng = a.getAttribute('data-lng');
      var name = a.getAttribute('data-name') || '';
      var addr = a.getAttribute('data-address') || '';
      var qs = [];
      if (name) qs.push('q=' + encodeURIComponent(name));
      else if (addr) qs.push('q=' + encodeURIComponent(addr));
      if (lat && lng) qs.push('ll=' + encodeURIComponent(lat + ',' + lng));
      if (addr) qs.push('address=' + encodeURIComponent(addr));
      if (qs.length) a.setAttribute('href', 'https://maps.apple.com/?' + qs.join('&'));
    });
  }

  function swapBrokenVenueHero(fig, img) {
    if (!fig || fig.dataset.slHeroSwapped) return;
    fig.dataset.slHeroSwapped = '1';
    var name = fig.getAttribute('data-venue-name') || (img && img.alt) || 'Boston venue';
    var type = fig.getAttribute('data-venue-type') || 'Boston spot';
    var where = fig.getAttribute('data-venue-where') || 'Boston';
    var box = document.createElement('div');
    box.className = 'slv-hero-fallback';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', name + ' — ' + type);
    box.innerHTML =
      '<div class="slv-hero-fallback-ico" aria-hidden="true">' +
        '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>' +
      '</div>' +
      '<p class="slv-hero-fallback-title">' + esc(name) + '</p>' +
      '<p class="slv-hero-fallback-meta">' + esc([type, where].filter(Boolean).join(' · ')) + '</p>';
    if (img && img.parentNode === fig) fig.replaceChild(box, img);
    else fig.insertBefore(box, fig.firstChild);
    var cap = fig.querySelector('figcaption');
    if (cap) cap.remove();
  }

  function bindVenueHeroFallback() {
    $$('figure[data-sl-venue-hero]').forEach(function (fig) {
      var img = fig.querySelector('img');
      if (!img) return;
      if (img.complete && img.naturalWidth === 0) {
        swapBrokenVenueHero(fig, img);
      } else {
        img.addEventListener('error', function () { swapBrokenVenueHero(fig, img); }, { once: true });
      }
    });
  }

  function boot() {
    watchChrome();
    ensureMapReturn();
    upgradeDirectionLinks();
    bindVenueHeroFallback();
    ensureSearchAndConcierge();
    ensureMapLink();
    ensureDiscoverLink();
    ensureDiscoverRail();
    ensureFullMapLink();
    mountMiniMaps(document);
    // Late-rendered navs (bundled headers) and event pages.
    setTimeout(ensureMapLink, 1200);
    new MutationObserver(function (records) {
      records.forEach(function (r) { r.addedNodes && Array.prototype.forEach.call(r.addedNodes, function (n) { if (n.nodeType === 1 && (n.matches && n.matches('[data-sl-minimap]') || n.querySelector && n.querySelector('[data-sl-minimap]'))) mountMiniMaps(n.parentNode || document); }); });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
