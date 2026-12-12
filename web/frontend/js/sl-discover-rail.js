/* Other pages only grow a Discover rail when real reviews exist. */
(function () {
  'use strict';
  if (window.__SL_DISCOVER_RAIL__) return;
  window.__SL_DISCOVER_RAIL__ = true;
  if (/^\/(?:discover|admin|offline|404)(?:\.html)?\/?$/.test(location.pathname)) return;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function photo(url) {
    if (typeof url !== 'string' || !url || /placeholder|unsplash\.com|pexels\.com/i.test(url)) return '';
    if (/^https:\/\//i.test(url) || (url.charAt(0) === '/' && url.charAt(1) !== '/')) return url;
    return '';
  }
  fetch('/api/discover?limit=4', { headers: { Accept: 'application/json' }, credentials: 'omit' })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (data) {
      var items = data && Array.isArray(data.items) ? data.items.filter(function (item) {
        return item && item.venue && typeof item.venue.href === 'string' && item.venue.href.indexOf('/venues/') === 0 && item.venue.name;
      }) : [];
      if (!items.length) return;
      if (!document.querySelector('link[href*="sl-discover.css"]')) {
        var css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = '/css/sl-discover.css?v=connected-20261209-staging-combined-v1';
        document.head.appendChild(css);
      }
      var section = document.createElement('section');
      section.className = 'sld-rail';
      section.setAttribute('aria-label', 'Discover');
      section.innerHTML = '<div class="sld-wrap"><div class="sld-filters"><h2>Discover</h2><a class="sld-btn" href="/discover">See all</a></div><div class="sld-list">' + items.map(function (item) {
        var cover = photo(item.venue.photo_url) || photo((item.photo_urls || [])[0]);
        var media = cover ? '<img class="sld-photo" src="' + esc(cover) + '" alt="">' : '<div class="sld-photo-fallback">No photo yet</div>';
        return '<article class="sld-card">' + media + '<div><h3><a href="' + esc(item.venue.href) + '">' + esc(item.venue.name) + '</a></h3><p class="sld-meta">' + esc(item.author && (item.author.display_name || item.author.username) || 'SceneLink member') + '</p></div></article>';
      }).join('') + '</div></div>';
      var footer = document.querySelector('footer.sl-footer');
      if (footer && footer.parentNode) footer.parentNode.insertBefore(section, footer);
      else (document.querySelector('main') || document.body).appendChild(section);
    })
    .catch(function () {});
})();
