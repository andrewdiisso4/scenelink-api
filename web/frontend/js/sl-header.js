/* SceneLink site header behaviour (one component on every page).
   Markup comes from web/frontend-tools/header.py; styles from css/sl-header.css.
   No dependencies. Works with or without the auth/social/search scripts a page loads:
   - auth:     window.SLAuth (sl-auth-core.js) or the stored session keys
   - search:   sl-universal-search.js mounts into [data-sl-universal-search-host]
   - concierge: [data-sl-concierge] is handled by the shared Concierge loader
   - bell:     sl-social-integration-9a.js binds the notifications drawer + badge */
(function () {
  'use strict';
  if (window.SLHeader) return;
  // Account-scoped browser choices. AI/Concierge consent, the personalization switch,
  // onboarding preferences and recent searches belong to one account (or to the signed-out
  // guest), never to the browser as a whole, so a second account on a shared browser never
  // inherits the first account's choices. Signing out clears the signed-out account's copies.
  var SLScope = (function () {
    var OWNER_KEY = 'sl_choice_owner';
    var LEGACY_MEMBER = ['sl_concierge_ai_consent:member', 'sl_concierge_personalize'];
    var GUEST_LEGACY = ['sl_recent_searches', 'sl_recent_searches_v1', 'sl_user_preferences', 'sl_onboarded', 'sl_hint_v1_dismissed'];
    function ls() { return window.localStorage; }
    function token() {
      try {
        var t = window.SLAuth && typeof window.SLAuth.getToken === 'function' ? window.SLAuth.getToken() : '';
        return t || ls().getItem('sl_jwt_token') || ls().getItem('sl_auth_token') || '';
      } catch (_) { return ''; }
    }
    function jwtId(t) {
      try {
        var parts = String(t).split('.');
        if (parts.length !== 3) return null;
        var b = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (b.length % 4) b += '=';
        var p = JSON.parse(decodeURIComponent(escape(window.atob(b))));
        return p && typeof p.id === 'string' && p.id ? p.id : null;
      } catch (_) { return null; }
    }
    function cacheUser() {
      try {
        var c = JSON.parse(ls().getItem('sl_user_cache') || ls().getItem('sl_user') || 'null');
        var u = c && (c.user || c);
        return u && typeof u === 'object' ? u : null;
      } catch (_) { return null; }
    }
    // Stable per account: a token refresh for the same account keeps the same owner.
    function owner() {
      var t = token();
      if (!t) return 'guest';
      var id = jwtId(t);
      if (id) return 'user:' + id;
      var bound = null;
      try { bound = JSON.parse(ls().getItem(OWNER_KEY) || 'null'); } catch (_) {}
      if (bound && bound.t === t && typeof bound.o === 'string' && bound.o !== 'guest') return bound.o;
      var u = cacheUser(), cid = u && u.id != null && String(u.id) ? 'user:' + String(u.id) : null;
      var prevOwner = bound && typeof bound.o === 'string' ? bound.o : null;
      // Opaque (non-JWT) token that differs from the recorded one: the cached profile may still
      // describe the previous account, so only trust it once it names somebody else.
      if (bound && (bound.t || '') !== t && prevOwner && prevOwner !== 'guest' && cid === prevOwner) cid = null;
      if (cid) return cid;
      return 'session:' + t;
    }
    function scopedKeys(o) {
      return ['sl_concierge_ai_consent:' + o, 'sl_concierge_personalize:' + o].concat(GUEST_LEGACY.map(function (k) { return k + ':' + o; }));
    }
    function remove(keys) { keys.forEach(function (k) { try { ls().removeItem(k); } catch (_) {} }); }
    function sync() {
      var o;
      try { o = owner(); } catch (_) { return; }
      var prev = null;
      try { prev = JSON.parse(ls().getItem(OWNER_KEY) || 'null'); } catch (_) {}
      var prevOwner = prev && typeof prev.o === 'string' ? prev.o : null;
      // Choices saved before this change were shared by every member of the browser: drop them.
      remove(LEGACY_MEMBER);
      // Sign-out: the account that left loses its device copies, and legacy shared keys go too,
      // so the next guest or account starts clean. A direct switch (A -> B) keeps A's own
      // copies under A's key, which B never reads, so A gets them back when A returns.
      if (o === 'guest' && prevOwner && prevOwner !== 'guest') { remove(scopedKeys(prevOwner)); remove(GUEST_LEGACY); }
      var t = token();
      if (!prev || prevOwner !== o || (prev.t || '') !== t) {
        try { ls().setItem(OWNER_KEY, JSON.stringify({ o: o, t: t })); } catch (_) {}
      }
    }
    function key(base) {
      sync();
      var o = owner();
      if (o === 'guest' && GUEST_LEGACY.indexOf(base) !== -1) return base;
      return base + ':' + o;
    }
    function get(base) { try { return ls().getItem(key(base)); } catch (_) { return null; } }
    function set(base, value) { try { ls().setItem(key(base), value); } catch (_) {} }
    function del(base) { try { ls().removeItem(key(base)); } catch (_) {} }
    return { owner: owner, sync: sync, key: key, get: get, set: set, remove: del };
  })();
  SLScope.sync();
  ['sl-auth-changed', 'sl-auth-change', 'sl-auth-ready', 'sl:auth-changed', 'sl:logout'].forEach(function (t) { window.addEventListener(t, function () { SLScope.sync(); }); });
  window.addEventListener('storage', function (e) { if (!e || e.key === null || e.key === 'sl_jwt_token' || e.key === 'sl_auth_token' || e.key === 'sl_user_cache') SLScope.sync(); });
  window.addEventListener('pageshow', function () { SLScope.sync(); });
  var doc = document, root = doc.documentElement;
  var header, drawer, scrim, moreBtn, moreMenu, acctBtn, acctMenu, openPop = null, lastFocus = null;

  function $(s, r) { return (r || doc).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || doc).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function mobile() { return window.matchMedia ? window.matchMedia('(max-width: 899px)').matches : window.innerWidth < 900; }

  // ---------- current page ----------
  function norm(path) {
    path = String(path || '/').split('?')[0].split('#')[0];
    path = path.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
    if (path.length > 1) path = path.replace(/\/+$/, '');
    return path || '/';
  }
  var EXTRA = {'/explore': ['/venues/'], '/social-feed': ['/messages']};
  function isCurrent(href, here) {
    var target = norm(href);
    if (target === here) return true;
    return (EXTRA[target] || []).some(function (p) { return p.charAt(p.length - 1) === '/' ? here.indexOf(p) === 0 : here === p; });
  }
  function markActive() {
    var here = norm(location.pathname);
    $$('[data-slh-nav]').forEach(function (a) {
      var on = isCurrent(a.getAttribute('data-slh-nav'), here);
      a.classList.toggle('is-active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (moreBtn) moreBtn.classList.toggle('is-active', !!$('.slh-more-menu .is-active', header));
  }

  // ---------- auth ----------
  function businessPage() {
    try { return /^\/(business|business-dashboard|developers)(?:\/|$)/.test(location.pathname) || /(business|business-dashboard|developers)\.html$/.test(location.pathname); } catch (_) { return false; }
  }
  function businessToken() {
    try { return businessPage() ? (localStorage.getItem('sl_biz_token') || '') : ''; } catch (_) { return ''; }
  }
  function token() {
    try {
      if (businessToken()) return businessToken();
      if (window.SLAuth && typeof SLAuth.getToken === 'function') return SLAuth.getToken() || '';
      return localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token') || '';
    } catch (_) { return ''; }
  }
  function authed() {
    if (businessToken()) return true;
    try { if (window.SLAuth && typeof SLAuth.isAuthed === 'function') return !!SLAuth.isAuthed(); } catch (_) {}
    return !!token();
  }
  function user() {
    try {
      if (businessToken()) {
        var biz = window.SLBizAccess && typeof SLBizAccess.user === 'function' ? SLBizAccess.user() : null;
        if (biz) return { display_name: biz.venue_name || biz.email || 'Business account', email: biz.email, role: 'business', username: '' };
        return { display_name: 'Business account', role: 'business' };
      }
      if (window.SLAuth && typeof SLAuth.user === 'function') { var u = SLAuth.user(); if (u) return u.user || u; }
      var raw = localStorage.getItem('sl_user_cache') || localStorage.getItem('sl_user');
      if (raw) { var p = JSON.parse(raw); return (p && (p.user || p)) || null; }
    } catch (_) {}
    return null;
  }
  function nameOf(u) { return (u && (u.display_name || u.displayName || u.username || (u.email ? String(u.email).split('@')[0] : ''))) || 'Your account'; }
  function initials(name) {
    var parts = String(name || '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || 'S').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
  }
  function safeImg(url) { return typeof url === 'string' && /^(https:\/\/|\/(?!\/)|data:image\/)/i.test(url) ? url : ''; }
  var lastKey = null;
  function renderAuth() {
    if (!header) return;
    var on = authed(), u = on ? user() : null;
    var isAdmin = !!(u && (u.role === 'admin' || u.is_admin === true));
    var name = nameOf(u), handle = u && u.username ? '@' + u.username : 'View profile';
    var img = u && safeImg(u.avatar_url || u.avatarUrl);
    var key = [on, name, handle, img, isAdmin].join('|');
    header.setAttribute('data-slh-auth', on ? 'in' : 'out');
    root.classList.toggle('slh-authed', on);
    // One auth state for the whole page: the home hero's member variant follows the header.
    root.classList.toggle('sl-home-member', on);
    if (key === lastKey) return;
    lastKey = key;
    $$('[data-slh-signin]', header).forEach(function (el) { el.hidden = on; });
    $$('[data-slh-account]', header).forEach(function (el) { el.hidden = !on; });
    $$('[data-slh-bell]', header).forEach(function (el) { el.hidden = !on || !!businessToken() && !(localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token')); });
    $$('[data-slh-member]').forEach(function (el) { el.hidden = !on; });
    $$('[data-slh-guest]').forEach(function (el) { el.hidden = on; });
    $$('[data-slh-admin]').forEach(function (el) { el.hidden = !isAdmin; });
    $$('[data-slh-name]').forEach(function (el) { el.textContent = name; });
    $$('[data-slh-handle]').forEach(function (el) { el.textContent = handle; });
    $$('[data-slh-avatar]').forEach(function (el) {
      el.innerHTML = img ? '<img src="' + esc(img) + '" alt="" referrerpolicy="no-referrer" decoding="async">' : esc(initials(name));
      var pic = el.querySelector('img');
      if (pic) pic.addEventListener('error', function () { el.textContent = initials(name); }, {once: true});
    });
    if (acctBtn) acctBtn.setAttribute('aria-label', on ? 'Account menu for ' + name + (isAdmin ? ' (admin)' : '') : 'Your account');
    if (!on) { closePop(); }
  }
  function logout() {
    var done = function () { try { window.dispatchEvent(new CustomEvent('sl:logout')); } catch (_) {} location.href = '/'; };
    if (window.SLAuth && typeof SLAuth.logout === 'function') { Promise.resolve(SLAuth.logout()).catch(function () {}).then(done); return; }
    try { ['sl_auth_token', 'sl_jwt_token', 'sl_user', 'sl_user_cache', 'sl_biz_token'].forEach(function (k) { localStorage.removeItem(k); }); } catch (_) {}
    done();
  }

  // ---------- popovers (More, account) ----------
  function items(menu) { return $$('a[href], button:not([disabled])', menu).filter(function (el) { return !el.closest('[hidden]'); }); }
  function openMenu(btn, menu, focusFirst) {
    if (openPop && openPop.menu !== menu) closePop();
    menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); openPop = {btn: btn, menu: menu};
    if (focusFirst) { var list = items(menu); if (list[0]) list[0].focus(); }
  }
  function closePop(restore) {
    if (!openPop) return;
    var p = openPop; openPop = null;
    p.menu.hidden = true; p.btn.setAttribute('aria-expanded', 'false');
    if (restore) p.btn.focus();
  }
  function wireMenu(btn, menu) {
    if (!btn || !menu) return;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (btn === acctBtn && mobile()) { openDrawer(btn); return; }
      if (openPop && openPop.menu === menu) closePop(); else openMenu(btn, menu, e.detail === 0);
    });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (btn === acctBtn && mobile()) return; openMenu(btn, menu, true); }
    });
    menu.addEventListener('keydown', function (e) {
      var list = items(menu), i = list.indexOf(doc.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var n = list.length; if (!n) return;
        list[(i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n].focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault(); (e.key === 'Home' ? list[0] : list[list.length - 1]).focus();
      } else if (e.key === 'Tab') {
        closePop();
      }
    });
  }

  // ---------- drawer ----------
  function focusables(el) { return $$('a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])', el).filter(function (x) { return !x.closest('[hidden]') && x.offsetParent !== null; }); }
  function openDrawer(from) {
    if (!drawer) return;
    closePop(); closeSearch();
    lastFocus = from || doc.activeElement;
    drawer.hidden = false; scrim.hidden = false;
    // next frame so the transition runs from the off-canvas position
    var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (cb) { return setTimeout(cb, 16); };
    raf(function () { raf(function () { drawer.classList.add('is-open'); scrim.classList.add('is-open'); }); });
    root.classList.add('slh-lock');
    $$('[data-slh-menu]', header).forEach(function (b) { b.setAttribute('aria-expanded', 'true'); });
    if (acctBtn) acctBtn.setAttribute('aria-expanded', 'true');
    var close = $('[data-slh-close]', drawer); if (close) close.focus({preventScroll: true});
  }
  function closeDrawer(restore) {
    if (!drawer || drawer.hidden) return;
    drawer.classList.remove('is-open'); scrim.classList.remove('is-open');
    root.classList.remove('slh-lock');
    $$('[data-slh-menu]', header).forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
    if (acctBtn) acctBtn.setAttribute('aria-expanded', 'false');
    var finish = function () { if (!drawer.classList.contains('is-open')) { drawer.hidden = true; scrim.hidden = true; } };
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) finish(); else setTimeout(finish, 320);
    if (restore !== false && lastFocus && lastFocus.focus) lastFocus.focus({preventScroll: true});
  }

  // ---------- search ----------
  function searchSlot() { return $('[data-slh-search]', header); }
  function searchInput() { var s = searchSlot(); return s && $('.slus-input', s); }
  function syncSearchReady() {
    var slot = searchSlot();
    if (slot) slot.classList.toggle('slh-search--ready', !!$('.sl-universal-search', slot));
  }
  function openSearch() {
    var input = searchInput();
    if (!input) { location.href = '/explore'; return; }
    closePop();
    header.classList.add('slh--searching');
    $$('[data-slh-search-open]', header).forEach(function (b) { b.setAttribute('aria-expanded', 'true'); });
    input.focus();
  }
  function closeSearch() {
    if (!header || !header.classList.contains('slh--searching')) return;
    header.classList.remove('slh--searching');
    $$('[data-slh-search-open]', header).forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
    var input = searchInput(); if (input) input.blur();
  }

  // ---------- concierge ----------
  function wireConcierge(btn) {
    btn.addEventListener('click', function (e) {
      closeDrawer(false);
      // The shared Concierge loader handles [data-sl-concierge] clicks; without it, open the page that hosts it.
      if (!window.__SL_PHASE8D_RECOVERY__ && !window.SLConcierge) { e.preventDefault(); location.href = '/explore?ask='; }
    });
  }

  // ---------- scroll state ----------
  function watchScroll() {
    var ticking = false;
    function apply() { ticking = false; header.classList.toggle('slh--scrolled', (window.scrollY || root.scrollTop || 0) > 4); }
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(apply); } }, {passive: true});
    apply();
  }

  function skipTarget() {
    var main = $('main') || $('#main') || $('[role="main"]');
    var link = $('[data-slh-skip]', header);
    if (!link) return;
    if (!main) { link.hidden = true; return; }
    if (!main.id) main.id = 'slMain';
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    link.setAttribute('href', '#' + main.id);
  }

  function init() {
    header = doc.getElementById('slHeader');
    if (!header || header.__slh) return;
    header.__slh = true;
    drawer = doc.getElementById('slhDrawer');
    scrim = $('[data-slh-scrim]');
    // Fixed overlays must not live inside transformed or overflow-clipped page shells.
    if (scrim && scrim.parentNode !== doc.body) doc.body.appendChild(scrim);
    if (drawer && drawer.parentNode !== doc.body) doc.body.appendChild(drawer);
    moreBtn = doc.getElementById('slhMoreBtn'); moreMenu = doc.getElementById('slhMoreMenu');
    acctBtn = doc.getElementById('slhAccountBtn'); acctMenu = doc.getElementById('slhAccountMenu');
    markActive(); skipTarget(); renderAuth(); watchScroll(); syncSearchReady();

    wireMenu(moreBtn, moreMenu); wireMenu(acctBtn, acctMenu);
    $$('[data-slh-menu]', header).forEach(function (b) { b.addEventListener('click', function () { openDrawer(b); }); });
    if (drawer) {
      $$('[data-slh-close]', drawer).forEach(function (b) { b.addEventListener('click', function () { closeDrawer(); }); });
      drawer.addEventListener('click', function (e) { var a = e.target.closest('a[href]'); if (a) closeDrawer(false); });
      drawer.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
        if (e.key !== 'Tab') return;
        var f = focusables(drawer); if (!f.length) return;
        if (e.shiftKey && doc.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && doc.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      });
    }
    if (scrim) scrim.addEventListener('click', function () { closeDrawer(); });
    $$('[data-slh-logout]').forEach(function (b) { b.addEventListener('click', function (e) { e.preventDefault(); logout(); }); });
    $$('[data-slh-concierge]').forEach(wireConcierge);
    $$('[data-slh-search-open]', header).forEach(function (b) { b.addEventListener('click', openSearch); });
    $$('[data-slh-search-cancel]', header).forEach(function (b) { b.addEventListener('click', closeSearch); });
    var fallback = $('[data-slh-search-fallback]', header);
    if (fallback) fallback.addEventListener('click', function (e) { var i = searchInput(); if (i) { e.preventDefault(); i.focus(); } });
    var slot = searchSlot();
    if (slot && window.MutationObserver) new MutationObserver(syncSearchReady).observe(slot, {childList: true});
    // The bell works everywhere: pages with the social layer bind it to the drawer; others go to the feed.
    var bell = $('[data-slh-bell]', header);
    if (bell) bell.addEventListener('click', function () { if (!bell.hasAttribute('data-slh-bound')) location.href = '/social-feed#notifications'; });

    doc.addEventListener('click', function (e) {
      if (openPop && !openPop.menu.contains(e.target) && !openPop.btn.contains(e.target)) closePop();
      if (header.classList.contains('slh--searching') && !header.contains(e.target)) closeSearch();
    });
    doc.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (openPop) { closePop(true); return; }
      if (header.classList.contains('slh--searching')) closeSearch();
    });
    var mq = window.matchMedia && window.matchMedia('(max-width: 899px)');
    var onMq = function () { if (!mobile()) closeDrawer(false); closePop(); closeSearch(); };
    if (mq) { if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq); }

    ['sl-auth-changed', 'sl-auth-change', 'sl-auth-ready', 'sl:logout'].forEach(function (t) {
      window.addEventListener(t, renderAuth); doc.addEventListener(t, renderAuth);
    });
    window.addEventListener('storage', function (e) { if (!e.key || /^sl_(jwt_token|auth_token|user|user_cache|biz_token)$/.test(e.key)) renderAuth(); });
    window.addEventListener('pageshow', function () { closeDrawer(false); renderAuth(); });
  }

  window.SLHeader = {
    open: openDrawer, close: closeDrawer, refresh: renderAuth, openSearch: openSearch,
    // Used by the social layer to attach the notifications drawer to the header bell.
    bell: function () { return header && $('[data-slh-bell]', header); },
    bellBadge: function () { return header && $('[data-slh-bell-badge]', header); }
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})();
