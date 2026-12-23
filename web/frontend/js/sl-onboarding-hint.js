/**
 * SceneLink — Post-Onboarding Quick Hint
 * Shows a subtle, dismissible "3 quick next steps" card AFTER the main
 * onboarding flow completes (sl_onboarded === '1'). Guides users to
 * save, create lists, and invite friends. Fires only on discovery pages.
 */
(function () {
  'use strict';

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
  var HINT_KEY = 'sl_hint_v1_dismissed';
  var ONBOARDED_KEY = 'sl_onboarded';
  var SHOW_ON = /^\/(index\.html|explore\.html|nightlife\.html|$)/;

  function isLoggedIn() {
    try {
      if (window.SLApi && window.SLApi.isLoggedIn && window.SLApi.isLoggedIn()) return true;
      if (window.SLAuth && window.SLAuth.isAuthed && window.SLAuth.isAuthed()) return true;
      return !!(localStorage.getItem('sl_jwt_v2') || localStorage.getItem('sl_jwt_token'));
    } catch (_) { return false; }
  }

  function shouldShow() {
    try {
      if (localStorage.getItem(SLScope.key(HINT_KEY)) === '1') return false;
      // Only after main onboarding finished
      if (localStorage.getItem(SLScope.key(ONBOARDED_KEY)) !== '1') return false;
    } catch (_) { return false; }
    if (!isLoggedIn()) return false;
    var path = window.location.pathname;
    if (path === '/' || path === '') return true;
    return SHOW_ON.test(path);
  }

  function markDismissed() {
    try { localStorage.setItem(SLScope.key(HINT_KEY), '1'); } catch (_) {}
  }

  function closeCard() {
    var el = document.getElementById('sl-hint-card');
    if (!el) return;
    el.style.animation = 'sl-hint-out 0.25s ease-in forwards';
    setTimeout(function () { if (el && el.parentNode) el.parentNode.removeChild(el); }, 260);
    markDismissed();
  }

  function show() {
    if (document.getElementById('sl-hint-card')) return;
    var wrap = document.createElement('div');
    wrap.id = 'sl-hint-card';
    wrap.style.cssText =
      'position:fixed;bottom:24px;right:24px;width:340px;max-width:calc(100vw - 32px);' +
      'background:linear-gradient(180deg,#1a1f2e 0%,#0f1420 100%);' +
      'border:1px solid rgba(212,175,55,0.35);border-radius:16px;padding:18px;' +
      'z-index:9998;box-shadow:0 16px 48px rgba(0,0,0,0.5);color:#fff;' +
      'font-family:inherit;animation:sl-hint-in 0.4s cubic-bezier(0.22,1,0.36,1);';

    wrap.innerHTML =
      '<style>@keyframes sl-hint-in{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}' +
        '@keyframes sl-hint-out{from{opacity:1;transform:translateY(0)}to{opacity:0;transform:translateY(20px)}}' +
        '.sl-h-step{display:flex;align-items:flex-start;gap:10px;padding:8px 6px;border-radius:8px;cursor:pointer;text-decoration:none;color:inherit;transition:background 0.15s}' +
        '.sl-h-step:hover{background:rgba(212,175,55,0.06)}' +
        '.sl-h-num{flex-shrink:0;width:24px;height:24px;border-radius:50%;background:rgba(212,175,55,0.15);color:#D4AF37;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px}' +
        '.sl-h-step:hover .sl-h-num{background:#D4AF37;color:#000}</style>' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px;">' +
        '<div>' +
          '<div style="color:#D4AF37;font-size:10px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;margin-bottom:2px;">Next steps</div>' +
          '<div style="font-size:15px;font-weight:700;color:#fff;">Make SceneLink yours</div>' +
        '</div>' +
        '<button id="sl-h-close" aria-label="Dismiss" style="background:transparent;border:none;color:rgba(255,255,255,0.5);font-size:18px;cursor:pointer;padding:0;width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:6px;" onmouseover="this.style.background=\'rgba(255,255,255,0.1)\';this.style.color=\'#fff\'" onmouseout="this.style.background=\'transparent\';this.style.color=\'rgba(255,255,255,0.5)\'">&times;</button>' +
      '</div>' +
      '<div>' +
        '<a href="explore.html" class="sl-h-step">' +
          '<div class="sl-h-num">1</div>' +
          '<div><div style="font-size:12px;font-weight:600;color:#fff;">Save a venue</div>' +
          '<div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:1px;">Tap the heart on any spot</div></div>' +
        '</a>' +
        '<a href="my-lists.html" class="sl-h-step">' +
          '<div class="sl-h-num">2</div>' +
          '<div><div style="font-size:12px;font-weight:600;color:#fff;">Create your first list</div>' +
          '<div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:1px;">"Date night picks", "Best rooftops"\u2026</div></div>' +
        '</a>' +
        '<a href="plan-with-friends.html" class="sl-h-step">' +
          '<div class="sl-h-num">3</div>' +
          '<div><div style="font-size:12px;font-weight:600;color:#fff;">Invite a friend to plan</div>' +
          '<div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:1px;">SceneLink is better with your crew</div></div>' +
        '</a>' +
      '</div>' +
      '<button id="sl-h-gotit" style="width:100%;margin-top:12px;background:transparent;border:1px solid rgba(212,175,55,0.4);color:#D4AF37;font-weight:600;padding:9px;border-radius:10px;cursor:pointer;font-size:12px;font-family:inherit;transition:all 0.2s;" onmouseover="this.style.background=\'rgba(212,175,55,0.08)\'" onmouseout="this.style.background=\'transparent\'">Got it</button>';

    document.body.appendChild(wrap);
    document.getElementById('sl-h-close').addEventListener('click', closeCard);
    document.getElementById('sl-h-gotit').addEventListener('click', closeCard);
  }

  function init() {
    if (!shouldShow()) return;
    // Small delay so it doesn't fight with main onboarding teardown
    setTimeout(show, 1600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.SLHint = {
    show: function () { try { localStorage.removeItem(SLScope.key(HINT_KEY)); } catch (_) {} show(); },
    reset: function () { try { localStorage.removeItem(SLScope.key(HINT_KEY)); } catch (_) {} }
  };
})();