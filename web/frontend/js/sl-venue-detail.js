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
  function categoryLabel(value) {
    return String(value || '').replace(/[_-]+/g, ' ').replace(/\S+/g, word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  }
  function locationLabel(venue) {
    const street = String((venue && venue.address) || '').trim();
    return street && /\d/.test(street) ? 'Address' : 'Area';
  }
  function usablePhotoUrl(photo, photoUrl) {
    if (photo && photo.url) return true;
    const url = String(photoUrl || '');
    return Boolean(url) && !url.includes('placeholder-');
  }
  function compactMark(venue) {
    const initial = String((venue && venue.name) || '?').trim().charAt(0).toUpperCase() || '?';
    return '<div class="sl-vd-mark" aria-hidden="true">' + E(initial) + '</div>';
  }
  function formatAddress(venue) {
    const street = String((venue && venue.address) || '').trim();
    const city = String((venue && venue.city) || '').trim();
    const state = String((venue && venue.state) || '').trim();
    const zip = String((venue && venue.zip_code) || '').trim();
    if (!street) return [city, state, zip].filter(Boolean).join(', ');
    const low = street.toLowerCase();
    const parts = [street];
    if (city && !low.includes(city.toLowerCase())) parts.push(city);
    const escapedState = state.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (state && !new RegExp('(?:^|[,\\s])' + escapedState + '(?:$|[,\\s])', 'i').test(street)) parts.push(state);
    if (zip && !low.includes(zip.toLowerCase())) parts.push(zip);
    return parts.join(', ');
  }
  function field(label, value, venue, key) {
    if (!value) return '';
    const evidence = evidenceFor(venue, key);
    const note = evidence ? 'Verified ' + evidence.observed_at : '';
    return '<div><dt>' + E(label) + '</dt><dd>' + E(value) + (note ? ' <small>' + E(note) + '</small>' : '') + '</dd></div>';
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
    function reset() { paneRevision++; pane.hidden = true; pane.replaceChildren(); button.textContent = 'Been here'; button.setAttribute('aria-expanded','false'); }
    function draw(entry, focus = false) {
      button.textContent = entry.saved ? 'Been' : 'Been here';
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
      else button.textContent = 'Been here';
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
    const website = C().safeUrl(v.website), directions = C().safeUrl(v.google_maps_url);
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
    const pageHref = v.slug ? '/venues/' + encodeURIComponent(v.slug) : '';
    const hours = friendlyHours(v.hours_display);
    const facts = field(locationLabel(v), formatAddress(v), v, 'address') + field('Hours', hours, v, 'hours_display') + field('Phone', friendlyPhone(v.phone), v, 'phone') + field('Price', price, v, 'price_level');
    const openLine = v.open_now_status === 'open' ? '<p class="sl-muted">Open now</p>' : v.open_now_status === 'closed' ? '<p class="sl-muted">Closed now</p>' : '';
    const more = '<button type="button" data-mark-been aria-controls="sl-vd-visit" aria-expanded="false">Been here</button><button type="button" data-review-venue>Write a review</button>' + (website ? '<a href="' + E(website) + '" target="_blank" rel="noopener noreferrer">Venue website ↗</a>' : '');
    const actions = window.SLVenueActions && window.SLVenueActions.bar
      ? window.SLVenueActions.bar({ id: v.id, name: v.name, slug: v.slug, lat: v.lat, lng: v.lng, address: formatAddress(v), phone: v.phone, reservation_url: v.reservation_url }, { more: more })
      : '<div class="sl-place-actions sl-place-actions--sheet"><a class="sl-place-primary" data-sl-action="plan" data-sl-venue-id="' + E(v.id) + '" href="/plan-with-friends?venue_id=' + encodeURIComponent(v.id) + '">Plan with friends</a><div class="sl-place-icons"><button type="button" class="sl-place-icon" data-save-venue data-sl-action="save" data-sl-venue-id="' + E(v.id) + '" data-sl-venue-name="' + E(v.name) + '" aria-label="' + E('Save ' + v.name) + '">Save</button><button type="button" class="sl-place-icon" data-share-venue data-sl-action="share" data-sl-venue-id="' + E(v.id) + '" aria-label="' + E('Share ' + v.name) + '">Share</button></div><div class="sl-place-menu">' + more + '</div></div>';
    const title = pageHref ? '<a class="sl-vd-headlink" href="' + E(pageHref) + '"><h1>' + E(v.name) + '</h1></a>' : '<h1>' + E(v.name) + '</h1>';
    const meta = '<p class="sl-muted">' + E([categoryLabel(v.type), v.neighborhood || v.city].filter(Boolean).join(' · ')) + ownerBadge + '</p>';
    const showPhoto = usablePhotoUrl(photo, photoUrl);
    const imageHtml = showPhoto ? '<img class="sl-vd-image" src="' + E(photoUrl) + '"' + (photo ? ' style="height:auto;max-height:560px;object-fit:contain"' : '') + ' alt="' + E(photo ? (photo.credited ? (photo.street_view ? 'Street view near ' + v.name : v.name) : v.name + ' exterior, photographed ' + photo.date) : v.name) + '">' : '';
    const heading = showPhoto ? title + meta : '<div class="sl-vd-head">' + compactMark(v) + '<div>' + title + meta + '</div></div>';
    content.innerHTML = heading +
      (showPhoto ? (pageHref ? '<a class="sl-vd-headlink" href="' + E(pageHref) + '" aria-label="' + E('Open ' + v.name) + '">' + imageHtml + '</a>' : imageHtml) : '') +
      (showPhoto && photo && photo.credited ? '<p class="sl-photo-credit">' + window.SLVenueData.photoCreditHtml(photo) + '</p>' : '') +
      (showPhoto && photo && !photo.credited ? '<p class="sl-photo-credit">Photo: <a href="' + E(photo.source) + '" target="_blank" rel="noopener noreferrer">' + E(photo.title) + ' by ' + E(photo.author) + '</a> · <a href="' + E(photo.licenseUrl) + '" target="_blank" rel="noopener noreferrer">' + E(photo.license) + '</a><br>Photographed ' + E(photo.date) + '. ' + E(photo.changes) + '</p>' : '') +
      (v.description ? '<p>' + E(v.description) + '</p>' : '') +
      (facts ? '<dl class="sl-vd-fields">' + facts + '</dl>' : '') +
      openLine + actions +
      '<span data-venue-share-status role="status"></span>' +
      '<div data-manual-share hidden></div><section id="sl-vd-visit" class="sl-panel" data-visit-pane aria-label="Log a venue visit" hidden></section>' +
      promosBlock + photosBlock + '<p data-venue-status role="status"></p><h2>Reviews</h2><div data-venue-reviews>Loading reviews…</div>' + claimLink;
    const saveButton = content.querySelector('[data-sl-action="save"]');
    if (saveButton) saveButton.setAttribute('data-save-venue', '');
    bindVisit(v, content);
    const shareButton = content.querySelector('[data-sl-action="share"]');
    if (shareButton) shareButton.setAttribute('data-share-venue', '');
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
    const image = content.querySelector('.sl-vd-image');
    function photoUnavailable() {
      if (!image || !image.isConnected) return;
      image.removeEventListener('error', photoUnavailable);
      const credit = content.querySelector('.sl-photo-credit'); if (credit) credit.remove();
      const mark = document.createElement('div');
      mark.className = 'sl-vd-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = String(v.name || '?').trim().charAt(0).toUpperCase() || '?';
      const wrap = image.closest('a.sl-vd-headlink') || image;
      wrap.replaceWith(mark);
    }
    if (image) {
      image.addEventListener('error', photoUnavailable, {once:true});
      googlePhotoCredit(v, photo ? '' : photoUrl, image);
      // A cached failure may have completed before the handler was attached.
      if (image.complete && image.naturalWidth === 0) photoUnavailable();
    }
    dataCredit(v, content);
    content.querySelector('[data-save-venue]').onclick = async function () {
      this.disabled = true; const button = this, current = generation, status = content.querySelector('[data-venue-status]');
      try { if(window.SLVenueActions&&window.SLVenueActions.setFavorite)await window.SLVenueActions.setFavorite(v.id,true);else{const result=await C().once('save:' + v.id, () => C().request('/favorites/' + encodeURIComponent(v.id), {method:'POST'}));if(result.favorited!==true)throw new Error('The save was not confirmed. Please retry.');}
        if (current !== generation) return; button.textContent = 'Saved'; status.textContent = 'Saved to Want to Try.';
      } catch (e) { if (current === generation) { status.textContent = e.message; button.disabled = false; if(e.status===401 && window.SLAuthUI)window.SLAuthUI.open('login', button); } }
    };
    const addList = content.querySelector('[data-add-list]');
    if (addList) addList.onclick = function(){if(window.SLVenueActions&&window.SLVenueActions.addToList)window.SLVenueActions.addToList(v.id,this);else content.querySelector('[data-venue-status]').textContent='List controls are unavailable. Please reload.';};
    const openReview = () => {
      if (window.SLReviewModal) window.SLReviewModal.open(v.id, v.name);
      else content.querySelector('[data-venue-status]').textContent = 'Reviews are unavailable. Please retry later.';
    };
    content.querySelectorAll('[data-review-venue]').forEach(btn => { btn.onclick = openReview; });
    content._slOpenReview = openReview;
  }
  async function loadReviews(id, seq) {
    try {
      const data = await C().request('/reviews?venue_id=' + encodeURIComponent(id)); if (seq !== generation) return;
      const reviews = data.reviews || data.items; if (!Array.isArray(reviews)) throw new Error('Reviews unavailable');
      const host = overlay.querySelector('[data-venue-reviews]');
      const summary = data.summary && data.summary.count ? '<p class="sl-muted">' + E(String(data.summary.count)) + ' member review' + (data.summary.count===1?'':'s') + (data.summary.average!=null?' · ' + E(String(data.summary.average)) + '/5':'') + '</p>' : '';
      host.innerHTML = summary + (reviews.length ? reviews.map(r => {
        const photos = Array.isArray(r.photo_urls) ? r.photo_urls.filter(u => typeof u === 'string' && (/^https:\/\//.test(u) || u.startsWith('/'))) : [];
        const reply = r.owner_reply && r.owner_reply.content ? '<p class="sl-muted"><strong>Owner reply:</strong> ' + E(r.owner_reply.content) + '</p>' : '';
        return '<article class="sl-item"><strong>' + E(r.display_name || r.username || 'SceneLink member') + '</strong>' +
          (Number(r.rating)>=1 && Number(r.rating)<=5 ? '<span> · ' + E(r.rating) + '/5</span>' : '') + '<p>' + E(r.content || r.body || '') + '</p>' +
          (photos.length ? '<p>' + photos.map(u => '<img src="' + E(u) + '" alt="" width="72" height="72" loading="lazy">').join(' ') + '</p>' : '') + reply + '</article>';
      }).join('') : '<div class="sl-vd-empty"><p>No reviews yet.</p><button type="button" data-review-venue>Be the first to review</button></div>');
      const first = host.querySelector('[data-review-venue]');
      const content = overlay.querySelector('.sl-vd-content');
      if (first && content && content._slOpenReview) first.onclick = content._slOpenReview;
    } catch (_) { if(seq===generation){const host=overlay.querySelector('[data-venue-reviews]');if(host)host.textContent='Community reviews are unavailable. No substitute reviews are shown.';} }
  }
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
