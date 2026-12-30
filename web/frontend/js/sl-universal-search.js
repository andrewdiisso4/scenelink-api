/* SceneLink Phase 8C universal search — one component across all pages. */
(function(){
  'use strict';
  if (window.__SL_UNIVERSAL_SEARCH_BOOTED__) return;
  window.__SL_UNIVERSAL_SEARCH_BOOTED__ = true;
  var API = '/api';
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
  var RECENT_KEY = 'sl_recent_searches_v1';
  var SEARCH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.75" cy="10.75" r="6.25"/><path d="m15.25 15.25 4 4"/></svg>';
  var ASK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"><path d="M10 3.5 12 9l5.5 2-5.5 2-2 5.5L8 13l-5.5-2L8 9zM18.5 3l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8zM19 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg>';
  var TRENDING = ['Date night','Rooftop bars','North End Italian','Live music','Cocktails','Seaport dinner'];
  function qs(sel, root){ return (root || document).querySelector(sel); }
  function qsa(sel, root){ return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s){ return String(s || '').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function token(){ try{return localStorage.getItem('sl_jwt_token')||localStorage.getItem('sl_auth_token')||'';}catch(_){return '';} }
  function getRecent(){ try{return JSON.parse(localStorage.getItem(SLScope.key(RECENT_KEY))||'[]').filter(Boolean).slice(0,6);}catch(_){return [];} }
  function saveRecent(q){ q=String(q||'').trim(); if(!q) return; var items=[q].concat(getRecent().filter(function(x){return x.toLowerCase()!==q.toLowerCase();})).slice(0,6); try{localStorage.setItem(SLScope.key(RECENT_KEY),JSON.stringify(items));}catch(_){} }
  function api(path,signal){ var h={'Accept':'application/json'}; var t=token(); if(t) h.Authorization='Bearer '+t; return fetch(API+path,{headers:h,credentials:'omit',signal:signal}).then(function(r){return r.text().then(function(txt){var d=null;try{d=txt?JSON.parse(txt):null;}catch(_){d={raw:txt};} if(!r.ok){var e=new Error(d&&d.error||('HTTP '+r.status));e.status=r.status;throw e;} return d;});}); }
  function venueUrl(v){ return '/explore.html?' + (v.slug ? 'venue=' + encodeURIComponent(v.slug) : 'venue_id=' + encodeURIComponent(v.id || '')); }
  function initials(name){ return String(name||'?').trim().split(/\s+/).slice(0,2).map(function(x){return x[0]||'';}).join('').toUpperCase() || '?'; }
  function thumbnail(url, label){
    return '<span class="slus-thumb" aria-hidden="true" data-slus-fallback="'+esc(label)+'">'+(url?'<img loading="lazy" decoding="async" src="'+esc(url)+'" alt="">':esc(label))+'</span>';
  }
  function itemHtml(kind, obj){
    if(kind==='venue'){
      var img=obj.thumbnail_url||obj.cover_image_url||obj.image_url||'';
      return '<a class="slus-item" data-slus-item href="'+esc(venueUrl(obj))+'" data-slus-label="'+esc(obj.name)+'">'+
        thumbnail(img,'⌖')+
        '<span class="slus-copy"><span class="slus-name">'+esc(obj.name||'Venue')+'</span> <span class="slus-meta">'+esc([obj.cuisine||obj.category||obj.type,obj.neighborhood].filter(Boolean).join(' · ')||'Boston venue')+'</span></span>'+
        '<span class="slus-kind">Venue</span></a>';
    }
    if(kind==='person'){
      return '<a class="slus-item" data-slus-item href="/profile.html?user='+encodeURIComponent(obj.username||obj.id||'')+'" data-slus-label="'+esc(obj.display_name||obj.username)+'">'+
        thumbnail(obj.avatar_url,initials(obj.display_name||obj.username))+
        '<span class="slus-copy"><span class="slus-name">'+esc(obj.display_name||obj.username||'SceneLink user')+'</span> <span class="slus-meta">@'+esc(obj.username||'user')+(obj.neighborhood?' · '+esc(obj.neighborhood):'')+'</span></span>'+
        '<span class="slus-kind">Person</span></a>';
    }
    if(kind==='event'){
      var when=[eventDay(obj.date), obj.slot_count>1 ? obj.slot_count+' times' : clock(obj.start_time), obj.venue_name].filter(Boolean).join(' · ');
      return '<a class="slus-item" data-slus-item href="/events/'+encodeURIComponent(obj.id||'')+'" data-slus-label="'+esc(obj.title)+'">'+
        '<span class="slus-thumb" aria-hidden="true">★</span><span class="slus-copy"><span class="slus-name">'+esc(obj.title||'Event')+'</span> <span class="slus-meta">'+esc(when||'Upcoming event')+'</span></span><span class="slus-kind">Event</span></a>';
    }
    if(kind==='neighborhood'){
      var slug=/^[a-z0-9-]{1,80}$/.test(obj.slug||'')?obj.slug:'';
      var pages={'back-bay':1,'north-end':1,'seaport':1,'south-end':1,'cambridge':1,'fenway':1,'beacon-hill':1,'downtown':1};
      var href=slug?(obj.has_page||pages[slug]?'/neighborhoods/'+slug:'/map?neighborhood='+encodeURIComponent(slug)):'/explore.html?neighborhood='+encodeURIComponent(obj.name||obj.neighborhood||obj.label||'');
      var raw=obj.venue_count!=null?obj.venue_count:obj.count;
      var count=raw===0||raw?Number(raw):NaN;
      var meta=Number.isFinite(count)?count+(count===1?' venue':' venues'):'Neighborhood';
      return '<a class="slus-item" data-slus-item href="'+href+'" data-slus-label="'+esc(obj.name||obj.neighborhood||obj.label)+'">'+
        '<span class="slus-thumb"><i class="fas fa-map"></i></span><span class="slus-copy"><span class="slus-name">'+esc(obj.name||obj.neighborhood||obj.label)+'</span> <span class="slus-meta">'+esc(meta)+'</span></span><span class="slus-kind">Area</span></a>';
    }
    return '<a class="slus-item" data-slus-item href="/explore.html?q='+encodeURIComponent(obj.name||obj.label||'')+'" data-slus-label="'+esc(obj.name||obj.label)+'"><span class="slus-thumb"><i class="fas fa-tags"></i></span><span class="slus-copy"><span class="slus-name">'+esc(obj.name||obj.label||'Category')+'</span> <span class="slus-meta">'+esc(obj.count||'')+' matches</span></span><span class="slus-kind">Type</span></a>';
  }
  function eventDay(d){ var m=/^(\d{4})-(\d{2})-(\d{2})/.exec(d||''); if(!m) return ''; return new Date(+m[1],+m[2]-1,+m[3],12).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'}); }
  function clock(t){ var m=/^(\d{2}):(\d{2})/.exec(t||''); if(!m) return ''; var h=+m[1]; return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM'); }
  function mapRow(q){ return '<div class="slus-section slus-assist"><a class="slus-item" data-slus-item href="/map?q='+encodeURIComponent(q)+'" data-slus-label="'+esc(q)+'"><span class="slus-thumb" aria-hidden="true">⌖</span><span class="slus-copy"><span class="slus-name">Show on the map</span> <span class="slus-meta">Venues and events matching “'+esc(q)+'”</span></span><span class="slus-kind">Map</span></a></div>'; }
  function openConcierge(q){
    q = String(q || '').trim();
    q = q.slice(0,500);
    var intent = parsedFor === q && lastParsed ? lastParsed : null;
    try { window.__SL_SEARCH_INTENT__ = intent ? { q: q, intent: intent } : null; } catch (_) {}
    if(window.__SL_PHASE8D_RECOVERY__) window.dispatchEvent(new CustomEvent('sl-concierge-draft',{detail:{prompt:q,intent:intent}}));
    else if(window.SLConcierge && typeof window.SLConcierge.draft==='function') { if(q) window.SLConcierge.draft(q); else window.SLConcierge.open(); }
    else window.location.href='/tonight.html?ask='+encodeURIComponent(q || 'Plan my night in Boston');
  }
  function ensureHeaderSearch(){
    if (qs('.sl-universal-search')) return qs('.sl-universal-search');
    var host = qs('[data-sl-universal-search-host]') || qs('.sl-phase8-nav-inner') || qs('.nav-enhanced') || qs('.header-content') || qs('.sl-explore-header') || qs('.sl-header-enhanced') || qs('#mainHeader nav') || qs('header');
    if (!host) return null;
    var wrap=document.createElement('div');
    wrap.className='sl-universal-search';
    wrap.setAttribute('role','search');
    wrap.setAttribute('aria-label','Sitewide search');
    var shortcutUa = ((window.navigator && window.navigator.userAgent) || '') + ' ' + ((window.navigator && window.navigator.platform) || '');
    wrap.innerHTML='<div class="slus-box"><span class="slus-icon">'+SEARCH_ICON+'</span>'+
      '<input class="slus-input" type="search" maxlength="120" enterkeyhint="search" placeholder="Search venues, neighborhoods…" aria-label="Search SceneLink" role="combobox" aria-autocomplete="list" aria-controls="slusSuggestions" aria-expanded="false" autocomplete="off">'+
      '<button class="slus-clear" type="button" aria-label="Clear search" hidden><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m7 7 10 10M17 7 7 17"/></svg></button>'+
      '<kbd class="slus-shortcut" aria-hidden="true">'+( /Mac|iPhone|iPad|iPod/.test(shortcutUa) ? '⌘K' : 'Ctrl K')+'</kbd></div>'+
      '<button class="slus-ai" type="button" aria-label="Ask Concierge" aria-haspopup="dialog" title="Open Concierge. Your search stays a draft until you send it.">'+ASK_ICON+'<span>Ask Concierge</span></button>'+
      '<output class="slus-announcer" role="status" aria-live="polite"></output>'+
      '<div class="slus-panel" id="slusSuggestions" role="listbox" aria-label="SceneLink search suggestions"><div class="slus-scroll"></div></div>';
    var right = qs('.sl-phase8-actions',host) || qs('.nav-right',host) || qs('.header-actions',host);
    if (right && right.parentNode===host) host.insertBefore(wrap,right); else host.appendChild(wrap);
    host.classList.add('sl-search-ready');
    // One header Concierge action. Nav "Ask AI" stays in the DOM for the existing
    // activation path, but it must not sit beside the header button.
    qsa('[data-ai-concierge-nav], .sl-phase8-linklike[data-sl-concierge]', host).forEach(function(el){
      el.classList.add('sl-nav-ai-retired');
      var item = el.closest && el.closest('li');
      if (item) item.classList.add('sl-nav-ai-retired');
    });
    return wrap;
  }
  var CLEAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m7 7 10 10M17 7 7 17"/></svg>';
  function attachClear(input){
    if (!input || input.closest('.sl-universal-search, .sl-phase8-search-field')) return;
    var parent = input.parentElement;
    var owner = input.closest('form, .sl-map-searchbar, .tv2-search-wrap, .sl-nb-search, .slm-search') || parent;
    if (!parent || !owner || owner.querySelector('.sl-field-clear, .sl-phase8-search-clear')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sl-field-clear';
    btn.setAttribute('aria-label', 'Clear search');
    btn.hidden = !input.value;
    btn.innerHTML = CLEAR_ICON;
    var inline = parent.classList.contains('sl-map-searchbar');
    if (!inline) {
      try { if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative'; } catch (_) {}
    }
    function sync(){
      var on = !!String(input.value || '');
      btn.hidden = !on;
      parent.classList.toggle('sl-has-clear', on);
    }
    btn.addEventListener('click', function(){
      input.value = '';
      sync();
      input.focus();
      input.dispatchEvent(new Event('input', {bubbles:true}));
    });
    input.addEventListener('input', sync);
    if (inline) parent.insertBefore(btn, input.nextSibling);
    else parent.appendChild(btn);
    sync();
  }
  function decoratePageSearches(){
    ['#phase8SearchInput','#slSearchInput','#tv2-search','#slNbQuery','#slmQ','#slmHoodQ'].forEach(function(sel){
      var el = qs(sel);
      if (el) attachClear(el);
    });
  }
  var debounceTimer=null, activeIndex=-1, lastQuery='', parsedFor='', lastParsed=null, searchGeneration=0, inFlight=null;
  function cancelRequest(){ if(inFlight) inFlight.abort(); inFlight=null; }
  function announce(root, message){ qs('.slus-announcer',root).textContent=message; }
  function askRow(q){ return '<div class="slus-section slus-assist"><button class="slus-item" type="button" data-slus-item data-slus-ask-ai="'+esc(q)+'"><span class="slus-thumb">'+ASK_ICON+'</span><span class="slus-copy"><span class="slus-name">Ask Concierge</span> <span class="slus-meta">Use “'+esc(q)+'” as an unsent draft</span></span><span class="slus-kind">Plan</span></button></div>'; }
  function section(title, html){ return html ? '<div class="slus-section"><div class="slus-title">'+esc(title)+'</div>'+html+'</div>' : ''; }
  function chips(title, arr){ if(!arr||!arr.length)return ''; return '<div class="slus-section"><div class="slus-title">'+esc(title)+'</div><div class="slus-chiprow">'+arr.map(function(x){return '<button class="slus-chip" type="button" data-slus-item data-slus-chip="'+esc(x)+'">'+esc(x)+'</button>';}).join('')+'</div></div>'; }
  function renderDefault(root){
    var sc=qs('.slus-scroll',root), recent=getRecent();
    sc.innerHTML = (recent.length?chips('Recent searches',recent):'') + chips('Try a Boston search', TRENDING) + '<div class="slus-empty">Try a venue, event, neighborhood or username. Press Enter to search Explore.</div>';
    announce(root,'');
    setActive(root,-1);
  }
  function setActive(root, idx){
    var items=qsa('[data-slus-item]',root), input=qs('.slus-input',root);
    activeIndex=idx>=0&&idx<items.length?idx:-1;
    items.forEach(function(it,i){it.id='slusOption'+i;it.setAttribute('role','option');it.setAttribute('aria-selected',String(i===activeIndex));it.classList.toggle('active',i===activeIndex);});
    if(activeIndex<0) input.removeAttribute('aria-activedescendant');
    else {input.setAttribute('aria-activedescendant',items[activeIndex].id);if(typeof items[activeIndex].scrollIntoView==='function')items[activeIndex].scrollIntoView({block:'nearest',inline:'nearest'});}
  }
  function setOpen(root, value){root.classList.toggle('open',value);qs('.slus-input',root).setAttribute('aria-expanded',String(value));if(!value)setActive(root,-1);}

  function renderResults(root, data, q){
    parsedFor = q;
    lastParsed = data && data.parsed ? data.parsed : null;
    var sc=qs('.slus-scroll',root);
    var venues=Array.isArray(data&&data.venues)?data.venues:[], people=Array.isArray(data&&data.users)?data.users:[], hoods=Array.isArray(data&&data.neighborhoods)?data.neighborhoods:[], cats=Array.isArray(data&&data.categories)?data.categories:[], events=Array.isArray(data&&data.events)?data.events:[];
    var html='';
    html += section('Venues', venues.slice(0,6).map(function(v){return itemHtml('venue',v);}).join(''));
    html += section('Events', events.slice(0,4).map(function(ev){return itemHtml('event',ev);}).join(''));
    html += section('People', people.slice(0,4).map(function(u){return itemHtml('person',u);}).join(''));
    html += section('Neighborhoods', hoods.slice(0,4).map(function(n){return itemHtml('neighborhood',n);}).join(''));
    html += section('Categories', cats.slice(0,4).map(function(c){return itemHtml('category',c);}).join(''));
    var count=Math.min(6,venues.length)+Math.min(4,events.length)+Math.min(4,people.length)+Math.min(4,hoods.length)+Math.min(4,cats.length);
    if(!count) html='<div class="slus-empty"><strong>No matches for “'+esc(q)+'”</strong><br>Try a shorter search or a different neighborhood.</div>';
    sc.innerHTML=html+askRow(q)+(count?mapRow(q):'');
    announce(root,count ? count+' search suggestion'+(count===1?'':'s')+'.' : 'No direct matches.');
    setActive(root,-1);
  }
  function fetchResults(root,q){
    lastQuery=q;
    var controller=typeof AbortController==='function'?new AbortController():null;
    inFlight=controller;
    var signal=controller?controller.signal:undefined;
    var generation=++searchGeneration, session=token();
    function current(){return generation===searchGeneration&&lastQuery===q&&session===token();}
    setActive(root,-1);
    var sc=qs('.slus-scroll',root); sc.innerHTML='<div class="slus-status"><i class="fas fa-spinner fa-spin"></i> Searching SceneLink…</div>';
    api('/search/universal?q='+encodeURIComponent(q)+'&limit=6',signal).then(function(data){ if(current()) renderResults(root,data,q); }).catch(function(){
      if(!current())return;
      api('/venues?search='+encodeURIComponent(q)+'&limit=6',signal).then(function(data){ if(current()) renderResults(root,{venues:(data&&data.venues)||[]},q); }).catch(function(){ if(current()){ sc.innerHTML='<div class="slus-empty"><strong>Search is temporarily unavailable</strong><br>Press Enter to try Explore or retry your search.</div>'+askRow(q); announce(root,'Search is temporarily unavailable.'); setActive(root,-1); } });
    });
  }
  function goSearch(q){ q=String(q||'').trim(); if(!q) return; saveRecent(q); window.location.href='/explore.html?q='+encodeURIComponent(q); }
  function bind(root){
    var input=qs('.slus-input',root), panel=qs('.slus-panel',root), ai=qs('.slus-ai',root); var clear=qs('.slus-clear',root); if(!input||!panel)return;
    // Capture non-bubbling image errors before asynchronous results are inserted.
    // A text fallback needs no image fetch and cannot enter a retry loop.
    root.addEventListener('error',function(e){
      var img=e.target, thumb=img&&img.parentElement;
      if(!img||img.tagName!=='IMG'||!thumb||!thumb.hasAttribute('data-slus-fallback'))return;
      thumb.textContent=thumb.getAttribute('data-slus-fallback')||'⌖';
    },true);
    function open(){ setOpen(root,true); if(!input.value.trim()) renderDefault(root); }
    function close(){ setTimeout(function(){ if(!root.contains(document.activeElement)) setOpen(root,false); }, 0); }
    function resetSession(){searchGeneration++;lastQuery='';clearTimeout(debounceTimer);cancelRequest();input.value='';if(clear)clear.hidden=true;root.classList.remove('slus-has-query');renderDefault(root);setOpen(root,false);}
    ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(function(type){window.addEventListener(type,resetSession);document.addEventListener(type,resetSession);});
    window.addEventListener('storage',function(e){if(e.key===null||e.key==='sl_jwt_token'||e.key==='sl_auth_token')resetSession();});
    input.addEventListener('focus',open); root.addEventListener('focusout',close);
    document.addEventListener('click',function(e){if(!root.contains(e.target))setOpen(root,false);});
    root.addEventListener('keydown',function(e){if(e.key==='Escape'&&e.target!==input){e.preventDefault();input.focus();setOpen(root,false);}});
    var composing=false;
    function update(){
      var q=input.value.trim().slice(0,120); setActive(root,-1); lastQuery=q;
      if(clear) clear.hidden=!input.value;
      root.classList.toggle('slus-has-query',!!input.value);
      searchGeneration++; clearTimeout(debounceTimer); cancelRequest(); open();
      if(!q) return;
      if(composing){ qs('.slus-scroll',root).textContent=''; return; }
      qs('.slus-scroll',root).innerHTML='<div class="slus-status">Searching SceneLink…</div>';
      announce(root,'');
      debounceTimer=setTimeout(function(){ fetchResults(root,q); },160);
    }
    input.addEventListener('input',update);
    input.addEventListener('compositionstart',function(){composing=true;});
    input.addEventListener('compositionend',function(){composing=false;update();});
    if(clear) clear.addEventListener('click',function(){input.value='';input.focus();update();});
    input.addEventListener('keydown',function(e){ if(e.isComposing||composing)return; var items=qsa('[data-slus-item]',root); if(e.key==='ArrowDown'){ e.preventDefault(); if(!root.classList.contains('open')) {open();items=qsa('[data-slus-item]',root);} setActive(root,Math.min(activeIndex+1,items.length-1)); } else if(e.key==='ArrowUp'){ e.preventDefault(); if(!root.classList.contains('open')) open(); setActive(root,Math.max(activeIndex-1,0)); } else if(e.key==='Enter'){ e.preventDefault(); if(activeIndex>=0&&items[activeIndex]){ var label=items[activeIndex].getAttribute('data-slus-label'); if(label) saveRecent(input.value); items[activeIndex].click(); } else goSearch(input.value); } else if(e.key==='Escape'){ setOpen(root,false); input.blur(); } });
    // Keep pointer focus in the search until click; activate equally for keyboard and touch.
    root.addEventListener('mousedown',function(e){if(e.target.closest('[data-slus-chip],[data-slus-ask-ai]'))e.preventDefault();});
    root.addEventListener('click',function(e){ var chip=e.target.closest('[data-slus-chip]'); if(chip){ e.preventDefault(); input.value=chip.getAttribute('data-slus-chip')||chip.textContent; input.dispatchEvent(new Event('input')); input.focus(); } var selected=e.target.closest('a[data-slus-label]'); if(selected) saveRecent(input.value); var ask=e.target.closest('[data-slus-ask-ai]'); if(ask){ e.preventDefault(); var q=ask.getAttribute('data-slus-ask-ai')||input.value; setOpen(root,false); openConcierge(q); } });
    if(ai) ai.addEventListener('click',function(){ setOpen(root,false); openConcierge(input.value); });
  }
  function hotkeys(){
    document.addEventListener('keydown',function(e){
      var key=String(e.key||'');
      var low=key.toLowerCase();
      var active=document.activeElement;
      var inField=!!(active&&(active.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName||'')));
      if(((e.metaKey||e.ctrlKey)&&low==='k')||(!e.metaKey&&!e.ctrlKey&&!e.altKey&&key==='/'&&!inField)){
        var i=qs('.slus-input');
        if(i){
          e.preventDefault();
          var openBtn=qs('[data-slh-search-open]');
          var slot=qs('[data-slh-search]');
          if(openBtn&&slot&&getComputedStyle(slot).display==='none'){ openBtn.click(); }
          i.focus(); i.select();
        }
        return;
      }
      if(key==='Escape'){
        var root=qs('.sl-universal-search');
        var inp=qs('.slus-input');
        if(root&&root.classList.contains('is-open')){ setOpen(root,false); if(inp&&document.activeElement===inp) inp.blur(); }
      }
    });
  }
  function mountConciergeLauncher(){
    if (qs('.sl-concierge-launcher') || !window.__SL_PHASE8D_RECOVERY__ || /\/(?:admin|offline|404)(?:\.html)?\/?$/.test(window.location.pathname || '')) return;
    var launch=document.createElement('button');
    launch.type='button';
    launch.className='sl-concierge-launcher';
    launch.setAttribute('aria-label','Open SceneLink Concierge');
    launch.setAttribute('aria-haspopup','dialog');
    launch.setAttribute('aria-expanded','false');
    launch.innerHTML=ASK_ICON+'<span>Concierge</span>';
    launch.addEventListener('click',function(){
      if (window.SLConcierge && document.body.classList.contains('slc-open')) window.SLConcierge.close();
      else openConcierge('');
    });
    window.addEventListener('sl:concierge-opened',function(){
      launch.setAttribute('aria-expanded','true');
      launch.setAttribute('aria-controls','slConciergePanel');
      launch.setAttribute('aria-label','Close SceneLink Concierge');
    });
    window.addEventListener('sl:concierge-closed',function(){
      launch.setAttribute('aria-expanded','false'); launch.setAttribute('aria-label','Open SceneLink Concierge');
    });
    document.body.classList.add('sl-has-concierge-launcher');
    document.body.appendChild(launch);
  }
  function boot(){
    var root=ensureHeaderSearch();
    decoratePageSearches();
    if(!root) return;
    bind(root); hotkeys();
    if(window.__SL_PHASE8D_RECOVERY__) mountConciergeLauncher();
    else if(document.readyState!=='complete') document.addEventListener('DOMContentLoaded',mountConciergeLauncher,{once:true});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',boot); else boot();
})();
