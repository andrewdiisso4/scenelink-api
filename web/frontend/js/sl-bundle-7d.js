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
    // Apple Services ID. Set to '' to hide the Apple button entirely,
    // or leave set to show a polished "Coming soon" state until the
    // Apple private key is configured on the backend.
    APPLE_CLIENT_ID: 'app.scenelink.www',
    // Controls whether the Apple button is clickable.
    // Backend verifies the Apple id_token against Apple JWKS
    // (https://appleid.apple.com/auth/keys) using only APPLE_CLIENT_ID.
    // No TEAM_ID / KEY_ID / PRIVATE_KEY are required on the server for
    // the web id_token flow — those are only required for the native
    // authorization-code exchange flow, which we do not use.
    APPLE_ENABLED: true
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
  function setToken(t){ try { localStorage.setItem(TOKEN_KEY, t); } catch(e){} }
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
        { method:'POST', body:{ body: bod[+338265 bytes at .content[1].resource.text]