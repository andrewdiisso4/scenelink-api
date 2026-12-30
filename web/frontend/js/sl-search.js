/* SceneLink search: reusable typeahead combobox with a full-screen sheet on phones and a dropdown panel on wider
   screens. GET-only against the real directory endpoints (/api/search/universal, /api/events). Never calls Concierge.
   Mount: any <form data-sl-search> containing an input[type=search]. Exposes window.SLSearch.mount(form, options). */
(function(){
  'use strict';
  if (window.SLSearch) return;
  var API = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || '/api';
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
  var RECENT_KEY = 'sl_recent_searches', RECENT_MAX = 8, DEBOUNCE_MS = 180, MOBILE_Q = '(max-width: 760px)';
  // Every chip maps to a filter Explore actually supports (type, open_now, q) or a real neighborhood page.
  var CHIPS = [
    {label:'Rooftop', icon:'fa-building', href:'/explore?type=rooftop_bar'},
    {label:'Cocktail bars', icon:'fa-martini-glass', href:'/explore?type=cocktail_bar'},
    {label:'Open now', icon:'fa-clock', href:'/explore?open_now=1'},
    {label:'Date night', icon:'fa-heart', href:'/explore?q=date%20night'},
    {label:'Live music', icon:'fa-music', href:'/explore?type=music'},
    {label:'Brunch', icon:'fa-mug-saucer', href:'/explore?q=brunch'},
    {label:'Wine bars', icon:'fa-wine-glass', href:'/explore?type=wine_bar'}
  ];
  var HOODS = [['Back Bay','back-bay'],['North End','north-end'],['Seaport','seaport'],['South End','south-end'],['Beacon Hill','beacon-hill'],['Fenway','fenway'],['Downtown','downtown']];
  var TYPES = [['Rooftop bar','rooftop_bar'],['Cocktail bar','cocktail_bar'],['Wine bar','wine_bar'],['Live music','music'],['Nightclub','nightclub'],['Lounge','lounge'],['Brewery','brewery'],['Pub','pub'],['Dive bar','dive_bar'],['Beer hall','beer_hall'],['Cafe','cafe'],['Restaurant','restaurant'],['Bar','bar']];
  var TYPE_VALUES = TYPES.map(function(t){ return t[1]; });
  var CUISINES = ['Italian','Mexican','Japanese','Sushi','Chinese','Thai','Indian','French','Seafood','Pizza','American','Mediterranean','Korean','Vietnamese','Spanish','Greek','Steakhouse','Bakery','Coffee','Burgers','Vegan','Middle Eastern','Latin','Ramen','Tapas'];
  var uid = 0;

  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function highlight(text, q){
    text = String(text || ''); q = String(q || '').trim();
    if (!q) return esc(text);
    var words = q.toLowerCase().split(/\s+/).filter(function(w){ return w.length > 0; }).slice(0, 4);
    var lower = text.toLowerCase(), marks = [];
    words.forEach(function(w){ var i = lower.indexOf(w); while (i !== -1) { marks.push([i, i + w.length]); i = lower.indexOf(w, i + w.length); } });
    if (!marks.length) return esc(text);
    marks.sort(function(a, b){ return a[0] - b[0]; });
    var out = '', pos = 0;
    marks.forEach(function(m){ if (m[0] < pos) return; out += esc(text.slice(pos, m[0])) + '<mark>' + esc(text.slice(m[0], m[1])) + '</mark>'; pos = m[1]; });
    return out + esc(text.slice(pos));
  }
  function readRecent(){ try { var a = JSON.parse(localStorage.getItem(SLScope.key(RECENT_KEY)) || '[]'); return Array.isArray(a) ? a.filter(function(s){ return typeof s === 'string' && s.trim(); }).slice(0, RECENT_MAX) : []; } catch(_) { return []; } }
  function writeRecent(list){ try { localStorage.setItem(SLScope.key(RECENT_KEY), JSON.stringify(list.slice(0, RECENT_MAX))); } catch(_) {} }
  function addRecent(q){ q = String(q || '').trim().slice(0, 80); if (q.length < 2) return; var list = readRecent().filter(function(s){ return s.toLowerCase() !== q.toLowerCase(); }); list.unshift(q); writeRecent(list); }
  function removeRecent(q){ writeRecent(readRecent().filter(function(s){ return s !== q; })); }
  function resultsUrl(q){ return '/explore?q=' + encodeURIComponent(String(q || '').trim()); }
  function venueHref(v){ return v.slug ? '/venues/' + encodeURIComponent(v.slug) : '/explore?venue_id=' + encodeURIComponent(v.id || ''); }
  // Real photo only. Credited photos (website, Wikimedia, Mapillary, reviewed registry) and direct displayable URLs;
  // Places-proxy photos (a metered provider call) are not loaded in typeahead rows: those rows show an icon tile.
  function venuePhoto(v){
    try {
      var data = window.SLVenueData;
      var n = data && data.normalize ? data.normalize(Object.assign({}, v)) : v;
      var lp = data && data.licensedPhoto ? data.licensedPhoto(n) : null;
      if (lp && (lp.url || lp.src)) return lp.url || lp.src;
      var t = n && n.has_real_photo === true ? n.thumbnail_url : null;
      if (typeof t === 'string' && t && !/placeholder-|\/api\/photo\?/.test(t)) return t;
    } catch(_) {}
    return '';
  }
  var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function eventWhen(ev){
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ev.date || ev.start_date || '')); if (!m) return '';
    var t = /^(\d{1,2}):(\d{2})/.exec(String(ev.start_time || '')), s = MONTHS[+m[2] - 1] + ' ' + (+m[3]);
    if (t) { var h = +t[1]; s += ', ' + (h % 12 || 12) + (+t[2] ? ':' + t[2] : '') + ' ' + (h < 12 ? 'AM' : 'PM'); }
    return s;
  }
  function getJSON(path, signal){
    return fetch(API + path, {method:'GET', headers:{Accept:'application/json'}, credentials:'omit', signal:signal}).then(function(r){
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  var hoodCache = null;
  function neighborhoods(signal){
    if (hoodCache) return hoodCache;
    hoodCache = getJSON('/neighborhoods', signal).then(function(d){ return d && Array.isArray(d.neighborhoods) ? d.neighborhoods : []; }, function(e){ hoodCache = null; throw e; });
    return hoodCache;
  }
  function matchHoods(list, q){
    var l = q.toLowerCase();
    return (list || []).filter(function(n){
      var names = [n.name].concat(Array.isArray(n.aliases) ? n.aliases : []).map(function(x){ return String(x || '').toLowerCase(); });
      return names.some(function(x){ return x.indexOf(l) === 0 || x.indexOf(' ' + l) !== -1; });
    }).slice(0, 4);
  }
  function localMatches(q){
    var l = q.toLowerCase();
    var cuisines = CUISINES.filter(function(c){ return c.toLowerCase().indexOf(l) === 0 || (l.length > 2 && c.toLowerCase().indexOf(l) !== -1); }).slice(0, 3)
      .map(function(c){ return {kind:'cuisine', label:c, sub:'Cuisine', href:'/explore?cuisine=' + encodeURIComponent(c.toLowerCase()), icon:'fa-utensils'}; });
    var types = TYPES.filter(function(t){ return t[0].toLowerCase().indexOf(l) !== -1; }).slice(0, 3)
      .map(function(t){ return {kind:'type', label:t[0], sub:'Type of place', href:'/explore?type=' + t[1], icon:'fa-champagne-glasses'}; });
    var hoods = HOODS.filter(function(h){ return h[0].toLowerCase().indexOf(l) !== -1; }).map(function(h){ return {kind:'hood', label:h[0], sub:'Neighborhood guide', href:'/neighborhoods/' + h[1], icon:'fa-map-location-dot'}; });
    return {cuisines:cuisines.concat(types), hoods:hoods};
  }
  function buildSections(q, uni, evs){
    var local = localMatches(q), sections = [];
    var venues = (uni && Array.isArray(uni.venues) ? uni.venues : []).slice(0, 6).map(function(v){
      var kind = v.cuisine || (v.type ? String(v.type).replace(/_/g, ' ') : '');
      if (kind) kind = kind.charAt(0).toUpperCase() + kind.slice(1);
      var meta = [v.neighborhood, kind].filter(Boolean).join(' · ');
      return {kind:'venue', label:v.name || 'Venue', sub:meta || v.city || '', href:venueHref(v), photo:venuePhoto(v), icon:'fa-utensils'};
    });
    if (venues.length) sections.push({title:'Venues', items:venues});
    var hoods = [], seenH = {};
    (uni && Array.isArray(uni.neighborhoods) ? uni.neighborhoods : []).forEach(function(n){
      var name = n && (n.name || n.label); if (!name || seenH[name.toLowerCase()]) return; seenH[name.toLowerCase()] = true;
      var count = Number(n.venue_count || n.count);
      hoods.push({kind:'hood', label:name, sub:(count > 0 ? count.toLocaleString('en-US') + ' venues' : 'Neighborhood'), href:(n.has_page && n.url) ? n.url : '/explore?neighborhood=' + encodeURIComponent(name), icon:'fa-map-location-dot'});
    });
    local.hoods.forEach(function(h){ if (!seenH[h.label.toLowerCase()]) { seenH[h.label.toLowerCase()] = true; hoods.push(h); } });
    if (hoods.length) sections.push({title:'Neighborhoods', items:hoods.slice(0, 4)});
    var cats = [], seenC = {};
    ((uni && uni.parsed && uni.parsed.cuisines) || []).forEach(function(c){ var k = 'c:' + String(c).toLowerCase(); if (seenC[k]) return; seenC[k] = true; cats.push({kind:'cuisine', label:String(c).replace(/\b\w/g, function(x){ return x.toUpperCase(); }), sub:'Cuisine', href:'/explore?cuisine=' + encodeURIComponent(String(c).toLowerCase()), icon:'fa-utensils'}); });
    ((uni && uni.categories) || []).forEach(function(c){
      var name = String((c && (c.name || c.label)) || '').trim(); if (!name) return;
      var value = name.toLowerCase().replace(/\s+/g, '_'), k = 't:' + value; if (seenC[k]) return; seenC[k] = true;
      cats.push({kind:'type', label:name.replace(/_/g, ' ').replace(/\b\w/g, function(x){ return x.toUpperCase(); }), sub:'Type of place', href:TYPE_VALUES.indexOf(value) !== -1 ? '/explore?type=' + value : resultsUrl(name), icon:'fa-champagne-glasses'});
    });
    local.cuisines.forEach(function(c){ var k = (c.kind === 'type' ? 't:' : 'c:') + c.href.split('=')[1]; if (!seenC[k]) { seenC[k] = true; cats.push(c); } });
    if (cats.length) sections.push({title:'Cuisines & types', items:cats.slice(0, 4)});
    var evItems = [], seenE = {};
    [].concat(uni && Array.isArray(uni.events) ? uni.events : [], Array.isArray(evs) ? evs : []).forEach(function(ev){
      if (!ev || !ev.id) return; var k = String(ev.title || '').toLowerCase(); if (seenE[k]) return; seenE[k] = true;
      evItems.push({kind:'event', label:ev.title || 'Event', sub:[eventWhen(ev), ev.venue_name].filter(Boolean).join(' · '), href:'/events/' + encodeURIComponent(ev.id), icon:'fa-ticket'});
    });
    if (evItems.length) sections.push({title:'Events', items:evItems.slice(0, 4)});
    return sections;
  }

  function mount(form, opts){
    if (!form || form.__slSearch) return form && form.__slSearch;
    opts = opts || {};
    var heroInput = form.querySelector('input[type=search], input[type=text]');
    if (!heroInput) return null;
    var id = 'sls' + (++uid), mq = window.matchMedia ? window.matchMedia(MOBILE_Q) : {matches:false};
    var root = document.createElement('div');
    root.className = 'sls'; root.hidden = true; root.id = id;
    root.innerHTML =
      '<div class="sls-scrim" data-sls-close></div>' +
      '<div class="sls-sheet" role="dialog" aria-modal="true" aria-label="Search SceneLink">' +
        '<div class="sls-bar"><div class="sls-field"><i class="fas fa-search" aria-hidden="true"></i>' +
          '<input class="sls-input" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="' + esc(heroInput.getAttribute('placeholder') || 'Search SceneLink') + '" aria-label="Search SceneLink" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="' + id + '-list">' +
          '<button type="button" class="sls-clear" aria-label="Clear search" hidden><i class="fas fa-xmark" aria-hidden="true"></i></button></div>' +
          '<button type="button" class="sls-cancel" data-sls-close>Cancel</button></div>' +
        '<div class="sls-body" id="' + id + '-list" role="listbox" aria-label="Search suggestions"></div>' +
        '<p class="sls-live" role="status" aria-live="polite" aria-atomic="true"></p>' +
      '</div>';
    document.body.appendChild(root);
    var sheetInput = root.querySelector('.sls-input'), body = root.querySelector('.sls-body'), live = root.querySelector('.sls-live'), clearBtn = root.querySelector('.sls-clear');
    var heroClear = form.querySelector('.sl-phase8-search-clear');
    // The legacy sitewide enhancer (sl-search-enhanced.js) attaches to every type=search input; this one is ours.
    sheetInput.__slSearchAttached = true; heroInput.__slSearchAttached = true;
    heroInput.setAttribute('role', 'combobox'); heroInput.setAttribute('aria-autocomplete', 'list'); heroInput.setAttribute('aria-expanded', 'false'); heroInput.setAttribute('aria-controls', id + '-list'); heroInput.setAttribute('aria-haspopup', 'listbox');
    var state = {open:false, mobile:false, q:'', active:-1, items:[], timer:0, ctrl:null, seq:0, scrollY:0};
    function input(){ return state.mobile ? sheetInput : heroInput; }

    function position(){
      if (state.mobile) { root.style.removeProperty('--sls-top'); return; }
      var r = form.getBoundingClientRect();
      root.style.setProperty('--sls-top', Math.round(r.bottom + window.scrollY + 8) + 'px');
      root.style.setProperty('--sls-left', Math.round(r.left + window.scrollX) + 'px');
      root.style.setProperty('--sls-width', Math.round(Math.max(r.width, 360)) + 'px');
    }
    function lock(on){
      var html = document.documentElement, b = document.body;
      if (on) { state.scrollY = window.scrollY || 0; html.classList.add('sls-locked'); b.style.top = -state.scrollY + 'px'; }
      else if (html.classList.contains('sls-locked')) { html.classList.remove('sls-locked'); b.style.top = ''; window.scrollTo(0, state.scrollY); }
    }
    function open(){
      if (state.open) return;
      state.open = true; state.mobile = !!mq.matches;
      root.classList.toggle('sls--sheet', state.mobile); root.classList.toggle('sls--panel', !state.mobile);
      root.hidden = false; position();
      heroInput.setAttribute('aria-expanded', 'true');
      if (state.mobile) {
        lock(true);
        sheetInput.value = heroInput.value;
        heroInput.blur();
        // Focus inside the same tap so iOS raises the keyboard.
        try { sheetInput.focus({preventScroll:true}); } catch(_) { sheetInput.focus(); }
      }
      state.q = input().value.trim(); render();
      if (state.q.length >= 2) query(state.q);
      if (opts.onOpen) opts.onOpen();
    }
    function close(restore){
      if (!state.open) return;
      state.open = false; abort(); clearTimeout(state.timer);
      if (state.mobile) { heroInput.value = sheetInput.value; lock(false); }
      root.hidden = true; heroInput.setAttribute('aria-expanded', 'false'); heroInput.removeAttribute('aria-activedescendant');
      syncClear();
      if (restore && !state.mobile) { state.refocus = true; heroInput.focus(); state.refocus = false; }
    }
    function abort(){ if (state.ctrl) { try { state.ctrl.abort(); } catch(_) {} state.ctrl = null; } }
    function syncClear(){ var has = !!input().value; clearBtn.hidden = !has; if (heroClear) heroClear.hidden = !heroInput.value; }

    function optionHtml(item, idx, q){
      var thumb = item.photo ? '<span class="sls-thumb"><img src="' + esc(item.photo) + '" alt="" loading="lazy" decoding="async"></span>' : '<span class="sls-thumb sls-thumb--icon"><i class="fas ' + esc(item.icon || 'fa-magnifying-glass') + '" aria-hidden="true"></i></span>';
      return '<a class="sls-opt" role="option" id="' + id + '-o' + idx + '" data-idx="' + idx + '" href="' + esc(item.href) + '" aria-selected="false" tabindex="-1">' + thumb +
        '<span class="sls-txt"><span class="sls-name">' + highlight(item.label, q) + '</span>' + (item.sub ? '<span class="sls-sub">' + esc(item.sub) + '</span>' : '') + '</span>' +
        (item.remove ? '<button type="button" class="sls-remove" data-remove="' + esc(item.label) + '" aria-label="Remove ' + esc(item.label) + ' from recent searches" tabindex="-1"><i class="fas fa-xmark" aria-hidden="true"></i></button>' : '<i class="fas fa-chevron-right sls-go" aria-hidden="true"></i>') + '</a>';
    }
    function setItems(items){ state.items = items; state.active = -1; input().removeAttribute('aria-activedescendant'); }
    function renderEmpty(){
      var recent = readRecent(), items = [], html = '';
      if (recent.length) {
        html += '<div class="sls-sec"><div class="sls-head"><span>Recent searches</span><button type="button" class="sls-clearall">Clear all</button></div>';
        recent.forEach(function(q){ var item = {kind:'recent', label:q, href:resultsUrl(q), icon:'fa-clock-rotate-left', remove:true, query:q}; html += optionHtml(item, items.length, ''); items.push(item); });
        html += '</div>';
      }
      html += '<div class="sls-sec"><div class="sls-head"><span>Popular</span></div><div class="sls-chips">' +
        CHIPS.map(function(c){ return '<a class="sls-chip" href="' + c.href + '"><i class="fas ' + c.icon + '" aria-hidden="true"></i>' + esc(c.label) + '</a>'; }).join('') + '</div></div>' +
        '<div class="sls-sec"><div class="sls-head"><span>Neighborhoods</span></div><div class="sls-chips">' +
        HOODS.map(function(h){ return '<a class="sls-chip" href="/neighborhoods/' + h[1] + '"><i class="fas fa-location-dot" aria-hidden="true"></i>' + esc(h[0]) + '</a>'; }).join('') + '</div></div>';
      body.innerHTML = html; setItems(items); live.textContent = '';
    }
    function renderLoading(){
      body.innerHTML = '<div class="sls-sec" aria-hidden="true">' + [0,1,2,3,4].map(function(){ return '<div class="sls-skel"><span></span><span><b></b><b></b></span></div>'; }).join('') + '</div>';
      setItems([]); live.textContent = 'Searching';
    }
    function seeAllHtml(q, idx){ return '<a class="sls-opt sls-all" role="option" id="' + id + '-o' + idx + '" data-idx="' + idx + '" href="' + esc(resultsUrl(q)) + '" aria-selected="false" tabindex="-1"><span class="sls-thumb sls-thumb--icon"><i class="fas fa-magnifying-glass" aria-hidden="true"></i></span><span class="sls-txt"><span class="sls-name">See all results for “' + esc(q) + '”</span></span><i class="fas fa-arrow-right sls-go" aria-hidden="true"></i></a>'; }
    function renderResults(q, sections){
      var items = [], html = '', count = 0;
      sections.forEach(function(s){
        html += '<div class="sls-sec" role="group" aria-label="' + esc(s.title) + '"><div class="sls-head" aria-hidden="true"><span>' + esc(s.title) + '</span></div>';
        s.items.forEach(function(it){ html += optionHtml(it, items.length, q); items.push(it); count++; });
        html += '</div>';
      });
      if (!count) {
        html = '<div class="sls-empty"><p class="sls-empty-title">No matches for “' + esc(q) + '”</p><p>Check the spelling, or try one of these:</p><div class="sls-chips">' +
          CHIPS.slice(0, 5).map(function(c){ return '<a class="sls-chip" href="' + c.href + '"><i class="fas ' + c.icon + '" aria-hidden="true"></i>' + esc(c.label) + '</a>'; }).join('') + '</div></div>';
      }
      var allIdx = items.length; items.push({kind:'all', label:q, href:resultsUrl(q), query:q});
      body.innerHTML = html + '<div class="sls-sec sls-sec--all">' + seeAllHtml(q, allIdx) + '</div>';
      setItems(items);
      live.textContent = count ? count + (count === 1 ? ' result' : ' results') + ' for ' + q : 'No results for ' + q;
    }
    function renderError(q){
      var idx = 0;
      body.innerHTML = '<div class="sls-empty"><p class="sls-empty-title">Search is unavailable right now</p><p>Check your connection and try again.</p><button type="button" class="sls-retry">Try again</button></div><div class="sls-sec sls-sec--all">' + seeAllHtml(q, idx) + '</div>';
      setItems([{kind:'all', label:q, href:resultsUrl(q), query:q}]); live.textContent = 'Search is unavailable right now';
    }
    function render(){ syncClear(); if (state.q.length < 2) renderEmpty(); }
    function query(q){
      abort(); var ctrl = typeof AbortController === 'function' ? new AbortController() : null; state.ctrl = ctrl;
      var seq = ++state.seq, signal = ctrl ? ctrl.signal : undefined;
      if (!body.querySelector('.sls-opt:not(.sls-all)') || !body.querySelector('[role=group]')) renderLoading();
      // Fast directory endpoints (the universal endpoint is too slow for keystrokes): venues by text, the cached
      // neighborhood list matched on the client, and upcoming events by text.
      var soft = function(pr){ return pr.then(null, function(e){ if (e && e.name === 'AbortError') throw e; return null; }); };
      var ven = getJSON('/venues?view=card&limit=6&q=' + encodeURIComponent(q), signal);
      var hoods = soft(neighborhoods());
      var evs = soft(getJSON('/events?limit=6&q=' + encodeURIComponent(q), signal).then(function(d){ return d && Array.isArray(d.events) ? d.events : []; }));
      Promise.all([ven, hoods, evs]).then(function(r){
        if (seq !== state.seq || !state.open) return;
        var uni = {venues:(r[0] && r[0].venues) || [], neighborhoods:matchHoods(r[1], q).map(function(n){ return {name:n.name, venue_count:n.venue_count || (n.counts && n.counts.total) || 0, has_page:!!n.slug, url:n.slug ? '/neighborhoods/' + n.slug : ''}; })};
        renderResults(q, buildSections(q, uni, r[2] || []));
      }, function(e){
        if (e && e.name === 'AbortError') return;
        if (seq !== state.seq || !state.open) return;
        renderError(q);
      });
    }
    function onInput(){
      var q = input().value.trim(); state.q = q; syncClear();
      clearTimeout(state.timer);
      if (q.length < 2) { abort(); state.seq++; renderEmpty(); return; }
      state.timer = setTimeout(function(){ query(q); }, DEBOUNCE_MS);
    }
    function setActive(i){
      var opts = body.querySelectorAll('.sls-opt');
      if (!opts.length) return;
      if (i < 0) i = opts.length - 1; if (i >= opts.length) i = 0;
      opts.forEach(function(o){ o.setAttribute('aria-selected', 'false'); o.classList.remove('is-active'); });
      var el = opts[i]; el.setAttribute('aria-selected', 'true'); el.classList.add('is-active');
      state.active = i; input().setAttribute('aria-activedescendant', el.id);
      if (el.scrollIntoView) el.scrollIntoView({block:'nearest'});
    }
    function go(href, q){ if (q) addRecent(q); close(false); if (opts.navigate) opts.navigate(href); else window.location.href = href; }
    function submit(){
      var q = input().value.trim();
      if (state.active >= 0 && state.items[state.active]) { var it = state.items[state.active]; return go(it.href, it.query || q || it.label); }
      if (q) go(resultsUrl(q), q); else go('/explore', '');
    }
    function onKey(e){
      if (!state.open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { open(); e.preventDefault(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(state.active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(state.active - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(true); }
    }
    heroInput.addEventListener('focus', function(){ if (!state.refocus) open(); });
    heroInput.addEventListener('click', function(){ open(); });
    heroInput.addEventListener('input', function(){ if (!state.open) open(); if (!state.mobile) onInput(); });
    heroInput.addEventListener('keydown', function(e){ if (!state.mobile) onKey(e); });
    sheetInput.addEventListener('input', onInput);
    sheetInput.addEventListener('keydown', onKey);
    form.addEventListener('submit', function(e){ e.preventDefault(); e.stopImmediatePropagation(); if (!state.open) { var q = heroInput.value.trim(); return go(q ? resultsUrl(q) : '/explore', q); } submit(); }, true);
    if (heroClear) heroClear.addEventListener('click', function(e){ e.preventDefault(); e.stopImmediatePropagation(); heroInput.value = ''; state.q = ''; syncClear(); if (state.open) renderEmpty(); heroInput.focus(); }, true);
    clearBtn.addEventListener('click', function(){ input().value = ''; state.q = ''; abort(); state.seq++; syncClear(); renderEmpty(); input().focus(); });
    root.addEventListener('click', function(e){
      var t = e.target;
      if (t.closest('[data-sls-close]')) { e.preventDefault(); return close(true); }
      var rm = t.closest('.sls-remove'); if (rm) { e.preventDefault(); e.stopPropagation(); removeRecent(rm.getAttribute('data-remove')); renderEmpty(); input().focus(); return; }
      if (t.closest('.sls-clearall')) { e.preventDefault(); writeRecent([]); renderEmpty(); input().focus(); return; }
      if (t.closest('.sls-retry')) { e.preventDefault(); query(state.q); return; }
      var opt = t.closest('.sls-opt'); if (opt) { e.preventDefault(); var it = state.items[+opt.getAttribute('data-idx')]; if (it) go(it.href, it.query || state.q || (it.kind === 'recent' ? it.label : '')); return; }
      var chip = t.closest('.sls-chip'); if (chip) { e.preventDefault(); go(chip.getAttribute('href'), ''); }
    });
    root.addEventListener('mousedown', function(e){ if (!state.mobile && !e.target.closest('input')) e.preventDefault(); });
    document.addEventListener('mousedown', function(e){ if (state.open && !state.mobile && !root.contains(e.target) && !form.contains(e.target)) close(false); });
    window.addEventListener('resize', function(){ if (state.open) { if (!!mq.matches !== state.mobile) close(false); else position(); } });
    var api = {open:open, close:close, query:function(q){ input().value = q; onInput(); }, state:state, root:root};
    form.__slSearch = api;
    return api;
  }
  function boot(){ Array.prototype.forEach.call(document.querySelectorAll('form[data-sl-search]'), function(f){ mount(f); }); }
  window.SLSearch = {mount:mount, highlight:highlight, buildSections:buildSections, readRecent:readRecent, addRecent:addRecent, removeRecent:removeRecent, CHIPS:CHIPS, _boot:boot};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
