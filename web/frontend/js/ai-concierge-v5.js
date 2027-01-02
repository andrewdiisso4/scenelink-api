/* ==============================================
   SceneLink AI Concierge v5 — Full Real-Data
   ============================================== */
(function () {
    'use strict';

    if (window.__slConciergeV5) return;
    window.__slConciergeV5 = true;

    // Kill any previous instance cleanly
    document.querySelectorAll('.sl-concierge-fab, .sl-concierge-panel, [class*="concierge-fab"]:not(.sl-concierge-fab-v5), [class*="concierge-panel"]:not(.sl-concierge-panel-v5)').forEach(function (el) {
        try { el.remove(); } catch (_) {}
    });
    window.__slConciergeV3 = true; // blocks v3 from reinitializing

    var API_BASE = (window.SLConfig && (window.SLConfig.API_BASE_URL || window.SLConfig.API_URL)) || '/api';

    /* ═══════════════════════════════════════════════════════
       API CLIENTS
       ═══════════════════════════════════════════════════════ */
    async function apiGet(path) {
        try {
            var res = await fetch(API_BASE + path, { headers: { 'Accept': 'application/json' } });
            if (!res.ok) return null;
            return await res.json();
        } catch (e) { return null; }
    }

    async function searchVenues(q, limit) {
        limit = limit || 4;
        var data = await apiGet('/venues/search?q=' + encodeURIComponent(q) + '&limit=' + limit);
        if (!data) return [];
        return (Array.isArray(data) ? data : (data.venues || data.results || data.data || [])).slice(0, limit);
    }

    async function fetchVenues(params) {
        params = params || {};
        var qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
        var data = await apiGet('/venues?' + qs);
        if (!data) return [];
        return Array.isArray(data) ? data : (data.venues || []);
    }

    async function fetchTonight(limit) {
        return fetchVenues({limit: limit || 4, sort: 'name'});
    }

    async function fetchNightlife(limit) {
        limit = limit || 4;
        var data = await apiGet('/venues/nightlife?limit=' + limit);
        if (!data) return [];
        return (Array.isArray(data) ? data : (data.venues || [])).slice(0, limit);
    }

    async function fetchEvents(limit) {
        limit = limit || 4;
        var data = await apiGet('/events?limit=' + limit);
        if (!data) return [];
        var items = Array.isArray(data) ? data : (data.events || []);
        // Filter out past events
        var now = Date.now();
        return items.filter(function (e) {
            if (!e.start_date && !e.event_date) return true;
            var d = new Date(e.start_date || e.event_date).getTime();
            return d > now - 86400000;
        }).slice(0, limit);
    }

    /* ═══════════════════════════════════════════════════════
       CONTEXT & PERSONALITY
       ═══════════════════════════════════════════════════════ */
    function getPageContext() {
        var path = window.location.pathname.toLowerCase();
        if (path.indexOf('tonight') > -1) return { page: "Tonight's Picks", type: 'tonight' };
        if (path.indexOf('nightlife') > -1) return { page: 'Nightlife', type: 'nightlife' };
        if (path.indexOf('event') > -1) return { page: 'Events', type: 'events' };
        if (path.indexOf('explore') > -1) return { page: 'Explore', type: 'explore' };
        if (path.indexOf('social') > -1) return { page: 'Social', type: 'social' };
        if (path.indexOf('plan') > -1) return { page: 'Plan with Friends', type: 'planning' };
        if (path.indexOf('profile') > -1) return { page: 'Profile', type: 'profile' };
        return { page: 'Home', type: 'home' };
    }

    // Signature prompt chips shown everywhere
    var SIGNATURE_CHIPS = [
        'Plan my night', 'Dinner then drinks', 'Date night',
        'Late-night spots', 'Group plans', 'Upscale vibe',
        'Low-key drinks', 'Explore venues'
    ];
    function getQuickActions(ctx) {
        switch (ctx.type) {
            case 'nightlife': return ['Plan my night', 'Late-night spots', 'Rooftop bars', 'Upscale vibe'];
            case 'events':    return ['Explore venues', "What's tonight", 'This weekend', 'Live music'];
            case 'tonight':   return ['Plan my night', 'Dinner then drinks', 'Date night', 'Late-night spots'];
            case 'explore':   return ['Plan my night', 'Upscale vibe', 'Low-key drinks', 'Explore venues'];
            case 'social':    return ['Explore venues', 'Browse venues', 'Plan my night', 'Date night'];
            case 'planning':  return ['Plan my night', 'Group plans', 'Dinner then drinks', 'Date night'];
            case 'profile':   return SIGNATURE_CHIPS.slice(0, 4);
            default:          return SIGNATURE_CHIPS.slice(0, 4);
        }
    }

    function getGreeting() {
        var h = new Date().getHours();
        if (h < 12) return 'Good morning';
        if (h < 18) return 'Good afternoon';
        return 'Good evening';
    }

    /* ═══════════════════════════════════════════════════════
       QUERY CLASSIFIER
       ═══════════════════════════════════════════════════════ */
    // Last-resort client parser. The API lexicon (neighborhoods table, 52 areas
    // plus aliases) is authoritative; this list only runs if that request fails.
    // Longest phrase first so "south boston waterfront" wins over "south boston".
    var NEIGHBORHOODS = [
        'south boston waterfront','wellington-harrington','cambridge highlands','financial district','downtown crossing','neighborhood nine','washington square','leather district','seaport district','theater district','theatre district','coolidge corner','north cambridge','strawberry hill','central square','east cambridge','fenway kenmore','fenway/kenmore','harvard square','kendall square','west cambridge','cambridgeport','huron village','jamaica plain','mid cambridge','mid-cambridge','nubian square','porter square','davis square','inman square','mission hill','south boston','union square','west roxbury','bay village','beacon hill','charlestown','east boston','central sq','dorchester','fort point','harvard sq','kendall sq','roslindale','somerville','arlington','braintree','brookline','cambridge','chinatown','hyde park','lexington','north end','porter sq','riverside','south end','watertown','back bay','brighton','downtown','inman sq','longwood','mattapan','northend','west end','winthrop','allston','backbay','baldwin','belmont','chelsea','everett','kenmore','medford','melrose','needham','roxbury','seaport','southie','waltham','dedham','eastie','fenway','malden','milton','newton','quincy','revere'
    ];

    var CUISINE_MAP = {
        'italian': 'italian', 'pasta': 'italian', 'pizza': 'italian',
        'japanese': 'japanese', 'sushi': 'japanese', 'omakase': 'japanese', 'ramen': 'japanese',
        'seafood': 'seafood', 'oyster': 'seafood', 'lobster': 'seafood', 'fish': 'seafood',
        'spanish': 'spanish', 'tapas': 'spanish', 'paella': 'spanish',
        'mediterranean': 'mediterranean', 'meze': 'mediterranean', 'greek': 'mediterranean',
        'french': 'french', 'bistro': 'french',
        'mexican': 'mexican', 'tacos': 'mexican', 'margarita': 'mexican',
        'chinese': 'chinese', 'dim sum': 'chinese',
        'thai': 'thai', 'vietnamese': 'vietnamese', 'korean': 'korean',
        'indian': 'indian', 'curry': 'indian',
        'american': 'american', 'burger': 'burger', 'steak': 'steakhouse',
        'bbq': 'bbq', 'barbecue': 'bbq', 'brunch': 'brunch'
    };

    function classifyQuery(q) {
        q = (q || '').toLowerCase().trim();

        // Greetings — non-search
        if (/^(hi|hello|hey|howdy|yo|sup|what's up)\b/i.test(q)) return { type: 'greeting' };
        if (/^(thanks|thank you|thx|cheers|appreciate)\b/i.test(q)) return { type: 'thanks' };
        if (/^(bye|goodbye|see ya|later)\b/i.test(q)) return { type: 'bye' };
        if (/^(help|what can you do|how does this work)\b/i.test(q)) return { type: 'help' };

        // Time-based
        if (/\b(tonight|right now|open now|happening now|what's on|what is on)\b/i.test(q)) return { type: 'tonight' };
        if (/\b(tomorrow|weekend|this week|next week)\b/i.test(q)) return { type: 'events' };

        // Neighborhood detection
        for (var i = 0; i < NEIGHBORHOODS.length; i++) {
            if (q.indexOf(NEIGHBORHOODS[i]) > -1) {
                return { type: 'neighborhood', value: NEIGHBORHOODS[i] };
            }
        }

        // Category detection
        if (/\b(rooftop|terrace)\b/i.test(q)) return { type: 'search', value: 'rooftop', label: 'rooftop bars' };
        if (/\b(cocktail|speakeasy|mixology|martini)\b/i.test(q)) return { type: 'search', value: 'cocktail', label: 'cocktail spots' };
        if (/\b(nightclub|club|dancing|dance floor|dj)\b/i.test(q)) return { type: 'nightlife', label: 'nightclubs & dance spots' };
        if (/\b(live music|jazz|concert|band|music venue)\b/i.test(q)) return { type: 'search', value: 'live music', label: 'live music venues' };
        if (/\b(event|festival|show|happening)\b/i.test(q)) return { type: 'events' };

        // Vibe detection
        if (/\b(date|romantic|anniversary|intimate|special occasion)\b/i.test(q)) return { type: 'vibe', value: 'romantic', label: 'date night spots' };
        if (/\b(group|friends|birthday|party|large|celebration)\b/i.test(q)) return { type: 'vibe', value: 'lively', label: 'group-friendly spots' };
        if (/\b(cheap|budget|affordable|inexpensive)\b/i.test(q)) return { type: 'vibe', value: 'budget', label: 'budget-friendly spots' };
        if (/\b(fancy|upscale|high end|luxury|michelin)\b/i.test(q)) return { type: 'vibe', value: 'upscale', label: 'upscale fine dining' };
        if (/\b(casual|laid back|chill|relaxed)\b/i.test(q)) return { type: 'vibe', value: 'casual', label: 'casual spots' };
        if (/\b(happy hour|after work|drinks after)\b/i.test(q)) return { type: 'search', value: 'happy hour', label: 'happy hour spots' };
        if (/\b(outdoor|patio|al fresco|beer garden)\b/i.test(q)) return { type: 'search', value: 'outdoor', label: 'outdoor dining & patios' };

        // Cuisine detection
        for (var key in CUISINE_MAP) {
            if (q.indexOf(key) > -1) {
                return { type: 'cuisine', value: CUISINE_MAP[key], label: key + ' spots' };
            }
        }

        // Generic restaurant/bar
        if (/\b(restaurant|dinner|eat|food|hungry|dining)\b/i.test(q)) return { type: 'search', value: 'restaurant', label: 'restaurants' };
        if (/\b(bar|drink|drinks|pub|brewery)\b/i.test(q)) return { type: 'search', value: 'bar', label: 'bars' };

        // Fallback — free-text search
        if (q.length >= 3) return { type: 'search', value: q, label: 'matches' };
        return { type: 'unknown' };
    }

    /* ═══════════════════════════════════════════════════════
       CONVERSATION ENGINE
       ═══════════════════════════════════════════════════════ */
    // ═══════════════════════════════════════════════════════════════
    //  Backend-first generateResponse
    //  Tries POST /api/concierge (real intent + DB queries), falls back to
    //  the local client-side classifier if backend is unreachable.
    // ═══════════════════════════════════════════════════════════════
    var _conciergeSession = 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
    var _backendAvailable = null;
    var sessionGeneration = 0;
    var _typedPlan = null;
    var _convoHistory = []; // last few turns for multi-turn context
    var _searchContext = null; // bounded public preferences returned by the backend
    var _requestQueue = Promise.resolve();
    var _chatV2 = null;      // null: try v2 chat; false: endpoint missing, use the legacy route
    var _chatState = null;   // server-issued follow-up state (shown ids + bounded filters)
    var _chatLocation = null; // approximate, tab-memory only, after the user taps "Use my location"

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
    function getAuthToken() {
        try {
            return (window.SLAuth && typeof SLAuth.getToken === 'function' && SLAuth.getToken()) ||
                   localStorage.getItem('sl_auth_token') ||
                   localStorage.getItem('sl_jwt_token') ||
                   null;
        } catch (_) { return null; }
    }

    function isCurrentSession(generation, token) {
        return generation === sessionGeneration && token === getAuthToken();
    }

    async function getPilotAvailability(token) {
        if (!token || _backendAvailable === false) return false;
        var controller = new AbortController();
        var timeout = setTimeout(function () { controller.abort(); }, 1200);
        try {
            var res = await fetch(API_BASE + '/concierge/capabilities', {
                headers: { 'Accept': 'application/json', 'Authorization': 'Bearer ' + token },
                cache: 'no-store',
                signal: controller.signal
            });
            return res.ok && (await res.json()).ai_pilot === true;
        } catch (_) { return false; }
        finally { clearTimeout(timeout); }
    }

    function generateResponse(query, optIn) {
        var generation = sessionGeneration;
        var token = getAuthToken();
        var pending = _requestQueue.then(function () {
            if (!isCurrentSession(generation, token)) return null;
            return requestConciergeResponse(query, optIn === true && !!token, token);
        });
        _requestQueue = pending.catch(function () {});
        return pending;
    }

    async function requestConciergeResponse(query, optIn, tok) {
        var generation = sessionGeneration;

        if (_backendAvailable !== false) {
            try {
                var headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
                if (tok) headers['Authorization'] = 'Bearer ' + tok;

                // Build pageContext from current page (no PII)
                var pageContext = { pageId: (location.pathname.split('/').pop() || 'index').replace(/\.html$/, '') };
                if (_searchContext !== null) pageContext.search = _searchContext;
                // Pointer to what the user is viewing (venue, event, neighborhood); the API re-reads facts.
                var pagePointer = null;
                try { pagePointer = window.SLPageContext ? window.SLPageContext() : null; } catch (_) { pagePointer = null; }
                if (optIn && _typedPlan !== null) pageContext.typedPlan = _typedPlan;
                _typedPlan = null;

                var controller = new AbortController();
                var timer = setTimeout(function () { controller.abort(); }, 20000);
                var res = await fetch(API_BASE + '/concierge', {
                    method: 'POST',
                    headers: headers,
                    signal: controller.signal,
                    body: JSON.stringify({
                        message: query,
                        ai: optIn,
                        session_id: _conciergeSession,
                        history: _convoHistory.slice(-6),
                        context: pageContext,
                        page: pagePointer
                    })
                });
                clearTimeout(timer);
                timer = null;
                if (!isCurrentSession(generation, tok)) return null;
                if (res.status === 429) {
                    _backendAvailable = true;
                    var rd = await res.json().catch(function(){ return {}; });
                    if (!isCurrentSession(generation, tok)) return null;
                    return {
                        text: rd.reply || 'Whoa — slow down for a moment. Try again in a few seconds.',
                        plan: null, venueCards: [], quickReplies: [], requiresLogin: false, isLoggedIn: !!tok, notice: null
                    };
                }
                if (res.ok) {
                    _backendAvailable = true;
                    var data = await res.json();
                    if (!isCurrentSession(generation, tok)) return null;
                    if (data.ok) {
                        _searchContext = data.search_context || null;
                        if (optIn && data.source === 'openai') _typedPlan = data.typed_plan || null;
                        // Track conversation for context
                        _convoHistory.push({ role: 'user', content: query });
                        var reply = typeof data.response === 'string' ? data.response : (data.reply || '');
                        if (reply) _convoHistory.push({ role: 'assistant', content: reply });
                        if (_convoHistory.length > 10) _convoHistory = _convoHistory.slice(-10);
                        // Let the map (or any page) show these grounded results.
                        try { window.dispatchEvent(new CustomEvent('sl-concierge-results', { detail: { venues: Array.isArray(data.venues) ? data.venues : [], events: Array.isArray(data.events) ? data.events : [] } })); } catch (_) {}

                        return {
                            text: reply,
                            plan: data.itinerary || data.recommendedPlan || null,
                            venueCards: Array.isArray(data.venues) ? data.venues : (data.venueCards || []),
                            recommendedVenues: data.recommendedVenues || [],
                            recommendedEvents: Array.isArray(data.events) ? data.events : (data.recommendedEvents || []),
                            quickReplies: data.quickReplies || [],
                            notice: data.notice || null,
                            isLoggedIn: !!tok,
                            requiresLogin: !!data.requiresLogin,
                            source: data.source || null,
                            intent: data.intent
                        };
                    }
                }
                if (res.status >= 400 && res.status < 500) {
                    var ed = await res.json().catch(function(){ return {}; });
                    if (!isCurrentSession(generation, tok)) return null;
                    return {
                        text: ed.error || 'That message didn\u2019t work — try rephrasing?',
                        plan: null, venueCards: [], quickReplies: [], requiresLogin: false, isLoggedIn: !!tok, notice: null
                    };
                }
                _backendAvailable = false;
            } catch (err) {
                if (timer) clearTimeout(timer);
                if (!isCurrentSession(generation, tok)) return null;
                if (err && err.name === 'AbortError') {
                    return {
                        text: 'That request timed out. Please try again.',
                        plan: null, venueCards: [], quickReplies: [], requiresLogin: false, isLoggedIn: !!tok, notice: null, source: 'timeout'
                    };
                }
                console.warn('[concierge] backend unavailable, using client fallback');
                _backendAvailable = false;
            }
        }

        // Last-resort client-side fallback (should rarely hit — backend has its own fallback)
        var cs = await generateResponseClientSide(query);
        if (!isCurrentSession(generation, tok)) return null;
        return {
            text: cs.text,
            plan: null,
            venueCards: cs.venues || [],
            recommendedVenues: [],
            quickReplies: [],
            notice: null,
            isLoggedIn: !!getAuthToken(),
            requiresLogin: true,
            source: 'client-fallback'
        };
    }

    function buildFollowUp(intent, venues) {
        if (!intent || !venues || !venues.length) return '';
        if (intent.is_booking) return 'Tap the book button on any card to reserve. I can also plan a night with friends — just ask!';
        if (intent.cuisines && intent.cuisines.indexOf('italian') !== -1 && intent.neighborhoods && intent.neighborhoods.indexOf('north end') !== -1) {
            return 'Open a venue page for the stored neighborhood, price, and hours. Missing details are not filled in.';
        }
        if (intent.vibes && intent.vibes.indexOf('romantic') !== -1) {
            return 'These are directory matches. Hours and seating still need confirmation with each venue.';
        }
        if (intent.times && intent.times.indexOf('tonight') !== -1) {
            return 'Tap any venue to save it, or "Plan with friends" to vote together.';
        }
        return 'Want me to narrow by price, vibe, or time?';
    }

    async function generateResponseClientSide(query) {
        var c = classifyQuery(query);

        switch (c.type) {
            case 'greeting':
                return {
                    text: getGreeting() + "! I'm your SceneLink guide to Boston's best dining and nightlife. What are you in the mood for?",
                    quickActions: getQuickActions(getPageContext())
                };

            case 'thanks':
                return { text: "You're welcome — have a great night out! Let me know if you need anything else." };

            case 'bye':
                return { text: 'See you next time! Enjoy Boston. 🥂' };

            case 'help':
                return {
                    text: "I can help you find:<br>• <strong>Restaurants</strong> — by cuisine, vibe, or neighborhood<br>• <strong>Bars & Nightlife</strong> — cocktail bars, rooftops, clubs<br>• <strong>Events</strong> — events tonight or this week<br>• <strong>Plans</strong> — date night, group dinner, bar crawl ideas<br><br>Try asking: \"Italian in the North End\" or \"rooftop bars with views\".",
                    quickActions: ['Tonight', 'Date night', 'Rooftops', 'Happy hour']
                };

            case 'tonight': {
                var venues = await fetchTonight(4);
                if (!venues.length) venues = await fetchVenues({ limit: 4, sort: 'name' });
                return {
                    text: venues.length
                        ? "Directory suggestions to explore (alphabetical, not live popularity or verified availability):"
                        : "I couldn't load tonight's picks right now. Try again in a moment.",
                    venues: venues,
                    followUp: venues.length ? 'Tap any venue for details, or save your favorites to build a plan.' : ''
                };
            }

            case 'events': {
                var events = await fetchEvents(4);
                return {
                    text: events.length
                        ? "Here's what's coming up in Boston:"
                        : "I don't see upcoming events right now — try checking back later.",
                    events: events
                };
            }

            case 'neighborhood': {
                var nb = c.value;
                var venues = await fetchVenues({ neighborhood: nb, limit: 4 });
                if (!venues.length) venues = await searchVenues(nb, 4);
                var nbCap = nb.replace(/\b\w/g, function (x) { return x.toUpperCase(); });
                return {
                    text: venues.length
                        ? "Top picks in <strong>" + nbCap + "</strong>:"
                        : "I couldn't find anything in " + nbCap + " right now. Try another neighborhood?",
                    venues: venues,
                    followUp: venues.length ? 'Want me to narrow by vibe, cuisine, or price?' : ''
                };
            }

            case 'nightlife': {
                var venues = await fetchNightlife(4);
                return {
                    text: venues.length ? (c.label ? "Best " + c.label + " in Boston:" : "Boston's top nightlife picks:") : "I couldn't load nightlife right now.",
                    venues: venues
                };
            }

            case 'cuisine': {
                var venues = await searchVenues(c.value, 4);
                return {
                    text: venues.length
                        ? "Matching <strong>" + c.label + "</strong> in Boston:"
                        : "I couldn't find " + c.label + " right now — try a different cuisine?",
                    venues: venues
                };
            }

            case 'vibe': {
                var venues = await searchVenues(c.value, 4);
                return {
                    text: venues.length ? "Matching " + (c.label || 'picks') + ":" : "Nothing matches right now.",
                    venues: venues,
                    followUp: c.value === 'romantic' ? 'These are directory matches. Hours and seating still need confirmation with each venue.' : ''
                };
            }

            case 'search': {
                var venues = await searchVenues(c.value, 4);
                return {
                    text: venues.length
                        ? "Here's what I found for <strong>" + c.value + "</strong>:"
                        : "I couldn't find \"" + c.value + "\" — try a different term?",
                    venues: venues
                };
            }

            default:
                return {
                    text: "I'd love to help! Try asking me about cuisines (\"Italian food\"), neighborhoods (\"South End\"), vibes (\"date night\"), or times (\"events tonight\").",
                    quickActions: ['Tonight', 'Date night', 'North End', 'Rooftops']
                };
        }
    }

    /* ═══════════════════════════════════════════════════════
       UI — CARDS
       ═══════════════════════════════════════════════════════ */
    function safeAttr(s) { return String(s || '').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

    function venueCard(v) {
        // Licensed images are scoped to attributed markup, never copied into saved-item metadata.
        var licensedMarkup = window.SLVenueData && window.SLVenueData.licensedPhotoMarkup
            ? window.SLVenueData.licensedPhotoMarkup(v) : '';
        var img = (window.SLVenueImages && SLVenueImages.pick(v)) ||
            v.cover_image_url || v.image_url ||
            (v.image_urls && v.image_urls[0]) ||
            '/assets/img/placeholder-venue.svg';
        var rating = v.metrics_status === 'verified' && v.rating ? parseFloat(v.rating).toFixed(1) : '';
        var price = v.price_level ? '$'.repeat(Math.max(1, Math.min(4, v.price_level))) : (v.price || '');
        var type = v.type || v.cuisine || 'Venue';
        var nbhd = v.neighborhood || '';
        var desc = v.short_desc || v.description || '';
        if (desc.length > 110) desc = desc.substring(0, 107) + '…';
        var venueId = v.id || '';
        var venueSlug = v.slug || venueId;

        // Booking remains on SceneLink; a provider URL is not a supported integration.
        var bookBtn = venueId ? '<button class="slc-btn-book" data-venue-id="' + safeAttr(venueId) + '" title="Check in-site booking capability">Booking status</button>' : '';
        var pageLink = v.slug ? '<a class="slc-venue-page" href="/venues/' + encodeURIComponent(v.slug) + '">Venue page</a>' : '';
        if (venueId) pageLink += '<a class="slc-venue-page slc-map-link" href="/map?focus=' + encodeURIComponent('venue:' + venueId) + '" aria-label="' + safeAttr('Show ' + (v.name || 'venue') + ' on the map') + '">Map</a>';

        return '<div class="slc-venue-card"' + (licensedMarkup ? ' style="display:block"' : '') + ' data-venue-id="' + safeAttr(venueId) + '" data-venue-slug="' + safeAttr(venueSlug) + '">' +
            (licensedMarkup || ('<div class="slc-venue-img" style="background-image:url(\'' + img + '\')">' +
                (rating ? '<span class="slc-venue-rating"><i class="fas fa-star"></i> ' + rating + '</span>' : '') +
            '</div>')) +
            '<div class="slc-venue-body">' +
                '<div class="slc-venue-name">' + safeAttr(v.name || 'Venue') + '</div>' +
                '<div class="slc-venue-meta">' + safeAttr(type) + (nbhd ? ' · ' + safeAttr(nbhd) : '') + (price ? ' · ' + price : '') + '</div>' +
                (desc ? '<div class="slc-venue-desc">' + safeAttr(desc) + '</div>' : '') +
                '<div class="slc-venue-actions">' +
                    '<button class="slc-btn-view" data-action="view">View</button>' +
                    pageLink +
                    bookBtn +
                    (venueId ? '<button type="button" class="slc-btn-icon" data-action="save-list" data-venue-id="' + safeAttr(venueId) + '" data-venue-name="' + safeAttr(v.name) + '" aria-label="Save to a list">List</button>' : '') +
                    '<button class="slc-btn-icon" data-sl-action="save" data-sl-venue-id="' + safeAttr(venueId) + '" data-sl-venue-name="' + safeAttr(v.name) + '" data-sl-venue-type="' + safeAttr(type) + '" data-sl-venue-neighborhood="' + safeAttr(nbhd) + '" data-sl-venue-image="' + safeAttr(img) + '" aria-label="Save"><i class="far fa-heart"></i></button>' +
                    '<button class="slc-btn-icon" data-sl-action="plan" data-sl-venue-id="' + safeAttr(venueId) + '" data-sl-venue-name="' + safeAttr(v.name) + '" data-sl-venue-type="' + safeAttr(type) + '" data-sl-venue-neighborhood="' + safeAttr(nbhd) + '" data-sl-venue-image="' + safeAttr(img) + '" aria-label="Plan with friends"><i class="fas fa-plus"></i></button>' +
                    '<button class="slc-btn-icon" data-sl-action="share" data-sl-venue-id="' + safeAttr(venueId) + '" data-sl-venue-name="' + safeAttr(v.name) + '" aria-label="Share"><i class="fas fa-arrow-up-from-bracket"></i></button>' +
                '</div>' +
            '</div>' +
        '</div>';
    }

    function eventCard(e) {
        var img = e.image_url || e.cover_image_url || '/assets/img/placeholder-venue.svg';
        var d = e.start_date || e.event_date;
        var dateStr = '';
        // Event dates are Boston calendar days (YYYY-MM-DD); never parse them as UTC midnight.
        var day = /^\d{4}-\d{2}-\d{2}/.exec(String(d || ''));
        if (day) dateStr = new Date(day[0] + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        function clock(t) { var m = /^(\d{2}):(\d{2})/.exec(t || ''); if (!m) return ''; var h = +m[1]; return (h % 12 || 12) + ':' + m[2] + (h >= 12 ? ' PM' : ' AM'); }
        var slots = Array.isArray(e.slots) ? e.slots : [];
        if (slots.length > 1) dateStr += ' · ' + slots.length + ' times from ' + clock(slots[0].start_time);
        else if (clock(e.start_time)) dateStr += ' · ' + clock(e.start_time);
        var links = e.id ? '<div class="slc-venue-actions"><a class="slc-venue-page" href="/events/' + encodeURIComponent(e.id) + '">' + (slots.length > 1 ? 'See times' : 'Event page') + '</a>' +
            '<a class="slc-venue-page slc-map-link" href="/map?focus=' + encodeURIComponent('event:' + e.id) + '" aria-label="' + safeAttr('Show ' + (e.title || 'event') + ' on the map') + '">Map</a></div>' : '';
        return '<div class="slc-event-card" data-event-id="' + safeAttr(e.id || '') + '">' +
            '<div class="slc-event-img" style="background-image:url(\'' + img + '\')"></div>' +
            '<div class="slc-event-body">' +
                '<div class="slc-event-title">' + safeAttr(e.title || e.name || 'Event') + '</div>' +
                '<div class="slc-event-meta">' + safeAttr(dateStr) + (e.venue_name ? ' · ' + safeAttr(e.venue_name) : '') + '</div>' +
                (e.short_description || e.description ? '<div class="slc-event-desc">' + safeAttr((e.short_description || e.description).substring(0, 100)) + '…</div>' : '') +
                links +
            '</div>' +
        '</div>';
    }

    // Small line icons for suggestion chips (inline SVG, no icon font needed).
    var CHIP_ICONS = {
        spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
        pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
        near: 'M12 3v3M12 18v3M3 12h3M18 12h3 M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
        coffee: 'M4 8h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z M16 9h1.5a2.5 2.5 0 0 1 0 5H16 M7 3v2M11 3v2',
        food: 'M6 3v8a2 2 0 0 0 4 0V3M8 11v10 M17 3c-1.5 1.5-2 3.5-2 6 0 1.5.7 2.5 2 3v9',
        drink: 'M4 4h16l-8 9z M12 13v7M8 20h8',
        music: 'M9 18V5l11-2v13 M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3z M20 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z',
        moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
        sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
        heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
        users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M2.5 20a6.5 6.5 0 0 1 13 0 M16 4.5a3.5 3.5 0 0 1 0 6.8M18 14.5a6.5 6.5 0 0 1 3.5 5.5',
        calendar: 'M4 6h16v14H4z M4 10h16M8 3v4M16 3v4',
        tag: 'M3 12V4h8l10 10-8 8z M7.5 8.5h.01',
        map: 'M9 4L3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5z M9 4v13M15 6.5v13',
        refresh: 'M20 12a8 8 0 1 1-2.3-5.7 M20 4v5h-5',
        plus: 'M12 5v14M5 12h14',
        clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2'
    };
    function chipIconKey(label) {
        var t = String(label || '').toLowerCase();
        if (/map/.test(t)) return 'map';
        if (/location|near me|closer|nearby/.test(t)) return 'near';
        if (/try again|show the list/.test(t)) return 'refresh';
        if (/new chat/.test(t)) return 'plus';
        if (/coffee|caf[eé]|work from/.test(t)) return 'coffee';
        if (/music|concert|live/.test(t)) return 'music';
        if (/late|midnight|nightclub/.test(t)) return 'moon';
        if (/brunch|breakfast|early|lunch|dinner|restaurant|food|sushi|sandwich|bites|italian|eat/.test(t)) return 'food';
        if (/drink|bar|cocktail|rooftop|happy hour|pub/.test(t)) return 'drink';
        if (/date|romantic/.test(t)) return 'heart';
        if (/group|friends/.test(t)) return 'users';
        if (/tonight|weekend|event|what’s on|what's on/.test(t)) return 'calendar';
        if (/cheap|budget|price|upscale/.test(t)) return 'tag';
        if (/open/.test(t)) return 'clock';
        if (/ in |only/.test(t)) return 'pin';
        return 'spark';
    }
    function chipIcon(label) {
        return '<svg class="slc-chip-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + CHIP_ICONS[chipIconKey(label)] + '"/></svg>';
    }

    /* ═══════════════════════════════════════════════════════
       BUILD UI
       ═══════════════════════════════════════════════════════ */
    function buildUI() {
        var fab = document.createElement('button');
        fab.className = 'sl-concierge-fab sl-concierge-fab-v5';
        fab.setAttribute('aria-label', 'Open SceneLink Concierge');
        fab.innerHTML =
            '<div class="slc-fab-pulse"></div>' +
            '<svg viewBox="0 0 24 24" width="26" height="26" fill="#0a0a0a"><path d="M12 2l2.4 5.4L20 9l-4.5 4 1.5 6L12 16l-5 3 1.5-6L4 9l5.6-1.6L12 2z"/></svg>' +
            '<span class="slc-fab-tooltip">Ask Concierge</span>';

        var panel = document.createElement('div');
        panel.className = 'sl-concierge-panel sl-concierge-panel-v5';
        var MSG_SPARK = '<svg class="slc-spark" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M11 2.6c.5 4.6 2.8 6.9 7.4 7.4-4.6.5-6.9 2.8-7.4 7.4-.5-4.6-2.8-6.9-7.4-7.4 4.6-.5 6.9-2.8 7.4-7.4z"/><path fill="currentColor" opacity=".85" d="M18.3 14.4c.25 1.9 1.1 2.75 3 3-1.9.25-2.75 1.1-3 3-.25-1.9-1.1-2.75-3-3 1.9-.25 2.75-1.1 3-3z"/></svg>';
        var SPARK_MARK = '<svg class="slc-spark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M11 2.6c.5 4.6 2.8 6.9 7.4 7.4-4.6.5-6.9 2.8-7.4 7.4-.5-4.6-2.8-6.9-7.4-7.4 4.6-.5 6.9-2.8 7.4-7.4z"/><path fill="currentColor" opacity=".85" d="M18.3 14.4c.25 1.9 1.1 2.75 3 3-1.9.25-2.75 1.1-3 3-.25-1.9-1.1-2.75-3-3 1.9-.25 2.75-1.1 3-3z"/></svg>';
        panel.innerHTML =
            '<div class="slc-grab" aria-hidden="true"><span></span></div>' +
            '<div class="slc-header">' +
                '<div class="slc-header-left">' +
                    '<div class="slc-avatar slc-avatar-mark">' + SPARK_MARK + '</div>' +
                    '<div class="slc-heading">' +
                        '<div class="slc-title" id="slcPanelTitle">SceneLink Concierge</div>' +
                        '<div class="slc-subtitle"><span class="slc-online-dot" aria-hidden="true"></span><span>Online</span><span class="slc-sub-sep" aria-hidden="true">·</span><span>Boston</span></div>' +
                    '</div>' +
                '</div>' +
                '<div class="slc-header-actions"><button type="button" class="slc-new" aria-label="New chat" title="New chat"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>' +
                '<button type="button" class="slc-close" aria-label="Close concierge">' +
                    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
                '</button></div>' +
            '</div>' +
            '<div class="slc-messages" id="slcMessages" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation"></div>' +
            '<div class="slc-input-area">' +
                '<div class="slc-composer">' +
                    '<textarea class="slc-input" rows="1" placeholder="Ask about Boston spots…" maxlength="500" aria-label="Message SceneLink Concierge" autocomplete="off" enterkeyhint="send"></textarea>' +
                    '<button type="button" class="slc-send" aria-label="Send" disabled>' +
                        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#0a0a0a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>' +
                    '</button>' +
                '</div>' +
            '</div>';

        document.body.appendChild(fab);
        document.body.appendChild(panel);

        var messages = panel.querySelector('.slc-messages');
        var input = panel.querySelector('.slc-input');
        var send = panel.querySelector('.slc-send');
        var close = panel.querySelector('.slc-close');
        var newBtn = panel.querySelector('.slc-new');

        var state = { open: false, greeted: false };
        var focusTimer = null, opener = null;
        var pendingChoice = null, choiceGeneration = 0;
        var accountToken = getAuthToken();

        function clearChoice() {
            choiceGeneration++;
            if (pendingChoice) pendingChoice.remove();
            pendingChoice = null;
        }
        var draftStore = window.SLConciergeDraft;
        input.addEventListener('input',function(){clearChoice();if(draftStore)draftStore.save(input.value);syncComposer();});
        panel.id = 'slConciergePanel';
        panel.hidden = true;
        panel.setAttribute('role','dialog');
        panel.setAttribute('aria-label','SceneLink Concierge');
        panel.setAttribute('aria-modal','true');
        panel.setAttribute('tabindex','-1');
        fab.setAttribute('aria-controls','slConciergePanel');
        fab.setAttribute('aria-expanded','false');

        function addMessage(html, who) {
            var w = document.createElement('div');
            w.className = 'slc-msg slc-msg-' + who;
            if (who === 'bot') {
                w.innerHTML = '<div class="slc-msg-avatar" aria-hidden="true">' + MSG_SPARK + '</div>' +
                    '<div class="slc-msg-bubble">' + html + '</div>';
            } else {
                var bubble = document.createElement('div');
                bubble.className = 'slc-msg-bubble';
                bubble.textContent = String(html == null ? '' : html);
                w.appendChild(bubble);
            }
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
            return w;
        }

        function addTyping() {
            var w = document.createElement('div');
            w.className = 'slc-msg slc-msg-bot slc-typing';
            w.innerHTML = '<div class="slc-msg-avatar" aria-hidden="true">' + MSG_SPARK + '</div>' +
                '<div class="slc-msg-bubble"><div class="slc-typing-dots"><span></span><span></span><span></span></div></div>';
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
            return w;
        }

        function addQuickActions(actions) {
            if (!actions || !actions.length) return;
            var w = document.createElement('div');
            w.className = 'slc-quick-actions';
            actions.forEach(function (a) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'slc-chip';
                b.innerHTML = chipIcon(a) + '<span class="slc-chip-label"></span>';
                b.querySelector('.slc-chip-label').textContent = a;
                b.addEventListener('click', function () { handleMessage(a); });
                w.appendChild(b);
            });
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
            return w;
        }

        function addVenues(venues) {
            if (!venues || !venues.length) return;
            var w = document.createElement('div');
            w.className = 'slc-cards-stack';
            w.innerHTML = venues.map(venueCard).join('');
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;

            // Wire View buttons
            w.querySelectorAll('.slc-btn-view').forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    e.stopPropagation();
                    var card = btn.closest('.slc-venue-card');
                    var id = card.getAttribute('data-venue-id');
                    var slug = card.getAttribute('data-venue-slug');
                    if (window.SLVenueDetail && typeof SLVenueDetail.open === 'function' && (slug || id)) {
                        SLVenueDetail.open(slug || id);
                    } else if (id) {
                        window.location.href = 'explore.html?venue=' + id;
                    }
                });
            });
            // Booking status stays in SceneLink and never opens an external reservation site.
            w.querySelectorAll('.slc-btn-book').forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    e.stopPropagation();
                    var venueId = btn.getAttribute('data-venue-id') || '';
                    if (venueId && window.SLVenueDetail) window.SLVenueDetail.open(venueId);
                });
            });
            // Whole-card click
            w.querySelectorAll('[data-action="save-list"]').forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    e.stopPropagation();
                    var id = btn.getAttribute('data-venue-id');
                    var name = btn.getAttribute('data-venue-name') || 'This venue';
                    if (window.SLVenueActions && typeof window.SLVenueActions.addToList === 'function') {
                        window.SLVenueActions.addToList(id, btn);
                        return;
                    }
                    saveVenueToList(id, name);
                });
            });
            w.querySelectorAll('.slc-venue-card').forEach(function (card) {
                card.addEventListener('click', function (e) {
                    if (e.target.closest('button, a')) return;
                    var id = card.getAttribute('data-venue-id');
                    var slug = card.getAttribute('data-venue-slug');
                    if (window.SLVenueDetail && typeof SLVenueDetail.open === 'function' && (slug || id)) {
                        SLVenueDetail.open(slug || id);
                    } else if (id) {
                        window.location.href = 'explore.html?venue=' + id;
                    }
                });
            });
        }

        function normalizeEventForDisplay(e) {
            if (!e) return e;
            return {
                id: e.id,
                title: e.title || e.name,
                description: e.description || e.short_description,
                short_description: e.description || e.short_description,
                image_url: e.imageUrl || e.image_url || e.cover_image_url,
                cover_image_url: e.imageUrl || e.image_url || e.cover_image_url,
                start_date: e.date || e.start_date || e.startDate,
                event_date: e.date || e.event_date,
                venue_name: e.venueName || e.venue_name,
                venue_slug: e.venueSlug || e.venue_slug,
                event_url: e.eventUrl || e.event_url,
                start_time: e.start_time || null,
                slots: Array.isArray(e.slots) ? e.slots : [],
                category: e.category
            };
        }
        function addEvents(events) {
            if (!events || !events.length) return;
            var w = document.createElement('div');
            w.className = 'slc-cards-stack';
            w.innerHTML = events.map(function(e){ return eventCard(normalizeEventForDisplay(e)); }).join('');
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;

            // Event cards stay in SceneLink. External source URLs are informational only.
            w.querySelectorAll('.slc-event-card').forEach(function(card){
                card.style.cursor = 'pointer';
                card.addEventListener('click', function(ev){
                    if (ev.target.closest && ev.target.closest('a,button')) return;
                    var id = card.getAttribute('data-event-id');
                    if (!id) { window.location.href = '/events'; return; }
                    window.location.href = '/events/' + encodeURIComponent(id);
                });
            });
        }

        // ─────────────────────────────────────────────────────────────────
        // CONCIERGE v2: streaming, tool-grounded answers (POST /api/concierge/chat)
        // Every card comes from the server's tool results; nothing here invents places.
        // Saves and plans run only after the user taps a confirm button.
        // ─────────────────────────────────────────────────────────────────
        var activeStream = null;
        var lastStreamQuery = '';
        var SEND_ICON = send.innerHTML;
        var STOP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="#0a0a0a" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
        // Personalization is opt-in: off unless this browser explicitly turned it on.
        function personalizeOn() { try { return SLScope.get('sl_concierge_personalize') === 'on'; } catch (_) { return false; } }
        // OpenAI data-sharing choice. Nothing is sent to Concierge until the person explicitly picks
        // "Share with OpenAI" or "Don't share (directory only)". The choice is kept per account on this device.
        function consentKey() { return SLScope.key('sl_concierge_ai_consent'); }
        function aiConsentChoice() { try { var v = localStorage.getItem(consentKey()); return v === 'ai' || v === 'directory' ? v : null; } catch (_) { return null; } }
        function saveAiConsentChoice(v) { try { if (v) localStorage.setItem(consentKey(), v); else localStorage.removeItem(consentKey()); } catch (_) {} }
        var pendingConsent = null;
        function consentText() {
            var personal = getAuthToken()
                ? (personalizeOn()
                    ? 'Personalization is ON: your rankings, saved lists and plans may also be shared with OpenAI to tailor answers.'
                    : 'Personalization is OFF: your rankings, saved lists and plans are not shared with OpenAI.')
                : 'You are not signed in, so no account data is shared.';
            return 'Before your first Concierge request: choose how SceneLink answers you. If you share with OpenAI, your message, relevant search preferences from this chat, and public SceneLink venue and event details are sent to OpenAI to write the answer. ' + personal + ' Please don\u2019t include personal details. You can change this later.';
        }
        function askAiConsent(text, opts) {
            clearChoice();
            var box = document.createElement('div');
            box.className = 'slc-msg slc-msg-bot slc-consent';
            box.setAttribute('role', 'group');
            box.setAttribute('aria-label', 'Choose whether to share Concierge requests with OpenAI');
            var content = document.createElement('div');
            content.className = 'slc-msg-bubble';
            var title = document.createElement('p');
            title.className = 'slc-consent-title';
            title.textContent = 'Share Concierge requests with OpenAI?';
            var description = document.createElement('p');
            description.className = 'slc-consent-copy';
            description.textContent = consentText();
            content.appendChild(title);
            content.appendChild(description);
            if (text) { var preview = document.createElement('p'); preview.className = 'slc-consent-preview'; preview.textContent = 'Your message: ' + text; content.appendChild(preview); }
            function chip(label, choice) {
                var b = document.createElement('button');
                b.type = 'button'; b.className = 'slc-chip'; b.textContent = label;
                b.setAttribute('data-slc-consent', choice || 'cancel');
                b.addEventListener('click', function () {
                    var queued = pendingConsent; pendingConsent = null;
                    clearChoice();
                    if (!choice) { input.focus(); return; }
                    saveAiConsentChoice(choice);
                    if (queued && queued.text) {
                        if (_chatV2 !== false) submitStream(queued.text, queued.opts || {});
                        else submitMessage(queued.text, choice === 'ai', { echoed: true });
                    }
                    input.focus();
                });
                content.appendChild(b);
                return b;
            }
            chip('Share with OpenAI', 'ai');
            var directory = chip('Don\u2019t share (directory only)', 'directory');
            chip('Cancel', null);
            box.appendChild(content);
            pendingChoice = box;
            pendingConsent = text ? { text: text, opts: opts || {} } : null;
            messages.appendChild(box);
            messages.scrollTop = messages.scrollHeight;
            directory.focus();
        }
        function setStreaming(controller) {
            activeStream = controller;
            send.classList.toggle('slc-stop', !!controller);
            send.setAttribute('aria-label', controller ? 'Stop' : 'Send');
            send.innerHTML = controller ? STOP_ICON : SEND_ICON;
            panel.classList.toggle('slc-busy', !!controller);
            syncComposer();
        }
        // Auto-grow the composer and enable Send only when there is text (Stop stays enabled while streaming).
        function syncComposer() {
            input.style.height = 'auto';
            var h = Math.min(input.scrollHeight || 0, 132);
            if (h > 0) input.style.height = h + 'px';
            input.style.overflowY = (input.scrollHeight || 0) > 132 ? 'auto' : 'hidden';
            var empty = !String(input.value || '').trim();
            send.disabled = !activeStream && empty;
            panel.classList.toggle('slc-has-text', !empty);
        }
        function stopStream() { if (activeStream) { try { activeStream.abort(); } catch (_) {} } }

        function streamBubble() {
            var w = document.createElement('div');
            w.className = 'slc-msg slc-msg-bot slc-stream slc-typing';
            w.setAttribute('aria-live', 'polite');
            w.innerHTML = '<div class="slc-msg-avatar" aria-hidden="true">' + MSG_SPARK + '</div>' +
                '<div class="slc-msg-bubble"><div class="slc-typing-dots"><span></span><span></span><span></span></div><div class="slc-stream-text"></div><div class="slc-stream-status" role="status"></div></div>';
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
            return { wrap: w, dots: w.querySelector('.slc-typing-dots'), text: w.querySelector('.slc-stream-text'), status: w.querySelector('.slc-stream-status') };
        }
        function settle(b, text) {
            if (b.dots) { b.dots.remove(); b.dots = null; }
            b.status.textContent = '';
            if (typeof text === 'string') b.text.textContent = text;
            b.wrap.classList.add('slc-stream-done');
            b.wrap.classList.remove('slc-typing');
        }

        function pctx() { try { return window.SLPageContext ? window.SLPageContext() : null; } catch (_) { return null; } }
        function mapKeys(venues, events) {
            return (venues || []).filter(function (v) { return v && v.id && v.lat != null; }).map(function (v) { return 'venue:' + v.id; })
                .concat((events || []).filter(function (e) { return e && e.id && e.lat != null; }).map(function (e) { return 'event:' + e.id; })).slice(0, 12);
        }
        function showOnMap(venues, events) {
            var keys = mapKeys(venues, events);
            if (!keys.length) { addMessage('These picks don’t have map locations yet.', 'bot'); return; }
            if (window.SLMapExplorer) {
                try { window.dispatchEvent(new CustomEvent('sl-concierge-results', { detail: { venues: venues || [], events: events || [] } })); } catch (_) {}
                if (window.matchMedia && window.matchMedia('(max-width: 640px)').matches) closePanel();
                return;
            }
            window.location.href = '/map?picks=' + encodeURIComponent(keys.join(','));
        }

        // Directory fallback descriptions are often just "italian · North End";
        // repeating the meta line under itself looks broken, so skip it.
        function sameAsMeta(desc, meta) {
            var norm = function (t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
            var d = norm(desc), m = norm(meta.join(' '));
            return !d || d === m || (d.length <= 60 && m.indexOf(d) !== -1);
        }
        function richVenueCard(v) {
            var licensed = window.SLVenueData && window.SLVenueData.licensedPhotoMarkup ? window.SLVenueData.licensedPhotoMarkup(v) : '';
            var img = v.image_url || (v.image_urls && v.image_urls[0]) || '';
            var url = v.url || (v.slug ? '/venues/' + encodeURIComponent(v.slug) : '');
            var kind = v.cuisine || v.category || v.type || '';
            if (kind && kind === kind.toLowerCase()) kind = kind.replace(/(^|[\s/-])([a-z])/g, function (m, pre, ch) { return pre + ch.toUpperCase(); });
            var meta = [kind, v.neighborhood, v.price_label, v.distance_mi != null ? (v.distance_mi < 0.1 ? 'Under 0.1 mi' : v.distance_mi.toFixed(1) + ' mi') : ''].filter(Boolean);
            var open = v.open_status === 'open' ? '<span class="slc-vc-badge slc-vc-open">Open now</span>' : v.open_status === 'closed' ? '<span class="slc-vc-badge">Closed now</span>' : '';
            var score = v.community && v.community.score != null ? '<span class="slc-vc-score" title="Average of ' + v.community.rankings + ' public SceneLink rankings"><span aria-hidden="true">★</span> ' + Number(v.community.score).toFixed(1) + '<small> · ' + v.community.rankings + ' rankings</small></span>' : '';
            var photo = licensed ? '<div class="slc-vc-photo slc-vc-licensed">' + licensed + open + '</div>'
                : '<div class="slc-vc-photo">' + (img ? '<img src="' + safeAttr(img) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') + '<span class="slc-vc-ph" aria-hidden="true"></span>' + open + '</div>';
            return '<article class="slc-vcard" data-venue-id="' + safeAttr(v.id) + '">' + photo +
                '<div class="slc-vc-body">' +
                    '<div class="slc-vc-top">' + (url ? '<a class="slc-vc-name" href="' + safeAttr(url) + '">' + escHtmlC(v.name) + '</a>' : '<span class="slc-vc-name">' + escHtmlC(v.name) + '</span>') + score + '</div>' +
                    '<div class="slc-vc-meta">' + escHtmlC(meta.join(' · ')) + '</div>' +
                    (v.short_desc && !sameAsMeta(v.short_desc, meta) ? '<div class="slc-vc-desc">' + escHtmlC(v.short_desc) + '</div>' : '') +
                    (v.hours_display ? '<div class="slc-vc-hours">' + escHtmlC(window.SLVenueFormat ? window.SLVenueFormat.friendlyHours(v.hours_display) : v.hours_display) + '</div>' : '') +
                '</div>' +
                    '<div class="slc-vc-actions">' +
                        (url ? '<a class="slc-act slc-act-primary" href="' + safeAttr(url) + '">View</a>' : '') +
                        '<button type="button" class="slc-act" data-sl-action="plan" data-sl-venue-id="' + safeAttr(v.id) + '" data-sl-venue-name="' + safeAttr(v.name) + '">Plan with friends</button>' +
                        '<button type="button" class="slc-act" data-sl-action="share" data-sl-venue-id="' + safeAttr(v.id) + '" data-sl-venue-name="' + safeAttr(v.name) + '">Share</button>' +
                        (v.lat != null ? '<a class="slc-act" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(v.lat + ',' + v.lng) + '" target="_blank" rel="noopener noreferrer">Directions</a>' : '') +
                        (v.lat != null ? '<button type="button" class="slc-act" data-slc-map="' + safeAttr(v.id) + '">Map</button>' : '') +
                        '<button type="button" class="slc-act slc-act-icon" data-action="save-list" data-venue-id="' + safeAttr(v.id) + '" data-venue-name="' + safeAttr(v.name) + '" aria-label="' + safeAttr('Save ' + v.name + ' to a list') + '">♡</button>' +
                    '</div>' +
            '</article>';
        }
        function addRichVenues(venues) {
            if (!venues || !venues.length) return;
            var w = document.createElement('div');
            w.className = 'slc-cards-stack slc-vcards';
            w.innerHTML = venues.map(richVenueCard).join('');
            messages.appendChild(w);
            w.querySelectorAll('[data-action="save-list"]').forEach(function (btn) {
                btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); saveVenueToList(btn.getAttribute('data-venue-id'), btn.getAttribute('data-venue-name')); });
            });
            w.querySelectorAll('[data-sl-action="plan"]').forEach(function (btn) {
                // sl-connected-actions handles this site-wide; this is the fallback when it is absent.
                btn.addEventListener('click', function () { window.location.href = '/plan-with-friends?venue_id=' + encodeURIComponent(btn.getAttribute('data-sl-venue-id')); });
            });
            w.querySelectorAll('[data-slc-map]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var id = btn.getAttribute('data-slc-map');
                    var v = venues.filter(function (x) { return x.id === id; });
                    if (window.SLMapExplorer) showOnMap(v, []); else window.location.href = '/map?focus=' + encodeURIComponent('venue:' + id);
                });
            });
            messages.scrollTop = messages.scrollHeight;
        }

        function addConfirm(action, venues) {
            if (!action || !action.venue_ids || !action.venue_ids.length) return;
            var picked = action.venue_ids.map(function (id) { return venues.filter(function (v) { return v.id === id; })[0]; }).filter(Boolean);
            if (!picked.length) return;
            var w = document.createElement('div');
            w.className = 'slc-msg slc-msg-bot slc-confirm';
            var names = picked.map(function (v) { return escHtmlC(v.name); }).join(', ');
            var save = action.type === 'save_to_list';
            w.innerHTML = '<div class="slc-msg-bubble"><div class="slc-confirm-text">' + (save ? 'Save ' + picked.length + (picked.length === 1 ? ' place' : ' places') + ' to a list? ' : 'Start a plan with ') + names + (save ? '' : '?') + '</div>' +
                '<div class="slc-confirm-row"><button type="button" class="slc-act slc-act-primary" data-yes>' + (save ? 'Save to list' : 'Open plan builder') + '</button><button type="button" class="slc-act" data-no>Not now</button></div></div>';
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
            w.querySelector('[data-no]').addEventListener('click', function () { w.remove(); });
            w.querySelector('[data-yes]').addEventListener('click', async function () {
                w.remove();
                if (!save) { window.location.href = '/plan-with-friends?venue_id=' + encodeURIComponent(picked[0].id); return; }
                for (var i = 0; i < picked.length; i++) await saveVenueToList(picked[i].id, picked[i].name);
            });
        }

        function requestLocation() {
            if (!navigator.geolocation || window.isSecureContext === false) { addMessage('This browser can’t share your location here. Tell me a neighborhood instead.', 'bot'); return; }
            var note = addMessage('Finding your location…', 'bot');
            navigator.geolocation.getCurrentPosition(function (pos) {
                note.remove();
                // Rounded to ~100 m, kept only in this tab's memory, sent only with Concierge requests.
                _chatLocation = { lat: Math.round(pos.coords.latitude * 1000) / 1000, lng: Math.round(pos.coords.longitude * 1000) / 1000 };
                addMessage('<span class="slc-notice">Using your approximate location for this chat only.</span>', 'bot');
                if (lastStreamQuery) submitStream(lastStreamQuery, { silent: true });
            }, function (err) {
                note.remove();
                addMessage(err && err.code === 1 ? 'Location is blocked for SceneLink. Allow it in your browser settings, or tell me a neighborhood.' : 'I couldn’t get your location. Try again, or tell me a neighborhood.', 'bot');
            }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
        }

        function addStreamChips(list, data) {
            if (!list || !list.length) return;
            var w = document.createElement('div');
            w.className = 'slc-quick-actions';
            list.forEach(function (label) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'slc-chip';
                b.innerHTML = chipIcon(label) + '<span class="slc-chip-label"></span>';
                b.querySelector('.slc-chip-label').textContent = label;
                b.addEventListener('click', function () {
                    if (/^show (these |them )?on (the )?map$/i.test(label)) return showOnMap(data.venues, data.events);
                    if (/^use my location$/i.test(label)) return requestLocation();
                    if (/^new chat$/i.test(label)) return newChat();
                    handleMessage(label);
                });
                w.appendChild(b);
            });
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
        }

        function addRetry(text) {
            var w = document.createElement('div');
            w.className = 'slc-quick-actions';
            var b = document.createElement('button');
            b.type = 'button'; b.className = 'slc-chip'; b.textContent = 'Try again';
            b.addEventListener('click', function () { w.remove(); submitStream(text, { silent: true }); });
            w.appendChild(b); messages.appendChild(w); messages.scrollTop = messages.scrollHeight;
        }

        function renderStreamDone(b, data, query) {
            settle(b, data.reply || '');
            if (data.notice) addMessage('<span class="slc-notice">' + escHtmlC(data.notice) + '</span>', 'bot');
            _convoHistory.push({ role: 'user', content: query });
            if (data.reply) _convoHistory.push({ role: 'assistant', content: data.reply });
            if (_convoHistory.length > 24) _convoHistory = _convoHistory.slice(-24);
            _chatState = data.state || null;
            var venues = Array.isArray(data.venues) ? data.venues : [], events = Array.isArray(data.events) ? data.events : [];
            addRichVenues(venues);
            addEvents(events);
            addConfirm(data.action, venues);
            try { window.dispatchEvent(new CustomEvent('sl-concierge-results', { detail: { venues: venues, events: events } })); } catch (_) {}
            var chips = (Array.isArray(data.suggestions) ? data.suggestions : []).slice(0, 4);
            var hasPins = mapKeys(venues, events).length > 0;
            if (data.needs_location && !_chatLocation && chips.indexOf('Use my location') < 0) chips.unshift('Use my location');
            chips = chips.filter(function (c) { return hasPins || !/^show (these |them )?on (the )?map$/i.test(c); });
            if (hasPins && !chips.some(function (c) { return /on (the )?map$/i.test(c); })) chips.push('Show on map');
            addStreamChips(chips.slice(0, 5), { venues: venues, events: events });
            if (data.show_on_map && hasPins && window.SLMapExplorer) showOnMap(venues, events);
        }

        function searchIntentFor(text) {
            try {
                var stored = window.__SL_SEARCH_INTENT__;
                if (stored && stored.intent && String(stored.q || '').trim() === String(text || '').trim()) return stored.intent;
            } catch (_) {}
            return undefined;
        }
        async function submitStream(text, opts) {
            opts = opts || {};
            // Retries, location follow-ups and chips all pass here: never send before an explicit choice.
            var consent = aiConsentChoice();
            if (!consent) { askAiConsent(text, opts); return; }
            var generation = sessionGeneration, token = getAuthToken();
            if (draftStore) draftStore.clear();
            if (!opts.silent) addMessage(text, 'user');
            input.value = '';
            syncComposer();
            lastStreamQuery = text;
            var b = streamBubble();
            var controller = new AbortController(), reason = null, streamed = '';
            setStreaming(controller);
            var idle = null;
            function bump() { clearTimeout(idle); idle = setTimeout(function () { reason = 'timeout'; controller.abort(); }, 30000); }
            bump();
            var headers = { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' };
            if (token) headers['Authorization'] = 'Bearer ' + token;
            var sentHistory = _convoHistory.slice(-12);
            try {
                var res = await fetch(API_BASE + '/concierge/chat', {
                    method: 'POST', headers: headers, signal: controller.signal, cache: 'no-store',
                    body: JSON.stringify({ message: text, session_id: _conciergeSession, history: sentHistory, state: _chatState, page: pctx(), location: _chatLocation, personalize: personalizeOn(), ai: consent === 'ai', intent: searchIntentFor(text) })
                });
                if (!isCurrentSession(generation, token)) return;
                if (res.status === 404 || res.status === 405) { _chatV2 = false; b.wrap.remove(); return submitMessage(text, aiConsentChoice() === 'ai', { echoed: true }); }
                if (res.status === 429 || res.status === 400) {
                    var ej = await res.json().catch(function () { return {}; });
                    settle(b, ej.error || 'Give me a moment and try again.');
                    return addRetry(text);
                }
                if (!res.ok || !res.body || !res.body.getReader) throw new Error('unavailable');
                _chatV2 = true;
                var reader = res.body.getReader(), decoder = new TextDecoder(), buffer = '', finished = false;
                while (!finished) {
                    var chunk = await reader.read();
                    if (chunk.done) break;
                    if (!isCurrentSession(generation, token)) { controller.abort(); return; }
                    bump();
                    buffer += decoder.decode(chunk.value, { stream: true });
                    var idx;
                    while ((idx = buffer.indexOf('\n\n')) >= 0) {
                        var raw = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
                        var ev = 'message', data = '';
                        raw.split('\n').forEach(function (line) { if (line.indexOf('event:') === 0) ev = line.slice(6).trim(); else if (line.indexOf('data:') === 0) data += line.slice(5).trim(); });
                        if (!data) continue;
                        var payload; try { payload = JSON.parse(data); } catch (_) { continue; }
                        if (ev === 'status') { b.status.textContent = payload.label || ''; }
                        else if (ev === 'delta') { if (b.dots) { b.dots.remove(); b.dots = null; } streamed += payload.text || ''; b.text.textContent = streamed; messages.scrollTop = messages.scrollHeight; }
                        else if (ev === 'reset') { streamed = ''; b.text.textContent = ''; }
                        else if (ev === 'done') { finished = true; renderStreamDone(b, payload, text); }
                        else if (ev === 'error') { finished = true; settle(b, payload.error || 'Concierge is having trouble right now.'); addRetry(text); }
                    }
                }
                if (!finished) throw new Error('incomplete');
            } catch (err) {
                if (!isCurrentSession(generation, token)) return;
                if (err && err.name === 'AbortError') {
                    if (reason === 'timeout') { settle(b, streamed ? streamed + ' …' : 'That took too long. Try again?'); addRetry(text); }
                    else { settle(b, streamed || ''); var s = document.createElement('div'); s.className = 'slc-stopped'; s.textContent = 'Stopped'; b.wrap.querySelector('.slc-msg-bubble').appendChild(s); }
                    return;
                }
                if (!streamed) { _chatV2 = false; b.wrap.remove(); return submitMessage(text, aiConsentChoice() === 'ai', { echoed: true }); }
                settle(b, streamed + ' …');
                addMessage('<span class="slc-notice">The connection dropped. Try again?</span>', 'bot');
                addRetry(text);
            } finally {
                clearTimeout(idle);
                if (activeStream === controller) setStreaming(null);
            }
        }

        function newChat() {
            stopStream();
            sessionGeneration++;
            clearChoice();
            _conciergeSession = 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            _convoHistory = []; _searchContext = null; _chatState = null; _typedPlan = null; _requestQueue = Promise.resolve();
            messages.textContent = '';
            saveStates = {};
            state.greeted = false;
            welcome();
            try { input.focus(); } catch (_) {}
        }

        async function handleMessage(text) {
            syncAccount();
            text = (text || '').trim().slice(0, 500);
            if (!state.open || !text) return;
            clearChoice();
            var choice = choiceGeneration, generation = sessionGeneration, token = getAuthToken();
            if (!aiConsentChoice()) { askAiConsent(text, {}); return; }
            var guided = /^(plan my night|build my night|dinner then drinks)$/i.test(text);
            var eligible = !guided && token && await getPilotAvailability(token);
            function current() {
                return state.open && choice === choiceGeneration && isCurrentSession(generation, token);
            }
            if (!current()) return;
            if (!eligible) return (!guided && _chatV2 !== false) ? submitStream(text) : submitMessage(text, aiConsentChoice() === 'ai');

            var box = document.createElement('div');
            box.className = 'slc-msg slc-msg-bot';
            box.setAttribute('role', 'group');
            box.setAttribute('aria-label', 'Choose how to answer this request');
            var content = document.createElement('div');
            content.className = 'slc-msg-bubble';
            var description = document.createElement('p');
            description.textContent = 'Use AI for this request? OpenAI will receive the message below, relevant search preferences from this chat, and public venue options. Your saved venues, profile and earlier messages aren’t sent as chat history. Don’t include personal details.';
            var preview = document.createElement('p');
            preview.textContent = text;
            content.appendChild(description);
            content.appendChild(preview);
            function button(label, optIn) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'slc-chip';
                b.textContent = label;
                b.addEventListener('click', function () {
                    if (!current()) return;
                    clearChoice();
                    if (optIn !== null) submitMessage(text, optIn);
                    input.focus();
                });
                content.appendChild(b);
                return b;
            }
            button('Use AI once', true);
            var directory = button('Search directory', false);
            button('Cancel', null);
            box.appendChild(content);
            pendingChoice = box;
            messages.appendChild(box);
            messages.scrollTop = messages.scrollHeight;
            directory.focus();
        }

        async function submitMessage(text, optIn, opts) {
            var generation = sessionGeneration, token = getAuthToken();
            if (draftStore) draftStore.clear();
            if (!(opts && opts.echoed)) addMessage(text, 'user');
            input.value = '';
            syncComposer();

            // Intent shortcuts for signature chips
            var low = text.toLowerCase();
            if (/^plan my night$|^build my night$/i.test(text)) {
                return buildMyNightFlow();
            }
            if (/^dinner then drinks$/i.test(text)) {
                return handleItinerary('dinner-then-drinks');
            }

            var t = addTyping();
            try {
                var resp = await generateResponse(text, optIn);
                setTimeout(function () {
                    t.remove();
                    if (state.open && isCurrentSession(generation, token)) renderConciergeResponse(resp, optIn);
                }, 350 + Math.random() * 250);
            } catch (e) {
                t.remove();
                if (state.open && isCurrentSession(generation, token)) addMessage("Hmm, something went wrong. Try again?", 'bot');
            }
        }

        // ─────────────────────────────────────────────────────────────────
        // RENDER the full structured response from POST /api/concierge
        // ─────────────────────────────────────────────────────────────────
        function renderConciergeResponse(resp, optIn) {
            if (!resp) { addMessage("Hmm, something went wrong. Try again?", 'bot'); return; }

            if (resp.source === 'openai') {
                addMessage('<span class="slc-notice">AI-ranked SceneLink venues</span>', 'bot');
            } else if (optIn && resp.source) {
                addMessage('<span class="slc-notice">AI wasn’t used for these results. Showing SceneLink directory results.</span>', 'bot');
            }

            if (resp.notice) {
                addMessage('<span class="slc-notice"><i class="fas fa-info-circle"></i> ' + escHtmlC(resp.notice) + '</span>', 'bot');
            }

            if (resp.text) addMessage(escHtmlC(resp.text), 'bot');

            if (resp.plan && resp.plan.stops && resp.plan.stops.length) {
                addMessage(
                    '<div class="slc-plan-header">' +
                        '<div class="slc-plan-title"><i class="fas fa-route"></i> ' + escHtmlC(resp.plan.title || 'Your night') + '</div>' +
                        (resp.plan.summary ? '<div class="slc-plan-summary">' + escHtmlC(resp.plan.summary) + '</div>' : '') +
                    '</div>',
                    'bot'
                );
                resp.plan.stops.forEach(function (stop) {
                    var card = findCardInResp(resp.venueCards, stop.venueId);
                    if (!card) return;
                    addMessage(
                        '<div class="slc-stop-label">' +
                            '<span class="slc-stop-cat">' + escHtmlC(stop.role === 'dinner' ? 'Dinner' : stop.role === 'drinks' ? 'Drinks' : stop.category || 'Stop') + '</span>' +
                            (stop.bestTime ? '<span class="slc-stop-time">' + escHtmlC(stop.bestTime) + '</span>' : '') +
                        '</div>' +
                        (stop.whyItFits ? '<div class="slc-stop-why">' + escHtmlC(stop.whyItFits) + '</div>' : ''),
                        'bot'
                    );
                    addVenues([normalizeCardForDisplay(card)]);
                });
                addPlanCTAs(resp);
            }
            else if (resp.venueCards && resp.venueCards.length) {
                addVenues(resp.venueCards.map(normalizeCardForDisplay));
            }

            // Render related events (from backend recommendedEvents)
            if (resp.recommendedEvents && resp.recommendedEvents.length) {
                addMessage(
                    '<div class="slc-plan-header">' +
                        '<div class="slc-plan-title"><i class="fas fa-calendar-alt"></i> Related events</div>' +
                    '</div>',
                    'bot'
                );
                addEvents(resp.recommendedEvents);
            }

            var qr = (resp.quickReplies && resp.quickReplies.length) ? resp.quickReplies : SIGNATURE_CHIPS.slice(0, 4);
            addQuickActions(qr);
        }

        function findCardInResp(cards, id) {
            if (!cards || !id) return null;
            for (var i = 0; i < cards.length; i++) {
                if (String(cards[i].id) === String(id)) return cards[i];
            }
            return null;
        }

        function normalizeCardForDisplay(c) {
            if (!c) return c;
            // Canonical public venue DTO already carries reviewed/null facts and booking status.
            // Preserve it instead of dropping snake_case fields through the legacy card adapter.
            if (Object.prototype.hasOwnProperty.call(c, 'metrics_status') || Object.prototype.hasOwnProperty.call(c, 'booking')) return c;
            return {
                id: c.id, slug: c.slug, name: c.name,
                type: c.type, cuisine: c.cuisine, neighborhood: c.neighborhood,
                rating: c.rating, price_level: c.priceLevel, price: c.priceLabel,
                short_desc: c.shortDesc, description: c.description,
                cover_image_url: c.coverImageUrl || c.imageUrl,
                image_url: c.imageUrl || c.coverImageUrl,
                image_urls: null,
                reservation_url: c.reservationUrl || c.opentableUrl || c.resyUrl,
                opentable_url: c.opentableUrl, resy_url: c.resyUrl, yelp_url: c.yelpUrl,
                google_maps_url: c.googleMapsUrl,
                vibe: c.vibe, highlight: c.highlight, why_hot: c.whyHot, pair_with: c.pairWith
            };
        }

        function escHtmlC(s) {
            return String(s == null ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/\'/g, '&#39;');
        }

        function addPlanCTAs(resp) {
            var w = document.createElement('div');
            w.className = 'slc-plan-ctas';
            w.innerHTML =
                '<button class="slc-btn-plan-save" data-action="save-plan"><i class="fas fa-bookmark"></i> Save this plan</button>' +
                '<button class="slc-btn-plan-invite" data-action="invite-friends"><i class="fas fa-user-friends"></i> Invite friends</button>' +
                '<button class="slc-btn-plan-share" data-action="share-plan"><i class="fas fa-share-alt"></i> Share</button>';
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
            w.querySelector('[data-action="save-plan"]').addEventListener('click', function () { return handleSavePlanWithPicker(resp); });
            w.querySelector('[data-action="invite-friends"]').addEventListener('click', function () {
                if (!resp.isLoggedIn) return showLoginPromptMsg('invite friends and build your night');
                var first = planSaveStops(resp)[0];
                window.location.href = first && first.id ? '/plan-with-friends?venue_id=' + encodeURIComponent(first.id) : '/plan-with-friends';
            });
            w.querySelector('[data-action="share-plan"]').addEventListener('click', function () { return handleSharePlan(resp); });
        }

        async function handleSavePlanWithPicker(resp) {
            if (!resp.isLoggedIn) return showLoginPromptMsg('save this plan');
            var token = getAuthToken(), generation = sessionGeneration;
            if (!token) return showLoginPromptMsg('save this plan');
            var stops = planSaveStops(resp);
            if (!stops.length) { addMessage('There are no venue stops to save.', 'bot'); return; }
            var plans = [];
            try {
                var listRes = await fetch(API_BASE + '/plans', {
                    headers: { 'Authorization': 'Bearer ' + token }, cache: 'no-store'
                });
                var listData = listRes.ok ? await listRes.json() : { plans: [] };
                plans = (listData && listData.plans) || [];
            } catch (_) {}
            if (!isCurrentSession(generation, token)) return;
            if (!plans.length) return handleSavePlan(resp, stops, generation, token);
            showPlanPicker(resp, plans, stops, generation, token);
        }

        function planSaveStops(resp) {
            var seen = new Set();
            return ((resp.plan && resp.plan.stops) || []).reduce(function (out, stop) {
                if (!stop || !stop.venueId || seen.has(stop.venueId)) return out;
                seen.add(stop.venueId);
                var card = findCardInResp(resp.venueCards, stop.venueId);
                out.push({ id: stop.venueId, label: (card && card.name) || stop.name || 'Stop ' + (out.length + 1) });
                return out;
            }, []);
        }

        function showPlanPicker(resp, plans, stops, generation, token) {
            var existing = document.getElementById('slcPlanPicker');
            if (existing) existing.remove();
            var picker = document.createElement('div');
            picker.id = 'slcPlanPicker';
            picker.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;';
            var rows = plans.slice(0, 8).map(function (p) {
                return '<button class="slc-pp-row" data-pid="' + escHtmlC(p.id) + '" style="display:block;width:100%;text-align:left;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);color:#fff;padding:12px 14px;border-radius:10px;margin-bottom:8px;cursor:pointer;">' +
                    '<strong style="display:block;">' + escHtmlC(p.name || 'Untitled') + '</strong>' +
                    (p.date ? '<small style="color:rgba(255,255,255,0.5);">' + escHtmlC(p.date) + '</small>' : '') +
                    '</button>';
            }).join('');
            picker.innerHTML =
                '<div style="background:#141414;border-radius:14px;max-width:440px;width:100%;padding:24px;border:1px solid rgba(212,175,55,0.25);">' +
                '<h3 style="color:#D4AF37;margin:0 0 14px;font-size:17px;">Add to which plan?</h3>' +
                '<p style="color:rgba(255,255,255,0.6);font-size:13px;margin:0 0 16px;">Choose an existing plan or create a new one.</p>' +
                rows +
                '<button class="slc-pp-new" style="display:block;width:100%;background:linear-gradient(135deg,#D4AF37,#b8860b);border:0;color:#000;padding:12px;border-radius:10px;font-weight:700;margin-top:8px;cursor:pointer;"><i class="fas fa-plus"></i> Create new plan</button>' +
                '<button class="slc-pp-cancel" style="display:block;width:100%;background:transparent;border:0;color:rgba(255,255,255,0.5);padding:10px;margin-top:4px;cursor:pointer;font-size:13px;">Cancel</button>' +
                '</div>';
            document.body.appendChild(picker);
            picker.querySelectorAll('.slc-pp-row').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var pid = this.dataset.pid;
                    picker.remove();
                    addStopsToPlan(stops, pid, generation, token);
                });
            });
            picker.querySelector('.slc-pp-new').addEventListener('click', function () { picker.remove(); handleSavePlan(resp, stops, generation, token); });
            picker.querySelector('.slc-pp-cancel').addEventListener('click', function () { picker.remove(); });
            picker.addEventListener('click', function (e) {
                e.stopPropagation();
                if (e.target === picker) picker.remove();
            });
        }

        async function saveAndVerifyStops(stops, planId, generation, token) {
            for (var i = 0; i < stops.length; i++) {
                if (!isCurrentSession(generation, token)) return null;
                try {
                    await fetch(API_BASE + '/plans/' + encodeURIComponent(planId) + '/venues', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                        body: JSON.stringify({ venue_id: stops[i].id })
                    });
                } catch (_) {
                    // A transport failure can still have committed. Read back before reporting.
                }
            }
            if (!isCurrentSession(generation, token)) return null;
            try {
                var read = await fetch(API_BASE + '/plans/' + encodeURIComponent(planId), {
                    headers: { 'Authorization': 'Bearer ' + token }, cache: 'no-store'
                });
                if (!isCurrentSession(generation, token)) return null;
                var data = read.ok ? await read.json() : null;
                if (!isCurrentSession(generation, token)) return null;
                if (data && data.plan && data.plan.id === planId && Array.isArray(data.plan.stops)) {
                    return new Set(data.plan.stops.map(function (stop) { return stop.venue_id; }));
                }
            } catch (_) {
                if (!isCurrentSession(generation, token)) return null;
            }
            return { unverified: true };
        }

        function reportSavedStops(stops, present, planName) {
            if (!present) return;
            if (present.unverified) {
                addMessage('Couldn’t verify which stops were saved. Reopen the plan before trying again.', 'bot');
                return;
            }
            var saved = stops.filter(function (stop) { return present.has(stop.id); });
            var missing = stops.filter(function (stop) { return !present.has(stop.id); });
            if (missing.length) {
                function names(list) { return list.map(function (stop) { return escHtmlC(stop.label); }).join(', '); }
                if (saved.length) {
                    addMessage('On your plan: ' + names(saved) + '. Not saved: ' + names(missing) + '.', 'bot');
                } else {
                    addMessage('None of these stops were saved: ' + names(missing) + '. The plan still exists.', 'bot');
                }
                return;
            }
            var label = planName ? ' on “' + escHtmlC(planName) + '”' : ' on your plan';
            addMessage('<span class="slc-tip"><i class="fas fa-check-circle"></i> All ' + stops.length +
                ' ' + (stops.length === 1 ? 'stop is' : 'stops are') + label + '.</span>', 'bot');
            if (window.SLNotifications && typeof SLNotifications.success === 'function') {
                SLNotifications.success('All requested stops are on your plan.');
            }
        }

        async function addStopsToPlan(stops, planId, generation, token) {
            if (!isCurrentSession(generation, token)) return;
            var present = await saveAndVerifyStops(stops, planId, generation, token);
            if (isCurrentSession(generation, token)) reportSavedStops(stops, present);
        }

        async function handleSavePlan(resp, stops, generation, token) {
            if (!isCurrentSession(generation, token)) return;
            try {
                var planName = (resp.plan && resp.plan.title) ? resp.plan.title : 'SceneLink Night';
                var pr = await fetch(API_BASE + '/plans', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                    body: JSON.stringify({ name: planName })
                });
                if (!isCurrentSession(generation, token)) return;
                if (!pr.ok) { addMessage('Couldn’t create that plan. Please try again.', 'bot'); return; }
                var pd = await pr.json();
                if (!isCurrentSession(generation, token)) return;
                var planId = pd.plan && pd.plan.id;
                if (!planId) { addMessage('Couldn’t verify the new plan. Check your plans before trying again.', 'bot'); return; }
                var present = await saveAndVerifyStops(stops, planId, generation, token);
                if (isCurrentSession(generation, token)) reportSavedStops(stops, present, planName);
            } catch (_) {
                if (isCurrentSession(generation, token)) {
                    addMessage('Couldn’t verify the new plan. Check your plans before trying again.', 'bot');
                }
            }
        }

        async function handleSharePlan(resp) {
            var title = (resp.plan && resp.plan.title) || 'My SceneLink Night';
            var lines = [title];
            if (resp.plan && resp.plan.stops) {
                resp.plan.stops.forEach(function (s) {
                    var c = findCardInResp(resp.venueCards, s.venueId);
                    if (c) lines.push('\u2022 ' + (s.category || 'Stop') + ': ' + c.name + ' (' + (c.neighborhood || 'Boston') + ')');
                });
            }
            var text = lines.join('\n') + '\n\nBuilt with SceneLink';
            try { if (navigator.share) { await navigator.share({ title: title, text: text }); return; } } catch (_) {}
            try {
                await navigator.clipboard.writeText(text);
                addMessage('<span class="slc-tip"><i class="fas fa-clipboard"></i> Itinerary copied to clipboard.</span>', 'bot');
            } catch (_) {
                addMessage('<span class="slc-tip">Share not supported on this device.</span>', 'bot');
            }
        }

        // One status element per venue, updated in place: "Saving…" -> "Saved to <list>".
        // Repeated taps while a save is running, or after it succeeded, do nothing and call no API.
        var saveStates = {};
        function saveStatusFor(venueId) {
            var prev = saveStates[venueId];
            if (prev && prev.node && prev.node.isConnected) return prev.node;
            var node = document.createElement('div');
            node.className = 'slc-save-status';
            node.setAttribute('role', 'status');
            node.setAttribute('aria-live', 'polite');
            node.setAttribute('data-venue-id', venueId);
            var card = null;
            messages.querySelectorAll('.slc-vcard[data-venue-id], .slc-venue-card[data-venue-id]').forEach(function (c) {
                if (!card && c.getAttribute('data-venue-id') === String(venueId)) card = c;
            });
            if (card) card.insertAdjacentElement('afterend', node);
            else messages.appendChild(node);
            return node;
        }
        var CHECK_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
        function saveLink(label, cls) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'slc-save-link' + (cls ? ' ' + cls : '');
            b.textContent = label;
            return b;
        }
        function renderSaveStatus(node, kind, venueId, venueName, list) {
            node.className = 'slc-save-status slc-save-' + kind;
            node.textContent = '';
            var icon = document.createElement('span');
            icon.className = 'slc-save-icon';
            icon.setAttribute('aria-hidden', 'true');
            var text = document.createElement('span');
            text.className = 'slc-save-text';
            var listName = (list && list.name) || 'your list';
            if (kind === 'saving') {
                icon.innerHTML = '<span class="slc-save-spinner"></span>';
                text.textContent = 'Saving ' + venueName + '…';
            } else if (kind === 'saved') {
                icon.innerHTML = CHECK_ICON;
                text.textContent = 'Saved to ' + listName;
            } else {
                text.textContent = 'Removed ' + venueName + ' from ' + listName;
            }
            if (kind !== 'removed') node.appendChild(icon);
            node.appendChild(text);
            if (kind === 'saved') {
                var view = document.createElement('a');
                view.className = 'slc-save-link';
                view.href = '/my-lists';
                view.textContent = 'View list';
                node.appendChild(view);
                if (list && list.id) {
                    var undo = saveLink('Undo', 'slc-save-undo');
                    undo.setAttribute('aria-label', 'Undo saving ' + venueName);
                    undo.addEventListener('click', function () { undoSave(venueId, venueName, list, node, undo); });
                    node.appendChild(undo);
                }
            }
            messages.scrollTop = messages.scrollHeight;
        }
        function renderSaveError(node, message, retry) {
            node.className = 'slc-save-status slc-save-error';
            node.textContent = '';
            var text = document.createElement('span');
            text.className = 'slc-save-text';
            text.textContent = message;
            node.appendChild(text);
            var b = saveLink('Try again');
            b.addEventListener('click', retry);
            node.appendChild(b);
        }
        function markSaveButtons(venueId, saved) {
            messages.querySelectorAll('[data-action="save-list"]').forEach(function (btn) {
                if (btn.getAttribute('data-venue-id') !== String(venueId)) return;
                btn.classList.toggle('slc-saved', !!saved);
                btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
            });
        }
        async function undoSave(venueId, venueName, list, node, button) {
            var st = saveStates[venueId];
            if (!st || st.status !== 'saved') return;
            st.status = 'undoing';
            button.disabled = true;
            var generation = sessionGeneration, token = getAuthToken();
            try {
                var res = await fetch(API_BASE + '/lists/' + encodeURIComponent(list.id) + '/venues/' + encodeURIComponent(venueId), {
                    method: 'DELETE', headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' }
                });
                if (!isCurrentSession(generation, token) || !node.isConnected) return;
                if (!res.ok) throw new Error('undo failed');
                saveStates[venueId] = { status: 'idle', node: node };
                markSaveButtons(venueId, false);
                renderSaveStatus(node, 'removed', venueId, venueName, list);
            } catch (_) {
                if (!isCurrentSession(generation, token)) return;
                st.status = 'saved';
                renderSaveStatus(node, 'saved', venueId, venueName, list);
                var err = document.createElement('span');
                err.className = 'slc-save-text';
                err.textContent = 'Couldn’t undo.';
                node.appendChild(err);
            }
        }
        async function saveVenueToList(venueId, venueName) {
            var token = getAuthToken();
            if (!token) return showLoginPromptMsg('save this to a list');
            venueId = String(venueId || '');
            venueName = String(venueName || 'This venue');
            if (!venueId) return;
            var st = saveStates[venueId];
            if (st && (st.status === 'saving' || st.status === 'saved' || st.status === 'undoing')) {
                // Already saving or saved: keep the single existing status and gently highlight it.
                if (st.node && st.node.isConnected) {
                    st.node.classList.remove('slc-save-pulse');
                    void st.node.offsetWidth;
                    st.node.classList.add('slc-save-pulse');
                }
                return;
            }
            var generation = sessionGeneration;
            var node = saveStatusFor(venueId);
            saveStates[venueId] = { status: 'saving', node: node };
            renderSaveStatus(node, 'saving', venueId, venueName);
            function live() { return isCurrentSession(generation, token); }
            try {
                var headers = { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json', 'Content-Type': 'application/json' };
                var listed = await fetch(API_BASE + '/lists', { headers: headers, cache: 'no-store' });
                if (!live()) return;
                if (listed.status === 401 || listed.status === 403) {
                    saveStates[venueId] = { status: 'idle', node: node };
                    node.remove();
                    return showLoginPromptMsg('save this to a list');
                }
                if (!listed.ok) throw new Error('Lists could not be loaded.');
                var data = await listed.json();
                var lists = Array.isArray(data.lists) ? data.lists.filter(function (list) {
                    return list && (list.can_add_venues === true || list.is_owner === true);
                }) : [];
                var list = lists[0];
                if (!list) {
                    var created = await fetch(API_BASE + '/lists', {
                        method: 'POST', headers: headers,
                        body: JSON.stringify({
                            client_id: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : '00000000-0000-4000-8000-' + String(Date.now()).slice(-12).padStart(12, '0'),
                            name: 'Concierge picks',
                            description: 'Saved from SceneLink Concierge',
                            is_public: false
                        })
                    });
                    if (!created.ok) throw new Error('A list could not be created.');
                    list = (await created.json()).list;
                }
                if (!list || !list.id) throw new Error('A list could not be created.');
                var added = await fetch(API_BASE + '/lists/' + encodeURIComponent(list.id) + '/venues', {
                    method: 'POST', headers: headers, body: JSON.stringify({ venue_id: venueId })
                });
                if (added.status === 404) throw new Error('That venue is not available to save.');
                if (!added.ok) throw new Error('The venue could not be added.');
                var confirmed = await fetch(API_BASE + '/lists/' + encodeURIComponent(list.id), { headers: headers, cache: 'no-store' });
                var body = confirmed.ok ? await confirmed.json() : null;
                var present = body && body.list && Array.isArray(body.list.venues) && body.list.venues.some(function (venue) {
                    return (venue.venue_id || venue.id) === venueId;
                });
                if (!present) throw new Error('The list could not be read back.');
                if (!live()) return;
                saveStates[venueId] = { status: 'saved', node: node, list: list };
                markSaveButtons(venueId, true);
                renderSaveStatus(node, 'saved', venueId, venueName, list);
            } catch (err) {
                if (!live()) return;
                saveStates[venueId] = { status: 'error', node: node };
                renderSaveError(node, err && err.message ? err.message : 'Could not save that venue.', function () { saveVenueToList(venueId, venueName); });
            }
        }

        function showLoginPromptMsg(action) {
            var w = document.createElement('div');
            w.className = 'slc-msg slc-msg-bot';
            w.innerHTML =
                '<div class="slc-msg-avatar" aria-hidden="true">' + MSG_SPARK + '</div>' +
                '<div class="slc-msg-bubble slc-login-prompt">' +
                    '<div class="slc-login-prompt-title">Log in to ' + escHtmlC(action || 'continue') + '</div>' +
                    '<div class="slc-login-prompt-sub">Sign in to save plans, invite friends, and build your night.</div>' +
                    '<div class="slc-login-prompt-actions">' +
                        '<a href="#" data-sl-auth-action="login" class="slc-login-prompt-btn">Log in</a>' +
                        '<a href="#" data-sl-auth-action="signup" class="slc-login-prompt-btn-outline">Sign up</a>' +
                    '</div>' +
                '</div>';
            messages.appendChild(w);
            messages.scrollTop = messages.scrollHeight;
        }

        /* ═══════════════════════════════════════════════════
           BUILD MY NIGHT — signature itinerary flow
           ═══════════════════════════════════════════════════ */
        var _bmnState = null;

        function buildMyNightFlow() {
            _bmnState = { step: 'vibe', vibe: null, hood: null, group: null };
            addMessage(
                '<strong>Let\'s build your perfect Boston night.</strong><br>First — what vibe are you going for?',
                'bot'
            );
            addChoiceChips([
                { label: '🕯️ Upscale & refined', value: 'upscale' },
                { label: '🎉 Lively & social', value: 'lively' },
                { label: '🍸 Low-key cocktails', value: 'lowkey' },
                { label: '🔥 Trendy & hot', value: 'trendy' },
                { label: '🎶 Live music', value: 'live' }
            ], function (v, label) {
                _bmnState.vibe = v;
                addMessage(label, 'user');
                addMessage('Which neighborhood?', 'bot');
                addChoiceChips([
                    { label: 'North End', value: 'North End' },
                    { label: 'Back Bay', value: 'Back Bay' },
                    { label: 'Seaport', value: 'Seaport' },
                    { label: 'South End', value: 'South End' },
                    { label: 'Cambridge', value: 'Cambridge' },
                    { label: 'Anywhere good', value: '' }
                ], function (v2, label2) {
                    _bmnState.hood = v2;
                    addMessage(label2, 'user');
                    addMessage('Who\'s coming with you?', 'bot');
                    addChoiceChips([
                        { label: '💕 Date night (2)', value: 'date' },
                        { label: '👯 Small group (3-4)', value: 'small' },
                        { label: '🎊 Big group (5+)', value: 'big' },
                        { label: '🙋 Solo', value: 'solo' }
                    ], function (v3, label3) {
                        _bmnState.group = v3;
                        addMessage(label3, 'user');
                        generateItinerary();
                    });
                });
            });
        }

        async function generateItinerary() {
            var t = addTyping();
            var generation = sessionGeneration, night = _bmnState, token = getAuthToken();
            var vibe = night.vibe || '';
            var hood = night.hood || '';

            // Build 3 queries for dinner / drinks / late-night
            var q1 = (vibe === 'upscale' ? 'upscale ' : '') + 'restaurants for dinner' + (hood ? ' in ' + hood : '');
            var q2 = (vibe === 'lowkey' ? 'cozy' : 'great') + ' cocktail bar' + (hood ? ' in ' + hood : '');
            var q3 = (vibe === 'live' ? 'live music' : 'late night') + (hood ? ' in ' + hood : '');
            try {
                var queries = [q1, q2, q3], responses = [];
                for (var i = 0; i < queries.length; i++) {
                    var response;
                    try { response = await generateResponse(queries[i]); } catch (_) { response = null; }
                    if (!state.open || !isCurrentSession(generation, token) || night !== _bmnState) return;
                    responses.push(response);
                }
                var seen = new Set();
                var stops = responses.map(function (response) {
                    // Broad directory fallback does not establish a match for a plan segment.
                    var unavailable = !response || response.source === 'client-fallback';
                    var cards = !unavailable && Array.isArray(response.venueCards) ? response.venueCards : [];
                    var valid = cards.filter(function (card) {
                        return card && typeof card.id === 'string' && card.id.trim() &&
                            typeof card.name === 'string' && card.name.trim();
                    });
                    var selected = valid.find(function (card) { return !seen.has(card.id.trim().toLowerCase()); });
                    if (selected) seen.add(selected.id.trim().toLowerCase());
                    return { venue: selected, empty: unavailable
                        ? 'Could not check this part of the plan. Try again.'
                        : valid.length ? 'No different venue found for this part of the plan.'
                        : 'No venue match found for this part of the plan.' };
                });
                var count = stops.filter(function (stop) { return !!stop.venue; }).length;
                var title = count === 3 ? 'Venue options for your night' : count ? 'Partial venue options for your night' : 'No venue options found for this plan';
                if (hood) title += ' in ' + hood;
                addMessage('<strong>' + escHtmlC(title) + '</strong>', 'bot');
                ['1. Dinner option', '2. Drinks option', '3. Later option'].forEach(function (label, i) {
                    addItineraryStop(label, stops[i].venue, stops[i].empty);
                });
                if (count) {
                    addMessage('<span class="slc-tip">Opening hours, menus and space for your group need confirmation with each venue. No reservation has been made. Use <strong>Plan with friends</strong> to start a plan with that place.</span>', 'bot');
                }
                addQuickActions(['Plan my night', 'Explore venues']);
            } catch (e) {
                if (state.open && isCurrentSession(generation, token) && night === _bmnState) addMessage('I couldn\'t build that plan. Try again?', 'bot');
            } finally {
                t.remove();
            }
        }

        function addItineraryStop(label, venue, empty) {
            if (!venue) {
                addMessage('<div class="slc-stop-label">' + escHtmlC(label) + '</div><div class="slc-msg-empty">' + escHtmlC(empty || 'No venue match found. Try different preferences.') + '</div>', 'bot');
                return;
            }
            addMessage('<div class="slc-stop-label">' + escHtmlC(label) + '</div>', 'bot');
            addVenues([venue]);
        }

        function handleItinerary(kind) {
            if (kind === 'dinner-then-drinks') {
                _bmnState = { vibe: null, hood: null, group: null };
                return generateItinerary();
            }
        }

        function addChoiceChips(choices, onPick) {
            var wrap = document.createElement('div');
            wrap.className = 'slc-quick-actions slc-choice-chips';
            choices.forEach(function (c) {
                var b = document.createElement('button');
                b.className = 'slc-quick-btn';
                b.textContent = c.label;
                b.addEventListener('click', function () {
                    // Disable the chip group after selection
                    wrap.querySelectorAll('button').forEach(function(x){x.disabled = true; x.style.opacity = '0.5';});
                    onPick(c.value, c.label);
                });
                wrap.appendChild(b);
            });
            messages.appendChild(wrap);
            messages.scrollTop = messages.scrollHeight;
        }

        function personalLine() {
            if (!getAuthToken()) return '';
            var on = personalizeOn();
            return '<div class="slc-personal"><span class="slc-personal-text">' + (on ? 'Personalized with your rankings, lists and plans' : 'Personalization is off') + '</span>' +
                '<button type="button" class="slc-switch" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" data-slc-personal aria-label="Personalize with my rankings"><span class="slc-switch-knob" aria-hidden="true"></span></button></div>';
        }
        messages.addEventListener('click', function (e) {
            var t = e.target.closest && e.target.closest('[data-slc-personal]');
            if (!t) return;
            try { SLScope.set('sl_concierge_personalize', personalizeOn() ? 'off' : 'on'); } catch (_) {}
            var line = t.closest('.slc-personal');
            if (line) {
                line.outerHTML = personalLine();
                var again = messages.querySelector('[data-slc-personal]');
                if (again) { try { again.focus(); } catch (_) {} }
            }
        });
        function consentStatusLine() {
            var c = aiConsentChoice();
            var label = c === 'ai' ? 'OpenAI sharing: on' : c === 'directory' ? 'OpenAI sharing: off (directory only)' : 'OpenAI sharing: not chosen yet';
            return '<div class="slc-personal slc-consent-status"><span class="slc-personal-text">' + label + '</span>' +
                (c ? '<button type="button" class="slc-chip slc-consent-change" data-slc-consent-change>Change</button>' : '') + '</div>';
        }
        messages.addEventListener('click', function (e) {
            var t = e.target.closest && e.target.closest('[data-slc-consent-change]');
            if (!t) return;
            saveAiConsentChoice(null);
            askAiConsent('', null);
        });
        function welcome() {
            if (state.greeted) return;
            state.greeted = true;
            var ctx = getPageContext();
            var w = addMessage(
                '<div class="slc-welcome">' +
                    '<div class="slc-welcome-title">' + getGreeting() + '! What are you in the mood for?</div>' +
                    '<p class="slc-welcome-copy">Tell me a craving, a neighborhood or a plan, and I’ll find real SceneLink spots and events.</p>' +
                    '<p class="slc-fineprint"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>Only venues listed on SceneLink; missing hours or prices stay missing. Messages are processed by OpenAI to answer you, so please don’t share personal details.</span></p>' +
                    personalLine() + consentStatusLine() +
                '</div>',
                'bot'
            );
            if (w) w.classList.add('slc-welcome-msg');
            var generation = sessionGeneration, token = getAuthToken();
            var fallback = getQuickActions(ctx);
            var fallbackChips = addQuickActions(fallback);
            if (fallbackChips) fallbackChips.classList.add('slc-welcome-chips');
            // Try backend suggestions (time-of-day aware)
            try {
                fetch(API_BASE + '/concierge/suggestions').then(function(r){return r.ok?r.json():null;}).then(function(d){
                    if (state.open && isCurrentSession(generation, token) && d && d.suggestions && d.suggestions.length) {
                        if (fallbackChips && fallbackChips.parentNode === messages && messages.lastElementChild === fallbackChips) {
                            fallbackChips.remove();
                            var next = addQuickActions(d.suggestions);
                            if (next) next.classList.add('slc-welcome-chips');
                        }
                    }
                }).catch(function(){});
            } catch(_){}
        }

        function openPanel() {
            syncAccount();
            if (state.open) return;               // idempotent
            opener = document.activeElement;
            state.open = true;
            // Ensure fab visible + clickable (in case any stray style hid it)
            fab.style.display = '';
            fab.style.pointerEvents = 'auto';
            fab.style.opacity = '';
            panel.hidden = false;
            panel.style.display = '';
            panel.classList.add('slc-panel-visible');
            fab.classList.add('slc-fab-open');
            fab.setAttribute('aria-expanded','true');
            document.body.classList.add('slc-open');
            syncViewport();
            syncComposer();
            welcome();
            focusTimer = setTimeout(function () { if (state.open) { try { input.focus(); } catch(_){} } }, 300);
            try { window.dispatchEvent(new CustomEvent('sl:concierge-opened')); } catch(_){}
        }

        function closePanel() {
            _typedPlan = null;
            if (!state.open) return;              // idempotent
            state.open = false;
            var picker = document.getElementById('slcPlanPicker');
            if (picker) picker.remove();
            sessionGeneration++;
            stopStream();
            clearTimeout(focusTimer);
            clearChoice();
            if (draftStore) draftStore.clear();
            panel.classList.remove('slc-panel-visible');
            panel.hidden = true;
            fab.classList.remove('slc-fab-open');
            fab.setAttribute('aria-expanded','false');
            document.body.classList.remove('slc-open');
            // Restore focus after the launcher is visible again (it is hidden while the panel is open).
            if (opener && opener.isConnected) { try { opener.focus(); } catch(_){} }
            panel.style.transform = '';
            panel.classList.remove('slc-dragging');
            // Force-clear any inline style leftover so fab is clickable next time
            fab.style.pointerEvents = 'auto';
            fab.style.display = '';
            try { window.dispatchEvent(new CustomEvent('sl:concierge-closed')); } catch(_){}
        }

        function togglePanel() {
            if (state.open) closePanel(); else openPanel();
        }

        // Click handlers — stop propagation so outside-click doesn't immediately re-close
        fab.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            togglePanel();
        });
        close.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            closePanel();
        });
        panel.addEventListener('click', function (e) { e.stopPropagation(); });

        // ESC to close; Tab cycles inside the open dialog (focus trap)
        function focusables() {
            return Array.prototype.filter.call(panel.querySelectorAll('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'), function (el) {
                return !el.hidden && (el.offsetParent !== null || el === document.activeElement || typeof el.offsetParent === 'undefined');
            });
        }
        document.addEventListener('keydown', function (e) {
            if (!state.open) return;
            if (e.key === 'Escape') {
                if (document.getElementById('slcPlanPicker') || document.getElementById('slListPicker')) return;
                closePanel();
                return;
            }
            if (e.key !== 'Tab') return;
            var items = focusables();
            if (!items.length) { e.preventDefault(); panel.focus(); return; }
            var first = items[0], last = items[items.length - 1], active = document.activeElement;
            if (!panel.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
            else if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
        });
        // Mobile sheet: follow the visual viewport so the composer stays above the on-screen keyboard.
        function syncViewport() {
            var vv = window.visualViewport;
            if (!vv || !window.matchMedia || !window.matchMedia('(max-width: 640px)').matches) {
                panel.style.removeProperty('--slc-vvh');
                panel.style.removeProperty('--slc-vvtop');
                return;
            }
            panel.style.setProperty('--slc-vvh', Math.round(vv.height) + 'px');
            panel.style.setProperty('--slc-vvtop', Math.round(vv.offsetTop) + 'px');
        }
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', function () { if (state.open) syncViewport(); });
            window.visualViewport.addEventListener('scroll', function () { if (state.open) syncViewport(); });
        }
        window.addEventListener('resize', function () { if (state.open) syncViewport(); });
        // Mobile sheet: swipe down on the grab handle or header to close.
        (function () {
            var startY = null, dy = 0, startT = 0;
            var zones = [panel.querySelector('.slc-grab'), panel.querySelector('.slc-header')];
            function down(e) {
                if (!state.open || !e.touches || e.touches.length !== 1) return;
                if (e.target.closest && e.target.closest('button, a')) return;
                startY = e.touches[0].clientY; dy = 0; startT = Date.now();
            }
            function move(e) {
                if (startY === null) return;
                dy = Math.max(0, e.touches[0].clientY - startY);
                if (dy > 4) {
                    panel.classList.add('slc-dragging');
                    panel.style.transform = 'translateY(' + dy + 'px)';
                }
            }
            function up() {
                if (startY === null) return;
                var fast = dy > 40 && Date.now() - startT < 300;
                startY = null;
                panel.classList.remove('slc-dragging');
                panel.style.transform = '';
                if (dy > 90 || fast) closePanel();
                dy = 0;
            }
            zones.forEach(function (z) {
                if (!z) return;
                z.addEventListener('touchstart', down, { passive: true });
                z.addEventListener('touchmove', move, { passive: true });
                z.addEventListener('touchend', up);
                z.addEventListener('touchcancel', up);
            });
        })();
        // Outside click to close
        document.addEventListener('click', function (e) {
            if (!state.open) return;
            if (panel.contains(e.target) || fab.contains(e.target)) return;
            // Don't close when clicking the nav "Ask AI" link
            if (e.target.closest && e.target.closest('[data-ai-concierge-nav], .slus-ai, .sl-concierge-launcher, [data-slus-ask-ai]')) return;
            closePanel();
        });
        send.addEventListener('click', function () {
            if (activeStream) { stopStream(); return; }
            if (!String(input.value || '').trim()) return;
            handleMessage(input.value);
            syncComposer();
            try { input.focus(); } catch (_) {}
        });
        input.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return; // Shift+Enter = new line
            e.preventDefault();
            if (!activeStream && String(input.value || '').trim()) handleMessage(input.value);
            syncComposer();
        });
        newBtn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); newChat(); });

        function resetSession() {
            sessionGeneration++;
            accountToken = getAuthToken();
            clearChoice();
            _bmnState = null;
            _conciergeSession = 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
            input.value = '';
            syncComposer();
            if (draftStore) draftStore.clear();
            stopStream();
            _convoHistory = [];
            _searchContext = null;
            _chatState = null;
            _chatLocation = null;
            _chatV2 = null;
            _typedPlan = null;
            _backendAvailable = null;
            saveStates = {};
            _requestQueue = Promise.resolve();
            messages.textContent = '';
            state.greeted = false;
            closePanel();
        }

        function syncAccount() {
            if (accountToken !== getAuthToken()) resetSession();
        }

        window.addEventListener('sl:auth-changed', syncAccount);
        window.addEventListener('storage', syncAccount);

        function setDraft(q) {
            clearChoice();
            openPanel();
            input.value = String(q || '').slice(0, 500);
            syncComposer();
            if (draftStore) draftStore.save(input.value);
        }

        // Cross-page actions can draft a prompt, never submit or opt in.
        window.SLConcierge = {
            resetSession: resetSession,
            draft: setDraft,
            open: openPanel,
            close: closePanel,
            ask: setDraft
        };

        // Global delegated click handler — works regardless of inline onclick failures
        document.addEventListener('click', function(e) {
            if (window.__SL_PHASE8D_RECOVERY__) return;
            var trigger = e.target.closest(
                '[data-sl-concierge], [data-ask-concierge], .tv2-ask-ai-btn, ' +
                '.sl-concierge-trigger, [data-concierge-ask], .ask-concierge-btn'
            );
            if (!trigger) return;
            e.preventDefault();
            e.stopPropagation();
            var q = trigger.getAttribute('data-sl-concierge') ||
                    trigger.getAttribute('data-ask-concierge') ||
                    trigger.getAttribute('data-concierge-ask') ||
                    trigger.getAttribute('data-ask') ||
                    '';
            if (q) {
                window.SLConcierge.draft(q);
            } else {
                window.SLConcierge.open();
            }
        }, true); // capture phase to run before any other handler

        // ?ask= URL param support (deep link from anywhere)
        try {
            var params = new URLSearchParams(window.location.search);
            var askParam = params.get('ask');
            if (askParam === null && draftStore) askParam = draftStore.read();
            if (askParam !== null) {
                openPanel();
                input.value = String(askParam).slice(0,500);
                syncComposer();
                // Remove potentially personal draft text before later navigation.
                params.delete('ask');
                var remaining = params.toString();
                history.replaceState(history.state, '', location.pathname + (remaining ? '?' + remaining : '') + location.hash);
                if (draftStore) draftStore.save(input.value);
            }
        } catch (_) {}
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', buildUI);
    } else {
        buildUI();
    }
})();
