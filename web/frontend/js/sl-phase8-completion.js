/* =====================================================================
   SceneLink Phase 8 Launch Completion JS
   - Homepage venue hydration without map/social/event payloads
   - Unified newsletter/contact/business-interest wiring
   - Thin client helpers for launch QA flows
   ===================================================================== */
(function(){
  'use strict';
  var API_BASE = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || '/api';
  function $(sel, root){ return (root || document).querySelector(sel); }
  function $all(sel, root){ return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s){ return String(s || '').replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); }
  function token(){ try { return localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token') || ''; } catch(_) { return ''; } }
  async function api(path, opts){
    opts = opts || {};
    var headers = Object.assign({'Content-Type':'application/json','Accept':'application/json'}, opts.headers || {});
    // Public home reads never send the stored token: a stale or expired session would otherwise
    // turn public content into a 401 "Invalid or expired session" (e.g. GET /api/events).
    var isPublicRead = (!opts.method || opts.method === 'GET') && /^\/(events\?|venues\?limit=1$|neighborhoods$)/.test(path);
    var t = isPublicRead ? '' : token(); if (t) headers.Authorization = 'Bearer ' + t;
    var body = opts.body;
    if (body && typeof body !== 'string') body = JSON.stringify(body);
    var res = await fetch(API_BASE + path, { method: opts.method || 'GET', headers: headers, body: body, credentials:'omit' });
    var text = await res.text();
    var data = null; try { data = text ? JSON.parse(text) : null; } catch(_) { data = { raw:text }; }
    if (!res.ok) { var err = new Error((data && data.error) || ('HTTP ' + res.status)); err.status = res.status; err.data = data; throw err; }
    return data;
  }
  window.SLPhase8 = { api: api };
  // Initial home loads retry transient failures (network drop, timeout, 5xx, 429, or a 401) before any
  // error message is rendered, so a hiccup during first load does not flash an error a retry would avoid.
  // Real failures still show the existing error after the retries are exhausted.
  var HOME_RETRY_DELAYS = [600, 1800];
  function transientFailure(e){
    var s = e && e.status;
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) return true;
    if (s == null) return true; // network failure
    return s === 401 || s === 408 || s === 429 || s >= 500;
  }
  async function withRetry(fn){
    for (var attempt = 0; ; attempt++) {
      try { return await fn(); }
      catch (e) {
        if (attempt >= HOME_RETRY_DELAYS.length || !transientFailure(e)) throw e;
        await new Promise(function(r){ setTimeout(r, HOME_RETRY_DELAYS[attempt]); });
      }
    }
  }

  var VENUE_PLACEHOLDER = '/assets/img/placeholder-venue.svg';
  // Home featured cards must always show a real photo: if a photo fails to load, the card is removed and the
  // next reserved Boston venue with a photo takes its place. Never a placeholder or an empty dark box.
  function protectVenuePhotos(grid){
    if (grid.__slVenuePhotoGuard) return;
    grid.__slVenuePhotoGuard = true;
    // Capture catches non-bubbling image errors, including dynamically rendered cards.
    grid.addEventListener('error', function(event){
      var img = event.target;
      if (!img || img.tagName !== 'IMG') return;
      var card = img.closest('.sl-phase8-venue-card');
      if (!card || !grid.contains(card) || !(img.closest('.sl-phase8-venue-image') || img.closest('figure'))) return;
      event.stopImmediatePropagation();
      var reserve = grid.__slReserve || [];
      var next = reserve.shift();
      if (next) {
        var holder = document.createElement('div');
        holder.innerHTML = renderVenueCard(next);
        if (holder.firstChild) card.parentNode.replaceChild(holder.firstChild, card); else card.remove();
      } else {
        card.remove();
      }
      if (!grid.querySelector('.sl-phase8-venue-card')) grid.innerHTML = '<p class="hv2-empty">Venue photos could not load right now. <a href="/explore">Browse all Boston venues</a></p>';
    }, true);
  }
  function venueUrl(v){ return '/explore.html?' + (v.slug ? 'venue=' + encodeURIComponent(v.slug) : 'venue_id=' + encodeURIComponent(v.id || '')); }
  function renderVenueCard(v){
    var hood = v.neighborhood || v.city || 'Boston';
    var type = v.cuisine || v.category || v.type || 'Venue';
    var name = String(v.name || '').trim() || 'Boston venue';
    var desc = v.short_desc || v.description || v.address || '';
    var rating = 'Venue details';
    var licensed = window.SLVenueData.licensedPhotoMarkup ? window.SLVenueData.licensedPhotoMarkup(v) : '';
    return '<article class="sl-phase8-venue-card" data-sl-venue-id="' + esc(v.id || '') + '">' +
      (licensed || '<a href="' + esc(venueUrl(v)) + '" class="sl-phase8-venue-image" aria-label="Open ' + esc(name) + '"><img src="' + esc(v.thumbnail_url) + '" alt="' + esc(name) + '" style="width:100%;height:100%;object-fit:cover"></a>') +
      '<div class="sl-phase8-venue-body">' +
      '<div class="sl-phase8-venue-meta">' + esc(type) + ' · ' + esc(hood) + '</div>' +
      '<h3 class="sl-phase8-venue-name">' + esc(name) + '</h3>' +
      (desc ? '<p class="sl-phase8-venue-desc">' + esc(desc).slice(0, 145) + '</p>' : '') +
      '<div class="sl-phase8-venue-actions">' +
      (window.SLVenueActions && window.SLVenueActions.bar ? window.SLVenueActions.bar(v) : '<a class="sl-phase8-mini-btn" href="' + esc(venueUrl(v)) + '">' + rating + '</a><button type="button" class="sl-phase8-mini-btn gold" data-sl-action="save" data-sl-venue-id="' + esc(v.id || '') + '" data-sl-venue-name="' + esc(v.name || '') + '"><i class="far fa-heart"></i> Save</button>') +
      '</div></div></article>';
  }
  function renderSkeleton(grid, n){
    if (!grid) return;
    n = n || 6;
    grid.innerHTML = Array.from({length:n}).map(function(){ return '<article class="sl-phase8-venue-card is-skel" aria-hidden="true"><div class="sl-phase8-venue-image"></div><div class="sl-phase8-venue-body"><div class="sl-phase8-skel-line"></div><div class="sl-phase8-skel-line" style="width:48%"></div><div class="sl-phase8-skel-line" style="width:88%;height:42px;border-radius:10px"></div></div></article>'; }).join('');
  }
  // Home rail: City of Boston venues only, each with a real photo. One request per Boston neighborhood, extra
  // rows requested so client-side filtering still fills the rail; the page offset rotates daily.
  var HOME_AREAS = ['Back Bay', 'North End', 'Seaport', 'South End', 'Beacon Hill', 'Fenway'];
  var HOME_LIMIT = 8;
  // The City of Boston rule lives in js/sl-boston.js (shared with Discover).
  function isCityOfBoston(v){ return !!(window.SLBoston && window.SLBoston.isCityOfBoston(v)); }
  function usableThumb(url){
    return typeof url === 'string' && url.trim() !== '' && !/placeholder-|unsplash\.com|pexels\.com/i.test(url);
  }
  // Photo tiers: 4 = licensed or credited photo of the venue (reviewed registry, Wikimedia, Flickr, venue website);
  // 3 = credited Mapillary street view;
  // 2 = other displayable photo URL that needs no provider call; 1 = Places photo proxy (metered: only to fill,
  // never more than the rail itself shows); 0 = no real photo (never featured).
  function photoTier(v){
    if (!v) return 0;
    try {
      var lp = window.SLVenueData.licensedPhoto && window.SLVenueData.licensedPhoto(v);
      // Street-view (Mapillary) credits rank below venue, Wikimedia and reviewed photos of the place itself.
      if (lp) return (v.photo_credit && v.photo_credit.kind === 'mapillary') || lp.kind === 'mapillary' ? 3 : 4;
    } catch(_) {}
    if (v.has_real_photo !== true || !usableThumb(v.thumbnail_url)) return 0;
    return String(v.thumbnail_url).indexOf('/api/photo?') !== -1 ? 1 : 2;
  }
  function homeOffset(){
    var now = new Date(), start = new Date(now.getFullYear(), 0, 0);
    var day = Math.floor((now - start) / 86400000);
    return (day % 6) * 12;
  }
  function pickHomeVenues(lists, limit){
    // Round-robin across neighborhoods; keep only City of Boston venues with a real photo; credited photos
    // first, at most 2 per neighborhood on the first pass; skip a listing whose name or street address repeats.
    var seen = {}, mixed = [], areaOf = [], longest = Math.max.apply(null, lists.map(function(l){ return l.length; }).concat([0]));
    for (var i = 0; i < longest; i++) lists.forEach(function(l, li){
      var v = l[i]; if (!v) return;
      var key = v.id != null ? 'id:' + v.id : 'row:' + mixed.length;
      if (seen[key]) return;
      seen[key] = true;
      if (!isCityOfBoston(v) || photoTier(v) === 0 || !String(v.name || '').trim()) return;
      mixed.push(v); areaOf.push(li);
    });
    var norm = function(s){ return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim(); };
    var used = {}, perArea = {}, picked = [];
    function take(tier, cap){
      mixed.forEach(function(v, idx){
        if (picked.length >= limit || picked.indexOf(v) !== -1 || photoTier(v) !== tier) return;
        if (cap && (perArea[areaOf[idx]] || 0) >= cap) return;
        var nameKey = 'n:' + norm(v.name), addrKey = 'a:' + norm(v.address).split(' ').slice(0, 2).join(' ');
        if (used[nameKey] || (addrKey.length > 4 && used[addrKey])) return;
        used[nameKey] = true; if (addrKey.length > 4) used[addrKey] = true;
        perArea[areaOf[idx]] = (perArea[areaOf[idx]] || 0) + 1;
        picked.push(v);
      });
    }
    take(4, 2); take(2, 2); take(3, 2); take(4, 0); take(2, 0); take(3, 0); take(1, 2); take(1, 0);
    return picked;
  }
  async function hydrateHomeVenues(){
    var grid = $('#phase8TonightGrid');
    if (!grid) return;
    protectVenuePhotos(grid);
    renderSkeleton(grid, HOME_LIMIT);
    try {
      var offset = homeOffset();
      var pages = await Promise.all(HOME_AREAS.map(function(area){
        return withRetry(function(){
          return window.SLVenueData.list({limit:24, offset:offset, neighborhood:area}).then(function(d){
            // A late page can run past the end of a smaller neighborhood; fall back to its first page.
            if (offset && d && Array.isArray(d.venues) && !d.venues.length) return window.SLVenueData.list({limit:24, neighborhood:area});
            return d;
          });
        }).catch(function(){ return null; });
      }));
      var lists = pages.filter(function(d){ return d && Array.isArray(d.venues); }).map(function(d){ return d.venues; });
      if (!lists.length) throw new Error('Venue directory unavailable');
      // Reserve extras (free-photo tiers only) so a card whose photo fails is replaced, not left empty.
      var all = pickHomeVenues(lists, HOME_LIMIT + 6);
      var venues = all.slice(0, HOME_LIMIT);
      grid.__slReserve = all.slice(HOME_LIMIT).filter(function(v){ return photoTier(v) >= 2; });
      if (!venues.length) { grid.innerHTML = '<p class="hv2-empty">No Boston venues with photos are available right now. <a href="/explore">Browse all Boston venues</a></p>'; grid.setAttribute('aria-busy', 'false'); return; }
      grid.innerHTML = venues.map(renderVenueCard).join('');
    } catch (e) {
      grid.innerHTML = '<div style="grid-column:1/-1;border:1px solid rgba(212,175,55,.22);border-radius:18px;padding:22px;color:rgba(255,255,255,.72);background:rgba(255,255,255,.04)">The venue directory could not load in this browser session. <a href="/explore.html" style="color:#D4AF37;font-weight:800">Open Explore</a> to browse Boston venues.</div>';
    }
    grid.setAttribute('aria-busy', 'false');
  }
  window.SLHomeRail = { pick: pickHomeVenues, isCityOfBoston: isCityOfBoston, photoTier: photoTier };

  // Home events rail: real upcoming listings from /api/events, one card per title.
  var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  function eventDate(ev){
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ev && ev.date || ''));
    if (!m) return null;
    var t = /^(\d{1,2}):(\d{2})/.exec(String(ev.start_time || ''));
    return new Date(+m[1], +m[2] - 1, +m[3], t ? +t[1] : 0, t ? +t[2] : 0);
  }
  function timeLabel(d, ev){
    if (!/^\d{1,2}:\d{2}/.test(String(ev.start_time || ''))) return '';
    var h = d.getHours(), mm = d.getMinutes();
    return (h % 12 || 12) + (mm ? ':' + String(mm).padStart(2, '0') : '') + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function renderEventCard(item){
    var ev = item.ev, d = item.d, today = new Date(); today.setHours(0,0,0,0);
    var diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today) / 86400000);
    var w = diff === 0 ? 'Today' : diff === 1 ? 'Tmrw' : DAYS[d.getDay()];
    var cat = String(ev.category || '').replace(/[_-]+/g, ' ');
    var where = [timeLabel(d, ev), ev.venue_name].filter(Boolean).join(' · ');
    var id = encodeURIComponent(ev.id || '');
    return '<article class="hv2-event-card" data-event="' + id + '">' +
      '<a class="hv2-event-link" href="/events/' + id + '">' +
      '<span class="hv2-event-date"><span class="m">' + MONTHS[d.getMonth()] + '</span><span class="d">' + d.getDate() + '</span><span class="w">' + w + '</span></span>' +
      '<span class="hv2-event-body">' + (cat ? '<span class="hv2-event-cat">' + esc(cat) + '</span>' : '') +
      '<h3>' + esc(ev.title || 'Boston event') + '</h3>' + (where ? '<p>' + esc(where) + '</p>' : '') + '</span></a>' +
      '<div class="hv2-event-rsvp" role="group" aria-label="Your SceneLink RSVP">' +
        '<button type="button" data-home-rsvp="going">Going</button>' +
        '<button type="button" data-home-rsvp="interested">Interested</button>' +
        '<button type="button" data-home-rsvp="not_going">Not going</button>' +
      '</div></article>';
  }
  async function hydrateHomeEvents(){
    var rail = $('#hv2EventRail');
    var proof = document.querySelector('[data-sl-proof="events"]');
    if (!rail && !proof) return;
    try {
      var data = await withRetry(function(){ return api('/events?limit=40&group=slots'); });
      var list = (data && Array.isArray(data.events)) ? data.events : [];
      var cutoff = Date.now() - 2 * 3600000, titles = {}, items = [];
      list.forEach(function(ev){
        var d = eventDate(ev); if (!d || !ev.id || d.getTime() < cutoff) return;
        var key = String(ev.title || '').trim().toLowerCase(); if (!key || titles[key]) return;
        titles[key] = true; items.push({ev: ev, d: d});
      });
      items.sort(function(a, b){ return a.d - b.d; });
      if (proof && data && Number(data.total) > 0) proof.textContent = formatCount(data.total);
      if (!rail) return;
      rail.innerHTML = items.length ? items.slice(0, 10).map(renderEventCard).join('') :
        '<p class="hv2-empty">No upcoming events are listed right now. <a href="/events">Browse events</a></p>';
    } catch (e) {
      if (rail) rail.innerHTML = '<p class="hv2-empty">Events could not load right now. <a href="/events">Open events</a></p>';
    }
    if (rail) rail.setAttribute('aria-busy', 'false');
  }
  document.addEventListener('click', async function(ev){
    var button = ev.target.closest && ev.target.closest('[data-home-rsvp]');
    if (!button) return;
    ev.preventDefault();
    ev.stopPropagation();
    var card = button.closest('[data-event]');
    var id = card && card.getAttribute('data-event');
    var C = window.SLConnected;
    if (!id) return;
    if (!C || !C.token || !C.token()) { if (window.SLAuthUI) window.SLAuthUI.open('login'); return; }
    button.disabled = true;
    try {
      await C.request('/events/' + id + '/rsvp', { method: 'PUT', body: { status: button.getAttribute('data-home-rsvp'), audience: 'private' } });
      card.querySelectorAll('[data-home-rsvp]').forEach(function(el){ el.setAttribute('aria-pressed', String(el === button)); });
    } catch (err) {
      button.title = (err && err.message) || 'Could not save that RSVP.';
    } finally { button.disabled = false; }
  });
  function formatCount(n){
    var value = Number(n);
    if (!Number.isFinite(value) || value < 0) return '';
    try { return value.toLocaleString('en-US'); } catch (_) { return String(value); }
  }
  async function hydrateProof(){
    var venues = document.querySelector('[data-sl-proof="venues"]');
    var hoods = document.querySelector('[data-sl-proof="neighborhoods"]');
    if (!venues && !hoods) return;
    // Venue total = the live directory (visible venues only), the same count Explore shows.
    // The neighborhood summary is the fallback; the static markup keeps a rounded floor.
    var live = null;
    if (venues) {
      try {
        var page = await api('/venues?limit=1');
        if (page && Number.isFinite(Number(page.total)) && Number(page.total) > 0) live = Number(page.total);
      } catch (_) {}
    }
    try {
      var data = await api('/neighborhoods');
      var totals = data && data.totals;
      if (totals) {
        if (live == null && Number(totals.venues) > 0) live = Number(totals.venues);
        var hoodLabel = formatCount(totals.neighborhoods);
        if (hoods && hoodLabel) hoods.textContent = hoodLabel;
      }
    } catch (_) {}
    var venueLabel = live == null ? '' : formatCount(live);
    if (venues && venueLabel) venues.textContent = venueLabel;
  }
  function wireSearch(){
    var form = $('#phase8SearchForm');
    if (!form) return;
    $all('[data-phase8-query]').forEach(function(btn){
      btn.addEventListener('click', function(){ window.location.href = '/explore.html?q=' + encodeURIComponent(btn.getAttribute('data-phase8-query') || btn.textContent || ''); });
    });
    // js/sl-search.js owns forms marked data-sl-search (typeahead, sheet, submit and clear).
    if (form.hasAttribute('data-sl-search')) return;
    var input = $('#phase8SearchInput');
    var clear = form.querySelector('.sl-phase8-search-clear');
    function syncClear(){ if (clear) clear.hidden = !(input && String(input.value || '').length); }
    if (input) input.addEventListener('input', syncClear);
    if (clear && input) clear.addEventListener('click', function(){
      input.value = '';
      syncClear();
      input.dispatchEvent(new Event('input', {bubbles:true}));
      input.focus();
    });
    form.addEventListener('submit', function(e){
      e.preventDefault();
      var q = (input || {}).value || '';
      window.location.href = '/explore.html' + (q.trim() ? '?q=' + encodeURIComponent(q.trim()) : '');
    });
  }
  function setStatus(form, msg, ok){
    var status = form.querySelector('[data-sl-form-status]') || form.parentElement && form.parentElement.querySelector('[data-sl-form-status]');
    if (status) { status.textContent = msg || ''; status.style.color = ok ? '#9be7b0' : '#ffb4a9'; }
  }
  function wireContact(){
    $all('form[data-sl-contact]').forEach(function(form){
      if (form.__slPhase8Contact) return; form.__slPhase8Contact = true;
      // The redesigned Contact page owns its own submit handler (contact-page.js).
      if (form.getAttribute('data-sl-contact-owner') === 'page') return;
      form.addEventListener('submit', async function(e){
        e.preventDefault();
        var fd = new FormData(form);
        var body = Object.fromEntries(fd.entries());
        var btn = form.querySelector('button[type="submit"], button:not([type])');
        var old = btn && btn.textContent;
        try {
          if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
          await api('/contact', { method:'POST', body: body });
          setStatus(form, 'Message received. SceneLink will respond from info@scenelink.app.', true);
          var success = document.getElementById('contactSuccess');
          if (success) { form.style.display = 'none'; success.style.display = 'block'; }
          form.reset();
        } catch(err) { setStatus(form, err.message || 'Message failed. Email info@scenelink.app directly.', false); }
        finally { if (btn) { btn.disabled = false; btn.textContent = old || 'Send'; } }
      });
    });
  }
  function wireBusinessInterest(){
    $all('form[data-sl-business-interest]').forEach(function(form){
      if (form.__slPhase8Biz) return; form.__slPhase8Biz = true;
      form.addEventListener('submit', async function(e){
        e.preventDefault();
        var fd = new FormData(form);
        var body = Object.fromEntries(fd.entries());
        var btn = form.querySelector('button[type="submit"], button:not([type])');
        var old = btn && btn.textContent;
        try {
          if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }
          await api('/business/upgrade-interest', { method:'POST', body: body });
          setStatus(form, 'Business interest received. The SceneLink team will follow up.', true);
          form.reset();
        } catch(err) { setStatus(form, err.message || 'Request failed. Email info@scenelink.app directly.', false); }
        finally { if (btn) { btn.disabled = false; btn.textContent = old || 'Submit'; } }
      });
    });
  }

  function wireSaveButtons(){
    document.addEventListener('click', async function(e){
      var btn = e.target && e.target.closest && e.target.closest('[data-sl-action="save"][data-sl-venue-id]');
      if (!btn || btn.__slSaving) return;
      var venueId = btn.getAttribute('data-sl-venue-id');
      if (!venueId) return;
      btn.__slSaving = true;
      var old = btn.innerHTML;
      try {
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving';
        await api('/favorites/' + encodeURIComponent(venueId), { method:'POST' });
        btn.innerHTML = '<i class="fas fa-check"></i> Saved';
      } catch(err) {
        if (err.status === 401) {
          btn.innerHTML = old;
          var auth = document.querySelector('.sl-auth-trigger, [data-auth-open], [data-sl-auth]');
          if (auth) auth.click(); else window.location.href = '/profile.html?auth=login';
        } else {
          btn.innerHTML = old;
          alert(err.message || 'Could not save this venue.');
        }
      } finally { btn.__slSaving = false; }
    });
  }

  function wireMobileNav(){
    // Phase 8F: the mobile-nav OPEN toggle is owned exclusively by
    // js/sl-phase8d-recovery.js (capture-phase delegated handler). Having a
    // second toggle here caused a double-toggle on a single tap (open+close),
    // so the drawer never appeared. We keep ONLY the auxiliary close behaviors
    // here: close the drawer when a nav link is tapped, on Escape, and on an
    // outside tap — without re-binding the open toggle.
    var links = $('#phase8NavLinks');
    if (!links) return;
    function closeNav(restoreFocus) {
      links.classList.remove('open');
      $all('[data-phase8-menu]').forEach(function(btn){ btn.setAttribute('aria-expanded', 'false'); });
      var opener = links.__slMenuOpener || $('[data-phase8-menu]');
      if (restoreFocus && opener) opener.focus();
    }
    // Close when any nav link/button inside the drawer is activated.
    links.addEventListener('click', function(e){
      var t = e.target && e.target.closest && e.target.closest('a, button');
      if (t) closeNav(false);
    });
    // Close on Escape.
    document.addEventListener('keydown', function(e){
      if ((e.key === 'Escape' || e.keyCode === 27) && links.classList.contains('open')) {
        e.preventDefault();
        closeNav(true);
      }
    });
    // Close on outside tap (anything that is not the drawer or the menu button).
    document.addEventListener('click', function(e){
      if (!links.classList.contains('open')) return;
      var insideDrawer = e.target.closest && e.target.closest('#phase8NavLinks');
      var onMenuBtn = e.target.closest && e.target.closest('[data-phase8-menu]');
      if (!insideDrawer && !onMenuBtn) closeNav(false);
    }, true);
  }
  function patchInitialPanels(){
    $all('#slRightPanelCards:empty').forEach(function(el){
      el.innerHTML = '<div class="sl-phase8-panel-skeleton"><div class="sl-phase8-skel-card"></div><div class="sl-phase8-skel-card"></div><div class="sl-phase8-skel-card"></div></div>';
    });
    $all('#slRightPanelCount').forEach(function(el){ if (/loading/i.test(el.textContent || '')) el.textContent = 'Finding venues'; });
  }
  function boot(){ hydrateHomeVenues(); hydrateHomeEvents(); hydrateProof(); wireSearch(); wireContact(); wireBusinessInterest(); wireSaveButtons(); wireMobileNav(); patchInitialPanels(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
