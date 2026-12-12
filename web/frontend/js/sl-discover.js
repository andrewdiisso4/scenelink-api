/* Discover hub. Real member reviews only. An empty API stays an empty page. */
(function () {
  'use strict';
  var ROLES = [
    ['all', 'All'],
    ['editor', 'Editors'],
    ['critic', 'Critics'],
    ['influencer', 'Influencers'],
    ['explorer', 'Explorers']
  ];
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function token() { try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; } }
  function params() { return new URLSearchParams(location.search); }
  function role() { var value = params().get('role') || 'all'; return ROLES.some(function (item) { return item[0] === value; }) ? value : 'all'; }
  function neighborhood() { var value = params().get('neighborhood') || ''; return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? value : ''; }
  function photo(url) {
    if (typeof url !== 'string' || !url || /placeholder|unsplash\.com|pexels\.com/i.test(url)) return '';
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
      .then(function (res) { return res.text().then(function (text) { var data = {}; try { data = text ? JSON.parse(text) : {}; } catch (_) { data = {}; } if (!res.ok) { var err = new Error(data.error || 'Discover is unavailable right now.'); err.status = res.status; throw err; } return data; }); });
  }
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
    var media = cover
      ? '<img class="sld-photo" src="' + esc(cover) + '" alt="">'
      : '<div class="sld-photo-fallback">No photo yet</div>';
    var badges = (author.badges || []).map(function (badge) { return '<span class="sld-badge">' + esc(badge.charAt(0).toUpperCase() + badge.slice(1)) + '</span>'; }).join('');
    if (!badges && author.explorer) badges = '<span class="sld-badge">Explorer</span>';
    var extra = (item.photo_urls || []).map(photo).filter(Boolean).slice(cover && photo(item.photo_urls[0]) === cover ? 1 : 0, 4)
      .map(function (url) { return '<img src="' + esc(url) + '" alt="">'; }).join('');
    var comped = item.is_comped ? ' · Comped visit' : '';
    return '<article class="sld-card">' + media + '<div><p class="sld-meta">' + esc(author.display_name || author.username || 'SceneLink member') + (author.username ? ' · @' + esc(author.username) : '') + '</p><h2><a href="' + esc(href) + '">' + esc(venue.name) + '</a></h2><p class="sld-meta">' + esc([venue.neighborhood, item.rating ? item.rating + ' / 5' : ''].filter(Boolean).join(' · ')) + esc(comped) + '</p>' + (item.content ? '<p class="sld-note">' + esc(item.content) + '</p>' : '') + (badges ? '<div class="sld-badges">' + badges + '</div>' : '') + (extra ? '<div class="sld-photos">' + extra + '</div>' : '') + '</div></article>';
  }
  var cursor = null;
  function render(data, append) {
    var list = $('sldList');
    var empty = $('sldEmpty');
    var items = Array.isArray(data.items) ? data.items : [];
    cursor = data.next_cursor || null;
    if (!append) list.innerHTML = '';
    var html = items.map(card).join('');
    if (append) list.insertAdjacentHTML('beforeend', html); else list.innerHTML = html;
    var count = list.children.length;
    empty.hidden = count > 0;
    $('sldMore').hidden = !cursor;
    setStatus(count ? count + (count === 1 ? ' review' : ' reviews') : '');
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
      if (!append) { $('sldList').innerHTML = ''; $('sldEmpty').hidden = false; }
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
      var rows = Array.isArray(data.neighborhoods) ? data.neighborhoods : [];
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
    var explorer = $('sldExplorer');
    if (explorer) explorer.href = explorerHref();
    loadNeighborhoods();
    load(false);
    document.addEventListener('click', function (event) {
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
        if (!token()) { location.href = '/login'; return; }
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
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
