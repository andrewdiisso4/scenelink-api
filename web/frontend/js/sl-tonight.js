/* SceneLink Tonight: events happening tonight in Boston, from real GET endpoints only.
   Data: /api/events?date=<today ET> and /api/venues?open_now=1&sort=curated (via SLVenueData.list).
   No counts, hours, prices or photos are invented: a field shows only when the API has it. */
(function () {
  'use strict';
  var TZ = 'America/New_York';
  var root = document.getElementById('sltApp');
  if (!root || root.__slt) return;
  root.__slt = true;
  var $ = function (id) { return document.getElementById(id); };
  var PAGE = 12;
  var state = { shown: PAGE, venues: [], events: [], type: 'all', vibe: '', hood: '', mapOpen: false, map: null, pins: null, loaded: false };
  var DAY = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function nowParts() {
    var d = new Date(), o = {};
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
        .formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    } catch (e) { o = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] }; }
    var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(o.weekday).slice(0, 3));
    return { date: o.year + '-' + String(o.month).padStart(2, '0') + '-' + String(o.day).padStart(2, '0'), minutes: (+o.hour % 24) * 60 + (+o.minute), wd: wd < 0 ? d.getDay() : wd };
  }
  function clock(mins) {
    mins = ((mins % 1440) + 1440) % 1440;
    var h = Math.floor(mins / 60), m = mins % 60;
    if (h === 0 && m === 0) return 'midnight';
    if (h === 12 && m === 0) return 'noon';
    return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function toMin(t) { var m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  // Today's hours from an OSM-style hours_display ("Mo-Fr 11:00-01:00; Sa-Su 10:00-02:00", "24/7").
  // Returns null when the text can't be read for today, so nothing is guessed.
  function todayHours(raw, wd) {
    var text = String(raw || '').trim();
    if (!text) return null;
    if (/^24\/7$/.test(text)) return { label: 'Open 24 hours', late: true };
    var rules = text.split(/;\s*/), found = null;
    for (var i = 0; i < rules.length; i++) {
      var m = /^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+(.+)$/.exec(rules[i].trim());
      if (!m) return null;
      var days = [], ok = true;
      m[1].split(',').forEach(function (part) {
        var r = part.split('-'), a = DAY.indexOf(r[0]), b = r[1] ? DAY.indexOf(r[1]) : a;
        if (a < 0 || b < 0) { ok = false; return; }
        for (var k = a; ; k = (k + 1) % 7) { days.push(k); if (k === b) break; }
      });
      if (!ok) return null;
      if (days.indexOf(wd) >= 0) found = m[2];
    }
    if (!found) return null;
    if (/^(off|closed)$/i.test(found)) return null;
    var spans = found.split(/\s*,\s*/), last = null;
    for (var j = 0; j < spans.length; j++) {
      var t = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})\+?$/.exec(spans[j]);
      if (!t) return null;
      last = { open: toMin(t[1]), close: toMin(t[2]) };
    }
    if (!last) return null;
    var closesAfterMidnight = last.close <= last.open || last.close >= 1440;
    return { label: 'Until ' + clock(last.close), late: closesAfterMidnight || last.close >= 23 * 60 };
  }
  function typeOf(v) {
    var raw = (String(v.type || '') + ' ' + String(v.category || '')).toLowerCase();
    if (/night|club|lounge/.test(raw)) return 'nightlife';
    if (/bar|pub|brewery|tavern|wine|cocktail/.test(raw)) return 'bars';
    if (/cafe|café|coffee|bakery|tea/.test(raw)) return 'cafes';
    return 'food';
  }
  var TYPE_LABEL = { food: 'Restaurants', bars: 'Bars', cafes: 'Cafés', nightlife: 'Nightlife', events: 'Events' };
  var TYPE_ICON = { food: 'fa-utensils', bars: 'fa-martini-glass', cafes: 'fa-mug-hot', nightlife: 'fa-moon', events: 'fa-ticket' };
  function hoodOf(x) { return String(x.neighborhood || x.venue_neighborhood || '').trim(); }
  function photoOf(v) {
    var D = window.SLVenueData || {};
    var lp = null;
    try { lp = D.licensedPhoto ? D.licensedPhoto(v) : null; } catch (e) { lp = null; }
    if (lp && lp.url) return { url: lp.url, credit: D.photoCreditHtml ? D.photoCreditHtml(lp) : '' };
    var credited = v.photo_credit && typeof v.photo_credit === 'object' ? v.photo_credit.url : '';
    if (credited && /^https:\/\//.test(credited) && !/placeholder-|unsplash|pexels|stock/i.test(credited)) return { url: credited, credit: '' };
    if (v.has_real_photo && v.thumbnail_url && !/placeholder-/.test(v.thumbnail_url)) return { url: v.thumbnail_url, credit: '' };
    return null;
  }
  function tier(v) { try { return window.SLDefaultOrder ? window.SLDefaultOrder.photoTier(v) : (photoOf(v) ? 0 : 5); } catch (e) { return 5; } }
  function initials(name) { return String(name || '').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('') || 'SL'; }

  // ---------- filters ----------
  function vibesFor(x) {
    var out = [];
    if (x.kind === 'event') {
      var c = String(x.category || '').toLowerCase();
      if (/music|concert/.test(c)) out.push('live-music');
      if (/sport/.test(c)) out.push('sports');
      if (/theat|art|comedy|film/.test(c)) out.push('arts');
      var st = toMin(x.start_time); if (st != null && st >= 21 * 60) out.push('late');
      return out;
    }
    if (x._hours && x._hours.late) out.push('late');
    var tags = Array.isArray(x.tags) ? x.tags.join(' ').toLowerCase() : '';
    if (/quick_bite|quick bite/.test(tags)) out.push('quick-bite');
    if (/live_music|live music/.test(tags)) out.push('live-music');
    return out;
  }
  var VIBES = [['late', 'Late night'], ['live-music', 'Live music'], ['sports', 'Sports'], ['arts', 'Arts & shows'], ['quick-bite', 'Quick bite']];
  function matches(x) {
    if (state.hood && hoodOf(x) !== state.hood) return false;
    if (state.vibe && vibesFor(x).indexOf(state.vibe) < 0) return false;
    if (state.type === 'all') return true;
    if (state.type === 'events') return x.kind === 'event';
    return x.kind !== 'event' && typeOf(x) === state.type;
  }
  function chip(group, value, label, on, count, disabled) {
    return '<button type="button" class="slt-chip' + (on ? ' is-on' : '') + '" data-slt-' + group + '="' + esc(value) + '" aria-pressed="' + on + '"' + (disabled ? ' disabled aria-disabled="true" title="Nothing tonight matches this yet"' : '') + '>' + esc(label) + (count != null ? '<span class="slt-chip-n">' + count + '</span>' : '') + '</button>';
  }
  function renderChips() {
    var all = state.venues.concat(state.events);
    // Fixed chip sets keep the filter bar the same size before and after data loads; empty options are disabled, not hidden.
    var has = function (t) { return all.some(function (x) { return t === 'events' ? x.kind === 'event' : x.kind !== 'event' && typeOf(x) === t; }); };
    $('sltTypeChips').innerHTML = ['all', 'events', 'food', 'bars', 'cafes', 'nightlife'].map(function (t) {
      return chip('type', t, t === 'all' ? 'Everything' : TYPE_LABEL[t], state.type === t, null, t !== 'all' && state.loaded && !has(t));
    }).join('');
    $('sltVibeChips').innerHTML = VIBES.map(function (v) {
      var any = all.some(function (x) { return vibesFor(x).indexOf(v[0]) >= 0; });
      return chip('vibe', v[0], v[1], state.vibe === v[0], null, state.loaded && !any);
    }).join('');
    var counts = {};
    all.forEach(function (x) { var h = hoodOf(x); if (h && !/^boston$/i.test(h)) counts[h] = (counts[h] || 0) + 1; });
    var hoods = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); }).slice(0, 10);
    $('sltHoodChips').innerHTML = chip('hood', '', 'All areas', !state.hood) + hoods.map(function (h) { return chip('hood', h, h, state.hood === h, counts[h]); }).join('');
  }

  // ---------- cards ----------
  function venueCard(v) {
    var p = photoOf(v), t = typeOf(v), hood = hoodOf(v);
    var href = v.slug ? '/venues/' + encodeURIComponent(v.slug) : '/explore?venue=' + encodeURIComponent(v.id);
    var meta = [esc(v.category || TYPE_LABEL[t].replace(/s$/, '')), hood ? esc(hood) : ''].filter(Boolean).join(' · ');
    var facts = [];
    if (v._hours) facts.push('<span class="slt-fact"><i class="fa-regular fa-clock" aria-hidden="true"></i>' + esc(v._hours.label) + '</span>');
    if (v.price_label) facts.push('<span class="slt-fact">' + esc(v.price_label) + '</span>');
    var media = p
      ? '<img src="' + esc(p.url) + '" alt="" loading="lazy" decoding="async" width="600" height="400" onerror="this.closest(\'.slt-media\').classList.add(\'is-tile\');this.remove()">'
      : '';
    return '<article class="slt-card" data-sl-venue-id="' + esc(v.id) + '" data-sl-venue-name="' + esc(v.name) + '" data-sl-venue-slug="' + esc(v.slug || '') + '">' +
      '<a class="slt-media' + (p ? '' : ' is-tile') + '" href="' + esc(href) + '" tabindex="-1" aria-hidden="true">' + media +
        '<span class="slt-tile" aria-hidden="true"><i class="fa-solid ' + TYPE_ICON[t] + '"></i><b>' + esc(initials(v.name)) + '</b></span>' +
        (v.open_now_status === 'open' ? '<span class="slt-badge slt-badge--open">Open now</span>' : '') + '</a>' +
      '<div class="slt-body"><h3 class="slt-name"><a href="' + esc(href) + '">' + esc(v.name) + '</a></h3>' +
        '<p class="slt-meta">' + meta + '</p>' + (facts.length ? '<p class="slt-facts">' + facts.join('') + '</p>' : '') +
        (p && p.credit ? '<p class="slt-credit">' + p.credit + '</p>' : '') +
        '<div class="slt-actions">' +
          (window.SLVenueActions && window.SLVenueActions.bar ? window.SLVenueActions.bar(v) : '<button type="button" class="slt-icon-btn" data-sl-action="save" data-sl-venue-id="' + esc(v.id) + '" aria-pressed="false" aria-label="Save ' + esc(v.name) + '"><i class="fa-regular fa-heart" aria-hidden="true"></i></button><button type="button" class="slt-btn" data-sl-action="plan" data-sl-venue-id="' + esc(v.id) + '"><i class="fa-solid fa-plus" aria-hidden="true"></i>Add to plan</button>') +
          '' +
        '</div></div></article>';
  }
  function eventPhoto(e) {
    var photo = (e && (e.hero_photo || e.provider_photo || e.venue_photo)) || null;
    var url = photo && photo.url ? String(photo.url) : '';
    if (!url || /placeholder-|stock|unsplash|pexels/i.test(url)) return '';
    if (url.charAt(0) === '/' || /^https:\/\//.test(url)) return url;
    return '';
  }
  function eventCard(e) {
    var st = toMin(e.start_time), cat = String(e.category || '').replace(/^\w/, function (c) { return c.toUpperCase(); });
    var where = [e.venue_name, hoodOf(e) && !/^boston$/i.test(hoodOf(e)) ? hoodOf(e) : ''].filter(Boolean).map(esc).join(' · ');
    var tickets = e.booking && e.booking.status === 'external_link' && e.booking.url ? e.booking.url : e.event_url;
    var safeT = /^https:\/\//.test(String(tickets || '')) ? tickets : '';
    var photo = eventPhoto(e);
    var when = photo
      ? '<div class="slt-when slt-when--photo"><img src="' + esc(photo) + '" alt="" loading="lazy" decoding="async" width="148" height="148" onerror="this.remove();this.parentNode.classList.remove(\'slt-when--photo\')"><span class="slt-when-time">' + (st != null ? esc(clock(st).replace(' ', '\u00a0')) : 'Today') + '</span>' + (cat ? '<span class="slt-when-cat">' + esc(cat) + '</span>' : '') + '</div>'
      : '<div class="slt-when"><span class="slt-when-time">' + (st != null ? esc(clock(st).replace(' ', '\u00a0')) : 'Today') + '</span>' + (cat ? '<span class="slt-when-cat">' + esc(cat) + '</span>' : '') + '</div>';
    return '<article class="slt-event">' +
      when +
      '<div class="slt-event-body"><h3 class="slt-name">' + esc(e.title) + '</h3>' + (where ? '<p class="slt-meta"><i class="fa-solid fa-location-dot" aria-hidden="true"></i>' + where + '</p>' : '') +
      '<div class="slt-actions">' +
        (safeT ? '<a class="slt-btn slt-btn--gold" href="' + esc(safeT) + '" target="_blank" rel="noopener noreferrer sponsored">Tickets<span class="slt-sr"> for ' + esc(e.title) + ' (opens the seller’s site)</span><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '') +
        (e.venue_id && window.SLVenueActions && window.SLVenueActions.bar ? window.SLVenueActions.bar({ id: e.venue_id, name: e.venue_name || e.title, slug: e.venue_slug, lat: e.lat || e.venue_lat, lng: e.lng || e.venue_lng, event_id: e.id, event_url: safeT, reservation_url: e.reservation_url }) : (e.venue_id ? '<button type="button" class="slt-btn" data-sl-action="plan" data-sl-venue-id="' + esc(e.venue_id) + '" data-sl-event-id="' + esc(e.id) + '"><i class="fa-solid fa-plus" aria-hidden="true"></i>Plan with friends</button>' : '')) +
      '</div>' +
      '<div class="slt-rsvp" role="group" aria-label="Your SceneLink RSVP">' +
        '<button type="button" data-tonight-rsvp="going" data-event="' + esc(e.id) + '">Going</button>' +
        '<button type="button" data-tonight-rsvp="interested" data-event="' + esc(e.id) + '">Interested</button>' +
        '<button type="button" data-tonight-rsvp="not_going" data-event="' + esc(e.id) + '">Not going</button>' +
      '</div></div></article>';
  }
  function emptyHtml(icon, title, text, action) {
    return '<div class="slt-empty"><span class="slt-empty-ico" aria-hidden="true"><i class="fa-solid ' + icon + '"></i></span><div><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p></div>' + (action || '') + '</div>';
  }
  var CLEAR = '<button type="button" class="slt-btn" data-slt-clear>Clear filters</button>';
  function filtered() {
    return {
      venues: state.venues.filter(matches),
      events: state.events.filter(matches)
    };
  }
  function render() {
    renderChips();
    var f = filtered(), any = state.type !== 'all' || state.vibe || state.hood;
    var showEvents = state.type === 'all' || state.type === 'events';
    var showVenues = state.type !== 'events';
    $('sltEventsSection').hidden = !showEvents;
    $('sltVenuesSection').hidden = !showVenues;
    $('sltEventGrid').innerHTML = f.events.length ? f.events.map(eventCard).join('') :
      emptyHtml('fa-ticket', any ? 'No events match these filters' : 'No more events listed for tonight', any ? 'Try another area or vibe.' : 'Reviewed listings for later this week are on the Events page.', any ? CLEAR : '<a class="slt-btn" href="/events">Browse events</a>');
    $('sltEventCount').textContent = f.events.length ? f.events.length + (f.events.length === 1 ? ' event' : ' events') : '';
    var more = $('sltMore');
    if (more) { var left = f.venues.length - state.shown; more.hidden = left <= 0; more.querySelector('button').textContent = 'Show ' + Math.min(PAGE, Math.max(left, 0)) + ' more places'; }
    var topHost = $('sltTopPick'), topSection = $('sltTopPickSection');
    var top = f.venues.find(function (v) { return !!photoOf(v); });
    if (topHost && topSection) {
      topSection.hidden = !top;
      topHost.innerHTML = top ? venueCard(top).replace('class="slt-card"', 'class="slt-card slt-card--top"') : '';
    }
    $('sltVenueGrid').innerHTML = f.venues.length ? f.venues.slice(0, state.shown).map(venueCard).join('') :
      emptyHtml('fa-store', any ? 'No open places match these filters' : 'Nothing confirmed open right now', any ? 'Try another area or vibe.' : 'Only places with published hours show as open. Explore has the full directory.', any ? CLEAR : '<a class="slt-btn" href="/explore">Explore Boston</a>');
    $('sltVenueCount').textContent = f.venues.length ? f.venues.length + (f.venues.length === 1 ? ' place' : ' places') : '';
    if (state.mapOpen) drawPins();
  }
  function summary() {
    var hoods = {};
    state.venues.concat(state.events).forEach(function (x) { var h = hoodOf(x); if (h) hoods[h] = 1; });
    var ev = state.events.length, vn = state.venues.length, hn = Object.keys(hoods).length;
    $('sltStatEvents').textContent = ev;
    $('sltStatOpen').textContent = vn;
    $('sltStatHoods').textContent = hn;
    $('sltStats').classList.remove('is-loading');
    $('sltSummary').textContent = (ev || vn)
      ? [ev ? ev + (ev === 1 ? ' event' : ' events') + ' still to come' : '', vn ? vn + (vn === 1 ? ' place' : ' places') + ' open right now' : ''].filter(Boolean).join(' and ') + (hn ? ' across ' + hn + (hn === 1 ? ' neighborhood.' : ' neighborhoods.') : '.')
      : 'Quiet right now. Browse the directory or plan ahead for later this week.';
  }

  // ---------- map ----------
  function points() {
    var f = filtered(), out = [];
    f.venues.forEach(function (v) { if (v.lat != null && v.lng != null) out.push({ kind: 'venue', item: v, lat: +v.lat, lng: +v.lng }); });
    f.events.forEach(function (e) { var lat = parseFloat(e.lat != null ? e.lat : e.venue_lat), lng = parseFloat(e.lng != null ? e.lng : e.venue_lng); if (isFinite(lat) && isFinite(lng)) out.push({ kind: 'event', item: e, lat: lat, lng: lng }); });
    return out;
  }
  function drawPins() {
    var L = window.L, C = window.SLMapCore, map = state.map;
    if (!L || !map) return;
    state.pins.clearLayers();
    var pts = points(), bounds = [];
    pts.forEach(function (p) {
      var x = p.item, isEv = p.kind === 'event';
      var icon = C ? C.pin(L, { category: isEv ? 'event' : C.categoryOf(x), item: x }) : undefined;
      var m = L.marker([p.lat, p.lng], icon ? { icon: icon, title: isEv ? x.title : x.name, keyboard: true } : { title: isEv ? x.title : x.name });
      var href = isEv ? (x.event_url || '/events') : (x.slug ? '/venues/' + encodeURIComponent(x.slug) : '/explore');
      var html = C ? C.previewCard({ name: isEv ? x.title : x.name, kicker: isEv ? (toMin(x.start_time) != null ? 'Tonight · ' + clock(toMin(x.start_time)) : 'Tonight') : (x.open_now_status === 'open' ? 'Open now' : ''), meta: isEv ? (x.venue_name || '') : [x.category, hoodOf(x)].filter(Boolean).join(' · '), href: href, cta: isEv ? 'Tickets' : 'View venue' }) : esc(isEv ? x.title : x.name);
      m.bindPopup(html, { closeButton: true });
      if (C && C.previewOnHover) C.previewOnHover(m);
      m.addTo(state.pins); bounds.push([p.lat, p.lng]);
    });
    $('sltMapNote').textContent = pts.length ? pts.length + ' on the map' : 'Nothing to pin for these filters.';
    if (bounds.length) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15, animate: false });
    else map.setView([42.3555, -71.0605], 13);
  }
  function openMap(open) {
    state.mapOpen = open;
    var btn = $('sltMapToggle'), panel = $('sltMap');
    btn.setAttribute('aria-expanded', String(open));
    btn.querySelector('span').textContent = open ? 'Hide map' : 'Show map';
    panel.hidden = !open;
    if (!open) return;
    if (state.map) { setTimeout(function () { state.map.invalidateSize(); drawPins(); }, 30); return; }
    var api = window.SLLeaflet;
    if (!api || typeof api.load !== 'function') { $('sltMapNote').textContent = 'The map could not load. Open the full map instead.'; return; }
    api.load().then(function (L) {
      var map = L.map($('sltMapCanvas'), { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
      if (window.SLMapCore) window.SLMapCore.decorate(L, map, { label: 'Tonight in Boston map' });
      else L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors' }).addTo(map);
      state.map = map; state.pins = (L.layerGroup ? L.layerGroup() : L.featureGroup()).addTo(map);
      drawPins();
      setTimeout(function () { map.invalidateSize(); }, 60);
    }).catch(function () { $('sltMapNote').textContent = 'The map could not load. Open the full map instead.'; });
  }

  // ---------- data ----------
  function getJson(url) {
    return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function loadEvents(now) {
    return getJson('/api/events?date=' + now.date + '&limit=100&group=slots').then(function (d) {
      return (Array.isArray(d && d.events) ? d.events : []).filter(function (e) {
        if (!e || !e.title || String(e.date || '').slice(0, 10) !== now.date) return false;
        var st = toMin(e.start_time);
        return st == null || st + 180 >= now.minutes; // hide what ended hours ago
      }).map(function (e) { e.kind = 'event'; return e; }).sort(function (a, b) { return (toMin(a.start_time) || 0) - (toMin(b.start_time) || 0); });
    });
  }
  function loadVenues(now) {
    var D = window.SLVenueData;
    var req = D && D.list ? D.list({ open_now: 1, sort: 'curated', limit: 100, view: 'detail' }) : getJson('/api/venues?open_now=1&sort=curated&limit=100&view=detail');
    return req.then(function (d) {
      var list = Array.isArray(d && d.venues) ? d.venues : [];
      list.forEach(function (v) { v.kind = 'venue'; v._hours = todayHours(v.hours_display, now.wd); });
      // Credited photos first, then street-level, then other photos, then the branded tile; never Google ahead of credited.
      return list.map(function (v, i) { return { v: v, i: i, t: tier(v) }; }).sort(function (a, b) { return a.t - b.t || a.i - b.i; }).map(function (x) { return x.v; });
    });
  }
  function load() {
    var now = nowParts();
    var label = '';
    try { label = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()); } catch (e) { label = ''; }
    if (label) $('sltDate').textContent = label;
    root.setAttribute('aria-busy', 'true');
    $('sltError').hidden = true;
    return Promise.allSettled([loadEvents(now), loadVenues(now)]).then(function (res) {
      root.removeAttribute('aria-busy');
      state.events = res[0].status === 'fulfilled' ? res[0].value : [];
      state.venues = res[1].status === 'fulfilled' ? res[1].value : [];
      if (res[0].status === 'rejected' && res[1].status === 'rejected') {
        $('sltError').hidden = false;
        $('sltSummary').textContent = 'We couldn’t load tonight’s listings.';
        $('sltEventGrid').innerHTML = ''; $('sltVenueGrid').innerHTML = '';
        $('sltStats').classList.add('is-loading');
        return;
      }
      state.loaded = true;
      summary();
      render();
    });
  }

  // ---------- events ----------
  root.addEventListener('click', function (ev) {
    var rsvp = ev.target.closest('[data-tonight-rsvp]');
    if (rsvp) {
      ev.preventDefault();
      ev.stopPropagation();
      var C = window.SLConnected;
      if (!C || !C.token || !C.token()) { if (window.SLAuthUI) window.SLAuthUI.open('login'); return; }
      rsvp.disabled = true;
      C.request('/events/' + encodeURIComponent(rsvp.getAttribute('data-event')) + '/rsvp', { method: 'PUT', body: { status: rsvp.getAttribute('data-tonight-rsvp'), audience: 'private' } })
        .then(function () { rsvp.parentNode.querySelectorAll('button').forEach(function (el) { el.setAttribute('aria-pressed', String(el === rsvp)); }); })
        .catch(function (err) { rsvp.title = (err && err.message) || 'Could not save that RSVP.'; })
        .then(function () { rsvp.disabled = false; });
      return;
    }
    var b = ev.target.closest('[data-slt-type],[data-slt-vibe],[data-slt-hood],[data-slt-clear],[data-slt-more],#sltMapToggle,#sltRetry');
    if (!b) return;
    if (b.id === 'sltMapToggle') { openMap(!state.mapOpen); return; }
    if (b.id === 'sltRetry') { load(); return; }
    if (b.hasAttribute('data-slt-more')) { state.shown += PAGE; render(); return; }
    state.shown = PAGE;
    if (b.hasAttribute('data-slt-clear')) { state.type = 'all'; state.vibe = ''; state.hood = ''; }
    else if (b.hasAttribute('data-slt-type')) state.type = b.getAttribute('data-slt-type');
    else if (b.hasAttribute('data-slt-vibe')) { var v = b.getAttribute('data-slt-vibe'); state.vibe = state.vibe === v ? '' : v; }
    else if (b.hasAttribute('data-slt-hood')) state.hood = b.getAttribute('data-slt-hood');
    render();
  });
  renderChips();
  window.SLTonight = { load: load, todayHours: todayHours, state: state, _render: render };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load, { once: true }); else load();
})();
