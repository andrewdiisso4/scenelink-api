/* SceneLink Admin Portal upgrade: brand sidebar, analytics, members, titles, shift notes, moderation,
   venue claims, venue editor and the staged CSV import. Uses window.SLAdminPortal (sl-admin-portal.js). */
(function () {
  'use strict';
  var P = window.SLAdminPortal;
  if (!P) return;
  var api = P.api, esc = P.esc, fmtNum = P.fmtNum, fmtDate = P.fmtDate;
  function toast(msg, type) { P.toast(msg, type); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function fail(err, what) { if (err && err.code === 'ADMIN_SESSION_CHANGED') return; toast((what ? what + ': ' : '') + (err && err.message ? err.message : 'Request failed'), 'error'); }
  function when(d) { if (!d) return '—'; var t = new Date(d); return isNaN(t) ? '—' : t.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; }
  function day(d) { if (!d) return '—'; var s = String(d).slice(0, 10); var t = new Date(s + 'T12:00:00'); return isNaN(t) ? s : t.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); }
  function empty(text) { return '<div class="ae-empty">' + esc(text) + '</div>'; }
  function loading() { return '<div class="loading-state"><div class="loading-spinner"></div></div>'; }
  function qs(o) { var p = new URLSearchParams(); Object.keys(o).forEach(function (k) { if (o[k] !== '' && o[k] != null) p.set(k, o[k]); }); var s = p.toString(); return s ? '?' + s : ''; }
  function venueLink(v) { return v && v.slug ? '<a class="ae-ext" href="/venues/' + encodeURIComponent(v.slug) + '" target="_blank" rel="noopener">' + esc(v.name || v.slug) + ' ↗</a>' : esc((v && v.name) || '—'); }
  function userName(u) { return u.display_name || u.username || u.email || 'Member'; }

  // ── Sidebar: icon-only collapse, closes the mobile menu after navigation ──
  (function sidebar() {
    var btn = $('#apCollapse');
    function apply(on) {
      document.body.classList.toggle('ap-collapsed', on);
      if (btn) { btn.setAttribute('aria-pressed', on ? 'true' : 'false'); btn.setAttribute('aria-label', on ? 'Expand sidebar' : 'Collapse sidebar'); btn.title = on ? 'Expand sidebar' : 'Collapse sidebar'; }
    }
    var saved = false; try { saved = localStorage.getItem('sl_admin_sidebar_collapsed') === '1'; } catch (_) {}
    apply(saved);
    if (btn) btn.addEventListener('click', function () { var on = !document.body.classList.contains('ap-collapsed'); apply(on); try { localStorage.setItem('sl_admin_sidebar_collapsed', on ? '1' : '0'); } catch (_) {} });
    $$('#adminSidebar [data-section]').forEach(function (a) { a.addEventListener('click', function () { var s = $('#adminSidebar'); if (s) s.classList.remove('open'); }); });
  })();

  // ── Inline SVG charts ──
  function chart(points, opts) {
    opts = opts || {};
    var W = 640, H = 170, L = 34, R = 10, T = 12, B = 26;
    var vals = points.map(function (p) { return Number(p.value) || 0; });
    var max = Math.max(1, Math.max.apply(null, vals));
    var n = points.length, step = n > 1 ? (W - L - R) / (n - 1) : 0;
    var x = function (i) { return L + (n > 1 ? i * step : (W - L - R) / 2); };
    var y = function (v) { return T + (H - T - B) * (1 - v / max); };
    var out = '<svg class="ae-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(opts.label || 'chart') + '">';
    out += '<defs><linearGradient id="aeFill' + (opts.id || '') + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e3bc54" stop-opacity=".35"/><stop offset="1" stop-color="#e3bc54" stop-opacity="0"/></linearGradient></defs>';
    [0, .5, 1].forEach(function (f) { var yy = T + (H - T - B) * f; out += '<line class="grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '"/><text x="' + (L - 6) + '" y="' + (yy + 4) + '" text-anchor="end">' + Math.round(max * (1 - f)) + '</text>'; });
    if (opts.bars) {
      var bw = Math.max(3, Math.min(26, (W - L - R) / Math.max(n, 1) * 0.6));
      points.forEach(function (p, i) { var v = Number(p.value) || 0; var cx = n > 1 ? x(i) : x(0); out += '<rect x="' + (cx - bw / 2) + '" y="' + y(v) + '" width="' + bw + '" height="' + Math.max(0, H - B - y(v)) + '" rx="3" fill="#e3bc54" opacity=".85"><title>' + esc(p.label + ': ' + v) + '</title></rect>'; });
    } else {
      var line = points.map(function (p, i) { return x(i) + ',' + y(Number(p.value) || 0); }).join(' ');
      out += '<polygon fill="url(#aeFill' + (opts.id || '') + ')" points="' + L + ',' + (H - B) + ' ' + line + ' ' + x(n - 1) + ',' + (H - B) + '"/>';
      out += '<polyline fill="none" stroke="#f2d17b" stroke-width="2.4" stroke-linejoin="round" points="' + line + '"/>';
      points.forEach(function (p, i) { out += '<circle cx="' + x(i) + '" cy="' + y(Number(p.value) || 0) + '" r="3" fill="#f2d17b"><title>' + esc(p.label + ': ' + p.value) + '</title></circle>'; });
    }
    if (n) {
      out += '<text x="' + x(0) + '" y="' + (H - 6) + '" text-anchor="start">' + esc(points[0].label) + '</text>';
      if (n > 1) out += '<text x="' + x(n - 1) + '" y="' + (H - 6) + '" text-anchor="end">' + esc(points[n - 1].label) + '</text>';
    }
    return out + '</svg>';
  }
  function shortDay(d) { var t = new Date(String(d).slice(0, 10) + 'T12:00:00'); return isNaN(t) ? String(d) : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
  function rankList(rows, label, empty_) {
    if (!rows || !rows.length) return '<p class="text-muted">' + esc(empty_) + '</p>';
    return '<ol class="ae-list">' + rows.map(function (r) { return '<li><span>' + label(r) + '</span><b>' + fmtNum(r.n) + '</b></li>'; }).join('') + '</ol>';
  }

  // ── Analytics ──
  var analyticsDays = 7, analyticsRead = 0;
  function loadAnalytics() {
    var body = $('#analyticsBody'); if (!body) return;
    var read = ++analyticsRead;
    body.innerHTML = loading();
    api('/admin/analytics?days=' + analyticsDays).then(function (a) {
      if (read !== analyticsRead) return;
      var act = a.active || {}, s = a.searches || {};
      var kpi = function (v, l) { return '<div class="ae-kpi"><b>' + fmtNum(v) + '</b><span>' + esc(l) + '</span></div>'; };
      var html = '<div class="ae-kpis">' + kpi(act.dau, 'Daily active (24h)') + kpi(act.wau, 'Weekly active (7d)') + kpi(act.mau, 'Monthly active (30d)') + kpi(a.signups_total, 'Sign-ups, last ' + a.days + ' days') + kpi(s.total, 'Searches · ' + fmtNum(s.zero) + ' with no results') + kpi(a.concierge && a.concierge.total, 'Concierge questions') + kpi(a.website_clicks && a.website_clicks.total, 'Website click-throughs') + '</div>';
      var hasEvents = Object.keys(a.events || {}).length > 0;
      if (!hasEvents) html += '<p class="text-muted" style="margin-top:12px">No tracked events in this range yet. First-party tracking starts with this release; sign-ups below come straight from the users table.</p>';
      html += '<div class="ae-grid">';
      html += '<div class="ae-card"><h3>Active users per day</h3>' + chart((a.daily_active || []).map(function (d) { return { label: shortDay(d.day), value: d.active }; }), { label: 'Daily active users', id: 'dau' }) + '</div>';
      html += '<div class="ae-card"><h3>Sign-ups per day</h3>' + chart((a.daily_signups || []).map(function (d) { return { label: shortDay(d.day), value: d.signups }; }), { label: 'Sign-ups per day', bars: true, id: 'su' }) + '</div>';
      html += '<div class="ae-card"><h3>Concierge questions per day</h3>' + chart(((a.concierge && a.concierge.daily) || []).map(function (d) { return { label: shortDay(d.day), value: d.asks }; }), { label: 'Concierge questions per day', bars: true, id: 'cc' }) + '</div>';
      html += '<div class="ae-card"><h3>Top viewed venues</h3>' + rankList(a.top_viewed, venueLink, 'No venue views tracked yet.') + '</div>';
      html += '<div class="ae-card"><h3>Top saved venues</h3>' + rankList(a.top_saved, venueLink, 'No saves in this range.') + '</div>';
      html += '<div class="ae-card"><h3>Searches with no results</h3>' + rankList(a.zero_result_searches, function (r) { return '“' + esc(r.query || '') + '”'; }, 'No zero-result searches.') + '</div>';
      html += '<div class="ae-card"><h3>Website click-throughs</h3>' + rankList(a.website_clicks && a.website_clicks.top, venueLink, 'No click-throughs tracked yet.') + '</div>';
      html += '</div><p class="text-muted" style="margin-top:12px">Updated ' + when(a.generated_at) + '. Events store a user id or an anonymous session id only; search text containing an email or phone number is dropped.</p>';
      body.innerHTML = html;
    }).catch(function (err) { if (read === analyticsRead) body.innerHTML = empty('Analytics could not load: ' + (err.message || 'error')); fail(err); });
  }
  $$('#section-analytics [data-days]').forEach(function (b) {
    b.addEventListener('click', function () { analyticsDays = Number(b.dataset.days) === 30 ? 30 : 7; $$('#section-analytics [data-days]').forEach(function (x) { var on = x === b; x.classList.toggle('is-on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); }); loadAnalytics(); });
  });

  // ── Drawers (shared) ──
  var openDrawer = null, lastFocus = null;
  function showDrawer(id) {
    var ov = document.getElementById(id); if (!ov) return null;
    lastFocus = document.activeElement; ov.hidden = false; openDrawer = ov; document.body.style.overflow = 'hidden';
    var d = $('.ae-drawer', ov); setTimeout(function () { d.focus(); }, 0); return d;
  }
  function hideDrawer(force) {
    if (!openDrawer) return;
    if (!force && openDrawer.id === 'venueEditor' && editor && dirtyCount() && !window.confirm('Discard unsaved venue changes?')) return;
    openDrawer.hidden = true; openDrawer = null; document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  ['venueEditor', 'userDrawer'].forEach(function (id) { var ov = document.getElementById(id); if (ov) ov.addEventListener('click', function (e) { if (e.target === ov) hideDrawer(); }); });
  document.addEventListener('keydown', function (e) {
    if (!openDrawer) return;
    if (e.key === 'Escape') { e.preventDefault(); if (openDrawer.id === 'venueEditor' && $('.ae-confirm', openDrawer)) { $('.ae-confirm', openDrawer).remove(); return; } hideDrawer(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && openDrawer.id === 'venueEditor') { e.preventDefault(); reviewChanges(); }
    if (e.key === 'Tab') {
      var f = $$('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]', openDrawer).filter(function (x) { return x.offsetParent !== null; });
      if (!f.length) return; var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  // ── Member drawer ──
  var titleCache = null;
  function getTitles() { return titleCache ? Promise.resolve(titleCache) : api('/admin/titles').then(function (r) { titleCache = r.titles || []; return titleCache; }); }
  function openUser(id) {
    var d = showDrawer('userDrawer'); if (!d) return;
    d.innerHTML = '<div class="ae-dhead"><h2 id="userDrawerTitle">Member</h2><button type="button" class="btn btn-ghost btn-sm ae-close" data-close aria-label="Close">✕</button></div><div class="ae-dbody">' + loading() + '</div>';
    $('[data-close]', d).addEventListener('click', function () { hideDrawer(true); });
    Promise.all([api('/admin/users/' + encodeURIComponent(id) + '/detail'), getTitles().catch(function () { return []; })]).then(function (res) { renderUser(d, res[0], res[1]); }).catch(function (err) { var b = $('.ae-dbody', d); if (!b) return; b.innerHTML = empty('Could not load this member: ' + err.message); fail(err); });
  }
  var ROLE_ORDER = ['user', 'business', 'moderator', 'admin'];
  var ROLE_NAMES = { user: 'Member (user)', business: 'Business (venue owner)', moderator: 'Moderator', admin: 'Admin' };
  var ROLE_HELP = {
    user: 'A regular member account.',
    business: 'Marks this member as a venue owner. Venue access itself is approved through Venue Claims; this label does not grant admin tools.',
    moderator: 'Can use the moderation queue, reports and review hiding, and suspend members. Cannot change roles, titles or admin settings.',
    admin: 'Full admin portal access, including role changes and settings.'
  };
  function roleCard(r, u, self, me) {
    var viewerModerator = P.me && P.me() && P.me().role === "moderator";
    var current = u.role || 'user';
    var owner = r.venue_owner;
    var html = '<div class="ae-card" style="margin-top:12px" id="udRoleCard"><h3>Role</h3>';
    html += '<p class="ae-role-now">Current role: ' + (P.roleChip ? P.roleChip({ role: current, venue_owner: !!(owner && owner.status === 'active') }) : esc(current)) + '</p>';
    if (owner) html += '<p class="text-muted">Business account for ' + esc(owner.matched_venue_name || owner.venue_name || 'a venue') + ': ' + esc(owner.status || 'unknown') + (owner.status === 'active' ? ' (approved venue owner)' : '') + '.</p>';
    if (viewerModerator) return html + '<p class="text-muted">Only admins can change roles.</p></div>';
    if (self) return html + '<p class="text-muted">This is your account. You cannot change your own role.</p></div>';
    html += '<div class="ae-form"><label>New role<select class="form-select" id="udRole" aria-label="New role">' + ROLE_ORDER.map(function (x) { return '<option value="' + x + '"' + (x === current ? ' selected' : '') + '>' + esc(ROLE_NAMES[x]) + '</option>'; }).join('') + '</select></label>';
    html += '<p class="text-muted" id="udRoleHelp">' + esc(ROLE_HELP[current] || '') + '</p>';
    html += '<label>Reason (required, recorded in the audit log)<textarea class="form-input" id="udRoleReason" rows="2" maxlength="500"></textarea></label>';
    html += '<div class="flex gap-8"><button type="button" class="btn btn-primary btn-sm" id="udRoleSave">Change role</button></div></div>';
    if (current === 'admin' && r.active_admins != null && r.active_admins <= 1) html += '<p class="text-muted">This is the last admin, so this role cannot be removed.</p>';
    return html + '</div>';
  }
  function confirmDialog(opts) {
    return new Promise(function (resolve) {
      var prev = document.activeElement;
      var ov = document.createElement('div');
      ov.className = 'ae-confirm-overlay';
      ov.innerHTML = '<div class="ae-confirm" role="alertdialog" aria-modal="true" aria-labelledby="aeConfirmTitle" aria-describedby="aeConfirmText"><h3 id="aeConfirmTitle">' + esc(opts.title) + '</h3><p id="aeConfirmText">' + esc(opts.text) + '</p><div class="ae-confirm-actions"><button type="button" class="btn btn-secondary btn-sm" data-cancel>Cancel</button><button type="button" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + ' btn-sm" data-ok>' + esc(opts.ok || 'Confirm') + '</button></div></div>';
      function done(v) { ov.remove(); document.removeEventListener('keydown', key, true); if (prev && prev.focus) try { prev.focus(); } catch (_) {} resolve(v); }
      function key(e) { if (e.key === 'Escape') { e.stopPropagation(); done(false); } }
      ov.addEventListener('click', function (e) { if (e.target === ov || e.target.closest('[data-cancel]')) done(false); else if (e.target.closest('[data-ok]')) done(true); });
      document.addEventListener('keydown', key, true);
      document.body.appendChild(ov);
      ov.querySelector('[data-ok]').focus();
    });
  }
  function renderUser(d, r, titles) {
    var u = r.user, a = r.activity || {}, me = P.me && P.me();
    var self = me && me.id === u.id;
    var chips = (P.roleChip ? P.roleChip({ role: u.role, venue_owner: !!(r.venue_owner && r.venue_owner.status === 'active') }) : '<span class="chip">' + esc(u.role || 'user') + '</span>') + (r.title ? ' <span class="chip title-chip' + (r.title.source === 'override' ? ' title-override' : '') + '" data-drawer-title>' + esc((r.title.icon ? r.title.icon + ' ' : '') + r.title.name) + '</span>' : '') + (u.is_suspended ? ' <span class="chip bad">Suspended</span>' : ' <span class="chip good">Active</span>') + (u.email_verified_at ? '' : ' <span class="chip warn">Email unverified</span>');
    var stat = function (v, l) { return '<div class="ae-kpi"><b>' + (v == null ? '—' : fmtNum(v)) + '</b><span>' + esc(l) + '</span></div>'; };
    var html = '<div class="ae-dhead"><div><h2 id="userDrawerTitle">' + esc(userName(u)) + '</h2><div class="text-muted">' + esc(u.email || '') + (u.username ? ' · @' + esc(u.username) : '') + '</div><div class="ae-chips" style="margin-top:8px">' + chips + '</div></div><button type="button" class="btn btn-ghost btn-sm ae-close" data-close aria-label="Close">✕</button></div><div class="ae-dbody">';
    html += '<div class="ae-kpis">' + stat(a.checkins, 'Check-ins') + stat(a.distinct_venues, 'Venues visited') + stat(a.reviews, 'Reviews') + stat(a.posts, 'Posts') + stat(a.favorites, 'Saved venues') + stat(a.reports_against, 'Reports against') + '</div>';
    html += '<p class="text-muted" style="margin-top:10px">Joined ' + when(u.created_at) + (a.last_seen ? ' · last active ' + when(a.last_seen) : '') + '</p>';
    html += '<div class="ae-card" style="margin-top:12px"><h3>Title</h3><p>' + (r.title ? esc((r.title.icon || '') + ' ' + r.title.name) + ' <span class="text-muted">(' + (r.title.source === 'override' ? 'set by an admin' : 'earned') + ')</span>' : '<span class="text-muted">No title</span>') + '</p>' + (P.me && P.me() && P.me().role === "moderator" ? '' : '<div class="filter-bar"><select class="form-select" id="udTitle" aria-label="Title override"><option value="">Automatic (earned)</option>' + titles.map(function (t) { return '<option value="' + t.id + '"' + (Number(u.title_override_id) === Number(t.id) ? ' selected' : '') + '>' + esc((t.icon || '') + ' ' + t.name) + '</option>'; }).join('') + '</select><button type="button" class="btn btn-secondary btn-sm" id="udTitleSave">Save title</button></div>') + '</div>';
    html += roleCard(r, u, self, me);
    html += '<div class="ae-card" style="margin-top:12px"><h3>Badges</h3>' + ((r.badges || []).length ? '<div class="ae-chips">' + r.badges.map(function (b) { return '<span class="chip gold" title="Granted ' + esc(when(b.granted_at)) + '">' + esc(b.badge) + '</span>'; }).join('') + '</div>' : '<p class="text-muted">No badges.</p>') + '</div>';
    var isMod = !!(me && me.role === 'moderator');
    var signoutBtn = isMod ? '' : '<button type="button" class="btn btn-secondary btn-sm" id="udSignout">Force sign-out</button>';
    html += '<div class="ae-card" style="margin-top:12px"><h3>Account access</h3>';
    if (isMod && !self && ['admin', 'moderator'].includes(u.role)) html += '<p class="text-muted">Moderators cannot suspend admins or other moderators.</p>';
    else if (self) html += '<p class="text-muted">This is your account. Suspension and sign-out actions are disabled for yourself.</p>';
    else if (u.role === 'admin') html += '<p class="text-muted">Admins cannot be suspended here. Remove admin access first.</p>' + signoutBtn + '';
    else if (u.is_suspended) html += '<p>Suspended ' + when(u.suspended_at) + '. Reason: ' + esc(u.suspended_reason || '—') + '</p><div class="ae-form"><label>Note for unsuspending (optional)<input class="form-input" id="udReason" maxlength="500"></label><div class="flex gap-8"><button type="button" class="btn btn-primary btn-sm" id="udUnsuspend">Unsuspend</button>' + signoutBtn + '</div></div>';
    else html += '<div class="ae-form"><label>Reason (required, recorded in the audit log)<textarea class="form-input" id="udReason" rows="2" maxlength="500"></textarea></label><p class="text-muted">Suspension blocks sign-in and posting and ends every active session.</p><div class="flex gap-8"><button type="button" class="btn btn-danger btn-sm" id="udSuspend">Suspend</button>' + signoutBtn + '</div></div>';
    html += '</div><div class="ae-card" style="margin-top:12px"><h3>Admin history</h3>' + auditList(r.audit) + '</div></div>';
    d.innerHTML = html;
    $('[data-close]', d).addEventListener('click', function () { hideDrawer(true); });
    var act = function (path, body, msg, ask) {
      if (ask && !window.confirm(ask)) return;
      api('/admin/users/' + encodeURIComponent(u.id) + path, { method: path === '/title' ? 'PUT' : 'POST', body: body }).then(function (res) {
        toast(msg, 'success');
        if (path === '/title' && P.updateUserRow) P.updateUserRow(u.id, { title: res && res.title ? res.title : null });
        openUser(u.id); if (P.reloadUsers) P.reloadUsers();
      }).catch(function (e) { fail(e); });
    };
    var b;
    if ((b = $('#udTitleSave', d))) b.addEventListener('click', function () { var v = $('#udTitle', d).value; act('/title', { title_id: v ? Number(v) : null }, 'Title saved'); });
    var roleSel = $('#udRole', d);
    if (roleSel) {
      roleSel.addEventListener('change', function () { var h = $('#udRoleHelp', d); if (h) h.textContent = ROLE_HELP[roleSel.value] || ''; });
      $('#udRoleSave', d).addEventListener('click', function () {
        var next = roleSel.value, reason = $('#udRoleReason', d).value.trim(), current = u.role || 'user';
        if (next === current) { toast('Choose a different role first', 'error'); return; }
        if (!reason) { toast('Add a reason before changing the role', 'error'); $('#udRoleReason', d).focus(); return; }
        var go = function () {
          api('/admin/users/' + encodeURIComponent(u.id) + '/role', { method: 'PUT', body: { role: next, reason: reason } }).then(function (res) {
            toast(userName(u) + ' is now ' + (ROLE_NAMES[res.role] || res.role), 'success');
            if (P.updateUserRow) P.updateUserRow(u.id, { role: res.role });
            openUser(u.id); if (P.reloadUsers) P.reloadUsers();
          }).catch(function (e) { fail(e); });
        };
        if (next === 'admin' || next === 'moderator') {
          confirmDialog({ title: next === 'admin' ? 'Make ' + userName(u) + ' an admin?' : 'Make ' + userName(u) + ' a moderator?', text: next === 'admin' ? 'Admins can manage every part of the admin portal, including changing roles and settings. Only continue if you trust this member.' : 'Moderators can review reports, hide or remove posts, comments and reviews, and suspend members. They cannot change roles or admin settings.', ok: next === 'admin' ? 'Grant admin' : 'Grant moderator', danger: next === 'admin' }).then(function (ok) { if (ok) go(); });
        } else go();
      });
    }
    if ((b = $('#udSuspend', d))) b.addEventListener('click', function () { var reason = $('#udReason', d).value.trim(); if (!reason) { toast('Add a reason before suspending', 'error'); $('#udReason', d).focus(); return; } act('/suspend', { reason: reason }, 'Member suspended', 'Suspend ' + userName(u) + '? They will be signed out and cannot sign in or post.'); });
    if ((b = $('#udUnsuspend', d))) b.addEventListener('click', function () { act('/unsuspend', { reason: $('#udReason', d).value.trim() || null }, 'Member unsuspended', 'Unsuspend ' + userName(u) + '?'); });
    if ((b = $('#udSignout', d))) b.addEventListener('click', function () { act('/force-signout', {}, 'Sessions ended', 'Sign ' + userName(u) + ' out of every device?'); });
  }
  function auditList(rows) {
    if (!rows || !rows.length) return '<p class="text-muted">No admin actions recorded yet.</p>';
    return '<ul class="ae-list ae-hist">' + rows.map(function (e) { var det = e.details && (e.details.reason || e.details.note) ? ' · ' + esc(e.details.reason || e.details.note) : ''; if (e.action === 'user.role_change' && e.details) det = ' · ' + esc((e.details.from || 'user') + ' → ' + (e.details.to || '')) + det; return '<li><span><b>' + esc(e.action) + '</b>' + det + '<br><span class="text-muted">' + esc(e.admin_name || e.admin_email || e.admin_via || 'admin') + '</span></span><span class="text-muted">' + when(e.created_at) + '</span></li>'; }).join('') + '</ul>';
  }

  // ── User titles ──
  function loadTitles() {
    var body = $('#titlesBody'); if (!body) return;
    body.innerHTML = loading();
    api('/admin/titles').then(function (r) {
      titleCache = r.titles || [];
      var metrics = r.metrics || ['checkins', 'reviews', 'points'];
      var row = function (t) {
        return '<tr data-title-id="' + (t.id || '') + '"><td><input class="form-input" name="icon" value="' + esc(t.icon || '') + '" maxlength="8" aria-label="Icon" style="width:58px"></td><td><input class="form-input" name="name" value="' + esc(t.name || '') + '" maxlength="40" aria-label="Title name"></td><td><select class="form-select" name="metric" aria-label="Metric">' + metrics.map(function (m) { return '<option value="' + m + '"' + (t.metric === m ? ' selected' : '') + '>' + esc(m) + '</option>'; }).join('') + '</select></td><td><input class="form-input" type="number" name="threshold" min="0" max="100000" value="' + Number(t.threshold || 0) + '" aria-label="Threshold" style="width:96px"></td><td><input class="form-input" type="number" name="sort_order" min="0" max="1000" value="' + Number(t.sort_order || 0) + '" aria-label="Sort order" style="width:76px"></td><td><input type="checkbox" name="is_active"' + (t.is_active !== false ? ' checked' : '') + ' aria-label="Active"></td><td class="num">' + (t.id ? fmtNum(t.override_count || 0) : '—') + '</td><td class="ae-col-edit"><button type="button" class="btn btn-primary btn-xs" data-save>' + (t.id ? 'Save' : 'Add') + '</button> ' + (t.id ? '<button type="button" class="btn btn-ghost btn-xs" data-del>Delete</button>' : '<button type="button" class="btn btn-ghost btn-xs" data-cancel>Cancel</button>') + '</td></tr>';
      };
      body.innerHTML = '<div class="table-wrap"><table><thead><tr><th>Icon</th><th>Name</th><th>Counts</th><th>Reached at</th><th>Order</th><th>Active</th><th class="num">Overrides</th><th></th></tr></thead><tbody id="titlesTbody">' + (titleCache.length ? titleCache.map(row).join('') : '') + '</tbody></table></div><p class="text-muted">Members earn the highest active rung whose threshold they reach (check-ins count distinct venues). Profiles show the title next to the username.</p>';
      var tb = $('#titlesTbody');
      var wire = function (tr) {
        var id = tr.dataset.titleId;
        var val = function () { return { icon: $('[name=icon]', tr).value.trim() || null, name: $('[name=name]', tr).value.trim(), metric: $('[name=metric]', tr).value, threshold: Number($('[name=threshold]', tr).value), sort_order: Number($('[name=sort_order]', tr).value), is_active: $('[name=is_active]', tr).checked }; };
        $('[data-save]', tr).addEventListener('click', function () { var b = val(); if (!b.name) { toast('Name is required', 'error'); return; } api('/admin/titles' + (id ? '/' + id : ''), { method: id ? 'PATCH' : 'POST', body: b }).then(function () { toast('Title saved', 'success'); loadTitles(); }).catch(function (e) { fail(e); }); });
        var del = $('[data-del]', tr); if (del) del.addEventListener('click', function () { if (!window.confirm('Delete this title? Members with it as an override go back to their earned title.')) return; api('/admin/titles/' + id, { method: 'DELETE' }).then(function () { toast('Title deleted', 'success'); loadTitles(); }).catch(function (e) { fail(e); }); });
        var c = $('[data-cancel]', tr); if (c) c.addEventListener('click', function () { tr.remove(); });
      };
      $$('tr', tb).forEach(wire);
      var nb = $('#titleNewBtn'); if (nb) nb.onclick = function () { tb.insertAdjacentHTML('beforeend', row({ metric: 'checkins', threshold: 0, sort_order: (titleCache.length + 1) * 10 })); var tr = tb.lastElementChild; wire(tr); $('[name=name]', tr).focus(); };
    }).catch(function (err) { body.innerHTML = empty('Titles could not load: ' + err.message); fail(err); });
  }

  // ── Shift notes ──
  function F(form, name) { return form.querySelector('[name="' + name + '"]'); }
  function noteFilters() { var f = $('#notesFilter'); if (!f) return {}; return { tag: F(f, 'tag').value, from: F(f, 'from').value, to: F(f, 'to').value, q: F(f, 'q').value.trim() }; }
  function loadNotes() {
    var body = $('#notesBody'); if (!body) return;
    body.innerHTML = loading();
    api('/admin/notes' + qs(noteFilters())).then(function (r) {
      var notes = r.notes || [];
      body.innerHTML = notes.length ? notes.map(function (n) {
        var link = n.venue_id ? ' · venue: ' + venueLink({ slug: n.venue_slug, name: n.venue_name }) : '';
        if (n.user_id) link += ' · member: <button type="button" class="btn btn-ghost btn-xs" data-open-user="' + esc(n.user_id) + '">' + esc(n.user_display_name || n.user_username || 'open') + '</button>';
        return '<article class="ae-note' + (n.pinned ? ' is-pinned' : '') + '" data-note-id="' + esc(n.id) + '"><div class="ae-note-meta">' + (n.pinned ? '<span class="chip gold">📌 Pinned</span>' : '') + '<span class="chip">' + esc(n.tag) + '</span><strong>' + esc(day(n.note_date)) + '</strong>' + link + '</div><p>' + esc(n.body) + '</p><div class="ae-note-meta"><span>By ' + esc(n.author_name || n.author_label || n.author_email || 'admin') + ' · ' + when(n.created_at) + (n.updated_at && n.updated_at !== n.created_at ? ' · edited ' + when(n.updated_at) : '') + '</span><span style="margin-left:auto"></span><button type="button" class="btn btn-ghost btn-xs" data-pin>' + (n.pinned ? 'Unpin' : 'Pin') + '</button><button type="button" class="btn btn-ghost btn-xs" data-edit>Edit</button><button type="button" class="btn btn-ghost btn-xs" data-del>Delete</button></div></article>';
      }).join('') : empty('No shift notes match. Use “New note” to leave one for the next shift.');
      notes.forEach(function (n) {
        var el = body.querySelector('[data-note-id="' + n.id + '"]'); if (!el) return;
        $('[data-pin]', el).addEventListener('click', function () { api('/admin/notes/' + n.id, { method: 'PATCH', body: { pinned: !n.pinned } }).then(loadNotes).catch(function (e) { fail(e); }); });
        $('[data-del]', el).addEventListener('click', function () { if (window.confirm('Delete this note?')) api('/admin/notes/' + n.id, { method: 'DELETE' }).then(function () { toast('Note deleted', 'success'); loadNotes(); }).catch(function (e) { fail(e); }); });
        $('[data-edit]', el).addEventListener('click', function () { composer(n); });
        var ou = $('[data-open-user]', el); if (ou) ou.addEventListener('click', function () { openUser(ou.dataset.openUser); });
      });
    }).catch(function (err) { body.innerHTML = empty('Notes could not load: ' + err.message); fail(err); });
  }
  function composer(n) {
    var box = $('#notesComposer'); if (!box) return;
    n = n || {};
    var today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    box.hidden = false;
    box.innerHTML = '<form class="ae-card ae-form" id="noteForm" style="margin-bottom:14px"><h3>' + (n.id ? 'Edit note' : 'New note') + '</h3><div class="ae-row2"><label>Date<input class="form-input" type="date" name="note_date" value="' + esc(String(n.note_date || today).slice(0, 10)) + '" required></label><label>Tag<select class="form-select" name="tag">' + ['ops', 'bug', 'venue', 'user', 'other'].map(function (t) { return '<option' + ((n.tag || 'ops') === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></label></div><label>Note<textarea class="form-input" name="body" rows="4" maxlength="4000" required>' + esc(n.body || '') + '</textarea></label><div class="ae-row2"><label>Link a venue (optional)<input class="form-input" name="venue_q" placeholder="Search venues" value="' + esc(n.venue_name || '') + '" autocomplete="off"><input type="hidden" name="venue_id" value="' + esc(n.venue_id || '') + '"></label><label>Link a member (optional)<input class="form-input" name="user_q" placeholder="Search members" value="' + esc(n.user_display_name || n.user_username || '') + '" autocomplete="off"><input type="hidden" name="user_id" value="' + esc(n.user_id || '') + '"></label></div><ul class="ae-results" id="noteLinkResults"></ul><label class="ae-inline"><input type="checkbox" name="pinned"' + (n.pinned ? ' checked' : '') + '> Pin this note</label><div class="flex gap-8"><button class="btn btn-primary btn-sm" type="submit">' + (n.id ? 'Save note' : 'Add note') + '</button><button class="btn btn-ghost btn-sm" type="button" data-cancel>Cancel</button></div></form>';
    var f = $('#noteForm'), results = $('#noteLinkResults');
    var search = function (kind) {
      var q = F(f, kind + '_q').value.trim(); F(f, kind + '_id').value = '';
      if (q.length < 2) { results.innerHTML = ''; return; }
      var req = kind === 'venue' ? api('/admin/venues/lookup?q=' + encodeURIComponent(q)).then(function (r) { return (r.venues || []).map(function (v) { return { id: v.id, label: v.name + (v.neighborhood ? ' · ' + v.neighborhood : '') }; }); }) : api('/admin/users/directory?limit=6&q=' + encodeURIComponent(q)).then(function (r) { return (r.users || []).map(function (u) { return { id: u.id, label: userName(u) + (u.email ? ' · ' + u.email : '') }; }); });
      req.then(function (list) { results.innerHTML = list.slice(0, 6).map(function (x) { return '<li><span>' + esc(x.label) + '</span><button type="button" class="btn btn-ghost btn-xs" data-pick="' + esc(x.id) + '" data-label="' + esc(x.label) + '" data-kind="' + kind + '">Link</button></li>'; }).join(''); $$('[data-pick]', results).forEach(function (b) { b.addEventListener('click', function () { F(f, b.dataset.kind + '_id').value = b.dataset.pick; F(f, b.dataset.kind + '_q').value = b.dataset.label; results.innerHTML = ''; }); }); }).catch(function () {});
    };
    var t1, t2;
    F(f, 'venue_q').addEventListener('input', function () { clearTimeout(t1); t1 = setTimeout(function () { search('venue'); }, 250); });
    F(f, 'user_q').addEventListener('input', function () { clearTimeout(t2); t2 = setTimeout(function () { search('user'); }, 250); });
    $('[data-cancel]', f).addEventListener('click', function () { box.hidden = true; box.innerHTML = ''; });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = { note_date: F(f, 'note_date').value, tag: F(f, 'tag').value, body: F(f, 'body').value.trim(), pinned: F(f, 'pinned').checked, venue_id: F(f, 'venue_q').value.trim() ? (F(f, 'venue_id').value || undefined) : null, user_id: F(f, 'user_q').value.trim() ? (F(f, 'user_id').value || undefined) : null };
      if (!body.body) { toast('Write a note first', 'error'); return; }
      api('/admin/notes' + (n.id ? '/' + n.id : ''), { method: n.id ? 'PATCH' : 'POST', body: body }).then(function () { toast('Note saved', 'success'); box.hidden = true; box.innerHTML = ''; loadNotes(); }).catch(function (err) { fail(err); });
    });
    F(f, 'body').focus();
  }
  (function wireNotes() { var f = $('#notesFilter'); if (f) f.addEventListener('submit', function (e) { e.preventDefault(); loadNotes(); }); var b = $('#noteNewBtn'); if (b) b.addEventListener('click', function () { composer(null); }); })();

  // ── Moderation ──
  function loadModeration() {
    var body = $('#moderationBody'); if (!body) return;
    body.innerHTML = loading();
    var status = ($('#moderationFilter') || {}).value || 'open';
    api('/admin/moderation?status=' + encodeURIComponent(status)).then(function (r) {
      if ($('#moderationThreshold')) $('#moderationThreshold').value = r.threshold;
      var items = r.items || [];
      var badge = $('#sb-moderation-count'); if (badge && status === 'open') { badge.textContent = items.length || ''; badge.style.display = items.length ? '' : 'none'; }
      body.innerHTML = items.length ? items.map(function (it, i) {
        var kind = it.kind === 'photo' ? 'Photo post' : it.kind === 'post' ? 'Post' : it.kind === 'review' ? 'Review' : 'Comment';
        var state = !it.exists ? '<span class="chip">Already removed</span>' : it.is_hidden ? '<span class="chip warn">Hidden</span>' : '<span class="chip good">Visible</span>';
        return '<article class="ae-mod" data-i="' + i + '">' + (it.image_url ? '<img src="' + esc(it.image_url) + '" alt="Reported photo" loading="lazy" referrerpolicy="no-referrer">' : '<div></div>') + '<div><div class="ae-chips"><span class="chip gold">' + kind + '</span>' + state + '<span class="chip ' + (it.reporter_count >= r.threshold ? 'bad' : '') + '">' + fmtNum(it.reporter_count) + ' reporter' + (it.reporter_count === 1 ? '' : 's') + '</span>' + (it.has_open ? '' : '<span class="chip">Resolved</span>') + '</div><div class="ae-excerpt">' + esc(it.excerpt || '(no text)') + '</div><div class="text-muted">By ' + esc(it.author_display_name || it.author_username || 'unknown') + ' · reasons: ' + esc((it.reasons || []).filter(Boolean).join(', ') || '—') + ' · last report ' + when(it.last_reported_at) + '</div></div><div class="ae-actions">' + (it.exists && it.is_hidden ? '<button type="button" class="btn btn-secondary btn-sm" data-act="restore">Restore</button>' : '') + (it.exists ? '<button type="button" class="btn btn-danger btn-sm" data-act="remove">Remove</button>' : '') + (it.has_open ? '<button type="button" class="btn btn-ghost btn-sm" data-act="dismiss">Dismiss</button>' : '') + '</div></article>';
      }).join('') : empty(status === 'open' ? 'Nothing waiting. Reported posts, photos, reviews, owner replies and comments appear here.' : 'No reports in this view.');
      $$('.ae-mod', body).forEach(function (el) {
        var it = items[Number(el.dataset.i)];
        $$('[data-act]', el).forEach(function (b) {
          b.addEventListener('click', function () {
            var a = b.dataset.act;
            var ask = a === 'remove' ? 'Remove this ' + it.target_type + '? Posts and comments are deleted; reviews and owner replies are hidden.' : a === 'restore' ? 'Restore this ' + it.target_type + ' and dismiss its reports?' : 'Dismiss these reports and keep the content visible?';
            if (!window.confirm(ask)) return;
            api('/admin/moderation/' + it.target_type + '/' + it.target_id, { method: 'POST', body: { action: a } }).then(function () { toast('Done', 'success'); loadModeration(); }).catch(function (e) { fail(e); });
          });
        });
      });
    }).catch(function (err) { body.innerHTML = empty('Moderation queue could not load: ' + err.message); fail(err); });
  }
  (function wireModeration() {
    var f = $('#moderationFilter'); if (f) f.addEventListener('change', loadModeration);
    var s = $('#moderationThresholdSave'); if (s) s.addEventListener('click', function () { var v = Number($('#moderationThreshold').value); if (!(v >= 1 && v <= 100)) { toast('Choose a threshold from 1 to 100', 'error'); return; } api('/admin/moderation/settings', { method: 'PUT', body: { auto_hide_threshold: v } }).then(function () { toast('Auto-hide threshold saved', 'success'); }).catch(function (e) { fail(e); }); });
  })();

  // ── Venue claims ──
  function loadClaims() {
    var body = $('#claimsBody'); if (!body) return;
    body.innerHTML = loading();
    var status = ($('#claimsFilter') || {}).value || 'pending';
    api('/admin/claims?status=' + status).then(function (r) {
      var claims = r.claims || [];
      var badge = $('#sb-claims-count'), pending = (r.counts || {}).pending || 0; if (badge) { badge.textContent = pending || ''; badge.style.display = pending ? '' : 'none'; }
      body.innerHTML = claims.length ? '<div class="table-wrap"><table><thead><tr><th>Business account</th><th>Claimed venue</th><th>Matched listing</th><th>Status</th><th>Submitted</th><th></th></tr></thead><tbody>' + claims.map(function (c, i) {
        var st = c.status === 'pending' ? '<span class="chip warn">Pending</span>' : c.status === 'active' ? '<span class="chip good">Approved</span>' : '<span class="chip bad">' + esc(c.status) + '</span>';
        var ownerLine = [c.owner_name, c.owner_role].filter(Boolean).join(' · ');
        return '<tr data-i="' + i + '"><td>' + (ownerLine ? '<div><strong>' + esc(ownerLine) + '</strong></div>' : '') + '<div><strong>' + esc(c.email) + '</strong></div><div class="text-muted">' + esc([c.phone, c.website].filter(Boolean).join(' · ')) + '</div>' + (c.verification_note ? '<div class="text-muted" style="margin-top:4px;font-style:italic">“' + esc(c.verification_note) + '”</div>' : '') + '</td><td>' + esc(c.venue_name || '—') + '</td><td>' + (c.venue_id ? venueLink({ slug: c.matched_venue_slug, name: c.matched_venue_name }) + '<div class="text-muted">' + esc([c.matched_venue_address, c.matched_venue_neighborhood].filter(Boolean).join(' · ')) + '</div>' + (c.other_active_owners ? '<div class="chip warn">Already has ' + c.other_active_owners + ' owner account</div>' : '') : '<span class="chip bad">No venue linked</span>') + '</td><td>' + st + (c.claim_review_note ? '<div class="text-muted">' + esc(c.claim_review_note) + '</div>' : '') + '</td><td>' + when(c.created_at) + '</td><td class="ae-col-edit">' + (c.status === 'pending' ? '<button type="button" class="btn btn-primary btn-xs" data-act="approve">Approve</button> <button type="button" class="btn btn-ghost btn-xs" data-act="reject">Reject</button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : empty(status === 'pending' ? 'No claims waiting for review.' : 'No claims in this view.');
      $$('tr[data-i]', body).forEach(function (tr) {
        var c = claims[Number(tr.dataset.i)];
        $$('[data-act]', tr).forEach(function (b) {
          b.addEventListener('click', function () {
            var a = b.dataset.act, note = null;
            if (a === 'reject') { note = window.prompt('Reason for rejecting this claim (required, kept in the audit log):', ''); if (note == null) return; if (!note.trim()) { toast('A reason is required to reject', 'error'); return; } }
            else if (!window.confirm('Approve ' + c.email + ' as the owner of ' + (c.matched_venue_name || c.venue_name) + '?')) return;
            api('/admin/claims/' + c.id + '/' + a, { method: 'POST', body: { note: note } }).then(function () { toast(a === 'approve' ? 'Claim approved' : 'Claim rejected', 'success'); loadClaims(); }).catch(function (e) { fail(e); });
          });
        });
      });
    }).catch(function (err) { body.innerHTML = empty('Claims could not load: ' + err.message); fail(err); });
  }
  (function () { var f = $('#claimsFilter'); if (f) f.addEventListener('change', loadClaims); })();

  // ── Venue editor ──
  var editor = null;
  var FIELD_LABELS = { name: 'Name', type: 'Type', category: 'Category', cuisine: 'Cuisine', neighborhood: 'Neighborhood', address: 'Street address', city: 'City', zip_code: 'ZIP code', website: 'Website', phone: 'Phone', reservation_url: 'Reservation link', price_level: 'Price level', hours_display: 'Hours', description: 'Description', vibe_tags: 'Vibe tags', featured: 'Featured', trending: 'Trending' };
  function fieldText(v) { if (v == null || v === '') return ''; if (Array.isArray(v)) return v.join(', '); return String(v); }
  function dirty() {
    if (!editor) return {};
    var out = {}, v = editor.data.venue;
    $$('[data-field]', editor.root).forEach(function (el) {
      var f = el.dataset.field, val = el.type === 'checkbox' ? el.checked : el.value.trim();
      if (f === 'featured' || f === 'trending') { if (Boolean(v[f]) !== val) out[f] = val; return; }
      if (fieldText(v[f]) !== val) out[f] = f === 'vibe_tags' ? (val ? val.split(',').map(function (t) { return t.trim(); }).filter(Boolean) : null) : (val === '' ? null : val);
    });
    return out;
  }
  function dirtyCount() { return Object.keys(dirty()).length; }
  function refreshSaveBar() {
    if (!editor) return; var n = dirtyCount(), bar = $('.ae-savebar', editor.root);
    bar.classList.toggle('has-changes', n > 0);
    $('.ae-dirty', bar).textContent = n ? n + ' unsaved change' + (n === 1 ? '' : 's') : 'No unsaved changes';
    $('[data-review]', bar).disabled = !n; $('[data-discard]', bar).disabled = !n;
  }
  function openVenueEditor(id) {
    var d = showDrawer('venueEditor'); if (!d) return;
    editor = { id: id, root: d, tab: (editor && editor.id === id && editor.tab) || 'basics', data: null };
    d.innerHTML = '<div class="ae-dhead"><h2 id="venueEditorTitle">Venue</h2><button type="button" class="btn btn-ghost btn-sm ae-close" data-close aria-label="Close editor">✕</button></div><div class="ae-dbody">' + loading() + '</div>';
    $('[data-close]', d).addEventListener('click', function () { hideDrawer(true); });
    api('/admin/venues/' + encodeURIComponent(id) + '/editor').then(function (data) { if (!editor || editor.id !== id) return; editor.data = data; renderEditor(); }).catch(function (err) { if (!editor || editor.id !== id || !$('.ae-dbody', d)) return; $('.ae-dbody', d).innerHTML = empty('This venue could not load: ' + err.message); fail(err); });
  }
  function input(f, v, extra) { return '<label>' + esc(FIELD_LABELS[f]) + '<input class="form-input" data-field="' + f + '" value="' + esc(fieldText(v[f])) + '"' + (extra || '') + '></label>'; }
  function renderEditor() {
    var d = editor.root, data = editor.data, v = data.venue;
    var hidden = Boolean(v.hidden_at), dup = v.duplicate_review && v.duplicate_review.status === 'reviewed_duplicate';
    var chips = (hidden ? '<span class="chip bad">Hidden</span>' : v.is_active === false ? '<span class="chip bad">Inactive</span>' : '<span class="chip good">Live</span>') + (dup ? '<span class="chip warn">Duplicate</span>' : '') + (v.featured ? '<span class="chip gold">Featured</span>' : '') + (v.trending ? '<span class="chip blue">Trending</span>' : '') + (v.is_claimed ? '<span class="chip">Claimed</span>' : '');
    var tabs = [['basics', 'Basics'], ['photos', 'Photos'], ['visibility', 'Visibility'], ['duplicates', 'Duplicates'], ['history', 'History']];
    var html = '<div class="ae-dhead"><div style="min-width:0"><h2 id="venueEditorTitle">' + esc(v.name) + '</h2><div class="text-muted">' + esc([v.neighborhood, v.address].filter(Boolean).join(' · ')) + (v.slug ? ' · <a class="ae-ext" href="/venues/' + encodeURIComponent(v.slug) + '" target="_blank" rel="noopener">View on site ↗</a>' : '') + '</div><div class="ae-chips" style="margin-top:8px">' + chips + '</div></div><button type="button" class="btn btn-ghost btn-sm ae-close" data-close aria-label="Close editor">✕</button></div>';
    html += '<div class="ae-dtabs" role="tablist" aria-label="Venue editor sections">' + tabs.map(function (t) { return '<button type="button" role="tab" id="aeTab-' + t[0] + '" aria-controls="aePanel-' + t[0] + '" aria-selected="' + (editor.tab === t[0]) + '" data-tab="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div><div class="ae-dbody">';
    // Basics
    var hoods = (data.neighborhoods || []).slice(); if (v.neighborhood && hoods.indexOf(v.neighborhood) < 0) hoods.unshift(v.neighborhood);
    html += '<section role="tabpanel" id="aePanel-basics" aria-labelledby="aeTab-basics" class="ae-form"' + (editor.tab !== 'basics' ? ' hidden' : '') + '>' + input('name', v, ' maxlength="200" required') + '<div class="ae-row2">' + input('type', v, ' maxlength="60" placeholder="restaurant, bar, cafe…"') + input('category', v, ' maxlength="80"') + '</div><div class="ae-row2">' + input('cuisine', v, ' maxlength="80"') + '<label>Neighborhood<select class="form-select" data-field="neighborhood"><option value="">— None —</option>' + hoods.map(function (h) { return '<option' + (h === v.neighborhood ? ' selected' : '') + '>' + esc(h) + '</option>'; }).join('') + '</select></label></div>' + input('address', v, ' maxlength="200"') + '<div class="ae-row2">' + input('city', v, ' maxlength="80"') + input('zip_code', v, ' maxlength="10" inputmode="numeric"') + '</div><div class="ae-row2">' + input('website', v, ' type="url" maxlength="500" placeholder="Website address"') + input('phone', v, ' type="tel" maxlength="30"') + '</div><div class="ae-row2">' + input('reservation_url', v, ' type="url" maxlength="500" placeholder="Booking page address"') + '<label>Price level<select class="form-select" data-field="price_level"><option value="">—</option>' + [1, 2, 3, 4].map(function (p) { return '<option value="' + p + '"' + (String(v.price_level) === String(p) ? ' selected' : '') + '>' + '$$$$'.slice(0, p) + '</option>'; }).join('') + '</select></label></div>' + input('hours_display', v, ' maxlength="300"') + '<label>Description<textarea class="form-input" data-field="description" rows="4" maxlength="2000">' + esc(v.description || '') + '</textarea></label>' + input('vibe_tags', v, ' maxlength="400" placeholder="cozy, date night, late night"') + '<p class="text-muted">Photos are never edited here. Each save records the previous value in the field history.</p></section>';
    // Photos
    var cp = data.current_photo || {}, ap = v.admin_photo;
    html += '<section role="tabpanel" id="aePanel-photos" aria-labelledby="aeTab-photos"' + (editor.tab !== 'photos' ? ' hidden' : '') + '><div class="ae-photo"><div>' + (cp.url ? '<img src="' + esc(cp.url) + '" alt="Current photo of ' + esc(v.name) + '" referrerpolicy="no-referrer">' : '<div class="ae-empty">No photo shown</div>') + '</div><div><p><strong>Shown on the site</strong></p><p class="text-muted">Source: ' + esc(v.photo_source || (v.image_url ? 'stored image' : 'none')) + '</p><p class="text-muted">Credit: ' + esc((cp.credited && (cp.credited.text || cp.credited.credit_text || cp.credited.author)) || v.photo_credit && (v.photo_credit.text || v.photo_credit.author) || '—') + '</p>' + (ap ? '<p><span class="chip gold">Admin choice: ' + esc(ap.mode === 'cover' ? 'cover photo' : 'hid a bad photo') + '</span> <button type="button" class="btn btn-ghost btn-xs" data-photo="reset">Reset to automatic</button></p>' : '<p class="text-muted">Automatic photo selection.</p>') + '<p class="text-muted">Pick a cover from this venue\'s own photos or hide a wrong one. Stored image fields are never changed and no stock photos are used.</p></div></div>';
    html += (data.photo_candidates || []).length ? '<div class="ae-cands">' + data.photo_candidates.map(function (c, i) { return '<div class="ae-cand"><img src="' + esc(c.url) + '" alt="' + esc(c.label || 'Venue photo') + '" loading="lazy" referrerpolicy="no-referrer"><div><span>' + esc(c.label || c.source) + '</span><span class="flex gap-8"><button type="button" class="btn btn-secondary btn-xs" data-photo="cover" data-i="' + i + '">Use as cover</button><button type="button" class="btn btn-ghost btn-xs" data-photo="suppress" data-i="' + i + '">Hide</button></span></div></div>'; }).join('') + '</div>' : empty('This venue has no real photos on file yet.');
    html += '</section>';
    // Visibility
    var hr = v.hidden_reason || {};
    html += '<section role="tabpanel" id="aePanel-visibility" aria-labelledby="aeTab-visibility" class="ae-form"' + (editor.tab !== 'visibility' ? ' hidden' : '') + '><div class="ae-card"><h3>Visibility</h3><p>' + (hidden ? '<span class="chip bad">Hidden</span> since ' + when(v.hidden_at) + ' · rule: ' + esc(hr.rule || '—') + (hr.detail ? ' · ' + esc(typeof hr.detail === 'string' ? hr.detail : JSON.stringify(hr.detail)) : '') : '<span class="chip good">Visible</span> on discovery, search and the map') + '</p><label>Reason (required)<textarea class="form-input" id="aeHideReason" rows="2" maxlength="500" placeholder="' + (hidden ? 'Why it is safe to show again' : 'e.g. permanently closed per owner call') + '"></textarea></label><div><button type="button" class="btn ' + (hidden ? 'btn-primary' : 'btn-danger') + ' btn-sm" id="aeHideBtn">' + (hidden ? 'Unhide venue' : 'Hide venue') + '</button></div></div><div class="ae-card"><h3>Promotion</h3><label class="ae-inline"><input type="checkbox" data-field="featured"' + (v.featured ? ' checked' : '') + '> Featured</label><label class="ae-inline"><input type="checkbox" data-field="trending"' + (v.trending ? ' checked' : '') + '> Trending</label><p class="text-muted">Flag changes are saved with the save bar below.</p></div></section>';
    // Duplicates
    var canon = data.duplicate_canonical;
    html += '<section role="tabpanel" id="aePanel-duplicates" aria-labelledby="aeTab-duplicates"' + (editor.tab !== 'duplicates' ? ' hidden' : '') + '>' + (dup ? '<div class="ae-card"><h3>Marked as a duplicate</h3><p>Duplicate of ' + (canon ? venueLink(canon) + ' <span class="text-muted">' + esc(canon.address || '') + '</span>' : 'another venue') + '</p><button type="button" class="btn btn-secondary btn-sm" id="aeDupClear">Not a duplicate</button></div>' : '<div class="ae-card ae-form"><h3>Mark as a duplicate</h3><p class="text-muted">The duplicate is hidden from discovery and the chosen venue stays as the real listing.</p><label>Find the real listing<input class="form-input" id="aeDupSearch" placeholder="Search by name or address" autocomplete="off"></label><label>Note (optional)<input class="form-input" id="aeDupNote" maxlength="500"></label><ul class="ae-results" id="aeDupResults"></ul></div>') + '</section>';
    // History
    var prov = v.field_provenance || {};
    var provRows = Object.keys(prov).map(function (k) { return [k, prov[k]]; }).filter(function (p) { return p[1] && typeof p[1] === 'object'; }).sort(function (a, b) { return String(b[1].at || '').localeCompare(String(a[1].at || '')); });
    html += '<section role="tabpanel" id="aePanel-history" aria-labelledby="aeTab-history"' + (editor.tab !== 'history' ? ' hidden' : '') + '><div class="ae-card"><h3>Field history</h3>' + (provRows.length ? '<div class="table-wrap"><table class="ae-diff"><thead><tr><th>Field</th><th>Status</th><th>Previous</th><th>When</th></tr></thead><tbody>' + provRows.map(function (p) { var e = p[1]; return '<tr><td>' + esc(FIELD_LABELS[p[0]] || p[0]) + '</td><td>' + esc(e.status || e.source || '—') + (e.import_id ? '<div class="text-muted">import ' + esc(String(e.import_id).slice(0, 8)) + '</div>' : '') + '</td><td>' + esc(e.previous == null ? '—' : typeof e.previous === 'object' ? JSON.stringify(e.previous).slice(0, 120) : String(e.previous).slice(0, 120)) + '</td><td>' + when(e.at || e.checked_at) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<p class="text-muted">No recorded field history.</p>') + '</div><div class="ae-card" style="margin-top:12px"><h3>Admin actions</h3>' + auditList(data.audit) + '</div></section>';
    html += '</div><div class="ae-savebar"><span class="ae-dirty" aria-live="polite">No unsaved changes</span><button type="button" class="btn btn-ghost btn-sm" data-discard disabled>Discard</button><button type="button" class="btn btn-primary btn-sm" data-review disabled>Review &amp; save <span class="text-muted">(Ctrl+S)</span></button></div>';
    d.innerHTML = html;
    $('[data-close]', d).addEventListener('click', function () { hideDrawer(); });
    $$('[data-tab]', d).forEach(function (b) { b.addEventListener('click', function () { editor.tab = b.dataset.tab; $$('[data-tab]', d).forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); }); $$('[role=tabpanel]', d).forEach(function (p) { p.hidden = p.id !== 'aePanel-' + editor.tab; }); }); });
    $$('[data-field]', d).forEach(function (el) { el.addEventListener('input', refreshSaveBar); el.addEventListener('change', refreshSaveBar); });
    $('[data-review]', d).addEventListener('click', reviewChanges);
    $('[data-discard]', d).addEventListener('click', function () { renderEditor(); });
    $$('[data-photo]', d).forEach(function (b) { b.addEventListener('click', function () { var mode = b.dataset.photo, c = data.photo_candidates[Number(b.dataset.i)]; var ask = mode === 'reset' ? 'Go back to automatic photo selection?' : mode === 'cover' ? 'Use this photo as the cover for ' + v.name + '?' : 'Hide this photo for ' + v.name + '?'; if (!window.confirm(ask)) return; venuePost('/photo', { action: mode, url: c ? c.url : undefined }, 'Photo choice saved'); }); });
    var hb = $('#aeHideBtn', d); if (hb) hb.addEventListener('click', function () { var reason = $('#aeHideReason', d).value.trim(); if (!reason) { toast('A reason is required', 'error'); $('#aeHideReason', d).focus(); return; } if (!window.confirm((hidden ? 'Unhide ' : 'Hide ') + v.name + '?')) return; venuePost('/visibility', { hidden: !hidden, reason: reason }, hidden ? 'Venue is visible again' : 'Venue hidden'); });
    var dc = $('#aeDupClear', d); if (dc) dc.addEventListener('click', function () { if (window.confirm('Clear the duplicate mark? The venue shows in discovery again unless it is hidden.')) api('/admin/venues/' + v.id + '/duplicate', { method: 'DELETE' }).then(function () { toast('Duplicate mark cleared', 'success'); openVenueEditor(v.id); if (P.reloadVenues) P.reloadVenues(); }).catch(function (e) { fail(e); }); });
    var ds = $('#aeDupSearch', d), tm;
    if (ds) ds.addEventListener('input', function () { clearTimeout(tm); tm = setTimeout(function () { var q = ds.value.trim(), out = $('#aeDupResults', d); if (q.length < 2) { out.innerHTML = ''; return; } api('/admin/venues/lookup?q=' + encodeURIComponent(q) + '&exclude=' + v.id).then(function (r) { var list = r.venues || []; out.innerHTML = list.length ? list.map(function (x, i) { return '<li><span><strong>' + esc(x.name) + '</strong> <span class="text-muted">' + esc([x.address, x.neighborhood].filter(Boolean).join(' · ')) + '</span>' + (x.is_duplicate ? ' <span class="chip warn">duplicate</span>' : '') + '</span><button type="button" class="btn btn-secondary btn-xs" data-dup="' + i + '"' + (x.is_duplicate ? ' disabled' : '') + '>Mark as duplicate of this</button></li>'; }).join('') : '<li class="text-muted">No matches</li>'; $$('[data-dup]', out).forEach(function (b) { b.addEventListener('click', function () { var c = list[Number(b.dataset.dup)]; if (!window.confirm('Mark ' + v.name + ' as a duplicate of ' + c.name + '? It will be hidden from discovery.')) return; venuePost('/duplicate', { canonical_id: c.id, note: $('#aeDupNote', d).value.trim() || null }, 'Marked as duplicate'); }); }); }).catch(function (e) { fail(e); }); }, 250); });
    refreshSaveBar();
  }
  function venuePost(path, body, msg) { var id = editor.id; return api('/admin/venues/' + id + path, { method: 'POST', body: body }).then(function () { toast(msg, 'success'); openVenueEditor(id); if (P.reloadVenues) P.reloadVenues(); }).catch(function (e) { fail(e); }); }
  function reviewChanges() {
    if (!editor || !editor.data) return;
    var changes = dirty(), keys = Object.keys(changes), d = editor.root, v = editor.data.venue;
    if (!keys.length) { toast('No changes to save', 'info'); return; }
    var old = $('.ae-confirm', d); if (old) old.remove();
    var box = document.createElement('div'); box.className = 'ae-confirm'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-label', 'Confirm venue changes');
    box.innerHTML = '<h3 style="margin-top:0">Review ' + keys.length + ' change' + (keys.length === 1 ? '' : 's') + '</h3><table class="ae-diff"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>' + keys.map(function (k) { return '<tr><td>' + esc(FIELD_LABELS[k] || k) + '</td><td><del>' + esc(fieldText(v[k]) || '—') + '</del></td><td><ins>' + esc(fieldText(changes[k]) || '—') + '</ins></td></tr>'; }).join('') + '</tbody></table><div class="flex gap-8" style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-confirm>Confirm and save</button><button type="button" class="btn btn-ghost btn-sm" data-back>Keep editing</button></div>';
    $('.ae-dbody', d).appendChild(box); if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' }); $('[data-confirm]', box).focus();
    $('[data-back]', box).addEventListener('click', function () { box.remove(); });
    $('[data-confirm]', box).addEventListener('click', function () {
      var btn = this; btn.disabled = true;
      var flags = {}, fields = {};
      keys.forEach(function (k) { if (k === 'featured' || k === 'trending') flags[k] = changes[k]; else fields[k] = changes[k]; });
      var id = editor.id, chain = Promise.resolve();
      if (Object.keys(fields).length) chain = chain.then(function () { return api('/admin/venues/' + id + '/edit', { method: 'POST', body: { changes: fields, expected_updated_at: v.updated_at } }); });
      if (Object.keys(flags).length) chain = chain.then(function () { return api('/admin/venues/' + id + '/visibility', { method: 'POST', body: flags }); });
      chain.then(function () { toast('Venue saved', 'success'); openVenueEditor(id); if (P.reloadVenues) P.reloadVenues(); }).catch(function (e) { btn.disabled = false; fail(e, 'Not saved'); });
    });
  }

  // ── Staged CSV import ──
  var csv = { fields: [], maxRows: 5000, file: null, text: '', headers: [], mapping: {}, preview: null, selected: {}, overwrite: false, filter: 'all' };
  var MAX_BYTES = 3 * 1024 * 1024;
  function steps(n) { $$('#section-csv-import .ae-steps li').forEach(function (li) { var s = Number(li.dataset.step); li.classList.toggle('is-current', s === n); li.classList.toggle('is-done', s < n); }); }
  function headerLine(text) {
    var line = String(text).replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '', out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) { var ch = line[i]; if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur.trim()); cur = ''; } else cur += ch; }
    out.push(cur.trim()); return out.filter(Boolean);
  }
  function templateHref() { var head = (csv.fields.length ? csv.fields : ['name', 'address', 'city', 'state', 'zip_code', 'neighborhood', 'type', 'cuisine', 'phone', 'website']).join(',') + '\n'; return 'data:text/csv;charset=utf-8,' + encodeURIComponent(head); }
  function loadCsvImport() {
    var body = $('#csvImportBody'); if (!body) return;
    api('/admin/imports?limit=1').then(function (r) { csv.fields = r.fields || csv.fields; csv.maxRows = r.max_rows || csv.maxRows; var t = $('#csvTemplateLink'); if (t) t.href = templateHref(); }).catch(function () {});
    if (!csv.text) renderUpload();
  }
  function renderUpload() {
    steps(1); csv.preview = null;
    var t = $('#csvTemplateLink'); if (t) t.href = templateHref();
    $('#csvImportBody').innerHTML = '<label class="ae-drop" id="csvDrop"><input type="file" id="csvFile" accept=".csv,text/csv" class="sr-only"><i class="fas fa-file-csv" style="font-size:28px;color:var(--ap-gold)" aria-hidden="true"></i><p><strong>Choose a CSV file</strong> or drop it here</p><p class="text-muted">Up to ' + fmtNum(csv.maxRows) + ' rows and 3 MB. Image columns are ignored. Nothing is written until you approve rows.</p></label>';
    var drop = $('#csvDrop'), fileEl = $('#csvFile');
    fileEl.addEventListener('change', function () { if (fileEl.files[0]) readFile(fileEl.files[0]); });
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('is-over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('is-over'); }); });
    drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files[0]; if (f) readFile(f); });
  }
  function readFile(file) {
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') { toast('Choose a .csv file', 'error'); return; }
    if (file.size > MAX_BYTES) { toast('That file is over 3 MB', 'error'); return; }
    var fr = new FileReader();
    fr.onload = function () { csv.file = file.name; csv.text = String(fr.result || ''); csv.headers = headerLine(csv.text); csv.mapping = {}; csv.selected = {}; runPreview(true); };
    fr.onerror = function () { toast('Could not read that file', 'error'); };
    fr.readAsText(file);
  }
  function runPreview(first) {
    var body = $('#csvImportBody'); steps(first ? 2 : 3);
    body.insertAdjacentHTML('afterbegin', '<p class="text-muted" id="csvBusy">Checking every row against the venue database…</p>');
    api('/admin/imports/csv/preview', { method: 'POST', body: { csv: csv.text, mapping: first ? {} : csv.mapping, overwrite: csv.overwrite } }).then(function (r) {
      csv.preview = r; csv.headers = r.headers || csv.headers; csv.mapping = r.mapping || {};
      csv.selected = {}; (r.rows || []).forEach(function (row) { if (row.status === 'new' || row.status === 'update') csv.selected[row.row] = true; });
      renderPreview();
    }).catch(function (err) {
      if (err && err.code === 'ADMIN_SESSION_CHANGED') return;
      csv.preview = null; renderMapping(err.message);
    });
  }
  function mappingHtml() {
    var fields = csv.fields.length ? csv.fields : Object.keys(csv.mapping);
    return '<div class="ae-map">' + fields.map(function (f) { return '<label>' + esc(f) + (f === 'name' ? ' (required)' : '') + '<select class="form-select" data-map="' + esc(f) + '"><option value="">— skip —</option>' + csv.headers.map(function (h) { return '<option' + (csv.mapping[f] === h ? ' selected' : '') + '>' + esc(h) + '</option>'; }).join('') + '</select></label>'; }).join('') + '</div>';
  }
  function readMapping() { var m = {}; $$('[data-map]').forEach(function (s) { if (s.value) m[s.dataset.map] = s.value; }); csv.mapping = m; return m; }
  function fileBar() { return '<div class="filter-bar"><span class="chip gold"><i class="fas fa-file-csv" aria-hidden="true"></i> ' + esc(csv.file) + '</span><button type="button" class="btn btn-ghost btn-xs" id="csvChange">Choose another file</button></div>'; }
  function wireFileBar() { $('#csvChange').addEventListener('click', function () { csv.text = ''; csv.file = null; renderUpload(); }); }
  function renderMapping(message) {
    steps(2);
    $('#csvImportBody').innerHTML = fileBar() + (message ? '<p class="chip warn" role="alert">' + esc(message) + '</p>' : '') + '<h3>Map your columns</h3>' + mappingHtml() + '<button type="button" class="btn btn-primary btn-sm" id="csvRun">Run dry-run preview</button>';
    wireFileBar();
    $('#csvRun').addEventListener('click', function () { var m = readMapping(); if (!m.name) { toast('Map a column to name', 'error'); return; } runPreview(false); });
  }
  function renderPreview() {
    steps(3);
    var r = csv.preview, c = r.counts || {}, rows = r.rows || [];
    var sel = Object.keys(csv.selected).length;
    var vis = rows.filter(function (x) { return csv.filter === 'all' || x.status === csv.filter; });
    var LIMIT = 500;
    var html = fileBar() + (r.ignored_image_columns && r.ignored_image_columns.length ? '<p class="text-muted">Ignored image columns: ' + esc(r.ignored_image_columns.join(', ')) + '. Photos are never imported.</p>' : '');
    html += '<details class="ae-card"><summary>Column mapping (' + Object.keys(csv.mapping).length + ' mapped)</summary>' + mappingHtml() + '<button type="button" class="btn btn-secondary btn-sm" id="csvRemap">Re-run preview with this mapping</button></details>';
    html += '<div class="filter-bar" style="margin-top:12px" role="group" aria-label="Filter rows">' + [['all', 'All', r.total], ['new', 'New', c.new], ['update', 'Fills empty fields', c.update], ['match', 'Already matches', c.match], ['error', 'Errors', c.error]].map(function (f) { return '<button type="button" class="btn btn-' + (csv.filter === f[0] ? 'primary' : 'ghost') + ' btn-xs" data-filter="' + f[0] + '">' + f[1] + ' · ' + fmtNum(f[2] || 0) + '</button>'; }).join('') + '<label class="ae-inline" style="margin-left:auto"><input type="checkbox" id="csvOverwrite"' + (csv.overwrite ? ' checked' : '') + '> Overwrite non-empty fields</label></div>';
    html += '<div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="csvAll" aria-label="Select all importable rows in this view"></th><th class="num">Row</th><th>Result</th><th>Venue</th><th>Matched listing</th><th>Changes or errors</th></tr></thead><tbody>' + vis.slice(0, LIMIT).map(function (x) {
      var can = x.status === 'new' || x.status === 'update';
      var chip = { new: '<span class="chip good">New</span>', update: '<span class="chip blue">Update</span>', match: '<span class="chip">Match</span>', error: '<span class="chip bad">Error</span>' }[x.status];
      var m = x.match ? esc(x.match.name) + '<div class="text-muted">' + esc(x.match.address || '') + ' · ' + (x.match.same_address ? 'same address' : 'within 150 m') + ' · ' + Math.round((x.match.name_similarity || 0) * 100) + '% name match' + (x.match.hidden ? ' · hidden' : '') + '</div>' : '—';
      var det = x.errors && x.errors.length ? '<span style="color:var(--ap-bad)">' + esc(x.errors.join('; ')) + '</span>' : Object.keys(x.changes || {}).length ? Object.keys(x.changes).map(function (k) { var ch = x.changes[k]; return esc(k) + ': ' + (ch.fill ? '<ins>' + esc(fieldText(ch.to)) + '</ins>' : '<del>' + esc(fieldText(ch.from)) + '</del> → <ins>' + esc(fieldText(ch.to)) + '</ins>'); }).join('<br>') : x.status === 'new' ? '<span class="text-muted">' + esc([x.venue && x.venue.address, x.venue && x.venue.neighborhood].filter(Boolean).join(' · ')) + '</span>' : '<span class="text-muted">Nothing to change</span>';
      return '<tr><td><input type="checkbox" data-row="' + x.row + '"' + (csv.selected[x.row] ? ' checked' : '') + (can ? '' : ' disabled') + ' aria-label="Import row ' + x.row + '"></td><td class="num">' + x.row + '</td><td>' + chip + '</td><td><strong>' + esc((x.venue && x.venue.name) || '—') + '</strong></td><td>' + m + '</td><td class="ae-hist">' + det + '</td></tr>';
    }).join('') + '</tbody></table></div>' + (vis.length > LIMIT ? '<p class="text-muted">Showing the first ' + LIMIT + ' of ' + fmtNum(vis.length) + ' rows in this view. Selections apply to every row.</p>' : '');
    html += '<div class="ae-savebar" style="position:sticky;margin-top:12px"><span class="ae-dirty">' + fmtNum(sel) + ' row' + (sel === 1 ? '' : 's') + ' selected</span><button type="button" class="btn btn-primary btn-sm" id="csvApply"' + (sel ? '' : ' disabled') + '>Import selected rows</button></div>';
    $('#csvImportBody').innerHTML = html;
    wireFileBar();
    $('#csvRemap').addEventListener('click', function () { var m = readMapping(); if (!m.name) { toast('Map a column to name', 'error'); return; } runPreview(false); });
    $$('[data-filter]').forEach(function (b) { b.addEventListener('click', function () { csv.filter = b.dataset.filter; renderPreview(); }); });
    $('#csvOverwrite').addEventListener('change', function () { if (this.checked && !window.confirm('Overwrite existing non-empty values with the file’s values? Every overwrite is recorded and can be rolled back.')) { this.checked = false; return; } csv.overwrite = this.checked; runPreview(false); });
    $('#csvAll').addEventListener('change', function () { var on = this.checked; vis.forEach(function (x) { if (x.status === 'new' || x.status === 'update') { if (on) csv.selected[x.row] = true; else delete csv.selected[x.row]; } }); renderPreview(); });
    $$('[data-row]').forEach(function (cb) { cb.addEventListener('change', function () { if (cb.checked) csv.selected[cb.dataset.row] = true; else delete csv.selected[cb.dataset.row]; var n = Object.keys(csv.selected).length; $('#csvImportBody .ae-dirty').textContent = fmtNum(n) + ' row' + (n === 1 ? '' : 's') + ' selected'; $('#csvApply').disabled = !n; }); });
    $('#csvApply').addEventListener('click', applyImport);
  }
  function applyImport() {
    var rowsSel = Object.keys(csv.selected).map(Number);
    var byStatus = { new: 0, update: 0 }; (csv.preview.rows || []).forEach(function (x) { if (csv.selected[x.row]) byStatus[x.status] = (byStatus[x.status] || 0) + 1; });
    if (!window.confirm('Import ' + rowsSel.length + ' rows from ' + csv.file + '?\n' + byStatus.new + ' new venues, ' + byStatus.update + ' updates' + (csv.overwrite ? ' (overwriting existing values)' : ' (empty fields only)') + '.\nEverything runs in one transaction and can be rolled back from Import History.')) return;
    steps(4); var btn = $('#csvApply'); btn.disabled = true; btn.textContent = 'Importing…';
    api('/admin/imports/csv/apply', { method: 'POST', body: { csv: csv.text, mapping: csv.mapping, overwrite: csv.overwrite, rows: rowsSel, file_name: csv.file } }).then(function (r) {
      toast('Import applied', 'success');
      $('#csvImportBody').innerHTML = '<div class="ae-card"><h3>Import applied</h3><div class="ae-kpis"><div class="ae-kpi"><b>' + fmtNum(r.inserted) + '</b><span>new venues</span></div><div class="ae-kpi"><b>' + fmtNum(r.updated) + '</b><span>venues updated</span></div><div class="ae-kpi"><b>' + fmtNum(r.skipped) + '</b><span>skipped</span></div></div><p class="text-muted">Import ' + esc(String(r.import_id).slice(0, 8)) + ' · ' + when(r.created_at) + '. Undo it any time from Import History.</p><div class="flex gap-8"><button type="button" class="btn btn-primary btn-sm" id="csvToHistory">Open Import History</button><button type="button" class="btn btn-ghost btn-sm" id="csvAgain">Import another file</button></div></div>';
      csv.text = ''; csv.preview = null;
      $('#csvToHistory').addEventListener('click', function () { P.goto('import-history'); });
      $('#csvAgain').addEventListener('click', renderUpload);
    }).catch(function (e) { btn.disabled = false; btn.textContent = 'Import selected rows'; steps(3); fail(e, 'Import not applied'); });
  }

  // ── Import history ──
  function loadHistory() {
    var tb = $('#importHistoryTbody'); if (!tb) return;
    tb.innerHTML = '<tr><td colspan="8" class="loading-state"><div class="loading-spinner"></div></td></tr>';
    api('/admin/imports').then(function (r) {
      var list = r.imports || [];
      tb.innerHTML = list.length ? list.map(function (i, n) {
        var st = i.status === 'rolled_back' ? '<span class="chip warn">Rolled back</span><div class="text-muted">' + when(i.rolled_back_at) + '</div>' : '<span class="chip good">Applied</span>';
        return '<tr data-n="' + n + '"><td>' + when(i.created_at) + '</td><td><strong>' + esc(i.file_name) + '</strong>' + (i.overwrite ? ' <span class="chip">overwrite</span>' : '') + '<div class="text-muted">' + fmtNum(i.rows_selected) + ' of ' + fmtNum(i.rows_total) + ' rows selected</div></td><td>' + esc(i.admin_name || i.admin_email || i.admin_label || 'admin') + '</td><td class="num">' + fmtNum(i.inserted_count) + '</td><td class="num">' + fmtNum(i.updated_count) + '</td><td class="num">' + fmtNum(i.skipped_count) + '</td><td>' + st + '</td><td class="ae-col-edit"><button type="button" class="btn btn-ghost btn-xs" data-rows>Rows</button> ' + (i.status === 'applied' ? '<button type="button" class="btn btn-danger btn-xs" data-rollback>Roll back</button>' : '') + '</td></tr>';
      }).join('') : '<tr><td colspan="8" class="loading-state">No CSV imports yet. Imports you apply from CSV Import appear here with a one-click rollback.</td></tr>';
      $$('tr[data-n]', tb).forEach(function (tr) {
        var i = list[Number(tr.dataset.n)];
        var rb = $('[data-rollback]', tr); if (rb) rb.addEventListener('click', function () { if (!window.confirm('Roll back ' + i.file_name + '? New venues are removed (or hidden if members already used them) and previous values are restored where nobody changed them since.')) return; rb.disabled = true; api('/admin/imports/' + i.id + '/rollback', { method: 'POST', body: {} }).then(function (s) { toast('Rolled back: ' + fmtNum(s.deleted || 0) + ' removed, ' + fmtNum(s.hidden || 0) + ' hidden, ' + fmtNum(s.restored_fields || 0) + ' fields restored' + (s.kept_fields ? ', ' + fmtNum(s.kept_fields) + ' kept because they changed since' : ''), 'success'); loadHistory(); }).catch(function (e) { rb.disabled = false; fail(e, 'Rollback failed'); }); });
        $('[data-rows]', tr).addEventListener('click', function () {
          var next = tr.nextElementSibling; if (next && next.classList.contains('ae-rows')) { next.remove(); return; }
          api('/admin/imports/' + i.id + '/rows').then(function (x) { tr.insertAdjacentHTML('afterend', '<tr class="ae-rows"><td colspan="8"><ul class="ae-list ae-hist">' + ((x.rows || []).map(function (row) { return '<li><span>Row ' + row.row_number + ' · <b>' + esc(row.action) + '</b> · ' + esc((row.payload && row.payload.name) || '') + (row.changes && Object.keys(row.changes).length ? ' <span class="text-muted">(' + esc(Object.keys(row.changes).join(', ')) + ')</span>' : '') + '</span></li>'; }).join('') || '<li class="text-muted">No rows</li>') + '</ul></td></tr>'); }).catch(function (e) { fail(e); });
        });
      });
    }).catch(function (err) { tb.innerHTML = '<tr><td colspan="8" class="loading-state">Error: ' + esc(err.message) + '</td></tr>'; fail(err); });
  }
  (function () { var b = $('#importHistoryRefresh'); if (b) b.addEventListener('click', loadHistory); })();

  // ── Register section loaders and the public API ──
  P.onSection('analytics', loadAnalytics);
  P.onSection('users', function () {});
  P.onSection('titles', loadTitles);
  P.onSection('notes', loadNotes);
  P.onSection('moderation', loadModeration);
  P.onSection('claims', loadClaims);
  P.onSection('csv-import', loadCsvImport);
  P.onSection('import-history', loadHistory);
  window.SLAdminUpgrade = {
    openVenueEditor: openVenueEditor,
    openUser: openUser,
    chart: chart,
    reset: function () { hideDrawer(true); editor = null; titleCache = null; csv.text = ''; csv.preview = null; csv.selected = {}; ['venueEditor', 'userDrawer'].forEach(function (id) { var o = document.getElementById(id); if (o) { o.hidden = true; var d = o.querySelector('.ae-drawer'); if (d) d.innerHTML = ''; } }); }
  };
})();
