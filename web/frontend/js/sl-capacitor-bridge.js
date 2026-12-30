/**
 * SL Capacitor Bridge — runs only inside the native iOS/Android shell.
 *
 * Wires up (native only; the web build gets a harmless no-op shim):
 *   - Dark status bar + safe-area inset CSS variables (--sl-sat/sar/sab/sal)
 *   - Keyboard accessory bar (iOS) and keyboard height CSS variable
 *   - Native haptics on save / favorite / RSVP / bottom-tab taps
 *   - Native share sheet: window.SceneLinkNative.share() and navigator.share()
 *   - Native geolocation behind navigator.geolocation (Near me / Use my location)
 *   - Push notifications → POST /api/push/register-token (after sign-in, or via
 *     window.SceneLinkNative.enablePush() from a user action)
 *   - Offline banner + reconnect handling
 *   - Deep links / Universal Links, external links, Android back button
 *   - App lifecycle (re-check auth on resume)
 */
(function () {
  'use strict';
  var Cap = window.Capacitor;
  var SITE_ORIGIN = 'https://scenelink.app';

  function plugin(name) {
    try { return (Cap && Cap.Plugins && Cap.Plugins[name]) || null; } catch (_) { return null; }
  }
  function safeCall(fn) { try { var r = fn(); if (r && r.catch) r.catch(function () {}); return r; } catch (_) { return null; } }

  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) {
    // Web browser / installed PWA: expose no-op shims so callers never crash.
    var webShare = function (opts) {
      opts = opts || {};
      if (navigator.share) return navigator.share(opts).then(function () { return { shared: true }; });
      if (opts.url && navigator.clipboard) {
        return navigator.clipboard.writeText(opts.url).then(function () { return { shared: false, copied: true }; });
      }
      return Promise.resolve({ shared: false });
    };
    window.SLNative = { isNative: false, share: webShare, haptic: function () { return Promise.resolve(); } };
    window.SceneLinkNative = window.SLNative;
    return;
  }

  var platform = (Cap.getPlatform && Cap.getPlatform()) || 'ios';
  var root = document.documentElement;
  root.classList.add('sl-native', 'sl-native-' + platform);

  var SLNative = {
    isNative: true,
    platform: platform,
    ready: false,
    pushToken: null,
    appVersion: null,
    online: navigator.onLine !== false
  };
  window.SLNative = SLNative;
  window.SceneLinkNative = SLNative;

  function onReady(fn) {
    if (document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  }
  onReady(function () { document.body.classList.add('sl-native', 'sl-native-' + platform); });

  // ── Styles: safe areas, offline banner ─────────────────────────────
  (function injectStyles() {
    var css =
      'html.sl-native{--sl-sat:env(safe-area-inset-top,0px);--sl-sar:env(safe-area-inset-right,0px);' +
      '--sl-sab:env(safe-area-inset-bottom,0px);--sl-sal:env(safe-area-inset-left,0px);--sl-keyboard:0px;' +
      '-webkit-tap-highlight-color:transparent;}' +
      'html.sl-native body{-webkit-touch-callout:none;}' +
      'html.sl-native input,html.sl-native textarea,html.sl-native select,html.sl-native [contenteditable]{-webkit-touch-callout:default;}' +
      '#slNativeOffline{position:fixed;left:50%;transform:translateX(-50%) translateY(-140%);' +
      'top:calc(var(--sl-sat,0px) + 10px);z-index:2147483000;display:flex;align-items:center;gap:8px;' +
      'max-width:calc(100vw - 32px);padding:9px 16px;border-radius:999px;font:600 13.5px/1.3 system-ui,-apple-system,sans-serif;' +
      'color:#f5f5f7;background:rgba(24,24,30,.96);border:1px solid rgba(212,175,55,.55);' +
      'box-shadow:0 8px 24px rgba(0,0,0,.45);transition:transform .28s ease,opacity .28s ease;opacity:0;pointer-events:none;}' +
      '#slNativeOffline.is-visible{transform:translateX(-50%) translateY(0);opacity:1;}' +
      '#slNativeOffline .sl-native-dot{width:8px;height:8px;border-radius:50%;background:#f0b429;flex:none;}' +
      '#slNativeOffline.is-online{border-color:rgba(74,222,128,.6);}#slNativeOffline.is-online .sl-native-dot{background:#4ade80;}' +
      '@media (prefers-reduced-motion:reduce){#slNativeOffline{transition:none;}}';
    var s = document.createElement('style');
    s.id = 'sl-native-styles';
    s.textContent = css;
    (document.head || root).appendChild(s);
  })();

  // ── Status bar: light text on SceneLink's dark background ──────────
  (function statusBar() {
    var S = plugin('StatusBar');
    if (!S) return;
    // Capacitor style "DARK" = light text for dark backgrounds.
    safeCall(function () { return S.setStyle && S.setStyle({ style: 'DARK' }); });
    if (platform === 'android') {
      safeCall(function () { return S.setBackgroundColor && S.setBackgroundColor({ color: '#0B0B0F' }); });
    }
    safeCall(function () { return S.setOverlaysWebView && S.setOverlaysWebView({ overlay: false }); });
  })();

  // ── Keyboard: keep the iOS accessory bar (Done / arrows) visible ────
  (function keyboard() {
    var K = plugin('Keyboard');
    if (!K || !K.addListener) return;
    if (platform === 'ios') {
      safeCall(function () { return K.setAccessoryBarVisible && K.setAccessoryBarVisible({ isVisible: true }); });
      safeCall(function () { return K.setStyle && K.setStyle({ style: 'DARK' }); });
    }
    K.addListener('keyboardWillShow', function (info) {
      root.classList.add('sl-keyboard-open');
      root.style.setProperty('--sl-keyboard', ((info && info.keyboardHeight) || 0) + 'px');
    });
    K.addListener('keyboardWillHide', function () {
      root.classList.remove('sl-keyboard-open');
      root.style.setProperty('--sl-keyboard', '0px');
    });
  })();

  // ── Haptics ────────────────────────────────────────────────────────
  var lastHaptic = 0;
  SLNative.haptic = function (kind) {
    var H = plugin('Haptics');
    if (!H) return Promise.resolve();
    var now = Date.now();
    if (now - lastHaptic < 60) return Promise.resolve();
    lastHaptic = now;
    try {
      if (kind === 'success' && H.notification) return Promise.resolve(H.notification({ type: 'SUCCESS' })).catch(function () {});
      if (kind === 'selection' && H.selectionChanged) return Promise.resolve(H.selectionChanged()).catch(function () {});
      if (H.impact) return Promise.resolve(H.impact({ style: kind === 'heavy' ? 'MEDIUM' : 'LIGHT' })).catch(function () {});
    } catch (_) {}
    return Promise.resolve();
  };

  var HAPTIC_SELECTOR = [
    '[data-sl-action="save"]', '[data-sl-action="add-to-list"]', '[data-action="save"]',
    '[data-action="favorite"]', '[data-action="save-to-list"]', '[data-action="save-list"]',
    '[data-save]', '[data-save-venue]', '[data-fav-btn]', '[data-rsvp]',
    '[aria-label*="Save" i]', '[aria-label*="Favorite" i]', '[aria-label*="Favourite" i]',
    '.sl-bottom-tabs a', '[data-vote]', '[data-plan-vote]'
  ].join(',');

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var hit = t.closest(HAPTIC_SELECTOR);
    if (!hit || hit.disabled || hit.getAttribute('aria-disabled') === 'true') return;
    var isTab = hit.matches('.sl-bottom-tabs a');
    SLNative.haptic(isTab ? 'selection' : 'light');
  }, true);

  // ── Native share sheet ─────────────────────────────────────────────
  var webNavigatorShare = typeof navigator.share === 'function' ? navigator.share.bind(navigator) : null;
  function absoluteUrl(u) {
    if (!u) return undefined;
    try { return new URL(u, SITE_ORIGIN + '/').href; } catch (_) { return undefined; }
  }
  SLNative.share = function (opts) {
    opts = opts || {};
    var Share = plugin('Share');
    var payload = { title: opts.title || 'SceneLink', text: opts.text || undefined, url: absoluteUrl(opts.url), dialogTitle: opts.dialogTitle || undefined };
    if (!payload.url && !payload.text) payload.text = payload.title;
    if (Share && Share.share) {
      return Promise.resolve(Share.share(payload)).then(function (r) {
        return { shared: true, activityType: r && r.activityType };
      }).catch(function (err) {
        var msg = String((err && err.message) || err || '');
        if (/cancel/i.test(msg)) { var e = new Error('Share canceled'); e.name = 'AbortError'; throw e; }
        throw err;
      });
    }
    if (webNavigatorShare) return webNavigatorShare(opts).then(function () { return { shared: true }; });
    return Promise.resolve({ shared: false });
  };
  // Route existing "More…" / share buttons that call navigator.share() to the native sheet.
  if (plugin('Share')) {
    try {
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        writable: true,
        value: function (data) { return SLNative.share(data || {}); }
      });
      Object.defineProperty(navigator, 'canShare', { configurable: true, writable: true, value: function () { return true; } });
    } catch (_) {}
  }

  // ── Geolocation: native permission prompt + CoreLocation ────────────
  (function geolocation() {
    var G = plugin('Geolocation');
    if (!G || !G.getCurrentPosition || !navigator.geolocation) return;
    var watches = {}, nextWatch = 1;
    function toPos(p) {
      var c = (p && p.coords) || {};
      return {
        coords: {
          latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy,
          altitude: c.altitude == null ? null : c.altitude,
          altitudeAccuracy: c.altitudeAccuracy == null ? null : c.altitudeAccuracy,
          heading: c.heading == null ? null : c.heading,
          speed: c.speed == null ? null : c.speed
        },
        timestamp: (p && p.timestamp) || Date.now()
      };
    }
    function toErr(e) {
      var msg = String((e && e.message) || e || '');
      var denied = /denied|permission/i.test(msg);
      return { code: denied ? 1 : 2, message: msg || 'Location unavailable', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
    }
    function nativeOptions(o) {
      o = o || {};
      return {
        enableHighAccuracy: !!o.enableHighAccuracy,
        timeout: typeof o.timeout === 'number' && isFinite(o.timeout) ? o.timeout : 15000,
        maximumAge: typeof o.maximumAge === 'number' ? o.maximumAge : 0
      };
    }
    var geo = navigator.geolocation;
    try {
      geo.getCurrentPosition = function (success, error, options) {
        Promise.resolve(G.getCurrentPosition(nativeOptions(options)))
          .then(function (p) { if (typeof success === 'function') success(toPos(p)); })
          .catch(function (e) { if (typeof error === 'function') error(toErr(e)); });
      };
      geo.watchPosition = function (success, error, options) {
        var id = nextWatch++;
        watches[id] = null;
        Promise.resolve(G.watchPosition(nativeOptions(options), function (p, err) {
          if (err) { if (typeof error === 'function') error(toErr(err)); }
          else if (p && typeof success === 'function') success(toPos(p));
        })).then(function (cbId) {
          if (id in watches) watches[id] = cbId; else safeCall(function () { return G.clearWatch({ id: cbId }); });
        }).catch(function (e) { if (typeof error === 'function') error(toErr(e)); });
        return id;
      };
      geo.clearWatch = function (id) {
        var cbId = watches[id];
        delete watches[id];
        if (cbId != null) safeCall(function () { return G.clearWatch({ id: cbId }); });
      };
    } catch (_) {}
  })();

  // ── Offline banner & reconnect ─────────────────────────────────────
  var banner = null, hideTimer = null, wasOffline = false;
  function showBanner(online) {
    onReady(function () {
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'slNativeOffline';
        banner.setAttribute('role', 'status');
        banner.setAttribute('aria-live', 'polite');
        banner.innerHTML = '<span class="sl-native-dot" aria-hidden="true"></span><span class="sl-native-text"></span>';
        document.body.appendChild(banner);
      }
      clearTimeout(hideTimer);
      banner.querySelector('.sl-native-text').textContent = online
        ? 'Back online'
        : 'You\u2019re offline \u2014 some features are limited';
      banner.classList.toggle('is-online', !!online);
      banner.classList.add('is-visible');
      if (online) hideTimer = setTimeout(function () { banner.classList.remove('is-visible'); }, 2200);
    });
  }
  function setOnline(online) {
    online = !!online;
    if (online === SLNative.online) return;
    SLNative.online = online;
    root.classList.toggle('sl-offline', !online);
    if (!online) { wasOffline = true; showBanner(false); }
    else if (wasOffline) {
      wasOffline = false;
      showBanner(true);
      window.dispatchEvent(new CustomEvent('sl-native-online'));
      // Refresh data that failed while offline, without interrupting typing.
      var ae = document.activeElement;
      var typing = ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
      if (window.SLApi && window.SLApi.me) window.SLApi.me().catch(function () {});
      if (!typing && /\/offline\.html$/.test(location.pathname)) location.replace('/');
    }
  }
  (function network() {
    var N = plugin('Network');
    window.addEventListener('offline', function () { setOnline(false); });
    window.addEventListener('online', function () { setOnline(true); });
    if (N && N.getStatus) {
      Promise.resolve(N.getStatus()).then(function (s) {
        if (s && s.connected === false) { SLNative.online = true; setOnline(false); }
      }).catch(function () {});
    }
    if (N && N.addListener) {
      N.addListener('networkStatusChange', function (s) { setOnline(s && s.connected); });
    }
    if (navigator.onLine === false) { SLNative.online = true; setOnline(false); }
  })();

  // ── Push notifications ─────────────────────────────────────────────
  function authToken() { try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; } }

  function sendTokenWhenReady() {
    if (!SLNative.pushToken) return;
    if (!authToken()) return; // wait until the user signs in
    if (window.SLApi && window.SLApi.registerPushToken) {
      window.SLApi.registerPushToken(SLNative.pushToken, platform === 'ios' ? 'ios' : 'android', null, SLNative.appVersion)
        .then(function () { SLNative.pushRegistered = true; })
        .catch(function (e) { console.warn('[native] push register err', e && e.message); });
    } else {
      setTimeout(sendTokenWhenReady, 400);
    }
  }
  window.addEventListener('sl-auth-ready', sendTokenWhenReady);

  var pushListenersAdded = false;
  function addPushListeners(P) {
    if (pushListenersAdded) return;
    pushListenersAdded = true;
    P.addListener('registration', function (token) {
      var raw = token && (token.value || token.token);
      if (!raw) return;
      SLNative.pushToken = raw;
      sendTokenWhenReady();
    });
    P.addListener('registrationError', function (err) { console.warn('[native] push registration error', err); });
    P.addListener('pushNotificationReceived', function (n) {
      var title = (n && (n.title || (n.notification && n.notification.title))) || 'SceneLink';
      var body = (n && (n.body || (n.notification && n.notification.body))) || '';
      if (typeof window.SLToast === 'function') window.SLToast(title + (body ? ' \u2014 ' + body : ''), 3500, 'success');
    });
    P.addListener('pushNotificationActionPerformed', function (a) {
      var data = (a && a.notification && a.notification.data) || {};
      var target = null;
      if (data.url) target = data.url;
      else if (data.type === 'message' && data.user_id) target = '/messages.html?user=' + encodeURIComponent(data.user_id);
      else if (data.type === 'friend_request') target = '/profile.html#friends';
      else if (data.type === 'plan_invite') target = '/plan-with-friends.html';
      if (target) openInApp(target);
    });
  }

  // Ask for permission only from a user action (Apple discourages prompts at launch).
  SLNative.enablePush = function () {
    var P = plugin('PushNotifications');
    if (!P) return Promise.resolve({ granted: false, reason: 'unavailable' });
    addPushListeners(P);
    return Promise.resolve(P.requestPermissions()).then(function (result) {
      var granted = result && (result.receive === 'granted' || result.receive === 'prompt-with-rationale');
      if (granted) return Promise.resolve(P.register()).then(function () { return { granted: true }; });
      return { granted: false, reason: (result && result.receive) || 'denied' };
    }).catch(function (e) { return { granted: false, reason: String((e && e.message) || e) }; });
  };

  function registerPushIfAlreadyAllowed() {
    var P = plugin('PushNotifications');
    if (!P || !P.checkPermissions) return;
    addPushListeners(P);
    Promise.resolve(P.checkPermissions()).then(function (result) {
      if (result && result.receive === 'granted') P.register();
    }).catch(function () {});
  }

  SLNative.unregisterPush = function () {
    if (!SLNative.pushToken) return Promise.resolve();
    if (window.SLApi && window.SLApi.unregisterPushToken) {
      return window.SLApi.unregisterPushToken(SLNative.pushToken).catch(function () {});
    }
    return Promise.resolve();
  };
  window.SLPush = { unregister: SLNative.unregisterPush, enable: SLNative.enablePush };

  // ── Links: keep SceneLink pages in the app, send others to Safari ───
  function openInApp(url) {
    try {
      var u = new URL(url, location.href);
      var path;
      if (u.protocol === 'scenelink:') {
        // scenelink://venues/slug → /venues/slug
        path = '/' + (u.hostname ? u.hostname + u.pathname : u.pathname).replace(/^\/+/, '') + u.search + u.hash;
      } else {
        path = u.pathname + u.search + u.hash;
      }
      if (path && path !== location.pathname + location.search + location.hash) location.href = path;
      else if (u.hash) location.hash = u.hash;
    } catch (_) {}
  }
  function isSceneLinkHost(h) { return h === 'scenelink.app' || h === 'www.scenelink.app'; }

  document.addEventListener('click', function (ev) {
    if (ev.defaultPrevented || ev.button !== 0) return;
    var a = ev.target && ev.target.closest && ev.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (!/^https?:/i.test(href) && !/^scenelink:/i.test(href)) return;
    var u;
    try { u = new URL(href, location.href); } catch (_) { return; }
    if (u.protocol === 'scenelink:' || isSceneLinkHost(u.hostname)) {
      if (a.target === '_blank') {
        ev.preventDefault();
        openInApp(u.href);
      }
      return;
    }
    // External site (venue website, reservations, maps): open in the system browser.
    ev.preventDefault();
    window.open(u.href, '_blank', 'noopener');
  }, false);

  (function appLinks() {
    var A = plugin('App');
    if (!A || !A.addListener) return;
    A.addListener('appUrlOpen', function (event) { if (event && event.url) openInApp(event.url); });
    if (A.getLaunchUrl) {
      Promise.resolve(A.getLaunchUrl()).then(function (r) { if (r && r.url) openInApp(r.url); }).catch(function () {});
    }
    if (platform === 'android') {
      A.addListener('backButton', function (ev) {
        if (ev && ev.canGoBack) history.back();
        else if (history.length > 1) history.back();
        else A.exitApp();
      });
    }
    A.addListener('appStateChange', function (state) {
      if (state && state.isActive) {
        if (window.SLApi && window.SLApi.me) window.SLApi.me().catch(function () {});
        sendTokenWhenReady();
      }
    });
  })();

  // ── Kick off ───────────────────────────────────────────────────────
  function getAppVersion() {
    var A = plugin('App');
    if (!A || !A.getInfo) return Promise.resolve(null);
    return Promise.resolve(A.getInfo()).then(function (info) {
      SLNative.appVersion = info && (info.version || info.build) || null;
      return SLNative.appVersion;
    }).catch(function () { return null; });
  }

  getAppVersion().then(function () {
    SLNative.ready = true;
    registerPushIfAlreadyAllowed();
    var Splash = plugin('SplashScreen');
    if (Splash && Splash.hide) safeCall(function () { return Splash.hide({ fadeOutDuration: 250 }); });
    window.dispatchEvent(new CustomEvent('sl-native-ready', { detail: SLNative }));
  });
})();
