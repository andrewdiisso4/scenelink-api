/* Venue-scoped, reviewed events and confirmed first-party RSVP state. */
(function () {
  'use strict';
  const mounts = new WeakMap(), uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const sources = new Set(['official_venue', 'organizer', 'ticketmaster', 'eventbrite']);
  const labels = {going:'Going', interested:'Interested', not_going:'Not going'};
  const calendar = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'});
  const dates = new Intl.DateTimeFormat('en-US', {timeZone:'UTC', weekday:'short', month:'short', day:'numeric', year:'numeric'});
  let sequence = 0;
  function today() {
    const parts = Object.fromEntries(calendar.formatToParts(new Date()).map(p => [p.type,p.value]));
    return parts.year + '-' + parts.month + '-' + parts.day;
  }
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0,4)) < 1) return false;
    const parsed = new Date(value + 'T12:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value;
  }
  function timestamp(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
  function time(value) {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return '';
    const [h,m] = value.split(':').map(Number);
    return (h % 12 || 12) + ':' + String(m).padStart(2,'0') + (h >= 12 ? ' PM' : ' AM');
  }
  function external(value) {
    if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
    try {
      const u = new URL(value), host = u.hostname.toLowerCase().replace(/\.$/,'');
      return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') &&
        host.includes('.') && !host.includes(':') && !/^[\d.]+$/.test(host) && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host) ? u.href : null;
    } catch (_) { return null; }
  }
  function booking(event) {
    const b = event.booking, url = external(b?.url);
    return b?.status === 'external_link' && b.reservation_confirmed === false && b.requires_external_confirmation === true &&
      url && url === external(event.event_url) ? url : null;
  }
  function mount(host, options = {}) {
    if (!host || typeof host.replaceChildren !== 'function') throw new TypeError('A venue events section is required.');
    mounts.get(host)?.destroy();
    const C = window.SLConnected, venueId = typeof options.venueId === 'string' ? options.venueId.toLowerCase() : '';
    const prefix = 'sl-ve-' + (++sequence), entries = new Map(), controllers = new Set();
    let alive = true, generation = 0, readSerial = 0, loading = false, offset = 0, hasMore = false, failedAppend = false;
    let owner = identity(), order = [], listController = null;
    function identity() { return {token:C?.token() || '', generation:window.SLAuth?.accountSessionGeneration?.() ?? null}; }
    function same(a,b) { return a.token === b.token && a.generation === b.generation; }
    function current(run) { return alive && host.isConnected && run.generation === generation && same(run.owner,owner) && same(run.owner,identity()); }
    function requestOwner() { return {generation, owner:identity()}; }
    function controller() { const value = new AbortController(); controllers.add(value); return value; }
    function release(value) { controllers.delete(value); }
    function abortAll() { controllers.forEach(c => c.abort()); controllers.clear(); listController = null; }
    function node(tag, className, text) {
      const element = document.createElement(tag); if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    }
    function button(text, action) { const value = node('button','sl-secondary',text); value.type = 'button'; value.dataset.veAction = action; return value; }
    host.classList.add('sl-venue-events');
    const heading = node('h2','', 'Events at this venue'); heading.id = prefix + '-heading'; heading.tabIndex = -1;
    host.setAttribute('aria-labelledby',heading.id);
    const note = node('p','sl-muted','A SceneLink RSVP saves your interest. It does not buy a ticket, reserve admission or book a table. Check the event source for current details. Times are Eastern.');
    const status = node('p','sl-ve-status'); status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
    const list = node('div','sl-ve-list'), controls = node('div','sl-ve-actions');
    const more = button('Load more events','more'), retry = button('Retry events','retry'); more.hidden = true; retry.hidden = true;
    controls.append(more,retry); host.replaceChildren(heading,note,status,list,controls);

    function validateEvent(value, session) {
      if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.id !== 'string' || !uuid.test(value.id) ||
        value.venue_id !== venueId || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 500 ||
        value.source_review_status !== 'reviewed' || !sources.has(value.source) || !timestamp(value.source_reviewed_at) || !external(value.source_url) ||
        !validDate(value.date) || value.rsvp_is_reservation !== false || value.booking_status !== 'not_booked') throw new Error('Unconfirmed event');
      if (value.my_rsvp === null) {
        if (value.my_rsvp_audience !== null || value.my_rsvp_revision !== null) throw new Error('Unconfirmed RSVP');
      } else if (!session || !Object.hasOwn(labels,value.my_rsvp) || !['private','public'].includes(value.my_rsvp_audience) ||
        !Number.isSafeInteger(value.my_rsvp_revision) || value.my_rsvp_revision < 1) throw new Error('Unconfirmed RSVP');
      return value;
    }
    function validatePage(data, expectedOffset, session) {
      if (!data || !Array.isArray(data.events) || data.events.length > 6 || !Number.isSafeInteger(data.total) || data.total < 0 ||
        data.offset !== expectedOffset || data.limit !== 6 || typeof data.has_more !== 'boolean' ||
        expectedOffset + data.events.length > data.total || data.has_more !== (expectedOffset + data.events.length < data.total) ||
        data.has_more && !data.events.length) throw new Error('Unconfirmed event page');
      const seen = new Set();
      return data.events.map(value => {
        const event = validateEvent(value,session);
        if (seen.has(event.id)) throw new Error('Repeated event'); seen.add(event.id); return event;
      });
    }
    function makeEntry(event) {
      const entry = {event, audience:event.my_rsvp_audience || 'private', busy:false, uncertain:null, message:''};
      const card = node('article','sl-ve-event'); card.dataset.veEvent = event.id;
      const title = node('h3'); title.tabIndex = -1;
      const when = node('p','sl-muted'), description = node('p'), links = node('div','sl-ve-actions');
      const source = node('a','sl-link-button sl-secondary','Event source ↗'), ticket = node('a','sl-link-button sl-secondary','Check event tickets ↗');
      for (const link of [source,ticket]) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      links.append(source,ticket);
      const personal = node('p','sl-ve-personal'), actions = node('div','sl-ve-actions'), audienceLabel = node('label','','RSVP visibility ');
      const audience = node('select'); audience.dataset.veAudience = ''; audience.id = prefix + '-' + event.id + '-audience'; audienceLabel.htmlFor = audience.id;
      for (const [value,text] of [['private','Private — only me'],['public','Public']]) { const option = node('option','',text); option.value = value; audience.append(option); }
      audienceLabel.append(audience);
      const going = button('Going','going'), interested = button('Interested','interested'), remove = button('Remove RSVP','remove'), check = button('Check RSVP status','check');
      actions.append(audienceLabel,going,interested,remove,check);
      const message = node('p','sl-ve-status'); message.setAttribute('role','status'); message.setAttribute('aria-live','polite');
      card.append(title,when,description,links,personal,actions,message);
      Object.assign(entry,{card,title,when,description,source,ticket,personal,audienceSelect:audience,going,interested,remove,check,status:message});
      entries.set(event.id,entry); order.push(event.id); list.append(card); draw(entry); return entry;
    }
    function draw(entry) {
      const event = entry.event;
      entry.title.textContent = event.title;
      const hours = [time(event.start_time),time(event.end_time)].filter(Boolean).join(' – ');
      entry.when.textContent = dates.format(new Date(event.date + 'T12:00:00Z')) + (hours ? ' · ' + hours + ' Eastern' : ' · Time not provided');
      entry.description.textContent = typeof event.description === 'string' ? event.description : ''; entry.description.hidden = !entry.description.textContent;
      entry.source.href = external(event.source_url);
      const url = booking(event); entry.ticket.hidden = !url; if (url) entry.ticket.href = url; else entry.ticket.removeAttribute('href');
      entry.personal.textContent = event.my_rsvp ? 'Your RSVP: ' + labels[event.my_rsvp] + ' · ' + (event.my_rsvp_audience === 'public' ? 'Public' : 'Private') : 'You have no saved RSVP for this event.';
      entry.audienceSelect.value = entry.audience;
      entry.audienceSelect.disabled = entry.busy || !!entry.uncertain;
      for (const control of [entry.going,entry.interested,entry.remove]) control.disabled = entry.busy || !!entry.uncertain;
      entry.going.setAttribute('aria-pressed',String(event.my_rsvp === 'going'));
      entry.interested.setAttribute('aria-pressed',String(event.my_rsvp === 'interested'));
      entry.remove.hidden = event.my_rsvp === null;
      entry.check.hidden = !entry.uncertain; entry.check.disabled = entry.busy;
      entry.card.setAttribute('aria-busy',String(entry.busy)); entry.status.textContent = entry.message;
    }
    function focusAfter(trigger, fallback, startedFocused) {
      if (!startedFocused || !alive || !host.isConnected) return;
      const active = document.activeElement;
      if (active !== trigger && active !== document.body && active?.isConnected) return;
      (trigger?.isConnected && !trigger.hidden && !trigger.disabled ? trigger : fallback)?.focus({preventScroll:true});
    }
    function controlsState() {
      host.setAttribute('aria-busy',String(loading)); more.disabled = loading; retry.disabled = loading;
      more.hidden = !hasMore || !retry.hidden;
    }
    async function load(append = false, trigger = null) {
      if (!alive || loading || !C || !uuid.test(venueId)) return;
      if (!same(owner,identity())) { checkIdentity(); return; }
      const run = requestOwner(), serial = ++readSerial, requested = append ? offset : 0, focused = document.activeElement === trigger;
      loading = true; retry.hidden = true; status.textContent = append ? 'Loading more reviewed events…' : 'Loading reviewed events…'; controlsState();
      if (listController) { listController.abort(); release(listController); }
      const own = listController = controller();
      try {
        const data = await C.request('/events?venue_id=' + encodeURIComponent(venueId) + '&limit=6&offset=' + requested,{signal:own.signal});
        if (!current(run) || serial !== readSerial) return;
        const rows = validatePage(data,requested,run.owner.token), firstNew = [];
        if (!append) { entries.clear(); order = []; list.replaceChildren(); }
        for (const event of rows) if (event.date >= today() && !entries.has(event.id)) firstNew.push(makeEntry(event));
        offset = requested + data.events.length; hasMore = data.has_more;
        status.textContent = order.length ? order.length + ' reviewed ' + (order.length === 1 ? 'event loaded.' : 'events loaded.') : 'No upcoming events from reviewed sources are listed for this venue.';
        loading = false; retry.hidden = true; controlsState();
        focusAfter(trigger,firstNew[0]?.title || heading,focused);
      } catch (_) {
        if (!current(run) || serial !== readSerial) return;
        failedAppend = append; loading = false; retry.hidden = false;
        retry.textContent = append ? 'Retry loading more events' : 'Retry events';
        status.textContent = append ? 'More events could not be confirmed. Your loaded events are still available.' : 'Events could not be confirmed. Please retry.';
        controlsState(); focusAfter(trigger,retry,focused);
      } finally { release(own); if (listController === own) listController = null; }
    }
    function validateAck(data, event, action) {
      if (!data || data.rsvp_is_reservation !== false || data.booking_status !== 'not_booked') return false;
      if (action.kind === 'remove') return typeof data.removed === 'boolean' && data.my_rsvp === null && data.my_rsvp_audience === null && data.my_rsvp_revision === null;
      const r = data.rsvp;
      return r && r.event_id === event.id && r.status === action.kind && r.audience === action.audience &&
        Number.isSafeInteger(r.revision) && r.revision >= Math.max(1,action.revision) && timestamp(r.created_at) && timestamp(r.updated_at) &&
        data.my_rsvp === r.status && data.my_rsvp_audience === r.audience && data.my_rsvp_revision === r.revision &&
        (data.replayed === true || data.replayed === false && r.revision === action.revision + 1);
    }
    function matches(event, action) { return action.kind === 'remove' ? event.my_rsvp === null : event.my_rsvp === action.kind && event.my_rsvp_audience === action.audience; }
    async function readBack(entry, own, run) {
      const data = await C.request('/events/' + encodeURIComponent(entry.event.id),{signal:own.signal});
      if (!current(run) || entries.get(entry.event.id) !== entry) return null;
      const event = validateEvent(data?.event,run.owner.token);
      if (event.id !== entry.event.id) throw new Error('Unconfirmed event identity');
      if (event.date < today()) throw Object.assign(new Error('Event unavailable'),{status:404});
      return event;
    }
    async function act(entry, kind, trigger) {
      checkIdentity();
      if (!alive || entries.get(entry.event.id) !== entry || entry.busy) return;
      if (!C.token()) { entry.message = 'Sign in to save an RSVP.'; draw(entry); window.SLAuthUI?.open('login',trigger); return; }
      if (kind !== 'check' && entry.uncertain || kind === 'check' && !entry.uncertain) return;
      if (entry.event.date < today()) { entry.message = 'This event is no longer upcoming. Refresh the venue page for current events.'; draw(entry); return; }
      const run = requestOwner(), own = controller(), focused = document.activeElement === trigger;
      const action = kind === 'check' ? entry.uncertain : {kind,audience:entry.audience,revision:entry.event.my_rsvp_revision || 0};
      let confirmedRevision = null;
      entry.busy = true; entry.message = kind === 'check' ? 'Checking your current RSVP…' : 'Saving your RSVP…'; draw(entry);
      try {
        if (kind !== 'check') {
          const opts = {method:kind === 'remove' ? 'DELETE' : 'PUT',signal:own.signal};
          if (kind !== 'remove') opts.body = {status:kind,audience:action.audience,revision:action.revision};
          const data = await C.request('/events/' + encodeURIComponent(entry.event.id) + '/rsvp',opts);
          if (!current(run) || entries.get(entry.event.id) !== entry) return;
          if (!validateAck(data,entry.event,action)) throw new Error('RSVP acknowledgement was incomplete');
          if (kind !== 'remove') confirmedRevision = data.rsvp.revision;
        }
        const event = await readBack(entry,own,run); if (!event) return;
        if (event.my_rsvp_revision !== null && confirmedRevision !== null && event.my_rsvp_revision < confirmedRevision) throw new Error('RSVP readback was older than its acknowledgement');
        entry.event = event; entry.audience = event.my_rsvp_audience || 'private'; entry.uncertain = null;
        if (matches(event,action)) entry.message = action.kind === 'remove' ? 'Your RSVP is removed. External tickets and reservations are unchanged.' : 'Your RSVP is saved as ' + labels[event.my_rsvp] + ' · ' + (event.my_rsvp_audience === 'public' ? 'Public' : 'Private') + '. No ticket or reservation was booked.';
        else entry.message = 'Your current RSVP was refreshed and differs from that request. Review it before making another change.';
      } catch (error) {
        if (!current(run) || entries.get(entry.event.id) !== entry) return;
        if (error.status === 404) {
          entries.delete(entry.event.id); order = order.filter(id => id !== entry.event.id); entry.card.remove();
          status.textContent = 'This event is no longer available for an RSVP. Check the event source for current details.';
          focusAfter(trigger,heading,focused); return;
        }
        if (error.status === 401 || error.status === 403 || error.status === 400) {
          entry.uncertain = null;
          entry.message = error.code === 'EMAIL_VERIFICATION_REQUIRED' ? 'Verify your email before saving an RSVP, then try again.' : error.status === 401 ? 'Sign in again before saving an RSVP.' : 'This RSVP could not be saved. Check your account and choices, then try again.';
        } else {
          entry.uncertain = action;
          entry.message = error.status === 409 ? 'Your RSVP changed elsewhere. Check its current status before trying again.' : 'Your RSVP could not be confirmed. Check its current status before trying again.';
        }
      } finally {
        release(own);
        if (current(run) && entries.get(entry.event.id) === entry) {
          entry.busy = false; draw(entry); focusAfter(trigger,entry.uncertain ? entry.check : entry.going,focused);
        }
      }
    }
    function click(event) {
      const trigger = event.target.closest('button[data-ve-action]'); if (!trigger || !host.contains(trigger) || trigger.disabled) return;
      const kind = trigger.dataset.veAction;
      if (kind === 'more') { load(true,trigger); return; }
      if (kind === 'retry') { load(failedAppend,trigger); return; }
      const card = trigger.closest('[data-ve-event]'), entry = card && entries.get(card.dataset.veEvent);
      if (entry && ['going','interested','remove','check'].includes(kind)) act(entry,kind,trigger);
    }
    function change(event) {
      if (!event.target.matches('[data-ve-audience]')) return;
      const entry = entries.get(event.target.closest('[data-ve-event]')?.dataset.veEvent);
      if (entry && !entry.busy && !entry.uncertain && ['private','public'].includes(event.target.value)) entry.audience = event.target.value;
    }
    function checkIdentity(force = false) {
      if (!alive) return;
      const next = identity(); if (!force && same(owner,next)) return;
      owner = next; generation++; readSerial++; abortAll(); entries.clear(); order = []; list.replaceChildren();
      offset = 0; hasMore = false; loading = false; retry.hidden = true; load();
    }
    const authChange = () => checkIdentity(), storage = event => { if (event.key === null || event.key === 'sl_jwt_token') checkIdentity(event.key === null); };
    function destroy() {
      if (!alive) return; alive = false; generation++; readSerial++; abortAll();
      host.removeEventListener('click',click); host.removeEventListener('change',change);
      for (const type of ['sl-auth-change','sl-auth-changed','sl-auth-ready']) window.removeEventListener(type,authChange);
      window.removeEventListener('storage',storage);
      if (mounts.get(host)?.destroy === destroy) mounts.delete(host);
    }
    const handle = {destroy}; mounts.set(host,handle);
    host.addEventListener('click',click); host.addEventListener('change',change);
    for (const type of ['sl-auth-change','sl-auth-changed','sl-auth-ready']) window.addEventListener(type,authChange);
    window.addEventListener('storage',storage);
    if (!C || !uuid.test(venueId)) status.textContent = 'Choose an available venue to see its events.';
    else load();
    return handle;
  }
  window.SLVenueEvents = {mount};
})();
