/**
 * SceneLink First-Party Analytics
 *
 * Lightweight event tracker. Keeps pending events in memory, isolated by auth session,
 * best-effort POSTs to /api/analytics/event, non-blocking.
 * Respects Do Not Track header.
 */
(function(){
    'use strict';

    // Legacy queues were persisted across account changes. Never replay them.
    try { localStorage.removeItem('sl_analytics_queue'); } catch(_) {}
    try { sessionStorage.removeItem('sl_analytics_session'); } catch(_) {}

    if (navigator.doNotTrack === '1' || window.doNotTrack === '1') {
        window.SLAnalytics = { track: function(){}, flush: function(){}, disabled: true };
        return;
    }

    var MAX_QUEUE = 50;
    var FLUSH_DELAY_MS = 5000;
    var FLUSH_ENDPOINT = '/api/analytics/event';
    var scope, flushTimer;

    function syncScope(){
        var token;
        try { token = localStorage.getItem('sl_jwt_token') || ''; } catch(_) { token = null; }
        if (!scope || scope.token !== token) {
            clearTimeout(flushTimer);
            scope = { token: token, queue: [], session: null, inflight: false };
        }
        return scope;
    }

    function getSession(){
        var current = syncScope();
        var s = current.session;
        if (!s || (Date.now() - s.last) > 30 * 60 * 1000) {
            s = {
                id: 'sess_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
                start: Date.now(),
                last: Date.now()
            };
            current.session = s;
        }
        s.last = Date.now();
        return s;
    }

    function getQueue(){ return syncScope().queue.slice(); }

    function scheduleFlush(){
        clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
    }

    function flush(){
        var current = syncScope();
        if (current.token === null || !current.queue.length || current.inflight) return;
        var toSend = current.queue.slice();
        current.inflight = true;
        var succeeded = false;
        try {
            var body = JSON.stringify({ events: toSend });
            var headers = { 'Content-Type': 'application/json' };
            if (current.token) headers['Authorization'] = 'Bearer ' + current.token;

            // Beacon cannot attach Authorization. Use the captured session's
            // bearer even on pagehide. Late responses must not touch a new scope.
            fetch(FLUSH_ENDPOINT, {
                method: 'POST',
                headers: headers,
                body: body,
                keepalive: true
            }).then(function(r){
                if (r.ok) {
                    succeeded = true;
                    current.queue = current.queue.filter(function(e){ return !toSend.includes(e); });
                }
            }).catch(function(){}).finally(function(){
                current.inflight = false;
                if (syncScope() === current && current.queue.length &&
                    (succeeded || current.queue.some(function(e){ return !toSend.includes(e); }))) {
                    scheduleFlush();
                }
            });
        } catch(_) { current.inflight = false; }
    }

    function track(event, properties){
        try {
            var current = syncScope();
            if (current.token === null) return;
            var sess = getSession();
            var evt = {
                event: event,
                ts: Date.now(),
                session_id: sess.id,
                url: location.pathname + location.search,
                referrer: document.referrer || null,
                ...(properties || {})
            };
            current.queue.push(evt);
            current.queue = current.queue.slice(-MAX_QUEUE);
            scheduleFlush();
            // Also console-log in dev for debugging (detect non-production by hostname)
            if (/localhost|127\.0\.0\.1/.test(location.hostname)) {
                console.debug('[SLAnalytics]', event, properties);
            }
        } catch(_){}
    }

    // ── Auto-track page views ──
    function trackPageView(){
        track('page_view', {
            title: document.title,
            path: location.pathname,
            hash: location.hash || null
        });
    }

    // ── Auto-wire common app events ──
    function bindEvents(){
        // SLState / unified action events
        window.addEventListener('sl:saved',        function(e){ track('venue_save',    { venue_id: e.detail && e.detail.id }); });
        window.addEventListener('sl:unsaved',      function(e){ track('venue_unsave',  { venue_id: e.detail && e.detail.id }); });
        window.addEventListener('sl:plan-created', function(e){ track('plan_create',   { plan_id: e.detail && e.detail.id }); });
        window.addEventListener('sl:checked-in',   function(e){ track('checkin',       { venue_id: e.detail && e.detail.venue_id }); });
        window.addEventListener('sl:review-posted',function(e){ track('review_post',   { venue_id: e.detail && e.detail.venue_id }); });
        window.addEventListener('sl:concierge-ask',function(e){ track('concierge_query', { q: (e.detail && e.detail.query || '').slice(0, 200) }); });
        window.addEventListener('sl:booking-click',function(e){ track('booking_click', { venue_id: e.detail && e.detail.venue_id, provider: e.detail && e.detail.provider }); });
        window.addEventListener('sl:auth-login',   function(e){ track('auth_login',    { method: e.detail && e.detail.method }); });
        window.addEventListener('sl:auth-signup',  function(e){ track('auth_signup',   { method: e.detail && e.detail.method }); });

        window.addEventListener('sl-auth-changed', syncScope);
        window.addEventListener('storage', function(e){ if (e.key === null || e.key === 'sl_jwt_token') syncScope(); });

        // Flush on visibility change (page leave)
        document.addEventListener('visibilitychange', function(){
            if (document.visibilityState === 'hidden') flush();
        });
        window.addEventListener('pagehide', flush);
    }

    window.SLAnalytics = {
        track: track,
        flush: flush,
        getSession: getSession,
        getQueue: getQueue,
        disabled: false
    };

    // Boot
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function(){
            bindEvents();
            trackPageView();
        });
    } else {
        bindEvents();
        trackPageView();
    }
})();