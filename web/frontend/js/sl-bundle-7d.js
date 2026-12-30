/* Phase 7D JS bundle - concatenation of 34 per-page scripts */

/* === js/sl-avatar.js === */
/**
 * SL-AVATAR — single helper for local SVG initial avatars.
 * Replaces external api.dicebear.com which fails (ERR_FAILED) and adds latency.
 * Works as data: URI, no network request.
 */
(function(global){
  'use strict';
  function localInitialAvatar(name){
    var n = String(name||'?').trim();
    var initials = n.split(/\s+/).slice(0,2).map(function(p){return (p[0]||'').toUpperCase();}).join('') || '?';
    initials = initials.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">'+
              '<rect width="80" height="80" fill="#1a1a1a"/>'+
              '<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="system-ui,Arial" font-size="30" font-weight="700" fill="#d4af37">'+initials+'</text>'+
              '</svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  }
  // Idempotent define: never clobber an existing valid impl; always guarantee .local is a function.
  if (!global.SL_AVATAR || typeof global.SL_AVATAR.local !== 'function') {
    global.SL_AVATAR = global.SL_AVATAR || {};
    global.SL_AVATAR.local = localInitialAvatar;
  }
})(window);

/* === js/config.js === */
// SceneLink Configuration — PRODUCTION
// Google Maps API Configuration

const CONFIG = {
    // GOOGLE_MAPS_API_KEY removed — SceneLink uses Leaflet/OSM for all live maps.
    // If Google Maps JS is ever needed again, inject via env.js as window.__SL_GMAPS_KEY
    // (scoped to HTTPS referrer scenelink.app in the GCP console).
    GOOGLE_CLIENT_ID: '859842891755-stnppfgindfeomkur2ouvru6bff4tuvd.apps.googleusercontent.com',
    MAP_SETTINGS: {
        defaultCenter: { lat: 42.3601, lng: -71.0589 },
        defaultZoom: 13,
        minZoom: 10,
        maxZoom: 18
    },
    // API proxied to Render via Netlify (/api/* → scenelink-api-prod.onrender.com/api/*)
    API_BASE_URL: '/api',
    FEATURES: {
        socialFeed: true,
        groupPlanning: true,
        aiSearch: true,
        realTimeUpdates: true,
        notifications: true
    }
};

// Also set on window for modules that use the new pattern
window.SL_CONFIG = {
    API_BASE_URL: '/api',
    GOOGLE_CLIENT_ID: CONFIG.GOOGLE_CLIENT_ID,
    // Apple Services ID. The Apple button shows only when APPLE_ENABLED is true.
    APPLE_CLIENT_ID: 'app.scenelink.www',
    // Off until Sign in with Apple is confirmed end to end (backend APPLE_CLIENT_ID on Render and
    // the Apple Developer return URL). Set to true to show "Continue with Apple" again.
    // Backend verifies the Apple id_token against Apple JWKS
    // (https://appleid.apple.com/auth/keys) using only APPLE_CLIENT_ID.
    // No TEAM_ID / KEY_ID / PRIVATE_KEY are required on the server for
    // the web id_token flow — those are only required for the native
    // authorization-code exchange flow, which we do not use.
    APPLE_ENABLED: false
};
// Legacy compat
window.SLConfig = window.SLConfig || {};
window.SLConfig.GOOGLE_CLIENT_ID = CONFIG.GOOGLE_CLIENT_ID;
window.SLConfig.API_URL = CONFIG.API_BASE_URL;
window.SLConfig.API_BASE_URL = CONFIG.API_BASE_URL;
window.GOOGLE_CLIENT_ID = CONFIG.GOOGLE_CLIENT_ID;

if (typeof module !== 'undefined' && module.exports) {
    module.exports = CONFIG;
}

/* === js/sl-api.js === */
/* ================================================================
   SceneLink API Client — talks to Render backend via Netlify proxy
   Exposes: window.SLApi
   v2 — Phase 3/4/5/6/7: friends, messages, posts, notifications, users
   ================================================================ */
(function(){
  'use strict';
  var BASE = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || '/api';
  var TOKEN_KEY = 'sl_jwt_token';

  function getToken(){ try { return localStorage.getItem(TOKEN_KEY) || ''; } catch(e){ return ''; } }
  function setToken(t){ try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch(e){} }
  function clearToken(){ try { localStorage.removeItem(TOKEN_KEY); } catch(e){} }

  function qs(params){
    if (!params) return '';
    var parts = [];
    Object.keys(params).forEach(function(k){
      if (params[k] === undefined || params[k] === null) return;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    });
    return parts.length ? ('?' + parts.join('&')) : '';
  }

  async function req(path, opts){
    opts = opts || {};
    var headers = Object.assign({'Content-Type':'application/json'}, opts.headers || {});
    var tok = getToken();
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    var body = opts.body;
    if (body && typeof body !== 'string') body = JSON.stringify(body);
    var res = await fetch(BASE + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: body,
      credentials: 'omit', signal: opts.signal, keepalive: !!opts.keepalive
    });
    var txt = await res.text();
    var data; try { data = txt ? JSON.parse(txt) : null; } catch(e){ data = { raw: txt }; }
    if (!res.ok) {
      var err = new Error((data && data.error) || ('HTTP ' + res.status));
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  window.SLApi = {
    // ---- token management
    getToken: getToken, setToken: setToken, clearToken: clearToken,
    isLoggedIn: function(){ return !!getToken(); },

    // ---- auth
    signup: function(email, password, displayName, username){
      return req('/auth/signup', { method:'POST', body:{ email: email, password: password, display_name: displayName, username: username || undefined }})
        .then(function(d){ if (d && d.token) setToken(d.token); return d; });
    },
    login: function(email, password){
      return req('/auth/login', { method:'POST', body:{ email: email, password: password }})
        .then(function(d){ if (d && d.token) setToken(d.token); return d; });
    },
    me: function(){ return req('/auth/me'); },
    logout: function(){
      if(window.SLAuth && window.SLAuth.logout) return window.SLAuth.logout({reload:false});
      var hadToken=!!getToken(), timer, controller=typeof AbortController !== 'undefined' ? new AbortController() : null;
      var request=req('/auth/logout',{method:'POST',body:{},signal:controller && controller.signal,keepalive:true});
      clearToken();
      try { localStorage.removeItem('sl_user_cache'); localStorage.removeItem('sl_user'); } catch(_){}
      try { window.dispatchEvent(new CustomEvent('sl-auth-changed',{detail:{user:null,authed:false}})); } catch(_){}
      var timeout=new Promise(function(resolve){ timer=setTimeout(function(){if(controller)controller.abort();resolve({ok:true,revoked:false,error:'Session revocation timed out'});},8000); });
      var outcome=request.then(function(d){return{ok:true,revoked:hadToken && !!(d && d.revoked)};},function(err){return{ok:true,revoked:false,error:err.message};});
      return Promise.race([outcome,timeout]).then(function(result){clearTimeout(timer);return result;});
    },
    logoutAll: function(){
      if(window.SLAuth && window.SLAuth.logoutAll) return window.SLAuth.logoutAll({reload:false});
      var hadToken=!!getToken(), timer, controller=typeof AbortController !== 'undefined' ? new AbortController() : null;
      var request=hadToken ? req('/auth/logout-all',{method:'POST',body:{},signal:controller && controller.signal,keepalive:true}) : Promise.resolve({revoked_all:false});
      clearToken();
      try { localStorage.removeItem('sl_user_cache'); localStorage.removeItem('sl_user'); } catch(_){}
      try { window.dispatchEvent(new CustomEvent('sl-auth-changed',{detail:{user:null,authed:false}})); } catch(_){}
      var timeout=new Promise(function(resolve){ timer=setTimeout(function(){if(controller)controller.abort();resolve({ok:true,revoked_all:false,error:'Session revocation timed out'});},8000); });
      var outcome=request.then(function(d){return{ok:true,revoked_all:hadToken && !!(d && d.revoked_all)};},function(err){return{ok:true,revoked_all:false,error:err.message};});
      return Promise.race([outcome,timeout]).then(function(result){clearTimeout(timer);return result;});
    },
    forgotPassword: function(email){ return req('/auth/forgot-password', { method:'POST', body:{ email: email }}); },
    resetPassword: function(resetToken, password){ return req('/auth/reset-password', { method:'POST', body:{ token: resetToken, password: password }}); },
    updateProfile: function(body){
      return req('/auth/profile', { method:'PUT', body: body });
    },
    usernameAvailable: function(u){
      return req('/auth/username-available?u=' + encodeURIComponent(u));
    },

    // ---- users (public)
    userMe: function(){ return req('/users/me'); },
    userByIdentifier: function(identifier){ return req('/users/' + encodeURIComponent(identifier)); },
    searchUsers: function(q, limit){ return req('/users/search' + qs({ q: q, limit: limit || 10 })); },

    // ---- friends
    friends: function(){ return req('/friends'); },
    friendsPending: function(){ return req('/friends/pending'); },
    sendFriendRequest: function(body){
      // body: { user_id } or { username }
      return req('/friends/request', { method:'POST', body: body });
    },
    acceptFriend: function(friendshipId){
      return req('/friends/accept', { method:'POST', body:{ friendship_id: friendshipId }});
    },
    declineFriend: function(friendshipId){
      return req('/friends/decline', { method:'POST', body:{ friendship_id: friendshipId }});
    },
    removeFriend: function(friendUserId){
      return req('/friends/' + encodeURIComponent(friendUserId), { method:'DELETE' });
    },

    // ---- messaging
    conversations: function(){ return req('/conversations'); },
    startConversation: function(userId){
      return req('/conversations', { method:'POST', body:{ user_id: userId }});
    },
    messages: function(conversationId, opts){
      opts = opts || {};
      return req('/conversations/' + encodeURIComponent(conversationId) + '/messages' + qs({ cursor: opts.cursor, limit: opts.limit }));
    },
    sendMessage: function(conversationId, body){
      return req('/conversations/' + encodeURIComponent(conversationId) + '/messages',
        { method:'POST', body:{ body: body }});
    },
    markConversationRead: function(conversationId, throughId){
      return req('/conversations/' + encodeURIComponent(conversationId) + '/read', { method:'POST', body:{ through_id: throughId } });
    },
    conversationsUnreadCount: function(){ return req('/conversations/unread-count'); },

    // ---- posts & feed
    feed: function(){ return req('/posts/feed'); },
    postsByUser: function(userId){ return req('/posts' + qs({ user_id: userId })); },
    createPost: function(body){
      // body: { body, venue_id?, image_url? }
      return req('/posts', { method:'POST', body: body });
    },
    deletePost: function(postId){
      return req('/posts/' + encodeURIComponent(postId), { method:'DELETE' });
    },
    toggleLike: function(postId){
      return req('/posts/' + encodeURIComponent(postId) + '/like', { method:'POST' });
    },
    comments: function(postId){
      return req('/posts/' + encodeURIComponent(postId) + '/comments');
    },
    addComment: function(postId, body){
      return req('/posts/' + encodeURIComponent(postId) + '/comments',
        { method:'POST', body:{ body: body }});
    },
    deleteComment: function(postId, commentId){
      return req('/posts/' + encodeURIComponent(postId) + '/comments/' + encodeURIComponent(commentId),
        { method:'DELETE' });
    },

    // ---- notifications
    notifications: function(){ return req('/notifications'); },
    unreadCount: function(){ return req('/notifications/unread-count'); },
    markAllRead: function(){ return req('/notifications/read-all', { method:'POST' }); },
    markNotificationRead: function(id){
      return req('/notifications/' + encodeURIComponent(id) + '/read', { method:'POST' });
    },

    // ---- legacy activity (kept for back-compat, returns empty after purge)
    activity: function(){ return req('/activity'); },

    // ---- venues
    venues: function(params){ return window.SLVenueData.list(params); },
    venuesTonight: function(){ return window.SLVenueData.list({limit:40}); },
    venuesExplore: function(){ return window.SLVenueData.list({}); },
    venuesNightlife: function(){ return window.SLVenueData.list({mode:'nightlife'}); },
    venuesFeatured: function(){ return window.SLVenueData.list({limit:6}); },
    venueById: function(id){ return window.SLVenueData.detail(id); },
    venueBySlug: function(slug){ return window.SLVenueData.detail(slug); },
    venueSearch: function(q){ return window.SLVenueData.list({q:q}); },

    // ---- events
    events: function(){ return req('/events'); },

    // ---- launch forms
    newsletterSubscribe: function(email, source){ return req('/newsletter/subscribe', { method:'POST', body:{ email: email, source: source || 'web' }}); },
    contactSubmit: function(body){ return req('/contact', { method:'POST', body: body }); },
    businessInterest: function(body){ return req('/business/upgrade-interest', { method:'POST', body: body }); },
    concierge: function(message, context){ return req('/concierge', { method:'POST', body:{ message: message, context: context || {} }}); },

    // ---- favorites (auth required)
    favorites: function(){ return req('/favorites'); },
    toggleFavorite: function(venueId){ return req('/favorites/toggle', { method:'POST', body:{ venue_id: venueId }}); },
    saveFavorite: function(venueId){ return req('/favorites/' + encodeURIComponent(venueId), { method:'POST' }); },
    unsaveFavorite: function(venueId){ return req('/favorites/' + encodeURIComponent(venueId), { method:'DELETE' }); },

    // ---- lists
    lists: function(){ return req('/lists'); },
    createList: function(name, description){
      return req('/lists', { method:'POST', body:{ name: name, description: description || '' }});
    },
    addToList: function(listId, venueId){
      return req('/lists/' + encodeURIComponent(listId) + '/venues', { method:'POST', body:{ venue_id: venueId }});
    },
    removeFromList: function(listId, venueId){
      return req('/lists/' + encodeURIComponent(listId) + '/venues/' + encodeURIComponent(venueId), { method:'DELETE' });
    },
    deleteList: function(listId){ return req('/lists/' + encodeURIComponent(listId), { method:'DELETE' }); },

    // ---- plans (v2)
    plans: function(){ return req('/plans'); },
    planById: function(id){ return req('/plans/' + encodeURIComponent(id)); },
    createPlan: function(body, date, description){
      // body: { name, date?, description? } or legacy signature (name, date, description)
      if (typeof body === 'string') body = { name: body, date: date || null, description: description || '' };
      return req('/plans', { method:'POST', body: body });
    },
    deletePlan: function(id){ return req('/plans/' + encodeURIComponent(id), { method:'DELETE' }); },
    // Backward-compat: AI Concierge and legacy UI still use /plans/:id/venues
    addVenueToPlan: function(planId, venueId){
      return req('/plans/' + encodeURIComponent(planId) + '/venues',
        { method:'POST', body:{ venue_id: venueId }});
    },
    addToPlan: function(planId, venueId){
      return req('/plans/' + encodeURIComponent(planId) + '/venues',
        { method:'POST', body:{ venue_id: venueId }});
    },
    // v2 stops
    addStop: function(planId, body){
      // body: { venue_id, sort_order?, arrival_time?, notes? }
      return req('/plans/' + encodeURIComponent(planId) + '/stops',
        { method:'POST', body: body });
    },
    updateStop: function(planId, stopId, body){
      return req('/plans/' + encodeURIComponent(planId) + '/stops/' + encodeURIComponent(stopId),
        { method:'PUT', body: body });
    },
    deleteStop: function(planId, stopId){
      return req('/plans/' + encodeURIComponent(planId) + '/stops/' + encodeURIComponent(stopId),
        { method:'DELETE' });
    },
    // Plan invites
    invitePlan: function(planId, body){
      // body: { user_id } or { username }
      return req('/plans/' + encodeURIComponent(planId) + '/invites',
        { method:'POST', body: body });
    },
    incomingPlanInvites: function(){ return req('/plans/invites/incoming'); },
    acceptPlanInvite: function(planId, inviteId){
      return req('/plans/' + encodeURIComponent(planId) + '/invites/' + encodeURIComponent(inviteId) + '/accept',
        { method:'POST' });
    },
    declinePlanInvite: function(planId, inviteId){
      return req('/plans/' + encodeURIComponent(planId) + '/invites/' + encodeURIComponent(inviteId) + '/decline',
        { method:'POST' });
    },
    sharePlan: function(planId, body){
      return req('/plans/' + encodeURIComponent(planId) + '/share',
        { method:'POST', body: body || {} });
    },

    // ---- reviews
    reviewsForVenue: function(venueId){ return req('/reviews?venue_id=' + encodeURIComponent(venueId)); },
    postReview: function(venueId, rating, content){
      // Backend accepts `content`; allow either positional or object call
      if (typeof venueId === 'object' && venueId !== null) {
        return req('/reviews', { method:'POST', body: venueId });
      }
      return req('/reviews', { method:'POST', body:{ venue_id: venueId, rating: rating, content: content || '' }});
    },
    updateReview: function(id, body){
      return req('/reviews/' + encodeURIComponent(id), { method:'PATCH', body: body || {} });
    },
    deleteReview: function(id){
      return req('/reviews/' + encodeURIComponent(id), { method:'DELETE' });
    },
    mediaCapability: function(){ return req('/media/capability'); },
    uploadMedia: function(body){ return req('/media/upload', { method:'POST', body: body || {} }); },

    // ---- checkins
    checkin: function(body){
      // body: { venue_id, note?, visibility? }
      if (typeof body === 'string') body = { venue_id: body };
      return req('/checkins', { method:'POST', body: body });
    },
    myCheckins: function(){ return req('/checkins'); },
    deleteCheckin: function(id){ return req('/checkins/' + encodeURIComponent(id), { method:'DELETE' }); },
    checkinsByVenue: function(venueId){
      return req('/checkins/venue/' + encodeURIComponent(venueId));
    },

    // ---- block / unblock (Phase 6E)
    blockUser: function(userId, reason){
      return req('/users/' + encodeURIComponent(userId) + '/block', { method:'POST', body:{ reason: reason || null }});
    },
    unblockUser: function(userId){
      return req('/users/' + encodeURIComponent(userId) + '/block', { method:'DELETE' });
    },
    listBlocked: function(){ return req('/users/blocked'); },

    // ---- rename list (Phase 6E)
    renameList: function(listId, fields){
      return req('/lists/' + encodeURIComponent(listId), { method:'PATCH', body: fields || {} });
    },

    // ---- AI Concierge (preserved)
    // Phase 7B-Resume: aligned with real backend route POST /api/concierge
    // (live widget ai-concierge-v5.js already calls /api/concierge directly;
    // this helper is now consistent so any future caller hits the same route)
    aiMessage: function(body){
      // body: { message, session_id? }
      return req('/concierge', { method:'POST', body: body });
    },

    // ---- universal search + social summary (Phase 8C)
    universalSearch: function(q, limit){ return req('/search/universal' + qs({ q: q, limit: limit || 6 })); },
    socialSummary: function(){ return req('/social/summary'); },

    // ---- health
    health: function(){ return req('/health'); },

    // ---- compliance (App Store required)
    accountDeletionRequirements: function(){ return req('/auth/account/deletion'); },
    deleteAccount: function(password, reason, confirmation){
      return req('/auth/account', { method:'DELETE', body:{ password: password || '', reason: reason || null, confirmation: confirmation } })
        .then(function(d){ if(!d || d.deleted !== true) throw new Error('Deletion was not confirmed. Please try again.'); return d; });
    },

    // ---- content reports (UGC moderation)
    reportContent: function(target_type, target_id, reason, details){
      return req('/reports', { method:'POST', body:{
        target_type: target_type, target_id: target_id,
        reason: reason, details: details || null
      }});
    },
    myReports: function(){ return req('/reports/mine'); },

    // ---- push notification tokens (called from native shell)
    registerPushToken: function(token, platform, device_id, app_version){
      return req('/push/register-token', { method:'POST', body:{
        token: token, platform: platform,
        device_id: device_id || null, app_version: app_version || null
      }});
    },
    unregisterPushToken: function(token){
      return req('/push/token', { method:'DELETE', body:{ token: token }});
    },
  };

  // Fire once-on-load auth check
  if (getToken()) {
    window.SLApi.me().then(function(d){
      if (d && d.user) {
        window.SL_USER = d.user;
        window.dispatchEvent(new CustomEvent('sl-auth-ready', { detail:{ user: d.user }}));
      }
    }).catch(function(err){
      // Only a rejected token ends the session. Aborted requests (tapping a link while this loads),
      // timeouts, offline and 5xx keep the user signed in.
      if (err && err.status === 401) {
        clearToken();
        try { localStorage.removeItem('sl_user_cache'); localStorage.removeItem('sl_user'); } catch (_) {}
        try { window.dispatchEvent(new CustomEvent('sl-auth-changed', { detail: { user: null, authed: false } })); } catch (_) {}
      }
    });
  }
})();

/* === js/sl-auth-core.js === */
/* =========================================================================
   SL AUTH CORE — Single source of truth for SceneLink authentication.
   Replaces: auth.js (broken Supabase), universal-auth.js, parts of sl-auth.js.
   
   Storage:
     sl_jwt_token   → JWT string (read/written by sl-api.js + here ONLY)
     sl_user_cache  → JSON { user } cached profile
   
   API: window.SLAuth
     SLAuth.isAuthed()          → bool
     SLAuth.user()              → cached user object or null
     SLAuth.token()             → jwt string or ''
     SLAuth.refresh()           → Promise<user|null>  (hits /api/auth/me)
     SLAuth.login(email, pw)    → Promise<user>
     SLAuth.signup({...})       → Promise<user>
     SLAuth.logout()            → clears state, dispatches sl-auth-changed, reloads
     SLAuth.requireAuth(label)  → Promise<user> (opens modal if logged out)
     SLAuth.openLogin(tab)      → opens the auth modal ('login'|'signup')
   
   Events:
     window.dispatchEvent('sl-auth-changed', { detail: { user, authed } })
   ========================================================================= */
(function(){
  'use strict';

  if (window.SLAuth && window.SLAuth.__core === true) return; // already loaded

  var TOKEN_KEY = 'sl_jwt_token';
  var USER_KEY  = 'sl_user_cache';

  var state = {
    user: null,
    loading: false,
    lastRefresh: 0
  };
  // A response belongs to the sign-in/session that started it, even if storage
  // later returns to the same token after an account switch.
  var sessionEpoch = 0;

  function beginSignIn(){
    return { epoch: ++sessionEpoch, token: readToken() };
  }
  function ownsSession(request){
    return request.epoch === sessionEpoch && request.token === readToken();
  }
  function completeSignIn(request, data, failure, options){
    if (!ownsSession(request) || options && options.isCurrent && !options.isCurrent()) {
      var err = new Error('This sign-in attempt was superseded. Please use your current sign-in.');
      err.code = 'AUTH_SUPERSEDED';
      throw err;
    }
    if (!data || typeof data.token !== 'string' || !data.token || !data.user ||
        typeof data.user.id !== 'string' || !data.user.id) {
      throw new Error(failure + '. The account response could not be confirmed. Please try again.');
    }
    writeToken(data.token);
    if (readToken() !== data.token) {
      throw new Error('Your browser could not save this sign-in. Allow site storage for SceneLink and try again.');
    }
    writeCache(data.user);
    state.user = data.user;
    if (window.SLApi && window.SLApi.setToken) window.SLApi.setToken(data.token);
    emit();
    return data.user;
  }

  // ---------- storage helpers ----------
  function readToken(){
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch(e){ return ''; }
  }
  function writeToken(t){
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else   localStorage.removeItem(TOKEN_KEY);
    } catch(e){}
  }
  function readCache(){
    try {
      var raw = localStorage.getItem(USER_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return (obj && obj.user) ? obj.user : (obj || null);
    } catch(e){ return null; }
  }
  function writeCache(user){
    try {
      if (user) localStorage.setItem(USER_KEY, JSON.stringify({ user: user, cached_at: Date.now() }));
      else      localStorage.removeItem(USER_KEY);
    } catch(e){}
  }

  // ---------- core state ----------
  function isAuthed(){
    return !!readToken();
  }
  function currentUser(){
    if (!isAuthed()) return null;
    if (state.user) return state.user;
    var c = readCache();
    if (c) state.user = c;
    return state.user;
  }
  function noteProfile(user){
    if (!isAuthed() || !user || typeof user.id !== 'string' || !state.user || state.user.id !== user.id) return;
    state.user = Object.assign({}, state.user, user);
    writeCache(state.user);
    emit();
  }
  function emit(){
    try {
      window.dispatchEvent(new CustomEvent('sl-auth-changed', {
        detail: { user: state.user, authed: isAuthed() }
      }));
    } catch(e){}
  }

  // ---------- api ----------
  function apiBase(){
    try {
      if (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) return window.SL_CONFIG.API_BASE_URL;
    } catch(e){}
    return '/api';
  }
  function apiCall(path, opts){
    opts = opts || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    var tok = readToken();
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    var controller = !opts.signal && typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timeoutMs = opts.timeoutMs === 0 ? 0 : 15000, timer, request;
    try {
      request = fetch(apiBase() + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: 'omit', cache: 'no-store',
        signal: opts.signal || controller && controller.signal, keepalive: !!opts.keepalive
      });
    } catch (error) { request = Promise.reject(error); }
    var response = Promise.resolve(request).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) {
          var msg = (j && (j.error || j.message)) || ('HTTP ' + r.status);
          var err = new Error(msg);
          err.status = r.status;
          err.body = j;
          throw err;
        }
        return j;
      });
    });
    if (!timeoutMs) return response;
    var timeout = new Promise(function(_resolve, reject){
      timer = setTimeout(function(){
        var error = new Error('SceneLink took too long to respond. Check your connection and try again.');
        error.code = 'AUTH_TIMEOUT';
        reject(error);
        if (controller) controller.abort();
      }, timeoutMs);
    });
    // Bound headers and body parsing. A late response cannot finish a timed-out sign-in.
    return Promise.race([response, timeout]).finally(function(){ clearTimeout(timer); });
  }

  // ---------- auth operations ----------
  function refresh(){
    if (!isAuthed()) {
      state.user = null;
      writeCache(null);
      emit();
      return Promise.resolve(null);
    }
    state.loading = true;
    var refreshingSession = { epoch: sessionEpoch, token: readToken() };
    return apiCall('/auth/me').then(function(j){
      if(!ownsSession(refreshingSession)){ state.loading=false; return null; }
      state.loading = false;
      state.lastRefresh = Date.now();
      var u = j && j.user;
      if (!u || typeof u.id !== 'string' || !u.id) throw new Error('Account refresh could not be confirmed');
      state.user = u;
      writeCache(u);
      if (window.SLApi && window.SLApi.setToken) {
        var t = readToken(); if (t) window.SLApi.setToken(t);
      }
      emit();
      return u;
    }).catch(function(err){
      if(!ownsSession(refreshingSession)){ state.loading=false; return null; }
      state.loading = false;
      if (err.status === 401 || err.status === 403) {
        // token dead → clean logout (GET /auth/me never 403s for an unverified email; network errors keep the session)
        writeToken(null);
        writeCache(null);
        state.user = null;
        emit();
      }
      return null;
    });
  }

  function login(email, password, options){
    var request = beginSignIn();
    return apiCall('/auth/login', {
      method: 'POST',
      body: { email: email, password: password }
    }).then(function(d){
      return completeSignIn(request, d, 'Login failed', options);
    });
  }

  function signup(payload, options){
    var request = beginSignIn();
    return apiCall('/auth/signup', {
      method: 'POST',
      body: payload
    }).then(function(d){
      var user = completeSignIn(request, d, 'Signup failed', options);
      if (user && d && typeof d.verification_delivery === 'string') {
        return Object.assign({}, user, {verification_delivery: d.verification_delivery});
      }
      return user;
    });
  }

  function forgotPassword(email){
    return apiCall('/auth/forgot-password', { method: 'POST', body: { email: email } }).then(function(result){
      if (!result || result.ok !== true) throw new Error('Your reset request could not be confirmed. Please try again.');
      return result;
    });
  }

  // Google OAuth — backend verifies the Google ID token
  function loginWithGoogle(idToken, options){
    if (!idToken) return Promise.reject(new Error('Missing Google id_token'));
    var request = beginSignIn();
    return apiCall('/auth/google', {
      method: 'POST',
      body: { id_token: idToken }
    }).then(function(d){
      return completeSignIn(request, d, 'Google sign-in failed', options);
    });
  }

  // Apple Sign In — backend verifies the Apple identity token
  function loginWithApple(payload, options){
    // payload: { id_token, user?: { name: {firstName, lastName}, email } }
    if (!payload || !payload.id_token) return Promise.reject(new Error('Missing Apple id_token'));
    var request = beginSignIn();
    return apiCall('/auth/apple', {
      method: 'POST',
      body: payload
    }).then(function(d){
      return completeSignIn(request, d, 'Apple sign-in failed', options);
    });
  }

  function logout(opts){
    opts = opts || {};
    var logoutEpoch = ++sessionEpoch;
    var hadToken = !!readToken(), timer, controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    // Start with the existing bearer token, then immediately end local authentication.
    var request;
    try { request = hadToken ? apiCall('/auth/logout', {method:'POST',body:{},signal:controller && controller.signal,keepalive:true,timeoutMs:0}) : Promise.resolve({revoked:false}); }
    catch(err) { request = Promise.reject(err); }
    writeToken(null); writeCache(null); state.user = null;
    try { ['sl_token','sl_current_user','sl_auth_token','auth_token','jwt','sl_user'].forEach(function(k){ localStorage.removeItem(k); }); } catch(e){}
    emit();
    var timeout = new Promise(function(resolve){
      timer = setTimeout(function(){ if(controller) controller.abort(); resolve({ok:true,revoked:false,error:'Session revocation timed out'}); }, 8000);
    });
    var outcome = Promise.resolve(request).then(function(d){ return {ok:true,revoked:hadToken && !!(d && d.revoked)}; },function(err){ return {ok:true,revoked:false,error:err.message}; });
    return Promise.race([outcome,timeout]).then(function(result){
      if(typeof clearTimeout==='function') clearTimeout(timer);
      if(opts.reload !== false && logoutEpoch === sessionEpoch && !readToken()) window.location.href = '/';
      return result;
    });
  }

  function logoutAll(opts){
    opts = opts || {};
    var logoutEpoch = ++sessionEpoch;
    var hadToken = !!readToken(), timer, controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var request;
    try { request = hadToken ? apiCall('/auth/logout-all', {method:'POST',body:{},signal:controller && controller.signal,keepalive:true,timeoutMs:0}) : Promise.resolve({revoked_all:false}); }
    catch(err) { request = Promise.reject(err); }
    writeToken(null); writeCache(null); state.user = null;
    try { ['sl_token','sl_current_user','sl_auth_token','auth_token','jwt','sl_user'].forEach(function(k){ localStorage.removeItem(k); }); } catch(e){}
    emit();
    var timeout = new Promise(function(resolve){
      timer = setTimeout(function(){ if(controller) controller.abort(); resolve({ok:true,revoked_all:false,error:'Session revocation timed out'}); }, 8000);
    });
    var outcome = Promise.resolve(request).then(function(d){ return {ok:true,revoked_all:hadToken && !!(d && d.revoked_all)}; },function(err){ return {ok:true,revoked_all:false,error:err.message}; });
    return Promise.race([outcome,timeout]).then(function(result){
      if(typeof clearTimeout==='function') clearTimeout(timer);
      if(opts.reload !== false && logoutEpoch === sessionEpoch && !readToken()) window.location.href = '/';
      return result;
    });
  }

  // ---------- modal gate ----------
  function openLogin(tab){
    if (window.SLAuthUI && typeof window.SLAuthUI.open === 'function') {
      window.SLAuthUI.open(tab || 'login');
      return;
    }
    // fallback — wait up to 2s for UI module to mount
    var waited = 0;
    var iv = setInterval(function(){
      waited += 100;
      if (window.SLAuthUI && window.SLAuthUI.open) {
        clearInterval(iv);
        window.SLAuthUI.open(tab || 'login');
      } else if (waited >= 2000) {
        clearInterval(iv);
        // last-resort alert so user isn't stranded
        alert('Please sign in to continue.');
      }
    }, 100);
  }

  function requireAuth(label){
    return new Promise(function(resolve, reject){
      if (isAuthed() && state.user) return resolve(state.user);
      if (isAuthed()) {
        return refresh().then(function(u){
          if (u) resolve(u); else openAndWait();
        });
      }
      openAndWait();

      function openAndWait(){
        openLogin('login');
        // resolve when auth-changed fires
        function onChange(e){
          if (e.detail && e.detail.authed && e.detail.user) {
            window.removeEventListener('sl-auth-changed', onChange);
            resolve(e.detail.user);
          }
        }
        window.addEventListener('sl-auth-changed', onChange);
      }
    });
  }

  // ---------- boot ----------
  window.SLAuth = {
    __core: true,
    isAuthed: isAuthed,
    user: currentUser,
    token: readToken,
    // compat aliases — older code calls these names:
    getUser:  currentUser,
    getToken: readToken,
    openModal: openLogin,
    refresh: refresh,
    noteProfile: noteProfile,
    login: login,
    signup: signup,
    loginWithGoogle: loginWithGoogle,
    loginWithApple: loginWithApple,
    forgotPassword: forgotPassword,
    logout: logout,
    logoutAll: logoutAll,
    requireAuth: requireAuth,
    openLogin: openLogin
  };

  // Initial refresh on boot (quietly)
  if (isAuthed()) {
    setTimeout(function(){ refresh(); }, 0);
  }

  // Cross-tab sync
  window.addEventListener('storage', function(e){
    if (e.key === TOKEN_KEY || e.key === USER_KEY || e.key === null) {
      if (e.key === TOKEN_KEY || e.key === null) sessionEpoch++;
      state.user = isAuthed() ? readCache() : null;
      emit();
    }
  });

  console.log('[SLAuth] core ready · authed=', isAuthed());
})();

/* === js/sl-auth-ui.js === */
/* =========================================================================
   SL AUTH UI — Premium login / signup / forgot-password modal.
   Depends on: SLAuth (sl-auth-core.js).
   Exposes: window.SLAuthUI = { open, close }
   ========================================================================= */
(function(){
  'use strict';

  if (window.SLAuthUI && window.SLAuthUI.__ui === true) return;

  var recoveryEpoch = 0;
  function resetRecovery(){
    recoveryEpoch++;
    if (!overlay) return;
    var btn = overlay.querySelector('[data-form="forgot"] .sl-auth-submit');
    if (btn) { btn.disabled = false; btn.textContent = "Send reset link"; }
  }
  var MOUNTED = false;
  var overlay = null;
  var previousFocus = null, previousOverflow = null, backgroundNodes = [];

  function el(tag, attrs, html){
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs){ n.setAttribute(k, attrs[k]); }
    if (html != null) n.innerHTML = html;
    return n;
  }

  function inAppBrowser(){
    var ua = navigator.userAgent || '';
    if (/Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|Line\/|TikTok|musical_ly|Bytedance|LinkedInApp|Twitter|Snapchat|Pinterest|MicroMessenger|WhatsApp|GSA\/|Slack|Reddit|KAKAOTALK|Discord|Telegram|Gmail/i.test(ua)) return true;
    if (/Android/i.test(ua) && /;\s*wv\)/i.test(ua)) return true;
    var ios = /iPhone|iPad|iPod/i.test(ua);
    if (!ios) return false;
    if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return false;
    if (/Safari\//i.test(ua) && /Version\//i.test(ua)) return false;
    return /AppleWebKit/i.test(ua);
  }
  function inAppBannerHTML(){
    if (!inAppBrowser()) return '';
    return [
      '<div class="sl-inapp-banner" data-inapp-banner>',
      '  <p>Using an in-app browser? Open SceneLink in Safari for Google or Apple sign-in, or continue with email below.</p>',
      '  <div class="sl-inapp-actions">',
      '    <button type="button" data-copy-link>Copy link</button>',
      '    <span data-copy-status role="status" aria-live="polite"></span>',
      '  </div>',
      '  <input class="sl-auth-input" data-copy-fallback readonly hidden aria-label="Page link to open in Safari">',
      '</div>'
    ].join('');
  }
  function oauthButtonsHTML(){
    var appleEnabled = !!(window.SL_CONFIG && window.SL_CONFIG.APPLE_ENABLED);
    var googleEnabled = !!(window.SL_CONFIG && window.SL_CONFIG.GOOGLE_CLIENT_ID);
    var html = '<div class="sl-oauth-stack">';
    if (googleEnabled) {
      html += '<div data-google-host aria-label="Sign in with Google"></div>' +
        '<button type="button" class="sl-oauth-btn" data-oauth="google-retry">Loading Google…</button>';
    }
    // Apple shows only when it is switched on in config.js (backend APPLE_CLIENT_ID + Apple return URL set up). No "coming soon" button.
    if (appleEnabled && window.SL_CONFIG.APPLE_CLIENT_ID) {
      var disabled = false;
      html += [
        '<button type="button" class="sl-oauth-btn sl-oauth-apple' + (disabled ? ' is-disabled' : '') + '" ',
        '        data-oauth="apple"' + (disabled ? ' aria-disabled="true"' : '') + '>',
        '  <span class="sl-oauth-icon" aria-hidden="true">',
        '    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">',
        '      <path d="M16.365 1.43c0 1.14-.468 2.28-1.23 3.1-.84.9-2.206 1.596-3.3 1.5-.138-1.1.42-2.25 1.15-2.97.82-.82 2.208-1.44 3.38-1.63zM20.94 17.1c-.546 1.26-.81 1.83-1.51 2.95-.98 1.57-2.36 3.52-4.07 3.53-1.52.01-1.91-.99-3.97-.98-2.07.01-2.5 1-4.02.98-1.71-.02-3.02-1.78-4-3.35C1.64 15.32.82 9.88 3.73 6.95c1.47-1.48 3.32-2.36 4.99-2.36 1.7 0 2.77.93 4.17.93 1.36 0 2.19-.93 4.15-.93 1.48 0 3.05.81 4.18 2.2-3.68 2.01-3.08 7.27-.28 10.31z"/>',
        '    </svg>',
        '  </span>',
        '  <span>' + (disabled ? 'Apple Sign In — coming soon' : 'Continue with Apple') + '</span>',
        '</button>'
      ].join('');
    }
    html += '</div>';
    if (googleEnabled || appleEnabled) {
      html += '<div class="sl-auth-or">or continue with email</div>';
    }
    return html;
  }

  function build(){
    if (MOUNTED) return;
    overlay = el('div', { class: 'sl-auth-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'slAuthTitle', 'aria-describedby': 'slAuthSubtitle', tabindex: '-1' });
    overlay.innerHTML = [
      '<div class="sl-auth-modal">',
      '  <button type="button" class="sl-auth-close" aria-label="Close">&times;</button>',
      '  <div class="sl-auth-brand">',
      '    <div class="sl-auth-brand-logo"><img class="sl-auth-official-logo" src="/images/brand/scenelink-full.png" alt="SceneLink" width="88" height="88"></div>',
      '    <h2 class="sl-auth-title" id="slAuthTitle" data-sl-title>Welcome back</h2>',
      '    <p class="sl-auth-sub" id="slAuthSubtitle" data-sl-sub>Sign in to continue to SceneLink</p>',
      '  </div>',

      '  <div class="sl-auth-tabs" data-sl-tabs role="tablist" aria-label="Account access">',
      '    <button type="button" class="sl-auth-tab active" id="slAuthLoginTab" role="tab" aria-selected="true" aria-controls="slLoginForm" data-tab="login">Sign in</button>',
      '    <button type="button" class="sl-auth-tab" id="slAuthSignupTab" role="tab" aria-selected="false" aria-controls="slSignupForm" tabindex="-1" data-tab="signup">Create account</button>',
      '  </div>',

      '  <div class="sl-auth-error" id="slAuthError" data-sl-error role="alert" aria-atomic="true"></div>',
      '  <div class="sl-auth-success" data-sl-success role="status" aria-live="polite"></div>',

      '  <div data-sl-oauth-slot>' + inAppBannerHTML() + oauthButtonsHTML() + '</div>',
      '  <button type="button" class="sl-auth-link" data-oauth-cancel hidden>Cancel sign-in and retry</button>',

      '  <form class="sl-auth-form active" data-form="login" id="slLoginForm" aria-labelledby="slAuthLoginTab" autocomplete="on" novalidate>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slLoginEmail">Email</label>',
      '      <input class="sl-auth-input" type="email" inputmode="email" id="slLoginEmail" autocapitalize="none" spellcheck="false" name="email" autocomplete="username" placeholder="you@example.com" required>',
      '    </div>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slLoginPassword">Password</label>',
      '      <div class="sl-auth-password">',
      '        <input class="sl-auth-input" type="password" id="slLoginPassword" name="password" autocomplete="current-password" placeholder="Your password" required>',
      '        <button type="button" class="sl-auth-password-toggle" data-password-toggle="slLoginPassword" aria-controls="slLoginPassword" aria-label="Show password" aria-pressed="false">Show</button>',
      '      </div>',
      '    </div>',
      '    <button type="submit" class="sl-auth-submit">Sign in</button>',
      '    <div class="sl-auth-foot">',
      '      <button type="button" class="sl-auth-link" data-action="forgot">Forgot password?</button>',
      '    </div>',
      '    <p class="sl-auth-switch" hidden>New to SceneLink? <button type="button" class="sl-auth-link" data-switch="signup">Create an account</button></p>',
      '  </form>',

      '  <form class="sl-auth-form" data-form="signup" id="slSignupForm" aria-labelledby="slAuthSignupTab" autocomplete="on" novalidate>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slSignupDisplayName">Display name</label>',
      '      <input class="sl-auth-input" type="text" id="slSignupDisplayName" name="display_name" autocomplete="name" placeholder="How your friends know you" required maxlength="80">',
      '    </div>',
      '    <div class="sl-auth-row">',
      '      <div class="sl-auth-field">',
      '        <label class="sl-auth-label" for="slSignupUsername">Username</label>',
      '        <input class="sl-auth-input" type="text" id="slSignupUsername" autocapitalize="none" spellcheck="false" name="username" autocomplete="username" placeholder="yourhandle" required maxlength="24" minlength="3" pattern="[a-zA-Z0-9_]+" aria-describedby="slSignupUsernameHint">',
      '      </div>',
      '    </div>',
      '    <p class="sl-auth-hint sl-auth-username-hint" id="slSignupUsernameHint">3–24 letters, numbers, or underscores. Friends can find you by this name.</p>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slSignupEmail">Email</label>',
      '      <input class="sl-auth-input" type="email" inputmode="email" id="slSignupEmail" autocapitalize="none" spellcheck="false" name="email" autocomplete="email" placeholder="you@example.com" required>',
      '    </div>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slSignupPassword">Password</label>',
      '      <div class="sl-auth-password">',
      '        <input class="sl-auth-input" type="password" id="slSignupPassword" name="password" autocomplete="new-password" placeholder="At least 8 characters" required minlength="8" aria-describedby="slSignupPasswordHint">',
      '        <button type="button" class="sl-auth-password-toggle" data-password-toggle="slSignupPassword" aria-controls="slSignupPassword" aria-label="Show password" aria-pressed="false">Show</button>',
      '      </div>',
      '      <div class="sl-auth-hint" id="slSignupPasswordHint">Use at least 8 characters. A longer, unique password is best.</div>',
      '    </div>',
      '    <button type="submit" class="sl-auth-submit">Create account</button>',
      '    <button type="button" class="sl-auth-link" data-resend-verification hidden>Resend verification email</button>',
      '    <p class="sl-auth-hint" data-resend-status role="status" aria-live="polite"></p>',
      '    <p class="sl-auth-terms">',
      '      By creating an account, you agree to our ',
      '      <a href="/terms.html" target="_blank" rel="noopener noreferrer">Terms</a> and ',
      '      <a href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.',
      '    </p>',
      '    <p class="sl-auth-switch" hidden>Already have an account? <button type="button" class="sl-auth-link" data-switch="login">Sign in</button></p>',
      '  </form>',

      '  <form class="sl-auth-form" data-form="forgot" id="slRecoveryForm" aria-labelledby="slAuthTitle" autocomplete="on" novalidate>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slRecoveryEmail">Email</label>',
      '      <input class="sl-auth-input" type="email" inputmode="email" autocapitalize="none" spellcheck="false" id="slRecoveryEmail" name="email" autocomplete="email" placeholder="you@example.com" required>',
      '      <div class="sl-auth-hint">We\'ll send a password reset link if an account exists.</div>',
      '    </div>',
      '    <button type="submit" class="sl-auth-submit">Send reset link</button>',
      '    <div class="sl-auth-foot">',
      '      <button type="button" class="sl-auth-link" data-action="back-to-login">← Back to sign in</button>',
      '    </div>',
      '  </form>',
      '</div>'
    ].join('');

    document.body.appendChild(overlay);

    // events
    overlay.addEventListener('click', function(e){
      if (e.target === overlay && !inline) close();
    });
    overlay.querySelector('.sl-auth-close').addEventListener('click', close);

    // tabs
    overlay.querySelectorAll('.sl-auth-tab').forEach(function(t){
      t.addEventListener('click', function(){ switchTab(t.getAttribute('data-tab')); });
    });

    // forgot link
    overlay.querySelector('[data-action="forgot"]').addEventListener('click', function(){ switchTab('forgot'); });
    overlay.querySelector('[data-action="back-to-login"]').addEventListener('click', function(){ switchTab('login'); });

    // forms
    overlay.querySelector('[data-form="login"]').addEventListener('submit', onLogin);
    overlay.querySelector('[data-form="signup"]').addEventListener('submit', onSignup);
    overlay.querySelector('[data-form="forgot"]').addEventListener('submit', onForgot);

    overlay.querySelector('[data-oauth-cancel]').addEventListener('click', function(){ failOAuth(oauthEpoch, ''); });
    var copy = overlay.querySelector('[data-copy-link]');
    if (copy) copy.addEventListener('click', copyPageLink);
    overlay.querySelector('[data-resend-verification]').addEventListener('click', resendVerification);

    // OAuth buttons (delegated so re-renders still work)
    overlay.addEventListener('click', function(e){
      var btn = e.target.closest('[data-oauth]');
      if (!btn || btn.classList.contains('is-disabled')) {
        if (btn && btn.classList.contains('is-disabled')) {
          setMessage('error', 'Apple Sign In is coming soon. Please use Google or email.');
        }
        return;
      }
      var provider = btn.getAttribute('data-oauth');
      if (provider === 'google-retry') prepareGoogle(oauthEpoch);
      else if (provider === 'apple') startApple();
    });

    overlay.addEventListener('click', function(event){
      var toggle = event.target.closest('[data-password-toggle]');
      if (!toggle) return;
      var input = document.getElementById(toggle.getAttribute('data-password-toggle'));
      var reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      toggle.textContent = reveal ? 'Hide' : 'Show';
      toggle.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(reveal));
    });
    overlay.addEventListener('input', function(event){
      if (event.target.matches('input')) clearFieldError(event.target);
    });
    overlay.addEventListener('click', function(event){
      var sw = event.target.closest('[data-switch]');
      if (sw) { event.preventDefault(); switchTab(sw.getAttribute('data-switch'), true); }
    });
    // Inline validation when a field is left, without stealing focus.
    overlay.addEventListener('focusout', function(event){
      var input = event.target;
      if (!input.matches || !input.matches('input') || !input.value) return;
      var bad = '';
      if (input.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.value.trim())) bad = 'Enter a valid email address.';
      else if (input.id === 'slSignupPassword' && input.value.length < 8) bad = 'Use a password with at least 8 characters.';
      else if (input.id === 'slSignupUsername' && !/^[A-Za-z0-9_]{3,24}$/.test(input.value)) bad = 'Use 3–24 letters, numbers, or underscores for your username.';
      if (bad) { input.setAttribute('aria-invalid', 'true'); setMessage('error', bad); }
    });
    overlay.addEventListener('keydown', function(event){
      if (event.key === 'Escape') { if (inline) return; event.preventDefault(); event.stopPropagation(); close(); return; }
      var tab = event.target.closest('[role="tab"]');
      if (tab && ['ArrowLeft','ArrowRight','Home','End'].indexOf(event.key) !== -1) {
        event.preventDefault();
        var next = event.key === 'Home' ? 'login' : event.key === 'End' ? 'signup' : tab.dataset.tab === 'login' ? 'signup' : 'login';
        switchTab(next, true); return;
      }
      if (event.key !== 'Tab' || inline) return;
      var controls = focusable();
      var first = controls[0], last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); overlay.focus(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === overlay)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    });
    document.addEventListener('focusin', function(event){
      if (!inline && overlay.classList.contains('open') && !overlay.contains(event.target)) (focusable()[0] || overlay).focus();
    });

    MOUNTED = true;
  }

  function focusable(){
    return Array.from(overlay.querySelectorAll('button, input, a[href], iframe, [tabindex]')).filter(function(node){
      return !node.disabled && node.tabIndex >= 0 && !node.closest('[hidden], [inert]') &&
        (!node.closest('.sl-auth-form') || node.closest('.sl-auth-form').classList.contains('active'));
    });
  }
  function isolateBackground(){
    if (backgroundNodes.length) return;
    Array.from(document.body.children).forEach(function(node){
      if (node === overlay || /^(SCRIPT|STYLE|LINK)$/.test(node.tagName)) return;
      backgroundNodes.push({node:node, had:node.hasAttribute('inert'), value:node.inert});
      node.inert = true; node.setAttribute('inert', '');
    });
  }
  function restoreBackground(){
    backgroundNodes.forEach(function(item){
      item.node.inert = item.value || false;
      if (!item.had) item.node.removeAttribute('inert');
    });
    backgroundNodes = [];
  }
  function fieldError(input, message){
    input.setAttribute('aria-invalid', 'true');
    var described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    if (described.indexOf('slAuthError') === -1) described.push('slAuthError');
    input.setAttribute('aria-describedby', described.join(' '));
    setMessage('error', message); input.focus();
  }
  function clearFieldError(input){
    input.removeAttribute('aria-invalid');
    var described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(function(id){ return id && id !== 'slAuthError'; });
    if (described.length) input.setAttribute('aria-describedby', described.join(' '));
    else input.removeAttribute('aria-describedby');
  }
  function validEmail(input){
    input.value = input.value.trim();
    if (!input.value || !input.validity.valid || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.value)) {
      fieldError(input, 'Enter a valid email address.'); return false;
    }
    return true;
  }

  function setMessage(type, text){
    if (!overlay) return;
    var err = overlay.querySelector('[data-sl-error]');
    var suc = overlay.querySelector('[data-sl-success]');
    err.classList.remove('show'); suc.classList.remove('show');
    err.textContent = ''; suc.textContent = '';
    if (!type) overlay.querySelectorAll('input').forEach(clearFieldError);
    if (type === 'error'   && text){ err.textContent = text; err.classList.add('show'); }
    if (type === 'success' && text){ suc.textContent = text; suc.classList.add('show'); }
  }

  function switchTab(tab, focusTab){
    if (!overlay) return;
    var previous = overlay.querySelector('.sl-auth-form.active [name="email"]');
    var previousEmail = previous && previous.value;
    resetRecovery();
    resetOAuth();
    hideVerificationResend();
    setMessage();
    overlay.querySelectorAll('[aria-invalid]').forEach(function(input){ input.removeAttribute('aria-invalid'); });
    var titles = {
      login:  { t: 'Welcome back',       s: 'Sign in to continue to SceneLink' },
      signup: { t: 'Create your account', s: 'Join SceneLink and start planning nights out' },
      forgot: { t: 'Reset password',     s: 'We\'ll email you a reset link' }
    };
    if (!titles[tab]) tab = 'login';
    var conf = titles[tab];
    overlay.querySelector('[data-sl-title]').textContent = conf.t;
    overlay.querySelector('[data-sl-sub]').textContent   = conf.s;

    // tabs visibility: hide tab strip for forgot
    var tabStrip = overlay.querySelector('[data-sl-tabs]');
    tabStrip.hidden = tab === 'forgot';
    tabStrip.style.display = (tab === 'forgot') ? 'none' : 'flex';

    overlay.querySelectorAll('.sl-auth-tab').forEach(function(el){
      var selected = el.getAttribute('data-tab') === tab;
      el.classList.toggle('active', selected); el.setAttribute('aria-selected', String(selected)); el.tabIndex = selected ? 0 : -1;
    });
    overlay.querySelectorAll('.sl-auth-form').forEach(function(f){
      var active = f.getAttribute('data-form') === tab;
      f.classList.toggle('active', active); f.hidden = !active; f.removeAttribute('aria-busy');
      var email = f.elements.namedItem('email');
      if (active && email && !email.value && previousEmail) email.value = previousEmail;
    });

    overlay.querySelector('[data-sl-oauth-slot]').hidden = tab === 'forgot';
    if (tab !== 'forgot' && overlay.classList.contains('open')) prepareOAuth();

    focusAuthControl(focusTab);
  }

  function focusAuthControl(focusTab){
    if (!overlay || !overlay.classList.contains('open')) return;
    var first = focusTab ? overlay.querySelector('[role="tab"][aria-selected="true"]') : overlay.querySelector('.sl-auth-form.active input');
    (first || overlay).focus();
  }

  // SDK loads are shared; modal lifetimes and sign-in attempts are not.
  var emailSequence = 0, oauthEpoch = 0, oauthAttempt = null, appleReady = false, sdkLoads = {};
  function sessionToken(){ return window.SLAuth && window.SLAuth.token ? window.SLAuth.token() : ''; }
  function isCurrent(epoch){ return epoch === oauthEpoch && overlay && overlay.classList.contains('open'); }
  function restoreOAuth(){
    var slot = overlay.querySelector('[data-sl-oauth-slot]');
    slot.inert = false; slot.removeAttribute('inert'); slot.removeAttribute('aria-busy');
    slot.style.pointerEvents = '';
    slot.querySelectorAll('button').forEach(function(btn){ btn.disabled = false; });
  }
  function resetOAuth(){
    oauthEpoch++; emailSequence++;
    if (oauthAttempt) clearTimeout(oauthAttempt.timer);
    oauthAttempt = null; appleReady = false;
    if (overlay) {
      restoreOAuth(); overlay.querySelector('[data-oauth-cancel]').hidden = true;
      ['login', 'signup'].forEach(function(name){
        var button = overlay.querySelector('[data-form="' + name + '"] .sl-auth-submit');
        button.disabled = false; button.textContent = name === 'login' ? 'Sign in' : 'Create account';
      });
    }
  }
  function loadSDK(name, url, ready){
    if (ready()) return Promise.resolve();
    if (sdkLoads[name]) return sdkLoads[name];
    var pending = new Promise(function(resolve, reject){
      var script = document.createElement('script'), done = false, poll, timer;
      function finish(error){
        if (done) return;
        done = true; clearTimeout(timer); clearInterval(poll);
        script.onload = script.onerror = null;
        if (error) { script.remove(); reject(error); } else resolve();
      }
      timer = setTimeout(function(){ finish(new Error(name + ' sign-in could not load. Check your connection and retry.')); }, 10000);
      script.src = url; script.async = true;
      script.onload = function(){ if (ready()) finish(); else poll = setInterval(function(){ if (ready()) finish(); }, 50); };
      script.onerror = function(){ finish(new Error('Could not reach ' + name + '. Check your connection and retry.')); };
      document.head.appendChild(script);
    });
    sdkLoads[name] = pending;
    pending.catch(function(){ if (sdkLoads[name] === pending) delete sdkLoads[name]; });
    return pending;
  }
  function googleSDK(){ return window.google && window.google.accounts && window.google.accounts.id; }
  function appleSDK(){ return window.AppleID && window.AppleID.auth && typeof window.AppleID.auth.signIn === 'function'; }
  function prepareOAuth(){ prepareGoogle(oauthEpoch); prepareApple(oauthEpoch); }
  function prepareGoogle(epoch){
    var config = window.SL_CONFIG || {}, retry = overlay.querySelector('[data-oauth="google-retry"]'), host = overlay.querySelector('[data-google-host]');
    if (!config.GOOGLE_CLIENT_ID || !retry || retry.disabled && retry.textContent === 'Loading Google…') return;
    retry.hidden = false; retry.disabled = true; retry.textContent = 'Loading Google…'; host.innerHTML = '';
    loadSDK('Google', 'https://accounts.google.com/gsi/client', googleSDK).then(function(){
      if (!isCurrent(epoch)) return;
      // Reject old popups even when GIS delivers them to its latest callback.
      var bytes = new Uint32Array(4); window.crypto.getRandomValues(bytes);
      var nonce = Array.from(bytes).map(function(n){ return n.toString(16); }).join('-'), startingToken = sessionToken();
      googleSDK().initialize({client_id: config.GOOGLE_CLIENT_ID, ux_mode: 'popup', auto_select: false, nonce: nonce,
        callback: function(response){
          if (!isCurrent(epoch) || sessionToken() !== startingToken || oauthAttempt && oauthAttempt.provider !== 'google') return;
          if (oauthAttempt && oauthAttempt.exchanging) return;
          if (!response || !response.credential) { failOAuth(epoch, 'Google did not return a credential. Please retry.'); return; }
          try {
            var b64 = response.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            var pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
            var bin = atob(pad);
            var bytesArr = new Uint8Array(bin.length);
            for (var bi = 0; bi < bin.length; bi++) bytesArr[bi] = bin.charCodeAt(bi);
            var decodedText = typeof TextDecoder !== 'undefined' ? new TextDecoder().decode(bytesArr) : bin;
            var payload = JSON.parse(decodedText);
            if (payload.nonce !== nonce) { failOAuth(epoch, 'Sign-in session expired — please tap Continue with Google again'); return; }
          } catch (error) { failOAuth(epoch, 'Google returned an invalid credential. Please retry.'); return; }
          var attempt = oauthAttempt || beginOAuth('google', epoch);
          if (!attempt) return;
          attempt.exchanging = true;
          exchange(attempt, function(options){ return window.SLAuth.loginWithGoogle(response.credential, options); });
        }
      });
      googleSDK().renderButton(host, {theme: 'filled_black', size: 'large', type: 'standard', shape: 'pill', text: 'continue_with', logo_alignment: 'center',
        width: Math.max(240, Math.min(400, Math.floor((host.parentNode && host.parentNode.clientWidth) || 320))),
        click_listener: function(){ if (isCurrent(epoch) && !oauthAttempt) beginOAuth('google', epoch); }
      });
      retry.hidden = true; retry.disabled = false; retry.textContent = 'Retry Google sign-in';
    }).catch(function(error){
      if (!isCurrent(epoch)) return;
      retry.hidden = false; retry.disabled = false; retry.textContent = 'Retry Google sign-in';
      setMessage('error', error.message || 'Google sign-in could not load. Please retry.');
    });
  }
  function prepareApple(epoch){
    var config = window.SL_CONFIG || {}, btn = overlay.querySelector('[data-oauth="apple"]');
    if (!btn || !config.APPLE_ENABLED || !config.APPLE_CLIENT_ID) return;
    btn.disabled = true; btn.querySelector('span:last-child').textContent = 'Loading Apple…';
    loadSDK('Apple', 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js', appleSDK).then(function(){
      if (!isCurrent(epoch)) return;
      window.AppleID.auth.init({clientId: config.APPLE_CLIENT_ID, scope: 'name email', redirectURI: config.APPLE_REDIRECT_URI || window.location.origin + '/', usePopup: true});
      appleReady = true; btn.disabled = false; btn.querySelector('span:last-child').textContent = 'Continue with Apple';
    }).catch(function(error){
      if (!isCurrent(epoch)) return;
      appleReady = false; btn.disabled = false; btn.querySelector('span:last-child').textContent = 'Retry loading Apple';
      setMessage('error', error.message || 'Apple sign-in could not load. Please retry.');
    });
  }
  function beginOAuth(provider, epoch){
    if (!isCurrent(epoch) || oauthAttempt) return null;
    setMessage();
    emailSequence++;
    var attempt = {provider: provider, epoch: epoch, exchanging: false, startingToken: sessionToken()};
    oauthAttempt = attempt; overlay.querySelector('[data-oauth-cancel]').hidden = false;
    var slot = overlay.querySelector('[data-sl-oauth-slot]');
    slot.inert = true; slot.setAttribute('inert', ''); slot.setAttribute('aria-busy', 'true'); slot.style.pointerEvents = 'none';
    slot.querySelectorAll('button').forEach(function(btn){ btn.disabled = true; });
    attempt.timer = setTimeout(function(){ if (currentAttempt(attempt)) failOAuth(epoch, provider + ' sign-in took too long. Please retry or use email.'); }, 60000);
    return attempt;
  }
  function currentAttempt(attempt){ return oauthAttempt === attempt && isCurrent(attempt.epoch); }
  function failOAuth(epoch, message){
    if (!isCurrent(epoch)) return;
    resetOAuth(); prepareOAuth(); setMessage(message ? 'error' : null, message);
  }
  function exchange(attempt, request){
    Promise.resolve().then(function(){
      if (!currentAttempt(attempt) || sessionToken() !== attempt.startingToken) return null;
      return request({isCurrent: function(){ return currentAttempt(attempt) && sessionToken() === attempt.startingToken; }});
    }).then(function(user){
      if (!currentAttempt(attempt) || !user) return;
      clearTimeout(attempt.timer);
      setMessage('success', 'Welcome, ' + (user.display_name || user.username) + '!');
      attempt.timer = setTimeout(function(){ if (currentAttempt(attempt)) close(); }, 500);
    }).catch(function(error){ if (currentAttempt(attempt)) failOAuth(attempt.epoch, error.message || 'Sign-in failed. Please retry.'); });
  }
  function startApple(){
    var config = window.SL_CONFIG || {};
    if (!config.APPLE_ENABLED || !config.APPLE_CLIENT_ID || oauthAttempt) return;
    if (!appleReady) { prepareApple(oauthEpoch); return; }
    var attempt = beginOAuth('apple', oauthEpoch);
    if (!attempt) return;
    var result;
    // Preserve user activation: signIn is synchronous within this ready-button click.
    try { result = window.AppleID.auth.signIn(); } catch (error) { result = Promise.reject(error); }
    Promise.resolve(result).then(function(data){
      if (!currentAttempt(attempt) || sessionToken() !== attempt.startingToken) return;
      if (!data || !data.authorization || !data.authorization.id_token) throw new Error('Apple did not return an ID token.');
      attempt.exchanging = true;
      exchange(attempt, function(options){ return window.SLAuth.loginWithApple({id_token: data.authorization.id_token, user: data.user || undefined}, options); });
    }).catch(function(error){
      if (!currentAttempt(attempt)) return;
      var message = error && (error.message || error.error) || 'Apple sign-in failed.';
      if (/popup_closed|user_cancel|user_trigger|cancel/i.test(message)) message = '';
      else if (/invalid_client/i.test(message)) message = 'Apple sign-in is unavailable because its provider configuration needs updating. Please use Google or email.';
      failOAuth(attempt.epoch, message);
    });
  }

  // After an email signup the account exists and the person is signed in.
  // Replace the filled-in form with a clear "you're in" moment and next steps
  // (top apps never leave a finished form on screen).
  function safeNext(){
    try {
      var next = new URLSearchParams(window.location.search).get('next') || '';
      if (/^\/(?!\/)[^\s\\\x00-\x1f]*$/.test(next) && !/^\/(login|signup|reset-password|verify-email)(\.html)?([?#]|$)/i.test(next)) return next;
    } catch (e) {}
    return '';
  }
  function showWelcome(user, email){
    if (!overlay) return;
    var name = (user && (user.display_name || user.username)) || '';
    var first = String(name).trim().split(/\s+/)[0] || '';
    var title = overlay.querySelector('[data-sl-title]');
    var sub = overlay.querySelector('[data-sl-sub]');
    if (title) title.textContent = first ? 'You’re in, ' + first + '!' : 'You’re in!';
    if (sub) sub.textContent = 'Your SceneLink account is ready.';
    var box = overlay.querySelector('[data-sl-welcome]');
    if (!box) {
      box = document.createElement('div');
      box.className = 'sl-auth-welcome';
      box.setAttribute('data-sl-welcome', '');
      var form = overlay.querySelector('#slSignupForm');
      var anchor = form && form.querySelector('[data-resend-verification]');
      if (anchor) form.insertBefore(box, anchor); else if (form) form.appendChild(box);
    }
    var onAuthPage = /^\/(login|signup)(\.html)?$/.test(window.location.pathname);
    var explore = safeNext() || (onAuthPage ? '/explore' : '');
    box.innerHTML = '<p class="sl-auth-welcome-copy">We sent a confirmation link to <strong data-sl-welcome-email></strong>. Confirm it to post, comment and message friends. You can start exploring right now.</p>' +
      '<div class="sl-auth-welcome-actions">' +
      (explore ? '<a class="sl-auth-submit sl-auth-welcome-primary" href="' + explore.replace(/"/g, '&quot;') + '">Start exploring</a>' : '<button type="button" class="sl-auth-submit sl-auth-welcome-primary" data-welcome-close>Start exploring</button>') +
      '<a class="sl-auth-welcome-secondary" href="/profile">Set up your profile</a>' +
      '</div>';
    var strong = box.querySelector('[data-sl-welcome-email]');
    if (strong) strong.textContent = email || 'your email';
    var closeBtn = box.querySelector('[data-welcome-close]');
    if (closeBtn) closeBtn.addEventListener('click', close);
    overlay.classList.add('sl-auth-welcome-mode');
  }
  function hideWelcome(){
    if (!overlay) return;
    overlay.classList.remove('sl-auth-welcome-mode');
    var box = overlay.querySelector('[data-sl-welcome]');
    if (box) box.parentNode.removeChild(box);
  }

  function hideVerificationResend(){
    if (!overlay) return;
    var button = overlay.querySelector('[data-resend-verification]');
    var note = overlay.querySelector('[data-resend-status]');
    if (button) { button.hidden = true; button.disabled = false; }
    if (note) note.textContent = '';
  }
  function showVerificationResend(user){
    var button = overlay.querySelector('[data-resend-verification]');
    var note = overlay.querySelector('[data-resend-status]');
    if (!button) return;
    button.hidden = false;
    button.disabled = false;
    if (note) note.textContent = user && (user.verification_delivery === 'failed' || user.verification_delivery === 'unavailable')
      ? 'The confirmation email could not be sent yet. Resend it when you are ready.'
      : 'Open the message from SceneLink and confirm your email. You can resend it if it does not arrive.';
  }
  function resendVerification(){
    var button = overlay.querySelector('[data-resend-verification]');
    var note = overlay.querySelector('[data-resend-status]');
    if (!button || button.disabled) return;
    var token = window.SLAuth && window.SLAuth.token ? window.SLAuth.token() : '';
    if (!token) { if (note) note.textContent = 'Sign in again to resend the confirmation email.'; return; }
    button.disabled = true;
    if (note) note.textContent = 'Requesting a verification email…';
    var base = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || '/api';
    fetch(base + '/auth/verification/request', {
      method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'same-origin',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: '{}'
    }).then(function(response){
      if (!note) return;
      if (response.status === 202) note.textContent = 'Check your inbox to confirm your email. If it is not there, look in spam.';
      else if (response.status === 429) note.textContent = 'Please wait before requesting another verification email.';
      else if (response.status === 503) note.textContent = 'Verification email is temporarily unavailable. Please try again later.';
      else note.textContent = 'The verification email could not be requested. Please try again later.';
    }).catch(function(){
      if (note) note.textContent = 'Unable to reach SceneLink. Your request was not confirmed. Please try again.';
    }).finally(function(){ button.disabled = false; });
  }
  function copyPageLink(){
    var url = location.origin + location.pathname + location.search;
    var status = overlay.querySelector('[data-copy-status]');
    var fallback = overlay.querySelector('[data-copy-fallback]');
    function showFallback(){
      if (fallback) { fallback.hidden = false; fallback.value = url; fallback.focus(); fallback.select(); }
      if (status) status.textContent = 'Select the link and paste it into Safari.';
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function(){
        if (status) status.textContent = 'Link copied. Paste it into Safari.';
      }).catch(showFallback);
    } else showFallback();
  }

  function onLogin(e){
    e.preventDefault();
    var f = e.currentTarget;
    if (f.querySelector('.sl-auth-submit').disabled) return;
    setMessage();
    var emailInput = f.elements.namedItem('email'), passwordInput = f.elements.namedItem('password');
    var email = emailInput.value.trim(), pw = passwordInput.value;
    if (!validEmail(emailInput)) return;
    if (!pw) { fieldError(passwordInput, 'Enter your password.'); return; }
    resetOAuth();
    var emailEpoch = oauthEpoch, sequence = emailSequence;
    function emailCurrent(){ return isCurrent(emailEpoch) && sequence === emailSequence; }
    var btn = f.querySelector('.sl-auth-submit');
    btn.disabled = true; btn.textContent = 'Signing in…'; f.setAttribute('aria-busy', 'true');
    var request;
    try { request = window.SLAuth.login(email, pw, {isCurrent: emailCurrent}); }
    catch (error) { request = Promise.reject(error); }
    Promise.resolve(request).then(function(user){
      if (!emailCurrent()) return;
      setMessage('success', 'Welcome back, ' + (user.display_name || user.username) + '!');
      setTimeout(function(){
        if (!emailCurrent()) return;
        close();
        // if we're on a page that should refresh after login, do so
        try {
          var url = new URL(window.location.href);
          if (url.searchParams.get('after_login')){
            url.searchParams.delete('after_login');
            window.location.href = url.toString();
          } else {
            // soft re-render via event (pages listen to sl-auth-changed)
          }
        } catch(e){}
      }, 400);
    }).catch(function(err){
      if (!emailCurrent() || err.code === 'AUTH_SUPERSEDED') return;
      setMessage('error', err.message || 'Sign in failed. Check your email and password.');
    }).finally(function(){
      if (!emailCurrent()) return;
      prepareOAuth();
      btn.disabled = false; btn.textContent = 'Sign in'; f.removeAttribute('aria-busy');
    });
  }

  function onSignup(e){
    e.preventDefault();
    var f = e.currentTarget;
    if (f.querySelector('.sl-auth-submit').disabled) return;
    setMessage();
    var payload = {
      display_name: f.elements.namedItem('display_name').value.trim(),
      username:     f.elements.namedItem('username').value.trim().toLowerCase(),
      email:        f.elements.namedItem('email').value.trim(),
      password:     f.elements.namedItem('password').value
    };
    if (!payload.display_name) { fieldError(f.elements.namedItem('display_name'), 'Enter the name you want friends to see.'); return; }
    if (!/^[a-z0-9_]{3,24}$/.test(payload.username)){
      fieldError(f.elements.namedItem('username'), 'Use 3–24 letters, numbers, or underscores for your username.'); return;
    }
    if (!validEmail(f.elements.namedItem('email'))) return;
    if (payload.password.length < 8) { fieldError(f.elements.namedItem('password'), 'Use a password with at least 8 characters.'); return; }
    if (new Blob([payload.password]).size > 72 || payload.password.indexOf('\u0000') !== -1) {
      fieldError(f.elements.namedItem('password'), 'This password is too long or contains an unsupported character. Use a shorter password.'); return;
    }
    resetOAuth();
    var emailEpoch = oauthEpoch, sequence = emailSequence;
    function emailCurrent(){ return isCurrent(emailEpoch) && sequence === emailSequence; }
    var btn = f.querySelector('.sl-auth-submit');
    btn.disabled = true; btn.textContent = 'Creating account…'; f.setAttribute('aria-busy', 'true');
    var request;
    try { request = window.SLAuth.signup(payload, {isCurrent: emailCurrent}); }
    catch (error) { request = Promise.reject(error); }
    Promise.resolve(request).then(function(user){
      if (!emailCurrent()) return;
      if (user && user.email_verified === false) {
        setMessage('success', 'Check your inbox to confirm your email.');
        showVerificationResend(user);
        showWelcome(user, payload.email);
        return;
      }
      setMessage('success', 'Welcome to SceneLink, ' + (user.display_name || user.username) + '!');
      setTimeout(function(){ if (emailCurrent()) close(); }, 500);
    }).catch(function(err){
      if (!emailCurrent() || err.code === 'AUTH_SUPERSEDED') return;
      var msg = err.message || 'Sign up failed.';
      var code = err && err.body && err.body.code;
      if (code !== 'EMAIL_TAKEN' && code !== 'USERNAME_TAKEN' && /already|exists|unique|conflict/i.test(msg)) {
        msg = 'That email or username is already taken.';
      }
      setMessage('error', msg);
    }).finally(function(){
      if (!emailCurrent()) return;
      prepareOAuth();
      btn.disabled = false; btn.textContent = 'Create account'; f.removeAttribute('aria-busy');
    });
  }

  function onForgot(e){
    e.preventDefault();
    var f = e.currentTarget;
    var btn = f.querySelector('.sl-auth-submit');
    if (btn.disabled) return;
    setMessage();
    var input = f.elements.namedItem('email');
    var email = input.value.trim();
    if (!validEmail(input)) return;
    var epoch = recoveryEpoch;
    function current(){ return epoch === recoveryEpoch && overlay.classList.contains('open'); }
    btn.disabled = true; btn.textContent = 'Sending…'; f.setAttribute('aria-busy', 'true');
    Promise.resolve().then(function(){ return window.SLAuth.forgotPassword(email); }).then(function(result){
      if (!result || result.ok !== true) throw new Error('Reset request not confirmed');
      if (current()) setMessage('success', 'If an account exists for that email, a password reset link has been requested. Check your inbox and spam folder.');
    }).catch(function(err){
      if (!current()) return;
      setMessage('error', err && err.status === 429
        ? 'Too many reset requests. Please wait a few minutes, then try again.'
        : 'We could not confirm your reset request. Check your connection and try again.');
    }).finally(function(){
      if (current()) { btn.disabled = false; btn.textContent = 'Send reset link'; f.removeAttribute('aria-busy'); }
    });
  }

  // Inline mode (the /signup and /login pages): the same forms and flows, rendered inside the page
  // instead of a modal. No background isolation, scroll lock, focus trap or close button.
  var inline = false;
  function mountInline(slot, tab){
    build();
    inline = true;
    overlay.classList.add('is-inline', 'open');
    // The modal has tabs; the full-page form also gets plain-language switch links.
    overlay.querySelectorAll('.sl-auth-switch').forEach(function(el){ el.hidden = false; });
    overlay.removeAttribute('aria-modal');
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Account access');
    overlay.removeAttribute('tabindex');
    slot.innerHTML = '';
    slot.appendChild(overlay);
    setMessage();
    hideWelcome();
    switchTab(tab || 'login');
    restoreOAuth();
  }
  function open(tab, returnFocus){
    if (inline) { setMessage(); switchTab(tab || 'login'); focusAuthControl(false); return; }
    window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
    build();
    if (!overlay.classList.contains('open')) {
      previousFocus = returnFocus || document.activeElement;
      previousOverflow = document.body.style.overflow;
    }
    setMessage();
    hideWelcome();
    switchTab(tab || 'login');
    overlay.classList.add('open');
    isolateBackground();
    overlay.focus();
    restoreOAuth();
    if ((tab || 'login') !== 'forgot') prepareOAuth();
    document.body.style.overflow = 'hidden';
    // The overlay is now visible. Focus before returning, so a delayed callback
    // cannot steal the person's next click or send typing into the wrong field.
    focusAuthControl(false);
  }

  function close(){
    if (!overlay || !overlay.classList.contains('open')) return;
    if (inline) { resetOAuth(); setMessage(); return; }
    resetRecovery();
    resetOAuth();
    hideVerificationResend();
    hideWelcome();
    overlay.classList.remove('open');
    restoreBackground();
    overlay.querySelectorAll('[name="password"]').forEach(function(input){ input.value = ''; input.type = 'password'; });
    overlay.querySelectorAll('[data-password-toggle]').forEach(function(button){ button.textContent = 'Show'; button.setAttribute('aria-label', 'Show password'); button.setAttribute('aria-pressed', 'false'); });
    document.body.style.overflow = previousOverflow || '';
    if (previousFocus && previousFocus.isConnected && !previousFocus.disabled) previousFocus.focus();
    setMessage();
  }

  // --- Lightweight global click router for [data-sl-auth-action] ---
  document.addEventListener('click', function(e){
    var t = e.target.closest('[data-sl-auth-action]');
    if (!t) return;
    var act = t.getAttribute('data-sl-auth-action');
    if (act === 'login' || act === 'signin')   { e.preventDefault(); open('login'); }
    else if (act === 'signup' || act === 'register'){ e.preventDefault(); open('signup'); }
    else if (act === 'logout'){ e.preventDefault(); window.SLAuth.logout(); }
  });

  // Also handle legacy `.sl-auth-trigger` elements for back-compat
  document.addEventListener('click', function(e){
    var t = e.target.closest('.sl-auth-trigger, [data-auth-open], [data-login-trigger]');
    if (t && !t.hasAttribute('data-sl-auth-action')) {
      e.preventDefault();
      open('login');
    }
  });

  window.SLAuthUI = { __ui: true, open: open, close: close, mountInline: mountInline, isInline: function(){ return inline; } };
  console.log('[SLAuthUI] ready');
})();

/* === js/sl-auth.js === */
/* =========================================================================
   sl-auth.js — Compat shim for legacy code that loads this file.
   Actual auth is handled by sl-auth-core.js + sl-auth-ui.js.
   This file performs:
     1. Self-healing auth-aware UI (header buttons, hello messages)
     2. Back-compat for legacy helpers
   ========================================================================= */
(function(){
  'use strict';

  function $all(sel, root){ return Array.prototype.slice.call((root||document).querySelectorAll(sel)); }

  function applyAuthUI(){
    if (!window.SLAuth) return;
    var authed = window.SLAuth.isAuthed();
    var user = window.SLAuth.user();

    // Elements visible only when authed
    $all('[data-sl-show-if="authed"]').forEach(function(el){
      el.style.display = authed ? '' : 'none';
    });
    // Elements visible only when logged out
    $all('[data-sl-show-if="guest"]').forEach(function(el){
      el.style.display = authed ? 'none' : '';
    });

    // Display name slots
    $all('[data-sl-user="display_name"]').forEach(function(el){
      el.textContent = (user && (user.display_name || user.username)) || '';
    });
    $all('[data-sl-user="username"]').forEach(function(el){
      el.textContent = (user && user.username) ? '@' + user.username : '';
    });
    $all('[data-sl-user="avatar"]').forEach(function(el){
      if (user && user.avatar_url) {
        el.setAttribute('src', user.avatar_url);
        el.style.display = '';
      }
    });

    // Legacy header buttons
    $all('.sl-auth-trigger, [data-auth-open]').forEach(function(el){
      el.style.display = authed ? 'none' : '';
    });
    $all('.sl-logged-in-only, [data-logged-in-only]').forEach(function(el){
      el.style.display = authed ? '' : 'none';
    });
  }

  function onReady(fn){
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  onReady(function(){
    applyAuthUI();
    window.addEventListener('sl-auth-changed', applyAuthUI);
    // re-apply periodically for a few seconds (self-healing for async-rendered headers)
    var count = 0, iv = setInterval(function(){
      applyAuthUI();
      if (++count >= 8) clearInterval(iv);
    }, 500);
  });
})();

/* === js/sl-auth-gate.js === */
/* =========================================================================
   sl-auth-gate.js — Compat shim.
   Real gating logic lives in sl-page-guard.js.
   Exports SLAuthGate alias so older code keeps working.
   ========================================================================= */
(function(){
  'use strict';
  function isAuthed(){ return !!(window.SLAuth && window.SLAuth.isAuthed()); }
  window.SLAuthGate = {
    isAuthenticated: isAuthed,
    isAuthed: isAuthed,
    require: function(label, onAuthed){
      if (isAuthed()) { if (typeof onAuthed === 'function') onAuthed(); return true; }
      if (window.SLAuthUI) window.SLAuthUI.open('login');
      return false;
    }
  };
})();

/* === js/sl-nav-gate.js === */
/* =========================================================================
   sl-nav-gate.js — v2
   Universal nav gating + logged-in user dropdown across ALL pages.
   - Hides Messages link(s) when logged out
   - Hides Login/Signup trigger(s) when logged in
   - Injects user dropdown when logged in
   - Works with ALL header variants in this codebase:
     * .header-enhanced / .nav-enhanced / .nav-right      (home, tonight, events, social, messages, profile, my-lists, plan-with-friends)
     * .sl-explore-header / .sl-header-nav               (explore, nightlife)
     * Any header with .sl-auth-trigger button
   - Re-applies on auth events and mutations.
   ========================================================================= */
(function () {
  if (window.__SLNavGate) return;
  window.__SLNavGate = true;

  var AUTH_LINKS = [
    'a[href="messages.html"]',
    'a[href="/messages"]',
    'a[href="messages"]',
    'a[data-page="messages"]'
  ];

  var LOGIN_TRIGGERS = [
    '.sl-auth-trigger',
    '.sl-login-btn',
    '#sl-login-btn',
    '[data-sl-login-btn]',
    '.login-signup-btn',
    'button.login-btn',
    '.btn-header-primary.sl-auth-trigger',
    '.sl-header-auth-btn'
  ];

  var DROPDOWN_ANCHORS = [
    '.sl-phase8-actions',
    '.sl-explore-header',
    '.nav-right',
    '.sl-header-cta',
    '.header-cta',
    '.user-menu'
  ];

  function isLoggedIn() {
    try {
      if (window.SLAuth && typeof SLAuth.isAuthed === 'function') return !!SLAuth.isAuthed();
      if (window.SLAuth && typeof SLAuth.isLoggedIn === 'function') return !!SLAuth.isLoggedIn();
      return !!(localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token'));
    } catch (_) { return false; }
  }

  function getUser() {
    try {
      if (window.SLAuth && typeof SLAuth.user === 'function') {
        var live = SLAuth.user();
        if (live) return live;
      }
      if (window.SLAuth && typeof SLAuth.getUser === 'function' && SLAuth.getUser !== (window.SLAuth.user)) {
        var alias = SLAuth.getUser();
        if (alias) return alias;
      }
      var cache = localStorage.getItem('sl_user_cache');
      if (cache) { var parsed = JSON.parse(cache); if (parsed && (parsed.user || parsed.id)) return parsed.user || parsed; }
      var raw = localStorage.getItem('sl_user');
      if (raw) { var p = JSON.parse(raw); return p.user || p; }
    } catch (_) {}
    return null;
  }

  function displayNameFor(u) {
    return u.display_name || u.displayName || u.username || (u.email ? u.email.split('@')[0] : 'Account');
  }
  function avatarFor(u) {
    return u.avatar_url || u.avatarUrl ||
      window.SL_AVATAR.local(displayNameFor(u));
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c];
    });
  }

  function applyGate() {
    var loggedIn = isLoggedIn();
    var user = getUser();

    AUTH_LINKS.forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (a) {
        if (a.closest('#sl-user-dropdown')) return;
        var wrap = a.closest('li') || a;
        wrap.style.display = loggedIn ? '' : 'none';
      });
    });

    if (document.body && document.body.classList) document.body.classList.toggle('sl-signed-in', loggedIn);
    var loginSelector = LOGIN_TRIGGERS.join(',');
    document.querySelectorAll(loginSelector).forEach(function (btn) {
      if (btn.closest('#sl-user-dropdown')) return;
      var inHeader = btn.closest('header, .header-enhanced, .sl-explore-header, .nav-right, .sl-header-auth-btn-wrap, .sl-phase8-actions');
      if (!inHeader) return;
      if (loggedIn) {
        btn.hidden = true;
        btn.setAttribute('aria-hidden', 'true');
        btn.style.setProperty('display', 'none', 'important');
      } else {
        btn.hidden = false;
        btn.removeAttribute('aria-hidden');
        btn.style.removeProperty('display');
      }
    });

    var existing = document.getElementById('sl-user-dropdown');
    // The shared site header (sl-header.js) owns the account menu on every page that has it.
    if (document.querySelector && document.querySelector('#slHeader')) {
      if (existing && existing.remove) existing.remove();
      return;
    }
    if (loggedIn && user) {
      if (!existing) {
        injectDropdown(user);
      } else {
        var nm = existing.querySelector('.sl-ud-name');
        var nextName = displayNameFor(user);
        if (nm && nm.textContent !== nextName) nm.textContent = nextName;
        var av = existing.querySelector('.sl-ud-avatar');
        var nextAvatar = avatarFor(user);
        if (av && av.getAttribute('src') !== nextAvatar) av.setAttribute('src', nextAvatar);
        var adminLink = existing.querySelector('[data-sl-admin-link]');
        if (user.role === 'admin' && !adminLink) {
          existing.remove();
          injectDropdown(user);
        }
      }
    } else if (existing) {
      existing.remove();
    }
  }

  function injectDropdown(user) {
    var anchor = null;
    for (var i = 0; i < DROPDOWN_ANCHORS.length; i++) {
      var cand = document.querySelector(DROPDOWN_ANCHORS[i]);
      if (cand) { anchor = cand; break; }
    }
    if (!anchor) {
      var trig = document.querySelector(LOGIN_TRIGGERS.join(','));
      if (trig) anchor = trig.parentNode;
    }
    if (!anchor) anchor = document.querySelector('header, .sl-explore-header') || document.body;

    var avatar = avatarFor(user);
    var name = displayNameFor(user);
    var isAdmin = user.role === 'admin';

    var wrap = document.createElement('div');
    wrap.id = 'sl-user-dropdown';
    wrap.innerHTML = [
      '<style>',
      '#sl-user-dropdown{position:relative;display:inline-block;margin-left:10px;z-index:99999;}',
      '#sl-user-dropdown .sl-ud-trigger{display:inline-flex;align-items:center;gap:8px;padding:6px 14px 6px 6px;background:rgba(255,255,255,0.06);',
      'border:1px solid rgba(212,175,55,0.4);border-radius:999px;cursor:pointer;color:#fff;font:600 14px/1 "Inter",system-ui,-apple-system,sans-serif;transition:background .15s, border-color .15s;}',
      '#sl-user-dropdown .sl-ud-trigger:hover{background:rgba(212,175,55,0.15);border-color:#d4af37;}',
      '#sl-user-dropdown .sl-ud-avatar{width:30px;height:30px;border-radius:50%;object-fit:cover;background:#222;flex:0 0 auto;}',
      '#sl-user-dropdown .sl-ud-name{max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#sl-user-dropdown .sl-ud-caret{margin-left:4px;opacity:.65;font-size:10px;}',
      '#sl-user-dropdown .sl-ud-menu{position:absolute;right:0;top:calc(100% + 8px);min-width:220px;background:#121212;',
      'border:1px solid rgba(212,175,55,0.4);border-radius:12px;padding:8px 0;box-shadow:0 12px 36px rgba(0,0,0,0.7);display:none;overflow:hidden;}',
      '#sl-user-dropdown.open .sl-ud-menu{display:block;animation:slud-in .12s ease-out;}',
      '@keyframes slud-in{from{opacity:0;transform:translateY(-4px);}to{opacity:1;transform:translateY(0);}}',
      '#sl-user-dropdown .sl-ud-menu a{display:flex;align-items:center;gap:10px;padding:10px 18px;color:#eaeaea;text-decoration:none;font:500 14px/1.2 "Inter",system-ui,sans-serif;transition:background .12s, color .12s;}',
      '#sl-user-dropdown .sl-ud-menu a:hover{background:rgba(212,175,55,0.12);color:#d4af37;}',
      '#sl-user-dropdown .sl-ud-menu a i{width:16px;text-align:center;color:#d4af37;opacity:.85;}',
      '#sl-user-dropdown .sl-ud-menu hr{border:0;border-top:1px solid rgba(255,255,255,0.08);margin:6px 0;}',
      '#sl-user-dropdown .sl-ud-role{display:inline-block;padding:2px 7px;font-size:10px;letter-spacing:.06em;text-transform:uppercase;background:#d4af37;color:#111;border-radius:4px;margin-left:6px;font-weight:800;}',
      '@media (max-width:860px){#sl-user-dropdown{margin-left:0;flex:0 0 auto;}#sl-user-dropdown .sl-ud-trigger{width:40px;height:40px;min-width:40px;min-height:40px;padding:2px;gap:0;border-radius:50%;justify-content:center;}#sl-user-dropdown .sl-ud-name,#sl-user-dropdown .sl-ud-caret,#sl-user-dropdown .sl-ud-role{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;}#sl-user-dropdown .sl-ud-avatar{width:36px;height:36px;}}',
      '#sl-user-dropdown .sl-ud-badge{display:inline-block;min-width:18px;height:18px;padding:0 6px;font-size:11px;font-weight:700;line-height:18px;text-align:center;background:#e11d48;color:#fff;border-radius:9px;margin-left:auto;}',
      '#sl-user-dropdown .sl-ud-badge[hidden]{display:none;}',
      '#sl-user-dropdown .sl-ud-trigger-badge{position:absolute;top:2px;right:-2px;min-width:16px;height:16px;padding:0 4px;font-size:10px;font-weight:700;line-height:16px;text-align:center;background:#e11d48;color:#fff;border-radius:8px;border:2px solid #0a0a0a;}',
      '#sl-user-dropdown .sl-ud-trigger-badge[hidden]{display:none;}',
      '@media (max-width:720px){#sl-user-dropdown .sl-ud-name{max-width:80px;}#sl-user-dropdown .sl-ud-menu{min-width:200px;right:-10px;}}',
      '</style>',
      '<button class="sl-ud-trigger" type="button" aria-haspopup="true" aria-expanded="false" style="position:relative;">',
        '<img class="sl-ud-avatar" src="' + escapeHtml(avatar) + '" alt="">',
        '<span class="sl-ud-name">' + escapeHtml(name) + '</span>',
        (isAdmin ? '<span class="sl-ud-role">Admin</span>' : ''),
        '<span class="sl-ud-caret">&#9662;</span>',
        '<span class="sl-ud-trigger-badge" data-sl-unread-trigger hidden>0</span>',
      '</button>',
      '<div class="sl-ud-menu" role="menu">',
        '<a href="profile.html" role="menuitem"><i class="fas fa-user"></i> Profile</a>',
        '<a href="messages.html" role="menuitem" data-sl-messages-link><i class="fas fa-envelope"></i> Messages <span class="sl-ud-badge" data-sl-unread-badge hidden>0</span></a>',
        '<a href="my-lists.html" role="menuitem"><i class="fas fa-list-check"></i> My Lists</a>',
        '<a href="plan-with-friends.html" role="menuitem"><i class="fas fa-users"></i> My Plans</a>',
        '<a href="profile.html#saved" role="menuitem"><i class="fas fa-bookmark"></i> Saved Venues</a>',
        '<a href="profile.html#friends" role="menuitem"><i class="fas fa-user-friends"></i> Friends</a>',
        '<a href="social-feed.html" role="menuitem"><i class="fas fa-stream"></i> Social Feed</a>',
        (isAdmin ? '<hr><a href="admin.html" data-sl-admin-link role="menuitem"><i class="fas fa-shield-alt"></i> Admin Portal</a>' : ''),
        '<hr>',
        '<a href="#" data-sl-logout role="menuitem"><i class="fas fa-sign-out-alt"></i> Log out</a>',
      '</div>'
    ].join('');

    if (anchor.classList && (anchor.classList.contains('nav-right') || anchor.classList.contains('sl-header-cta') || anchor.classList.contains('sl-phase8-actions') || anchor.classList.contains('sl-explore-header'))) {
      anchor.appendChild(wrap);
    } else {
      if (anchor.parentNode && anchor.parentNode.insertBefore) {
        anchor.parentNode.insertBefore(wrap, anchor.nextSibling);
      } else {
        anchor.appendChild(wrap);
      }
    }

    var trigger = wrap.querySelector('.sl-ud-trigger');
    trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      var isOpen = wrap.classList.toggle('open');
      trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) {
      if (!wrap.contains(e.target)) {
        wrap.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        wrap.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
      }
    });

    wrap.querySelector('[data-sl-logout]').addEventListener('click', function (e) {
      e.preventDefault();
      var done = function () {
        try { window.dispatchEvent(new CustomEvent('sl:logout')); } catch (_) {}
        location.href = 'index.html';
      };
      if (window.SLAuth && typeof SLAuth.logout === 'function') {
        Promise.resolve(SLAuth.logout()).finally(done);
      } else {
        localStorage.removeItem('sl_auth_token');
        localStorage.removeItem('sl_jwt_token');
        localStorage.removeItem('sl_user');
        done();
      }
    });
  }

  // Mutation callbacks must yield and must never rewrite their own unchanged text.
  var gateTimer = null;
  function scheduleGate() {
    if (gateTimer !== null) return;
    gateTimer = setTimeout(function () { gateTimer = null; applyGate(); }, 0);
  }

  function init() {
    applyGate();
    window.addEventListener('sl:auth-changed', scheduleGate);
    window.addEventListener('sl-auth-changed', scheduleGate);
    window.addEventListener('sl-auth-ready', scheduleGate);
    window.addEventListener('sl:login-success', applyGate);
    window.addEventListener('sl:logout', applyGate);
    window.addEventListener('storage', function (e) {
      if (!e.key || /sl_(auth_token|jwt_token|user)/.test(e.key)) applyGate();
    });
    window.addEventListener('pageshow', applyGate);
    try {
      var mo = new MutationObserver(function (records) {
        // Ignore our own dropdown text/markup updates. Auth events handle user changes.
        var externalChange = records.some(function (record) {
          var target = record.target;
          if (target && target.nodeType !== 1) target = target.parentElement;
          return !target || !target.closest || !target.closest('#sl-user-dropdown');
        });
        if (externalChange) scheduleGate();
      });
      mo.observe(document.body, { childList: true, subtree: true });
      setTimeout(function () { mo.disconnect(); }, 30000);
    } catch (_) {}
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      applyGate();
      if (tries > 20) clearInterval(iv);
    }, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/* === js/sl-page-guard.js === */
/* =========================================================================
   SL PAGE GUARD — Protects pages and actions.
   
   Usage on an HTML page that requires auth:
     <body data-sl-page="requires-auth" data-sl-page-label="Messages">
   
   Usage on elements that require auth for an action:
     <button data-sl-requires-auth data-sl-action-label="Save venue">Save</button>
   
   Depends on: SLAuth (sl-auth-core.js), SLAuthUI (sl-auth-ui.js).
   ========================================================================= */
(function(){
  'use strict';

  function whenReady(fn){
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else { fn(); }
  }

  function showGate(label){
    if (document.getElementById('sl-gate-overlay-el')) return;
    var title = String(label || 'Sign in required').replace(/[&<>"']/g, function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});
    var overlay = document.createElement('div');
    overlay.id = 'sl-gate-overlay-el';
    overlay.className = 'sl-gate-overlay';
    overlay.innerHTML = [
      '<div class="sl-gate-card">',
      '  <div class="sl-gate-icon">🔒</div>',
      '  <h2 class="sl-gate-title">' + title + '</h2>',
      '  <p class="sl-gate-msg">Create a free account or sign in to continue.</p>',
      '  <div class="sl-gate-btns">',
      '    <button type="button" class="sl-gate-btn sl-gate-btn-primary" data-sl-gate="login">Sign in</button>',
      '    <button type="button" class="sl-gate-btn sl-gate-btn-secondary" data-sl-gate="signup">Create account</button>',
      '  </div>',
      // Phase 8E: never trap a logged-out user — always offer a way back to a public page.
      '  <a href="/" class="sl-gate-back" data-sl-gate="home" style="display:inline-block;margin-top:16px;color:#9ca0b4;font-size:13px;text-decoration:none;font-weight:600;">← Back to Explore Boston</a>',
      '</div>'
    ].join('');
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    overlay.addEventListener('click', function(e){
      var b = e.target.closest('[data-sl-gate]');
      if (!b) return;
      var which = b.getAttribute('data-sl-gate');
      if (which === 'home') { return; } // let the <a href="/"> navigate normally
      e.preventDefault();
      if (window.SLAuthUI && window.SLAuthUI.open) window.SLAuthUI.open(which);
    });
    // Phase 8E: Escape closes the gate and returns home so users are never stuck.
    var escHandler = function(ev){
      if (ev.key === 'Escape' && document.getElementById('sl-gate-overlay-el') && !document.querySelector('.sl-auth-overlay.open')) {
        try { document.removeEventListener('keydown', escHandler, true); } catch(_){}
        window.location.href = '/';
      }
    };
    overlay._slEscHandler = escHandler;
    document.addEventListener('keydown', escHandler, true);
  }

  function hideGate(){
    var g = document.getElementById('sl-gate-overlay-el');
    if (g) {
      if (g._slEscHandler) { try { document.removeEventListener('keydown', g._slEscHandler, true); } catch(_){} }
      g.remove(); document.body.style.overflow = '';
    }
  }

  function enforcePage(){
    var body = document.body;
    if (!body) return;
    var mode = body.getAttribute('data-sl-page');
    if (!window.SLAuth) return;
    // Phase 5D-B: stamp body with sl-authed class so per-page CSS can
    // gate visibility of protected UI (e.g., messages.html main).
    if (window.SLAuth.isAuthed()) {
      body.classList.add('sl-authed');
      body.classList.remove('sl-loggedout');
    } else {
      body.classList.add('sl-loggedout');
      body.classList.remove('sl-authed');
    }
    if (mode !== 'requires-auth') return;
    var label = body.getAttribute('data-sl-page-label') || 'This page requires sign in';
    if (!window.SLAuth.isAuthed()) {
      showGate(label);
    }
  }

  function wireActionGuards(){
    document.addEventListener('click', function(e){
      // Guard the explicit actionable control, never BODY, a page wrapper, nav or modal dismissal.
      if (e.target.closest('[role=dialog], .sl-auth-modal, #sl-gate-overlay-el, header, nav')) return;
      var t = e.target.closest('button[data-sl-requires-auth], a[data-sl-requires-auth], input[data-sl-requires-auth]');
      if (!t || t === document.body) return;
      if (!window.SLAuth || !window.SLAuth.isAuthed()) {
        e.preventDefault();
        e.stopPropagation();
        var label = t.getAttribute('data-sl-action-label') || 'Sign in required';
        if (window.SLAuthUI && window.SLAuthUI.open) {
          window.SLAuthUI.open('login');
        }
        return false;
      }
    }, true);
  }

  whenReady(function(){
    enforcePage();
    wireActionGuards();

    window.addEventListener('sl-auth-changed', function(e){
      var authed = e.detail && e.detail.authed;
      if (authed) {
        hideGate();
        enforcePage();
      } else {
        // page guard: re-lock if this page requires auth
        enforcePage();
      }
    });
  });

  window.SLPageGuard = { showGate: showGate, hideGate: hideGate };
})();

/* === js/sl-universal-guards.js === */
/* =========================================================================
   sl-universal-guards.js
   Wraps SLApi methods so any protected API call from logged-out users
   triggers the universal login modal instead of silently 401-ing.
   Also gates common button patterns: .save-btn, .sl-save-btn,
   [data-action="save"], [data-action="plan-add"], .create-plan-btn, etc.
   ========================================================================= */
(function(){
  'use strict';

  function openLogin(label){
    if (window.SLAuthUI && window.SLAuthUI.open) {
      window.SLAuthUI.open('login');
      return true;
    }
    return false;
  }

  function wrapApi(){
    if (!window.SLApi) return;
    if (window.SLApi.__guardsInstalled) return;
    window.SLApi.__guardsInstalled = true;

    // Methods that should not run if logged out
    var PROTECTED = [
      'toggleFavorite','createPost','likePost','unlikePost','commentOnPost',
      'sendFriendRequest','acceptFriendRequest','removeFriend',
      'sendMessage','markRead',
      'createPlan','updatePlan','deletePlan','inviteToPlan','respondToInvite',
      'createReview','updateReview','deleteReview',
      'checkIn','uncheckIn',
      'deleteAccount','reportContent','registerPushToken','unregisterPushToken'
    ];

    PROTECTED.forEach(function(fn){
      var original = window.SLApi[fn];
      if (typeof original !== 'function') return;
      window.SLApi[fn] = function(){
        if (!window.SLApi.isLoggedIn()) {
          openLogin();
          return Promise.reject(new Error('Not authenticated'));
        }
        return original.apply(window.SLApi, arguments);
      };
    });
    console.log('[SLGuards] wrapped ' + PROTECTED.length + ' API methods');
  }

  // Global click delegate: intercept common "save/plan/follow/like" selectors
  function installClickInterceptor(){
    var PROTECTED_SELECTORS = [
      '.sl-save-btn',
      '[data-action="save"]',
      '[data-action="plan-add"]',
      '[data-action="plan-create"]',
      '[data-action="follow"]',
      '[data-action="like"]',
      '[data-action="comment"]',
      '[data-action="review"]',
      '[data-action="check-in"]',
      '[data-action="message"]',
      '.sl-create-plan-btn',
      '.sl-invite-friend-btn'
    ].join(',');

    document.addEventListener('click', function(e){
      var btn = e.target.closest(PROTECTED_SELECTORS);
      if (!btn) return;
      if (window.SLApi && window.SLApi.isLoggedIn()) return; // authorized → pass through
      e.preventDefault();
      e.stopPropagation();
      openLogin();
    }, true); // capture phase so we run before other handlers
  }

  function boot(){
    wrapApi();
    installClickInterceptor();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else { boot(); }

  // Also wrap later in case SLApi is re-created or delayed
  setTimeout(wrapApi, 500);
  setTimeout(wrapApi, 1500);
})();

/* === js/sl-nav-controller.js === */
/**
 * SL-NAV-CONTROLLER — single authoritative mobile nav controller.
 * Phase 5D-E. Loaded ONCE per page, replaces 7+ legacy duplicate handlers.
 *
 * Supports BOTH header structures used across the SceneLink site:
 *  A) .header-enhanced > .nav-enhanced > .nav-center  +  #mobileMenuBtn
 *     (home, business, profile, social-feed, events, tonight, messages, lists, plans, etc.)
 *  B) .sl-explore-header.sl-unified-nav > .sl-header-nav  (no hamburger present)
 *     (explore.html, nightlife.html)
 *     -> we INJECT a hamburger and treat the nav like a mobile drawer.
 *
 * Single source of truth class:
 *    body.menu-open                   = drawer open
 *    .mobile-menu-btn.is-open         = animated hamburger to X
 *
 * Re-entrant safe.
 */
(function(){
  'use strict';
  if (window.__SL_NAV_CONTROLLER__) return;
  window.__SL_NAV_CONTROLLER__ = true;

  function ready(fn){
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, {once:true});
    else fn();
  }
  function $(s, root){ return (root||document).querySelector(s); }

  function open(){
    window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
    document.body.classList.add('menu-open');
    var first = document.querySelector('#primary-mobile-menu a[href]');
    if (first) first.focus();
    var btn = $('.mobile-menu-btn'); if (btn){ btn.classList.add('is-open'); btn.setAttribute('aria-expanded','true'); }
  }
  function close(){
    var wasOpen = document.body.classList.contains('menu-open');
    document.body.classList.remove('menu-open');
    var btn = $('.mobile-menu-btn'); if (btn){ btn.classList.remove('is-open'); btn.setAttribute('aria-expanded','false'); if (wasOpen) btn.focus(); }
  }
  function toggle(){
    if (document.body.classList.contains('menu-open')) close(); else open();
  }

  function setActiveLink(){
    var path = (location.pathname || '/').toLowerCase();
    var file = path.substring(path.lastIndexOf('/')+1) || 'index.html';
    var links = document.querySelectorAll('.nav-center .nav-link[href], .sl-header-nav .sl-header-nav-link[href]');
    links.forEach(function(a){
      a.classList.remove('active');
      var href = (a.getAttribute('href')||'').toLowerCase();
      if (!href || href === '#') return;
      var hf = href.split('?')[0].split('#')[0];
      hf = hf.substring(hf.lastIndexOf('/')+1);
      if (hf === file) a.classList.add('active');
      if ((file==='' || file==='index.html') && hf==='index.html') a.classList.add('active');
    });
  }

  function ensureHamburger(parent){
    // For pages without a hamburger, inject one. parent is the header element.
    var existing = parent.querySelector('.mobile-menu-btn, #mobileMenuBtn');
    if (existing) return existing;
    var btn = document.createElement('button');
    btn.className = 'mobile-menu-btn sl-injected-hamburger';
    btn.id = 'mobileMenuBtn';
    btn.type = 'button';
    btn.setAttribute('aria-label','Toggle menu');
    btn.innerHTML = '<span></span><span></span><span></span>';
    parent.appendChild(btn);
    return btn;
  }

  function init(){
    // Try header A (canonical)
    var headerA = $('#mainHeader') || $('.header-enhanced');
    var navA = headerA && headerA.querySelector('.nav-center');
    var btnA = $('#mobileMenuBtn');

    // Try header B (explore/nightlife legacy)
    var headerB = $('.sl-explore-header, .sl-unified-nav');
    var navB = headerB && headerB.querySelector('.sl-header-nav');

    var header, nav, btn;
    if (headerA && navA){
      header = headerA; nav = navA; btn = btnA || ensureHamburger(headerA);
    } else if (headerB && navB){
      header = headerB; nav = navB; btn = ensureHamburger(headerB);
      // Mark the nav so the CSS rules can target it as a drawer
      nav.classList.add('sl-mobile-drawer');
    } else {
      // No supported header on this page (404, offline) — bail.
      return;
    }

    btn.setAttribute('aria-controls','primary-mobile-menu');
    btn.setAttribute('aria-expanded','false');
    if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label','Toggle menu');
    nav.setAttribute('id','primary-mobile-menu');
    nav.setAttribute('role','navigation');

    btn.addEventListener('click', function(e){
      e.preventDefault(); e.stopPropagation();
      toggle();
    });

    document.addEventListener('click', function(e){
      if (!document.body.classList.contains('menu-open')) return;
      if (header.contains(e.target)) return;
      if (e.target.closest && e.target.closest('.sl-auth-modal,.sl-concierge,.sl-modal,[data-keep-menu]')) return;
      close();
    });

    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && document.body.classList.contains('menu-open')) close();
    });

    nav.addEventListener('click', function(e){
      var a = e.target.closest && e.target.closest('a');
      if (a) close();
    });

    var rT;
    window.addEventListener('resize', function(){
      clearTimeout(rT);
      rT = setTimeout(function(){
        if (window.innerWidth > 900 && document.body.classList.contains('menu-open')) close();
      }, 120);
    });

    var scrollT;
    window.addEventListener('scroll', function(){
      if (scrollT) return;
      scrollT = requestAnimationFrame(function(){
        scrollT = null;
        if (window.scrollY > 12) header.classList.add('scrolled'); else header.classList.remove('scrolled');
      });
    }, {passive:true});

    setActiveLink();
  }

  ready(init);
  // Re-run if header is injected late (some pages inject it via JS)
  setTimeout(function(){
    if (!document.querySelector('.mobile-menu-btn')) {
      window.__SL_NAV_CONTROLLER__ = false;
      window.__SL_NAV_CONTROLLER__ = true;
      init();
    }
  }, 800);
})();

/* === js/sl-venue-corrections.js === */
/* Venue fields now come from the canonical backend. Never overwrite identities,
   addresses or coordinates by name, and never wrap fetch to fabricate fields. */
(function () { 'use strict';
  window.SLVenueCorrections = {apply:v => v, applyToPayload:data => data};
})();

/* === js/sl-user-state.js === */
/**
 * SceneLink — Unified User State
 *
 * SINGLE source of truth for: favorites, lists, plans (itinerary), check-ins.
 *
 * Account API responses hydrate tab-only memory. Browser-only legacy data is never
 * silently imported into another account or used as proof that a save succeeded.
 * Exposes window.SLState and emits sl-state-change for legacy renderers.
 */
(function () {
  'use strict';

  var KEYS = {
    favorites:  'sl_favorites_v3',     // Array of venue objects
    lists:      'sl_lists_v3',         // Array of list objects {id, name, description, venues[]}
    plan:       'sl_active_plan_v3',   // Current itinerary {id, name, date, venues[]}
    checkins:   'sl_checkins_v3',      // Array of {venueId, when}
    lastSync:   'sl_state_last_sync'
  };

  // Account-scoped tab memory only. Existing browser-only keys are left untouched
  // and are never silently imported into a signed-in account.
  var memory={}, memorySession=currentSession(), hydrationSerial=0;
  function currentSession(){try{return localStorage.getItem('sl_jwt_token')||'';}catch(_){return '';}}
  function isAccountKey(k){return Object.keys(KEYS).some(function(name){return KEYS[name]===k;});}

  // Legacy keys to migrate from (in priority order — first found wins)
  var LEGACY_FAV_KEYS = ['sl_saved_venues', 'tp-saved-v2', 'sl_favorites'];
  var LEGACY_LISTS_KEYS = ['sl_lists', 'sl_user_lists'];
  var LEGACY_PLAN_KEYS = ['tp-plan-v2', 'sl_plan', 'sl_itinerary'];

  function safeGet(k, fallback) {
    if(isAccountKey(k))return memorySession===currentSession()&&Object.prototype.hasOwnProperty.call(memory,k)?memory[k]:fallback;
    try {
      var v = localStorage.getItem(k);
      return v ? JSON.parse(v) : fallback;
    } catch (_) { return fallback; }
  }
  function safeSet(k, v) {
    if(isAccountKey(k)){if(memorySession!==currentSession())return false;memory[k]=v;return true;}
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (_) { return false; }
  }
  function safeDel(k) { try { localStorage.removeItem(k); } catch (_) {} }

  function nowIso() { return new Date().toISOString(); }

  function venueShape(v) {
    if (!v) return null;
    return {
      id:           v.id || v.venue_id,
      slug:         v.slug || v.venue_slug || null,
      name:         v.name || v.venue_name || 'Unknown',
      type:         v.type || v.venue_type || v.category || '',
      image:        v.image || v.image_url || v.venue_image || v.img || '',
      rating:       parseFloat(v.rating || v.venue_rating || 0) || 0,
      neighborhood: v.neighborhood || v.venue_neighborhood || '',
      price:        v.price_label || v.price || v.venue_price || '',
      addedAt:      v.addedAt || v.created_at || nowIso()
    };
  }

  // ---- Migration: merge any legacy keys into new canonical keys (one-time) ----
  function migrate() {
    // Favorites
    if (!safeGet(KEYS.favorites, null)) {
      var merged = [];
      var seenIds = {};
      LEGACY_FAV_KEYS.forEach(function (k) {
        var v = safeGet(k, null);
        if (!v) return;
        var items = [];
        if (Array.isArray(v)) items = v;
        else if (typeof v === 'object') items = Object.values(v);
        items.forEach(function (item) {
          var shaped = venueShape(item);
          if (shaped && shaped.id && !seenIds[shaped.id]) {
            seenIds[shaped.id] = true;
            merged.push(shaped);
          }
        });
      });
      safeSet(KEYS.favorites, merged);
    }

    // Lists
    if (!safeGet(KEYS.lists, null)) {
      var lists = [];
      LEGACY_LISTS_KEYS.forEach(function (k) {
        var v = safeGet(k, null);
        if (!v) return;
        var items = Array.isArray(v) ? v : Object.values(v);
        items.forEach(function (l) {
          if (!l || !l.name) return;
          lists.push({
            id: l.id || ('list-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)),
            name: l.name,
            description: l.description || '',
            venues: Array.isArray(l.venues) ? l.venues.map(venueShape).filter(Boolean) : [],
            createdAt: l.createdAt || l.created_at || nowIso()
          });
        });
      });
      safeSet(KEYS.lists, lists);
    }

    // Plan (itinerary)
    if (!safeGet(KEYS.plan, null)) {
      for (var i = 0; i < LEGACY_PLAN_KEYS.length; i++) {
        var k = LEGACY_PLAN_KEYS[i];
        var v = safeGet(k, null);
        if (v) {
          var items;
          if (Array.isArray(v)) items = v.map(venueShape).filter(Boolean);
          else if (v.venues) items = v.venues.map(venueShape).filter(Boolean);
          else items = [];
          safeSet(KEYS.plan, {
            id: 'local-plan',
            name: (v && v.name) || 'My Plan Tonight',
            date: (v && v.date) || null,
            venues: items,
            createdAt: nowIso()
          });
          break;
        }
      }
      if (!safeGet(KEYS.plan, null)) {
        safeSet(KEYS.plan, { id: 'local-plan', name: 'My Plan Tonight', date: null, venues: [], createdAt: nowIso() });
      }
    }
  }

  // Legacy local data is not authoritative account state; no automatic migration.

  // ---- Emit state change events ----
  function emit(kind, detail) {
    detail = Object.assign({ kind: kind }, detail || {});
    try {
      window.dispatchEvent(new CustomEvent('sl-state-change', { detail: detail }));
      document.dispatchEvent(new CustomEvent('sl-state-change', { detail: detail }));
    } catch (_) {}
  }

  // =====================================================================
  // FAVORITES
  // =====================================================================
  var favApiInFlight = null;

  function getFavorites() {
    return safeGet(KEYS.favorites, []) || [];
  }

  function isFavorite(venueId) {
    if (!venueId) return false;
    return getFavorites().some(function (v) { return v.id === venueId; });
  }

  function addFavorite(venue) {
    var shaped = venueShape(venue);
    if (!shaped || !shaped.id) return false;
    var favs = getFavorites();
    if (favs.some(function (v) { return v.id === shaped.id; })) return false;
    favs.unshift(shaped);
    safeSet(KEYS.favorites, favs);
    emit('favorites', { action: 'add', venue: shaped });
    syncFavoriteToApi(shaped.id, true);
    return true;
  }

  function removeFavorite(venueId) {
    if (!venueId) return false;
    var favs = getFavorites();
    var filtered = favs.filter(function (v) { return v.id !== venueId; });
    if (filtered.length === favs.length) return false;
    safeSet(KEYS.favorites, filtered);
    emit('favorites', { action: 'remove', venueId: venueId });
    syncFavoriteToApi(venueId, false);
    return true;
  }

  function toggleFavorite(venue) {
    var shaped = venueShape(venue);
    if (!shaped || !shaped.id) return false;
    if (isFavorite(shaped.id)) {
      removeFavorite(shaped.id);
      return false;
    } else {
      addFavorite(shaped);
      return true;
    }
  }

  function syncFavoriteToApi(venueId, expectFavorited) {
    if (!window.SLApi || !window.SLApi.isLoggedIn()) return;
    // Only valid UUIDs can round-trip through Postgres
    var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!UUID_RE.test(String(venueId))) return;
    if(window.SLVenueActions&&window.SLVenueActions.setFavorite){
      window.SLVenueActions.setFavorite(venueId,expectFavorited).then(function(){hydrateFromServer();}).catch(function(){});
    } else if(window.SLConnected){
      window.SLConnected.request('/favorites/'+encodeURIComponent(venueId),{method:expectFavorited?'POST':'DELETE'}).then(function(){hydrateFromServer();}).catch(function(){});
    }
  }

  // =====================================================================
  // LISTS
  // =====================================================================

  function getLists() {
    return safeGet(KEYS.lists, []) || [];
  }

  function createList(name, description) {
    if (!name) return null;
    var lists = getLists();
    var newList = {
      id: 'list-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      name: String(name).trim(),
      description: description || '',
      venues: [],
      createdAt: nowIso()
    };
    lists.unshift(newList);
    safeSet(KEYS.lists, lists);
    emit('lists', { action: 'create', list: newList });

    // Sync to API
    if (window.SLApi && window.SLApi.isLoggedIn()) {
      SLApi.createList(newList.name, newList.description)
        .then(function (r) {
          if (r && r.list && r.list.id) {
            // Replace local id with server id
            var all = getLists();
            var idx = all.findIndex(function (l) { return l.id === newList.id; });
            if (idx >= 0) {
              all[idx].id = r.list.id;
              safeSet(KEYS.lists, all);
              emit('lists', { action: 'sync' });
            }
          }
        }).catch(function () {});
    }
    return newList;
  }

  function deleteList(listId) {
    var lists = getLists();
    var filtered = lists.filter(function (l) { return l.id !== listId; });
    if (filtered.length === lists.length) return false;
    safeSet(KEYS.lists, filtered);
    emit('lists', { action: 'delete', listId: listId });
    if (window.SLApi && window.SLApi.isLoggedIn()) {
      SLApi.deleteList(listId).catch(function () {});
    }
    return true;
  }

  function addVenueToList(listId, venue) {
    var shaped = venueShape(venue);
    if (!shaped) return false;
    var lists = getLists();
    var list = lists.find(function (l) { return l.id === listId; });
    if (!list) return false;
    if (list.venues.some(function (v) { return v.id === shaped.id; })) return false;
    list.venues.unshift(shaped);
    safeSet(KEYS.lists, lists);
    emit('lists', { action: 'add-venue', listId: listId, venue: shaped });
    if (window.SLApi && window.SLApi.isLoggedIn()) {
      SLApi.addToList(listId, shaped.id).catch(function () {});
    }
    return true;
  }

  function removeVenueFromList(listId, venueId) {
    var lists = getLists();
    var list = lists.find(function (l) { return l.id === listId; });
    if (!list) return false;
    var before = list.venues.length;
    list.venues = list.venues.filter(function (v) { return v.id !== venueId; });
    if (list.venues.length === before) return false;
    safeSet(KEYS.lists, lists);
    emit('lists', { action: 'remove-venue', listId: listId, venueId: venueId });
    return true;
  }

  // =====================================================================
  // PLAN (ITINERARY) — single active plan, user can replace/extend
  // =====================================================================

  function getActivePlan() {
    return safeGet(KEYS.plan, { id: 'local-plan', name: 'My Plan Tonight', date: null, venues: [] });
  }

  function setActivePlan(plan) {
    safeSet(KEYS.plan, plan);
    emit('plan', { action: 'set', plan: plan });
  }

  function isInPlan(venueId) {
    if (!venueId) return false;
    return getActivePlan().venues.some(function (v) { return v.id === venueId; });
  }

  function addToPlan(venue) {
    var shaped = venueShape(venue);
    if (!shaped || !shaped.id) return false;
    var plan = getActivePlan();
    if (plan.venues.some(function (v) { return v.id === shaped.id; })) return false;
    plan.venues.push(shaped);
    safeSet(KEYS.plan, plan);
    emit('plan', { action: 'add', venue: shaped });

    // Sync to API — ensure a server plan exists first
    syncPlanEnsure().then(function (serverPlanId) {
      if (serverPlanId && window.SLApi) {
        SLApi.addToPlan(serverPlanId, shaped.id).catch(function () {});
      }
    });
    return true;
  }

  function removeFromPlan(venueId) {
    var plan = getActivePlan();
    var before = plan.venues.length;
    plan.venues = plan.venues.filter(function (v) { return v.id !== venueId; });
    if (plan.venues.length === before) return false;
    safeSet(KEYS.plan, plan);
    emit('plan', { action: 'remove', venueId: venueId });
    return true;
  }

  function togglePlan(venue) {
    var shaped = venueShape(venue);
    if (!shaped || !shaped.id) return false;
    if (isInPlan(shaped.id)) {
      removeFromPlan(shaped.id);
      return false;
    } else {
      addToPlan(shaped);
      return true;
    }
  }

  function reorderPlan(newVenueIds) {
    var plan = getActivePlan();
    var byId = {};
    plan.venues.forEach(function (v) { byId[v.id] = v; });
    plan.venues = newVenueIds.map(function (id) { return byId[id]; }).filter(Boolean);
    safeSet(KEYS.plan, plan);
    emit('plan', { action: 'reorder' });
  }

  function clearPlan() {
    var plan = getActivePlan();
    plan.venues = [];
    safeSet(KEYS.plan, plan);
    emit('plan', { action: 'clear' });
  }

  function renamePlan(name) {
    var plan = getActivePlan();
    plan.name = name || 'My Plan Tonight';
    safeSet(KEYS.plan, plan);
    emit('plan', { action: 'rename' });
  }

  // Ensure server-side plan exists; return its id
  var planEnsurePromise = null;
  function syncPlanEnsure() {
    if (!window.SLApi || !window.SLApi.isLoggedIn()) return Promise.resolve(null);
    var plan = getActivePlan();
    if (plan.serverId) return Promise.resolve(plan.serverId);
    if (planEnsurePromise) return planEnsurePromise;
    planEnsurePromise = SLApi.plans()
      .then(function (r) {
        var plans = (r && r.plans) || [];
        // Find a plan with matching name + today's date, or create one
        var today = new Date().toISOString().slice(0, 10);
        var match = plans.find(function (p) {
          return p.name === plan.name || (p.date && String(p.date).startsWith(today));
        });
        if (match) return match.id;
        return SLApi.createPlan(plan.name, today).then(function (cr) {
          return cr && cr.plan && cr.plan.id;
        });
      })
      .then(function (serverId) {
        if (serverId) {
          var p = getActivePlan();
          p.serverId = serverId;
          safeSet(KEYS.plan, p);
        }
        planEnsurePromise = null;
        return serverId;
      })
      .catch(function () { planEnsurePromise = null; return null; });
    return planEnsurePromise;
  }

  // =====================================================================
  // HYDRATE FROM SERVER on login (merges server data into local state)
  // =====================================================================

  function hydrateFromServer() {
    if (!window.SLApi || !window.SLApi.isLoggedIn()) return Promise.resolve();

    var jobs = [],captured=currentSession(),serial=++hydrationSerial;

    // Favorites
    jobs.push(SLApi.favorites().then(function (r) {
      var serverFavs = ((r && r.favorites) || []).map(function (f) {
        return venueShape({
          id: f.venue_id,
          slug: f.venue_slug,
          name: f.venue_name,
          type: f.venue_type,
          image: f.venue_image,
          rating: f.venue_rating,
          neighborhood: f.venue_neighborhood,
          price: f.venue_price,
          addedAt: f.created_at
        });
      }).filter(Boolean);

      if(serial!==hydrationSerial || captured!==currentSession())return;
      safeSet(KEYS.favorites, serverFavs);
    }).catch(function () {}));

    // Lists
    jobs.push(SLApi.lists().then(function (r) {
      var serverLists = ((r && r.lists) || []).map(function (l) {
        return {
          id: l.id,
          name: l.name,
          description: l.description || '',
          venues: (l.venues || []).map(venueShape).filter(Boolean),
          createdAt: l.created_at,
          serverSynced: true
        };
      });
      if(serial!==hydrationSerial || captured!==currentSession())return;
      safeSet(KEYS.lists, serverLists);
    }).catch(function () {}));

    // Plans — use newest for the active plan
    jobs.push(SLApi.plans().then(function (r) {
      var plans = (r && r.plans) || [];
      if(serial!==hydrationSerial || captured!==currentSession())return;
      if (!plans.length) {safeSet(KEYS.plan,{id:null,name:'',date:null,venues:[]});return;}
      // Active plan = first plan in list, or today's plan if found
      var today = new Date().toISOString().slice(0, 10);
      var active = plans.find(function (p) { return p.date && String(p.date).startsWith(today); }) || plans[0];
      if (active) {
        setActivePlan({
          id: 'active-plan',
          serverId: active.id,
          name: active.name,
          date: active.date,
          venues: (active.venues || []).map(venueShape).filter(Boolean),
          members: active.members || [],
          createdAt: active.created_at
        });
      }
    }).catch(function () {}));

    return Promise.all(jobs).then(function () {
      if(serial!==hydrationSerial || captured!==currentSession())return;
      safeSet(KEYS.lastSync, nowIso());
      emit('all', { action: 'hydrate' });
    });
  }

  // Trigger hydration on auth change
  function onAuthChange() {
    var next=currentSession();if(next!==memorySession){memorySession=next;memory={};hydrationSerial++;planEnsurePromise=null;emit('all',{action:'account-change'});}
    if (window.SLApi && window.SLApi.isLoggedIn()) {
      hydrateFromServer();
    }
  }

  ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(function(type){window.addEventListener(type,onAuthChange);document.addEventListener(type,onAuthChange);});
  window.addEventListener('storage',function(e){if(e.key===null||e.key==='sl_jwt_token')onAuthChange();});

  // Also try once on load
  setTimeout(function () {
    if (window.SLApi && window.SLApi.isLoggedIn()) hydrateFromServer();
  }, 800);

  // =====================================================================
  // PUBLIC API
  // =====================================================================
  window.SLState = {
    // favorites
    getFavorites: getFavorites,
    isFavorite: isFavorite,
    addFavorite: addFavorite,
    removeFavorite: removeFavorite,
    toggleFavorite: toggleFavorite,

    // lists
    getLists: getLists,
    createList: createList,
    deleteList: deleteList,
    addVenueToList: addVenueToList,
    removeVenueFromList: removeVenueFromList,

    // plan
    getActivePlan: getActivePlan,
    isInPlan: isInPlan,
    addToPlan: addToPlan,
    removeFromPlan: removeFromPlan,
    togglePlan: togglePlan,
    reorderPlan: reorderPlan,
    clearPlan: clearPlan,
    renamePlan: renamePlan,

    // sync
    hydrateFromServer: hydrateFromServer,
    venueShape: venueShape,

    KEYS: KEYS
  };
})();

/* === js/sl-universal-actions.js === */
/**
 * SceneLink — Universal Save/Plan Action Handler
 *
 * Reads declarative data attributes from any button to wire save/plan actions.
 * Pages only need to add the right attributes to any button; this script handles
 * everything (auth-gating, API sync, visual state, toasts).
 *
 * Attributes:
 *   data-sl-action="save"|"plan"|"remove-fav"|"remove-plan"
 *   data-sl-venue-id="{uuid or number}"
 *   data-sl-venue-slug="{slug}"           (optional)
 *   data-sl-venue-name="{name}"           (for local/toast display)
 *   data-sl-venue-type="{type}"           (optional)
 *   data-sl-venue-image="{url}"           (optional)
 *   data-sl-venue-price="{$ label}"       (optional)
 *   data-sl-venue-neighborhood="{...}"    (optional)
 *   data-sl-venue-rating="{0-5}"          (optional)
 *
 * Visual state classes applied:
 *   .sl-saved, .sl-in-plan
 *
 * Child icon toggling:
 *   <i class="far fa-heart"></i>  ↔  <i class="fas fa-heart"></i>
 *   <i class="fas fa-plus"></i>   ↔  <i class="fas fa-check"></i>
 */
(function () {
  'use strict';

  // ---- Toast ----
  var _toastContainer = null;
  function toast(msg, kind) {
    if (!_toastContainer) {
      _toastContainer = document.createElement('div');
      _toastContainer.id = 'sl-toast-container';
      _toastContainer.style.cssText =
        'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:10050;' +
        'display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;';
      document.body.appendChild(_toastContainer);
    }
    var bg = '#D4AF37', color = '#000';
    if (kind === 'remove') { bg = '#333'; color = '#fff'; }
    if (kind === 'error')  { bg = '#ef4444'; color = '#fff'; }
    if (kind === 'info')   { bg = '#1e293b'; color = '#fff'; }

    var t = document.createElement('div');
    t.style.cssText =
      'background:' + bg + ';color:' + color + ';padding:10px 22px;border-radius:24px;' +
      'font-weight:600;font-size:14px;box-shadow:0 8px 28px rgba(0,0,0,0.45);' +
      'opacity:0;transform:translateY(12px);transition:opacity 0.25s, transform 0.25s;' +
      'pointer-events:auto;';
    t.textContent = msg;
    _toastContainer.appendChild(t);
    requestAnimationFrame(function () { t.style.opacity = '1'; t.style.transform = 'translateY(0)'; });
    setTimeout(function () {
      t.style.opacity = '0';
      t.style.transform = 'translateY(12px)';
      setTimeout(function () { t.remove(); }, 260);
    }, 2400);
  }

  // ---- Extract venue payload from button or parent card ----
  function extractVenue(btn) {
    var ds = btn.dataset;
    var v = {
      id:           ds.slVenueId || ds.venueId,
      slug:         ds.slVenueSlug || ds.venueSlug,
      name:         ds.slVenueName || ds.venueName,
      type:         ds.slVenueType || ds.venueType,
      image:        ds.slVenueImage || ds.venueImage,
      rating:       ds.slVenueRating || ds.venueRating,
      neighborhood: ds.slVenueNeighborhood || ds.venueNeighborhood,
      price:        ds.slVenuePrice || ds.venuePrice
    };
    // Fallback: walk up to nearest card element with data-venue-* attrs
    if (!v.id) {
      var card = btn.closest('[data-venue-id], [data-sl-venue-id]');
      if (card) {
        var cds = card.dataset;
        v = {
          id:           cds.slVenueId || cds.venueId,
          slug:         cds.slVenueSlug || cds.venueSlug,
          name:         cds.slVenueName || cds.venueName,
          type:         cds.slVenueType || cds.venueType,
          image:        cds.slVenueImage || cds.venueImage,
          rating:       cds.slVenueRating || cds.venueRating,
          neighborhood: cds.slVenueNeighborhood || cds.venueNeighborhood,
          price:        cds.slVenuePrice || cds.venuePrice
        };
      }
    }
    return v.id ? v : null;
  }

  // ---- Toggle heart icon ----
  function setSavedIcon(btn, isSaved) {
    btn.classList.toggle('sl-saved', isSaved);
    btn.classList.toggle('saved', isSaved);
    btn.setAttribute('aria-pressed', isSaved ? 'true' : 'false');
    var icon = btn.querySelector('i.fa-heart, i.fa-bookmark, i[class*="heart"], i[class*="bookmark"]');
    if (icon) {
      if (icon.classList.contains('fa-heart')) {
        icon.classList.toggle('far', !isSaved);
        icon.classList.toggle('fas', isSaved);
      } else if (icon.classList.contains('fa-bookmark')) {
        icon.classList.toggle('far', !isSaved);
        icon.classList.toggle('fas', isSaved);
      }
      icon.style.color = isSaved ? '#D4AF37' : '';
    }
    // Label swap if button has a text label like "Save" / "Saved"
    var txt = btn.querySelector('.sl-btn-label, .btn-label');
    if (txt) txt.textContent = isSaved ? 'Saved' : 'Save';
  }

  function setPlanIcon(btn, inPlan) {
    btn.classList.toggle('sl-in-plan', inPlan);
    btn.classList.toggle('in-plan', inPlan);
    btn.setAttribute('aria-pressed', inPlan ? 'true' : 'false');
    var icon = btn.querySelector('i.fa-plus, i.fa-check, i[class*="plus"], i[class*="check"]');
    if (icon) {
      if (inPlan) {
        icon.classList.remove('fa-plus'); icon.classList.add('fa-check');
      } else {
        icon.classList.remove('fa-check'); icon.classList.add('fa-plus');
      }
    }
    var txt = btn.querySelector('.sl-btn-label, .btn-label');
    if (txt) txt.textContent = inPlan ? 'In Plan' : 'Add to Plan';
  }

  // ---- Sync ALL matching buttons on the page to current state ----
  function refreshAll() {
    document.querySelectorAll('[data-sl-action="save"]').forEach(function (btn) {
      var v = extractVenue(btn);
      if (v) {var saved=window.SLVenueActions&&window.SLVenueActions.isSaved?window.SLVenueActions.isSaved(v.id):undefined;setSavedIcon(btn,typeof saved==='boolean'?saved:false);}
    });
    document.querySelectorAll('[data-sl-action="plan"]').forEach(function (btn) {
      var v = extractVenue(btn);
      if (v) setPlanIcon(btn, window.SLState.isInPlan(v.id));
    });
    updateHeaderBadge();
  }

  // ---- Header badge: show plan count ----
  function updateHeaderBadge() {
    var plan = window.SLState.getActivePlan();
    var count = plan.venues.length;
    var badges = document.querySelectorAll('.sl-plan-count-badge');
    badges.forEach(function (b) {
      b.textContent = count;
      b.style.display = count > 0 ? '' : 'none';
    });
  }

  // ---- Auth gate ----
  function isLoggedIn() {
    try {
      if (window.SLApi && typeof window.SLApi.isLoggedIn === 'function') return window.SLApi.isLoggedIn();
      if (window.SLAuth && typeof window.SLAuth.isAuthed === 'function') return window.SLAuth.isAuthed();
      return !!(localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_jwt_v2'));
    } catch (_) { return false; }
  }
  function requireAuthOrPrompt(actionLabel) {
    if (isLoggedIn()) return true;
    // Prefer premium login prompt modal if available
    try {
      if (window.SLPolish && typeof window.SLPolish.showLoginPrompt === 'function') {
        window.SLPolish.showLoginPrompt(actionLabel);
        return false;
      }
    } catch (_) {}
    // Fallback: toast + auth modal
    toast('Please log in to ' + (actionLabel || 'continue'), 'info');
    try {
      if (window.SLAuth && typeof window.SLAuth.openLogin === 'function') window.SLAuth.openLogin('login');
      else if (window.SLAuthUI && typeof window.SLAuthUI.open === 'function') window.SLAuthUI.open('login');
    } catch (_) {}
    return false;
  }

  // ---- Handle click ----
  function onClick(e) {
    var btn = e.target.closest('[data-sl-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-sl-action');
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();

    if (action === 'save' || action === 'plan' || action === 'remove-fav' || action === 'remove-plan' || action === 'add-to-list') {
      var label = action === 'save' ? 'save favorites' :
                  action === 'plan' ? 'build your plan' :
                  action === 'add-to-list' ? 'add to a list' : 'continue';
      if (!requireAuthOrPrompt(label)) return;
    }

    var venue = extractVenue(btn);
    if (!venue || !venue.id) {
      console.warn('[sl-universal-actions] no venue data on button', btn);
      return;
    }

    if (action === 'save') {
      var nowSaved = window.SLState.toggleFavorite(venue);
      setSavedIcon(btn, nowSaved);
      // Sync all other buttons for this venue
      document.querySelectorAll('[data-sl-action="save"][data-sl-venue-id="' + venue.id + '"]').forEach(function (b) {
        setSavedIcon(b, nowSaved);
      });
      toast(nowSaved ? ('Saved ' + (venue.name || 'venue')) : ('Removed ' + (venue.name || 'venue')), nowSaved ? 'saved' : 'remove');
      return;
    }

    if (action === 'plan') {
      var nowInPlan = window.SLState.togglePlan(venue);
      setPlanIcon(btn, nowInPlan);
      document.querySelectorAll('[data-sl-action="plan"][data-sl-venue-id="' + venue.id + '"]').forEach(function (b) {
        setPlanIcon(b, nowInPlan);
      });
      toast(nowInPlan ? ('Added ' + (venue.name || 'venue') + ' to your plan') : ('Removed from plan'), nowInPlan ? 'saved' : 'remove');
      updateHeaderBadge();
      return;
    }

    if (action === 'remove-fav') {
      window.SLState.removeFavorite(venue.id);
      toast('Removed from favorites', 'remove');
      return;
    }

    if (action === 'remove-plan') {
      window.SLState.removeFromPlan(venue.id);
      toast('Removed from plan', 'remove');
      updateHeaderBadge();
      return;
    }
  }

  // ---- Init ----
  function init() {
    document.addEventListener('click', onClick, true);
    refreshAll();

    // Refresh when state changes
    window.addEventListener('sl-state-change', refreshAll);
    document.addEventListener('sl-state-change', refreshAll);
    // Refresh when auth changes (hydrate may have updated favorites)
    window.addEventListener('sl-auth-change', function () {
      setTimeout(refreshAll, 400);
      setTimeout(refreshAll, 1500);
    });

    // Repeat refresh to catch late-rendered cards
    setTimeout(refreshAll, 500);
    setTimeout(refreshAll, 1500);
    setTimeout(refreshAll, 3000);

    // Observe DOM for new cards
    try {
      var mo = new MutationObserver(function (muts) {
        var hasNew = muts.some(function (m) {
          return [].some.call(m.addedNodes, function (n) {
            return n.nodeType === 1 && (
              n.matches && n.matches('[data-sl-action], [data-venue-id]') ||
              n.querySelector && n.querySelector('[data-sl-action], [data-venue-id]')
            );
          });
        });
        if (hasNew) refreshAll();
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (_) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Public helpers
  window.SLActions = {
    refresh: refreshAll,
    toast: toast
  };
})();

/* === js/sl-feature-flags.js === */
/**
 * SceneLink V1 Launch — Feature Flags & Coming-Soon Labels
 *
 * After Phase 2-4, most social features are backed by real endpoints:
 *   - /api/friends, /api/conversations, /api/posts, /api/notifications
 *   - /api/reviews (POST), /api/checkins (POST)
 *   - /api/concierge (AI Concierge backend)
 *
 * This file still exists to:
 *  - provide a central `window.SL_FLAGS` toggle set
 *  - inject the shared toast style + `.sl-coming-soon-pill` / `.sl-feature-disabled` helpers
 *  - (optionally) disable not-yet-implemented UI pieces
 */
(function() {
  'use strict';

  const FLAGS = {
    FRIENDS_BACKEND: true,        // /api/friends LIVE
    AI_CONCIERGE_BACKEND: true,   // /api/concierge LIVE
    REVIEWS_WRITE: true,          // /api/reviews (POST) LIVE
    SOCIAL_FEED_REAL: true,       // /api/posts/feed LIVE
    CHECKINS_BACKEND: true,
    LISTS_BACKEND: true,
    FAVORITES_BACKEND: true,
    PLANS_BACKEND: true,
    MESSAGING_BACKEND: true,      // /api/conversations LIVE
    NOTIFICATIONS_BACKEND: true,  // /api/notifications LIVE
  };
  window.SL_FLAGS = FLAGS;

  // Inject shared toast + pill styles (used across app)
  const style = document.createElement('style');
  style.textContent = `
    .sl-coming-soon-pill {
      display: inline-block;
      padding: 2px 8px;
      margin-left: 6px;
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      background: linear-gradient(135deg, #d4a017 0%, #b8860b 100%);
      color: #000;
      border-radius: 10px;
      vertical-align: middle;
      white-space: nowrap;
    }
    .sl-feature-disabled {
      opacity: 0.55;
      pointer-events: none;
      position: relative;
    }
    .sl-feature-disabled::after {
      content: "Coming Soon";
      position: absolute;
      top: 8px;
      right: 8px;
      background: linear-gradient(135deg, #d4a017 0%, #b8860b 100%);
      color: #000;
      padding: 3px 10px;
      border-radius: 10px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      z-index: 5;
      pointer-events: none;
    }
    .sl-toast {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      background: rgba(20, 20, 20, 0.95);
      color: #fff;
      padding: 12px 20px;
      border-radius: 8px;
      border: 1px solid rgba(212, 160, 23, 0.4);
      font-size: 14px;
      z-index: 100000;
      box-shadow: 0 4px 20px rgba(0,0,0,0.5);
      animation: slSlideUp 0.3s ease-out;
      max-width: 90vw;
      text-align: center;
    }
    .sl-toast.sl-toast-error {
      border-color: rgba(255, 80, 80, 0.5);
    }
    .sl-toast.sl-toast-success {
      border-color: rgba(80, 220, 140, 0.5);
    }
    @keyframes slSlideUp {
      from { opacity: 0; transform: translate(-50%, 20px); }
      to { opacity: 1; transform: translate(-50%, 0); }
    }
  `;
  document.head.appendChild(style);

  function toast(msg, ms, kind) {
    const t = document.createElement('div');
    t.className = 'sl-toast' + (kind ? ' sl-toast-' + kind : '');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity 0.2s'; }, (ms || 2800) - 200);
    setTimeout(() => t.remove(), ms || 2800);
  }
  window.SLToast = toast;

  function addPill(el, text) {
    if (!el || el.querySelector('.sl-coming-soon-pill')) return;
    const pill = document.createElement('span');
    pill.className = 'sl-coming-soon-pill';
    pill.textContent = text || 'Soon';
    el.appendChild(pill);
  }

  function applyFlags() {
    // All major features are now backed by real endpoints — no need to disable.
    // This function is preserved as a hook for future feature flag work.
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyFlags);
  } else {
    applyFlags();
  }

  window.SLFeatureFlags = { FLAGS, applyFlags, toast, addPill };
})();

/* === js/sl-notifications-bell.js === */
/**
 * SceneLink — Notifications Bell (site-wide)
 * Auto-injects into every page's header when user is logged in.
 * Polls /api/notifications/unread-count every 30s; dropdown shows recent.
 */
(function () {
  'use strict';
  // The canonical integration owns notifications on these pages. Do not mount a second legacy bell.
  if (document.querySelector('script[src*="sl-social-integration-9a.js"]')) return;
  // The shared site header has its own bell (bound by the social layer).
  if (document.getElementById('slHeader')) return;

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    if (!window.SLApi) return;
    injectStyles();
    tryInject();
    // Re-try after auth settles (sl-auth.js toggles UI)
    window.addEventListener('sl-auth-ready', tryInject);
    setTimeout(tryInject, 1500);
    setTimeout(tryInject, 4000);
  });

  function injectStyles() {
    if (document.getElementById('sl-bell-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-bell-style';
    st.textContent = `
      .sl-bell-wrap { position: relative; display: inline-block; margin-right: 10px; vertical-align: middle; }
      .sl-bell-btn {
        background: transparent; border: 1px solid rgba(255,255,255,0.14);
        color: #fff; width: 40px; height: 40px; border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        cursor: pointer; position: relative; transition: all 0.2s;
      }
      .sl-bell-btn:hover { border-color: #D4AF37; color: #D4AF37; }
      .sl-bell-btn .sl-bell-badge {
        position: absolute; top: -3px; right: -3px;
        background: #e11d48; color: #fff; min-width: 18px; height: 18px;
        border-radius: 9px; font-size: 10px; font-weight: 700;
        display: flex; align-items: center; justify-content: center;
        padding: 0 4px; border: 2px solid #0a0a0a;
      }
      .sl-bell-dropdown {
        position: absolute; top: 48px; right: 0;
        width: 360px; max-width: 92vw; max-height: 70vh; overflow-y: auto;
        background: #141414; border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px; padding: 8px;
        box-shadow: 0 12px 40px rgba(0,0,0,0.6);
        display: none; z-index: 99990;
      }
      .sl-bell-dropdown.open { display: block; }
      .sl-bell-dropdown .sl-bell-header {
        display: flex; align-items: center; justify-content: space-between;
        padding: 8px 12px 10px;
        border-bottom: 1px solid rgba(255,255,255,0.08);
      }
      .sl-bell-dropdown .sl-bell-header strong { color: #fff; font-size: 14px; }
      .sl-bell-dropdown .sl-bell-header button {
        background: transparent; border: 0; color: #D4AF37;
        font-size: 12px; cursor: pointer;
      }
      .sl-notif-item {
        display: flex; gap: 10px; padding: 10px 12px; border-radius: 8px;
        text-decoration: none; color: #fff; cursor: pointer;
      }
      .sl-notif-item:hover { background: rgba(255,255,255,0.04); }
      .sl-notif-item.unread { background: rgba(212,175,55,0.06); }
      .sl-notif-item img {
        width: 36px; height: 36px; border-radius: 50%; flex-shrink: 0;
      }
      .sl-notif-item .sl-notif-body {
        flex: 1; min-width: 0; font-size: 13px; line-height: 1.4;
      }
      .sl-notif-item .sl-notif-body small {
        display: block; color: rgba(255,255,255,0.4); font-size: 11px; margin-top: 2px;
      }
      .sl-notif-empty {
        text-align: center; padding: 32px 12px; color: rgba(255,255,255,0.4);
        font-size: 13px;
      }
    `;
    document.head.appendChild(st);
  }

  function tryInject() {
    if (!window.SLApi || !window.SLApi.isLoggedIn()) {
      // Remove bell if user logged out
      var existing = document.querySelector('.sl-bell-wrap');
      if (existing) existing.remove();
      return;
    }
    if (document.querySelector('.sl-bell-wrap')) {
      refreshCount();
      return;
    }

    // Find header anchor — try nav-right or the auth-trigger button's parent
    var trigger = document.querySelector('.nav-right .sl-auth-trigger') ||
                  document.querySelector('.nav-right button') ||
                  document.querySelector('header .sl-auth-trigger');
    if (!trigger || !trigger.parentElement) return;

    var wrap = document.createElement('div');
    wrap.className = 'sl-bell-wrap';
    wrap.innerHTML =
      '<button class="sl-bell-btn" id="slBellBtn" aria-label="Notifications">' +
      '  <i class="fas fa-bell"></i>' +
      '  <span class="sl-bell-badge" style="display:none;" id="slBellBadge">0</span>' +
      '</button>' +
      '<div class="sl-bell-dropdown" id="slBellDropdown">' +
      '  <div class="sl-bell-header">' +
      '    <strong>Notifications</strong>' +
      '    <button id="slBellMarkAll">Mark all read</button>' +
      '  </div>' +
      '  <div id="slBellList"><div class="sl-notif-empty"><i class="fas fa-spinner fa-spin"></i></div></div>' +
      '</div>';

    trigger.parentElement.insertBefore(wrap, trigger);

    document.getElementById('slBellBtn').addEventListener('click', function (e) {
      e.stopPropagation();
      toggleDropdown();
    });
    document.getElementById('slBellMarkAll').addEventListener('click', function (e) {
      e.stopPropagation();
      window.SLApi.markAllRead().then(function () {
        refreshCount();
        loadList();
      }).catch(function () {});
    });
    // Close on outside click
    document.addEventListener('click', function (e) {
      var dd = document.getElementById('slBellDropdown');
      var wrap = document.querySelector('.sl-bell-wrap');
      if (dd && dd.classList.contains('open') && wrap && !wrap.contains(e.target)) {
        dd.classList.remove('open');
      }
    });

    refreshCount();
    // Poll every 30s
    setInterval(refreshCount, 30000);
  }

  function toggleDropdown() {
    var dd = document.getElementById('slBellDropdown');
    if (!dd) return;
    if (dd.classList.contains('open')) {
      dd.classList.remove('open');
    } else {
      dd.classList.add('open');
      loadList();
    }
  }

  function refreshCount() {
    if (!window.SLApi || !window.SLApi.isLoggedIn()) return;
    window.SLApi.unreadCount().then(function (r) {
      var n = (r && (r.unread !== undefined ? r.unread : r.count)) || 0;
      var badge = document.getElementById('slBellBadge');
      if (!badge) return;
      if (n > 0) {
        badge.textContent = n > 99 ? '99+' : String(n);
        badge.style.display = '';
      } else {
        badge.style.display = 'none';
      }
    }).catch(function () {});
  }

  function loadList() {
    var list = document.getElementById('slBellList');
    if (!list) return;
    list.innerHTML = '<div class="sl-notif-empty"><i class="fas fa-spinner fa-spin"></i></div>';
    window.SLApi.notifications().then(function (r) {
      var items = (r && r.notifications) || [];
      if (items.length === 0) {
        list.innerHTML = '<div class="sl-notif-empty">No notifications yet</div>';
        return;
      }
      list.innerHTML = items.slice(0, 20).map(renderNotif).join('');
      list.querySelectorAll('[data-notif-id]').forEach(function (el) {
        el.addEventListener('click', function (e) {
          e.preventDefault();
          var id = this.dataset.notifId;
          var href = this.dataset.href;
          window.SLApi.markNotificationRead(id).catch(function () {});
          if (href) window.location.href = href;
        });
      });
    }).catch(function () {
      list.innerHTML = '<div class="sl-notif-empty" style="color:#e57373;">Could not load</div>';
    });
  }

  function renderNotif(n) {
    var actor = n.actor_display_name || n.actor_username || 'Someone';
    var avatar = n.actor_avatar_url ||
      (window.SL_AVATAR ? SL_AVATAR(actor) : 'https://ui-avatars.com/api/?name=' + encodeURIComponent(actor) +
      '&size=40&background=D4AF37&color=0a0a0a');
    var unreadCls = n.read_at ? '' : 'unread';
    var text = '';
    var href = '#';
    switch (n.type) {
      case 'friend_request':
        text = '<b>' + esc(actor) + '</b> sent you a friend request';
        href = '/profile.html';
        break;
      case 'follow':
        text = '<b>' + esc(actor) + '</b> started following you';
        href = n.actor_username ? '/profile?u=' + encodeURIComponent(n.actor_username) : '/profile';
        break;
      case 'follow_request':
        text = '<b>' + esc(actor) + '</b> requested to follow you';
        href = '/profile';
        break;
      case 'follow_accepted':
        text = '<b>' + esc(actor) + '</b> accepted your follow request';
        href = n.actor_username ? '/profile?u=' + encodeURIComponent(n.actor_username) : '/profile';
        break;
      case 'friend_accept':
        text = '<b>' + esc(actor) + '</b> accepted your friend request';
        href = '/profile.html';
        break;
      case 'new_message':
        text = '<b>' + esc(actor) + '</b> sent you a message';
        href = '/messages.html';
        break;
      case 'post_like':
        text = '<b>' + esc(actor) + '</b> liked your post';
        href = postHref(n);
        break;
      case 'post_comment':
        text = '<b>' + esc(actor) + '</b> commented on your post';
        href = postHref(n);
        break;
      case 'mention':
        text = '<b>' + esc(actor) + '</b> mentioned you';
        href = postHref(n);
        break;
      case 'comment_reply':
        text = '<b>' + esc(actor) + '</b> replied to your comment';
        href = postHref(n);
        break;
      case 'plan_invite':
        text = '<b>' + esc(actor) + '</b> invited you to a plan';
        href = '/plan-with-friends.html';
        break;
      case 'plan_accept':
        text = '<b>' + esc(actor) + '</b> joined your plan';
        href = '/plan-with-friends.html';
        break;
      default:
        text = '<b>' + esc(actor) + '</b> — ' + esc(n.type);
    }
    return (
      '<a class="sl-notif-item ' + unreadCls + '" data-notif-id="' + esc(n.id) + '" data-href="' + esc(href) + '" href="' + esc(href) + '">' +
      '  <img src="' + esc(avatar) + '" alt="">' +
      '  <div class="sl-notif-body">' +
      text +
      '<small>' + esc(relTime(n.created_at)) + '</small>' +
      '  </div>' +
      '</a>'
    );
  }

  function postHref(n) {
    var d = n.data || {}, re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    var pid = (n.ref_type === 'post' && re.test(n.ref_id || '')) ? n.ref_id : (re.test(d.post_id || '') ? d.post_id : null);
    return '/social-feed' + (pid ? '?post=' + encodeURIComponent(pid) : '');
  }
  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function relTime(iso) {
    if (!iso) return '';
    var ms = Date.now() - new Date(iso).getTime();
    var s = Math.floor(ms / 1000);
    if (s < 60) return 'just now';
    var m = Math.floor(s / 60); if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60); if (h < 24) return h + 'h ago';
    var d = Math.floor(h / 24); if (d < 7) return d + 'd ago';
    return new Date(iso).toLocaleDateString();
  }
})();

/* === js/sl-review-modal.js === */
/**
 * SceneLink — Write / edit review modal.
 * Photos upload through /api/media/upload when storage is configured.
 * One review per member per venue; a second submit opens edit instead of duplicating.
 */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    if (!window.SLApi) return;
    injectStyles();
    wireTriggers();
    setTimeout(wireTriggers, 1500);
    setTimeout(wireTriggers, 4000);
  });

  function injectStyles() {
    if (document.getElementById('sl-review-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-review-style';
    st.textContent = [
      '#slReviewModal .sl-modal{max-width:520px;width:calc(100vw - 24px)}',
      '#slReviewModal .sl-rating-stars{display:flex;gap:6px;font-size:32px;justify-content:center;padding:12px 0}',
      '#slReviewModal .sl-rating-stars button{background:none;border:0;color:rgba(255,255,255,.22);cursor:pointer;font-size:32px;line-height:1;min-width:44px;min-height:44px}',
      '#slReviewModal .sl-rating-stars button.active{color:#D4AF37}',
      '#slReviewModal .sl-rating-label{text-align:center;color:rgba(255,255,255,.65);font-size:13px;min-height:18px;margin-bottom:8px}',
      '#slReviewModal .sl-review-help{font-size:13px;color:rgba(255,255,255,.62);margin:0 0 10px}',
      '#slReviewModal .sl-review-photos-pick{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}',
      '#slReviewModal .sl-review-photos-pick img{width:64px;height:64px;object-fit:cover;border-radius:8px}',
      '#slReviewModal .sl-review-status{min-height:18px;font-size:13px;color:#f5d0d0}',
      '@media (max-width:640px){#slReviewModal .sl-modal{margin:12px;max-height:calc(100vh - 24px);overflow:auto}}'
    ].join('');
    document.head.appendChild(st);
  }

  var state = { rating: 0, photos: [], editingId: null, venueId: '', venueName: '' };

  function buildModal() {
    if (document.getElementById('slReviewModal')) return;
    var m = document.createElement('div');
    m.id = 'slReviewModal';
    m.className = 'sl-modal-overlay';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'slReviewTitle');
    m.innerHTML =
      '<div class="sl-modal">' +
      '  <div class="sl-modal-header">' +
      '    <h2 id="slReviewTitle">Write a review</h2>' +
      '    <button class="sl-modal-close" type="button" data-close="slReviewModal" aria-label="Close review form"><i class="fas fa-times"></i></button>' +
      '  </div>' +
      '  <div class="sl-modal-body">' +
      '    <div id="slReviewVenueLabel" class="sl-review-help"></div>' +
      '    <p class="sl-review-help">Your rating is a real member score. SceneLink never fills in missing reviews.</p>' +
      '    <div class="sl-rating-stars" id="slRatingStars" role="radiogroup" aria-label="Rating">' +
      '      <button type="button" data-rating="1" aria-label="1 star">★</button>' +
      '      <button type="button" data-rating="2" aria-label="2 stars">★</button>' +
      '      <button type="button" data-rating="3" aria-label="3 stars">★</button>' +
      '      <button type="button" data-rating="4" aria-label="4 stars">★</button>' +
      '      <button type="button" data-rating="5" aria-label="5 stars">★</button>' +
      '    </div>' +
      '    <div class="sl-rating-label" id="slRatingLabel">Tap to rate</div>' +
      '    <div class="sl-form-group">' +
      '      <label for="slReviewText">Your review (optional)</label>' +
      '      <textarea class="sl-input" id="slReviewText" rows="5" maxlength="2000" placeholder="What stood out, who it is good for, or a tip for someone going tonight."></textarea>' +
      '      <div class="sl-char-count"><span id="slReviewCount">0</span>/2000</div>' +
      '    </div>' +
      '    <div class="sl-form-group"><label for="slReviewVisit">Visit date (optional)</label><input class="sl-input" id="slReviewVisit" type="date"></div>' +
      '    <div class="sl-form-group"><label for="slReviewDishes">Standout dishes or drinks (optional, comma separated)</label><input class="sl-input" id="slReviewDishes" maxlength="200" placeholder="oyster plate, house negroni"></div>' +
      '    <div class="sl-form-group"><label><input type="checkbox" id="slReviewComped"> This visit was complimentary</label></div>' +
      '    <div class="sl-form-group"><label><input type="checkbox" id="slReviewDiscover"> Share on Discover if my profile is public</label></div>' +
      '    <div class="sl-form-group" id="slReviewPhotoGroup"><label for="slReviewPhotos">Photos (optional, up to 4)</label><input id="slReviewPhotos" type="file" accept="image/png,image/jpeg,image/webp" multiple><div class="sl-review-photos-pick" id="slReviewPhotoPreview"></div><p class="sl-review-help" id="slReviewPhotoHelp">Photos stay off until image storage is available.</p></div>' +
      '    <p class="sl-review-status" id="slReviewStatus" role="status"></p>' +
      '  </div>' +
      '  <div class="sl-modal-footer">' +
      '    <button class="sl-btn sl-btn-secondary" type="button" data-close="slReviewModal">Cancel</button>' +
      '    <button class="sl-btn sl-btn-primary" type="button" id="slReviewSubmit" disabled>Post review</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(m);

    m.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { close(); });
    });
    m.addEventListener('click', function (e) { if (e.target === m) close(); });

    var labels = ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'];
    m.querySelectorAll('#slRatingStars button').forEach(function (star) {
      star.addEventListener('click', function () {
        state.rating = parseInt(this.dataset.rating, 10);
        paintStars(state.rating);
        document.getElementById('slRatingLabel').textContent = labels[state.rating] || '';
        document.getElementById('slReviewSubmit').disabled = state.rating < 1;
      });
    });
    document.getElementById('slReviewText').addEventListener('input', function () {
      document.getElementById('slReviewCount').textContent = this.value.length;
    });
    document.getElementById('slReviewPhotos').addEventListener('change', onPickPhotos);
    document.getElementById('slReviewSubmit').addEventListener('click', submit);
  }

  function paintStars(r) {
    document.querySelectorAll('#slRatingStars button').forEach(function (s) {
      s.classList.toggle('active', parseInt(s.dataset.rating, 10) <= r);
      s.setAttribute('aria-checked', parseInt(s.dataset.rating, 10) === r ? 'true' : 'false');
    });
  }

  function close() {
    var m = document.getElementById('slReviewModal');
    if (!m) return;
    m.classList.remove('active');
    document.body.style.overflow = '';
  }

  function reset(venueId, venueName, existing) {
    state.venueId = venueId || '';
    state.venueName = venueName || '';
    state.editingId = existing && existing.id ? existing.id : null;
    state.rating = existing ? Math.round(Number(existing.rating) || 0) : 0;
    state.photos = existing && Array.isArray(existing.photo_urls) ? existing.photo_urls.slice(0, 4) : [];
    document.getElementById('slReviewTitle').textContent = state.editingId ? 'Edit your review' : 'Write a review';
    document.getElementById('slReviewVenueLabel').textContent = venueName ? ((state.editingId ? 'Updating your review of ' : 'Reviewing ') + venueName) : '';
    paintStars(state.rating);
    document.getElementById('slRatingLabel').textContent = state.rating ? ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'][state.rating] : 'Tap to rate';
    document.getElementById('slReviewText').value = existing && existing.content ? existing.content : '';
    document.getElementById('slReviewCount').textContent = String(document.getElementById('slReviewText').value.length);
    document.getElementById('slReviewVisit').value = existing && existing.visit_date ? String(existing.visit_date).slice(0, 10) : '';
    document.getElementById('slReviewDishes').value = existing && existing.standout_dishes ? existing.standout_dishes.join(', ') : '';
    document.getElementById('slReviewComped').checked = !!(existing && existing.is_comped);
    document.getElementById('slReviewDiscover').checked = !!(existing && existing.discover_opt_in);
    document.getElementById('slReviewSubmit').disabled = state.rating < 1;
    document.getElementById('slReviewSubmit').textContent = state.editingId ? 'Save changes' : 'Post review';
    document.getElementById('slReviewStatus').textContent = '';
    renderPhotoPreview();
    checkMedia();
  }

  function renderPhotoPreview() {
    var host = document.getElementById('slReviewPhotoPreview');
    host.innerHTML = state.photos.map(function (url) {
      return '<img src="' + String(url).replace(/"/g, '') + '" alt="Selected review photo">';
    }).join('');
  }

  async function checkMedia() {
    var help = document.getElementById('slReviewPhotoHelp');
    var input = document.getElementById('slReviewPhotos');
    try {
      var cap = await window.SLApi.mediaCapability();
      if (cap && cap.enabled) {
        input.disabled = false;
        help.textContent = 'Add up to 4 photos from this visit. Photos are uploaded to your account.';
      } else {
        input.disabled = true;
        help.textContent = 'Photo upload is not available in this environment. You can still post a written review.';
      }
    } catch (_) {
      input.disabled = true;
      help.textContent = 'Photo upload is not available right now. You can still post a written review.';
    }
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function onPickPhotos(e) {
    var files = Array.prototype.slice.call(e.target.files || []).slice(0, 4 - state.photos.length);
    var status = document.getElementById('slReviewStatus');
    for (var i = 0; i < files.length; i++) {
      try {
        status.textContent = 'Uploading photo…';
        var data = await readFile(files[i]);
        var uploaded = await window.SLApi.uploadMedia({ kind: 'review', data: data });
        if (uploaded && uploaded.asset && uploaded.asset.url) state.photos.push(uploaded.asset.url);
      } catch (err) {
        status.textContent = err.message || 'Photo upload failed';
        return;
      }
    }
    status.textContent = '';
    renderPhotoPreview();
    e.target.value = '';
  }

  function dishesFromInput() {
    return document.getElementById('slReviewDishes').value.split(',').map(function (part) { return part.trim(); }).filter(Boolean).slice(0, 6);
  }

  async function submit() {
    var btn = document.getElementById('slReviewSubmit');
    var status = document.getElementById('slReviewStatus');
    if (!state.venueId || state.rating < 1) return;
    btn.disabled = true;
    btn.textContent = state.editingId ? 'Saving…' : 'Posting…';
    var body = {
      venue_id: state.venueId,
      rating: state.rating,
      content: document.getElementById('slReviewText').value.trim(),
      visit_date: document.getElementById('slReviewVisit').value || null,
      standout_dishes: dishesFromInput(),
      is_comped: document.getElementById('slReviewComped').checked,
      discover_opt_in: document.getElementById('slReviewDiscover').checked,
      photo_urls: state.photos
    };
    try {
      if (state.editingId) await window.SLApi.updateReview(state.editingId, body);
      else await window.SLApi.postReview(body);
      if (window.SLToast) window.SLToast(state.editingId ? 'Review updated' : 'Review posted', 2800, 'success');
      close();
      window.dispatchEvent(new CustomEvent('sl-review-posted', { detail: { venue_id: state.venueId } }));
    } catch (err) {
      if (err && err.status === 409) {
        status.textContent = 'You already reviewed this venue. Opening your review to edit.';
        try {
          var listed = await window.SLApi.reviewsForVenue(state.venueId);
          var mine = (listed.reviews || []).find(function (row) { return row.mine; });
          if (mine) reset(state.venueId, state.venueName, mine);
        } catch (_) {}
      } else {
        status.textContent = err.message || 'Could not save review';
        if (window.SLToast) window.SLToast(err.message || 'Could not save review', 2800, 'error');
      }
      btn.disabled = false;
      btn.textContent = state.editingId ? 'Save changes' : 'Post review';
    }
  }

  async function open(venueId, venueName, existing) {
    if (!window.SLApi.isLoggedIn()) {
      var trig = document.querySelector('.sl-auth-trigger');
      if (trig) trig.click();
      else if (window.SLToast) window.SLToast('Please sign in first');
      return;
    }
    if (!venueId) {
      if (window.SLToast) window.SLToast('No venue specified');
      return;
    }
    buildModal();
    var mine = existing || null;
    if (!mine) {
      try {
        var listed = await window.SLApi.reviewsForVenue(venueId);
        mine = (listed.reviews || []).find(function (row) { return row.mine; }) || null;
      } catch (_) {}
    }
    reset(venueId, venueName, mine);
    var m = document.getElementById('slReviewModal');
    m.classList.add('active');
    document.body.style.overflow = 'hidden';
    document.getElementById('slRatingStars').querySelector('button').focus();
  }

  function wireTriggers() {
    ['.btn-write-review', '[data-action="write-review"]', '[data-write-review]', '.write-review-btn', '[data-review-venue]'].forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (el) {
        if (el.dataset.slReviewWired) return;
        el.dataset.slReviewWired = '1';
        el.addEventListener('click', function (e) {
          var venueId = this.dataset.venueId || (this.closest('[data-venue-id]') && this.closest('[data-venue-id]').dataset.venueId) || document.body.dataset.venueId || '';
          var venueName = this.dataset.venueName || (this.closest('[data-venue-name]') && this.closest('[data-venue-name]').dataset.venueName) || document.body.dataset.venueName || '';
          if (!venueId) return;
          e.preventDefault();
          e.stopPropagation();
          open(venueId, venueName);
        }, true);
      });
    });
  }

  window.SLReviewModal = { open: open, wire: wireTriggers };
})();

/* === js/sl-plans-v2.js === */
/**
 * SceneLink — Plans V2 augmentations
 *
 * Adds to plan-with-friends.html (and related pages):
 *   1. Incoming plan-invite banner at top when SLApi.incomingPlanInvites() returns any
 *   2. Plan-detail modal (open via window.SLPlansV2.openDetail(planId))
 *      - Shows stops with delete button
 *      - Invite-by-username form
 *      - Accept/decline actions for invites
 *      - Share plan button (creates a post)
 *
 * Does NOT touch the existing demo plan cards or create-plan modal.
 */
(function () {
  'use strict';
    if (window.SL_CONNECTED_PLANS) return;

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    if (!window.SLApi) return;
    injectStyles();
    renderInvitesBanner();
    // Re-check when login completes
    window.addEventListener('sl-auth-ready', renderInvitesBanner);
    // Poll every 60s for new invites when on plan page
    if (/plan-with-friends/.test(location.pathname)) {
      setInterval(renderInvitesBanner, 60000);
    }
  });

  function injectStyles() {
    if (document.getElementById('sl-plans-v2-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-plans-v2-style';
    st.textContent = `
      .sl-invites-banner {
        max-width: 1100px; margin: 16px auto; padding: 0 20px;
      }
      .sl-invites-card {
        background: linear-gradient(135deg, rgba(212,175,55,0.12), rgba(212,175,55,0.04));
        border: 1px solid rgba(212,175,55,0.35); border-radius: 14px;
        padding: 16px 20px;
      }
      .sl-invites-card h3 {
        color: #D4AF37; margin: 0 0 12px; font-size: 16px; display:flex; align-items:center; gap:8px;
      }
      .sl-invite-row {
        display: flex; align-items: center; gap: 12px; padding: 8px 0;
        border-top: 1px solid rgba(255,255,255,0.06);
      }
      .sl-invite-row:first-of-type { border-top: 0; }
      .sl-invite-row img { width: 36px; height: 36px; border-radius: 50%; }
      .sl-invite-row .sl-invite-meta { flex: 1; min-width: 0; color: #fff; font-size: 14px; }
      .sl-invite-row .sl-invite-meta small { display:block; color: rgba(255,255,255,0.5); font-size: 12px; }
      .sl-invite-row button {
        background: transparent; border: 1px solid rgba(255,255,255,0.2); color: #fff;
        padding: 6px 12px; border-radius: 8px; font-size: 12px; cursor: pointer;
        margin-left: 6px; transition: all 0.15s;
      }
      .sl-invite-row button:hover { border-color: #D4AF37; color: #D4AF37; }
      .sl-invite-row button.primary {
        background: linear-gradient(135deg, #D4AF37, #b8860b); color: #000; border: 0; font-weight: 700;
      }

      #slPlanDetailModal .sl-plan-stops {
        display: flex; flex-direction: column; gap: 10px;
      }
      #slPlanDetailModal .sl-plan-stop {
        display: flex; gap: 12px; padding: 12px; background: rgba(255,255,255,0.04);
        border-radius: 10px; align-items: center;
      }
      #slPlanDetailModal .sl-plan-stop .sl-stop-order {
        background: #D4AF37; color: #000; width: 28px; height: 28px;
        border-radius: 50%; display: flex; align-items: center; justify-content: center;
        font-weight: 700; font-size: 13px; flex-shrink: 0;
      }
      #slPlanDetailModal .sl-plan-stop .sl-stop-meta { flex: 1; min-width: 0; }
      #slPlanDetailModal .sl-plan-stop .sl-stop-meta strong { color: #fff; display: block; }
      #slPlanDetailModal .sl-plan-stop .sl-stop-meta small { color: rgba(255,255,255,0.5); }
      #slPlanDetailModal .sl-plan-stop button {
        background: transparent; border: 0; color: #e57373; cursor: pointer;
      }
      #slPlanDetailModal .sl-plan-members {
        display: flex; flex-wrap: wrap; gap: 8px;
      }
      #slPlanDetailModal .sl-plan-member {
        display: flex; align-items: center; gap: 6px;
        background: rgba(255,255,255,0.05); padding: 4px 10px 4px 4px;
        border-radius: 16px; font-size: 12px; color: #fff;
      }
      #slPlanDetailModal .sl-plan-member img {
        width: 24px; height: 24px; border-radius: 50%;
      }
      #slPlanDetailModal .sl-invite-form {
        display: flex; gap: 8px; margin-top: 8px;
      }
      #slPlanDetailModal .sl-invite-form input {
        flex: 1; background: rgba(255,255,255,0.06);
        border: 1px solid rgba(255,255,255,0.1); color: #fff;
        padding: 8px 12px; border-radius: 8px; font-size: 13px;
      }
    `;
    document.head.appendChild(st);
  }

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function avatar(u) {
    if (!u) return (window.SL_AVATAR ? SL_AVATAR('?') : 'https://ui-avatars.com/api/?name=?&size=36&background=D4AF37&color=0a0a0a');
    if (u.avatar_url) return u.avatar_url;
    var n = u.display_name || u.username || '?';
    return (window.SL_AVATAR ? SL_AVATAR(n) : 'https://ui-avatars.com/api/?name=' + encodeURIComponent(n) +
      '&size=36&background=D4AF37&color=0a0a0a');
  }

  // ---------- Invites banner ----------
  function renderInvitesBanner() {
    if (!window.SLApi || !window.SLApi.isLoggedIn()) return;
    if (!/plan-with-friends/.test(location.pathname)) return;

    SLApi.incomingPlanInvites().then(function (r) {
      var invites = (r && r.invites) || [];
      var existing = document.getElementById('slInvitesBanner');
      if (existing) existing.remove();
      if (invites.length === 0) return;

      var banner = document.createElement('div');
      banner.className = 'sl-invites-banner';
      banner.id = 'slInvitesBanner';
      banner.innerHTML =
        '<div class="sl-invites-card">' +
        '<h3><i class="fas fa-envelope-open-text"></i> ' +
          invites.length + ' plan invite' + (invites.length === 1 ? '' : 's') + '</h3>' +
        invites.map(function (inv) {
          var u = { display_name: inv.inviter_display_name, username: inv.inviter_username, avatar_url: inv.inviter_avatar_url };
          return (
            '<div class="sl-invite-row" data-invite-id="' + esc(inv.invite_id || inv.id) + '" data-plan-id="' + esc(inv.plan_id) + '">' +
            '  <img src="' + esc(avatar(u)) + '" alt="">' +
            '  <div class="sl-invite-meta">' +
            '    <strong>' + esc(inv.plan_name || 'A plan') + '</strong>' +
            '    <small>from ' + esc(u.display_name || u.username || 'someone') + (inv.plan_date ? ' · ' + esc(inv.plan_date) : '') + '</small>' +
            '  </div>' +
            '  <button class="primary" data-act="accept">Accept</button>' +
            '  <button data-act="decline">Decline</button>' +
            '</div>'
          );
        }).join('') +
        '</div>';

      // Insert after the hero section (before #pwfPlansSection)
      var anchor = document.getElementById('pwfPlansSection') || document.querySelector('main') || document.body;
      anchor.parentNode.insertBefore(banner, anchor);

      banner.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var row = this.closest('.sl-invite-row');
          var act = this.dataset.act;
          var planId = row.dataset.planId;
          var inviteId = row.dataset.inviteId;
          this.disabled = true;
          this.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
          var fn = act === 'accept' ? SLApi.acceptPlanInvite : SLApi.declinePlanInvite;
          fn.call(SLApi, planId, inviteId).then(function () {
            if (window.SLToast) window.SLToast(act === 'accept' ? 'Joined plan 🎉' : 'Invite declined', 2500, act === 'accept' ? 'success' : null);
            row.remove();
            // If empty, remove banner
            if (!banner.querySelector('.sl-invite-row')) banner.remove();
          }).catch(function (e) {
            if (window.SLToast) window.SLToast(e.message || 'Failed', 2800, 'error');
            btn.disabled = false;
            btn.textContent = act === 'accept' ? 'Accept' : 'Decline';
          });
        });
      });
    }).catch(function () {});
  }

  // ---------- Plan-detail modal ----------
  function buildPlanDetailModal() {
    if (document.getElementById('slPlanDetailModal')) return;
    var m = document.createElement('div');
    m.id = 'slPlanDetailModal';
    m.className = 'sl-modal-overlay';
    m.innerHTML =
      '<div class="sl-modal" style="max-width:600px;">' +
      '  <div class="sl-modal-header">' +
      '    <h2 id="slPlanDetailTitle">Plan</h2>' +
      '    <button class="sl-modal-close" data-close="slPlanDetailModal"><i class="fas fa-times"></i></button>' +
      '  </div>' +
      '  <div class="sl-modal-body" id="slPlanDetailBody">' +
      '    <div style="text-align:center;padding:40px;"><i class="fas fa-spinner fa-spin"></i></div>' +
      '  </div>' +
      '  <div class="sl-modal-footer">' +
      '    <button class="sl-btn sl-btn-secondary" id="slPlanShareBtn"><i class="fas fa-share"></i> Share to Feed</button>' +
      '    <button class="sl-btn sl-btn-primary" data-close="slPlanDetailModal">Close</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(m);

    m.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () {
        m.classList.remove('active');
        document.body.style.overflow = '';
      });
    });

    document.getElementById('slPlanShareBtn').addEventListener('click', function () {
      var pid = m.dataset.planId;
      if (!pid) return;
      var btn = this;
      btn.disabled = true;
      SLApi.sharePlan(pid).then(function () {
        if (window.SLToast) window.SLToast('Plan shared to your feed', 2500, 'success');
      }).catch(function (e) {
        if (window.SLToast) window.SLToast(e.message || 'Share failed', 2500, 'error');
      }).finally(function () { btn.disabled = false; });
    });
  }

  function openDetail(planId) {
    if (!SLApi.isLoggedIn()) {
      var trig = document.querySelector('.sl-auth-trigger');
      if (trig) trig.click();
      return;
    }
    buildPlanDetailModal();
    var m = document.getElementById('slPlanDetailModal');
    m.dataset.planId = planId;
    m.classList.add('active');
    document.body.style.overflow = 'hidden';
    loadPlan(planId);
  }

  function loadPlan(planId) {
    var body = document.getElementById('slPlanDetailBody');
    body.innerHTML = '<div style="text-align:center;padding:40px;"><i class="fas fa-spinner fa-spin"></i></div>';
    SLApi.planById(planId).then(function (r) {
      var p = (r && r.plan) || r;
      if (!p) throw new Error('No plan');

      document.getElementById('slPlanDetailTitle').textContent = p.name || 'Plan';

      var stops = p.stops || [];
      var members = p.members || [];
      var invites = p.invites || [];

      var html = '';
      if (p.date) html += '<div style="color:rgba(255,255,255,0.6);font-size:13px;margin-bottom:12px;"><i class="far fa-calendar"></i> ' + esc(p.date) + '</div>';
      if (p.description) html += '<p style="color:#ddd;margin-bottom:16px;">' + esc(p.description) + '</p>';

      // Members
      if (members.length > 0) {
        html += '<div style="margin-bottom:18px;"><div style="font-size:12px;text-transform:uppercase;color:#D4AF37;margin-bottom:8px;letter-spacing:0.5px;">Members (' + members.length + ')</div>';
        html += '<div class="sl-plan-members">';
        members.forEach(function (mem) {
          html += '<div class="sl-plan-member"><img src="' + esc(avatar(mem)) + '"> ' + esc(mem.display_name || mem.username || 'User') + '</div>';
        });
        html += '</div></div>';
      }

      // Pending invites
      if (invites.length > 0) {
        html += '<div style="margin-bottom:18px;"><div style="font-size:12px;text-transform:uppercase;color:rgba(255,255,255,0.4);margin-bottom:8px;letter-spacing:0.5px;">Pending Invites (' + invites.length + ')</div>';
        html += '<div class="sl-plan-members">';
        invites.forEach(function (inv) {
          var u = { display_name: inv.display_name || inv.invitee_display_name, username: inv.username || inv.invitee_username, avatar_url: inv.avatar_url || inv.invitee_avatar_url };
          html += '<div class="sl-plan-member" style="opacity:0.6;"><img src="' + esc(avatar(u)) + '"> ' + esc(u.display_name || u.username || 'User') + ' <small style="margin-left:4px;color:#888;">pending</small></div>';
        });
        html += '</div></div>';
      }

      // Invite form
      html += '<div style="margin-bottom:18px;"><div style="font-size:12px;text-transform:uppercase;color:#D4AF37;margin-bottom:8px;letter-spacing:0.5px;">Invite Someone</div>';
      html += '<div class="sl-invite-form"><input type="text" id="slInviteUsername" placeholder="@username" autocomplete="off"><button class="sl-btn sl-btn-primary" id="slInviteSendBtn" style="padding:8px 14px;"><i class="fas fa-paper-plane"></i></button></div></div>';

      // Stops
      html += '<div style="font-size:12px;text-transform:uppercase;color:#D4AF37;margin-bottom:8px;letter-spacing:0.5px;">Stops (' + stops.length + ')</div>';
      if (stops.length === 0) {
        html += '<p style="color:rgba(255,255,255,0.4);font-size:13px;">No stops yet. Use "Add to Plan" on any venue page to build out the itinerary.</p>';
      } else {
        html += '<div class="sl-plan-stops">';
        stops.forEach(function (s, i) {
          html += '<div class="sl-plan-stop" data-stop-id="' + esc(s.id) + '">' +
            '  <div class="sl-stop-order">' + (s.sort_order || (i + 1)) + '</div>' +
            '  <div class="sl-stop-meta">' +
            '    <strong>' + esc(s.venue_name || 'Venue') + '</strong>' +
            (s.venue_neighborhood ? '<small>' + esc(s.venue_neighborhood) + '</small>' : '') +
            (s.arrival_time ? '<small><i class="far fa-clock"></i> ' + esc(s.arrival_time) + '</small>' : '') +
            (s.notes ? '<small style="display:block;margin-top:4px;color:rgba(255,255,255,0.7);">' + esc(s.notes) + '</small>' : '') +
            '  </div>' +
            (p.is_owner !== false ? '  <button data-del-stop="' + esc(s.id) + '" title="Remove"><i class="fas fa-trash"></i></button>' : '') +
            '</div>';
        });
        html += '</div>';
      }

      body.innerHTML = html;

      // Wire invite send
      var inviteBtn = document.getElementById('slInviteSendBtn');
      var inviteInput = document.getElementById('slInviteUsername');
      if (inviteBtn && inviteInput) {
        function doInvite() {
          var uname = inviteInput.value.trim().replace(/^@/, '');
          if (!uname) return;
          inviteBtn.disabled = true;
          inviteBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
          SLApi.invitePlan(planId, { username: uname }).then(function () {
            if (window.SLToast) window.SLToast('Invite sent to @' + uname, 2500, 'success');
            inviteInput.value = '';
            loadPlan(planId);
          }).catch(function (e) {
            if (window.SLToast) window.SLToast(e.message || 'Could not invite', 2800, 'error');
          }).finally(function () {
            inviteBtn.disabled = false;
            inviteBtn.innerHTML = '<i class="fas fa-paper-plane"></i>';
          });
        }
        inviteBtn.addEventListener('click', doInvite);
        inviteInput.addEventListener('keypress', function (e) { if (e.key === 'Enter') doInvite(); });
      }

      // Wire delete stop
      body.querySelectorAll('[data-del-stop]').forEach(function (b) {
        b.addEventListener('click', function () {
          var stopId = this.dataset.delStop;
          if (!confirm('Remove this stop?')) return;
          SLApi.deleteStop(planId, stopId).then(function () {
            if (window.SLToast) window.SLToast('Stop removed');
            loadPlan(planId);
          }).catch(function (e) {
            if (window.SLToast) window.SLToast(e.message || 'Failed', 2800, 'error');
          });
        });
      });
    }).catch(function (e) {
      body.innerHTML = '<div style="text-align:center;padding:40px;color:#e57373;">Could not load plan</div>';
    });
  }

  window.SLPlansV2 = {
    openDetail: openDetail,
    refreshInvites: renderInvitesBanner
  };
})();

/* === js/sl-user-search.js === */
/**
 * SceneLink — Site-wide User Search + Public Profile viewer
 *
 * Adds a search icon to every page header that opens a lightweight
 * dropdown for finding other users by username/display_name.
 * Clicking a user opens a public-profile modal showing their bio + friendship status,
 * with Add Friend / Message / View Profile actions.
 */
(function () {
  'use strict';
  if (window.__slUserSearchLoaded) return;
  window.__slUserSearchLoaded = true;
  var session, epoch = 0, searchSerial = 0, profileSerial = 0, searchTimer, returnFocus, previousOverflow;
  var uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    if (!window.SLApi) return;
    injectStyles();
    refreshSession();
    ['sl-auth-ready', 'sl-auth-change', 'sl-auth-changed'].forEach(function (name) {
      window.addEventListener(name, function () { refreshSession(true); });
      document.addEventListener(name, function () { refreshSession(true); });
    });
    window.addEventListener('storage', function (event) {
      if (event.key === 'sl_jwt_token' || event.key === null) refreshSession(true);
    });
    window.addEventListener('sl:explicit-modal', function () {
      closeSearch(); closePublicProfile();
    });
    document.addEventListener('click', function (event) {
      var wrap = document.querySelector('.sl-usearch-wrap');
      if (wrap && !wrap.contains(event.target)) closeSearch();
    });
    document.addEventListener('keydown', function (event) {
      var modal = document.getElementById('slPublicProfile');
      if (event.key === 'Escape') { closeSearch(); closePublicProfile(); }
      if (modal && event.key === 'Tab') {
        var controls = Array.from(modal.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled)'));
        var first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });
    setTimeout(tryInject, 1500);
  });

  function injectStyles() {
    if (document.getElementById('sl-usearch-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-usearch-style';
    st.textContent = `
      .sl-usearch-wrap { position: relative; display: inline-block; margin-right: 10px; vertical-align: middle; }
      .sl-usearch-btn {
        background: transparent; border: 1px solid rgba(255,255,255,0.14);
        color: #fff; width: 40px; height: 40px; border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        cursor: pointer; transition: all 0.2s;
      }
      .sl-usearch-btn:hover { border-color: #D4AF37; color: #D4AF37; }
      .sl-usearch-panel {
        position: absolute; top: 48px; right: 0;
        width: 340px; max-width: 92vw;
        background: #141414; border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px; padding: 12px;
        box-shadow: 0 12px 40px rgba(0,0,0,0.6);
        display: none; z-index: 99989;
      }
      .sl-usearch-panel.open { display: block; }
      .sl-usearch-panel input {
        width: 100%; background: rgba(255,255,255,0.06);
        border: 1px solid rgba(255,255,255,0.1); color: #fff;
        padding: 10px 12px; border-radius: 8px; font-size: 14px;
      }
      .sl-usearch-panel input:focus { outline: none; border-color: #D4AF37; }
      .sl-usearch-results {
        max-height: 340px; overflow-y: auto; margin-top: 8px;
      }
      .sl-usearch-row {
        display: flex; gap: 10px; padding: 8px 10px; border-radius: 8px; cursor: pointer;
        width: 100%; border: 0; background: transparent; text-align: left; color: inherit;
      }
      .sl-usearch-row:hover { background: rgba(255,255,255,0.04); }
      .sl-usearch-avatar { width: 36px; height: 36px; border-radius: 50%; flex-shrink: 0; }
      .sl-usearch-row:focus-visible, #slPublicProfile button:focus-visible, #slPublicProfile a:focus-visible { outline: 2px solid #D4AF37; outline-offset: 3px; }
      .sl-pp-initial { display: inline-flex; align-items: center; justify-content: center; color: #D4AF37; background: #222; font-weight: 700; }
      .sl-usearch-row .sl-usearch-meta { flex: 1; min-width: 0; font-size: 13px; }
      .sl-usearch-row .sl-usearch-meta strong { color: #fff; display: block; }
      .sl-usearch-row .sl-usearch-meta small { color: #888; }
      .sl-usearch-empty { text-align: center; padding: 20px; color: rgba(255,255,255,0.4); font-size: 13px; }

      #slPublicProfile .sl-pp-cover {
        height: 120px; background: linear-gradient(135deg, #D4AF37 0%, #b8860b 100%);
        border-radius: 12px 12px 0 0; margin: -24px -24px 0;
      }
      #slPublicProfile .sl-pp-avatar {
        width: 88px; height: 88px; border-radius: 50%; border: 4px solid #141414;
        margin-top: -44px; background: #0a0a0a;
      }
      #slPublicProfile .sl-pp-stats {
        display: grid; grid-template-columns: repeat(2,1fr); gap: 12px;
        margin: 16px 0; padding: 12px; background: rgba(255,255,255,0.04);
        border-radius: 10px; text-align: center;
      }
      #slPublicProfile .sl-pp-stat strong { color: #D4AF37; font-size: 18px; display: block; }
      #slPublicProfile .sl-pp-stat small { color: rgba(255,255,255,0.6); font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
      #slPublicProfile .sl-pp-actions {
        display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px;
      }
      #slPublicProfile .sl-pp-actions button { flex: 1; }
    `;
    document.head.appendChild(st);
  }

  function esc(value) { return value == null ? '' : String(value).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function token() { try { return window.SLApi && window.SLApi.getToken ? window.SLApi.getToken() || '' : localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; } }
  function current(ticket) { return ticket.epoch === epoch && ticket.session === session && ticket.session === token(); }
  function refreshSession(force) {
    var next = token();
    if (force || next !== session) {
      session = next; epoch++; searchSerial++; clearTimeout(searchTimer);
      closePublicProfile();
      var wrap = document.querySelector('.sl-usearch-wrap'); if (wrap) wrap.remove();
    }
    tryInject();
  }
  function avatarHTML(user, className) {
    var value = user.avatar_url, url;
    try { url = typeof value === 'string' && value.length <= 2048 ? new URL(value) : null; } catch (_) { url = null; }
    if (url && url.protocol === 'https:' && !url.username && !url.password) return '<img class="' + className + '" src="' + esc(url.href) + '" alt="" referrerpolicy="no-referrer">';
    return '<span class="' + className + ' sl-pp-initial" aria-hidden="true">' + esc(String(user.display_name || user.username || '?').trim().slice(0, 1).toUpperCase()) + '</span>';
  }
  function closeSearch() {
    var panel = document.getElementById('slUSearchPanel'), button = document.getElementById('slUSearchBtn');
    if (panel) panel.classList.remove('open'); if (button) button.setAttribute('aria-expanded', 'false');
  }
  function resetSearch() {
    searchSerial++; clearTimeout(searchTimer); closeSearch();
    var input = document.getElementById('slUSearchInput'), results = document.getElementById('slUSearchResults');
    if (input) input.value = '';
    if (results) results.innerHTML = '<div class="sl-usearch-empty">Type at least 2 characters</div>';
  }
  function tryInject() {
    if (!window.SLApi || !token()) return;
    if (document.querySelector('.sl-usearch-wrap')) return;
    var trigger = document.querySelector('.sl-bell-wrap') || document.querySelector('.nav-right .sl-auth-trigger') || document.querySelector('.nav-right button');
    if (!trigger || !trigger.parentElement) return;
    var wrap = document.createElement('div'); wrap.className = 'sl-usearch-wrap';
    wrap.innerHTML = '<button type="button" class="sl-usearch-btn" id="slUSearchBtn" aria-label="Find people" aria-expanded="false" aria-controls="slUSearchPanel"><i class="fas fa-search" aria-hidden="true"></i></button>' +
      '<div class="sl-usearch-panel" id="slUSearchPanel"><input type="search" id="slUSearchInput" aria-label="Search people by username" placeholder="Search people by username…" maxlength="80" autocomplete="off">' +
      '<div class="sl-usearch-results" id="slUSearchResults" role="status" aria-live="polite"><div class="sl-usearch-empty">Type at least 2 characters</div></div></div>';
    trigger.parentElement.insertBefore(wrap, trigger);
    var button = wrap.querySelector('#slUSearchBtn'), panel = wrap.querySelector('#slUSearchPanel'), input = wrap.querySelector('#slUSearchInput'), results = wrap.querySelector('#slUSearchResults');
    button.addEventListener('click', function (event) {
      event.stopPropagation(); if (token() !== session) { refreshSession(); return; }
      panel.classList.toggle('open'); button.setAttribute('aria-expanded', String(panel.classList.contains('open')));
      if (panel.classList.contains('open')) input.focus();
    });
    function search() {
      if (token() !== session) { refreshSession(); return; }
      var query = input.value.trim(), ticket = { epoch: epoch, session: session, serial: ++searchSerial };
      clearTimeout(searchTimer);
      function valid() { return current(ticket) && ticket.serial === searchSerial && wrap.isConnected && input.value.trim() === query; }
      if (query.replace(/^@/, '').length < 2) { results.innerHTML = '<div class="sl-usearch-empty">Type at least 2 characters</div>'; return; }
      results.innerHTML = '<div class="sl-usearch-empty">Searching people…</div>';
      searchTimer = setTimeout(function () {
        if (!valid()) return;
        Promise.resolve().then(function () { if (valid()) return window.SLApi.searchUsers(query, 10); }).then(function (response) {
          if (!valid()) return;
          var users = response && (response.results || response.users);
          if (!Array.isArray(users) || users.some(function (u) { return !u || !uuid.test(u.id || ''); })) throw new Error('People search returned an incomplete response.');
          results.innerHTML = users.length ? users.map(function (u) {
            return '<button type="button" class="sl-usearch-row" data-user="' + esc(u.id) + '">' + avatarHTML(u, 'sl-usearch-avatar') + '<span class="sl-usearch-meta"><strong>' + esc(u.display_name || u.username || 'SceneLink member') + '</strong><small>' + esc(u.username ? '@' + u.username : '') + '</small></span></button>';
          }).join('') : '<div class="sl-usearch-empty">No visible matches. Try an exact @username.</div>';
          results.querySelectorAll('[data-user]').forEach(function (row) { row.addEventListener('click', function () { if (valid()) { closeSearch(); openPublicProfile(row.dataset.user); } }); });
        }).catch(function () {
          if (!valid()) return;
          results.innerHTML = '<div class="sl-usearch-empty">People search could not be loaded. <button type="button">Retry search</button></div>';
          results.querySelector('button').addEventListener('click', search);
        });
      }, 280);
    }
    input.addEventListener('input', search);
  }

  // This modal owns its actions. Legacy decorators must not perform additional
  // profile reads or attach actions whose identity/session has already changed.
  function buildPublicProfile() {
    var modal = document.getElementById('slPublicProfile'); if (modal) return modal;
    modal = document.createElement('div'); modal.id = 'slPublicProfile'; modal.className = 'sl-modal-overlay';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'slPPTitle');
    modal.innerHTML = '<div class="sl-modal" style="max-width:460px;"><div class="sl-modal-header"><h2 id="slPPTitle">Profile</h2><button type="button" class="sl-modal-close" data-close="slPublicProfile" aria-label="Close profile"><i class="fas fa-times" aria-hidden="true"></i></button></div><div class="sl-modal-body" id="slPPBody" data-sl-profile-managed="true" style="padding-top:24px;"></div></div>';
    modal.querySelector('[data-close]').addEventListener('click', closePublicProfile);
    modal.addEventListener('click', function (event) { if (event.target === modal) closePublicProfile(); });
    document.body.appendChild(modal); return modal;
  }
  function closePublicProfile() {
    profileSerial++;
    var modal = document.getElementById('slPublicProfile');
    if (!modal) return;
    modal.remove(); document.body.style.overflow = previousOverflow || ''; previousOverflow = undefined;
    if (returnFocus && returnFocus.isConnected) returnFocus.focus(); returnFocus = null;
  }
  function profileCurrent(context) { return current(context) && context.serial === profileSerial && context.modal.isConnected && context.modal.classList.contains('active'); }
  function statusHTML(message) { return '<p id="slPPStatus" role="status" aria-live="polite">' + esc(message || '') + '</p>'; }
  function openPublicProfile(identifier, confirmation) {
    if (!window.SLApi) return;
    if (token() !== session) refreshSession();
    var modal = buildPublicProfile(), body = modal.querySelector('#slPPBody');
    if (!modal.classList.contains('active')) { returnFocus = document.activeElement; previousOverflow = document.body.style.overflow; }
    modal.classList.add('active'); document.body.style.overflow = 'hidden';
    var context = { epoch: epoch, session: session, serial: ++profileSerial, modal: modal, body: body, busy: false };
    body.innerHTML = '<p role="status">Loading profile…</p>' + statusHTML(confirmation);
    modal.querySelector('[data-close]').focus();
    return Promise.resolve().then(function () { if (profileCurrent(context)) return window.SLApi.userByIdentifier(identifier); }).then(function (response) {
      if (!profileCurrent(context)) return;
      var user = response && response.user, relation = response && response.friendship_status;
      if (!user || !uuid.test(user.id || '') || (uuid.test(identifier) && user.id.toLowerCase() !== identifier.toLowerCase()) || typeof response.can_view !== 'boolean' || typeof response.is_me !== 'boolean' ||
          (relation && (!uuid.test(relation.id || '') || !['accepted', 'pending', 'declined'].includes(relation.status) || relation.status === 'pending' && !['incoming', 'outgoing'].includes(relation.direction)))) throw new Error('Profile returned an incomplete response. Please retry.');
      context.user = user; context.profile = response;
      var counts = response.can_view ? [['post_count', 'Posts'], ['friend_count', 'Friends']].filter(function (item) { return Number.isSafeInteger(user[item[0]]) && user[item[0]] >= 0; }) : [];
      body.innerHTML = '<div class="sl-pp-cover"></div>' + avatarHTML(user, 'sl-pp-avatar') + '<h2 style="color:#fff;margin:8px 0 2px;">' + esc(user.display_name || user.username || 'SceneLink member') + '</h2>' +
        '<div class="sl-pp-username" style="color:rgba(255,255,255,0.5);font-size:13px;margin-bottom:4px;">' + esc(user.username ? '@' + user.username : '') + '</div>' +
        (response.can_view && user.bio ? '<p style="color:#ccc;font-size:14px;margin:8px 0;line-height:1.5;">' + esc(user.bio) + '</p>' : '') +
        (!response.can_view ? '<p>This profile is private. An accepted friendship is required to see shared details.</p>' : '') +
        (counts.length ? '<div class="sl-pp-stats">' + counts.map(function (item) { return '<div class="sl-pp-stat"><strong>' + user[item[0]] + '</strong><small>' + item[1] + '</small></div>'; }).join('') + '</div>' : '') +
        renderActions(context) + statusHTML(confirmation) + '<p><a href="/profile?u=' + encodeURIComponent(user.id) + '">View ' + (response.is_me ? 'my' : 'full') + ' profile</a></p>';
      body.querySelectorAll('[data-pp-act]').forEach(function (button) { button.addEventListener('click', function () { act(context, button.dataset.ppAct); }); });
    }).catch(function (error) {
      if (!profileCurrent(context)) return;
      body.innerHTML = '<p role="alert">' + esc(error && error.message || 'Could not load profile.') + '</p>' + statusHTML(confirmation) + '<button type="button" data-profile-retry>Retry profile</button>';
      body.querySelector('[data-profile-retry]').addEventListener('click', function () { if (profileCurrent(context)) openPublicProfile(identifier, confirmation); });
    });
  }
  function actionButton(action, label) { return '<button type="button" class="sl-btn sl-btn-secondary" data-pp-act="' + action + '">' + label + '</button>'; }
  function renderActions(context) {
    var profile = context.profile, relation = profile.friendship_status, actions = '';
    if (profile.is_me) return '';
    if (!context.session) return '<button type="button" class="sl-auth-trigger sl-btn sl-btn-primary">Sign in to connect</button>';
    if (relation && relation.status === 'accepted') actions += actionButton('remove', 'Remove Friend');
    else if (relation && relation.status === 'pending' && relation.direction === 'incoming') actions += actionButton('accept', 'Accept Request') + actionButton('decline', 'Decline');
    else if (relation && relation.status === 'pending' && relation.direction === 'outgoing') actions += actionButton('cancel', 'Cancel Request');
    else actions += actionButton('request', 'Add Friend');
    if (profile.can_message === true) actions += actionButton('message', 'Message');
    else if (profile.message_request === true) actions += actionButton('message', 'Message request');
    actions += actionButton('block', 'Block');
    return '<div class="sl-pp-actions">' + actions + '</div>' + (profile.can_message === true || profile.message_request === true ? '' : '<p>Messaging is unavailable under the current privacy settings.</p>');
  }
  function confirmationFor(action, result, context) {
    var user = context.user, relation = context.profile.friendship_status;
    function unconfirmed() { throw new Error('The service did not confirm this change. Reload the profile before trying again.'); }
    if (!result || typeof result !== 'object') return unconfirmed();
    if (action === 'request') {
      if (!uuid.test(result.friendship_id || '')) return unconfirmed();
      if (result.status === 'accepted') return 'You are already friends.';
      if (result.status !== 'pending' || !['incoming', 'outgoing'].includes(result.direction)) return unconfirmed();
      return result.direction === 'incoming' ? 'This member already sent you a request. Accept it to become friends.' : 'Friend request sent. It is pending until this member accepts.';
    }
    if (action === 'accept' || action === 'decline') {
      if (!relation || result.friendship_id !== relation.id || result.status !== (action === 'accept' ? 'accepted' : 'declined')) return unconfirmed();
      return action === 'accept' ? 'Friend request accepted.' : 'Request declined.';
    }
    if (action === 'cancel' || action === 'remove') {
      if (result.removed !== true || result.user_id !== user.id) return unconfirmed();
      return action === 'cancel' ? 'Request cancelled.' : 'Friend removed.';
    }
    if (action === 'block' && result.success === true && result.blocked_id === user.id) return 'Member blocked. Any friendship has ended.';
    return unconfirmed();
  }
  function act(context, action) {
    if (token() !== session) { refreshSession(); return; }
    if (!profileCurrent(context) || !context.session || context.busy) return;
    if (action === 'message') {
      if (context.profile.can_message === true || context.profile.message_request === true) { closePublicProfile(); window.location.href = '/messages?to=' + encodeURIComponent(context.user.id); }
      return;
    }
    if (['remove', 'cancel', 'block'].includes(action) && !window.confirm(action === 'block' ? 'Block this member? This ends any friendship and prevents contact.' : action === 'cancel' ? 'Cancel this pending friend request?' : 'Remove this friendship?')) return;
    if (!profileCurrent(context)) return;
    var relation = context.profile.friendship_status, api = window.SLApi, id = context.user.id;
    var methods = { request: ['sendFriendRequest', { user_id: id }], accept: ['acceptFriend', relation && relation.id], decline: ['declineFriend', relation && relation.id], cancel: ['removeFriend', id], remove: ['removeFriend', id], block: ['blockUser', id] };
    var operation = methods[action]; if (!operation) return;
    context.busy = true;
    var controls = context.body.querySelectorAll('[data-pp-act]'); controls.forEach(function (button) { button.disabled = true; });
    context.body.querySelector('#slPPStatus').textContent = 'Saving your choice…';
    Promise.resolve().then(function () { if (profileCurrent(context)) return api[operation[0]](operation[1]); }).then(function (result) {
      if (!profileCurrent(context)) return;
      var message = confirmationFor(action, result, context);
      if (window.SLToast) window.SLToast(message, 3000, 'success');
      if (action === 'block') { resetSearch(); closePublicProfile(); }
      else openPublicProfile(id, message);
    }).catch(function (error) {
      if (!profileCurrent(context)) return;
      var message = error && error.message || 'Could not save your choice. Please retry.';
      context.body.querySelector('#slPPStatus').textContent = message;
      if (window.SLToast) window.SLToast(message, 3000, 'error');
    }).finally(function () {
      context.busy = false;
      if (profileCurrent(context)) controls.forEach(function (button) { button.disabled = false; });
    });
  }
  window.SLUserSearch = { openProfile: openPublicProfile };
})();

/* === js/sl-phase6e-actions.js === */
/* ============================================================
   SceneLink Phase 6E — UI for the three closed gaps
   - rename_list  → ✏️ button on each owned list card on profile.html
   - delete_checkin → 🗑 button on each check-in card on profile.html
   - block / unblock → button in the public profile modal (sl-user-search)
   - blocked-list view → "Blocked users" section in account-settings (lazy loaded)
   ============================================================
   Self-contained, idempotent, defensive. Runs after DOM ready on every page.
   ============================================================ */
(function () {
  'use strict';

  if (window.__sl_phase6e_loaded__) return;
  window.__sl_phase6e_loaded__ = true;

  // -------------------------------------------------------------
  // 1. Extend SLApi with the three new endpoints (idempotent)
  // -------------------------------------------------------------
  function extendApi() {
    if (!window.SLApi) return false;
    var Api = window.SLApi;

    // Reuse the API base + auth helpers via SLApi internals; if not exposed,
    // build a minimal request shim that mirrors the rest of sl-api.js style.
    var API_BASE = (window.SLConfig && (window.SLConfig.API_BASE_URL || window.SLConfig.API_URL)) ||
                   (window.SL_API_BASE) || '/api';

    function getToken() {
      try {
        return (Api.getToken && Api.getToken()) ||
               localStorage.getItem('sl_auth_token') ||
               localStorage.getItem('sl_jwt_token') ||
               null;
      } catch (_) { return null; }
    }

    function req(path, opts) {
      opts = opts || {};
      var headers = { 'Accept': 'application/json' };
      if (opts.body) headers['Content-Type'] = 'application/json';
      var tok = getToken();
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
      return fetch(API_BASE + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: 'omit'
      }).then(function (r) {
        return r.text().then(function (t) {
          var data = null;
          try { data = t ? JSON.parse(t) : null; } catch(_){ data = { _raw: t }; }
          if (!r.ok) {
            var err = new Error((data && data.error) || ('HTTP ' + r.status));
            err.status = r.status;
            err.data = data;
            throw err;
          }
          return data;
        });
      });
    }

    if (!Api.renameList) {
      Api.renameList = function (listId, fields) {
        // fields: { name?, description? }
        return req('/lists/' + encodeURIComponent(listId), {
          method: 'PATCH',
          body: fields || {}
        });
      };
    }
    if (!Api.deleteCheckin) {
      Api.deleteCheckin = function (checkinId) {
        return req('/checkins/' + encodeURIComponent(checkinId), {
          method: 'DELETE'
        });
      };
    }
    if (!Api.blockUser) {
      Api.blockUser = function (userId, reason) {
        return req('/users/' + encodeURIComponent(userId) + '/block', {
          method: 'POST',
          body: { reason: reason || null }
        });
      };
    }
    if (!Api.unblockUser) {
      Api.unblockUser = function (userId) {
        return req('/users/' + encodeURIComponent(userId) + '/block', {
          method: 'DELETE'
        });
      };
    }
    if (!Api.listBlocked) {
      Api.listBlocked = function () {
        return req('/users/blocked');
      };
    }
    return true;
  }

  // -------------------------------------------------------------
  // 2. Tiny toast helper (uses SLToast if present, else console)
  // -------------------------------------------------------------
  function toast(msg, kind) {
    if (window.SLToast) { window.SLToast(msg, 2400, kind || 'success'); return; }
    if (window.SLNotifications && window.SLNotifications.success && (!kind || kind === 'success')) {
      window.SLNotifications.success(msg); return;
    }
    if (window.SLNotifications && window.SLNotifications.error && kind === 'error') {
      window.SLNotifications.error(msg); return;
    }
    // last-resort visible toast
    var el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);' +
      'background:' + (kind === 'error' ? '#7a1f1f' : '#1f5e3a') + ';' +
      'color:#fff;padding:10px 16px;border-radius:8px;font-size:14px;z-index:99999;' +
      'box-shadow:0 4px 12px rgba(0,0,0,0.4);font-family:Inter,system-ui,sans-serif;';
    document.body.appendChild(el);
    setTimeout(function(){ el.style.transition='opacity .3s'; el.style.opacity='0'; }, 1900);
    setTimeout(function(){ el.remove(); }, 2400);
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  // -------------------------------------------------------------
  // 3. Generic confirm/prompt modals (small, themed)
  // -------------------------------------------------------------
  function confirmModal(title, body, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var ov = document.createElement('div');
      ov.className = 'sl-p6e-overlay';
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:99998;display:flex;align-items:center;justify-content:center;padding:20px;';
      ov.innerHTML =
        '<div style="background:#141414;border:1px solid rgba(212,175,55,0.25);border-radius:14px;max-width:420px;width:100%;padding:24px;font-family:Inter,system-ui,sans-serif;color:#fff;">' +
          '<h3 style="color:#D4AF37;margin:0 0 8px;font-size:18px;">' + escHtml(title) + '</h3>' +
          '<div style="color:rgba(255,255,255,0.75);font-size:14px;line-height:1.5;margin:0 0 20px;">' + (body || '') + '</div>' +
          '<div style="display:flex;gap:10px;justify-content:flex-end;">' +
            '<button data-act="cancel" style="background:transparent;border:1px solid rgba(255,255,255,0.18);color:rgba(255,255,255,0.8);padding:9px 16px;border-radius:8px;font-weight:600;cursor:pointer;">' + escHtml(opts.cancelText || 'Cancel') + '</button>' +
            '<button data-act="ok" style="background:' + (opts.danger ? '#b3261e' : 'linear-gradient(135deg,#D4AF37,#b8860b)') + ';color:' + (opts.danger ? '#fff' : '#000') + ';border:0;padding:9px 18px;border-radius:8px;font-weight:700;cursor:pointer;">' + escHtml(opts.okText || 'Confirm') + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(ov);
      function close(val) { ov.remove(); resolve(val); }
      ov.querySelector('[data-act="cancel"]').addEventListener('click', function(){ close(false); });
      ov.querySelector('[data-act="ok"]').addEventListener('click', function(){ close(true); });
      ov.addEventListener('click', function(e){ if (e.target === ov) close(false); });
    });
  }

  function promptModal(title, body, fields, opts) {
    opts = opts || {};
    // fields: [{ name, label, value, maxLength, multiline }]
    return new Promise(function (resolve) {
      var ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:99998;display:flex;align-items:center;justify-content:center;padding:20px;';
      var inputsHtml = fields.map(function (f, i) {
        var cap = f.maxLength ? ' maxlength="' + f.maxLength + '"' : '';
        var input = f.multiline
          ? '<textarea data-fname="' + escHtml(f.name) + '" rows="3"' + cap + ' style="width:100%;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:10px 12px;color:#fff;font-size:14px;font-family:Inter,system-ui,sans-serif;resize:vertical;">' + escHtml(f.value || '') + '</textarea>'
          : '<input data-fname="' + escHtml(f.name) + '" type="text" value="' + escHtml(f.value || '') + '"' + cap + ' style="width:100%;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:10px 12px;color:#fff;font-size:14px;font-family:Inter,system-ui,sans-serif;">';
        return '<div style="margin-bottom:14px;">' +
                  '<label style="display:block;font-size:13px;color:rgba(255,255,255,0.65);margin-bottom:6px;">' + escHtml(f.label || f.name) + '</label>' +
                  input +
               '</div>';
      }).join('');
      ov.innerHTML =
        '<div style="background:#141414;border:1px solid rgba(212,175,55,0.25);border-radius:14px;max-width:440px;width:100%;padding:24px;font-family:Inter,system-ui,sans-serif;color:#fff;">' +
          '<h3 style="color:#D4AF37;margin:0 0 6px;font-size:18px;">' + escHtml(title) + '</h3>' +
          (body ? '<p style="color:rgba(255,255,255,0.65);font-size:13px;margin:0 0 16px;">' + escHtml(body) + '</p>' : '') +
          inputsHtml +
          '<div id="slP6eErr" style="color:#ff8a8a;font-size:13px;margin:-6px 0 12px;display:none;"></div>' +
          '<div style="display:flex;gap:10px;justify-content:flex-end;">' +
            '<button data-act="cancel" style="background:transparent;border:1px solid rgba(255,255,255,0.18);color:rgba(255,255,255,0.8);padding:9px 16px;border-radius:8px;font-weight:600;cursor:pointer;">Cancel</button>' +
            '<button data-act="ok" style="background:linear-gradient(135deg,#D4AF37,#b8860b);color:#000;border:0;padding:9px 18px;border-radius:8px;font-weight:700;cursor:pointer;">' + escHtml(opts.okText || 'Save') + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(ov);
      var first = ov.querySelector('[data-fname]');
      if (first) { setTimeout(function(){ first.focus(); first.select && first.select(); }, 50); }
      function close(val) { ov.remove(); resolve(val); }
      function showErr(msg) {
        var e = ov.querySelector('#slP6eErr');
        e.textContent = msg;
        e.style.display = msg ? '' : 'none';
      }
      ov.querySelector('[data-act="cancel"]').addEventListener('click', function(){ close(null); });
      ov.querySelector('[data-act="ok"]').addEventListener('click', function(){
        var out = {};
        for (var i=0;i<fields.length;i++){
          var el = ov.querySelector('[data-fname="' + fields[i].name + '"]');
          out[fields[i].name] = el ? el.value : '';
        }
        if (opts.validate) {
          var msg = opts.validate(out);
          if (msg) { showErr(msg); return; }
        }
        close(out);
      });
      ov.addEventListener('click', function(e){ if (e.target === ov) close(null); });
    });
  }

  // -------------------------------------------------------------
  // 4. RENAME LIST — enhance profile.html lists tab
  // -------------------------------------------------------------
  // Strategy: profile.html renders lists as <a href="my-lists.html#list=ID">…</a>.
  // We mutation-observe the lists tab container, and after each render we add a
  // small ✏️ pencil button overlay to each list card.
  function decorateListCards(scope) {
    scope = scope || document;
    var anchors = scope.querySelectorAll('a[href*="my-lists.html#list="]');
    anchors.forEach(function (a) {
      if (a.getAttribute('data-p6e-decorated')) return;
      a.setAttribute('data-p6e-decorated', '1');
      var m = (a.getAttribute('href') || '').match(/list=([^&]+)/);
      var listId = m && m[1];
      if (!listId) return;

      // Inject pencil button positioned in top-right
      a.style.position = a.style.position || 'relative';
      var btn = document.createElement('button');
      btn.className = 'sl-p6e-list-rename';
      btn.title = 'Rename list';
      btn.setAttribute('aria-label', 'Rename list');
      btn.innerHTML = '<i class="fas fa-pen"></i>';
      btn.style.cssText = 'position:absolute;top:10px;right:10px;background:rgba(0,0,0,0.55);border:1px solid rgba(212,175,55,0.3);color:#D4AF37;width:30px;height:30px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px;z-index:2;transition:background 0.15s;';
      btn.addEventListener('mouseenter', function(){ btn.style.background = 'rgba(212,175,55,0.18)'; });
      btn.addEventListener('mouseleave', function(){ btn.style.background = 'rgba(0,0,0,0.55)'; });
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        // Read current name + description from the card body
        var nameEl = a.querySelector('div[style*="color:#D4AF37"], div[style*="color: #D4AF37"]');
        var descEl = nameEl && nameEl.nextElementSibling;
        var currentName = (nameEl && nameEl.textContent || '').trim();
        var currentDesc = (descEl && descEl.textContent || '').trim();
        if (currentDesc === 'No description') currentDesc = '';

        promptModal('Rename list', '', [
          { name: 'name', label: 'Name', value: currentName, maxLength: 80 },
          { name: 'description', label: 'Description (optional)', value: currentDesc, maxLength: 500, multiline: true }
        ], {
          okText: 'Save',
          validate: function (v) {
            var n = (v.name || '').trim();
            if (!n) return 'Name is required';
            if (n.length > 80) return 'Name must be 80 characters or fewer';
            if ((v.description || '').length > 500) return 'Description must be 500 characters or fewer';
            return null;
          }
        }).then(function (vals) {
          if (!vals) return;
          window.SLApi.renameList(listId, { name: vals.name.trim(), description: (vals.description || '').trim() })
            .then(function (resp) {
              toast('List renamed');
              // Update the card text in place
              if (nameEl && resp && resp.list) {
                nameEl.textContent = resp.list.name || vals.name;
                if (descEl) descEl.textContent = resp.list.description || vals.description || 'No description';
              }
            })
            .catch(function (err) {
              if (err.status === 409) toast('You already have a list with that name', 'error');
              else if (err.status === 400) toast(err.message || 'Invalid name', 'error');
              else if (err.status === 404) toast('List not found', 'error');
              else toast(err.message || 'Could not rename list', 'error');
            });
        });
      });
      a.appendChild(btn);
    });
  }

  // -------------------------------------------------------------
  // 5. DELETE CHECKIN — enhance any checkin row that exposes a venue + id
  // -------------------------------------------------------------
  // The profile page renders check-ins via sl-profile-page.js; some markup
  // doesn't currently expose checkin IDs. Phase 6E approach: we expose the
  // delete affordance via a globally-installed delegated handler on any
  // element with [data-checkin-id] (we also patch any inline renderers that
  // we know of below).
  function decorateCheckinCards(scope) {
    scope = scope || document;
    var rows = scope.querySelectorAll('[data-checkin-id]');
    rows.forEach(function (row) {
      if (row.getAttribute('data-p6e-decorated')) return;
      row.setAttribute('data-p6e-decorated', '1');
      var checkinId = row.getAttribute('data-checkin-id');
      var ownerId = row.getAttribute('data-checkin-user-id');
      var meId = (window.SL_USER && window.SL_USER.id) ||
                 (window.SLApi && window.SLApi.getUser && window.SLApi.getUser() && window.SLApi.getUser().id);
      if (ownerId && meId && ownerId !== meId) return; // only show on own check-ins

      row.style.position = row.style.position || 'relative';
      var btn = document.createElement('button');
      btn.className = 'sl-p6e-checkin-delete';
      btn.title = 'Delete check-in';
      btn.setAttribute('aria-label', 'Delete check-in');
      btn.innerHTML = '<i class="fas fa-trash"></i>';
      btn.style.cssText = 'position:absolute;top:10px;right:10px;background:rgba(0,0,0,0.55);border:1px solid rgba(255,90,90,0.45);color:#ff8a8a;width:30px;height:30px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px;z-index:2;';
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        confirmModal('Delete check-in?', 'This will permanently remove the check-in from your profile and decrement the venue\'s "going" count.', { okText: 'Delete', cancelText: 'Keep', danger: true })
          .then(function (ok) {
            if (!ok) return;
            window.SLApi.deleteCheckin(checkinId)
              .then(function () {
                toast('Check-in deleted');
                row.style.transition = 'opacity .25s, transform .25s';
                row.style.opacity = '0';
                row.style.transform = 'translateY(-6px)';
                setTimeout(function(){ row.remove(); }, 260);
              })
              .catch(function (err) {
                if (err.status === 404) toast('Check-in not found', 'error');
                else toast(err.message || 'Could not delete check-in', 'error');
              });
          });
      });
      row.appendChild(btn);
    });
  }

  // -------------------------------------------------------------
  // 6. BLOCK / UNBLOCK — enhance public profile modal
  // -------------------------------------------------------------
  // sl-user-search.js renders an action bar inside #slPPBody. We watch for the
  // modal becoming active, then decorate the bottom of the body with a Block
  // (or Unblock) button. We also re-decorate when the modal content changes.
  function decoratePublicProfile() {
    var modal = document.getElementById('slPublicProfile');
    if (!modal) return;
    var body = document.getElementById('slPPBody');
    if (!body || body.hasAttribute('data-sl-profile-managed') || body.getAttribute('data-p6e-decorating')) return;

    // The page exposes the loaded user via window-scoped state managed by
    // sl-user-search.js. We don't have a direct hook, so we read from the DOM:
    // the username appears as "@..." below the display_name. We also grab the
    // user.id via a dataset attribute we set, falling back to API lookup.
    var unameEl = body.querySelector('div[style*="rgba(255,255,255,0.5)"]');
    if (!unameEl) return;
    var uname = (unameEl.textContent || '').replace(/^@/, '').trim();
    if (!uname) return;
    if (body.getAttribute('data-p6e-uname') === uname) return; // already decorated for this profile
    body.setAttribute('data-p6e-uname', uname);
    body.setAttribute('data-p6e-decorating', '1');

    // Look up user via the public profile endpoint (cheap; cached by sl-api?)
    window.SLApi.userByIdentifier(uname).then(function (r) {
      var u = (r && r.user) || r;
      if (!u || !u.id) return;
      var meId = (window.SL_USER && window.SL_USER.id);
      if (meId === u.id) return; // never on own profile

      // Check current block state
      window.SLApi.listBlocked().then(function (blockedResp) {
        var blocked = (blockedResp && blockedResp.blocked) || [];
        var isBlocked = blocked.some(function (b){ return b.id === u.id; });
        renderBlockButton(body, u, isBlocked);
      }).catch(function () {
        // If block-list lookup fails, still show Block (assume not blocked)
        renderBlockButton(body, u, false);
      });
    }).catch(function () {}).then(function () {
      body.removeAttribute('data-p6e-decorating');
    });
  }

  function renderBlockButton(body, u, isBlocked) {
    // Avoid duplicate
    var existing = body.querySelector('.sl-p6e-block-row');
    if (existing) existing.remove();

    var row = document.createElement('div');
    row.className = 'sl-p6e-block-row';
    row.style.cssText = 'margin-top:18px;padding-top:14px;border-top:1px solid rgba(255,255,255,0.08);text-align:center;';
    row.innerHTML =
      '<button class="sl-p6e-block-btn" style="background:transparent;border:1px solid ' + (isBlocked ? 'rgba(212,175,55,0.45)' : 'rgba(255,90,90,0.45)') + ';color:' + (isBlocked ? '#D4AF37' : '#ff8a8a') + ';padding:8px 16px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;">' +
        '<i class="fas ' + (isBlocked ? 'fa-user-check' : 'fa-user-slash') + '"></i> ' +
        (isBlocked ? 'Unblock' : 'Block') +
      '</button>' +
      '<div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:6px;">' +
        (isBlocked ? 'Unblocking restores friend requests, search visibility, and direct messages.' : 'Blocking hides this user from your search, prevents friend requests, and stops messages.') +
      '</div>';
    body.appendChild(row);

    var btn = row.querySelector('.sl-p6e-block-btn');
    btn.addEventListener('click', function () {
      if (isBlocked) {
        confirmModal('Unblock ' + (u.display_name || u.username) + '?', 'They\'ll be able to find you in search, send you friend requests, and message you again.', { okText: 'Unblock' })
          .then(function (ok) {
            if (!ok) return;
            window.SLApi.unblockUser(u.id)
              .then(function () {
                toast('Unblocked');
                renderBlockButton(body, u, false);
              })
              .catch(function (err) { toast(err.message || 'Could not unblock', 'error'); });
          });
      } else {
        confirmModal('Block ' + (u.display_name || u.username) + '?',
          '<div style="text-align:left;">' +
            'They won\'t be able to:<br>' +
            '&nbsp;• find you in search<br>' +
            '&nbsp;• send you friend requests<br>' +
            '&nbsp;• message you<br><br>' +
            'Any existing friendship will be ended. They will not be notified.' +
          '</div>',
          { okText: 'Block', danger: true })
          .then(function (ok) {
            if (!ok) return;
            window.SLApi.blockUser(u.id)
              .then(function () {
                toast('Blocked');
                renderBlockButton(body, u, true);
              })
              .catch(function (err) { toast(err.message || 'Could not block', 'error'); });
          });
      }
    });
  }

  // -------------------------------------------------------------
  // 7. Run + observe
  // -------------------------------------------------------------
  function runDecorators() {
    decorateListCards(document);
    decorateCheckinCards(document);
    var modal = document.getElementById('slPublicProfile');
    if (modal && modal.classList.contains('active')) {
      decoratePublicProfile();
    }
  }

  function start() {
    if (!extendApi()) {
      // SLApi not yet loaded — retry shortly
      return setTimeout(start, 200);
    }
    runDecorators();

    // Observe the body for any new list/checkin cards (profile tab swaps, async loads).
    var mo = new MutationObserver(function (muts) {
      var needRun = false;
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'childList' && (m.addedNodes.length || m.removedNodes.length)) { needRun = true; break; }
        if (m.type === 'attributes') { needRun = true; break; }
      }
      if (needRun) {
        // Throttle
        clearTimeout(window.__sl_p6e_t);
        window.__sl_p6e_t = setTimeout(runDecorators, 80);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();

/* === js/sl-profile-hydrate.js === */
/**
 * SceneLink — Real Profile Data Hydration
 * Overlays actual user data from /api/auth/me onto V2 profile page elements.
 * Non-destructive: only updates elements if they exist.
 */
(function() {
  'use strict';
  if (document.body && document.body.hasAttribute('data-sl-social-profile')) return;

  async function hydrateProfile() {
    if (!window.SLApi || !SLApi.isLoggedIn()) return;
    try {
      const data = await SLApi.me();
      const user = data.user || data;
      if (!user || !user.email) return;

      const name = user.display_name || user.username || user.email.split('@')[0];
      const email = user.email;
      const avatar = user.avatar_url || window.SL_AVATAR.local(name);
      const neighborhood = user.neighborhood || 'Boston';
      const city = user.city || 'Boston';
      const bio = user.bio || '';

      // Update common profile selectors
      const nameSelectors = [
        '.profile-name', '.user-name', '[data-user-name]',
        '#profile-name', '#user-name', '.profile-display-name'
      ];
      nameSelectors.forEach(sel => {
        document.querySelectorAll(sel).forEach(el => {
          if (el.tagName === 'INPUT') el.value = name;
          else el.textContent = name;
        });
      });

      const emailSelectors = [
        '.profile-email', '.user-email', '[data-user-email]',
        '#profile-email', '#user-email'
      ];
      emailSelectors.forEach(sel => {
        document.querySelectorAll(sel).forEach(el => {
          if (el.tagName === 'INPUT') el.value = email;
          else el.textContent = email;
        });
      });

      const avatarSelectors = [
        '.profile-avatar', '.user-avatar', '.avatar-img',
        '#profile-avatar', '[data-user-avatar]'
      ];
      avatarSelectors.forEach(sel => {
        document.querySelectorAll(sel).forEach(el => {
          if (el.tagName === 'IMG') el.src = avatar;
          else el.style.backgroundImage = `url(${avatar})`;
        });
      });

      const locationSelectors = [
        '.profile-location', '.user-location', '[data-user-location]'
      ];
      locationSelectors.forEach(sel => {
        document.querySelectorAll(sel).forEach(el => {
          el.textContent = `${neighborhood}, ${city}`;
        });
      });

      // Hydrate favorites count if element exists
      try {
        const favs = await SLApi.favorites();
        const list = favs.favorites || favs || [];
        const count = Array.isArray(list) ? list.length : 0;
        document.querySelectorAll(
          '[data-stat="favorites"], .stat-favorites .stat-value, .favorites-count'
        ).forEach(el => { el.textContent = count; });
      } catch(_) {}

      // Expose to window for other scripts
      window.SL_CURRENT_USER = user;
      document.dispatchEvent(new CustomEvent('sl-profile-hydrated', { detail: user }));
    } catch(err) {
      console.warn('[SL] Profile hydration skipped:', err.message);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hydrateProfile);
  } else {
    hydrateProfile();
  }
  // Re-run after auth change
  document.addEventListener('sl-auth-change', hydrateProfile);

  window.SLProfileHydrate = hydrateProfile;
})();

/* === js/sl-profile-page.js === */
/**
 * SceneLink — Profile Page Real Data Renderer
 * Only runs on profile.html. Renders real favorites/lists/plans/checkins from the backend.
 */
(function() {
    'use strict';
  if (document.body && document.body.hasAttribute('data-sl-social-profile')) return;

    // Only run on profile page
    const isProfilePage = /profile(-v2)?\.html/.test(window.location.pathname) ||
                         window.location.pathname === '/profile' ||
                         document.body.getAttribute('data-page') === 'profile';
    if (!isProfilePage && !document.querySelector('[data-profile-page], .profile-page')) {
        // Heuristic: if page has profile-container/profile-header element, assume profile page
        if (!document.querySelector('.profile-container, .profile-header, #profileContainer')) return;
    }

    async function render() {
        if (!window.SLApi || !window.SLApi.isLoggedIn()) {
            // Show logged-out prompt
            const container = document.querySelector('.profile-container, main, .profile-page');
            if (container && !container.querySelector('.sl-profile-locked')) {
                const prompt = document.createElement('div');
                prompt.className = 'sl-profile-locked';
                prompt.style.cssText = 'text-align:center;padding:80px 20px;color:#fff;background:#0a0a0a;min-height:60vh;';
                prompt.innerHTML =
                    '<div style="max-width:460px;margin:0 auto;background:#141414;padding:40px;border-radius:16px;border:1px solid rgba(212,175,55,0.2);">' +
                        '<i class="fas fa-user-lock" style="font-size:48px;color:#D4AF37;margin-bottom:20px;display:block;"></i>' +
                        '<h2 style="color:#D4AF37;margin-bottom:12px;">Sign in to view your profile</h2>' +
                        '<p style="color:rgba(255,255,255,0.7);margin-bottom:24px;">Log in to see your favorites, lists, plans, and check-ins.</p>' +
                        '<button class="sl-auth-trigger" style="background:linear-gradient(135deg,#D4AF37,#b8860b);color:#000;border:none;padding:12px 32px;border-radius:8px;font-weight:600;cursor:pointer;font-size:16px;">Log In / Sign Up</button>' +
                    '</div>';
                container.insertBefore(prompt, container.firstChild);
            }
            return;
        }

        try {
            const me = await window.SLApi.me();
            const user = me.user || me;
            const name = user.display_name || user.username || user.email.split('@')[0];
            const email = user.email;
            const avatar = user.avatar_url || window.SL_AVATAR.local(name);

            // ---- Hero info ----
            document.querySelectorAll('.profile-name,.user-name,#profileName,#userName,.profile-display-name')
                .forEach(el => {
                    if (el.tagName === 'INPUT') el.value = name; else el.textContent = name;
                });
            document.querySelectorAll('.profile-email,.user-email,#profileEmail')
                .forEach(el => { if (el.tagName === 'INPUT') el.value = email; else el.textContent = email; });
            document.querySelectorAll('.profile-avatar img,.user-avatar img,.avatar-img,#profileAvatar img').forEach(img => { img.src = avatar; });
            document.querySelectorAll('img.profile-avatar,img.user-avatar,img.avatar-img,img#profileAvatar').forEach(img => { img.src = avatar; });
            document.querySelectorAll('.profile-location,.user-location')
                .forEach(el => { el.textContent = `${user.neighborhood || 'Boston'}, ${user.city || 'MA'}`; });
            document.querySelectorAll('.profile-bio,.user-bio').forEach(el => {
                el.textContent = user.bio || 'Discovering the best of Boston one venue at a time.';
            });

            // ---- Fetch collections in parallel ----
            const [favRes, listsRes, plansRes, checkinsRes] = await Promise.allSettled([
                window.SLApi.favorites(),
                window.SLApi.lists(),
                window.SLApi.plans(),
                window.SLApi.myCheckins ? window.SLApi.myCheckins() : Promise.resolve({ checkins: [] })
            ]);

            const favorites = (favRes.value && (favRes.value.favorites || favRes.value)) || [];
            const lists = (listsRes.value && (listsRes.value.lists || listsRes.value)) || [];
            const plans = (plansRes.value && (plansRes.value.plans || plansRes.value)) || [];
            const checkins = (checkinsRes.value && (checkinsRes.value.checkins || checkinsRes.value)) || [];

            // ---- Stats ----
            const stats = {
                favorites: favorites.length,
                lists: lists.length,
                plans: plans.length,
                checkins: checkins.length || user.checkins_count || 0
            };
            document.querySelectorAll('[data-stat="favorites"],.stat-favorites .stat-value,.favorites-count').forEach(e => e.textContent = stats.favorites);
            document.querySelectorAll('[data-stat="lists"],.stat-lists .stat-value,.lists-count').forEach(e => e.textContent = stats.lists);
            document.querySelectorAll('[data-stat="plans"],.stat-plans .stat-value,.plans-count').forEach(e => e.textContent = stats.plans);
            document.querySelectorAll('[data-stat="checkins"],.stat-checkins .stat-value,.checkins-count').forEach(e => e.textContent = stats.checkins);

            // ---- Build a fresh Profile Summary panel at top of page ----
            let panel = document.getElementById('sl-profile-summary');
            if (!panel) {
                panel = document.createElement('section');
                panel.id = 'sl-profile-summary';
                panel.className = 'sl-profile-summary';
                panel.style.cssText = 'padding:40px 20px;background:linear-gradient(135deg,#0a0a0a 0%,#151515 100%);color:#fff;';
                // Prefer inserting after header
                const header = document.querySelector('header');
                if (header && header.nextSibling) {
                    header.parentNode.insertBefore(panel, header.nextSibling);
                } else {
                    document.body.insertBefore(panel, document.body.firstChild);
                }
            }
            panel.innerHTML =
                '<div style="max-width:1200px;margin:0 auto;display:flex;gap:24px;align-items:center;flex-wrap:wrap;">' +
                    '<img src="' + avatar + '" alt="' + name + '" style="width:96px;height:96px;border-radius:50%;border:3px solid #D4AF37;object-fit:cover;">' +
                    '<div style="flex:1;min-width:220px;">' +
                        '<h1 style="margin:0 0 4px;color:#D4AF37;font-size:28px;">' + name + '</h1>' +
                        '<div style="color:rgba(255,255,255,0.6);font-size:14px;">' + email + '</div>' +
                        '<div style="color:rgba(255,255,255,0.5);font-size:13px;margin-top:4px;"><i class="fas fa-map-marker-alt"></i> ' + (user.neighborhood || 'Boston') + ', ' + (user.city || 'MA') + '</div>' +
                    '</div>' +
                    '<div style="display:flex;gap:28px;flex-wrap:wrap;">' +
                        statBlock('Favorites', stats.favorites) +
                        statBlock('Lists', stats.lists) +
                        statBlock('Plans', stats.plans) +
                        statBlock('Check-ins', stats.checkins) +
                    '</div>' +
                    '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">' +
                        '<a href="/explore.html" style="padding:10px 20px;background:#D4AF37;color:#000;border-radius:8px;font-weight:600;font-size:13px;text-decoration:none;"><i class="fas fa-compass"></i> Explore</a>' +
                        '<button id="sl-profile-logout-btn" onclick="(function(){if(window.SLApi)window.SLApi.logout();if(window.SLAuth)window.SLAuth.logout();localStorage.clear();window.location.href=\'/\';})();" style="padding:10px 20px;background:transparent;color:rgba(255,255,255,0.6);border:1px solid rgba(255,255,255,0.2);border-radius:8px;font-size:13px;cursor:pointer;"><i class="fas fa-sign-out-alt"></i> Sign Out</button>' +
                    '</div>' +
                '</div>' +
                buildTabsHTML(favorites, lists, plans, checkins);

            bindTabs();

        } catch(err) {
            console.error('[sl-profile-page]', err);
        }
    }

    function statBlock(label, value) {
        return '<div style="text-align:center;min-width:72px;">' +
                 '<div style="font-size:28px;font-weight:700;color:#D4AF37;">' + value + '</div>' +
                 '<div style="font-size:11px;letter-spacing:0.5px;text-transform:uppercase;color:rgba(255,255,255,0.55);">' + label + '</div>' +
               '</div>';
    }

    function buildTabsHTML(favorites, lists, plans, checkins) {
        const tabs =
            '<div class="sl-pp-tabs" style="max-width:1200px;margin:32px auto 0;border-bottom:1px solid rgba(212,175,55,0.2);display:flex;gap:24px;flex-wrap:wrap;">' +
                '<button class="sl-pp-tab sl-active" data-tab="favorites" style="background:none;border:none;color:#D4AF37;padding:12px 4px;cursor:pointer;font-size:14px;font-weight:600;border-bottom:2px solid #D4AF37;">Favorites (' + favorites.length + ')</button>' +
                '<button class="sl-pp-tab" data-tab="lists" style="background:none;border:none;color:rgba(255,255,255,0.6);padding:12px 4px;cursor:pointer;font-size:14px;font-weight:600;border-bottom:2px solid transparent;">My Lists (' + lists.length + ')</button>' +
                '<button class="sl-pp-tab" data-tab="plans" style="background:none;border:none;color:rgba(255,255,255,0.6);padding:12px 4px;cursor:pointer;font-size:14px;font-weight:600;border-bottom:2px solid transparent;">Plans (' + plans.length + ')</button>' +
                '<button class="sl-pp-tab" data-tab="checkins" style="background:none;border:none;color:rgba(255,255,255,0.6);padding:12px 4px;cursor:pointer;font-size:14px;font-weight:600;border-bottom:2px solid transparent;">Check-ins (' + (checkins ? checkins.length : 0) + ')</button>' +
            '</div>' +
            '<div class="sl-pp-tab-content" data-tab="favorites" style="max-width:1200px;margin:0 auto;padding:24px 0;">' +
                renderFavorites(favorites) +
            '</div>' +
            '<div class="sl-pp-tab-content sl-hidden" data-tab="lists" style="max-width:1200px;margin:0 auto;padding:24px 0;display:none;">' +
                renderLists(lists) +
            '</div>' +
            '<div class="sl-pp-tab-content sl-hidden" data-tab="plans" style="max-width:1200px;margin:0 auto;padding:24px 0;display:none;">' +
                renderPlans(plans) +
            '</div>' +
            '<div class="sl-pp-tab-content sl-hidden" data-tab="checkins" style="max-width:1200px;margin:0 auto;padding:24px 0;display:none;">' +
                renderCheckins(checkins || []) +
            '</div>';
        return tabs;
    }

    function renderCheckins(items) {
        if (!items.length) return emptyState('📍', 'No check-ins yet', 'Check in at venues to track your nights out.', 'Find a Venue', 'explore.html');
        // Each row carries data-checkin-id so sl-phase6e-actions.js can attach a delete button.
        return '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;">' +
            items.map(c => {
                const venueName = (c.venue_name || 'Venue');
                const venueSlug = c.venue_slug || c.venue_id || '';
                const venueImg  = c.venue_image || '/assets/img/placeholder-venue.svg';
                const note = c.note ? c.note : '';
                const when = c.created_at ? new Date(c.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
                const me = (window.SL_USER && window.SL_USER.id) || '';
                return '<div class="sl-checkin-card" data-checkin-id="' + c.id + '" data-checkin-user-id="' + me + '" style="background:#141414;border:1px solid rgba(212,175,55,0.15);border-radius:12px;padding:16px;color:#fff;position:relative;">' +
                    '<div style="display:flex;gap:12px;align-items:center;">' +
                        '<img src="' + venueImg + '" alt="" style="width:48px;height:48px;border-radius:10px;object-fit:cover;flex-shrink:0;" onerror="this.src=\'/assets/img/placeholder-venue.svg\'">' +
                        '<div style="flex:1;min-width:0;">' +
                            '<div style="font-weight:600;font-size:15px;color:#D4AF37;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + venueName + '</div>' +
                            '<div style="font-size:12px;color:rgba(255,255,255,0.5);">' + (c.venue_neighborhood || '') + (c.venue_neighborhood && when ? ' • ' : '') + when + '</div>' +
                        '</div>' +
                    '</div>' +
                    (note ? '<div style="margin-top:10px;font-size:13px;color:rgba(255,255,255,0.75);font-style:italic;line-height:1.4;">"' + note + '"</div>' : '') +
                '</div>';
            }).join('') +
        '</div>';
    }

    function renderFavorites(items) {
        if (!items.length) return emptyState('💛', 'No favorites yet', 'Tap the heart on any venue to save it here.', 'Explore Venues', 'explore.html');
        return '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px;">' +
            items.map(v =>
                '<a href="explore.html#venue=' + (v.slug || v.venue_id || v.id) + '" style="background:#141414;border:1px solid rgba(212,175,55,0.15);border-radius:12px;padding:16px;text-decoration:none;color:#fff;display:block;transition:transform 0.2s;">' +
                    '<div style="font-weight:600;margin-bottom:6px;color:#fff;">' + (v.name || v.venue_name || 'Venue') + '</div>' +
                    '<div style="font-size:12px;color:rgba(255,255,255,0.5);">' + (v.neighborhood || v.category || '') + '</div>' +
                '</a>'
            ).join('') +
        '</div>';
    }

    function renderLists(items) {
        if (!items.length) return emptyState('📋', 'No lists yet', 'Create your first collection of favorite spots.', 'Create a List', 'my-lists.html');
        return '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;">' +
            items.map(l =>
                '<a href="my-lists.html#list=' + l.id + '" style="background:#141414;border:1px solid rgba(212,175,55,0.15);border-radius:12px;padding:20px;text-decoration:none;color:#fff;display:block;">' +
                    '<div style="font-weight:600;font-size:16px;margin-bottom:4px;color:#D4AF37;">' + (l.name || 'Untitled') + '</div>' +
                    '<div style="font-size:13px;color:rgba(255,255,255,0.6);margin-bottom:8px;">' + (l.description || 'No description') + '</div>' +
                    '<div style="font-size:11px;color:rgba(255,255,255,0.4);"><i class="fas fa-map-marker-alt"></i> ' + (l.venue_count || 0) + ' venues</div>' +
                '</a>'
            ).join('') +
        '</div>';
    }

    function renderPlans(items) {
        if (!items.length) return emptyState('🗓️', 'No plans yet', 'Start planning your next night out with friends.', 'Create a Plan', 'plan-with-friends.html');
        return '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;">' +
            items.map(p =>
                '<a href="plan-with-friends.html#plan=' + p.id + '" style="background:#141414;border:1px solid rgba(212,175,55,0.15);border-radius:12px;padding:20px;text-decoration:none;color:#fff;display:block;">' +
                    '<div style="font-weight:600;font-size:16px;margin-bottom:4px;color:#D4AF37;">' + (p.name || 'Untitled Plan') + '</div>' +
                    '<div style="font-size:13px;color:rgba(255,255,255,0.6);margin-bottom:8px;"><i class="fas fa-calendar"></i> ' + (p.date ? new Date(p.date).toLocaleDateString() : 'No date') + '</div>' +
                    '<div style="font-size:11px;color:rgba(255,255,255,0.4);">' + (p.venue_count || 0) + ' venues</div>' +
                '</a>'
            ).join('') +
        '</div>';
    }

    function emptyState(emoji, title, subtitle, cta, ctaHref) {
        return '<div style="text-align:center;padding:48px 20px;color:#fff;">' +
                    '<div style="font-size:48px;margin-bottom:12px;">' + emoji + '</div>' +
                    '<div style="font-size:18px;color:#D4AF37;margin-bottom:6px;font-weight:600;">' + title + '</div>' +
                    '<div style="color:rgba(255,255,255,0.6);margin-bottom:20px;">' + subtitle + '</div>' +
                    '<a href="' + ctaHref + '" style="display:inline-block;background:linear-gradient(135deg,#D4AF37,#b8860b);color:#000;padding:10px 24px;border-radius:8px;text-decoration:none;font-weight:600;">' + cta + '</a>' +
                '</div>';
    }

    function bindTabs() {
        document.querySelectorAll('.sl-pp-tab').forEach(tab => {
            tab.addEventListener('click', function() {
                const t = this.dataset.tab;
                document.querySelectorAll('.sl-pp-tab').forEach(b => {
                    const active = b.dataset.tab === t;
                    b.classList.toggle('sl-active', active);
                    b.style.color = active ? '#D4AF37' : 'rgba(255,255,255,0.6)';
                    b.style.borderBottomColor = active ? '#D4AF37' : 'transparent';
                });
                document.querySelectorAll('.sl-pp-tab-content').forEach(c => {
                    c.style.display = c.dataset.tab === t ? '' : 'none';
                });
            });
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', render);
    } else {
        render();
    }
    document.addEventListener('sl-auth-change', render);
})();

/* === js/sl-plan-fix.js === */
/**
 * SceneLink — Create Plan Real Backend Persistence
 * Intercepts PlanWithFriends.createPlan() + the submit form and persists
 * to /api/plans via SLApi.createPlan()
 */
(function() {
    'use strict';
    if (window.SL_CONNECTED_PLANS) return;

    const isPlanPage = /plan-with-friends/.test(window.location.pathname) ||
                     !!document.querySelector('[data-plan-page], .pwf-container, #pwfCreateBtn');
    if (!isPlanPage) return;

    // Wait for PlanWithFriends module to exist
    let tries = 0;
    const wait = setInterval(function() {
        tries++;
        if (window.PlanWithFriends && window.PlanWithFriends.createPlan) {
            clearInterval(wait);
            hook();
        } else if (tries > 40) {
            clearInterval(wait);
            hookFormOnly();
        }
    }, 100);

    function hook() {
        const original = window.PlanWithFriends.createPlan;
        window.PlanWithFriends.createPlan = function(data) {
            // Call original first (for UI state)
            const ret = original.apply(this, arguments);
            // Then persist to backend if logged in
            persistPlan(data);
            return ret;
        };
        // Also hook form submit as safety net
        hookFormOnly();
        console.log('[sl-plan-fix] Hooked PlanWithFriends.createPlan');
    }

    function hookFormOnly() {
        // Watch form submit as a fallback
        document.addEventListener('submit', function(e) {
            const form = e.target.closest('#pwfCreateForm, form[data-plan-form], form.pwf-create-form');
            if (!form) return;
            const data = readForm(form);
            if (data.title) persistPlan(data);
        }, true);
        // Also intercept clicks on "Create Plan" button if no form submit
        document.addEventListener('click', function(e) {
            const btn = e.target.closest('#pwfCreateSubmit, [data-plan-submit]');
            if (!btn) return;
            const form = btn.closest('form') || document.getElementById('pwfCreateForm');
            if (form) {
                setTimeout(function() {
                    const data = readForm(form);
                    if (data.title) persistPlan(data);
                }, 200);
            }
        });
    }

    function readForm(form) {
        function val(name) {
            const el = form.querySelector('[name="' + name + '"], #' + name);
            return el ? el.value.trim() : '';
        }
        return {
            title: val('title') || val('planTitle') || val('pwfTitle') || document.querySelector('#pwfCreateModal input[type="text"]')?.value,
            date: val('date') || val('planDate') || val('pwfDate'),
            time: val('time') || val('planTime') || val('pwfTime'),
            description: val('description') || val('planDesc') || val('pwfDesc'),
            venueName: val('venue') || val('venueName')
        };
    }

    async function persistPlan(data) {
        if (!window.SLApi || !window.SLApi.isLoggedIn()) {
            if (window.SLToast) window.SLToast('💡 Log in to save your plans across devices');
            return;
        }
        try {
            const payload = {
                name: data.title,
                date: data.date || null,
                description: data.description || (data.time ? 'Planned for ' + data.time : '')
            };
            const res = await window.SLApi.createPlan(payload.name, payload.date, payload.description);
            console.log('[sl-plan-fix] Plan saved to backend:', res);
            if (window.SLToast) window.SLToast('✅ Plan saved to your account');

            // If venue provided, try to attach it
            if (data.venueName && res.plan && res.plan.id) {
                // Look up venue by name
                try {
                    const vRes = await window.SLApi.venueSearch(data.venueName);
                    const venue = (vRes.venues || vRes || [])[0];
                    if (venue) await window.SLApi.addToPlan(res.plan.id, venue.id);
                } catch(_) {}
            }
        } catch(err) {
            console.warn('[sl-plan-fix] persist failed', err);
            if (window.SLToast) window.SLToast('⚠️ Plan saved locally but not synced: ' + err.message);
        }
    }
})();

/* === js/sl-venue-reviews.js === */
/**
 * Shared community-review rendering for venue overlays and shareable venue pages.
 * Ratings come only from member reviews returned by the API. Empty lists stay empty.
 */
(function (root) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function stars(rating) {
    var n = Math.round(Number(rating) || 0);
    if (n < 1 || n > 5) return '';
    return '<span class="sl-review-stars" aria-label="' + n + ' out of 5">' + '★'.repeat(n) + '☆'.repeat(5 - n) + '</span>';
  }
  function when(value) {
    if (!value) return '';
    var d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  }
  function photos(urls) {
    var list = (urls || []).filter(function (url) { return typeof url === 'string' && (/^https:\/\//i.test(url) || (url.charAt(0) === '/' && url.charAt(1) !== '/')); }).slice(0, 4);
    if (!list.length) return '';
    return '<div class="sl-review-photos">' + list.map(function (url) {
      return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer"><img src="' + esc(url) + '" alt="Photo from this review" loading="lazy" referrerpolicy="no-referrer"></a>';
    }).join('') + '</div>';
  }
  function summaryLine(summary) {
    var count = Number(summary && summary.count) || 0;
    if (!count) return '<p class="sl-review-summary">No community rating yet. SceneLink does not invent scores.</p>';
    var avg = Number(summary.community_rating != null ? summary.community_rating : summary.average);
    var label = Number.isFinite(avg) ? avg.toFixed(1) + ' / 5 from ' + count + ' member review' + (count === 1 ? '' : 's') : count + ' member review' + (count === 1 ? '' : 's');
    return '<p class="sl-review-summary"><strong>' + esc(label) + '</strong> · Genuine SceneLink member ratings</p>';
  }
  function emptyState(venueName) {
    return '<div class="sl-review-empty">' +
      '<p><strong>No community reviews yet.</strong></p>' +
      '<p>Be the first to share a real visit' + (venueName ? ' to ' + esc(venueName) : '') + '. Ratings appear only after members submit them.</p>' +
      '<button type="button" class="sl-review-write" data-review-venue>Write a review</button>' +
      '</div>';
  }
  function card(review) {
    var name = review.display_name || review.username || 'SceneLink member';
    var meta = [when(review.visit_date || review.created_at), review.is_comped ? 'Comped visit' : ''].filter(Boolean).join(' · ');
    var dishes = (review.standout_dishes || []).filter(Boolean);
    var tags = (review.vibe_tags || []).filter(Boolean);
    var mine = review.mine === true;
    var response = review.owner_response && review.owner_response.content
      ? '<div class="sl-review-owner"><strong>Response from the venue</strong><p>' + esc(review.owner_response.content) + '</p></div>'
      : '';
    return '<article class="sl-review-card" data-review-id="' + esc(review.id) + '">' +
      '<header><strong>' + esc(name) + '</strong> ' + stars(review.rating) +
      (meta ? '<span class="sl-review-meta">' + esc(meta) + '</span>' : '') + '</header>' +
      (review.content ? '<p class="sl-review-body">' + esc(review.content) + '</p>' : '') +
      (dishes.length ? '<p class="sl-review-tags">Standouts: ' + esc(dishes.join(', ')) + '</p>' : '') +
      (tags.length ? '<p class="sl-review-tags">' + esc(tags.join(' · ')) + '</p>' : '') +
      photos(review.photo_urls) +
      response +
      (mine ? '<div class="sl-review-mine"><button type="button" data-edit-review="' + esc(review.id) + '">Edit your review</button> <button type="button" data-delete-review="' + esc(review.id) + '">Delete</button></div>' : '') +
      '</article>';
  }
  function render(host, data, venue) {
    if (!host) return;
    var reviews = Array.isArray(data && data.reviews) ? data.reviews : [];
    var summary = data && data.summary ? data.summary : { count: reviews.length, average: null };
    if (!summary.count && reviews.length) summary = { count: reviews.length, average: null };
    host.innerHTML = summaryLine(summary) + (reviews.length ? '<div class="sl-review-list">' + reviews.map(card).join('') + '</div>' : emptyState(venue && venue.name));
  }
  function unavailable(host) {
    if (host) host.textContent = 'Community reviews are unavailable. No substitute reviews are shown.';
  }

  function injectStyles() {
    if (document.getElementById('sl-review-list-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-review-list-style';
    st.textContent = [
      '.sl-review-summary{margin:0 0 12px;color:rgba(255,255,255,.72);font-size:14px}',
      '.sl-review-empty{padding:18px 16px;border:1px dashed rgba(212,175,55,.35);border-radius:14px;background:rgba(212,175,55,.05)}',
      '.sl-review-empty p{margin:0 0 8px;color:rgba(255,255,255,.78)}',
      '.sl-review-write,.sl-review-mine button{min-height:44px;padding:8px 14px;border-radius:999px;border:1px solid #D4AF37;background:transparent;color:#D4AF37;font:inherit;font-weight:650;cursor:pointer}',
      '.sl-review-card{padding:14px 0;border-top:1px solid rgba(255,255,255,.08)}',
      '.sl-review-card header{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline}',
      '.sl-review-stars{color:#D4AF37;letter-spacing:1px}',
      '.sl-review-meta,.sl-review-tags{display:block;margin:4px 0 0;color:rgba(255,255,255,.55);font-size:13px}',
      '.sl-review-body{margin:8px 0 0;white-space:pre-wrap}',
      '.sl-review-photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;margin-top:10px}',
      '.sl-review-photos img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;display:block}',
      '.sl-review-owner{margin-top:10px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08)}',
      '.sl-review-owner p{margin:6px 0 0}',
      '.sl-review-mine{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}',
      '@media (max-width:640px){.sl-review-card header{align-items:flex-start}}'
    ].join('');
    document.head.appendChild(st);
  }

  root.SLVenueReviews = { render: render, unavailable: unavailable, injectStyles: injectStyles, esc: esc };
})(window);

/* === js/sl-venue-detail.js === */
/* One canonical venue detail on every page. API data is escaped; newer navigation wins. */
(function () {
  'use strict';
  /* venue-format (kept identical to src/services/venue-format.js) */
  // Friendly hours and phone text. Listings often store OpenStreetMap syntax
  // ("Mo-Fr 06:30-14:00; Sa 10:00-02:00"); people read "Mon–Fri 6:30 AM–2 PM".
  // Anything that does not parse cleanly is shown exactly as stored.
  const SL_DAY_NAMES = {Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun', PH: 'Holidays'};
  function slClock(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (!m) return null;
    let h = Number(m[1]); const min = m[2];
    if (h > 48 || Number(min) > 59) return null;
    h = h % 24;
    if (h === 0 && min === '00') return 'Midnight';
    if (h === 12 && min === '00') return 'Noon';
    const suffix = h < 12 ? 'AM' : 'PM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + (min === '00' ? '' : ':' + min) + ' ' + suffix;
  }
  function slDays(spec) {
    const parts = spec.split(',');
    const out = [];
    for (const part of parts) {
      const m = /^(Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/.exec(part.trim());
      if (!m) return null;
      out.push(m[1] === 'Mo' && m[2] === 'Su' ? 'Daily' : SL_DAY_NAMES[m[1]] + (m[2] ? '–' + SL_DAY_NAMES[m[2]] : ''));
    }
    return out.join(', ');
  }
  function friendlyHours(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return text;
    if (/^24\/7$/.test(text)) return 'Open 24 hours';
    // Split into "<days> <times>" rules on ";" or before each new day token.
    const rules = text.split(/;\s*|\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:[-,]|\s))/).map(s => s.trim()).filter(Boolean);
    const out = [];
    for (const rule of rules) {
      const m = /^((?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su|PH))*)\s+(.+)$/.exec(rule);
      if (!m) return text;
      const days = slDays(m[1]);
      if (!days) return text;
      if (/^off$|^closed$/i.test(m[2])) { out.push(days + ' Closed'); continue; }
      const spans = [];
      for (const span of m[2].split(/\s*,\s*/)) {
        const t = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})\+?$/.exec(span);
        if (!t) return text;
        const a = slClock(t[1]), b = slClock(t[2]);
        if (!a || !b) return text;
        spans.push(a + '–' + b);
      }
      out.push(days + ' ' + spans.join(', '));
    }
    return out.join(' · ');
  }
  function friendlyPhone(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const digits = text.replace(/[^0-9]/g, '');
    const us = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits.length === 10 && !/^\+/.test(text) ? digits : '';
    if (us && /^[2-9]\d{2}[2-9]\d{6}$/.test(us)) return '(' + us.slice(0, 3) + ') ' + us.slice(3, 6) + '-' + us.slice(6);
    return text;
  }
  window.SLVenueFormat = {friendlyHours: friendlyHours, friendlyPhone: friendlyPhone};

  
  
  let overlay, generation = 0, previousFocus, previousOverflow, openedId;
  const C = () => window.SLConnected, E = value => C().esc(value);
  const visits = new Map(), uuidShape = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  let visitSession = '', visitView;
  function syncVisitSession() {
    const session = C() ? C().token() : '';
    if (session !== visitSession) {
      visitSession = session;
      visits.clear();
      if (visitView && visitView.seq === generation) { visitView.reset(); visitView.loadHistory(session); }
    }
    return session;
  }
  function build() {
    if (overlay) return overlay;
    overlay = document.createElement('div'); overlay.id = 'sl-venue-detail'; overlay.className = 'sl-vd-overlay';
    overlay.innerHTML = '<section class="sl-connected" role="dialog" aria-modal="true" aria-label="Venue details" tabindex="-1"><button type="button" class="sl-secondary sl-vd-close" aria-label="Close venue details">Close</button><div class="sl-vd-content" aria-live="polite"></div></section>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', e => { if (e.target === overlay || e.target.closest('.sl-vd-close')) close(); });
    overlay.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key === 'Tab') {
        const all = Array.from(overlay.querySelectorAll('button:not([disabled]),a[href],input,select,textarea,[tabindex="0"]')).filter(el => !el.closest('[hidden]'));
        if (!all.length) return;
        if (e.shiftKey && document.activeElement === all[0]) { e.preventDefault(); all[all.length-1].focus(); }
        else if (!e.shiftKey && document.activeElement === all[all.length-1]) { e.preventDefault(); all[0].focus(); }
      }
    });
    return overlay;
  }
  function hide() {
    ++generation; openedId = null;
    if (overlay) overlay.classList.remove('sl-open');
    document.body.style.overflow = previousOverflow || '';
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
  }
  function close() {
    hide();
    const url = new URL(location.href);
    if (history.state && history.state.slVenue) { history.back(); return; }
    if (url.hash.startsWith('#venue=')) url.hash = '';
    url.searchParams.delete('venue'); url.searchParams.delete('venue_id');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }
  async function open(id, fromUrl) {
    if (!id || !window.SLVenueData) return;
    window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
    const seq = ++generation; openedId = String(id); build();
    if (!overlay.classList.contains('sl-open')) { previousFocus = document.activeElement; previousOverflow = document.body.style.overflow; }
    overlay.classList.add('sl-open'); document.body.style.overflow = 'hidden';
    overlay.querySelector('.sl-vd-close').focus();
    const content = overlay.querySelector('.sl-vd-content'); content.textContent = 'Loading venue details…';
    if (!fromUrl) {
      const url = new URL(location.href); url.hash = 'venue=' + encodeURIComponent(id);
      if (history.state && history.state.slVenue) history.replaceState({slVenue:true},'',url.pathname + url.search + url.hash);
      else history.pushState({slVenue:true},'',url.pathname + url.search + url.hash);
    }
    try {
      const v = await window.SLVenueData.detail(id); if (seq !== generation) return;
      render(v, content); loadReviews(v.id, seq);
    } catch (e) {
      if (seq !== generation) return;
      content.innerHTML = '<h2>Venue details unavailable</h2><p>' + E(e.message) + '</p><button type="button" data-retry-venue>Retry</button>';
      content.querySelector('[data-retry-venue]').onclick = () => open(id, true);
    }
  }
  function evidenceFor(venue, key) {
    const evidence = venue && venue.field_provenance && venue.field_provenance[key];
    return evidence && evidence.status === 'reviewed' ? evidence : null;
  }
  function field(label, value, venue, key) {
    const evidence = evidenceFor(venue, key);
    const note = evidence ? 'Verified ' + evidence.observed_at : 'Unverified';
    return '<div><dt>' + E(label) + '</dt><dd>' + E(value || 'Not provided') + ' <small>' + E(note) + '</small></dd></div>';
  }
  function bindVisit(v, content) {
    const button = content.querySelector('[data-mark-been]'), pane = content.querySelector('[data-visit-pane]'), seq = generation;
    let paneRevision = 0, historyState = 'idle', readId = 0, rankingAudience = null, rankingSerial = 0;
    const audienceLabel = value => value === 'public' ? 'everyone' : value === 'friends' ? 'accepted friends' : 'only you';
    function loadRanking() {
      if (!C().token()) return Promise.resolve();
      const mine = ++rankingSerial;
      return C().request('/rankings/venue/' + encodeURIComponent(v.id) + '/mine').then(data => {
        if (seq !== generation || mine !== rankingSerial) return;
        const audience = data && data.ranking && data.ranking.audience;
        if (!['private','friends','public'].includes(audience)) return;
        rankingAudience = audience;
        const entry = visits.get(v.id);
        if (entry && !entry.saved && !entry.payload) {
          entry.audience = audience;
          entry.locked = true;
          if (visitView && visitView.seq === generation && visitView.id === v.id && !pane.hidden) {
            pane.replaceChildren();
            draw(entry, false);
          }
        }
      }).catch(() => {});
    }
    loadRanking();
    function reset() { paneRevision++; pane.hidden = true; pane.replaceChildren(); button.textContent = 'Mark Been'; button.setAttribute('aria-expanded','false'); }
    function draw(entry, focus = false) {
      button.textContent = entry.saved ? 'Been' : 'Mark Been';
      if (!entry.saved && historyState === 'loading' && !entry.payload) {
        if (!pane.hidden) {
          pane.innerHTML = '<p role="status">Checking your recent visits…</p><button type="button" class="sl-secondary" data-visit-cancel>Close</button>';
          pane.querySelector('[data-visit-cancel]').onclick = () => { reset(); button.focus(); };
          if (focus) pane.querySelector('button').focus();
        }
        return;
      }
      if (pane.hidden) return;
      if (entry.saved) {
        pane.innerHTML = '<p role="status">' + (entry.historical ? 'Visit found in your recent SceneLink history.' : entry.audience === 'public' ? 'Visit saved and shared with everyone, matching your ranking.' : entry.audience === 'friends' ? 'Visit saved and shared with accepted friends.' : 'Visit saved privately. Not shared to the friend feed.') + '</p><a href="/my-lists#been">View Been</a>';
        if (focus) pane.querySelector('a').focus();
        return;
      }
      if (!pane.querySelector('[data-visit-confirm]')) {
        const locked = entry.locked && ['private','friends','public'].includes(entry.audience);
        pane.innerHTML = '<h2>Log a visit</h2><p class="sl-muted">Self-reported visit, not a live check-in. No device location is used.</p>' +
          (locked
            ? '<p data-visit-locked>Who can see it: ' + E(audienceLabel(entry.audience)) + '. This matches your ranking for this place.</p>'
            : '<label for="sl-vd-visit-audience">Who can see it?</label><select id="sl-vd-visit-audience"><option value="private" selected>Only me</option><option value="friends">Accepted friends</option></select>') +
          '<div class="sl-row"><button type="button" data-visit-confirm></button><button type="button" class="sl-secondary" data-visit-cancel>Close</button></div><p role="status" data-visit-status></p>';
        pane.querySelector('[data-visit-cancel]').onclick = () => { if (!entry.payload) entry.audience = entry.locked ? entry.audience : 'private'; reset(); button.focus(); };
        const select = pane.querySelector('select');
        if (select) select.onchange = function () { if (!entry.payload) entry.audience = this.value === 'friends' ? 'friends' : 'private'; draw(entry); };
        pane.querySelector('[data-visit-confirm]').onclick = () => save(entry);
      }
      const select = pane.querySelector('select'), confirm = pane.querySelector('[data-visit-confirm]');
      if (select) select.value = entry.audience === 'public' ? 'private' : entry.audience;
      if (select) select.disabled = Boolean(entry.payload) || entry.busy;
      confirm.disabled = entry.busy;
      confirm.textContent = entry.busy ? 'Saving…' : entry.error && entry.payload ? 'Retry same visit' : entry.audience === 'public' ? 'Share visit with everyone' : entry.audience === 'friends' ? 'Share visit with friends' : 'Save private visit';
      pane.querySelector('[data-visit-status]').textContent = entry.error || (historyState === 'unknown' ? 'Could not verify recent visits. Check Been before logging a repeat.' : 'This check covers your most recent visits only.');
      if (focus) ((select && !select.disabled) ? select : confirm).focus();
    }
    function refresh(entry, focus = false) { if (visitView && visitView.seq === generation && visitView.id === v.id) visitView.draw(entry, focus && visitView.seq === seq); }
    async function loadHistory(session) {
      const reading = ++readId;
      historyState = 'idle';
      if (!session) return;
      // A confirmed write or an ambiguous/idempotent retry takes precedence over history.
      const existing = visits.get(v.id);
      if (existing && (existing.busy || existing.payload)) return;
      if (existing?.historical) visits.delete(v.id);
      historyState = 'loading';
      try {
        const data = await C().request('/checkins');
        if (session !== syncVisitSession() || seq !== generation || reading !== readId) return;
        if (!Array.isArray(data.checkins) || data.checkins.length > 100) throw Error('Recent visits unavailable.');
        const match = data.checkins.find(x => x && x.venue_id === v.id &&
          typeof x.id === 'string' && uuidShape.test(x.id) &&
          typeof x.user_id === 'string' && uuidShape.test(x.user_id) &&
          ['private','friends','public'].includes(x.audience) && typeof x.created_at === 'string' && Number.isFinite(Date.parse(x.created_at)));
        historyState = 'ready';
        if (match) visits.set(v.id,{session,audience:match.audience,historical:true,saved:true});
        else if (visits.get(v.id)?.historical) visits.delete(v.id);
      } catch (_) {
        if (session !== syncVisitSession() || seq !== generation || reading !== readId) return;
        historyState = 'unknown';
        if (visits.get(v.id)?.historical) visits.delete(v.id);
      }
      if (visits.has(v.id)) draw(visits.get(v.id),pane.contains(document.activeElement));
      else button.textContent = 'Mark Been';
    }
    async function save(entry) {
      const session = syncVisitSession();
      if (!session || session !== entry.session || entry.busy || entry.saved || historyState === 'loading') return;
      const focused = pane.contains(document.activeElement), submittedRevision = paneRevision, audience = entry.audience;
      entry.busy = true; entry.error = ''; draw(entry);
      try {
        const identity = await C().request('/users/me');
        if (session !== syncVisitSession() || visits.get(v.id) !== entry) return;
        const owner = identity.user && identity.user.id;
        if (typeof owner !== 'string' || !owner || (entry.owner && owner !== entry.owner)) throw Error('Signed-in account could not be confirmed.');
        // Closing or switching away before any write cancels this action.
        if (seq !== generation || pane.hidden || paneRevision !== submittedRevision) return;
        if (identity.user.email_verified === false) throw Object.assign(Error('Email verification is required.'),{code:'EMAIL_VERIFICATION_REQUIRED'});
        if (!entry.payload) {
          if (!window.crypto || typeof window.crypto.randomUUID !== 'function') throw Error('Use a secure browser to save a visit.');
          entry.owner = owner;
          entry.payload = {client_id:window.crypto.randomUUID(), venue_id:v.id, audience};
        }
        const result = await C().request('/checkins', {method:'POST',body:entry.payload});
        if (session !== syncVisitSession() || visits.get(v.id) !== entry) return;
        const visit = result.checkin;
        if (!visit || visit.id !== entry.payload.client_id || visit.user_id !== owner || visit.venue_id !== v.id || visit.audience !== entry.payload.audience ||
            (visit.note != null && visit.note !== '') || !Number.isFinite(Date.parse(visit.created_at))) throw Error('The response did not confirm this visit.');
        entry.saved = true; entry.busy = false;
        refresh(entry, focused && (pane.contains(document.activeElement) || document.activeElement === document.body));
        window.dispatchEvent(new CustomEvent('sl-checkins-changed'));
      } catch (e) {
        if (session !== syncVisitSession() || visits.get(v.id) !== entry) return;
        entry.error = e.code === 'EMAIL_VERIFICATION_REQUIRED' ? 'Verify your email in your account before saving a visit, then retry.' : e.code === 'RANKING_AUDIENCE' ? 'This visit has to use the same audience as your ranking. Reload the place and try again.' : entry.payload ? 'Could not confirm that this visit was saved. Retry sends the same visit, not another one.' : e.status === 401 ? 'Please sign in again to log this visit.' : 'Could not start saving this visit. Please retry in a secure, signed-in browser.';
      } finally {
        if (session === syncVisitSession() && visits.get(v.id) === entry) { entry.busy = false; refresh(entry); }
      }
    }
    const session = syncVisitSession();
    visitView = {id:v.id,seq,reset,draw,loadHistory};
    loadHistory(session);
    if (visits.has(v.id)) draw(visits.get(v.id));
    button.onclick = () => {
      const session = syncVisitSession();
      if (!session) {
        if (window.SLAuthUI) window.SLAuthUI.open('login',button);
        else content.querySelector('[data-venue-status]').textContent = 'Sign in to log a visit.';
        return;
      }
      if (!visits.has(v.id)) visits.set(v.id,{session,audience:rankingAudience || 'private',locked:Boolean(rankingAudience),busy:false,saved:false});
      if (!rankingAudience) loadRanking();
      pane.hidden = false;
      button.setAttribute('aria-expanded','true');
      draw(visits.get(v.id),true);
    };
  }
  // Google Places photos (resolved live from the stored place ID) must credit the photo author and
  // link to the photo on Google Maps. Attribution comes from /api/photo/attribution (nothing cached).
  function googlePhotoCredit(v, url, image) {
    const m = /^\/api\/photo\?name=places\/([A-Za-z0-9_-]{10,300})\/photos\//.exec(String(url || ''));
    if (!m || !image || !image.parentNode) return;
    const credit = document.createElement('p');
    credit.className = 'sl-photo-credit sl-google-photo-credit';
    credit.textContent = 'Photo: Google Maps';
    image.parentNode.insertBefore(credit, image.nextSibling);
    if (typeof fetch !== 'function') return;
    fetch('/api/photo/attribution?place=' + encodeURIComponent(m[1]), {credentials: 'omit'}).then(r => r.ok ? r.json() : null).then(a => {
      if (!a || !credit.isConnected) return;
      credit.textContent = 'Photo: ';
      (a.authors || []).forEach((au, i) => {
        if (i) credit.appendChild(document.createTextNode(', '));
        const safe = au.uri && C().safeUrl(au.uri);
        const el = document.createElement(safe ? 'a' : 'span'); el.textContent = au.name;
        if (safe) { el.href = safe; el.target = '_blank'; el.rel = 'noopener noreferrer'; }
        credit.appendChild(el);
      });
      credit.appendChild(document.createTextNode((a.authors || []).length ? ' · Google Maps' : 'Google Maps'));
      const link = a.google_maps_uri && C().safeUrl(a.google_maps_uri);
      if (link) { const l = document.createElement('a'); l.href = link; l.target = '_blank'; l.rel = 'noopener noreferrer'; l.textContent = 'View on Google Maps'; credit.appendChild(document.createTextNode(' · ')); credit.appendChild(l); }
    }).catch(() => {});
  }
  // Open-data venue facts (OpenStreetMap ODbL, Overture CDLA) require visible attribution.
  function dataCredit(v, content) {
    const list = Array.isArray(v.data_attribution) ? v.data_attribution.filter(a => a && typeof a.text === 'string') : [];
    if (!list.length) return;
    const p = document.createElement('p'); p.className = 'sl-muted sl-data-credit'; p.textContent = 'Venue data: ';
    list.slice(0, 3).forEach((a, i) => {
      if (i) p.appendChild(document.createTextNode(' · '));
      const safe = a.url && C().safeUrl(a.url);
      const el = document.createElement(safe ? 'a' : 'span'); el.textContent = a.text.slice(0, 80);
      if (safe) { el.href = safe; el.target = '_blank'; el.rel = 'noopener noreferrer'; }
      p.appendChild(el);
    });
    content.appendChild(p);
  }
  function render(v, content) {
    const photo = window.SLVenueData.licensedPhoto && window.SLVenueData.licensedPhoto(v);
    const photoUrl = photo ? photo.url : v.thumbnail_url;
    const booking = v.booking || {}, website = C().safeUrl(v.website), directions = C().safeUrl(v.google_maps_url);
    // A provider URL is not an in-site reservation integration.
    const price = v.price_label || (Number.isInteger(v.price_level) && v.price_level > 0 && v.price_level < 5 ? '$'.repeat(v.price_level) : null);
    const isClaimed = v.is_claimed === true;
    const ownerBadge = isClaimed
      ? ' <span class="sl-owner-badge" style="display:inline-flex;align-items:center;gap:4px;margin-left:8px;padding:2px 9px;border-radius:999px;background:rgba(212,175,55,0.14);border:1px solid rgba(212,175,55,0.38);color:#e3bc54;font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;vertical-align:middle">✓ Verified Owner</span>'
      : '';
    const activePromos = Array.isArray(v.active_promos) ? v.active_promos.filter(p => p && p.title) : [];
    const promosBlock = activePromos.length
      ? '<section class="sl-vd-promos" style="margin:18px 0;padding:16px;border-radius:14px;background:rgba(212,175,55,0.08);border:1px solid rgba(212,175,55,0.26)"><h2 style="margin:0 0 10px;font-size:15px;color:#e3bc54">Specials &amp; Promotions</h2>' +
        activePromos.map(p => '<div style="padding:10px 0;border-top:1px solid rgba(255,255,255,0.08)"><strong>' + E(p.title) + '</strong>' + (p.description ? '<p class="sl-muted" style="margin:4px 0 0">' + E(p.description) + '</p>' : '') + '</div>').join('') +
        '</section>'
      : '';
    const ownerPhotos = Array.isArray(v.owner_photos) ? v.owner_photos.filter(p => p && C().safeUrl(p.url)) : [];
    const photosBlock = ownerPhotos.length
      ? '<section class="sl-vd-owner-photos" style="margin:18px 0"><h2 style="margin:0 0 10px;font-size:15px">From the Owner</h2><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px">' +
        ownerPhotos.map(p => '<figure style="margin:0;border-radius:10px;overflow:hidden;border:1px solid rgba(255,255,255,0.08);background:#12161b"><img src="' + E(C().safeUrl(p.url)) + '" alt="' + E(p.caption || v.name) + '" loading="lazy" referrerpolicy="no-referrer" style="width:100%;aspect-ratio:4/3;object-fit:cover;display:block">' + (p.caption ? '<figcaption style="padding:6px 8px;font-size:11px;color:rgba(255,255,255,0.7)">' + E(p.caption) + '</figcaption>' : '') + '</figure>').join('') +
        '</div></section>'
      : '';
    const claimLink = !isClaimed && v.id
      ? '<p class="sl-vd-claim" style="margin:18px 0 0;padding-top:12px;border-top:1px solid rgba(255,255,255,0.08);font-size:13px;color:rgba(255,255,255,0.58);text-align:right">Own this venue? <a href="/business?claim=' + encodeURIComponent(v.name) + '&amp;venue_id=' + encodeURIComponent(v.id) + '" style="color:#e3bc54;font-weight:600;text-decoration:none">Claim it →</a></p>'
      : '';
    content.innerHTML = '<h1>' + E(v.name) + '</h1><p class="sl-muted">' + E([v.type,v.neighborhood || v.city].filter(Boolean).join(' · ')) + ownerBadge + '</p>' +
      '<img class="sl-vd-image" src="' + E(photoUrl) + '"' + (photo ? ' style="height:auto;max-height:560px;object-fit:contain"' : '') + ' alt="' + E(photo ? (photo.credited ? (photo.street_view ? 'Street view near ' + v.name : v.name) : v.name + ' exterior, photographed ' + photo.date) : (v.thumbnail_url.includes('placeholder-') ? 'Venue photo unavailable' : v.name)) + '">' +
      (photo && photo.credited ? '<p class="sl-photo-credit">' + window.SLVenueData.photoCreditHtml(photo) + '</p>' : '') +
      (photo && !photo.credited ? '<p class="sl-photo-credit">Photo: <a href="' + E(photo.source) + '" target="_blank" rel="noopener noreferrer">' + E(photo.title) + ' by ' + E(photo.author) + '</a> · <a href="' + E(photo.licenseUrl) + '" target="_blank" rel="noopener noreferrer">' + E(photo.license) + '</a><br>Photographed ' + E(photo.date) + '. ' + E(photo.changes) + ' Historical exterior photo, not a current appearance or opening-hours guarantee. This photo is separately licensed; general site rights notices do not restrict its linked license.</p>' : '') +
      '<p>' + E(v.description || 'No venue description has been provided.') + '</p>' +
      '<dl class="sl-vd-fields">' + field('Address',[v.address,v.city,v.state,v.zip_code].filter(Boolean).join(', '), v, 'address') + field('Hours',friendlyHours(v.hours_display), v, 'hours_display') + field('Phone',friendlyPhone(v.phone), v, 'phone') + field('Price',price, v, 'price_level') + '</dl>' +
      (v.slug ? '<p><a href="/venues/' + encodeURIComponent(v.slug) + '">Open the shareable venue page</a></p>' : '') +
      '<p class="sl-muted">Open now: ' + E(v.open_now_status === 'open' ? 'Open according to listed hours' : v.open_now_status === 'closed' ? 'Closed according to listed hours' : 'Unknown — listed hours are missing or could not be read') + '.</p>' +
      '<p class="sl-muted">' + E(window.SLVenueData.sourceText(v)) + '</p>' +
      '<div class="sl-notice"><strong>No reservation has been made.</strong> SceneLink saves, plans and RSVPs do not book a table or buy a ticket. ' +
      'In-site reservations are unavailable for this venue. Availability, reservation requests and provider confirmations are not connected; nothing has been submitted. Booking will remain on SceneLink when a supported integration is available.</div>' +
      '<div class="sl-row">' +
      (website ? '<a class="sl-link-button sl-secondary" href="' + E(website) + '" target="_blank" rel="noopener noreferrer">Venue website ↗</a>' : '') +
      (directions ? '<a class="sl-link-button sl-secondary" href="' + E(directions) + '" target="_blank" rel="noopener noreferrer">Directions ↗</a>' : '') + '</div>' +
      '<div class="sl-row" style="margin-top:18px"><button type="button" data-save-venue>Want to Try</button><button type="button" class="sl-secondary" data-mark-been aria-controls="sl-vd-visit" aria-expanded="false">Mark Been</button><button type="button" class="sl-secondary" data-add-list>Add to list</button><a class="sl-link-button sl-secondary" href="/plan-with-friends?venue_id=' + encodeURIComponent(v.id) + '">Plan with friends</a><button type="button" class="sl-secondary" data-review-venue>Write a review</button>' +
      '<button type="button" class="sl-secondary" data-share-venue>Copy venue link</button><span data-venue-share-status role="status"></span></div>' +
      '<div data-manual-share hidden></div><section id="sl-vd-visit" class="sl-panel" data-visit-pane aria-label="Log a venue visit" hidden></section>' +
      promosBlock + photosBlock + '<p data-venue-status role="status"></p><h2>Community reviews</h2><div data-venue-reviews>Loading submitted reviews…</div>' + claimLink;
    bindVisit(v, content);
    const shareButton = content.querySelector('[data-share-venue]');
    shareButton.onclick = async () => {
      const seq = generation, status = content.querySelector('[data-venue-share-status]');
      // Start with a clean public route. Never copy filters, invitation state, or other page context.
      const link = new URL('/explore', location.origin);
      link.searchParams.set('venue', v.id);
      const manual = content.querySelector('[data-manual-share]');
      const startedFocused = document.activeElement === shareButton;
      shareButton.disabled = true;
      // Async completion belongs to this open venue only.
      try {
        await navigator.clipboard.writeText(link.href);
        if (seq !== generation) return;
        manual.hidden = true;
        status.textContent = 'Venue link copied. You can paste it into a message.';
        shareButton.disabled = false;
        if (startedFocused && document.activeElement === document.body) shareButton.focus();
      } catch (_) {
        if (seq !== generation) return;
        let input = manual.querySelector('input');
        if (!input) {
          const label = document.createElement('label');
          label.append('Venue link ');
          input = document.createElement('input');
          input.type = 'url'; input.readOnly = true;
          label.appendChild(input); manual.appendChild(label);
        }
        input.value = link.href;
        manual.hidden = false;
        status.textContent = 'Couldn’t copy automatically. Select and copy the link below.';
        if (document.activeElement === shareButton || (startedFocused && document.activeElement === document.body)) {
          input.focus(); input.select();
        }
      } finally {
        if (seq === generation) shareButton.disabled = false;
      }
    };
    const image = content.querySelector('.sl-vd-image'), placeholder = '/assets/img/placeholder-venue.svg';
    function photoUnavailable() {
      image.removeEventListener('error', photoUnavailable);
      image.alt = 'Venue photo unavailable';
      const credit = content.querySelector('.sl-photo-credit'); if (credit) credit.remove();
      if (image.getAttribute('src') !== placeholder) image.src = placeholder;
    }
    image.addEventListener('error', photoUnavailable, {once:true});
    googlePhotoCredit(v, photo ? '' : photoUrl, image);
    dataCredit(v, content);
    // A cached failure may have completed before the handler was attached.
    if (image.complete && image.naturalWidth === 0) photoUnavailable();
    content.querySelector('[data-save-venue]').onclick = async function () {
      this.disabled = true; const button = this, current = generation, status = content.querySelector('[data-venue-status]');
      try { if(window.SLVenueActions&&window.SLVenueActions.setFavorite)await window.SLVenueActions.setFavorite(v.id,true);else{const result=await C().once('save:' + v.id, () => C().request('/favorites/' + encodeURIComponent(v.id), {method:'POST'}));if(result.favorited!==true)throw new Error('The save was not confirmed. Please retry.');}
        if (current !== generation) return; button.textContent = 'Saved to Want to Try'; status.textContent = 'Venue saved to Want to Try. This is not a reservation.';
      } catch (e) { if (current === generation) { status.textContent = e.message; button.disabled = false; if(e.status===401 && window.SLAuthUI)window.SLAuthUI.open('login', button); } }
    };
    content.querySelector('[data-add-list]').onclick = function(){if(window.SLVenueActions&&window.SLVenueActions.addToList)window.SLVenueActions.addToList(v.id,this);else content.querySelector('[data-venue-status]').textContent='List controls are unavailable. Please reload.';};
    content.querySelector('[data-review-venue]').onclick = () => {
      if (window.SLReviewModal) window.SLReviewModal.open(v.id, v.name);
      else content.querySelector('[data-venue-status]').textContent = 'Reviews are unavailable. Please retry later.';
    };
  }
  async function loadReviews(id, seq) {
    try {
      const data = await C().request('/reviews?venue_id=' + encodeURIComponent(id)); if (seq !== generation) return;
      const reviews = data.reviews || data.items; if (!Array.isArray(reviews)) throw new Error('Reviews unavailable');
      const host = overlay.querySelector('[data-venue-reviews]');
      const venue = { id: id, name: (overlay.querySelector('h1') && overlay.querySelector('h1').textContent) || '' };
      if (window.SLVenueReviews) { window.SLVenueReviews.injectStyles(); window.SLVenueReviews.render(host, data, venue); bindReviewActions(host, venue); }
      else host.innerHTML = reviews.length ? reviews.map(r => '<article class="sl-item"><strong>' + E(r.display_name || r.username || 'SceneLink member') + '</strong>' +
        (Number(r.rating)>=1 && Number(r.rating)<=5 ? '<span> · ' + E(r.rating) + '/5</span>' : '') + '<p>' + E(r.content || r.body || '') + '</p></article>').join('') : '<p>No community reviews yet. Be the first to share a real visit. SceneLink does not invent ratings.</p>';
    } catch (_) { if(seq===generation){const host=overlay.querySelector('[data-venue-reviews]');if(host){if(window.SLVenueReviews)window.SLVenueReviews.unavailable(host);else host.textContent='Community reviews are unavailable. No substitute reviews are shown.';}} }
  }
  function bindReviewActions(host, venue) {
    if (!host) return;
    host.querySelectorAll('[data-review-venue]').forEach(btn => { btn.onclick = () => { if (window.SLReviewModal) window.SLReviewModal.open(venue.id, venue.name); }; });
    host.querySelectorAll('[data-edit-review]').forEach(btn => { btn.onclick = () => { if (window.SLReviewModal) window.SLReviewModal.open(venue.id, venue.name); }; });
    host.querySelectorAll('[data-delete-review]').forEach(btn => {
      btn.onclick = async () => {
        if (!window.confirm('Delete your review of this venue?')) return;
        try {
          if (window.SLApi && window.SLApi.deleteReview) await window.SLApi.deleteReview(btn.getAttribute('data-delete-review'));
          else await C().request('/reviews/' + encodeURIComponent(btn.getAttribute('data-delete-review')), { method: 'DELETE' });
          window.dispatchEvent(new CustomEvent('sl-review-posted', { detail: { venue_id: venue.id } }));
          loadReviews(venue.id, generation);
        } catch (e) { const status = overlay.querySelector('[data-venue-status]'); if (status) status.textContent = e.message || 'Could not delete review'; }
      };
    });
  }
  window.addEventListener('sl-review-posted', function (e) {
    const id = e.detail && e.detail.venue_id;
    if (id && openedId === id) loadReviews(id, generation);
  });
  function fromLocation() {
    const url = new URL(location.href), match = url.hash.match(/^#venue=(.+)$/);
    let id;
    try { id = match ? decodeURIComponent(match[1]) : url.searchParams.get('venue') || url.searchParams.get('venue_id'); }
    catch (_) { if (openedId) hide(); return; } // Malformed external links must not break page initialization.
    if (id && id !== openedId && !/plan-with-friends|\/business\b|\/claim\b/.test(location.pathname)) open(id, true);
    else if (!id && overlay && overlay.classList.contains('sl-open')) hide();
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-sl-action],.sl-vd-overlay,.sl-connected')) return;
    const trigger = e.target.closest('[data-open-venue],a[data-venue-slug],button[data-venue-slug]');
    if (trigger) { const id = trigger.dataset.openVenue || trigger.dataset.venueSlug; if (id) {e.preventDefault(); open(id);} }
  });
  window.addEventListener('popstate',fromLocation); window.addEventListener('hashchange',fromLocation);
  ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(type=>{
    window.addEventListener(type,syncVisitSession);
    document.addEventListener(type,syncVisitSession);
  });
  window.addEventListener('storage',e=>{if(e.key===null||e.key==='sl_jwt_token')syncVisitSession();});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fromLocation);else fromLocation();
  window.SLVenueDetail = {open,close};
})();

/* === js/sl-sync.js === */
/* ================================================================
   SceneLink Sync — mirrors localStorage favorites/lists into the
   backend whenever a logged-in user modifies them. On login, pulls
   server state down and merges with local.

   Non-destructive: V2 pages continue to use localStorage; this runs
   in the background to add server-side persistence for logged-in users.
   ================================================================ */
(function(){
  'use strict';
  if (!window.SLApi) return;

  // Storage keys the V2 frontend uses
  var FAV_KEY = 'sl_favorites';          // array of venue ids
  var LISTS_KEY = 'sl_lists';            // array of {id, name, items:[venueId]}

  function readFavs(){ try { return JSON.parse(localStorage.getItem(FAV_KEY)) || []; } catch(e){ return []; } }
  function readLists(){ try { return JSON.parse(localStorage.getItem(LISTS_KEY)) || []; } catch(e){ return []; } }

  // Venue IDs in V2 are integers (1,2,3…) from hardcoded data.
  // Backend expects UUIDs. We'll do a best-effort sync using venue NAME matching.
  var _venueNameToId = null;
  async function venueNameToId(name){
    if (!_venueNameToId) {
      try {
        var r = await window.SLApi.venues();
        _venueNameToId = {};
        (r.venues || []).forEach(function(v){ _venueNameToId[v.name.toLowerCase()] = v.id; });
      } catch(e) { _venueNameToId = {}; }
    }
    return _venueNameToId[(name||'').toLowerCase()];
  }

  // Expose a helper V2 pages can call with a venue name
  window.SLSync = {
    favoriteByName: async function(venueName){
      if (!window.SLApi.isLoggedIn()) return null;
      try {
        var id = await venueNameToId(venueName);
        if (!id) return null;
        return await window.SLApi.toggleFavorite(id);
      } catch(e) { console.debug('SLSync.favoriteByName err', e); return null; }
    },
  };

  // Auto-hook: whenever the page toggles a heart/save button carrying [data-venue-name],
  // the click handler may fire our sync as well. We attach a capturing listener.
  document.addEventListener('click', function(ev){
    var t = ev.target;
    while (t && t !== document) {
      if (t.matches && (t.matches('.heart-btn') || t.matches('[data-action="favorite"]') || t.classList && t.classList.contains('favorite-btn'))) {
        var name = t.getAttribute('data-venue-name') || (t.closest('[data-venue-name]') && t.closest('[data-venue-name]').getAttribute('data-venue-name'));
        if (name) window.SLSync.favoriteByName(name);
        return;
      }
      t = t.parentNode;
    }
  }, true);
})();

/* === js/sl-venue-images.js === */
/**
 * SceneLink Venue Image Curator
 * 
 * Maps venue type/cuisine/category → curated high-quality Unsplash images.
 * This provides visually distinctive, attractive imagery without Google Places API costs.
 * 
 * Strategy:
 * 1. Use venue.cover_image_url / venue.image_url if available (and not a generic default)
 * 2. Otherwise, deterministically pick a curated image based on venue characteristics
 * 3. Deterministic = same venue always gets same image (stable caching)
 */
(function(){
    'use strict';

    // High-quality, cuisine/category-specific Unsplash photos (CC0/free commercial use)
    // Organized by category → curated array. Each image is ~800px wide, optimized.
    var IMAGE_POOL = {
        // ─── Restaurants by cuisine ───
        italian: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        american: [
            '/assets/img/placeholder-event.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        japanese: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        sushi: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        chinese: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        mexican: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        thai: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        indian: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        french: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        mediterranean: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        seafood: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        steakhouse: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        pizza: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        cafe: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        coffee: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        bakery: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        dessert: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        icecream: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],

        // ─── Bars & Nightlife ───
        bar: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        cocktail: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        pub: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        brewery: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        wine: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        lounge: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        nightclub: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        club: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        rooftop: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],

        // ─── Music & Entertainment ───
        music: [
            '/assets/img/placeholder-event.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        livemusic: [
            '/assets/img/placeholder-event.svg',
            '/assets/img/placeholder-venue.svg'
        ],
        jazz: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-event.svg'
        ],
        venue: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-event.svg'
        ],

        // ─── Generic fallback (attractive Boston-vibe restaurant/bar) ───
        default: [
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg',
            '/assets/img/placeholder-venue.svg'
        ]
    };

    // Deterministic hash: same venue name → same image pick
    function hashName(str){
        var h = 0, s = String(str||'');
        for (var i = 0; i < s.length; i++){
            h = ((h << 5) - h) + s.charCodeAt(i);
            h |= 0;
        }
        return Math.abs(h);
    }

    function categorize(v){
        var hints = [
            v.cuisine, v.cuisine_type, v.type, v.category, v.subcategory,
            v.genre, v.vibe, v.name
        ].map(function(x){ return (x||'').toString().toLowerCase(); }).join(' ');

        // Specific cuisines first (more specific wins)
        if (/\b(sushi|ramen)\b/.test(hints)) return 'sushi';
        if (/\b(japanese)\b/.test(hints)) return 'japanese';
        if (/\b(italian|pasta|trattoria|osteria)\b/.test(hints)) return 'italian';
        if (/\b(pizza|pizzeria)\b/.test(hints)) return 'pizza';
        if (/\b(mexican|taco|taqueria|burrito)\b/.test(hints)) return 'mexican';
        if (/\b(thai)\b/.test(hints)) return 'thai';
        if (/\b(indian|curry|tandoor)\b/.test(hints)) return 'indian';
        if (/\b(chinese|dim sum|szechuan|cantonese)\b/.test(hints)) return 'chinese';
        if (/\b(french|brasserie|bistro)\b/.test(hints)) return 'french';
        if (/\b(mediterranean|greek|turkish|lebanese)\b/.test(hints)) return 'mediterranean';
        if (/\b(seafood|oyster|lobster)\b/.test(hints)) return 'seafood';
        if (/\b(steakhouse|steak house)\b/.test(hints)) return 'steakhouse';
        if (/\b(bakery|patisserie|pastries)\b/.test(hints)) return 'bakery';
        if (/\b(ice[-\s]?cream|gelato|creamery)\b/.test(hints)) return 'icecream';
        if (/\b(dessert)\b/.test(hints)) return 'dessert';
        if (/\b(coffee|espresso)\b/.test(hints)) return 'coffee';
        if (/\b(cafe|café)\b/.test(hints)) return 'cafe';

        // Nightlife categories
        if (/\b(nightclub|night_club|discoteca)\b/.test(hints)) return 'nightclub';
        if (/\b(rooftop)\b/.test(hints)) return 'rooftop';
        if (/\b(brewery|beer garden|taproom)\b/.test(hints)) return 'brewery';
        if (/\b(pub|tavern)\b/.test(hints)) return 'pub';
        if (/\b(wine bar|winery)\b/.test(hints)) return 'wine';
        if (/\b(cocktail|speakeasy)\b/.test(hints)) return 'cocktail';
        if (/\b(lounge)\b/.test(hints)) return 'lounge';
        if (/\b(jazz)\b/.test(hints)) return 'jazz';
        if (/\b(live[-\s]?music)\b/.test(hints)) return 'livemusic';
        if (/\b(music)\b/.test(hints)) return 'music';
        if (/\b(club)\b/.test(hints)) return 'club';
        if (/\b(bar)\b/.test(hints)) return 'bar';
        if (/\b(american|burger|diner|grill)\b/.test(hints)) return 'american';
        if (/\b(venue)\b/.test(hints)) return 'venue';
        if (/\b(restaurant)\b/.test(hints)) return 'american'; // restaurant default

        return 'default';
    }

    // Detect if an image URL is a generic stock fallback that should be replaced
    function isGenericFallback(url){
        if (!url) return true;
        // Old default fallback from various JS files
        if (url.indexOf('photo-1414235077428-338989a2e8c0') !== -1) return true;
        return false;
    }

    function pickImage(venue){
        if (!venue) return IMAGE_POOL.default[0];

        // Prefer existing real image if it's not the generic stock fallback.
        // thumbnail_url is the canonical field returned by /api/venues?view=card
        // (Phase 2D — resolves via Netlify /api/photo proxy to Google Places photos).
        var existing = venue.thumbnail_url || venue.cover_image_url || venue.image_url ||
                       (venue.image_urls && venue.image_urls[0]);
        if (existing && !isGenericFallback(existing)) return existing;

        // Otherwise pick deterministically from category pool
        var cat = categorize(venue);
        var pool = IMAGE_POOL[cat] || IMAGE_POOL.default;
        var idx = hashName(venue.name || venue.id || '') % pool.length;
        return pool[idx];
    }

    // Google Places photos (the /api/photo proxy and Google image hosts) are shown on venue pages with attribution,
    // but not on our own Leaflet/OSM/CARTO maps: Google asks that its Places photos appear alongside Google maps.
    var GOOGLE_IMG = /(?:^|[\/\.])(?:api\/photo(?:[?\/]|$)|places\.googleapis\.com|maps\.googleapis\.com|maps\.gstatic\.com|lh\d*\.googleusercontent\.com|googleusercontent\.com)/i;
    function isGoogleImage(url){ return !!url && GOOGLE_IMG.test(String(url)); }
    function pickForMap(venue){
        if (!venue) return pickImage(venue);
        var v = {};
        for (var k in venue) if (Object.prototype.hasOwnProperty.call(venue, k)) v[k] = venue[k];
        ['thumbnail_url','cover_image_url','image_url'].forEach(function(f){ if (isGoogleImage(v[f])) v[f] = null; });
        if (v.image_urls && v.image_urls.length) v.image_urls = v.image_urls.filter(function(u){ return !isGoogleImage(u); });
        return pickImage(v);
    }

    // Expose globally for all frontend pages
    window.SLVenueImages = {
        pick: pickImage,
        pickForMap: pickForMap,
        isGoogleImage: isGoogleImage,
        categorize: categorize,
        pool: IMAGE_POOL
    };
})();

/* === js/sl-analytics.js === */
/**
 * SceneLink First-Party Analytics
 *
 * Lightweight event tracker. Stores events in localStorage (queue),
 * best-effort POSTs to /api/analytics/event, non-blocking.
 * Respects Do Not Track header.
 */
(function(){
    'use strict';

    if (navigator.doNotTrack === '1' || window.doNotTrack === '1') {
        window.SLAnalytics = { track: function(){}, flush: function(){}, disabled: true };
        return;
    }

    var SESSION_KEY = 'sl_analytics_session';
    var QUEUE_KEY = 'sl_analytics_queue';
    var MAX_QUEUE = 50;
    var FLUSH_DELAY_MS = 5000; // debounce
    var FLUSH_ENDPOINT = '/api/analytics/event'; // best-effort, non-blocking

    // Session management: new session every 30min of inactivity
    function getSession(){
        var s;
        try { s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch(_){}
        if (!s || (Date.now() - s.last) > 30 * 60 * 1000) {
            s = {
                id: 'sess_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
                start: Date.now(),
                last: Date.now()
            };
        }
        s.last = Date.now();
        try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch(_){}
        return s;
    }

    function getUserId(){
        // Prefer real auth user, fall back to anonymous ID
        try {
            var uc = JSON.parse(localStorage.getItem('sl_user_cache') || 'null');
            if (uc && uc.id) return { user_id: uc.id, anon: false };
        } catch(_){}
        var aid = localStorage.getItem('sl_anon_id');
        if (!aid) {
            aid = 'anon_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
            try { localStorage.setItem('sl_anon_id', aid); } catch(_){}
        }
        return { user_id: aid, anon: true };
    }

    function getQueue(){
        try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch(_){ return []; }
    }
    function setQueue(q){
        try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-MAX_QUEUE))); } catch(_){}
    }

    var flushTimer;
    function scheduleFlush(){
        clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
    }

    function flush(){
        var q = getQueue();
        if (!q.length) return;
        // Best-effort POST; keep in queue on failure
        var toSend = q.slice();
        try {
            var body = JSON.stringify({ events: toSend });
            var headers = { 'Content-Type': 'application/json' };
            var token = localStorage.getItem('sl_jwt_token');
            if (token) headers['Authorization'] = 'Bearer ' + token;

            // Use sendBeacon for reliability on page unload
            if (navigator.sendBeacon && document.visibilityState === 'hidden') {
                var blob = new Blob([body], { type: 'application/json' });
                navigator.sendBeacon(FLUSH_ENDPOINT, blob);
                setQueue([]);
                return;
            }
            fetch(FLUSH_ENDPOINT, {
                method: 'POST',
                headers: headers,
                body: body,
                keepalive: true
            }).then(function(r){
                if (r.ok) setQueue([]);
                // On non-ok, leave queue for retry
            }).catch(function(){
                // Network error — keep queue
            });
        } catch(_){}
    }

    function track(event, properties){
        try {
            var sess = getSession();
            var who = getUserId();
            var evt = {
                event: event,
                ts: Date.now(),
                session_id: sess.id,
                user_id: who.user_id,
                anon: who.anon,
                url: location.pathname + location.search,
                referrer: document.referrer || null,
                ...(properties || {})
            };
            var q = getQueue();
            q.push(evt);
            setQueue(q);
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

/* === js/sl-capacitor-bridge.js === */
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

/* === js/sl-pwa-boot.js === */
/**
 * SL PWA Boot — service worker registration + update prompt
 * Registers /sw.js, listens for updates, shows a non-intrusive "Update available" toast.
 */
(function () {
  if (window.__SL_PWA_BOOT__) return;
  window.__SL_PWA_BOOT__ = true;

  if (!('serviceWorker' in navigator)) return;
  // Skip in Capacitor native — it uses its own asset serving
  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) return;

  function showUpdateToast(registration) {
    if (document.getElementById('sl-pwa-update-toast')) return;
    var t = document.createElement('div');
    t.id = 'sl-pwa-update-toast';
    t.style.cssText = [
      'position:fixed;left:50%;transform:translateX(-50%);z-index:999999;',
      'background:#0d0d0d;color:#fff;border:1px solid #D4AF37;border-radius:12px;',
      'padding:12px 18px;box-shadow:0 8px 28px rgba(0,0,0,0.5);',
      'font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;',
      'display:flex;align-items:center;gap:12px;max-width:420px;',
      'bottom:calc(80px + env(safe-area-inset-bottom, 0px));'
    ].join('');
    t.innerHTML =
      '<span style="flex:1;">A new version of SceneLink is available.</span>' +
      '<button id="sl-pwa-refresh" style="background:#D4AF37;color:#000;border:none;padding:8px 14px;border-radius:8px;font-weight:600;cursor:pointer;">Refresh</button>' +
      '<button id="sl-pwa-dismiss" style="background:transparent;color:rgba(255,255,255,0.55);border:none;padding:8px;cursor:pointer;font-size:18px;">×</button>';
    document.body.appendChild(t);
    document.getElementById('sl-pwa-refresh').addEventListener('click', function () {
      if (registration.waiting) {
        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      location.reload();
    });
    document.getElementById('sl-pwa-dismiss').addEventListener('click', function () {
      try { t.remove(); } catch(_){}
    });
  }

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function (reg) {
      // When a new SW is waiting, prompt
      if (reg.waiting) showUpdateToast(reg);
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateToast(reg);
          }
        });
      });
    }).catch(function (e) {
      console.warn('[pwa] SW register failed', e.message);
    });

    // Reload when controller changes (after skipWaiting) — but only when an
    // older worker was already controlling this page. On a first visit the new
    // worker claims the page (clients.claim) and reloading there would load
    // every page twice for new visitors.
    var refreshing = false;
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing || !hadController) return;
      refreshing = true;
      location.reload();
    });
  });

  // ── Install prompt (Add to Home Screen) ─────────────────────────────
  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    // Expose programmatic install
    window.SLInstallPrompt = {
      available: true,
      show: function () {
        if (!deferredPrompt) return Promise.resolve('unavailable');
        deferredPrompt.prompt();
        return deferredPrompt.userChoice.then(function (r) {
          deferredPrompt = null;
          window.SLInstallPrompt.available = false;
          return r.outcome;
        });
      }
    };
  });
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    if (window.SLInstallPrompt) window.SLInstallPrompt.available = false;
    console.log('[pwa] installed');
  });
})();

/* === js/sl-report-modal.js === */
/**
 * SL Report Modal — UGC moderation required by App Store Guideline 1.2
 *
 * Usage (from any button):
 *   <button data-action="report" data-target-type="post" data-target-id="{uuid}">Report</button>
 *
 * Or programmatically:
 *   window.SLReportModal.open('post', '<uuid>', { label: 'this post' });
 *
 * Reasons map 1:1 to backend CHECK constraint.
 */
(function () {
  if (window.__SL_REPORT_MODAL__) return;
  window.__SL_REPORT_MODAL__ = true;

  var REASONS = [
    { k: 'spam',           l: 'Spam or scam' },
    { k: 'harassment',     l: 'Harassment or bullying' },
    { k: 'hate_speech',    l: 'Hate speech' },
    { k: 'violence',       l: 'Violence or threats' },
    { k: 'sexual_content', l: 'Sexual or explicit content' },
    { k: 'misinformation', l: 'Misinformation' },
    { k: 'illegal',        l: 'Illegal activity' },
    { k: 'impersonation',  l: 'Impersonation' },
    { k: 'self_harm',      l: 'Self-harm or suicide' },
    { k: 'other',          l: 'Something else' }
  ];

  function esc(s) { return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function injectStyle() {
    if (document.getElementById('sl-report-modal-style')) return;
    var s = document.createElement('style');
    s.id = 'sl-report-modal-style';
    s.textContent = [
      '.sl-rep-ov{position:fixed;inset:0;background:rgba(0,0,0,0.82);z-index:99999;',
      ' display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(6px);}',
      '.sl-rep-m{background:#111;border:1px solid rgba(255,255,255,0.1);border-radius:16px;',
      ' width:100%;max-width:440px;max-height:90vh;overflow-y:auto;padding:26px;color:#fff;',
      ' font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}',
      '.sl-rep-m h3{margin:0 0 6px 0;font-size:18px;color:#fff;}',
      '.sl-rep-m p.sl-rep-sub{color:rgba(255,255,255,0.6);font-size:13px;margin:0 0 18px 0;}',
      '.sl-rep-m .sl-rep-row{display:flex;align-items:center;gap:10px;padding:12px 14px;',
      ' border:1px solid rgba(255,255,255,0.1);border-radius:10px;margin-bottom:8px;cursor:pointer;',
      ' transition:all 0.15s;}',
      '.sl-rep-m .sl-rep-row:hover{border-color:#D4AF37;background:rgba(212,175,55,0.06);}',
      '.sl-rep-m .sl-rep-row.sel{border-color:#D4AF37;background:rgba(212,175,55,0.1);}',
      '.sl-rep-m .sl-rep-row input{margin:0;}',
      '.sl-rep-m .sl-rep-row label{flex:1;cursor:pointer;font-size:14px;color:#fff;}',
      '.sl-rep-m textarea{width:100%;background:#0a0a0a;border:1px solid rgba(255,255,255,0.15);',
      ' color:#fff;border-radius:8px;padding:10px;font:inherit;font-size:13px;min-height:70px;',
      ' resize:vertical;margin:14px 0 6px 0;box-sizing:border-box;}',
      '.sl-rep-m textarea:focus{outline:none;border-color:#D4AF37;}',
      '.sl-rep-m .sl-rep-actions{display:flex;gap:10px;margin-top:18px;}',
      '.sl-rep-m .sl-rep-btn{flex:1;padding:12px;border-radius:10px;font-weight:600;',
      ' font-size:14px;cursor:pointer;border:none;transition:all 0.15s;}',
      '.sl-rep-m .sl-rep-btn.ghost{background:transparent;color:rgba(255,255,255,0.6);',
      ' border:1px solid rgba(255,255,255,0.15);}',
      '.sl-rep-m .sl-rep-btn.ghost:hover{color:#fff;border-color:rgba(255,255,255,0.3);}',
      '.sl-rep-m .sl-rep-btn.primary{background:#e53935;color:#fff;}',
      '.sl-rep-m .sl-rep-btn.primary:hover{background:#c62828;}',
      '.sl-rep-m .sl-rep-btn.primary:disabled{opacity:0.4;cursor:not-allowed;}',
      '.sl-rep-err{color:#e57373;font-size:13px;margin-top:8px;}',
      '.sl-rep-ok{color:#81c784;font-size:13px;margin-top:8px;}'
    ].join('\n');
    document.head.appendChild(s);
  }

  function toast(msg, kind) {
    if (window.SLToast) return window.SLToast(msg, 2800, kind || 'success');
    // fallback
    try { console.log('[report]', kind || '', msg); } catch(_){}
  }

  function open(targetType, targetId, opts) {
    opts = opts || {};
    if (!targetType || !targetId) return;

    // Require login
    var tok = null;
    try { tok = localStorage.getItem('sl_jwt_token'); } catch(_) {}
    if (!tok) {
      if (window.SLAuthOpen) window.SLAuthOpen();
      else toast('Sign in to report content', 'error');
      return;
    }

    injectStyle();

    // Remove any existing modal
    var prev = document.getElementById('slReportOverlay');
    if (prev) prev.remove();

    var subject = opts.label || (targetType + ' content');

    var ov = document.createElement('div');
    ov.className = 'sl-rep-ov';
    ov.id = 'slReportOverlay';
    ov.innerHTML =
      '<div class="sl-rep-m" role="dialog" aria-modal="true" aria-labelledby="slRepTitle">' +
        '<h3 id="slRepTitle">Report ' + esc(subject) + '</h3>' +
        '<p class="sl-rep-sub">Help us keep SceneLink safe. Your report is anonymous to the person being reported.</p>' +
        '<div id="slRepReasons">' +
          REASONS.map(function (r) {
            return '<div class="sl-rep-row" data-k="' + r.k + '">' +
              '<input type="radio" name="slRepReason" id="slr_' + r.k + '" value="' + r.k + '">' +
              '<label for="slr_' + r.k + '">' + esc(r.l) + '</label>' +
            '</div>';
          }).join('') +
        '</div>' +
        '<textarea id="slRepDetails" placeholder="Optional — add more context (max 1000 chars)" maxlength="1000"></textarea>' +
        '<div id="slRepErr" class="sl-rep-err" style="display:none;"></div>' +
        '<div class="sl-rep-actions">' +
          '<button class="sl-rep-btn ghost" id="slRepCancel">Cancel</button>' +
          '<button class="sl-rep-btn primary" id="slRepSubmit" disabled>Submit report</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';

    function close() {
      try { ov.remove(); } catch(_) {}
      document.body.style.overflow = '';
    }

    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.getElementById('slRepCancel').addEventListener('click', close);

    var chosen = null;
    ov.querySelectorAll('.sl-rep-row').forEach(function (row) {
      row.addEventListener('click', function () {
        chosen = row.dataset.k;
        ov.querySelectorAll('.sl-rep-row').forEach(function (r) { r.classList.remove('sel'); });
        row.classList.add('sel');
        var radio = row.querySelector('input[type=radio]');
        if (radio) radio.checked = true;
        document.getElementById('slRepSubmit').disabled = false;
      });
    });

    document.getElementById('slRepSubmit').addEventListener('click', function () {
      if (!chosen) return;
      var err = document.getElementById('slRepErr');
      err.style.display = 'none';
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Submitting…';
      var details = (document.getElementById('slRepDetails').value || '').trim().slice(0, 1000);

      window.SLApi.reportContent(targetType, targetId, chosen, details).then(function (r) {
        close();
        if (r && r.already_reported) {
          toast('Already reported — thanks for letting us know.', 'success');
        } else {
          toast('Report submitted. Our team will review it shortly.', 'success');
        }
      }).catch(function (e) {
        err.textContent = (e && e.message) || 'Could not submit report';
        err.style.display = 'block';
        btn.disabled = false;
        btn.textContent = 'Submit report';
      });
    });
  }

  // Delegated click for any [data-action="report"]
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-action="report"]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    open(btn.dataset.targetType, btn.dataset.targetId, { label: btn.dataset.targetLabel });
  });

  window.SLReportModal = { open: open };
})();

/* === js/sl-account-settings.js === */
/**
 * SL Account Settings — mounts account controls in the owner's Privacy & settings
 * panel, with a main-content fallback for legacy profile pages.
 *
 * Confirmation uses password re-entry or a recent verified provider sign-in,
 * as required by the server for the current account.
 */
(function () {
  if (window.__SL_ACCOUNT_SETTINGS__) return;
  window.__SL_ACCOUNT_SETTINGS__ = true;

  // Only run on profile page (and only for signed-in users)
  function isProfilePage() {
    var p = (location.pathname || '').toLowerCase();
    return p.endsWith('/profile.html') || p === '/profile' || p.endsWith('/profile/');
  }

  function esc(s) { return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function injectStyle() {
    if (document.getElementById('sl-account-settings-style')) return;
    var s = document.createElement('style');
    s.id = 'sl-account-settings-style';
    s.textContent = [
      '.sl-acct-settings{margin:32px auto 48px;max-width:960px;padding:0 20px;}',
      '#slspPanelSettings>.sl-acct-settings{margin:16px 0 0;max-width:none;padding:0;}',
      '.sl-acct-card{background:var(--sl-ui-surface,#191e23);border:1px solid var(--sl-ui-border,#49535e);',
      ' border-radius:var(--sl-ui-radius,12px);padding:22px;}',
      '.sl-acct-card h3{margin:0 0 6px 0;font-size:16px;color:var(--sl-ui-text,#f5f6f7);}',
      '.sl-acct-card p{margin:0 0 16px 0;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;}',
      '.sl-acct-danger{border-color:rgba(229,57,53,0.35);}',
      '.sl-acct-danger h3{color:#ff8a80;}',
      '.sl-acct-btn{background:transparent;color:#ff8a80;border:1px solid rgba(229,57,53,0.4);',
      ' min-height:44px;padding:10px 16px;border-radius:var(--sl-ui-radius,12px);font-size:14px;font-weight:600;cursor:pointer;',
      ' transition:all 0.15s;}',
      '.sl-acct-btn:hover{background:rgba(229,57,53,0.1);border-color:#e53935;color:#fff;}',
      '.sl-acct-btn.neutral{color:rgba(255,255,255,0.7);border-color:rgba(255,255,255,0.2);}',
      '.sl-acct-btn.neutral:hover{color:#fff;border-color:#D4AF37;}',
      '#slspPanelSettings .sl-acct-btn{background:transparent;color:#ff8a80;border-color:rgba(229,57,53,0.4);}',
      '#slspPanelSettings .sl-acct-btn:hover{background:rgba(229,57,53,0.1);color:#fff;border-color:#e53935;}',
      '#slspPanelSettings .sl-acct-btn.neutral{color:var(--sl-ui-text,#f5f6f7);border-color:var(--sl-ui-border,#49535e);}',
      '#slspPanelSettings .sl-acct-btn.neutral:hover{background:var(--sl-ui-raised,#252b31);border-color:var(--sl-ui-gold,#e3bc54);}',
      '.sl-acct-ov{position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:99999;',
      ' display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;overflow:auto;backdrop-filter:blur(6px);}',
      '.sl-acct-m{background:var(--sl-ui-surface,#191e23);border:1px solid var(--sl-ui-border,#49535e);border-radius:var(--sl-ui-radius,12px);',
      ' width:100%;max-width:460px;max-height:calc(100dvh - 40px);overflow:auto;box-sizing:border-box;padding:28px;color:var(--sl-ui-text,#f5f6f7);box-shadow:var(--sl-ui-shadow,0 18px 60px rgb(0 0 0 / 28%));',
      ' font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}',
      '.sl-acct-m h2{margin:0 0 10px 0;font-size:20px;color:#ff8a80;}',
      '.sl-acct-m p{margin:0 0 16px 0;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;}',
      '.sl-acct-m ul{margin:0 0 18px 20px;padding:0;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;}',
      '.sl-acct-m ul li{margin-bottom:4px;}',
      '.sl-acct-m input{width:100%;min-height:44px;background:var(--sl-ui-bg,#101316);',
      ' border:1px solid var(--sl-ui-border,#49535e);color:var(--sl-ui-text,#f5f6f7);border-radius:var(--sl-ui-radius,12px);padding:12px;',
      ' font-size:16px;box-sizing:border-box;margin-bottom:12px;}',
      '.sl-acct-m label{display:block;margin-bottom:6px;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;}',
      '.sl-acct-m .sl-acct-link{min-height:44px;background:none;border:0;padding:8px 0;color:var(--sl-ui-gold,#e3bc54);text-decoration:underline;font:inherit;font-size:14px;cursor:pointer;}',
      '.sl-acct-m [hidden]{display:none!important;}',
      '.sl-acct-settings :focus-visible,.sl-acct-m :focus-visible{outline:3px solid var(--sl-ui-focus,#f4d88e);outline-offset:3px;}',
      '.sl-acct-m .sl-acct-actions{display:flex;gap:10px;margin-top:12px;}',
      '.sl-acct-m .sl-acct-actions button{flex:1;min-height:44px;padding:12px;border-radius:var(--sl-ui-radius,12px);',
      ' font-weight:600;font-size:14px;cursor:pointer;border:none;}',
      '.sl-acct-m .sl-acct-actions .cancel{background:transparent;color:rgba(255,255,255,0.7);',
      ' border:1px solid rgba(255,255,255,0.15);}',
      '.sl-acct-m .sl-acct-actions .confirm{background:#e53935;color:#fff;}',
      '.sl-acct-m .sl-acct-actions .confirm:disabled{opacity:0.35;cursor:not-allowed;}',
      '.sl-acct-err{color:#e57373;font-size:13px;margin:6px 0 12px;}'
    ].join('\n');
    document.head.appendChild(s);
  }

  var closeDialog = null, pendingOwners = new Set();
  function sessionKey(){
    try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; }
  }

  var observedSession = sessionKey(), sessionGeneration = 0;

  function updateDeleteButton(){
    var button = document.getElementById('slAcctDeleteBtn');
    if (!button) return;
    button.disabled = pendingOwners.has(sessionKey());
    button.textContent = button.disabled ? 'Deletion request pending…' : 'Delete my account';
  }
  function openDeleteModal() {
    var owner = sessionKey();
    if (!owner || pendingOwners.has(owner)) return;
    if (closeDialog) closeDialog();
    var returnFocus = document.activeElement;
    var oldOverflow = document.body.style.overflow;
    var closed = false, generation = sessionGeneration, requirementsTimer = null, requirementsRequest = 0, cancelRequirements = null;
    function ownsSession(){ return sessionKey() === owner && sessionGeneration === generation; }
    function ownsDialog(){ return !closed && ownsSession(); }
    var status = document.getElementById('slAcctStatus');
    if (status) status.textContent = '';

    injectStyle();
    var prev = document.getElementById('slAcctDelOverlay');
    if (prev) prev.remove();

    var pwField =
      '<div id="slAcctPasswordFields" hidden>' +
        '<label for="slAcctPw">Re-enter your SceneLink password</label>' +
        '<input type="password" id="slAcctPw" placeholder="Your password" autocomplete="current-password" disabled>' +
        '<button type="button" id="slAcctRecover" class="sl-acct-link">Forgot your password?</button>' +
      '</div>';

    var ov = document.createElement('div');
    ov.className = 'sl-acct-ov';
    ov.id = 'slAcctDelOverlay';
    ov.innerHTML =
      '<div class="sl-acct-m" role="dialog" aria-modal="true" aria-labelledby="slAcctDelTitle">' +
        '<h2 id="slAcctDelTitle">Delete your account?</h2>' +
        '<p>This is permanent and cannot be undone. The following will be deleted:</p>' +
        '<ul>' +
          '<li>Your profile, posts, reviews, and check-ins</li>' +
          '<li>Your friend connections and messages you sent</li>' +
          '<li>Your plans and all plan invitations</li>' +
          '<li>Your notifications and push-token registrations</li>' +
        '</ul>' +
        '<p>A deletion receipt retains your account ID and deletion time.</p>' +
        '<p>Type <b>DELETE</b> to confirm.</p>' +
        '<input type="text" aria-label="Type DELETE to confirm account deletion" id="slAcctConfirm" placeholder="Type DELETE to confirm" autocomplete="off">' +
        '<p id="slAcctRequirementStatus" role="status" aria-live="polite">Checking how to confirm your account…</p>' +
        '<p id="slAcctAppleRevokeNotice" hidden>Apple access is not revoked automatically. After deletion, we will show how to disconnect SceneLink in your Apple Account settings.</p>' +
        '<button type="button" id="slAcctRetryRequirements" class="sl-acct-link" hidden>Try again</button>' +
        '<button type="button" id="slAcctReauthenticate" class="sl-acct-link" hidden>Sign in again</button>' +
        pwField +
        '<div id="slAcctErr" role="alert" class="sl-acct-err" style="display:none;"></div>' +
        '<div class="sl-acct-actions">' +
          '<button class="cancel" id="slAcctCancel">Keep my account</button>' +
          '<button class="confirm" id="slAcctConfirmBtn" disabled>Delete permanently</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';

    function close() {
      if (closed) return;
      closed = true;
      requirementsRequest++;
      if (requirementsTimer) clearTimeout(requirementsTimer);
      if (cancelRequirements) cancelRequirements();
      ov.querySelectorAll("input, textarea").forEach(function(input){ input.value = ""; });
      closeDialog = null;
      try { ov.remove(); } catch(_){}
      document.body.style.overflow = oldOverflow;
      if (returnFocus && returnFocus.isConnected && !returnFocus.disabled) returnFocus.focus();
      else if (ownsSession()) {
        var replacement = document.getElementById('slAcctDeleteBtn');
        if (replacement && !replacement.disabled && !replacement.closest('[hidden]')) replacement.focus();
      }
      document.removeEventListener('keydown', onKey);
    }
    closeDialog = close;
    function onKey(e){
      if(e.key === 'Escape') { e.preventDefault(); close(); return; }
      if(e.key !== 'Tab') return;
      var items = Array.from(ov.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href]')).filter(function(item){ return !item.closest('[hidden]'); });
      var first = items[0], last = items[items.length - 1];
      if (!first) return;
      if (e.shiftKey && (document.activeElement === first || !ov.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !ov.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    document.getElementById('slAcctRecover').addEventListener('click', function(){
      close();
      if(window.SLAuthUI && window.SLAuthUI.open) window.SLAuthUI.open('forgot');
    });
    document.getElementById('slAcctReauthenticate').addEventListener('click', function(){
      close();
      if(window.SLAuthUI && window.SLAuthUI.open) window.SLAuthUI.open('login');
    });

    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.getElementById('slAcctCancel').addEventListener('click', close);

    var confirmInput = document.getElementById('slAcctConfirm');
    var pwInput = document.getElementById('slAcctPw');
    var confirmBtn = document.getElementById('slAcctConfirmBtn');
    var confirmation = null;
    var requirementStatus = document.getElementById('slAcctRequirementStatus');
    var retryRequirements = document.getElementById('slAcctRetryRequirements');
    var reauthenticate = document.getElementById('slAcctReauthenticate');

    function checkReady() {
      var typed = (confirmInput.value || '').trim() === 'DELETE';
      var confirmed = confirmation && confirmation.can_delete && (confirmation.method === 'recent_provider_sign_in' || pwInput.value.length >= 1);
      confirmBtn.disabled = deleting || !(typed && confirmed);
    }
    confirmInput.addEventListener('input', checkReady);
    if (pwInput) pwInput.addEventListener('input', checkReady);

    var deleting = false;
    function loadRequirements(){
      var attempt = ++requirementsRequest;
      confirmation = null;
      requirementStatus.textContent = 'Checking how to confirm your account…';
      retryRequirements.hidden = true;
      reauthenticate.hidden = true;
      document.getElementById('slAcctAppleRevokeNotice').hidden = true;
      document.getElementById('slAcctPasswordFields').hidden = true;
      pwInput.disabled = true;
      pwInput.value = '';
      checkReady();
      var request;
      try { request = window.SLApi.accountDeletionRequirements(); } catch(error) { request = Promise.reject(error); }
      var timer;
      var cancel;
      var timeout = new Promise(function(_resolve,reject){
        cancel = cancelRequirements = function(){ reject(new Error('Confirmation check dismissed')); };
        timer = requirementsTimer = setTimeout(function(){ reject(new Error('Confirmation check timed out')); },12000);
      });
      Promise.race([Promise.resolve(request),timeout]).then(function(result){
        if(!ownsDialog() || attempt !== requirementsRequest) return;
        var c = result && result.confirmation;
        if(!c || ['password','recent_provider_sign_in','unavailable'].indexOf(c.method) < 0 ||
          [null,'google','apple'].indexOf(c.provider) < 0 || typeof c.can_delete !== 'boolean' || typeof c.recent_sign_in_required !== 'boolean' || c.recent_sign_in_window_seconds !== 300 ||
          (c.method === 'password' && (!c.can_delete || c.recent_sign_in_required)) ||
          (c.method === 'recent_provider_sign_in' && (!c.provider || c.can_delete === c.recent_sign_in_required)) ||
          (c.method === 'unavailable' && c.can_delete)) throw new Error('Invalid account confirmation response');
        confirmation = c;
        document.getElementById('slAcctAppleRevokeNotice').hidden = c.provider !== 'apple';
        if(c.method === 'password'){
          document.getElementById('slAcctPasswordFields').hidden = false;
          pwInput.disabled = false;
          requirementStatus.textContent = 'Confirm with your SceneLink password.';
        }else if(c.method === 'recent_provider_sign_in'){
          var providerName = c.provider === 'apple' ? 'Apple' : 'Google';
          requirementStatus.textContent = c.can_delete ? 'Your recent '+providerName+' sign-in confirms this account. Type DELETE to continue.' : 'Sign in again with '+providerName+', then reopen account deletion within five minutes.';
          reauthenticate.hidden = c.can_delete;
        }else{
          requirementStatus.textContent = 'We could not confirm an available sign-in method for deletion. Contact info@scenelink.app for help.';
          retryRequirements.hidden = false;
        }
        checkReady();
      }).catch(function(){
        if(!ownsDialog() || attempt !== requirementsRequest) return;
        confirmation = null;
        requirementStatus.textContent = 'We could not confirm how to delete this account. Your account has not been deleted. Please try again.';
        retryRequirements.hidden = false;
        checkReady();
      }).finally(function(){ clearTimeout(timer); if(requirementsTimer === timer) requirementsTimer = null; if(cancelRequirements === cancel) cancelRequirements = null; });
    }
    retryRequirements.addEventListener('click',loadRequirements);
    confirmBtn.addEventListener('click', function () {
      if(deleting || confirmBtn.disabled) return;
      if (!ownsDialog()) { close(); return; }
      deleting = true;
      pendingOwners.add(owner);
      updateDeleteButton();
      var err = document.getElementById('slAcctErr');
      err.style.display = 'none';
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Deleting…';
      var pw = confirmation.method === 'password' ? pwInput.value : '';
      var reason = '';

      var request;
      try { request = window.SLApi.deleteAccount(pw, reason, 'DELETE'); } catch(e) { request = Promise.reject(e); }
      pwInput.value = '';
      var deletionTimer;
      var deadline = new Promise(function(_resolve,reject){
        deletionTimer = setTimeout(function(){
          var error = new Error('The deletion outcome is unknown because the request timed out. Reload this page to check your account before trying again.');
          error.code = 'ACCOUNT_DELETION_OUTCOME_UNKNOWN';
          reject(error);
        },20000);
      });
      // A hung fetch or response body cannot keep the account controls disabled.
      // Once the deadline wins, later completion must never claim success or
      // clear a session, even if the same person has opened a new request.
      Promise.race([Promise.resolve(request),deadline]).then(function (result) {
        if (!ownsSession()) return;
        if(!result || result.deleted !== true) throw new Error('Deletion was not confirmed. Please try again.');
        var manualAppleRevocation = result.apple_revocation_required === true;
        close();
        // Preserve native push cleanup while this is still the deleted session.
        if (window.Capacitor && window.SLPush && window.SLPush.unregister) {
          try { Promise.resolve(window.SLPush.unregister()).catch(function(){}); } catch(_){}
        }
        // End the deleted session through the shared auth lifecycle. The API already
        // revoked its sessions; logout also clears caches and broadcasts locally.
        if (window.SLAuth && window.SLAuth.logout) window.SLAuth.logout({reload:false});

        // Show a full-screen confirmation then redirect
        document.body.innerHTML =
          '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;' +
          'background:#0a0a0a;color:#fff;font-family:-apple-system,BlinkMacSystemFont,sans-serif;' +
          'padding:40px;text-align:center;">' +
            '<div style="max-width:380px;">' +
              '<div style="font-size:48px;margin-bottom:16px;">👋</div>' +
              '<h1 style="font-size:22px;margin:0 0 12px;color:#D4AF37;">Account deleted</h1>' +
              '<p style="color:rgba(255,255,255,0.7);font-size:14px;line-height:1.5;margin:0 0 24px;">' +
                'Your SceneLink account has been deleted. A deletion receipt retains your account ID and deletion time.' +
              '</p>' +
              (manualAppleRevocation ?
                '<p style="color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;">Apple access has not been revoked automatically. On your iPhone, open Settings, choose your Apple Account, then Sign in with Apple. Select SceneLink and follow Apple&#39;s steps to remove access.</p>' +
                '<p><a id="slAcctAppleRevokeHelp" href="https://support.apple.com/102571" target="_blank" rel="noopener noreferrer" style="color:var(--sl-ui-gold,#e3bc54);">Open Apple&#39;s instructions</a></p>' : '') +
              '<a href="/" style="display:inline-block;background:#D4AF37;color:#000;' +
              'padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;">Return home</a>' +
            '</div>' +
          '</div>';
        // Keep the remaining Apple instructions available until the person leaves.
        if(!manualAppleRevocation) setTimeout(function () { if (!sessionKey()) location.href = '/'; }, 3000);
      }).catch(function (e) {
        if (!ownsSession()) return;
        var outcomeUnknown = e && e.code === 'ACCOUNT_DELETION_OUTCOME_UNKNOWN';
        if (closed) {
          var status = document.getElementById('slAcctStatus');
          if (status) status.textContent = outcomeUnknown ? e.message : 'Account deletion was not confirmed. Please try again.';
          return;
        }
        deleting = false;
        if(outcomeUnknown) confirmInput.value = '';
        // Phase 6B: if the backend deletion endpoint isn't live yet,
        // pivot to the honest "contact us to delete" path instead of
        // showing a confusing error. This is a temporary gate until
        // the DELETE /api/auth/account PR is approved + deployed.
        var msg = (e && e.message) || '';
        var status = e && e.status;
        var isNotImplemented = status === 404 || status === 501 ||
          /not.found|endpoint.not.found|not.implemented/i.test(msg);
        if (isNotImplemented) {
          var subject = encodeURIComponent('Account deletion request');
          var body = encodeURIComponent(
            'Hi SceneLink team,\n\n' +
            'Please permanently delete my account and all associated data.\n\n' +
            (reason ? 'Reason: ' + reason + '\n\n' : '') +
            'I understand this action is irreversible.\n\nThank you.'
          );
          var modal = document.querySelector('.sl-acct-m');
          if (modal) {
            modal.innerHTML =
              '<h2 id="slAcctDelTitle">Email us to delete</h2>' +
              '<p>Self-service deletion is currently unavailable. Your account has not been deleted. You can contact support to request help.</p>' +
              '<p style="font-size:12px;color:rgba(255,255,255,0.6);">Your email: <b>' +
                esc((window.SLApi && window.SLApi.getCurrentUser && (window.SLApi.getCurrentUser()||{}).email) || 'your account email') +
              '</b></p>' +
              '<div class="sl-acct-actions" style="margin-top:18px;">' +
                '<button class="cancel" id="slAcctFallbackClose">Close</button>' +
                '<a class="confirm" style="text-align:center;line-height:1.3;text-decoration:none;display:flex;align-items:center;justify-content:center;" ' +
                'href="mailto:info@scenelink.app?subject=' + subject + '&body=' + body + '">Email info@scenelink.app</a>' +
              '</div>';
            modal.querySelector('#slAcctFallbackClose').addEventListener('click', close);
            modal.querySelector('#slAcctFallbackClose').focus();
          }
          return;
        }
        err.textContent = msg || 'Could not delete account';
        err.style.display = 'block';
        if(e && (e.code === 'ACCOUNT_REAUTHENTICATION_REQUIRED' || (e.status === 409 && confirmation && confirmation.method === 'recent_provider_sign_in'))){
          confirmation = null;
          reauthenticate.hidden = false;
          requirementStatus.textContent = 'Sign in again, then reopen account deletion within five minutes.';
        }
        checkReady();
        confirmBtn.textContent = 'Delete permanently';
        if(!reauthenticate.hidden) reauthenticate.focus();
        else if(!pwInput.disabled) pwInput.focus();
        else confirmInput.focus();
      }).finally(function(){ clearTimeout(deletionTimer); pendingOwners.delete(owner); updateDeleteButton(); });
    });

    // Autofocus
    confirmInput.focus();
    loadRequirements();
  }

  function injectSection() {
    if (!isProfilePage()) return;
    if (document.getElementById('slAcctSettings')) return;

    // Only for signed-in users
    var token = null;
    try { token = localStorage.getItem('sl_jwt_token'); } catch(_){}
    if (!token) return;

    // The canonical controller replaces its host after asynchronous profile loads
    // and saves. Only its own-profile settings panel is an account-controls mount.
    var profile = document.getElementById('slSocialProfile');
    var main = profile ? profile.querySelector('#slspPanelSettings') : document.querySelector('main') || document.body;
    if (!main) return;
    injectStyle();
    var section = document.createElement('section');
    section.className = 'sl-acct-settings';
    section.id = 'slAcctSettings';
    section.innerHTML =
      '<div class="sl-acct-card">' +
        '<h3>Account</h3>' +
        '<p>Manage your SceneLink account preferences and active sessions.</p>' +
        '<div style="display:flex;flex-wrap:wrap;gap:10px;">' +
          '<button class="sl-acct-btn neutral" id="slAcctLogout">Sign out</button>' +
          '<button class="sl-acct-btn neutral" id="slAcctLogoutAll">Sign out of all devices</button>' +
        '</div>' +
      '</div>' +
      '<div class="sl-acct-card sl-acct-danger" style="margin-top:14px;">' +
        '<h3>Danger zone</h3>' +
        '<p>Permanently delete your account and the content you created. This cannot be undone.</p>' +
        '<button class="sl-acct-btn" id="slAcctDeleteBtn">Delete my account</button>' +
        '<p id="slAcctStatus" role="status" aria-live="polite"></p>' +
      '</div>';
    main.appendChild(section);
    updateDeleteButton();

    document.getElementById('slAcctLogout').addEventListener('click', function () {
      if (!confirm('Sign out of SceneLink?')) return;
      if (window.SLAuth && window.SLAuth.logout) {
        window.SLAuth.logout({reload:false}).then(function(){
          if (!sessionKey()) location.href = '/';
        });
      }
    });

    document.getElementById('slAcctLogoutAll').addEventListener('click', function () {
      if (!confirm('Sign out of SceneLink on all devices? You will need to sign in again everywhere.')) return;
      var btn = document.getElementById('slAcctLogoutAll');
      if (btn) { btn.disabled = true; btn.textContent = 'Signing out…'; }
      var fn = (window.SLAuth && window.SLAuth.logoutAll) ? window.SLAuth.logoutAll : (window.SLApi && window.SLApi.logoutAll);
      if (fn) {
        fn({reload:false}).then(function(){
          if (!sessionKey()) location.href = '/';
        });
      }
    });

    document.getElementById('slAcctDeleteBtn').addEventListener('click', function () {
      openDeleteModal();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectSection);
  } else {
    injectSection();
  }
  function refreshAccount(){
    var current = sessionKey();
    if (current !== observedSession) {
      sessionGeneration++; observedSession = current;
      if (closeDialog) closeDialog();
      var section = document.getElementById('slAcctSettings');
      if (section) section.remove();
      // Wait for the new account's profile, independent of auth-listener order.
      if (document.getElementById('slSocialProfile')) return;
    }
    injectSection();
  }
  window.addEventListener('sl:profile-rendered', function(e){
    if (e.target === document.getElementById('slSocialProfile')) injectSection();
  });
  window.addEventListener('sl:explicit-modal', function(){ if (closeDialog) closeDialog(); });
  window.addEventListener('sl-auth-ready', refreshAccount);
  window.addEventListener('sl-auth-changed', refreshAccount);
  window.addEventListener('storage', function(e){
    if (!e.key || e.key === 'sl_jwt_token') refreshAccount();
  });
})();

/* === js/sl-bottom-tabs.js === */
/**
 * SL Bottom Tabs — mobile-only bottom nav (iOS/Android-style).
 * - Auto-injects on screens ≤ 860 px
 * - 5 tabs: Home, Explore, Concierge, Plans, Profile
 * - Respects safe-area insets
 * - Active-state inferred from pathname
 */
(function () {
  if (window.__SL_BOTTOM_TABS__) return;
  window.__SL_BOTTOM_TABS__ = true;

  var TABS = [
    { href: '/',                      icon: 'home',          label: 'Home',      match: ['/', '/index.html'] },
    { href: '/tonight.html',          icon: 'fire',          label: 'Tonight',   match: ['/tonight.html','/tonight-v2.html'] },
    { href: '/explore.html',          icon: 'compass',       label: 'Explore',   match: ['/explore.html','/nightlife.html','/events.html'] },
    { href: '/plan-with-friends.html',icon: 'calendar-alt',  label: 'Plans',     match: ['/plan-with-friends.html','/my-lists.html'] },
    { href: '/profile.html',          icon: 'user',          label: 'You',       match: ['/profile.html','/social-feed.html','/messages.html'] }
  ];

  function injectStyle() {
    if (document.getElementById('sl-bt-style')) return;
    var s = document.createElement('style');
    s.id = 'sl-bt-style';
    s.textContent = [
      /* Only visible on mobile */
      '@media (max-width: 860px) {',
      '  html, body { min-height: 100dvh; }',
      '  body.sl-has-tabs { padding-bottom: calc(148px + env(safe-area-inset-bottom, 0px) + var(--sl-vv-lift, 0px)); }',
      '  body.sl-has-tabs.sl-hide-concierge, body.sl-has-tabs.sl-keyboard-open, body.sl-has-tabs.sl-form-page { padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px) + var(--sl-vv-lift, 0px)); }',
      '  .sl-bottom-tabs {',
      '    position: fixed; left: 0; right: 0; bottom: var(--sl-vv-lift, 0px);',
      '    box-sizing: border-box;',
      '    background: rgba(10,10,10,0.92);',
      '    backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);',
      '    border-top: 1px solid rgba(255,255,255,0.08);',
      '    display: flex; justify-content: space-around; align-items: stretch;',
      '    padding-bottom: env(safe-area-inset-bottom, 0px);',
      '    z-index: 9998;',
      '    min-height: calc(56px + env(safe-area-inset-bottom, 0px));',
      '    height: calc(56px + env(safe-area-inset-bottom, 0px));',
      '  }',
      '  .sl-bottom-tabs a {',
      '    flex: 1; display: flex; flex-direction: column; align-items: center;',
      '    justify-content: center; gap: 3px;',
      '    color: rgba(255,255,255,0.55); text-decoration: none;',
      '    font-size: 10px; font-weight: 500;',
      '    transition: color 0.15s;',
      '    -webkit-tap-highlight-color: transparent;',
      '    padding: 6px 2px 4px;',
      '  }',
      '  .sl-bottom-tabs a i { font-size: 20px; margin-bottom: 1px; }',
      '  .sl-bottom-tabs a.active { color: #D4AF37; }',
      '  .sl-bottom-tabs a.active i {',
      '    transform: scale(1.12); filter: drop-shadow(0 0 8px rgba(212,175,55,0.5));',
      '  }',
      '  .sl-bottom-tabs a:active { background: rgba(212,175,55,0.08); }',
      /* Hide desktop footer on mobile when bottom tabs present (cleaner) */
      '  body.sl-has-tabs footer { padding-bottom: 80px; }',
      '}',
      '@media (min-width: 861px) { .sl-bottom-tabs { display: none !important; } }'
    ].join('\n');
    document.head.appendChild(s);
  }

  function inject() {
    if (document.getElementById('slBottomTabs')) return;

    // Never in Capacitor if using native nav later — but it's still useful, so keep for now
    // Only skip on auth page / embedded flows
    var path = (location.pathname || '/').toLowerCase();
    if (path.endsWith('/auth.html')) return;

    injectStyle();

    var nav = document.createElement('nav');
    nav.className = 'sl-bottom-tabs';
    nav.id = 'slBottomTabs';
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Main navigation');

    var currentPath = path;
    nav.innerHTML = TABS.map(function (t) {
      var active = t.match.some(function (m) {
        if (m === '/' || m === '/index.html') return currentPath === '/' || currentPath === '/index.html';
        return currentPath === m.toLowerCase() || currentPath.endsWith(m.toLowerCase());
      });
      return '<a href="' + t.href + '"' + (active ? ' class="active" aria-current="page"' : '') + '>' +
        '<i class="fas fa-' + t.icon + '"></i>' +
        '<span>' + t.label + '</span>' +
      '</a>';
    }).join('');

    document.body.appendChild(nav);
    document.body.classList.add('sl-has-tabs');
    pinViewport();
  }

  function pinViewport() {
    var vv = window.visualViewport;
    var lift = 0;
    if (vv) lift = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--sl-vv-lift', lift + 'px');
  }

  function watchViewport() {
    pinViewport();
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', pinViewport);
      window.visualViewport.addEventListener('scroll', pinViewport);
    }
    window.addEventListener('resize', pinViewport);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { inject(); watchViewport(); });
  } else {
    inject();
    watchViewport();
  }
})();

/* === js/sl-img-fallback.js === */
/*!
 * sl-img-fallback.js — SceneLink image fallback guard + same-origin avatar helper
 * ------------------------------------------------------------------
 * Single-shot handler. The fallback image is same-origin SVG, so it
 * cannot rate-limit, CORS-block, or 404. Even if it somehow did, we
 * clear `onerror` before re-assigning `src`, so the browser can
 * NEVER loop.
 *
 * Usage from inline HTML:
 *   <img src="..." onerror="SL_IMG_FALLBACK(this,'venue')">
 *   <img src="..." onerror="SL_IMG_FALLBACK(this,'event')">
 *   <img src="..." onerror="SL_IMG_FALLBACK(this,'avatar')">
 *
 * Kind defaults to 'venue' if unknown.
 *
 * Also exposes:
 *   window.SL_AVATAR(name, opts?)  →  data: URI avatar SVG
 *     Replaces external ui-avatars.com calls with a same-origin,
 *     zero-request inline avatar (initials on colored circle).
 *     opts: { size?:number, bg?:string, fg?:string }
 * ------------------------------------------------------------------
 */
(function () {
    'use strict';

    var PLACEHOLDERS = {
        venue:  '/assets/img/placeholder-venue.svg',
        event:  '/assets/img/placeholder-event.svg',
        avatar: '/assets/img/placeholder-avatar.svg'
    };

    function slImgFallback(img, kind) {
        if (!img) return;

        // If we've already swapped this img once, do NOT swap again.
        if (img.__slFallbackUsed) {
            try {
                img.onerror = null;
                img.removeAttribute('onerror');
                img.style.visibility = 'hidden';
            } catch (e) {}
            return;
        }

        img.__slFallbackUsed = true;

        // CRITICAL: clear the handler BEFORE touching src.
        try {
            img.onerror = null;
            img.removeAttribute('onerror');
        } catch (e) {}

        var src = PLACEHOLDERS[kind] || PLACEHOLDERS.venue;
        try {
            img.src = src;
        } catch (e) {
            try { img.style.visibility = 'hidden'; } catch (e2) {}
        }
    }

    // ---- Same-origin avatar generator (zero external request) ----
    // Deterministic color from name so same name → same color.
    var PALETTE = [
        '#D4AF37','#3b82f6','#8b5cf6','#10b981','#ef4444',
        '#f97316','#06b6d4','#ec4899','#eab308','#22c55e'
    ];
    function hashStr(s) {
        var h = 0;
        for (var i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
        return Math.abs(h);
    }
    function initialsOf(name) {
        if (!name) return '?';
        var parts = String(name).trim().split(/\s+/);
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    function slAvatar(name, opts) {
        opts = opts || {};
        var size = opts.size || 96;
        var bg = opts.bg || PALETTE[hashStr(String(name || '')) % PALETTE.length];
        var fg = opts.fg || '#0a0a0a';
        var label = initialsOf(name);
        var svg = '' +
            '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' +
            '<circle cx="' + (size/2) + '" cy="' + (size/2) + '" r="' + (size/2) + '" fill="' + bg + '"/>' +
            '<text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" ' +
            'font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Inter,Helvetica,Arial,sans-serif" ' +
            'font-size="' + Math.round(size * 0.42) + '" font-weight="700" fill="' + fg + '">' +
            label.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') +
            '</text></svg>';
        return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    }

    window.SL_IMG_FALLBACK = slImgFallback;
    // Preserve both supported call styles when the bundled fallback loads after sl-avatar.js.
    slAvatar.local = window.SL_AVATAR && typeof window.SL_AVATAR.local === 'function' ? window.SL_AVATAR.local : slAvatar;
    window.SL_AVATAR = slAvatar;

    window.SL = window.SL || {};
    window.SL.imgFallback = slImgFallback;
    window.SL.avatar = slAvatar;
})();

/* === js/sl-unread-poller.js === */
/*! =========================================================================
 *  sl-unread-poller.js  —  Phase 3
 *  Polls unread message count + notifications when logged in, updates nav badges.
 *  Safe against network errors; backs off on auth errors.
 * ========================================================================= */
(function () {
  if (window.__SLUnreadPoller) return;
  window.__SLUnreadPoller = true;

  var POLL_MS = 60000;          // 60s steady
  var FAST_POLL_MS = 15000;     // 15s right after user activity
  var MAX_BACKOFF_MS = 5 * 60 * 1000;
  var backoff = 0;
  var timer = null;

  function isLoggedIn() {
    try {
      if (window.SLAuth && typeof SLAuth.isLoggedIn === 'function') return !!SLAuth.isLoggedIn();
      return !!(localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token'));
    } catch (_) { return false; }
  }

  function setBadges(count) {
    var n = Math.max(0, parseInt(count, 10) || 0);
    var display = n > 99 ? '99+' : String(n);

    var menu = document.querySelector('[data-sl-unread-badge]');
    if (menu) {
      if (n > 0) { menu.textContent = display; menu.removeAttribute('hidden'); }
      else       { menu.textContent = '0';     menu.setAttribute('hidden', ''); }
    }
    var trig = document.querySelector('[data-sl-unread-trigger]');
    if (trig) {
      if (n > 0) { trig.textContent = display; trig.removeAttribute('hidden'); }
      else       { trig.textContent = '0';     trig.setAttribute('hidden', ''); }
    }

    try { window.SL_UNREAD_COUNT = n; } catch (_) {}
    try { window.dispatchEvent(new CustomEvent('sl:unread-updated', { detail: { count: n } })); } catch (_) {}
  }

  async function fetchUnread() {
    if (!isLoggedIn() || !window.SLApi) return null;
    try {
      // Prefer the messages-specific count for the Messages badge.
      if (typeof SLApi.conversationsUnreadCount === 'function') {
        var r = await SLApi.conversationsUnreadCount();
        return (r && typeof r.unread === 'number') ? r.unread : 0;
      }
      // Fallback: direct fetch
      var base = (window.SL_API_BASE || '/api').replace(/\/$/, '');
      var token = localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token');
      if (!token) return null;
      var resp = await fetch(base + '/conversations/unread-count', {
        headers: { Authorization: 'Bearer ' + token },
        credentials: 'omit'
      });
      if (resp.status === 401) return 'unauth';
      if (!resp.ok) throw new Error('http ' + resp.status);
      var data = await resp.json();
      return (data && typeof data.unread === 'number') ? data.unread : 0;
    } catch (e) {
      return null;
    }
  }

  async function tick() {
    if (!isLoggedIn()) { setBadges(0); scheduleNext(); return; }
    var n = await fetchUnread();
    if (n === 'unauth') {
      // Token invalid — back off a lot
      backoff = Math.min((backoff || POLL_MS) * 2, MAX_BACKOFF_MS);
    } else if (n === null) {
      backoff = Math.min((backoff || POLL_MS) * 2, MAX_BACKOFF_MS);
    } else {
      backoff = 0;
      setBadges(n);
    }
    scheduleNext();
  }

  function scheduleNext(ms) {
    clearTimeout(timer);
    var wait = ms || backoff || POLL_MS;
    timer = setTimeout(tick, wait);
  }

  function start() {
    scheduleNext(1500); // first tick shortly after boot
    window.addEventListener('sl:login-success', function () { scheduleNext(800); });
    window.addEventListener('sl:auth-changed', function () { scheduleNext(800); });
    window.addEventListener('sl:logout', function () { setBadges(0); clearTimeout(timer); });
    window.addEventListener('focus', function () { scheduleNext(500); });
    // Speed up right after user sends/opens a message
    window.addEventListener('sl:message-sent', function () { scheduleNext(500); });
    window.addEventListener('sl:conversation-opened', function () { scheduleNext(500); });
    // Pause when tab hidden
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { clearTimeout(timer); }
      else { scheduleNext(500); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
