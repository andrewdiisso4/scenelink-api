/* Reviewed events, an accessible date browser and persisted first-party RSVP.
   A SceneLink RSVP never creates a ticket, reservation or attendance guarantee. */
(function () {
  'use strict';
  const C = window.SLConnected;
  if (!C) return;
  const E = C.esc, enc = encodeURIComponent;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const statuses = {going: 'Going', interested: 'Interested', not_going: 'Not going'};
  async function update(event, status, audience) {
    if (!Object.prototype.hasOwnProperty.call(statuses, status) || !['private', 'public'].includes(audience)) throw new Error('Choose a valid RSVP and audience.');
    const session = C.token();
    return C.once('event-rsvp:' + event.id, async () => {
      if (session !== C.token()) throw C.error('Your account changed. Please try again.', 401);
      const d = await C.request('/events/' + enc(event.id) + '/rsvp', {method: 'PUT', body: {status, audience, revision: event.my_rsvp_revision || 0}});
      if (!d.rsvp || d.my_rsvp !== status || d.rsvp_is_reservation !== false) throw new Error('RSVP confirmation was incomplete. Refresh before retrying.');
      return d;
    });
  }
  async function remove(id) {
    const session = C.token();
    return C.once('event-rsvp:' + id, async () => {
      if (session !== C.token()) throw C.error('Your account changed. Please try again.', 401);
      const d = await C.request('/events/' + enc(id) + '/rsvp', {method: 'DELETE'});
      if (d.my_rsvp !== null || d.rsvp_is_reservation !== false) throw new Error('Removal was not confirmed. Refresh before retrying.');
      return d;
    });
  }
  window.SLEventRSVP = {update, remove};
  const host = document.getElementById('slConnectedEvents');
  if (!host) return;

  const bostonCalendar = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'});
  const longDate = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'});
  const shortMonth = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC', month: 'short'});
  const monthLabel = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC', month: 'long', year: 'numeric'});
  const categories = [['', 'All categories'], ['music', 'Live music'], ['nightlife', 'Nightlife'], ['comedy', 'Comedy'], ['Food & Drink', 'Food & drink'], ['Arts & Culture', 'Arts & culture'], ['sports', 'Sports'], ['brunch', 'Brunch'], ['Date Night', 'Date night'], ['themed', 'Themed nights']];
  function today() {
    const fields = Object.fromEntries(bostonCalendar.formatToParts(new Date()).map(x => [x.type, x.value]));
    return fields.year + '-' + fields.month + '-' + fields.day;
  }
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1) return '';
    const parsed = new Date(value + 'T12:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : '';
  }
  function dayDate(value) { return new Date(value + 'T12:00:00Z'); }
  function dateLabel(value) { return validDate(value) ? longDate.format(dayDate(value)) : 'Date unavailable'; }
  function dayShift(value, days) {
    const d = dayDate(value); d.setUTCDate(d.getUTCDate() + days);
    return d.getUTCFullYear() >= 1 && d.getUTCFullYear() <= 9999 ? d.toISOString().slice(0, 10) : value;
  }
  function monthShift(value, months) {
    const d = dayDate(value), originalDay = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
    if (d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999) return value;
    const last = new Date(d.getTime()); last.setUTCMonth(last.getUTCMonth() + 1); last.setUTCDate(0);
    d.setUTCDate(Math.min(originalDay, last.getUTCDate()));
    return d.toISOString().slice(0, 10);
  }
  function timeLabel(value) {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return '';
    const [hours, minutes] = value.split(':').map(Number);
    return (hours % 12 || 12) + ':' + String(minutes).padStart(2, '0') + (hours >= 12 ? ' PM' : ' AM');
  }
  const reviewed = ev => ev && ev.source_review_status === 'reviewed' && ev.rsvp_is_reservation === false;
  const rsvpOpen = ev => !!validDate(ev.date) && ev.date >= today();
  let direct = false, directID = null, query = '', date = '', category = '', visibleMonth = '', focusDate = '';
  let events = [], generation = 0, offset = 0, hasMore = false, busy = new Set(), mineSerial = 0, mineVisible = false;
  const routeKeys = ['event', 'q', 'date', 'category', 'month'];
  let appliedRoute = '';
  function routeSignature(route = new URL(location.href)) {
    return JSON.stringify(routeKeys.map(key => route.searchParams.getAll(key)));
  }
  function readRoute() {
    const route = new URL(location.href), ids = route.searchParams.getAll('event');
    appliedRoute = routeSignature(route);
    direct = ids.length > 0;
    directID = ids.length === 1 && uuid.test(ids[0]) ? ids[0].toLowerCase() : null;
    query = (route.searchParams.get('q') || '').slice(0, 160).trim();
    date = validDate(route.searchParams.get('date'));
    category = (route.searchParams.get('category') || '').slice(0, 100).trim();
    if (category === 'all') category = '';
    const month = route.searchParams.get('month') || '';
    visibleMonth = validDate(month + '-01') ? month + '-01' : (date || today()).slice(0, 7) + '-01';
    focusDate = (date || today()).slice(0, 7) === visibleMonth.slice(0, 7) ? (date || today()) : visibleMonth;
  }
  function syncURL(replace = false) {
    const route = new URL(location.href);
    routeKeys.forEach(key => route.searchParams.delete(key));
    if (query) route.searchParams.set('q', query);
    if (date) route.searchParams.set('date', date);
    if (category) route.searchParams.set('category', category);
    if (visibleMonth.slice(0, 7) !== (date || today()).slice(0, 7)) route.searchParams.set('month', visibleMonth.slice(0, 7));
    try {
      const next = route.pathname + route.search + route.hash;
      if (next !== location.pathname + location.search + location.hash) history[replace ? 'replaceState' : 'pushState'](null, '', next);
    } catch (_) { /* Browsing remains available when history is restricted. */ }
    appliedRoute = routeSignature();
  }
  function status(text) { document.getElementById('slEventStatus').textContent = text; }
  function syncControls(writeFields = true) {
    if (writeFields) {
      document.getElementById('slEventQuery').value = query;
      document.getElementById('slEventDate').value = date;
      const select = document.getElementById('slEventCategory');
      select.innerHTML = categories.map(([value, label]) => '<option value="' + E(value) + '">' + label + '</option>').join('');
      if (category && !categories.some(([value]) => value === category)) select.insertAdjacentHTML('beforeend', '<option value="' + E(category) + '">' + E(category) + '</option>');
      select.value = category;
    }
    document.querySelectorAll('[data-event-date]').forEach(button => {
      if (button.hasAttribute('data-date-today')) button.dataset.eventDate = today();
      if (button.hasAttribute('data-date-tomorrow')) button.dataset.eventDate = dayShift(today(), 1);
      button.setAttribute('aria-pressed', String(button.dataset.eventDate === date && !direct));
    });
    document.getElementById('slAgendaHeading').textContent = direct ? 'Selected event' : date ? dateLabel(date) : 'Upcoming events';
    const categoryLabel = categories.find(([value]) => value === category)?.[1] || category;
    document.getElementById('slEventFilterSummary').textContent = [category ? categoryLabel : 'All categories', date ? dateLabel(date) : 'Today onward', query ? '“' + query + '”' : ''].filter(Boolean).join(' · ');
  }
  function renderCalendar(restoreFocus = false, preserveActiveDay = true) {
    const activeDay = document.activeElement?.dataset?.calendarDate;
    // Passive readback preserves the day being explored. Explicit navigation
    // has already chosen focusDate and must not be overwritten by the old DOM.
    if (preserveActiveDay && activeDay && activeDay.slice(0, 7) === visibleMonth.slice(0, 7)) focusDate = activeDay;
    const month = dayDate(visibleMonth), start = dayShift(visibleMonth, -month.getUTCDay()), counts = new Map(), currentDay = today();
    events.forEach(ev => { if (validDate(ev.date)) counts.set(ev.date, (counts.get(ev.date) || 0) + 1); });
    document.getElementById('slCalendarMonth').textContent = monthLabel.format(month);
    const last = dayDate(visibleMonth); last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const cells = Math.ceil((month.getUTCDay() + last.getUTCDate()) / 7) * 7;
    let html = '';
    for (let i = 0; i < cells; i++) {
      if (i % 7 === 0) html += '<tr role="row">';
      const value = dayShift(start, i), d = dayDate(value), thisMonth = value.slice(0, 7) === visibleMonth.slice(0, 7), count = counts.get(value) || 0;
      html += '<td role="gridcell" aria-selected="' + (date === value && !direct) + '"><button type="button" class="sl-calendar-day' + (thisMonth ? '' : ' sl-calendar-outside') + '" data-calendar-date="' + value + '" tabindex="' + (focusDate === value ? 0 : -1) + '" aria-label="' + E(dateLabel(value) + (count ? ', ' + count + ' loaded ' + (count === 1 ? 'event' : 'events') : '')) + '" aria-pressed="' + (date === value && !direct) + '"' + (value === currentDay ? ' aria-current="date"' : '') + '><span>' + d.getUTCDate() + '</span>' + (count ? '<span class="sl-calendar-dot" aria-hidden="true"></span>' : '') + '</button></td>';
      if (i % 7 === 6) html += '</tr>';
    }
    document.getElementById('slCalendarDays').innerHTML = html;
    if (restoreFocus || activeDay) document.querySelector('[data-calendar-date="' + focusDate + '"]')?.focus();
  }
  function applyFilters(next = {}) {
    const rawDate = next.date !== undefined ? next.date : document.getElementById('slEventDate').value;
    if (rawDate && !validDate(rawDate)) { status('Choose a valid calendar date.'); return; }
    query = (next.query !== undefined ? next.query : document.getElementById('slEventQuery').value).slice(0, 160).trim();
    category = (next.category !== undefined ? next.category : document.getElementById('slEventCategory').value).slice(0, 100).trim();
    date = rawDate; direct = false; directID = null;
    if (date) { visibleMonth = date.slice(0, 7) + '-01'; focusDate = date; }
    syncURL(); syncControls(); renderCalendar(false, false); load();
  }
  function externalEventPage(ev, source) {
    const b = ev.booking, href = b && C.safeUrl(b.url), eventHref = C.safeUrl(ev.event_url);
    // Only the exact, reviewed source can be offered as an external ticket destination.
    return reviewed(ev) && ev.booking_status === 'not_booked' && b?.status === 'external_link' && b.reservation_confirmed === false && b.requires_external_confirmation === true && href && href === source && href === eventHref ? href : null;
  }
  function card(ev) {
    const source = C.safeUrl(ev.source_url), open = rsvpOpen(ev), external = open ? externalEventPage(ev, source) : null;
    const venueID = typeof ev.venue_id === 'string' && uuid.test(ev.venue_id) ? ev.venue_id : null;
    const rawCount = Number(ev.attending_count);
    const count = ev.attending_count_source === 'public_scenelink_rsvps' && ev.attending_count !== null && ev.attending_count !== '' && Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : null;
    const time = [timeLabel(ev.start_time), timeLabel(ev.end_time)].filter(Boolean).join(' – ');
    const stamp = validDate(ev.date) ? '<time class="sl-event-stamp" datetime="' + E(ev.date) + '"><span>' + shortMonth.format(dayDate(ev.date)) + '</span><strong>' + dayDate(ev.date).getUTCDate() + '</strong></time>' : '';
    return '<article class="sl-panel sl-event-card" data-event="' + E(ev.id) + '"><div class="sl-event-card-heading">' + stamp + '<div>' + (ev.category ? '<span class="sl-label">' + E(ev.category) + '</span>' : '') + '<h3>' + E(ev.title) + '</h3><p class="sl-event-place">' + E([time ? time + ' Eastern' : '', ev.venue_name, ev.venue_neighborhood].filter(Boolean).join(' · ')) + '</p></div></div>' +
      '<p>' + E(ev.description || 'Description not provided') + '</p>' + (ev.price ? '<p class="sl-event-price">Listed price: ' + E(ev.price) + '</p>' : '<p class="sl-muted">Price not provided. Check the event source.</p>') +
      (source ? '<p class="sl-event-source"><a href="' + E(source) + '" target="_blank" rel="noopener noreferrer">Event source (information)</a>' + (ev.source_reviewed_at ? '<span>Reviewed ' + E(String(ev.source_reviewed_at).slice(0, 10)) + '</span>' : '') + '</p>' : '') +
      (count !== null ? '<p class="sl-muted">' + count + ' public SceneLink ' + (count === 1 ? 'RSVP' : 'RSVPs') + ' marked going. Not venue attendance or capacity.</p>' : '') +
      '<details class="sl-event-rsvp"' + (ev.my_rsvp ? ' open' : '') + '><summary>' + (ev.my_rsvp ? 'Your SceneLink RSVP: ' + E(statuses[ev.my_rsvp] || ev.my_rsvp) : 'Save an RSVP') + '</summary><div class="sl-event-rsvp-body"><p>This does not reserve admission, book a table or buy a ticket.</p>' +
      (open ? '<label class="sl-event-audience"><input type="checkbox" data-rsvp-public ' + (ev.my_rsvp_audience === 'public' ? 'checked' : '') + '> Include my going RSVP in the public SceneLink count</label><p class="sl-muted">Private by default. A private profile is never included in the public count.</p><div class="sl-row">' + Object.keys(statuses).map(s => '<button type="button" data-rsvp="' + s + '" aria-pressed="' + (ev.my_rsvp === s) + '" class="sl-secondary">' + statuses[s] + '</button>').join('') : '<p class="sl-muted">This event has passed or its date is unavailable. New RSVPs are closed.</p><div class="sl-row">') +
      (ev.my_rsvp ? '<button type="button" data-remove-rsvp class="sl-secondary">Remove RSVP</button>' : '') + '</div></div></details><div class="sl-event-actions sl-row">' +
      (external ? '<a class="sl-link-button" data-external-event-page href="' + E(external) + '" target="_blank" rel="noopener noreferrer">Open external event / ticket page</a>' : '') +
      (venueID ? '<a class="sl-link-button sl-secondary" data-event-venue="' + E(venueID) + '" href="/explore?venue=' + enc(venueID) + '">Venue details</a><button type="button" class="sl-secondary" data-sl-action="add-to-list" data-sl-venue-id="' + E(venueID) + '">Save venue to a list</button><a class="sl-link-button sl-secondary" href="/plan-with-friends?venue_id=' + enc(venueID) + '">Plan with friends</a>' : '') + '</div>' +
      (external ? '<p class="sl-event-booking-note">Check availability and complete any purchase on the external site. SceneLink does not receive a confirmation.</p>' : '') +
      '<p class="sl-event-booking-note">In-site tickets and reservations are unavailable. No booking request or payment has been submitted.</p></article>';
  }
  function render() {
    const grid = document.getElementById('eventsGrid');
    const groups = new Map();
    events.forEach(ev => { const key = validDate(ev.date) || ''; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(ev); });
    grid.innerHTML = events.length ? [...groups.entries()].map(([day, rows]) => '<section class="sl-event-day-group"><h2 class="sl-event-day-heading">' + E(dateLabel(day)) + '</h2>' + rows.map(card).join('') + '</section>').join('') : '<div class="sl-panel sl-event-empty"><span class="sl-events-eyebrow">Room for a different plan</span><h2>No reviewed events match</h2><p>There are no source-reviewed listings for these filters. Try another date or category, or discover a venue for your own night out.</p><div class="sl-row"><button type="button" class="sl-secondary" data-clear-event-filters>Clear filters</button><a href="/explore" class="sl-link-button sl-secondary">Browse the venue directory</a></div></div>';
    document.getElementById('slEventResultCount').textContent = events.length + ' reviewed ' + (events.length === 1 ? 'event' : 'events') + ' shown' + (hasMore ? ' · more to load' : '');
    const more = document.getElementById('slMoreEvents'); more.hidden = !hasMore; more.disabled = false; more.textContent = 'Load more events';
    // A response updates applied-filter summaries, not unfinished form drafts.
    syncControls(false); renderCalendar();
  }
  function loading(active) {
    document.getElementById('slEventAgenda').setAttribute('aria-busy', String(active));
    document.getElementById('slMoreEvents').disabled = active;
  }
  async function loadDirect() {
    const seq = ++generation, session = C.token(), grid = document.getElementById('eventsGrid');
    events = []; hasMore = false; offset = 0; document.getElementById('slMoreEvents').hidden = true;
    grid.innerHTML = ''; document.getElementById('slEventResultCount').textContent = ''; renderCalendar(); loading(true); status('Loading reviewed event…');
    try {
      if (!directID) throw new Error('Invalid event link');
      const expected = directID, d = await C.request('/events/' + enc(expected));
      if (seq !== generation || session !== C.token() || !direct) return;
      if (!reviewed(d?.event) || d.event.id !== expected) throw new Error('Event not available');
      events = [d.event];
      if (validDate(d.event.date)) { visibleMonth = d.event.date.slice(0, 7) + '-01'; focusDate = d.event.date; }
      render(); status('');
    } catch (_) {
      if (seq !== generation || session !== C.token() || !direct) return;
      status('Event unavailable.');
      grid.innerHTML = '<div class="sl-panel"><h2>Event unavailable</h2><p>This link may be outdated or the event is no longer listed.</p><a href="/events">Browse reviewed events</a></div>';
    } finally { if (seq === generation && session === C.token()) loading(false); }
  }
  async function load(append = false) {
    if (direct) return loadDirect();
    const seq = ++generation, session = C.token();
    loading(true); status('Loading reviewed events…');
    if (!append) { events = []; offset = 0; hasMore = false; document.getElementById('eventsGrid').innerHTML = ''; document.getElementById('slEventResultCount').textContent = ''; document.getElementById('slMoreEvents').hidden = true; renderCalendar(); }
    try {
      const params = new URLSearchParams({limit: 24, offset});
      if (query) params.set('q', query);
      if (date) { params.set('date', date); if (date < today()) params.set('include_past', 'true'); }
      if (category) params.set('category', category);
      const d = await C.request('/events?' + params);
      if (seq !== generation || session !== C.token()) return;
      if (!Array.isArray(d.events)) throw new Error('Invalid events response.');
      const rows = d.events.filter(reviewed), known = new Set(events.map(ev => ev.id));
      events = events.concat(rows.filter(ev => { if (known.has(ev.id)) return false; known.add(ev.id); return true; }));
      offset += d.events.length; hasMore = d.events.length > 0 && d.has_more === true;
      render(); status(rows.length !== d.events.length ? 'Some listings are awaiting source review and are not displayed.' : '');
    } catch (error) {
      if (seq !== generation || session !== C.token()) return;
      status(error.message);
      if (append && events.length) { const more = document.getElementById('slMoreEvents'); more.hidden = false; more.textContent = 'Retry loading more events'; }
      else document.getElementById('eventsGrid').innerHTML = '<div class="sl-panel"><h2>Events unavailable</h2><p>The listings could not be loaded. Your filters are preserved.</p><button type="button" data-retry-events>Retry</button></div>';
    } finally { if (seq === generation && session === C.token()) loading(false); }
  }
  async function mine(openLogin = true) {
    mineVisible = true;
    const seq = ++mineSerial, session = C.token(), panel = document.getElementById('slMyRSVPs');
    document.querySelector('[data-show-rsvps]').setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    if (!session) { panel.innerHTML = '<section class="sl-panel"><div class="sl-row sl-between"><h2>Your saved RSVPs</h2><button type="button" class="sl-secondary" data-hide-rsvps>Close saved RSVPs</button></div><p>Sign in to view your saved RSVPs.</p><button type="button" class="sl-secondary" data-show-rsvps>Sign in</button></section>'; if (openLogin && window.SLAuthUI) window.SLAuthUI.open('login'); return; }
    panel.innerHTML = '<section class="sl-panel" role="status">Loading your saved RSVPs…</section>';
    try {
      const d = await C.request('/events/rsvps/mine?limit=100');
      if (seq !== mineSerial || session !== C.token()) return;
      if (!Array.isArray(d.rsvps)) throw new Error('Saved RSVPs could not be loaded. Please retry.');
      panel.innerHTML = '<section class="sl-panel"><div class="sl-row sl-between"><h2>Your saved RSVPs</h2><button type="button" class="sl-secondary" data-hide-rsvps>Close saved RSVPs</button></div><p>Saved intent only. These are not tickets, reservations or verified attendance.</p>' +
        (d.rsvps.length ? d.rsvps.map(r => '<article class="sl-item"><strong>' + E(r.title || 'Event no longer available') + '</strong>' + (validDate(r.date) ? '<p>' + E(dateLabel(r.date)) + '</p>' : '') + '<p>' + E(statuses[r.status] || r.status) + ' · ' + E(r.audience) + ' · not a booking</p><div class="sl-row">' + (r.event_available === true && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(r.event_id) ? '<a class="sl-link-button sl-secondary" href="/events?event=' + enc(r.event_id) + '">View event</a>' : '') + '<button type="button" data-remove-own="' + E(r.event_id) + '" class="sl-secondary">Remove RSVP</button></div></article>').join('') : '<p>No saved RSVPs. Choose an event and save your interest to start planning.</p>') +
        (d.has_more ? '<p>Showing the first 100 RSVPs.</p>' : '') + '</section>';
    } catch (error) {
      if (seq !== mineSerial || session !== C.token()) return;
      panel.innerHTML = '<section class="sl-panel"><h2>Saved RSVPs unavailable</h2><p>' + E(error.message) + '</p><button type="button" data-show-rsvps>Retry saved RSVPs</button></section>';
    }
  }

  readRoute();
  host.innerHTML = '<header class="sl-events-hero"><div><p class="sl-events-eyebrow">Make a night of it</p><h1>Find your next<br><span>great night out.</span></h1><p>Live music, comedy, culture and something different. Start with a date, find your scene, then bring your people.</p></div><div class="sl-events-hero-actions"><button type="button" data-show-rsvps class="sl-secondary" aria-expanded="false" aria-controls="slMyRSVPs">My RSVPs</button><a class="sl-link-button sl-secondary" href="/plan-with-friends">Plan with friends</a></div></header>' +
    '<form id="slEventFilters" class="sl-panel sl-events-filters"><div class="sl-event-search-field"><label for="slEventQuery">What are you looking for?</label><input type="search" id="slEventQuery" maxlength="160" placeholder="An artist, event or venue" autocomplete="off"></div><div><label for="slEventCategory">Category</label><select id="slEventCategory"></select></div><div><label for="slEventDate">Date (Boston time)</label><input type="date" id="slEventDate"></div><button type="submit">Find events</button><div class="sl-event-quick-filters"><button type="button" class="sl-secondary" data-event-date="" data-event-date-shortcut="clear" aria-pressed="true">All upcoming</button><button type="button" class="sl-secondary" data-event-date="' + today() + '" data-date-today data-event-date-shortcut="today">Today</button><button type="button" class="sl-secondary" data-event-date="' + dayShift(today(), 1) + '" data-date-tomorrow data-event-date-shortcut="tomorrow">Tomorrow</button><button type="button" class="sl-secondary" data-clear-event-filters>Clear filters</button><p id="slEventFilterSummary"></p></div></form>' +
    '<div id="slMyRSVPs" hidden></div><p id="slEventStatus" role="status" aria-live="polite"></p><div class="sl-events-layout"><aside class="sl-events-sidebar"><section class="sl-panel sl-events-calendar" aria-labelledby="slCalendarMonth"><div class="sl-calendar-toolbar"><button type="button" class="sl-secondary" data-calendar-month="-1" aria-label="Previous month">Prev</button><h2 id="slCalendarMonth" aria-live="polite"></h2><button type="button" class="sl-secondary" data-calendar-month="1" aria-label="Next month">Next</button></div><table role="grid" aria-labelledby="slCalendarMonth" aria-describedby="slCalendarHelp"><thead><tr role="row">' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => '<th scope="col" role="columnheader"><abbr title="' + ({Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday'})[day] + '">' + day.slice(0, 2) + '</abbr></th>').join('') + '</tr></thead><tbody id="slCalendarDays"></tbody></table><p id="slCalendarHelp">Choose a date to see its events. Dots mark dates in the loaded results.</p><p class="sl-calendar-keyboard">Use arrow keys to move; Enter selects a date. All dates and event times are Eastern.</p></section><section class="sl-panel sl-events-social"><p class="sl-events-eyebrow">Better together</p><h2>Turn a maybe into a plan.</h2><p>Save an RSVP for yourself, or start a private plan and choose who to invite.</p><a class="sl-link-button sl-secondary" href="/plan-with-friends">Create a private plan</a><a href="/my-lists">Browse your saved places</a></section><p class="sl-events-source-note">Listings have a reviewed source. Confirm the schedule, price and entry details with the organizer. A SceneLink RSVP is saved intent, not a booking.</p></aside><section id="slEventAgenda" class="sl-events-agenda" aria-labelledby="slAgendaHeading" aria-busy="false"><div class="sl-events-agenda-heading"><div><p class="sl-events-eyebrow">Your event agenda</p><h2 id="slAgendaHeading">Upcoming events</h2></div><p id="slEventResultCount"></p></div><div id="eventsGrid" class="sl-events-results"></div><button type="button" id="slMoreEvents" hidden>Load more events</button></section></div>';
  syncControls(); renderCalendar();

  host.addEventListener('submit', event => { if (event.target.id === 'slEventFilters') { event.preventDefault(); applyFilters(); } });
  host.addEventListener('change', event => { if (['slEventCategory', 'slEventDate'].includes(event.target.id)) applyFilters(); });
  host.addEventListener('keydown', event => {
    const button = event.target.closest('[data-calendar-date]');
    if (!button) return;
    const value = button.dataset.calendarDate, weekday = dayDate(value).getUTCDay();
    let next;
    if (event.key === 'ArrowLeft') next = dayShift(value, -1);
    else if (event.key === 'ArrowRight') next = dayShift(value, 1);
    else if (event.key === 'ArrowUp') next = dayShift(value, -7);
    else if (event.key === 'ArrowDown') next = dayShift(value, 7);
    else if (event.key === 'Home') next = dayShift(value, -weekday);
    else if (event.key === 'End') next = dayShift(value, 6 - weekday);
    else if (event.key === 'PageUp') next = monthShift(value, event.shiftKey ? -12 : -1);
    else if (event.key === 'PageDown') next = monthShift(value, event.shiftKey ? 12 : 1);
    else return;
    event.preventDefault(); focusDate = next; visibleMonth = next.slice(0, 7) + '-01'; renderCalendar(true, false);
  });
  host.addEventListener('click', async event => {
    const venueLink = event.target.closest('a[data-event-venue]');
    if (venueLink) {
      const detail = window.SLVenueDetail;
      if (typeof detail?.open === 'function' && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
        event.preventDefault(); detail.open(venueLink.dataset.eventVenue);
      }
      return;
    }
    const button = event.target.closest('button'); if (!button) return;
    if (button.hasAttribute('data-calendar-month')) { visibleMonth = monthShift(visibleMonth, Number(button.dataset.calendarMonth)); focusDate = visibleMonth; if (!direct) syncURL(true); renderCalendar(); return; }
    if (button.hasAttribute('data-calendar-date')) { focusDate = button.dataset.calendarDate; applyFilters({date: focusDate}); document.querySelector('[data-calendar-date="' + focusDate + '"]')?.focus(); return; }
    if (button.hasAttribute('data-event-date')) { applyFilters({date: button.hasAttribute('data-date-today') ? today() : button.hasAttribute('data-date-tomorrow') ? dayShift(today(), 1) : button.dataset.eventDate}); return; }
    if (button.hasAttribute('data-clear-event-filters')) { visibleMonth = today().slice(0, 7) + '-01'; focusDate = today(); applyFilters({query: '', category: '', date: ''}); return; }
    if (button.hasAttribute('data-hide-rsvps')) { ++mineSerial; mineVisible = false; document.getElementById('slMyRSVPs').hidden = true; const trigger = document.querySelector('[data-show-rsvps]'); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); return; }
    if (button.hasAttribute('data-show-rsvps')) { await mine(); return; }
    if (button.id === 'slMoreEvents') { button.disabled = true; await load(true); return; }
    if (button.hasAttribute('data-retry-events')) { await load(); return; }
    if (!button.matches('[data-rsvp],[data-remove-rsvp],[data-remove-own]')) return;
    if (!C.token()) { status('Sign in to save an RSVP.'); if (window.SLAuthUI) window.SLAuthUI.open('login'); return; }
    const cardEl = button.closest('[data-event]'), id = button.dataset.removeOwn || (cardEl && cardEl.dataset.event), ev = events.find(x => x.id === id);
    const busyKey = C.token() + ':' + id;
    if (!id || busy.has(busyKey) || (button.hasAttribute('data-rsvp') && (!ev || !rsvpOpen(ev)))) return;
    busy.add(busyKey);
    const session = C.token(), buttons = Array.from((cardEl || button.parentElement).querySelectorAll('button'));
    buttons.forEach(control => control.disabled = true);
    try {
      if (button.hasAttribute('data-rsvp')) await update(ev, button.dataset.rsvp, cardEl.querySelector('[data-rsvp-public]').checked ? 'public' : 'private');
      else await remove(id);
      if (session !== C.token()) return;
      await load();
      if (session !== C.token()) return;
      const freshCard = Array.from(host.querySelectorAll('[data-event]')).find(node => node.dataset.event === id);
      if (freshCard) {
        const disclosure = freshCard.querySelector('details'); if (disclosure) disclosure.open = true;
        const freshButton = button.hasAttribute('data-rsvp') ? freshCard.querySelector('[data-rsvp=\"' + button.dataset.rsvp + '\"]') : freshCard.querySelector('summary');
        freshButton?.focus();
      }
      status(button.hasAttribute('data-rsvp') ? 'Your SceneLink RSVP was saved. No ticket or reservation was booked.' : 'Your SceneLink RSVP was removed. This does not cancel external tickets or reservations.');
      if (mineVisible) await mine(false);
    } catch (error) { if (session !== C.token()) return; if (error.status === 409) await load(); if (session !== C.token()) return; status(error.message); }
    finally { busy.delete(busyKey); buttons.forEach(control => { if (control.isConnected) control.disabled = false; }); }
  });
  function authChanged() { ++mineSerial; document.getElementById('slMyRSVPs').textContent = ''; load(); if (mineVisible) mine(false); }
  window.addEventListener('sl-auth-changed', authChanged);
  window.addEventListener('sl-auth-change', authChanged);
  window.addEventListener('sl-auth-ready', authChanged);
  window.addEventListener('storage', event => { if (event.key === 'sl_jwt_token' || event.key === null) authChanged(); });
  window.addEventListener('popstate', () => {
    // Venue dialogs own hash history. Keep their opener and unfinished filter
    // drafts intact when the event route itself has not changed.
    if (routeSignature() === appliedRoute) return;
    readRoute(); syncControls(); renderCalendar(); load();
  });
  window.addEventListener('hashchange', () => { if (location.hash === '#my-rsvps') mine(false); });
  load();
  if (location.hash === '#my-rsvps') mine(false);
})();
