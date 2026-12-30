/* Phase 7D UI bundle - secondary deferred scripts */

/* === js/sl-notifications.js === */
/**
 * SceneLink Notifications
 * 
 * Non-intrusive, premium permission flow wrapping Notification API.
 * Triggers after meaningful user actions (not page load).
 */
(function(){
    'use strict';

    var DECISION_KEY = 'sl_notify_decision'; // 'granted' | 'denied' | 'deferred' | 'default'
    var TRIGGER_COUNT_KEY = 'sl_notify_trigger_count';
    var DEFER_UNTIL_KEY = 'sl_notify_defer_until';
    var MIN_TRIGGERS_BEFORE_PROMPT = 2;

    function hasSupport(){ return 'Notification' in window; }
    function currentBrowserPerm(){ return hasSupport() ? Notification.permission : 'unsupported'; }

    function getDecision(){
        var d = localStorage.getItem(DECISION_KEY);
        if (d) return d;
        return currentBrowserPerm(); // fall back to browser's view
    }

    function setDecision(d){
        localStorage.setItem(DECISION_KEY, d);
    }

    function shouldShowPrompt(){
        if (!hasSupport()) return false;
        var perm = currentBrowserPerm();
        if (perm === 'granted' || perm === 'denied') return false;
        var decision = localStorage.getItem(DECISION_KEY);
        if (decision === 'deferred') {
            var until = parseInt(localStorage.getItem(DEFER_UNTIL_KEY) || '0', 10);
            if (Date.now() < until) return false;
        }
        var count = parseInt(localStorage.getItem(TRIGGER_COUNT_KEY) || '0', 10);
        return count >= MIN_TRIGGERS_BEFORE_PROMPT;
    }

    function injectStyles(){
        if (document.getElementById('sl-notif-styles')) return;
        var css = `
        #sl-notif-prompt {
            position: fixed; bottom: 24px; right: 24px; z-index: 99990;
            width: 360px; max-width: calc(100vw - 32px);
            background: linear-gradient(135deg, rgba(20,20,20,0.97), rgba(10,10,10,0.99));
            border: 1px solid rgba(212,175,55,0.3); border-radius: 16px;
            padding: 20px 22px 18px; color: #fff;
            box-shadow: 0 16px 48px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.03) inset;
            animation: slnSlideUp 0.5s cubic-bezier(.2,.9,.25,1);
            backdrop-filter: blur(12px);
        }
        @keyframes slnSlideUp { from { opacity: 0; transform: translateY(30px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes slnSlideDown { to { opacity: 0; transform: translateY(30px); } }
        #sl-notif-prompt.closing { animation: slnSlideDown 0.3s forwards; }
        .sln-head {
            display: flex; align-items: center; gap: 12px; margin-bottom: 10px;
        }
        .sln-icon {
            width: 40px; height: 40px; border-radius: 12px;
            background: linear-gradient(135deg, rgba(212,175,55,0.2), rgba(184,134,11,0.1));
            display: flex; align-items: center; justify-content: center;
            color: #D4AF37; font-size: 18px;
        }
        .sln-title {
            font-size: 15px; font-weight: 700; color: #fff;
            letter-spacing: -0.01em;
        }
        .sln-sub {
            font-size: 12px; color: rgba(255,255,255,0.5);
            margin-top: 2px;
        }
        .sln-body {
            font-size: 13px; color: rgba(255,255,255,0.75);
            line-height: 1.5; margin-bottom: 14px;
        }
        .sln-actions {
            display: flex; gap: 8px; justify-content: flex-end;
        }
        .sln-btn {
            padding: 8px 14px; border-radius: 8px;
            font-size: 12px; font-weight: 600; cursor: pointer;
            border: none; transition: all 0.2s;
        }
        .sln-btn-primary {
            background: linear-gradient(135deg, #D4AF37, #b8860b);
            color: #000;
        }
        .sln-btn-primary:hover { transform: translateY(-1px); }
        .sln-btn-ghost {
            background: rgba(255,255,255,0.04); color: rgba(255,255,255,0.6);
            border: 1px solid rgba(255,255,255,0.08);
        }
        .sln-btn-ghost:hover { background: rgba(255,255,255,0.08); color: #fff; }
        .sln-close {
            position: absolute; top: 8px; right: 8px;
            width: 24px; height: 24px; border-radius: 50%;
            background: transparent; color: rgba(255,255,255,0.4);
            border: none; font-size: 14px; cursor: pointer;
        }
        .sln-close:hover { color: #fff; }
        @media (max-width: 480px) {
            #sl-notif-prompt { bottom: 12px; right: 12px; left: 12px; width: auto; }
        }
        `;
        var s = document.createElement('style');
        s.id = 'sl-notif-styles';
        s.textContent = css;
        document.head.appendChild(s);
    }

    function showPrompt(options){
        if (!hasSupport()) return Promise.reject(new Error('Notifications not supported'));
        options = options || {};
        injectStyles();
        // Remove any existing prompt
        var existing = document.getElementById('sl-notif-prompt');
        if (existing) existing.remove();

        return new Promise(function(resolve){
            var el = document.createElement('div');
            el.id = 'sl-notif-prompt';
            el.innerHTML = `
                <button class="sln-close" aria-label="Close">×</button>
                <div class="sln-head">
                    <div class="sln-icon"><i class="fas fa-bell"></i></div>
                    <div>
                        <div class="sln-title">${options.title || 'Stay in the loop'}</div>
                        <div class="sln-sub">SceneLink alerts · Free · No spam</div>
                    </div>
                </div>
                <div class="sln-body">${options.body || "Get notified about Tonight's Picks, friends' plans, and exclusive deals near you. You can turn this off anytime."}</div>
                <div class="sln-actions">
                    <button class="sln-btn sln-btn-ghost" data-action="defer">Not now</button>
                    <button class="sln-btn sln-btn-primary" data-action="allow"><i class="fas fa-bell"></i> Allow</button>
                </div>
            `;
            document.body.appendChild(el);

            function close(){
                el.classList.add('closing');
                setTimeout(function(){ if (el.parentNode) el.parentNode.removeChild(el); }, 300);
            }

            el.querySelector('[data-action="allow"]').addEventListener('click', function(){
                request().then(function(result){
                    close();
                    resolve(result);
                }).catch(function(){ close(); resolve('default'); });
            });

            el.querySelector('[data-action="defer"]').addEventListener('click', function(){
                setDecision('deferred');
                // Don't re-prompt for 7 days
                localStorage.setItem(DEFER_UNTIL_KEY, String(Date.now() + 7 * 24 * 3600 * 1000));
                if (window.SLAnalytics) SLAnalytics.track('notification_deferred');
                close();
                resolve('deferred');
            });

            el.querySelector('.sln-close').addEventListener('click', function(){
                setDecision('deferred');
                localStorage.setItem(DEFER_UNTIL_KEY, String(Date.now() + 3 * 24 * 3600 * 1000));
                close();
                resolve('dismissed');
            });
        });
    }

    function request(){
        if (!hasSupport()) return Promise.reject(new Error('Notifications not supported'));
        return Notification.requestPermission().then(function(perm){
            setDecision(perm);
            if (window.SLAnalytics) SLAnalytics.track('notification_permission', { result: perm });
            if (perm === 'granted') {
                // Send welcome notification
                try {
                    new Notification('SceneLink alerts enabled', {
                        body: "You'll get Tonight's Picks and friends' plans. Welcome!",
                        icon: '/assets/logo.png'
                    });
                } catch(_){}
            }
            return perm;
        });
    }

    function trigger(){
        // Called after meaningful action. Increments count, shows prompt if ready.
        if (!hasSupport()) return;
        if (currentBrowserPerm() !== 'default') return;
        var count = parseInt(localStorage.getItem(TRIGGER_COUNT_KEY) || '0', 10);
        count++;
        localStorage.setItem(TRIGGER_COUNT_KEY, String(count));
        if (shouldShowPrompt()) {
            showPrompt();
        }
    }

    // Expose
    window.SLNotifications = {
        request: request,
        showPrompt: showPrompt,
        trigger: trigger,
        getDecision: getDecision,
        shouldShow: shouldShowPrompt
    };

    // Auto-trigger on meaningful events
    function bindAutoTriggers(){
        // Listen for unified state events
        ['sl:saved', 'sl:plan-created', 'sl:checked-in'].forEach(function(evt){
            window.addEventListener(evt, function(){
                trigger();
            });
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindAutoTriggers);
    } else {
        bindAutoTriggers();
    }
})();

/* === js/sl-onboarding.js === */
/**
 * SceneLink Onboarding Flow
 * 
 * First-visit welcome modal with preference capture.
 * Integrates with SLState to personalize experience.
 * Shows only once (tracked via localStorage.sl_onboarded).
 */
(function(){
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
    var ONBOARDED_KEY = 'sl_onboarded';
    var PREFS_KEY = 'sl_user_preferences';
    var interrupted = false;
    // Explicit venue/auth flows take precedence for this visit, without marking
    // onboarding complete or changing the user's saved preferences.
    function interrupt(){
        interrupted = true;
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        overlay = null;
    }
    window.addEventListener('sl:explicit-modal', interrupt);
    function onInteraction(e){
        var target = e.target;
        if (!target || !target.closest || target.closest('#sl-ob-overlay')) return;
        if (target.closest('button, a[href], input, textarea, select, [contenteditable], [role="button"], [role="tab"]')) interrupt();
    }
    // Once a visitor starts navigating or editing, welcome can wait until a
    // future visit. Capture runs before click handlers open their own dialogs.
    document.addEventListener('click', onInteraction, true);
    document.addEventListener('focusin', onInteraction, true);

    function isSignedIn(){
        try {
            if (window.SLAuth && typeof window.SLAuth.isLoggedIn === 'function' && window.SLAuth.isLoggedIn()) return true;
        } catch (_) {}
        return SLScope.owner() !== 'guest';
    }
    function closeIfSignedIn(){
        if (!isSignedIn()) return;
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        overlay = null;
    }
    window.addEventListener('sl-auth-changed', closeIfSignedIn);
    window.addEventListener('sl-auth-ready', closeIfSignedIn);

    // Skip if already signed in, already onboarded/dismissed, OR on auth-only pages
    function shouldShow(){
        if (interrupted || isSignedIn() || document.querySelector('.sl-vd-overlay.sl-open, .sl-auth-overlay.open')) return false;
        var v = localStorage.getItem(SLScope.key(ONBOARDED_KEY));
        if (v === '1' || v === 'dismissed') return false;
        var path = window.location.pathname;
        // Don't show on business dashboard or plain auth pages
        if (/business\.html|\/business$/.test(path)) return false;
        return true;
    }

    // Inject styles
    function injectStyles(){
        if (document.getElementById('sl-ob-styles')) return;
        var css = `
        #sl-ob-overlay {
            position: fixed; inset: 0; z-index: 100000;
            background: rgba(4,5,7,0.38); backdrop-filter: blur(5px) saturate(1.2); -webkit-backdrop-filter: blur(5px) saturate(1.2);
            display: flex; align-items: center; justify-content: center;
            padding: 16px; animation: slobFade 0.35s ease;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        @keyframes slobFade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes slobRise { from { opacity: 0; transform: translateY(18px) scale(.98); } to { opacity: 1; transform: none; } }
        @keyframes slobStep { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: none; } }
        #sl-ob-modal {
            position: relative; width: 100%; max-width: 520px; box-sizing: border-box;
            background: radial-gradient(120% 60% at 50% -10%, rgba(212,175,55,0.16), transparent 62%), linear-gradient(180deg, rgba(26,28,34,0.62), rgba(9,10,13,0.66));
            -webkit-backdrop-filter: blur(22px) saturate(1.6); backdrop-filter: blur(22px) saturate(1.6);
            border: 1px solid rgba(236,206,112,0.34); border-radius: 22px;
            padding: 18px 28px 24px; color: #fff;
            box-shadow: 0 30px 80px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05), 0 0 48px rgba(212,175,55,0.12), inset 0 1px 0 rgba(255,255,255,0.16);
            animation: slobRise 0.45s cubic-bezier(.2,.9,.25,1);
            max-height: calc(100dvh - 32px); overflow-y: auto; overscroll-behavior: contain;
        }
        #sl-ob-modal *, #sl-ob-modal *::before { box-sizing: border-box; }
        .sl-ob-top { display: flex; align-items: center; gap: 14px; margin: 0 -10px 18px 0; }
        .sl-ob-progress { flex: 1; display: flex; gap: 6px; }
        .sl-ob-dot { flex: 1; height: 4px; background: rgba(255,255,255,0.1); border-radius: 4px; transition: background 0.3s; }
        .sl-ob-dot.active { background: linear-gradient(90deg, #D4AF37, #f5d670); }
        .sl-ob-stepcount { font-size: 12px; font-weight: 600; color: rgba(255,255,255,0.7); white-space: nowrap; font-variant-numeric: tabular-nums; }
        .sl-ob-close {
            flex: none; width: 36px; height: 36px; border-radius: 50%;
            background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.8);
            border: 1px solid rgba(255,255,255,0.08); cursor: pointer; padding: 0;
            display: inline-flex; align-items: center; justify-content: center; transition: background .2s, color .2s;
        }
        .sl-ob-close svg { width: 16px; height: 16px; stroke: currentColor; stroke-width: 2.2; fill: none; stroke-linecap: round; }
        .sl-ob-close:hover { background: rgba(255,255,255,0.12); color: #fff; }
        .sl-ob-step { display: none; }
        .sl-ob-step.active { display: block; animation: slobStep .3s ease; }
        .sl-ob-mark {
            width: min(300px, 100%); height: auto; margin: 0 auto 10px; position: relative;
            display: flex; align-items: flex-end; justify-content: center;
            background: radial-gradient(60% 90% at 50% 100%, rgba(212,175,55,0.16), transparent 75%);
        }
        .sl-ob-mark svg { display: block; width: 100%; height: auto; fill: none; stroke-linecap: round; stroke-linejoin: round; filter: drop-shadow(0 0 6px rgba(231,198,90,0.28)); }
        .sl-ob-title {
            font-size: 26px; line-height: 1.15; font-weight: 800; text-align: center;
            margin: 0 0 8px; letter-spacing: -0.02em;
            background: linear-gradient(135deg, #fff 30%, #e7c65a);
            -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
        }
        .sl-ob-sub { font-size: 15px; color: rgba(255,255,255,0.82); text-align: center; margin: 0 auto 20px; line-height: 1.5; max-width: 400px; }
        .sl-ob-feature-list { list-style: none; padding: 0; margin: 0 0 14px; display: grid; gap: 8px; }
        .sl-ob-feature-list li {
            display: flex; align-items: center; gap: 14px; padding: 12px 14px;
            border-radius: 14px; background: linear-gradient(180deg, rgba(255,255,255,0.075), rgba(255,255,255,0.03)); border: 1px solid rgba(255,255,255,0.11);
            box-shadow: inset 0 1px 0 rgba(255,255,255,0.07);
        }
        .sl-ob-ico {
            flex: none; width: 38px; height: 38px; border-radius: 11px;
            display: inline-flex; align-items: center; justify-content: center;
            background: linear-gradient(135deg, rgba(212,175,55,0.24), rgba(212,175,55,0.08));
            border: 1px solid rgba(212,175,55,0.3);
        }
        .sl-ob-ico svg { width: 19px; height: 19px; fill: none; stroke: #f0d06a; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
        .sl-ob-feat { min-width: 0; }
        .sl-ob-feat strong { display: block; font-size: 15px; font-weight: 700; color: #fff; line-height: 1.3; }
        .sl-ob-feat span { display: block; font-size: 13px; color: rgba(255,255,255,0.78); line-height: 1.4; margin-top: 1px; }
        .sl-ob-fine { font-size: 11.5px; line-height: 1.45; color: rgba(255,255,255,0.68); text-align: center; margin: 0; }
        .sl-ob-section-title { font-size: 12px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: #D4AF37; margin: 16px 0 10px; }
        .sl-ob-section-title:first-of-type { margin-top: 0; }
        .sl-ob-chips { display: flex; flex-wrap: wrap; gap: 8px; }
        .sl-ob-chip {
            padding: 8px 14px; min-height: 38px; border-radius: 999px;
            background: rgba(255,255,255,0.045); border: 1px solid rgba(255,255,255,0.1);
            color: rgba(255,255,255,0.88); font: inherit; font-size: 13.5px; font-weight: 600; line-height: 1.2; cursor: pointer; transition: background .2s, border-color .2s, color .2s;
            display: inline-flex; align-items: center; gap: 6px; -webkit-user-select: none; user-select: none;
        }
        .sl-ob-chip:hover { background: rgba(255,255,255,0.09); }
        .sl-ob-chip:focus-visible, .sl-ob-btn:focus-visible, .sl-ob-close:focus-visible { outline: 2px solid #f0d06a; outline-offset: 2px; }
        .sl-ob-chip.selected { background: rgba(212,175,55,0.16); border-color: rgba(212,175,55,0.65); color: #f3d572; }
        .sl-ob-chip.selected::before { content: ""; width: 12px; height: 12px; background: currentColor; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 12.5l5 5L20 6.5' fill='none' stroke='black' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat; mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 12.5l5 5L20 6.5' fill='none' stroke='black' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat; }
        .sl-ob-actions { display: flex; gap: 10px; margin-top: 22px; justify-content: space-between; align-items: center; }
        .sl-ob-btn {
            min-height: 46px; padding: 12px 22px; border-radius: 12px;
            font: inherit; font-size: 15px; font-weight: 700; line-height: 1; cursor: pointer; border: none; transition: transform .15s, box-shadow .2s, color .2s, background .2s;
            display: inline-flex; align-items: center; justify-content: center; gap: 8px;
        }
        .sl-ob-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
        .sl-ob-btn-primary { background: linear-gradient(135deg, #e7c65a, #c9a02c); color: #15120a; box-shadow: 0 8px 22px rgba(212,175,55,0.28); }
        .sl-ob-btn-primary:hover { transform: translateY(-1px); box-shadow: 0 10px 26px rgba(212,175,55,0.38); }
        .sl-ob-btn-ghost { background: transparent; color: rgba(255,255,255,0.8); padding-left: 10px; padding-right: 10px; }
        .sl-ob-btn-ghost:hover { color: #fff; }
        .sl-ob-notif-box { background: linear-gradient(180deg, rgba(212,175,55,0.10), rgba(212,175,55,0.04)); border: 1px solid rgba(212,175,55,0.2); border-radius: 14px; padding: 16px; }
        .sl-ob-notif-box strong { display: block; color: #fff; font-size: 14px; margin-bottom: 10px; }
        .sl-ob-notif-box ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
        .sl-ob-notif-box li { display: flex; align-items: center; gap: 10px; font-size: 14px; color: rgba(255,255,255,0.8); }
        .sl-ob-notif-box li svg { width: 16px; height: 16px; flex: none; fill: none; stroke: #e7c65a; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
        @media (max-width: 480px) {
            #sl-ob-overlay { padding: 12px; }
            #sl-ob-modal { padding: 14px 18px 18px; border-radius: 20px; max-height: calc(100dvh - 24px); }
            .sl-ob-top { margin-bottom: 12px; margin-right: -6px; }
            .sl-ob-mark { width: min(250px, 100%); margin-bottom: 8px; }
            .sl-ob-title { font-size: 23px; }
            .sl-ob-sub { font-size: 14px; margin-bottom: 14px; }
            .sl-ob-feature-list { gap: 6px; margin-bottom: 10px; }
            .sl-ob-feature-list li { padding: 9px 12px; gap: 12px; }
            .sl-ob-ico { width: 34px; height: 34px; border-radius: 10px; }
            .sl-ob-feat strong { font-size: 14px; }
            .sl-ob-feat span { font-size: 12.5px; }
            .sl-ob-chip { padding: 7px 12px; min-height: 36px; font-size: 13px; }
            .sl-ob-actions { margin-top: 16px; }
            .sl-ob-btn { min-height: 44px; padding: 11px 18px; font-size: 14.5px; }
        }
        @media (max-width: 480px) and (max-height: 760px) {
            .sl-ob-step--chips .sl-ob-mark { width: 200px; margin-bottom: 4px; }
            .sl-ob-step--chips .sl-ob-sub { margin-bottom: 12px; }
            .sl-ob-chips { gap: 6px; }
            .sl-ob-chip { min-height: 34px; padding: 6px 11px; }
            .sl-ob-section-title { margin: 12px 0 8px; }
            .sl-ob-step--chips .sl-ob-actions { margin-top: 14px; }
        }
        @media (max-width: 340px) {
            #sl-ob-modal { padding: 12px 14px 16px; }
            .sl-ob-title { font-size: 21px; }
            .sl-ob-feat span { display: none; }
            .sl-ob-chip { padding: 6px 10px; font-size: 12.5px; }
        }
        /* The design-system button reset (44px, square radius, surface fill) is for page buttons; keep the
           onboarding chips as pills (36px still meets touch-target guidance) and the ghost actions flat. */
        html body #sl-ob-modal .sl-ob-chip { min-height: 36px !important; border-radius: 999px !important; border: 1px solid rgba(255,255,255,0.16); background-color: rgba(255,255,255,0.07); font-size: 13.5px; }
        html body #sl-ob-modal .sl-ob-chip.selected { border-color: rgba(212,175,55,0.65); background-color: rgba(212,175,55,0.16); }
        html body #sl-ob-modal .sl-ob-close { border-radius: 50% !important; min-height: 36px !important; background-color: rgba(255,255,255,0.06); }
        html body #sl-ob-modal .sl-ob-btn-ghost { background: transparent !important; border-color: transparent !important; }
        html body #sl-ob-modal .sl-ob-btn-primary { border: 0 !important; border-radius: 12px !important; }
        @media (max-width: 480px) and (max-height: 760px) {
            html body #sl-ob-modal .sl-ob-chip { min-height: 34px !important; font-size: 13px; }
        }
        @media (max-width: 480px) and (max-height: 600px) {
            .sl-ob-mark { width: 140px; margin-bottom: 4px; }
            .sl-ob-step--chips .sl-ob-mark { display: none; }
            .sl-ob-top { margin-bottom: 10px; }
            .sl-ob-step--chips .sl-ob-sub { display: none; }
            .sl-ob-feature-list li { padding: 8px 12px; }
        }
        /* Solid fallback where frosted glass (backdrop-filter) is unavailable. */
        @supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
            #sl-ob-overlay { background: rgba(4,5,7,0.72); }
            #sl-ob-modal { background: radial-gradient(120% 70% at 50% -10%, rgba(212,175,55,0.16), transparent 60%), linear-gradient(180deg, #16181c, #0d0f12); }
        }
        @media (prefers-reduced-transparency: reduce) {
            #sl-ob-overlay { background: rgba(4,5,7,0.72); }
            #sl-ob-modal { background: radial-gradient(120% 70% at 50% -10%, rgba(212,175,55,0.16), transparent 60%), linear-gradient(180deg, #16181c, #0d0f12); -webkit-backdrop-filter: none; backdrop-filter: none; }
        }
        @media (prefers-reduced-motion: reduce) { #sl-ob-overlay, #sl-ob-modal, .sl-ob-step.active { animation: none; } }
        `;
        var style = document.createElement('style');
        style.id = 'sl-ob-styles';
        style.textContent = css;
        document.head.appendChild(style);
    }

    var state = {
        step: 0,
        prefs: {
            cuisines: [],
            vibes: [],
            neighborhoods: []
        }
    };

    var CUISINES = ['Italian', 'Japanese', 'Mexican', 'American', 'Seafood', 'Thai', 'Steakhouse', 'Mediterranean', 'French', 'Indian'];
    var VIBES = ['Date Night', 'Cocktail Bar', 'Rooftop', 'Live Music', 'Nightclub', 'Casual', 'Fine Dining', 'Brunch', 'Sports Bar', 'Hidden Gem'];
    var NEIGHBORHOODS = ['Back Bay', 'South End', 'North End', 'Seaport', 'Downtown', 'Cambridge', 'Beacon Hill', 'Fort Point', 'Fenway', 'Somerville'];

    // Hand-drawn line-art Boston skyline (Custom House clock tower, 200 Clarendon / Hancock,
    // Prudential, and the Zakim Bridge) in SceneLink gold. Inline SVG: no image request.
    var SKYLINE = '<div class="sl-ob-mark" aria-hidden="true"><svg viewBox="0 0 300 92" focusable="false">'
        + '<g fill="none" stroke="#e7c65a" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
        + '<path d="M4 84h292" stroke-opacity=".9"/>'
        + '<path d="M30 89h26M120 89h34M214 89h28" stroke-opacity=".35" stroke-width="1.2"/>'
        + '<path d="M8 84V66h14v-6h12v24"/><path d="M34 84V58h16v26"/>'
        + '<path d="M38 64h8M38 70h8M38 76h8" stroke-width="1" stroke-opacity=".55"/>'
        + '<path d="M54 84V40h18v44"/><path d="M52 40h22v-9H52z"/><path d="M55 31l8-11 8 11"/><path d="M63 20v-5"/>'
        + '<circle cx="63" cy="35.5" r="2.4" stroke-width="1.2"/>'
        + '<path d="M58 48h10M58 56h10M58 64h10M58 72h10" stroke-width="1" stroke-opacity=".55"/>'
        + '<path d="M76 84V52h12v-5h10v37"/>'
        + '<path d="M102 84V14h26v70"/><path d="M115 14V84" stroke-width="1" stroke-opacity=".5"/>'
        + '<path d="M106 24h18M106 34h18M106 44h18M106 54h18M106 64h18M106 74h18" stroke-width=".9" stroke-opacity=".45"/>'
        + '<path d="M132 84V24h22v60"/><path d="M132 30h22M136 24v-4h14v4"/><path d="M143 20v-6"/>'
        + '<path d="M137 36v42M143 36v42M149 36v42" stroke-width=".9" stroke-opacity=".45"/>'
        + '<path d="M158 84V46h14v38"/><path d="M162 53h6M162 60h6M162 67h6M162 74h6" stroke-width=".9" stroke-opacity=".5"/>'
        + '<path d="M172 84V58h10v26"/>'
        + '<path d="M184 81c16-5 78-5 112 0" stroke-width="1.8"/>'
        + '<path d="M212 84V50l-5 34M212 50l5 34"/><path d="M212 50V12"/>'
        + '<path d="M212 16l-22 64M212 22l-15 58M212 28l-8 52M212 16l24 63M212 22l18 58M212 28l11 52" stroke-width="1" stroke-opacity=".8"/>'
        + '<path d="M268 84V54l-5 30M268 54l5 30"/><path d="M268 54V20"/>'
        + '<path d="M268 24l-18 56M268 30l-12 50M268 24l20 56M268 30l14 50" stroke-width="1" stroke-opacity=".8"/>'
        + '<path d="M212 12V8M268 20v-4"/>'
        + '</g></svg></div>';

    function render(){
        var dots = state.step;
        var html = `
        <div id="sl-ob-modal" role="dialog" aria-modal="true" aria-labelledby="slObTitle${state.step}">
            <div class="sl-ob-top">
                <div class="sl-ob-progress" role="progressbar" aria-label="Welcome steps" aria-valuemin="1" aria-valuemax="4" aria-valuenow="${state.step+1}">
                    <div class="sl-ob-dot ${state.step>=0?'active':''}"></div>
                    <div class="sl-ob-dot ${state.step>=1?'active':''}"></div>
                    <div class="sl-ob-dot ${state.step>=2?'active':''}"></div>
                    <div class="sl-ob-dot ${state.step>=3?'active':''}"></div>
                </div>
                <span class="sl-ob-stepcount">${state.step+1} of 4</span>
                <button class="sl-ob-close" id="slObCloseX" type="button" aria-label="Close welcome"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
            </div>

            <!-- Step 0: Welcome -->
            <div class="sl-ob-step ${state.step===0?'active':''}">
                ${SKYLINE}
                <h2 class="sl-ob-title" id="slObTitle0">Welcome to SceneLink</h2>
                <p class="sl-ob-sub">Find your next favorite spot in Boston, then plan the night with friends.</p>
                <ul class="sl-ob-feature-list">
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg></span><span class="sl-ob-feat"><strong>Explore Boston</strong><span>Restaurants, bars and nightlife by neighborhood.</span></span></li>
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg></span><span class="sl-ob-feat"><strong>Ask the Concierge</strong><span>Get ideas tailored to your night.</span></span></li>
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8M17.5 14.7c1.9.6 3.1 2.3 3.5 4.8"/></svg></span><span class="sl-ob-feat"><strong>Plan with friends</strong><span>Invite your crew and vote on where to go.</span></span></li>
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-8.8-8.6C1.9 8.2 3.9 4.8 7.2 4.8c2 0 3.4 1.1 4.8 2.9 1.4-1.8 2.8-2.9 4.8-2.9 3.3 0 5.3 3.4 4 6.6C19 15.6 12 20 12 20z"/></svg></span><span class="sl-ob-feat"><strong>Save and share</strong><span>Keep favorites in lists and send them to friends.</span></span></li>
                </ul>
                <p class="sl-ob-fine">Details come from public listings. Confirm with each venue before you go.</p>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObSkip" type="button">Skip</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObNext" type="button">Let's go <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
                </div>
            </div>

            <!-- Step 1: Preferences -->
            <div class="sl-ob-step sl-ob-step--chips ${state.step===1?'active':''}">
                ${SKYLINE}
                <h2 class="sl-ob-title" id="slObTitle1">What are you into?</h2>
                <p class="sl-ob-sub">Pick a few to tailor your picks. Change them anytime.</p>
                <div class="sl-ob-section-title">Cuisines</div>
                <div class="sl-ob-chips" data-group="cuisines">
                    ${CUISINES.map(function(c){ return '<button type="button" class="sl-ob-chip" aria-pressed="false" data-val="'+c+'">'+c+'</button>'; }).join('')}
                </div>
                <div class="sl-ob-section-title">Vibes</div>
                <div class="sl-ob-chips" data-group="vibes">
                    ${VIBES.map(function(v){ return '<button type="button" class="sl-ob-chip" aria-pressed="false" data-val="'+v+'">'+v+'</button>'; }).join('')}
                </div>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObBack" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> Back</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObNext" type="button">Next <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
                </div>
            </div>

            <!-- Step 2: Neighborhoods -->
            <div class="sl-ob-step sl-ob-step--chips ${state.step===2?'active':''}">
                ${SKYLINE}
                <h2 class="sl-ob-title" id="slObTitle2">Where do you go out?</h2>
                <p class="sl-ob-sub">Choose the neighborhoods you love. We'll show them first.</p>
                <div class="sl-ob-chips" data-group="neighborhoods">
                    ${NEIGHBORHOODS.map(function(n){ return '<button type="button" class="sl-ob-chip" aria-pressed="false" data-val="'+n+'">'+n+'</button>'; }).join('')}
                </div>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObBack" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> Back</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObNext" type="button">Next <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
                </div>
            </div>

            <!-- Step 3: Notifications -->
            <div class="sl-ob-step ${state.step===3?'active':''}">
                ${SKYLINE}
                <h2 class="sl-ob-title" id="slObTitle3">Stay in the loop</h2>
                <p class="sl-ob-sub">Get a heads-up when friends reach out. You can turn it off anytime.</p>
                <div class="sl-ob-notif-box">
                    <strong>You'll hear about</strong>
                    <ul>
                        <li><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.7-3.6 3.5-5.5 7-5.5s6.3 1.9 7 5.5"/></svg> Friend requests</li>
                        <li><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg> Plan invitations</li>
                        <li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16v10H9l-5 4z"/></svg> Replies to your activity</li>
                    </ul>
                </div>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObSkipNotif" type="button">Maybe later</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObEnableNotif" type="button">Turn on notifications</button>
                </div>
            </div>
        </div>`;
        overlay.innerHTML = html;
        bindStep();
    }

    var overlay;

    function bindStep(){
        // Chip selection
        overlay.querySelectorAll('.sl-ob-chips').forEach(function(group){
            var key = group.dataset.group;
            group.querySelectorAll('.sl-ob-chip').forEach(function(chip){
                var val = chip.dataset.val;
                if (state.prefs[key].indexOf(val) !== -1) { chip.classList.add('selected'); chip.setAttribute('aria-pressed', 'true'); }
                chip.addEventListener('click', function(){
                    var idx = state.prefs[key].indexOf(val);
                    if (idx > -1) {
                        state.prefs[key].splice(idx, 1);
                        chip.classList.remove('selected'); chip.setAttribute('aria-pressed', 'false');
                    } else {
                        state.prefs[key].push(val);
                        chip.classList.add('selected'); chip.setAttribute('aria-pressed', 'true');
                    }
                });
            });
        });

        // Nav buttons
        // Every step has its own Next/Back; bind the visible step's buttons, not the first in the DOM.
        var nextBtn = overlay.querySelector('.sl-ob-step.active #slObNext');
        if (nextBtn) nextBtn.addEventListener('click', function(){
            state.step++;
            if (state.step > 3) { complete(); return; }
            render();
        });
        var backBtn = overlay.querySelector('.sl-ob-step.active #slObBack');
        if (backBtn) backBtn.addEventListener('click', function(){
            if (state.step > 0) { state.step--; render(); }
        });
        var skipBtn = overlay.querySelector('#slObSkip');
        if (skipBtn) skipBtn.addEventListener('click', dismiss);
        var closeBtn = overlay.querySelector('#slObCloseX');
        if (closeBtn) closeBtn.addEventListener('click', dismiss);

        var enableN = overlay.querySelector('#slObEnableNotif');
        if (enableN) enableN.addEventListener('click', function(){
            if (window.SLNotifications && typeof SLNotifications.request === 'function') {
                SLNotifications.request().finally(complete);
            } else if ('Notification' in window) {
                Notification.requestPermission().finally(complete);
            } else {
                complete();
            }
        });
        var skipN = overlay.querySelector('#slObSkipNotif');
        if (skipN) skipN.addEventListener('click', dismiss);
    }

    // Phase 7C: dismiss = close without recording prefs; remembered so we
    // don't keep showing the modal to a user who explicitly closed it.
    function dismiss(){
        try { localStorage.setItem(SLScope.key(ONBOARDED_KEY), 'dismissed'); } catch(_){}
        if (window.SLAnalytics) SLAnalytics.track('onboarding_dismissed');
        if (overlay) {
            overlay.style.opacity = '0';
            overlay.style.transition = 'opacity 0.3s';
            setTimeout(function(){ if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
        }
    }

    function complete(){
        // Save preferences
        try { localStorage.setItem(SLScope.key(PREFS_KEY), JSON.stringify(state.prefs)); } catch(_){}
        localStorage.setItem(SLScope.key(ONBOARDED_KEY), '1');
        // Dispatch event so concierge / feed can use preferences
        try {
            window.dispatchEvent(new CustomEvent('sl:onboarded', { detail: state.prefs }));
        } catch(_){}
        // Analytics
        if (window.SLAnalytics) SLAnalytics.track('onboarding_complete', { prefs: state.prefs });
        // Fade out
        if (overlay) {
            overlay.style.opacity = '0';
            overlay.style.transition = 'opacity 0.3s';
            setTimeout(function(){ if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
        }
    }

    function start(){
        if (!shouldShow() || (overlay && overlay.isConnected)) return;
        injectStyles();
        overlay = document.createElement('div');
        overlay.id = 'sl-ob-overlay';
        document.body.appendChild(overlay);
        render();
        // Phase 8F: never let the overlay trap the user.
        // Dismiss on Escape key and on backdrop click (clicking outside the modal).
        overlay.addEventListener('mousedown', function(e){
            if (e.target === overlay) dismiss();
        });
        var escHandler = function(e){
            if (overlay && overlay.isConnected && (e.key === 'Escape' || e.keyCode === 27)) {
                dismiss();
                document.removeEventListener('keydown', escHandler);
            }
        };
        document.addEventListener('keydown', escHandler);
        if (window.SLAnalytics) SLAnalytics.track('onboarding_start');
    }

    // Expose global API
    window.SLOnboarding = {
        start: start,
        reset: function(){ localStorage.removeItem(SLScope.key(ONBOARDED_KEY)); localStorage.removeItem(SLScope.key(PREFS_KEY)); },
        getPrefs: function(){
            try { return JSON.parse(localStorage.getItem(SLScope.key(PREFS_KEY)) || '{}'); }
            catch(_){ return {}; }
        },
        isComplete: function(){ return localStorage.getItem(SLScope.key(ONBOARDED_KEY)) === '1'; }
    };

    // Phase 7C: defer onboarding so the hero is fully visible first.
    // - Wait at least 4 seconds after page is interactive
    // Explicit interactions never trigger an unrelated welcome modal.
    function autoStart(){
        var fired = false;
        function go(){
            if (fired) return;
            fired = true;
            window.removeEventListener('scroll', go);
            start();
        }
        setTimeout(go, 4000);
        window.addEventListener('scroll', go, { passive: true, once: true });
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoStart);
    } else {
        autoStart();
    }
})();

/* === js/sl-onboarding-hint.js === */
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

/* === js/sl-search-enhanced.js === */
/**
 * SceneLink — Enhanced Search (Tier 4D)
 * Attaches an autocomplete dropdown to any search input on the page.
 * Remembers recent searches in localStorage.
 * Hooks: .header-search-input, #searchInput, [data-sl-search], .sl-search-input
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
  var RECENT_KEY = 'sl_recent_searches';
  var MAX_RECENT = 6;
  var DEBOUNCE_MS = 220;

  function apiBase() {
    return (window.SLConfig && (window.SLConfig.API_URL || window.SLConfig.API_BASE_URL)) ||
           (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) ||
           '/api';
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function loadRecents() {
    try { return JSON.parse(localStorage.getItem(SLScope.key(RECENT_KEY)) || '[]'); } catch (_) { return []; }
  }

  function saveRecent(q) {
    q = String(q || '').trim();
    if (!q) return;
    var list = loadRecents().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); });
    list.unshift(q);
    if (list.length > MAX_RECENT) list = list.slice(0, MAX_RECENT);
    try { localStorage.setItem(SLScope.key(RECENT_KEY), JSON.stringify(list)); } catch (_) {}
  }

  function ensureStyles() {
    if (document.getElementById('sl-search-enhanced-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-search-enhanced-style';
    st.textContent =
      '.sl-search-wrapper { position: relative; }' +
      '.sl-search-dropdown {' +
        'position: absolute; top: calc(100% + 6px); left: 0; right: 0;' +
        'background: #111; border: 1px solid rgba(212,175,55,0.2); border-radius: 12px;' +
        'box-shadow: 0 20px 60px rgba(0,0,0,0.6); z-index: 9998;' +
        'max-height: 440px; overflow-y: auto; display: none;' +
      '}' +
      '.sl-search-dropdown.open { display: block; }' +
      '.sl-search-section { padding: 10px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }' +
      '.sl-search-section:last-child { border-bottom: none; }' +
      '.sl-search-section-title {' +
        'font-size: 0.7rem; font-weight: 700; color: rgba(255,255,255,0.4);' +
        'text-transform: uppercase; letter-spacing: 0.08em; padding: 0 14px 6px;' +
      '}' +
      '.sl-search-item {' +
        'display: flex; align-items: center; gap: 10px; padding: 8px 14px;' +
        'cursor: pointer; transition: background 0.12s; color: #f5f5f5; font-size: 0.88rem;' +
      '}' +
      '.sl-search-item:hover, .sl-search-item.active { background: rgba(212,175,55,0.08); }' +
      '.sl-search-item-img { width: 34px; height: 34px; border-radius: 8px; object-fit: cover; background: #222; flex-shrink: 0; }' +
      '.sl-search-item-body { flex: 1; min-width: 0; }' +
      '.sl-search-item-name { font-weight: 600; color: #f5f5f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
      '.sl-search-item-meta { font-size: 0.74rem; color: rgba(255,255,255,0.5); margin-top: 2px; }' +
      '.sl-search-item-icon { width: 34px; height: 34px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(212,175,55,0.1); color: #D4AF37; flex-shrink: 0; }' +
      '.sl-search-empty { padding: 18px 14px; text-align: center; color: rgba(255,255,255,0.45); font-size: 0.85rem; }' +
      '.sl-search-loading { padding: 16px 14px; text-align: center; color: rgba(255,255,255,0.5); font-size: 0.85rem; }' +
      '.sl-search-recent-clear { font-size: 0.7rem; color: rgba(255,255,255,0.4); cursor: pointer; float: right; padding-right: 14px; }' +
      '.sl-search-recent-clear:hover { color: #D4AF37; }';
    document.head.appendChild(st);
  }

  function buildDropdown(input) {
    // Wrap input in a positioned container if not already
    var parent = input.parentElement;
    if (!parent.classList.contains('sl-search-wrapper')) {
      var wrap = document.createElement('div');
      wrap.className = 'sl-search-wrapper';
      parent.insertBefore(wrap, input);
      wrap.appendChild(input);
      parent = wrap;
    }
    var dd = parent.querySelector(':scope > .sl-search-dropdown');
    if (dd) return dd;
    dd = document.createElement('div');
    dd.className = 'sl-search-dropdown';
    parent.appendChild(dd);
    return dd;
  }

  function renderRecents(dd) {
    var recents = loadRecents();
    if (!recents.length) {
      dd.innerHTML = '<div class="sl-search-empty">Start typing to search venues, cuisines, or neighborhoods</div>';
      return;
    }
    dd.innerHTML =
      '<div class="sl-search-section">' +
        '<div class="sl-search-section-title">Recent <span class="sl-search-recent-clear" data-action="clear-recents">Clear</span></div>' +
        recents.map(function (q) {
          return '<div class="sl-search-item" data-query="' + escapeHtml(q) + '">' +
            '<div class="sl-search-item-icon"><i class="fas fa-clock-rotate-left"></i></div>' +
            '<div class="sl-search-item-body"><div class="sl-search-item-name">' + escapeHtml(q) + '</div></div>' +
          '</div>';
        }).join('') +
      '</div>';
  }

  function renderResults(dd, venues, query) {
    if (!venues.length) {
      dd.innerHTML = '<div class="sl-search-empty">No venues match “' + escapeHtml(query) + '”</div>';
      return;
    }
    dd.innerHTML =
      '<div class="sl-search-section">' +
        '<div class="sl-search-section-title">Venues</div>' +
        venues.slice(0, 8).map(function (v) {
          var img = v.image_url || '/assets/img/placeholder-venue.svg';
          var meta = [v.category || v.type, v.neighborhood, v.price_label].filter(Boolean).join(' · ');
          return '<div class="sl-search-item" data-venue-slug="' + escapeHtml(v.slug || '') + '" data-venue-id="' + escapeHtml(v.id || '') + '">' +
            '<img src="' + escapeHtml(img) + '" class="sl-search-item-img" alt="" loading="lazy" onerror="this.style.display=\'none\'">' +
            '<div class="sl-search-item-body">' +
              '<div class="sl-search-item-name">' + escapeHtml(v.name || '') + '</div>' +
              '<div class="sl-search-item-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
          '</div>';
        }).join('') +
      '</div>';
  }

  var OWN_SEARCH = [
    '#slkFaqSearch', '.slk-faq-search',
    '#slEventQuery', '.sle-search',
    '#slspSearchInput', '#slFriendSearch', '#slMessageSearch', '#slUSearchInput',
    '.sl-sk-search', '[data-friend-q]',
    '#slListVenueQuery', '#slPlanVenueSearch', '[data-sg-vq]',
    '#venuesSearch', '#usersSearch',
    '[data-sl-own-search]'
  ].join(',');
  function ownsOwnSearch(input) {
    try { return !!(input.matches(OWN_SEARCH) || input.closest(OWN_SEARCH)); } catch (_) { return false; }
  }

  function attach(input) {
    // The shared header owns its keyboard, results and navigation contract.
    // Skip it on initial attach and every delayed scan. Dedicated page search stays intact.
    if (input.closest('.sl-universal-search, .sl-phase8-search-field') || input.__slSearchAttached) return;
    // Page-owned search and filter fields (FAQ, events, people, friends, list/plan pickers)
    // run their own filtering. The legacy venue dropdown must not wrap them or open on focus.
    if (ownsOwnSearch(input)) return;
    input.__slSearchAttached = true;
    ensureStyles();

    var dd = buildDropdown(input);
    var timer = null;
    var abortCtrl = null;

    function open() { dd.classList.add('open'); }
    function close() { dd.classList.remove('open'); }

    function navigateToVenue(slug, id) {
      if (slug) window.location.href = 'venue-details.html?slug=' + encodeURIComponent(slug);
      else if (id) window.location.href = 'venue-details.html?id=' + encodeURIComponent(id);
    }

    input.addEventListener('focus', function () {
      if (!input.value.trim()) renderRecents(dd);
      open();
    });

    input.addEventListener('input', function () {
      var q = input.value.trim();
      if (timer) clearTimeout(timer);
      if (abortCtrl) { try { abortCtrl.abort(); } catch (_) {} }
      if (!q) {
        renderRecents(dd);
        open();
        return;
      }
      dd.innerHTML = '<div class="sl-search-loading"><i class="fas fa-spinner fa-spin"></i> Searching…</div>';
      open();
      timer = setTimeout(function () {
        abortCtrl = new AbortController();
        fetch(apiBase() + '/venues/search?q=' + encodeURIComponent(q) + '&limit=10', { signal: abortCtrl.signal })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            var venues = (data && (data.venues || data.results)) || [];
            renderResults(dd, venues, q);
          })
          .catch(function (err) {
            if (err && err.name === 'AbortError') return;
            dd.innerHTML = '<div class="sl-search-empty">Could not search right now</div>';
          });
      }, DEBOUNCE_MS);
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        var q = input.value.trim();
        if (q) saveRecent(q);
        // First item dispatch
        var first = dd.querySelector('.sl-search-item');
        if (first) {
          var slug = first.getAttribute('data-venue-slug');
          var id = first.getAttribute('data-venue-id');
          var query = first.getAttribute('data-query');
          if (slug || id) { navigateToVenue(slug, id); return; }
          if (query) { input.value = query; input.dispatchEvent(new Event('input')); return; }
        }
      } else if (e.key === 'Escape') {
        close();
      }
    });

    dd.addEventListener('click', function (e) {
      var item = e.target.closest('.sl-search-item');
      var clearBtn = e.target.closest('[data-action="clear-recents"]');
      if (clearBtn) {
        e.stopPropagation();
        try { localStorage.removeItem(SLScope.key(RECENT_KEY)); } catch (_) {}
        renderRecents(dd);
        return;
      }
      if (!item) return;
      var slug = item.getAttribute('data-venue-slug');
      var id = item.getAttribute('data-venue-id');
      var query = item.getAttribute('data-query');
      if (slug || id) {
        saveRecent(input.value.trim() || item.querySelector('.sl-search-item-name').textContent);
        navigateToVenue(slug, id);
      } else if (query) {
        input.value = query;
        input.dispatchEvent(new Event('input'));
        input.focus();
      }
    });

    // Close on outside click
    document.addEventListener('click', function (e) {
      if (!dd.contains(e.target) && e.target !== input) close();
    });
  }

  function init() {
    var selectors = [
      '.header-search-input',
      '#searchInput',
      '[data-sl-search]',
      '.sl-search-input',
      'input[type="search"]'
    ];
    document.querySelectorAll(selectors.join(',')).forEach(function (inp) {
      if (inp.tagName !== 'INPUT') return;
      attach(inp);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Re-scan for late-added search inputs
  setTimeout(init, 1000);
  setTimeout(init, 3000);

  window.SLSearchEnhanced = { init: init, attach: attach };
})();

/* === js/sl-search-ai-bridge.js === */
/* =====================================================
 * SceneLink — AI-Powered Search Bridge (launch-polish)
 * Adds AI concierge augmentation to the search bars on
 * nightlife.html + explore.html.
 *
 * Behavior:
 *  - If the user types a short keyword query (<= 3 words, no verbs),
 *    normal filter behavior runs (existing search).
 *  - If the user types a natural-language query ("where can I get
 *    tapas under $40 in the Seaport"), we detect intent and surface
 *    a small "Ask SceneLink" chip that opens the concierge with that
 *    exact query pre-filled.
 *  - We also add a sparkle button next to the search icon that
 *    ALWAYS opens the concierge with the current input contents.
 * ===================================================== */
(function () {
    'use strict';

    // Phase 5D-C4: Run on Home, Tonight, Explore, Nightlife, Events, Plans, Friends, Business
    var path = (location.pathname || '').toLowerCase();
    var onTargetPage = (
        /(index|home|tonight|nightlife|explore|events|plans|friends|business)\.html?$/.test(path) ||
        ['/','/index','/home','/tonight','/nightlife','/explore','/events','/plans','/friends','/business'].indexOf(path.replace(/\/$/,'')) >= 0
    );
    if (!onTargetPage) return;

    // Phase 5D-C4: Collect active filter chips on the page so they ride with the AI query.
    // We look for buttons with class names containing 'chip' that have aria-pressed='true' OR class 'active'
    function collectActiveFilters() {
        var chips = document.querySelectorAll('.tv2-chip.active, .nl-chip.active, .filter-chip.active, [class*="chip"][aria-pressed="true"]');
        var labels = [];
        chips.forEach(function (c) {
            var t = (c.getAttribute('data-vibe') || c.getAttribute('data-type') || c.getAttribute('data-price') || c.getAttribute('data-time') || c.textContent || '').trim();
            if (t && labels.indexOf(t) < 0) labels.push(t);
        });
        return labels;
    }

    function buildAIQuery(rawInput) {
        var q = (rawInput || '').trim();
        var filters = collectActiveFilters();
        if (!filters.length) return q || 'Help me plan my night in Boston';
        var filterStr = filters.join(', ');
        if (!q) return 'Recommend Boston venues matching: ' + filterStr;
        return q + ' (filters: ' + filterStr + ')';
    }

    function looksLikeNaturalQuery(q) {
        if (!q) return false;
        q = q.trim();
        if (q.length < 10) return false;
        // Word count > 3 suggests natural language
        var words = q.split(/\s+/).length;
        if (words >= 4) return true;
        // Contains question words or common intent phrases
        return /\b(where|what|when|who|how|best|top|near me|good for|under \$|cheap|fancy|date night|for my birthday|first date)\b/i.test(q);
    }

    function openConciergeWith(query) {
        query = String(query || '').slice(0,500);
        // Search handoffs are editable drafts. Never call ask() or click an auto-send CTA.
        if (window.__SL_PHASE8D_RECOVERY__) {
            window.dispatchEvent(new CustomEvent('sl-concierge-draft', {detail:{prompt:query}}));
        } else if (window.SLConcierge && typeof window.SLConcierge.draft === 'function') {
            window.SLConcierge.draft(query);
        } else {
            window.location.href = 'tonight.html?ask=' + encodeURIComponent(query);
        }
        return true;
    }

    function injectAIChip(inputEl) {
        if (!inputEl || inputEl._slAIChip) return;
        // Header search and the home hero already have one Concierge action.
        // A second sparkle here is the duplicate "Ask AI" beside "Ask Concierge".
        if (inputEl.closest && inputEl.closest('.sl-universal-search, .sl-phase8-search-row, .sl-phase8-search-field')) return;
        inputEl._slAIChip = true;

        // Wrap input in a relative container if not already
        var parent = inputEl.parentElement;
        if (!parent) return;
        parent.classList.add('sl-search-ai-host');
        if (getComputedStyle(parent).position === 'static') {
            parent.style.position = 'relative';
        }

        // Create sparkle button
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sl-search-ai-btn';
        btn.title = 'Ask SceneLink Concierge';
        btn.setAttribute('aria-label', 'Ask SceneLink Concierge');
        btn.innerHTML = '<i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span class="sl-search-ai-label">Ask AI</span>';
        btn.style.cssText = [
            'position:static',
            'flex:0 0 44px',
            'transform:none',
            'width:44px',
            'height:44px',
            'border-radius:10px',
            'border:none',
            'cursor:pointer',
            'display:flex',
            'align-items:center',
            'justify-content:center',
            'background:linear-gradient(135deg,#D4AF37,#B8941F)',
            'color:#0a0a0a',
            'box-shadow:0 4px 12px rgba(212,175,55,0.35)',
            'z-index:10',
            'transition:transform .15s ease,box-shadow .15s ease'
        ].join(';');
        btn.onmouseenter = function () {
            this.style.transform = 'none';
            this.style.boxShadow = '0 6px 18px rgba(212,175,55,0.55)';
        };
        btn.onmouseleave = function () {
            this.style.transform = 'none';
            this.style.boxShadow = '0 4px 12px rgba(212,175,55,0.35)';
        };
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            // Phase 5D-C4: build AI query that includes active filter chips
            var q = buildAIQuery(inputEl.value);
            openConciergeWith(q);
        });

        parent.appendChild(btn);

        // Also: intercept Enter key when query looks natural — offer AI path
        inputEl.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                var q = (inputEl.value || '').trim();
                if (looksLikeNaturalQuery(q)) {
                    // Show a soft suggestion toast (non-blocking)
                    showAISuggestion(q, inputEl);
                }
            }
        });

        // The action is in normal flow; no overlay padding is needed.

    }

    function showAISuggestion(query, inputEl) {
        // Remove existing suggestion
        var existing = document.getElementById('slAISuggestChip');
        if (existing) existing.remove();

        var chip = document.createElement('div');
        chip.id = 'slAISuggestChip';
        chip.style.cssText = [
            'position:fixed',
            'bottom:90px',
            'right:20px',
            'background:linear-gradient(135deg,rgba(212,175,55,0.98),rgba(184,148,31,0.98))',
            'color:#0a0a0a',
            'padding:14px 18px',
            'border-radius:14px',
            'box-shadow:0 16px 40px rgba(0,0,0,0.45),0 0 0 1px rgba(212,175,55,0.3)',
            'cursor:pointer',
            'z-index:10000',
            'max-width:340px',
            'font-family:inherit',
            'display:flex',
            'align-items:center',
            'gap:10px',
            'animation:slChipIn .4s cubic-bezier(0.18,0.89,0.32,1.28)'
        ].join(';');
        chip.innerHTML =
            '<i class="fas fa-wand-magic-sparkles" style="font-size:18px;flex-shrink:0"></i>' +
            '<div style="flex:1;min-width:0">' +
            '<div style="font-weight:700;font-size:13px;margin-bottom:2px">Try this with AI Concierge</div>' +
            '<div style="font-size:12px;opacity:0.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
            query.replace(/</g, '&lt;') + '</div></div>' +
            '<button type="button" aria-label="Dismiss" style="background:rgba(10,10,10,0.15);border:none;width:26px;height:26px;border-radius:8px;cursor:pointer;color:#0a0a0a;font-weight:700;flex-shrink:0">&times;</button>';

        chip.addEventListener('click', function (e) {
            if (e.target.tagName === 'BUTTON') {
                chip.remove();
                return;
            }
            openConciergeWith(query);
            chip.remove();
        });

        document.body.appendChild(chip);
        setTimeout(function () { if (chip.parentNode) chip.remove(); }, 8000);
    }

    function init() {
        // Inject keyframe once
        if (!document.getElementById('slAIBridgeStyles')) {
            var st = document.createElement('style');
            st.id = 'slAIBridgeStyles';
            st.textContent = '@keyframes slChipIn{from{transform:translateY(20px);opacity:0}to{transform:translateY(0);opacity:1}}';
            document.head.appendChild(st);
        }

        // Primary search inputs on both pages
        var selectors = [
            '#slSearchInput',
            '#slMapSearchInput',
            '.sl-map-searchbar input',
            '.sl-search-input',
            'input[data-sl-search]',
            'input[placeholder*="earch" i]'
        ];
        selectors.forEach(function (sel) {
            var els = document.querySelectorAll(sel);
            els.forEach(injectAIChip);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
    // Also re-scan once after delayed script loads
    setTimeout(init, 1200);
})();

/* === js/smart-routing.js === */
// Smart Routing System - Enhanced Navigation & Page Transitions
// Handles intelligent routing to enhanced pages with smooth transitions

class SmartRouter {
    constructor() {
        // Explicit public route aliases from _redirects, plus the legacy profile page.
        this.routes = new Map();
        const aliases = {
            'social-feed.html': ['social-feed', 'social', 'social.html', 'feed', 'feed.html'],
            'my-lists.html': ['my-lists', 'lists', 'lists.html', 'saved', 'saved.html', 'favorites'],
            'profile.html': ['profile', 'profile-v2.html', 'friends', 'friends.html'],
            'explore.html': ['explore'],
            'plan-with-friends.html': ['plan-with-friends', 'group-planning', 'group', 'plan-night', 'plan', 'plan.html', 'plans', 'plans.html'],
            'events.html': ['events'],
            'nightlife.html': ['nightlife']
        };
        Object.entries(aliases).forEach(([target, paths]) => {
            [target, ...paths].forEach(path => this.routes.set('/' + path, '/' + target));
        });
        
        this.init();
    }

    init() {
        this.setupNavigationInterceptors();
        this.setupSmoothTransitions();
        this.updateAllNavigationLinks();
        this.setupBackButton();
    }

    setupNavigationInterceptors() {
        // Intercept all navigation clicks
        document.addEventListener('click', (e) => {
            const link = e.target.closest('a[href]');
            if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey ||
                e.shiftKey || e.altKey || link.hasAttribute('download') ||
                (link.target && link.target !== '_self')) return;

            const href = link.getAttribute('href');
            
            // Check if it's an internal link that needs routing
            if (this.shouldIntercept(href)) {
                e.preventDefault();
                this.navigateTo(href, link);
            }
        });
    }

    routeURL(href) {
        // Fragment-only links are in-page controls, not page aliases.
        if (!href || !href.trim() || href.trim().startsWith('#')) return null;
        try {
            const url = new URL(href, document.baseURI);
            if (!['http:', 'https:'].includes(url.protocol) || url.origin !== window.location.origin ||
                url.username || url.password || !this.routes.has(url.pathname)) return null;
            url.pathname = this.routes.get(url.pathname);
            return url;
        } catch (_) {
            return null;
        }
    }

    shouldIntercept(href) {
        return !!this.routeURL(href);
    }

    navigateTo(href, element) {
        // Add transition class
        document.body.classList.add('page-transitioning');
        
        // Smooth scroll to top
        window.scrollTo({ top: 0, behavior: 'smooth' });
        
        // Navigate after transition
        setTimeout(() => {
            window.location.href = href;
        }, 300);
    }

    setupSmoothTransitions() {
        // Add CSS for smooth transitions
        if (!document.getElementById('smoothTransitionStyles')) {
            const style = document.createElement('style');
            style.id = 'smoothTransitionStyles';
            style.textContent = `
                body {
                    transition: opacity 0.3s ease;
                }
                
                body.page-transitioning {
                    opacity: 0.95;
                }
                
                /* Micro-interactions */
                .nav-link,
                .nav-icon-btn,
                .btn-header-primary,
                .mobile-menu-btn {
                    transition: all 0.2s ease;
                    position: relative;
                }
                
                .nav-link:hover,
                .nav-icon-btn:hover {
                    transform: translateY(-2px);
                }
                
                .nav-link:active,
                .nav-icon-btn:active {
                    transform: translateY(0);
                }
                
                /* Button ripple effect */
                .btn-header-primary {
                    overflow: hidden;
                }
                
                .btn-header-primary::after {
                    content: '';
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    width: 0;
                    height: 0;
                    border-radius: 50%;
                    background: rgba(255, 255, 255, 0.3);
                    transform: translate(-50%, -50%);
                    transition: width 0.6s, height 0.6s;
                }
                
                .btn-header-primary:active::after {
                    width: 300px;
                    height: 300px;
                }
                
                /* Icon animations */
                .nav-icon-btn svg {
                    transition: all 0.3s ease;
                }
                
                .nav-icon-btn:hover svg {
                    stroke: #D4AF37;
                    filter: drop-shadow(0 0 8px rgba(212, 175, 55, 0.5));
                }
                
                /* Active page indicator */
                .nav-link.active::after {
                    content: '';
                    position: absolute;
                    bottom: -8px;
                    left: 0;
                    right: 0;
                    height: 2px;
                    background: #D4AF37;
                    animation: slideIn 0.3s ease;
                }
                
                @keyframes slideIn {
                    from {
                        transform: scaleX(0);
                    }
                    to {
                        transform: scaleX(1);
                    }
                }
                
                /* Card hover effects */
                .venue-card,
                .event-card,
                .list-card,
                .post-card {
                    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
                }
                
                .venue-card:hover,
                .event-card:hover,
                .list-card:hover,
                .post-card:hover {
                    transform: translateY(-8px);
                    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
                }
                
                /* Button hover effects */
                .btn-primary,
                .btn-secondary {
                    transition: all 0.2s ease;
                    position: relative;
                    overflow: hidden;
                }
                
                .btn-primary::before,
                .btn-secondary::before {
                    content: '';
                    position: absolute;
                    top: 0;
                    left: -100%;
                    width: 100%;
                    height: 100%;
                    background: linear-gradient(90deg, transparent, rgba(255,255,255,0.2), transparent);
                    transition: left 0.5s ease;
                }
                
                .btn-primary:hover::before,
                .btn-secondary:hover::before {
                    left: 100%;
                }
                
                /* Loading animation */
                .loading-indicator {
                    display: inline-block;
                    width: 20px;
                    height: 20px;
                    border: 3px solid rgba(212, 175, 55, 0.3);
                    border-top-color: #D4AF37;
                    border-radius: 50%;
                    animation: spin 0.8s linear infinite;
                }
                
                @keyframes spin {
                    to { transform: rotate(360deg); }
                }
                
                /* Fade in animation for content */
                .fade-in {
                    animation: fadeIn 0.5s ease;
                }
                
                @keyframes fadeIn {
                    from {
                        opacity: 0;
                        transform: translateY(20px);
                    }
                    to {
                        opacity: 1;
                        transform: translateY(0);
                    }
                }
                
                /* Stagger animation for lists */
                .stagger-item {
                    opacity: 0;
                    animation: staggerFadeIn 0.5s ease forwards;
                }
                
                .stagger-item:nth-child(1) { animation-delay: 0.1s; }
                .stagger-item:nth-child(2) { animation-delay: 0.2s; }
                .stagger-item:nth-child(3) { animation-delay: 0.3s; }
                .stagger-item:nth-child(4) { animation-delay: 0.4s; }
                .stagger-item:nth-child(5) { animation-delay: 0.5s; }
                
                @keyframes staggerFadeIn {
                    to {
                        opacity: 1;
                        transform: translateY(0);
                    }
                }
            `;
            document.head.appendChild(style);
        }
    }

    updateAllNavigationLinks() {
        document.querySelectorAll('a[href]').forEach(link => {
            const url = this.routeURL(link.getAttribute('href'));
            if (url) link.setAttribute('href', url.pathname + url.search + url.hash);
        });
        this.markActivePage();
    }

    markActivePage() {
        const currentPage = window.location.pathname.split('/').pop() || 'index.html';
        
        // Remove active class from all nav links
        document.querySelectorAll('.nav-link').forEach(link => {
            link.classList.remove('active');
        });
        
        // Add active class to current page link
        document.querySelectorAll('.nav-link').forEach(link => {
            const href = link.getAttribute('href');
            if (href && href.includes(currentPage)) {
                link.classList.add('active');
            }
        });
        
        // Special handling for home page
        if (currentPage === 'index.html' || currentPage === '') {
            const homeLink = document.querySelector('.nav-link[href="index.html"], .nav-link[href="/"]');
            if (homeLink) homeLink.classList.add('active');
        }
    }

    setupBackButton() {
        // Handle browser back button
        window.addEventListener('popstate', () => {
            document.body.classList.add('page-transitioning');
            setTimeout(() => {
                document.body.classList.remove('page-transitioning');
            }, 300);
        });
    }

    // Utility function to add loading indicator
    showLoading(element) {
        const loader = document.createElement('span');
        loader.className = 'loading-indicator';
        element.appendChild(loader);
        return loader;
    }

    hideLoading(loader) {
        if (loader && loader.parentNode) {
            loader.parentNode.removeChild(loader);
        }
    }

    // Add fade-in animation to elements
    animateFadeIn(selector) {
        const elements = document.querySelectorAll(selector);
        elements.forEach((el, index) => {
            el.classList.add('fade-in');
            el.style.animationDelay = `${index * 0.1}s`;
        });
    }

    // Add stagger animation to list items
    animateStagger(selector) {
        const elements = document.querySelectorAll(selector);
        elements.forEach(el => {
            el.classList.add('stagger-item');
        });
    }
}

// Initialize smart router when DOM is ready
let smartRouter;
document.addEventListener('DOMContentLoaded', () => {
    smartRouter = new SmartRouter();
    
    // Add fade-in animations to main content
    smartRouter.animateFadeIn('.hero-section, .section');
    
    // Add stagger animations to cards
    smartRouter.animateStagger('.venue-card, .event-card, .list-card, .post-card');
});

// Export for use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = SmartRouter;
}

/* === js/sl-phase7d-polish.js === */
/* Phase 7D — Premium polish runtime hooks
 * - Top loading bar during navigation
 * - Heart-pop animation when favoriting (hooks into existing favorite buttons)
 * - AI Concierge typing-dots polisher
 * - Image lazy-load fade-in
 *
 * Runs after DCL. Idempotent.
 */
(function () {
  'use strict';
  if (window.__sl_polish_loaded) return;
  window.__sl_polish_loaded = true;

  // ── Top loading bar ───────────────────────────────────────────────
  function ensureLoaderEl() {
    var el = document.getElementById('sl-top-loader');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sl-top-loader';
      el.className = 'sl-top-loader';
      document.body && document.body.appendChild(el);
    }
    return el;
  }
  function showLoader() {
    var el = ensureLoaderEl();
    if (el) el.classList.add('active');
  }
  function hideLoader() {
    var el = document.getElementById('sl-top-loader');
    if (el) el.classList.remove('active');
  }
  // Fire on link click that navigates within site
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    if (a.target === '_blank') return;
    try {
      var u = new URL(href, location.href);
      if (u.origin !== location.origin) return;
      if (u.pathname === location.pathname && u.search === location.search) return;
    } catch (_) { return; }
    showLoader();
  }, true);
  window.addEventListener('pageshow', hideLoader);
  window.addEventListener('beforeunload', showLoader);

  // ── Heart pop when favorite button is clicked ─────────────────────
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-fav-btn], .sl-fav-btn, .sl-venue-save-btn, .fav-btn, [data-action="favorite"]');
    if (!btn) return;
    var icon = btn.querySelector('i.fa-heart, .fa-heart, .fas');
    if (icon) {
      icon.classList.remove('sl-heart-pop');
      // restart animation
      void icon.offsetWidth;
      icon.classList.add('sl-heart-pop');
      setTimeout(function () { icon.classList.remove('sl-heart-pop'); }, 500);
    }
  });

  // ── Image fade-in on load ─────────────────────────────────────────
  function markLoaded(img) {
    if (img.complete && img.naturalWidth > 0) {
      img.classList.add('sl-img-loaded');
    } else {
      img.addEventListener('load', function () { img.classList.add('sl-img-loaded'); }, { once: true });
      img.addEventListener('error', function () { img.classList.add('sl-img-loaded'); }, { once: true });
    }
  }
  function markAll() {
    document.querySelectorAll('img[loading="lazy"]:not(.sl-img-loaded)').forEach(markLoaded);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markAll);
  } else {
    markAll();
  }
  // Watch for newly inserted images (venue cards, etc.)
  if ('MutationObserver' in window) {
    var mo = new MutationObserver(function (records) {
      for (var r of records) {
        for (var n of r.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.matches && n.matches('img[loading="lazy"]')) markLoaded(n);
          if (n.querySelectorAll) n.querySelectorAll('img[loading="lazy"]').forEach(markLoaded);
        }
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  // ── AI Concierge typing indicator helper ─────────────────────────
  // Public API: window.SLPolish.showTyping(container) returns the typing element.
  // Concierge can call SLPolish.showTyping(panel) → polished dots, .hideTyping() to remove.
  window.SLPolish = window.SLPolish || {};
  window.SLPolish.showTyping = function (container) {
    if (!container) return null;
    var existing = container.querySelector('.sl-typing-dots');
    if (existing) return existing;
    var d = document.createElement('div');
    d.className = 'sl-typing-dots';
    d.setAttribute('aria-label', 'Thinking…');
    d.innerHTML = '<span></span><span></span><span></span>';
    container.appendChild(d);
    return d;
  };
  window.SLPolish.hideTyping = function (container) {
    if (!container) return;
    var d = container.querySelector('.sl-typing-dots');
    if (d) d.remove();
  };
  window.SLPolish.showLoader = showLoader;
  window.SLPolish.hideLoader = hideLoader;
})();
