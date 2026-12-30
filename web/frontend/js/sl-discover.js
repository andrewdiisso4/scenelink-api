/* Discover hub. Real data only: City-of-Boston venues with a credited photo, upcoming events from
   /api/events, neighborhood guides, and member reviews. Nothing is invented to fill a gap. */
(function () {
  'use strict';
  var ROLES = [
    ['all', 'All'],
    ['editor', 'Editors'],
    ['critic', 'Critics'],
    ['influencer', 'Influencers'],
    ['explorer', 'Explorers']
  ];
  // City of Boston neighborhoods only. Cambridge, Somerville, Brookline and other towns are never featured.
  var HOODS = [
    ['all', 'All Boston'], ['north-end', 'North End'], ['seaport', 'Seaport'], ['south-end', 'South End'],
    ['south-boston', 'South Boston'], ['downtown', 'Downtown'], ['chinatown', 'Chinatown'], ['jamaica-plain', 'Jamaica Plain'],
    ['east-boston', 'East Boston'], ['dorchester', 'Dorchester'], ['brighton', 'Brighton'], ['roslindale', 'Roslindale']
  ];
  var ALL_MIX = ['north-end', 'seaport', 'south-end', 'jamaica-plain'];
  var SPOT_LIMIT = 8;
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function token() { try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; } }
  function params() { return new URLSearchParams(location.search); }
  function role() { var value = params().get('role') || 'all'; return ROLES.some(function (item) { return item[0] === value; }) ? value : 'all'; }
  function neighborhood() { var value = params().get('neighborhood') || ''; return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? value : ''; }
  function photo(url) {
    if (typeof url !== 'string' || !url || /placeholder|unsplash\.com|pexels\.com|\/api\/photo\?/i.test(url)) return '';
    if (/^https:\/\//i.test(url) || (url.charAt(0) === '/' && url.charAt(1) !== '/')) return url;
    return '';
  }
  function api(path, options) {
    options = options || {};
    var headers = { Accept: 'application/json' };
    if (options.body) headers['Content-Type'] = 'application/json';
    var auth = token();
    if (auth) headers.Authorization = 'Bearer ' + auth;
    return fetch(path, { method: options.method || 'GET', headers: headers, body: options.body ? JSON.stringify(options.body) : undefined, credentials: 'omit' })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok) throw new Error(data.error || data.message || 'Could not load right now.');
          return data;
        });
      });
  }

  /* ---------- Spots to try ---------- */
  // The City of Boston rule lives in js/sl-boston.js (shared with Home).
  function isCityOfBoston(v) { return !!(window.SLBoston && window.SLBoston.isCityOfBoston(v)); }
  // A featured spot needs a credited, non-metered photo: the reviewed licensed registry, the venue's own
  // website, Wikimedia Commons, Creative Commons Flickr, or (last) a Mapillary street view. Places photos
  // are never used here, so Discover adds no Google photo calls.
  function creditedPhoto(v) {
    var data = window.SLVenueData;
    if (!data || typeof data.licensedPhoto !== 'function') return null;
    try { var p = data.licensedPhoto(v); return p && p.url ? p : null; } catch (_) { return null; }
  }
  function photoRank(p) { return !p ? 0 : (p.street_view ? 1 : 2); }
  function pickSpots(lists, limit) {
    var seen = {}, names = {}, rows = [];
    var longest = lists.reduce(function (m, l) { return Math.max(m, l.length); }, 0);
    for (var i = 0; i < longest; i++) lists.forEach(function (list, li) {
      var v = list[i]; if (!v || !v.id || seen[v.id]) return;
      seen[v.id] = true;
      if (!isCityOfBoston(v) || !v.slug) return;
      var p = creditedPhoto(v); if (!p) return;
      rows.push({ v: v, p: p, area: li, order: rows.length });
    });
    rows.sort(function (a, b) { return photoRank(b.p) - photoRank(a.p) || a.order - b.order; });
    var picked = [], perArea = {};
    [2, 0].forEach(function (cap) {
      rows.forEach(function (row) {
        if (picked.length >= limit || picked.indexOf(row) !== -1) return;
        var key = String(row.v.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (names[key]) return;
        if (cap && lists.length > 1 && (perArea[row.area] || 0) >= cap) return;
        names[key] = true; perArea[row.area] = (perArea[row.area] || 0) + 1; picked.push(row);
      });
    });
    return picked;
  }
  function category(v) {
    var c = String(v.cuisine || v.category || v.type || '').replace(/_/g, ' ');
    return c ? c.charAt(0).toUpperCase() + c.slice(1) : '';
  }
  function spotCard(row) {
    var v = row.v, p = row.p;
    var credit = window.SLVenueData && window.SLVenueData.photoCreditHtml ? window.SLVenueData.photoCreditHtml(p) : '';
    var meta = [category(v), v.neighborhood].filter(Boolean).map(esc).join(' · ');
    return '<article class="sld-spot"><a class="sld-spot-link" href="/venues/' + encodeURIComponent(v.slug) + '">' +
      '<span class="sld-spot-media"><img data-sl-licensed-photo src="' + esc(p.url) + '" alt="' + esc(p.street_view ? 'Street view near ' + v.name : v.name) + '" loading="lazy" decoding="async" width="400" height="300"></span>' +
      '<span class="sld-spot-body"><span class="sld-spot-name">' + esc(v.name) + '</span>' + (meta ? '<span class="sld-spot-meta">' + meta + '</span>' : '') + '</span></a>' +
      (credit ? '<p class="sld-spot-credit">' + credit + '</p>' : '') + '</article>';
  }
  var SKEL = {
    'sld-spot': '<span class="sld-spot-media"></span><span class="sld-spot-body"><span class="sld-spot-name">&nbsp;</span><span class="sld-spot-meta">&nbsp;</span></span><p class="sld-spot-credit">&nbsp;</p>',
    'sld-event': ''
  };
  function skeletons(n, cls) { var out = ''; for (var i = 0; i < n; i++) out += '<div class="' + cls + ' sld-skel" aria-hidden="true">' + (SKEL[cls] || '') + '</div>'; return out; }
  var venueCache = {};
  function venuesFor(slug) {
    if (venueCache[slug]) return venueCache[slug];
    var q = '/api/venues?neighborhood=' + encodeURIComponent(slug) + '&limit=100&sort=name';
    venueCache[slug] = api(q).then(function (data) {
      var rows = Array.isArray(data.venues) ? data.venues : [];
      var norm = window.SLVenueData && window.SLVenueData.normalize;
      return rows.map(function (v) { try { return norm ? Object.assign(norm(v), { photo_credit: v.photo_credit }) : v; } catch (_) { return null; } }).filter(Boolean);
    }).catch(function (err) { delete venueCache[slug]; throw err; });
    return venueCache[slug];
  }
  var spotHood = 'all', spotSeq = 0;
  function renderHoodChips() {
    var host = $('sldHoodChips'); if (!host) return;
    host.innerHTML = HOODS.map(function (h) {
      return '<button type="button" class="sld-chip" data-spot-hood="' + h[0] + '" aria-pressed="' + (h[0] === spotHood) + '">' + esc(h[1]) + '</button>';
    }).join('');
  }
  function loadSpots() {
    var grid = $('sldSpotGrid'), note = $('sldSpotNote'); if (!grid) return Promise.resolve();
    var seq = ++spotSeq, slugs = spotHood === 'all' ? ALL_MIX : [spotHood];
    grid.innerHTML = skeletons(SPOT_LIMIT, 'sld-spot');
    note.hidden = true;
    return Promise.all(slugs.map(function (s) { return venuesFor(s).catch(function () { return null; }); })).then(function (lists) {
      if (seq !== spotSeq) return;
      var ok = lists.filter(Boolean);
      var picked = pickSpots(ok, SPOT_LIMIT);
      var label = spotHood === 'all' ? 'Boston' : (HOODS.filter(function (h) { return h[0] === spotHood; })[0] || [0, 'Boston'])[1];
      if (!ok.length) {
        grid.innerHTML = '';
        note.innerHTML = 'Spots could not load right now. <button type="button" class="sld-textbtn" data-spot-retry>Try again</button>';
        note.hidden = false; return;
      }
      grid.innerHTML = picked.map(spotCard).join('');
      if (picked.length < SPOT_LIMIT) {
        note.innerHTML = (picked.length ? 'That\u2019s every ' : 'No ') + esc(label) + ' spot with a credited photo so far. <a href="' + (spotHood === 'all' ? '/explore' : '/neighborhoods/' + esc(spotHood)) + '">Browse every ' + esc(label) + ' venue</a>';
        note.hidden = false;
      }
    });
  }

  /* ---------- Events this week ---------- */
  function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function eventCard(e) {
    var parts = String(e.date || '').slice(0, 10).split('-').map(Number);
    var d = new Date(parts[0], parts[1] - 1, parts[2]);
    var mon = d.toLocaleDateString('en-US', { month: 'short' }), day = d.getDate(), wk = d.toLocaleDateString('en-US', { weekday: 'short' });
    var time = '';
    if (/^\d{2}:\d{2}/.test(e.start_time || '')) {
      var h = +e.start_time.slice(0, 2), m = e.start_time.slice(3, 5);
      time = (h % 12 || 12) + (m !== '00' ? ':' + m : '') + (h < 12 ? ' AM' : ' PM');
    }
    var venue = e.venue_slug ? '<a href="/venues/' + encodeURIComponent(e.venue_slug) + '">' + esc(e.venue_name) + '</a>' : esc(e.venue_name || '');
    var tickets = /^https:\/\//.test(e.event_url || '') ? '<a class="sld-event-cta" href="' + esc(e.event_url) + '" target="_blank" rel="noopener sponsored">Tickets <span aria-hidden="true">↗</span><span class="sld-visually-hidden"> (opens the seller\u2019s site)</span></a>' : '';
    var cat = String(e.category || '').replace(/_/g, ' ');
    return '<article class="sld-event"><div class="sld-date" aria-hidden="true"><span>' + esc(mon) + '</span><strong>' + day + '</strong><span>' + esc(wk) + '</span></div>' +
      '<div class="sld-event-body">' + (cat ? '<span class="sld-event-cat">' + esc(cat) + '</span>' : '') +
      '<h3><a href="/events?q=' + encodeURIComponent(String(e.title || '').slice(0, 80)) + '">' + esc(e.title) + '</a></h3>' +
      '<p class="sld-event-meta"><span class="sld-visually-hidden">' + esc(d.toDateString()) + ' </span>' + [time ? esc(time) : '', venue, esc(e.venue_neighborhood || '')].filter(Boolean).join(' · ') + '</p>' + tickets + '</div></article>';
  }
  function loadEvents() {
    var grid = $('sldEventGrid'); if (!grid) return Promise.resolve();
    grid.innerHTML = skeletons(6, 'sld-event');
    return api('/api/events').then(function (data) {
      var today = new Date(), end = new Date(); end.setDate(today.getDate() + 7);
      var from = ymd(today), to = ymd(end), titles = {};
      var rows = (Array.isArray(data.events) ? data.events : []).filter(function (e) {
        var day = String(e.date || '').slice(0, 10);
        if (!e.title || !e.venue_name || day < from || day > to) return false;
        if (e.source_review_status && e.source_review_status !== 'reviewed') return false;
        if (e.rsvp_is_reservation === true) return false;
        var key = String(e.title).toLowerCase() + '|' + e.venue_name; if (titles[key]) return false; titles[key] = true;
        return true;
      }).slice(0, 6);
      grid.innerHTML = rows.length ? rows.map(eventCard).join('') : '<p class="sld-inline-note">No events listed for the next seven days yet. <a href="/events">See upcoming events</a></p>';
    }).catch(function () {
      grid.innerHTML = '<p class="sld-inline-note">Events could not load right now. <a href="/events">Open the events page</a></p>';
    });
  }

  /* ---------- Member reviews ---------- */
  function setStatus(text) { var node = $('sldStatus'); if (node) node.textContent = text || ''; }
  function renderChips() {
    var host = $('sldRoles');
    if (!host) return;
    var current = role();
    host.innerHTML = ROLES.map(function (item) {
      return '<button type="button" class="sld-chip" data-role="' + item[0] + '" aria-pressed="' + (item[0] === current) + '">' + item[1] + '</button>';
    }).join('');
  }
  function card(item) {
    var venue = item.venue || {};
    var author = item.author || {};
    var href = typeof venue.href === 'string' && venue.href.indexOf('/venues/') === 0 ? venue.href : '';
    if (!href || !venue.name) return '';
    var cover = photo(venue.photo_url) || photo((item.photo_urls || [])[0]);
    var media = cover ? '<img class="sld-photo" src="' + esc(cover) + '" alt="" loading="lazy">' : '';
    var badges = (author.badges || []).map(function (badge) { return '<span class="sld-badge">' + esc(badge.charAt(0).toUpperCase() + badge.slice(1)) + '</span>'; }).join('');
    if (!badges && author.explorer) badges = '<span class="sld-badge">Explorer</span>';
    var extra = (item.photo_urls || []).map(photo).filter(Boolean).slice(cover && photo(item.photo_urls[0]) === cover ? 1 : 0, 4)
      .map(function (url) { return '<img src="' + esc(url) + '" alt="" loading="lazy">'; }).join('');
    var comped = item.is_comped ? ' · Comped visit' : '';
    return '<article class="sld-card' + (media ? '' : ' sld-card--text') + '">' + media + '<div><p class="sld-meta">' + esc(author.display_name || author.username || 'SceneLink member') + (author.username ? ' · @' + esc(author.username) : '') + '</p><h3><a href="' + esc(href) + '">' + esc(venue.name) + '</a></h3><p class="sld-meta">' + esc([venue.neighborhood, item.rating ? item.rating + ' / 5' : ''].filter(Boolean).join(' · ')) + esc(comped) + '</p>' + (item.content ? '<p class="sld-note">' + esc(item.content) + '</p>' : '') + (badges ? '<div class="sld-badges">' + badges + '</div>' : '') + (extra ? '<div class="sld-photos">' + extra + '</div>' : '') + '</div></article>';
  }
  var cursor = null;
  function render(data, append) {
    var list = $('sldList');
    var empty = $('sldEmpty');
    var items = Array.isArray(data.items) ? data.items : [];
    cursor = data.next_cursor || null;
    var html = items.map(card).join('');
    if (append) list.insertAdjacentHTML('beforeend', html); else list.innerHTML = html;
    var count = list.children.length;
    var filtered = role() !== 'all' || !!neighborhood();
    empty.hidden = count > 0;
    // No reviews at all yet: hide the reviewer/neighborhood filters instead of offering filters over nothing.
    var filters = document.querySelector('#sldReviews .sld-filters');
    if (filters) filters.hidden = !filtered && count === 0;
    $('sldEmptyTitle').textContent = filtered ? 'No reviews match these filters yet' : 'Be the first to review';
    $('sldEmptyText').textContent = filtered ? 'Try All reviewers or another neighborhood.' : 'Been somewhere good lately? Share a review from any venue page and it shows up here.';
    $('sldMore').hidden = !cursor;
    setStatus(count ? count + (count === 1 ? ' review' : ' reviews') : '');
    // No member reviews yet (and no filter applied): leave the section out instead of showing an empty block.
    var section = $('sldReviews');
    if (section && !append) section.hidden = !filtered && count === 0;
    else if (section) section.hidden = false;
  }
  function query(extra) {
    var search = new URLSearchParams();
    search.set('role', role());
    if (neighborhood()) search.set('neighborhood', neighborhood());
    search.set('limit', '12');
    if (extra) search.set('cursor', extra);
    return '/api/discover?' + search.toString();
  }
  function load(append) {
    setStatus(append ? 'Loading more…' : 'Loading reviews…');
    return api(query(append ? cursor : null)).then(function (data) { render(data, append); }).catch(function (err) {
      if (!append) { $('sldList').innerHTML = ''; $('sldEmpty').hidden = false; if ($('sldReviews')) $('sldReviews').hidden = false; }
      setStatus(err.message);
    });
  }
  function writeUrl() {
    var search = new URLSearchParams();
    if (role() !== 'all') search.set('role', role());
    if (neighborhood()) search.set('neighborhood', neighborhood());
    var next = location.pathname + (search.toString() ? '?' + search.toString() : '');
    history.replaceState(null, '', next);
  }
  function loadNeighborhoods() {
    var select = $('sldNeighborhood');
    if (!select) return;
    api('/api/neighborhoods').then(function (data) {
      var rows = (Array.isArray(data.neighborhoods) ? data.neighborhoods : []).filter(function (row) { return row && (!row.city || row.city === 'Boston'); });
      select.innerHTML = '<option value="">All neighborhoods</option>' + rows.map(function (row) {
        if (!row || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.slug || '')) return '';
        return '<option value="' + esc(row.slug) + '">' + esc(row.name || row.slug) + '</option>';
      }).join('');
      select.value = neighborhood();
    }).catch(function () { setStatus('Neighborhoods could not load. Reviews are unfiltered.'); });
  }
  function explorerHref() { return token() ? '/explore' : '/signup'; }
  function boot() {
    renderChips();
    renderHoodChips();
    var explorer = $('sldExplorer');
    if (explorer) explorer.href = explorerHref();
    loadSpots();
    loadEvents();
    loadNeighborhoods();
    load(false);
    document.addEventListener('click', function (event) {
      var hood = event.target.closest && event.target.closest('[data-spot-hood]');
      if (hood) { spotHood = hood.getAttribute('data-spot-hood'); renderHoodChips(); loadSpots(); return; }
      if (event.target.closest && event.target.closest('[data-spot-retry]')) { loadSpots(); return; }
      var chip = event.target.closest && event.target.closest('[data-role]');
      if (chip && $('sldRoles') && $('sldRoles').contains(chip)) {
        var next = new URL(location.href);
        if (chip.getAttribute('data-role') === 'all') next.searchParams.delete('role');
        else next.searchParams.set('role', chip.getAttribute('data-role'));
        next.searchParams.delete('cursor');
        history.replaceState(null, '', next.pathname + next.search);
        renderChips();
        load(false);
        return;
      }
      if (event.target.id === 'sldMore') load(true);
      if (event.target.id === 'sldApply') {
        if (!token()) { location.href = '/login?next=' + encodeURIComponent('/discover'); return; }
        $('sldApplyDialog').showModal();
      }
    });
    $('sldNeighborhood').addEventListener('change', function () {
      var next = new URL(location.href);
      if (this.value) next.searchParams.set('neighborhood', this.value); else next.searchParams.delete('neighborhood');
      history.replaceState(null, '', next.pathname + next.search);
      load(false);
    });
    $('sldApplyForm').addEventListener('submit', function (event) {
      event.preventDefault();
      var status = $('sldApplyStatus');
      status.textContent = 'Sending application…';
      api('/api/badge-applications', { method: 'POST', body: { badge: $('sldApplyBadge').value, statement: $('sldApplyStatement').value } })
        .then(function (data) {
          status.textContent = data.already_applied ? 'You already have an application in review.' : 'Application received. A badge is granted only by an admin.';
          $('sldApplyStatement').value = '';
        })
        .catch(function (err) { status.textContent = err.message; });
    });
    window.addEventListener('sl-auth-changed', function () { if ($('sldExplorer')) $('sldExplorer').href = explorerHref(); });
    writeUrl();
  }
  window.SLDiscover = { pickSpots: pickSpots, isCityOfBoston: isCityOfBoston };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
