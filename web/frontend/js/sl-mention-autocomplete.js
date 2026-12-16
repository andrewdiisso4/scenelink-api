/**
 * @mention suggestions for the feed composer and comment boxes.
 * Typing "@" plus two characters lists matching members (real accounts from
 * /api/users/search, which already hides blocked pairs). Arrow keys or a tap
 * pick one and insert "@username ". Nothing is sent until the person posts.
 */
(function () {
  'use strict';
  if (window.SLMentions) return;
  var SELECTOR = '#sfCreateInput, .sf-comment-input, [data-sl-mentions]';
  var API = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || (window.SLConfig && window.SLConfig.API_BASE_URL) || '/api';
  var list = null, field = null, items = [], active = -1, timer = 0, seq = 0, range = null;

  function token() {
    try { return (window.SLAuth && window.SLAuth.token && window.SLAuth.token()) || ''; } catch (e) { return ''; }
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function query(el) {
    var pos = el.selectionStart, text = el.value.slice(0, pos);
    var m = /(^|[^A-Za-z0-9_@&])@([A-Za-z0-9_.]{1,30})$/.exec(text);
    if (!m) return null;
    return {start: pos - m[2].length - 1, end: pos, q: m[2]};
  }
  function ensureList() {
    if (list) return list;
    list = document.createElement('ul');
    list.className = 'sl-mention-list';
    list.id = 'slMentionList';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'People to mention');
    list.hidden = true;
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) {
      var li = e.target.closest('[data-i]');
      if (li) pick(Number(li.getAttribute('data-i')));
    });
    document.body.appendChild(list);
    return list;
  }
  function place() {
    if (!list || !field) return;
    var r = field.getBoundingClientRect();
    var width = Math.min(Math.max(r.width, 240), window.innerWidth - 16);
    var left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
    var below = window.innerHeight - r.bottom;
    list.style.left = left + 'px';
    list.style.width = width + 'px';
    if (below < 240 && r.top > below) { list.style.top = ''; list.style.bottom = (window.innerHeight - r.top + 6) + 'px'; }
    else { list.style.bottom = ''; list.style.top = (r.bottom + 6) + 'px'; }
  }
  function close() {
    items = []; active = -1; range = null;
    if (list) { list.hidden = true; list.innerHTML = ''; }
    if (field) { field.removeAttribute('aria-activedescendant'); field.setAttribute('aria-expanded', 'false'); }
  }
  function render() {
    ensureList();
    if (!items.length) { close(); return; }
    list.innerHTML = items.map(function (u, i) {
      var name = u.display_name || u.username;
      var avatar = u.avatar_url && /^https:\/\//.test(u.avatar_url)
        ? '<img src="' + esc(u.avatar_url) + '" alt="" width="32" height="32" loading="lazy">'
        : '<span class="sl-mention-initial" aria-hidden="true">' + esc(String(name).trim().charAt(0).toUpperCase() || '@') + '</span>';
      return '<li role="option" id="slMention' + i + '" data-i="' + i + '" aria-selected="' + (i === active) + '">' + avatar +
        '<span class="sl-mention-copy"><span class="sl-mention-name">' + esc(name) + '</span><span class="sl-mention-handle">@' + esc(u.username) + '</span></span></li>';
    }).join('');
    list.hidden = false;
    field.setAttribute('aria-expanded', 'true');
    field.setAttribute('aria-controls', 'slMentionList');
    if (active >= 0) field.setAttribute('aria-activedescendant', 'slMention' + active); else field.removeAttribute('aria-activedescendant');
    place();
  }
  function pick(i) {
    var u = items[i];
    if (!u || !field || !range) return;
    var el = field, before = el.value.slice(0, range.start), after = el.value.slice(range.end);
    var insert = '@' + u.username + ' ';
    el.value = before + insert + after.replace(/^\s+/, '');
    var caret = before.length + insert.length;
    try { el.setSelectionRange(caret, caret); } catch (e) {}
    close();
    el.focus();
    el.dispatchEvent(new Event('input', {bubbles: true}));
  }
  function lookup(el) {
    var r = query(el);
    clearTimeout(timer);
    if (!r || r.q.length < 2 || !token()) { close(); return; }
    var mine = ++seq;
    timer = setTimeout(function () {
      fetch(API + '/users/search?limit=6&q=' + encodeURIComponent(r.q), {headers: {Authorization: 'Bearer ' + token(), Accept: 'application/json'}, credentials: 'omit'})
        .then(function (res) { return res.ok ? res.json() : {results: []}; })
        .then(function (data) {
          if (mine !== seq || field !== el) return;
          var now = query(el);
          if (!now || now.q !== r.q) return;
          range = now;
          items = ((data && (data.results || data.users)) || []).filter(function (u) { return u && u.username; }).slice(0, 6);
          active = items.length ? 0 : -1;
          render();
        })
        .catch(function () { if (mine === seq) close(); });
    }, 160);
  }
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.matches || !el.matches(SELECTOR)) return;
    field = el;
    el.setAttribute('aria-autocomplete', 'list');
    lookup(el);
  }, true);
  // Capture phase so Enter picks a person instead of submitting the comment.
  document.addEventListener('keydown', function (e) {
    if (!list || list.hidden || e.target !== field || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      render();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault(); e.stopImmediatePropagation();
      pick(active < 0 ? 0 : active);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      close();
    }
  }, true);
  document.addEventListener('focusout', function (e) { if (e.target === field) setTimeout(function () { if (document.activeElement !== field) close(); }, 120); }, true);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
  window.SLMentions = {close: close, query: query};
})();
