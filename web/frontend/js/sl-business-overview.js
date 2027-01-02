/* Business overview helpers: listing completeness from the venue record only. */
(function (root) {
  'use strict';

  function filled(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function scoreListing(input) {
    const venue = (input && input.venue) || {};
    const photos = Number(input && input.photoCount) || 0;
    const events = Number(input && input.eventCount) || 0;
    const reservation = filled(venue.reservation_url) || filled(venue.resy_url) || filled(venue.opentable_url) || filled(venue.menu_url);
    const items = [
      {id:'photos', label:'Add photos', done: photos > 0, panel:'photos'},
      {id:'hours', label:'Add hours', done: filled(venue.hours_display), panel:'listing', field:'bdEditHours'},
      {id:'description', label:'Add a description', done: filled(venue.description), panel:'listing', field:'bdEditDesc'},
      {id:'website', label:'Add a website', done: filled(venue.website), panel:'listing', field:'bdEditWeb'},
      {id:'phone', label:'Add a phone number', done: filled(venue.phone), panel:'listing', field:'bdEditPhone'},
      {id:'reservation', label:'Add a menu or reservation link', done: reservation, panel:'listing', field:'bdEditReservation'},
      {id:'category', label:'Choose a category', done: filled(venue.type), panel:'listing', field:'bdEditCat'},
      {id:'events', label:'Add an upcoming event', done: events > 0, panel:'events'},
    ];
    const done = items.filter(item => item.done).length;
    return {
      done,
      total: items.length,
      percent: Math.round((done / items.length) * 100),
      items,
      missing: items.filter(item => !item.done),
    };
  }

  function changeLabel(value, previous) {
    if (!Number.isInteger(value) || !Number.isInteger(previous)) return '';
    const delta = value - previous;
    if (delta === 0) return 'Same as previous 30 days';
    return (delta > 0 ? '+' : '') + delta + ' vs previous 30 days';
  }

  const api = {scoreListing, changeLabel};
  root.SLBusinessOverview = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let account = null;
  let photoCount = 0;
  let eventCount = 0;

  function token() { return window.SLBizAccess && SLBizAccess.token && SLBizAccess.token(); }
  async function get(path) {
    const headers = {};
    if (token()) headers.Authorization = 'Bearer ' + token();
    const response = await fetch('/api/business' + path, {headers, cache:'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  function jump(panel) {
    const tab = document.querySelector('.bd-tab[data-panel="' + panel + '"]');
    if (tab) tab.click();
    const side = $('bdSide');
    if (side) side.classList.remove('bd-side-open');
  }
  function greeting(name) {
    const hour = new Date().getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const first = String(name || '').trim().split(/\s+/)[0];
    return first ? hello + ', ' + first : hello;
  }
  function publicOrigin() {
    const host = location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') return location.origin;
    return 'https://scenelink.app';
  }
  function publicUrl(venue) {
    if (!venue) return '';
    return venue.slug ? publicOrigin() + '/venues/' + encodeURIComponent(venue.slug) : publicOrigin() + '/explore?venue=' + encodeURIComponent(venue.id);
  }
  function titleCase(value) {
    return String(value || '').replace(/\b\w/g, ch => ch.toUpperCase());
  }
  function bostonToday() {
    return new Date().toLocaleDateString('en-CA', {timeZone: 'America/New_York'});
  }
  function formatEventClock(value) {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    if (!match) return '';
    const hour = Number(match[1]);
    const suffix = hour < 12 ? 'AM' : 'PM';
    const hour12 = hour % 12 === 0 ? 12 : hour % 12;
    return hour12 + ':' + match[2] + ' ' + suffix;
  }
  function formatEventWhen(event) {
    const day = String(event && event.date || '').slice(0, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) return '';
    const label = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC'
    });
    const time = formatEventClock(event && event.start_time);
    return time ? label + ' · ' + time : label;
  }

  api.renderActivity = function (data) {
    const row = $('bdKpiRow');
    if (!row) return;
    const overview = data && data.overview;
    if (!overview || !Array.isArray(overview.cards)) {
      row.innerHTML = '<p class="bd-trend-empty">Activity is unavailable. Retry to check again.</p>';
      return;
    }
    const started = overview.tracking_started ? new Date(overview.tracking_started).toLocaleDateString('en-US', {month:'short', day:'numeric', year:'numeric'}) : '';
    row.innerHTML = overview.cards.map(card => {
      const caption = card.value === 0
        ? (started ? 'Tracking started ' + started : 'No recorded activity yet')
        : changeLabel(card.value, card.previous);
      return '<article class="bd-kpi"><span>' + esc(card.label) + '</span><strong>' + Number(card.value).toLocaleString() + '</strong><small>' + esc(caption) + '</small></article>';
    }).join('');
    const series = Array.isArray(overview.series) ? overview.series : [];
    const chart = $('bdTrendChart');
    const empty = $('bdTrendEmpty');
    const peak = series.reduce((max, point) => Math.max(max, point.views || 0, point.saves || 0), 0);
    if (empty) empty.hidden = peak > 0;
    if (!chart) return;
    if (!peak) { chart.innerHTML = ''; return; }
    const w = 640, h = 168, pad = 8, labelH = 22;
    const x = i => pad + (i * (w - pad * 2) / Math.max(1, series.length - 1));
    const y = v => h - pad - ((v / peak) * (h - pad * 2));
    const line = key => series.map((point, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(point[key] || 0).toFixed(1)).join(' ');
    const barW = Math.max(2, (w - pad * 2) / series.length - 2);
    const bars = series.map((point, i) => {
      const x0 = pad + i * ((w - pad * 2) / series.length);
      const vh = ((point.views || 0) / peak) * (h - pad - labelH);
      const sh = ((point.saves || 0) / peak) * (h - pad - labelH);
      return '<rect x="' + x0.toFixed(1) + '" y="' + (h - labelH - vh).toFixed(1) + '" width="' + (barW * 0.55).toFixed(1) + '" height="' + vh.toFixed(1) + '" fill="#e2c25b"/>' +
        '<rect x="' + (x0 + barW * 0.55).toFixed(1) + '" y="' + (h - labelH - sh).toFixed(1) + '" width="' + (barW * 0.4).toFixed(1) + '" height="' + sh.toFixed(1) + '" fill="#8ab4ff"/>';
    }).join('');
    const labelAt = index => {
      const point = series[index] || {};
      const text = index === series.length - 1 ? 'Today' : new Date(point.date + 'T12:00:00').toLocaleDateString('en-US', {month:'short', day:'numeric'});
      const x0 = pad + index * ((w - pad * 2) / series.length);
      const anchor = index === 0 ? 'start' : index === series.length - 1 ? 'end' : 'middle';
      const x = index === 0 ? pad : index === series.length - 1 ? w - pad : x0;
      return '<text x="' + x.toFixed(1) + '" y="' + (h - 4) + '" text-anchor="' + anchor + '" fill="#a1a1aa" font-size="11">' + text + '</text>';
    };
    const mid = Math.floor((series.length - 1) / 2);
    chart.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' + bars + labelAt(0) + labelAt(mid) + labelAt(series.length - 1) + '</svg>';
  };

  function renderStrength() {
    const venue = account && account.venue;
    const result = scoreListing({venue: venue || {}, photoCount, eventCount});
    if ($('bdStrengthScore')) $('bdStrengthScore').textContent = result.percent + '%';
    if ($('bdStrengthFill')) $('bdStrengthFill').style.width = result.percent + '%';
    const list = $('bdStrengthList');
    if (!list) return;
    const doneLabel = {photos:'Photos', hours:'Hours', description:'Description', website:'Website', phone:'Phone', reservation:'Menu or reservation link', category:'Category', events:'Upcoming event'};
    list.innerHTML = result.items.map(item => '<li><span>' + esc(item.done ? doneLabel[item.id] : item.label) + '</span>' +
      (item.done ? '<span>Done</span>' : '<button type="button" class="bd-b bd-b-o" data-strength="' + esc(item.id) + '">' + esc(item.label) + '</button>') + '</li>').join('');
    list.querySelectorAll('[data-strength]').forEach(button => {
      button.addEventListener('click', () => {
        const item = result.items.find(row => row.id === button.dataset.strength);
        if (!item) return;
        jump(item.panel);
        if (item.field && $(item.field)) $(item.field).focus();
      });
    });
  }

  api.refresh = async function (user) {
    account = user || account;
    if (!account) return;
    if ($('bdGreeting')) $('bdGreeting').textContent = greeting(account.owner_name);
    if ($('bdSettingsPlan')) $('bdSettingsPlan').textContent = 'Current plan: ' + ((account.entitlements && account.entitlements.label) || 'Free') + '.';
    const venue = account.venue || {};
    if ($('bdPreviewName')) $('bdPreviewName').textContent = venue.name || account.venueName || 'Your Venue';
    if ($('bdPreviewMeta')) $('bdPreviewMeta').textContent = [titleCase(venue.type), venue.neighborhood || venue.city].filter(Boolean).join(' · ');
    if ($('bdMobileName')) $('bdMobileName').textContent = venue.name || account.venueName || 'Your venue';
    const thumb = $('bdMobileThumb');
    const photo = venue.display_photo && venue.display_photo.url ? venue.display_photo.url : (venue.cover_image_url || venue.image_url || '');
    if (thumb) {
      thumb.replaceChildren();
      if (photo && /^(https:\/\/|\/)/.test(photo)) { const img = document.createElement('img'); img.src = photo; img.alt = ''; thumb.appendChild(img); }
    }
    const url = venue.is_active ? publicUrl(venue) : '';
    if ($('bdShareUrl')) $('bdShareUrl').value = url;
    const canvas = $('bdShareQr');
    if (canvas && url && window.SLQR) window.SLQR.draw(canvas, url);
    if (!account.venue_id || !token()) { renderStrength(); return; }
    const q = '?venue_id=' + encodeURIComponent(account.venue_id);
    try {
      const [photos, events, reviews, promos, team] = await Promise.all([
        get('/photos' + q).catch(() => ({photos:[]})),
        get('/events' + q).catch(() => ({events:[]})),
        get('/reviews' + q).catch(() => ({reviews:[]})),
        get('/promos' + q).catch(() => ({promos:[]})),
        get('/team' + q).catch(() => ({members:[]})),
      ]);
      photoCount = Array.isArray(photos.photos) ? photos.photos.length : 0;
      if (!photoCount && (venue.cover_image_url || venue.image_url)) photoCount = 1;
      const upcoming = (events.events || []).filter(event => event && event.date && String(event.date).slice(0, 10) >= bostonToday());
      eventCount = upcoming.length;
      renderStrength();
      const reviewHost = $('bdOverviewReviews');
      if (reviewHost) {
        const rows = (reviews.reviews || []).slice(0, 3);
        reviewHost.innerHTML = rows.length ? rows.map(review => '<article class="bd-review"><strong>' + esc(review.user_display_name || review.username || 'Guest') + '</strong><p>' + esc(review.content || '') + '</p><button type="button" class="bd-b bd-b-o" data-reply="' + esc(review.id) + '">Reply</button><form hidden data-reply-form="' + esc(review.id) + '"><textarea maxlength="2000" required></textarea><button class="bd-b bd-b-g" type="submit">Send reply</button></form></article>').join('') : '<p>No reviews yet. When guests review this venue, they will show up here.</p>';
        reviewHost.querySelectorAll('[data-reply]').forEach(button => button.addEventListener('click', () => {
          const form = reviewHost.querySelector('[data-reply-form="' + button.dataset.reply + '"]');
          if (form) form.hidden = false;
        }));
        reviewHost.querySelectorAll('[data-reply-form]').forEach(form => form.addEventListener('submit', async event => {
          event.preventDefault();
          const content = form.querySelector('textarea').value.trim();
          if (!content) return;
          try {
            const response = await fetch('/api/business/reviews/' + encodeURIComponent(form.dataset.replyForm) + '/reply?venue_id=' + encodeURIComponent(account.venue_id), {
              method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + token()},
              body: JSON.stringify({content, expected_active_venue_id: account.venue_id})
            });
            if (!response.ok) throw new Error('Reply failed');
            form.outerHTML = '<p>Reply sent.</p>';
          } catch (_) { form.insertAdjacentHTML('beforeend', '<p>Could not send that reply.</p>'); }
        }));
      }
      const eventHost = $('bdOverviewEvents');
      if (eventHost) eventHost.innerHTML = upcoming.length ? upcoming.slice(0, 3).map(event => '<p><strong>' + esc(event.title) + '</strong><br>' + esc(formatEventWhen(event)) + '</p>').join('') : '<p>No upcoming events yet.</p>';
      const promoHost = $('bdOverviewPromos');
      if (promoHost) {
        const active = (promos.promos || []).filter(promo => promo && promo.is_active);
        promoHost.innerHTML = active.length ? active.slice(0, 3).map(promo => '<p>' + esc(promo.title) + '</p>').join('') : '<p>No active promotions.</p>';
      }
      const teamHost = $('bdOverviewTeam');
      if (teamHost) {
        const members = team.members || [];
        teamHost.innerHTML = members.length ? members.slice(0, 4).map(member => {
          const name = member.display_name || member.email || 'Teammate';
          return '<div class="bd-team-preview"><span class="bd-team-avatar" aria-hidden="true">' + esc(String(name).charAt(0).toUpperCase()) + '</span><span><strong>' + esc(name) + '</strong><small>' + esc(member.role || 'member') + '</small></span></div>';
        }).join('') : '<p>No teammates yet.</p>';
      }
    } catch (_) { renderStrength(); }
  };

  api.bind = function () {
    document.querySelectorAll('[data-panel-jump]').forEach(button => button.addEventListener('click', () => jump(button.dataset.panelJump)));
    const edit = $('bdEditListingBtn');
    if (edit) edit.addEventListener('click', () => jump('listing'));
    const invite = $('bdOverviewInvite');
    if (invite) invite.addEventListener('click', () => { jump('team'); const open = $('bdTeamInviteOpen'); if (open) open.click(); });
    const copy = $('bdCopyShare');
    if (copy) copy.addEventListener('click', async () => {
      const url = $('bdShareUrl') && $('bdShareUrl').value;
      if (!url) return;
      try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; }
      catch (_) { $('bdShareUrl').select(); }
    });
    const toggleMenu = () => {
      const side = $('bdSide');
      const menu = $('bdMenuBtn');
      const venueBtn = $('bdMobileVenue');
      const open = !side.classList.contains('bd-side-open');
      side.classList.toggle('bd-side-open', open);
      if (menu) menu.setAttribute('aria-expanded', String(open));
      if (venueBtn) venueBtn.setAttribute('aria-expanded', String(open));
    };
    if ($('bdMenuBtn')) $('bdMenuBtn').addEventListener('click', toggleMenu);
    if ($('bdMobileVenue')) $('bdMobileVenue').addEventListener('click', toggleMenu);
    document.querySelectorAll('.bd-tab').forEach(tab => tab.addEventListener('click', () => {
      const side = $('bdSide');
      if (side) side.classList.remove('bd-side-open');
      if ($('bdMenuBtn')) $('bdMenuBtn').setAttribute('aria-expanded', 'false');
      if ($('bdMobileVenue')) $('bdMobileVenue').setAttribute('aria-expanded', 'false');
    }));
  };
})(typeof window !== 'undefined' ? window : global);
