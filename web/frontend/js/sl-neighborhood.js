(function () {
  'use strict';
  var hub = document.getElementById('sl-neighborhood-hub');
  var page = document.querySelector('[data-neighborhood-page]');
  if (!hub && !page) return;

  var REGIONS = [
    {id: 'all', label: 'All'},
    {id: 'boston-core', label: 'Boston Core'},
    {id: 'waterfront', label: 'Waterfront & Harbor'},
    {id: 'cambridge-somerville', label: 'Cambridge & Somerville'},
    {id: 'inner-suburbs', label: 'Inner Suburbs'},
    {id: 'greater-boston', label: 'Greater Boston'}
  ];

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
    });
  }
  function safeUrl(url) {
    var value = String(url || '').trim();
    if (/^https:\/\/[^\s"'<>\\]+$/.test(value)) return value;
    if (/^\/(?!\/)[^\s"'<>\\]+$/.test(value)) return value;
    return '';
  }
  function slugify(value) {
    return String(value || '').toLowerCase().replace(/\.html$/, '').replace(/[^a-z0-9-]/g, '');
  }
  function pageSlug() {
    var explicit = page && page.getAttribute('data-slug');
    if (explicit) return slugify(explicit);
    var parts = location.pathname.split('/').filter(Boolean);
    var last = parts[parts.length - 1] || '';
    if (last === 'neighborhoods' || last === '_slug') return '';
    return slugify(last);
  }
  function countLabel(n) {
    var count = Number(n) || 0;
    return count + (count === 1 ? ' venue' : ' venues');
  }
  function monogram(name) {
    return String(name || 'NB').split(/\s+/).filter(Boolean).slice(0, 2).map(function (part) {
      return part.charAt(0).toUpperCase();
    }).join('') || 'NB';
  }
  function getJson(url) {
    return fetch(url, {headers: {Accept: 'application/json'}}).then(function (response) {
      if (!response.ok) throw new Error('unavailable');
      return response.json();
    });
  }

  function photoBlock(url, fallback, badge) {
    var mark = esc(fallback);
    var src = safeUrl(url);
    var extra = badge || '';
    if (!src) {
      return '<div class="sl-nb-photo sl-nb-photo--fallback" data-fallback="' + mark + '">' + extra +
        '<span class="sl-nb-monogram" aria-hidden="true">' + mark + '</span></div>';
    }
    return '<div class="sl-nb-photo" data-fallback="' + mark + '"><img loading="lazy" decoding="async" src="' + esc(src) + '" alt="">' + extra + '</div>';
  }
  function bindPhotoFallback(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll('.sl-nb-photo img, .sl-nb-hero-photo'), function (img) {
      if (img.__slNb) return;
      img.__slNb = true;
      img.addEventListener('error', function () {
        var frame = img.closest('.sl-nb-photo');
        if (frame) {
          var badge = frame.querySelector('.sl-nb-badge');
          frame.classList.add('sl-nb-photo--fallback');
          frame.innerHTML = (badge ? badge.outerHTML : '') + '<span class="sl-nb-monogram" aria-hidden="true">' + esc(frame.getAttribute('data-fallback') || '') + '</span>';
          return;
        }
        var hero = img.closest('.sl-nb-hero');
        if (hero) hero.classList.add('sl-nb-hero--fallback');
        img.remove();
      });
    });
  }

  document.addEventListener('click', function (event) {
    var links = document.getElementById('phase8NavLinks');
    if (!links || !links.classList.contains('open')) return;
    if (event.target.closest && (event.target.closest('#phase8NavLinks a, #phase8NavLinks button') || event.target.closest('[data-phase8-menu]'))) {
      if (event.target.closest('#phase8NavLinks a, #phase8NavLinks button')) links.classList.remove('open');
      return;
    }
    links.classList.remove('open');
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var links = document.getElementById('phase8NavLinks');
    if (links) links.classList.remove('open');
  });

  if (hub) bootHub();
  if (page) bootPage();

  function bootHub() {
    var state = {areas: [], regions: REGIONS, region: 'all', query: '', totals: null};
    var stats = document.getElementById('slNbStats');
    var regions = document.getElementById('slNbRegions');
    var grid = document.getElementById('slNbGrid');
    var status = document.getElementById('slNbStatus');
    var input = document.getElementById('slNbQuery');
    var timer = setTimeout(function () {
      if (status && !state.areas.length) status.textContent = 'The neighborhood directory did not finish loading. Refresh to try again.';
    }, 15000);

    function visible(area) {
      if (!area || !area.counts || !(area.counts.venues > 0)) return false;
      if (state.region !== 'all' && area.region !== state.region) return false;
      var q = state.query.trim().toLowerCase();
      if (!q) return true;
      var blob = [area.name, area.city, area.blurb, area.region_label].concat(area.aliases || []).join(' ').toLowerCase();
      return blob.indexOf(q) !== -1;
    }
    function renderRegions() {
      var counts = {};
      state.areas.forEach(function (area) {
        if (area.counts && area.counts.venues > 0) counts[area.region] = (counts[area.region] || 0) + 1;
      });
      regions.innerHTML = state.regions.filter(function (region) {
        return region.id === 'all' || counts[region.id];
      }).map(function (region) {
        var pressed = region.id === state.region ? 'true' : 'false';
        return '<button type="button" class="sl-nb-chip" data-region="' + esc(region.id) + '" aria-pressed="' + pressed + '">' + esc(region.label) + '</button>';
      }).join('');
    }
    function renderGrid() {
      var areas = state.areas.filter(visible).sort(function (a, b) {
        return Number(b.is_featured) - Number(a.is_featured)
          || (b.counts.venues - a.counts.venues)
          || (a.sort_order - b.sort_order)
          || String(a.name).localeCompare(String(b.name));
      });
      if (!areas.length) {
        grid.innerHTML = '';
        status.textContent = state.query || state.region !== 'all'
          ? 'No neighborhoods with venues match that search.'
          : 'No curated neighborhoods have venues in the directory yet.';
        return;
      }
      status.textContent = areas.length + (areas.length === 1 ? ' neighborhood' : ' neighborhoods');
      grid.innerHTML = areas.map(function (area) {
        var href = '/neighborhoods/' + encodeURIComponent(area.slug);
        var map = '/map?neighborhood=' + encodeURIComponent(area.slug);
        var pills = (area.top_categories || []).slice(0, 3).map(function (item) {
          return '<li>' + esc(item.label) + '</li>';
        }).join('');
        var photo = photoBlock(area.hero_photo_url, monogram(area.name), '<span class="sl-nb-badge">' + esc(countLabel(area.counts.venues)) + '</span>');
        return '<article class="sl-nb-card">' +
          '<a class="sl-nb-card-link" href="' + href + '">' +
            photo +
            '<span class="sl-nb-card-body"><h2>' + esc(area.name) + '</h2>' +
            '<p class="sl-nb-tagline">' + esc(area.blurb || area.city || 'Greater Boston') + '</p>' +
            (pills ? '<ul class="sl-nb-pills">' + pills + '</ul>' : '') +
            '</span></a>' +
          '<p class="sl-nb-card-foot"><a class="sl-nb-map" href="' + map + '">View on Map</a></p>' +
          '</article>';
      }).join('');
      bindPhotoFallback(grid);
    }
    regions.addEventListener('click', function (event) {
      var button = event.target.closest('[data-region]');
      if (!button) return;
      state.region = button.getAttribute('data-region') || 'all';
      renderRegions();
      renderGrid();
    });
    input.addEventListener('input', function () {
      state.query = input.value.slice(0, 80);
      renderGrid();
    });
    if (input.form) input.form.addEventListener('submit', function (event) { event.preventDefault(); });

    getJson('/api/neighborhoods').then(function (data) {
      clearTimeout(timer);
      state.areas = data && Array.isArray(data.neighborhoods) ? data.neighborhoods : [];
      if (data && Array.isArray(data.regions) && data.regions.length) state.regions = data.regions;
      var totals = data && data.totals || {};
      var withVenues = state.areas.filter(function (area) { return area.counts && area.counts.venues > 0; }).length;
      stats.innerHTML =
        '<li><strong>' + esc(withVenues) + '</strong><span>Neighborhoods</span></li>' +
        '<li><strong>' + esc(totals.venues != null ? totals.venues : '—') + '</strong><span>Venues</span></li>' +
        '<li><strong>' + esc(totals.neighborhoods != null ? totals.neighborhoods : state.areas.length) + '</strong><span>Curated areas</span></li>';
      renderRegions();
      renderGrid();
    }).catch(function () {
      clearTimeout(timer);
      status.textContent = 'Neighborhood directory unavailable. No substitute areas are shown.';
    });
  }

  function bootPage() {
    var slug = pageSlug();
    var hero = document.getElementById('sl-neighborhood-hero');
    var results = document.getElementById('sl-neighborhood-results');
    var hops = document.getElementById('slNbHops');
    if (!slug) {
      if (results) results.textContent = 'Choose a neighborhood from the directory.';
      return;
    }
    var state = {area: null, category: 'all', sort: 'name', offset: 0, loading: false};
    var categories = [
      {id: 'all', label: 'All'},
      {id: 'restaurant', label: 'Restaurants'},
      {id: 'bar', label: 'Bars'},
      {id: 'cafe', label: 'Cafés'},
      {id: 'nightlife', label: 'Nightlife'}
    ];

    function distance(a, b) {
      if (!a || !b || a.lat == null || b.lat == null) return 99;
      var dy = Number(a.lat) - Number(b.lat);
      var dx = Number(a.lng) - Number(b.lng);
      return dy * dy + dx * dx;
    }
    function renderHero(area, nearby) {
      var photo = safeUrl(area.hero_photo_url);
      var credit = (area.photo_credits || []).filter(function (item) { return item && item.url === area.hero_photo_url; })[0];
      var mapHref = '/map?neighborhood=' + encodeURIComponent(area.slug);
      hero.className = 'sl-nb-hero' + (photo ? '' : ' sl-nb-hero--fallback');
      hero.innerHTML =
        (photo ? '<img class="sl-nb-hero-photo" src="' + esc(photo) + '" alt="">' : '') +
        '<div class="sl-nb-hero-shade"></div>' +
        '<div class="sl-nb-wrap">' +
          '<p class="sl-nb-crumb"><a href="/neighborhoods">Neighborhoods</a> · ' + esc(area.region_label || 'Greater Boston') + '</p>' +
          '<p class="sl-nb-kicker">' + esc(area.city || 'Greater Boston') + '</p>' +
          '<h1>' + esc(area.name) + '</h1>' +
          '<p class="sl-nb-lede">' + esc(area.blurb || 'Venues from the SceneLink directory.') + '</p>' +
          '<ul class="sl-nb-stats"><li><strong>' + esc(area.counts && area.counts.venues || 0) + '</strong><span>' + esc((area.counts && area.counts.venues) === 1 ? 'Venue' : 'Venues') + '</span></li></ul>' +
          '<div class="sl-nb-meta">' + (area.top_categories || []).slice(0, 4).map(function (item) {
            return '<span class="sl-nb-pill">' + esc(item.label) + ' · ' + esc(item.count) + '</span>';
          }).join('') + '</div>' +
          '<div class="sl-nb-cta-row">' +
            '<a class="sl-nb-btn sl-nb-btn--gold" href="' + mapHref + '">Open ' + esc(area.name) + ' on Map</a>' +
            '<button type="button" class="sl-nb-btn sl-nb-btn--ghost" data-sl-concierge="What should I do in ' + esc(area.name) + ' tonight?">Ask Concierge</button>' +
          '</div>' +
          (credit && credit.author ? '<p class="sl-nb-credit">Photo: ' + esc(credit.author) + (credit.license ? ' · ' + esc(credit.license) : '') + '</p>' : '') +
        '</div>';
      document.title = area.name + ' restaurants and bars | SceneLink';
      var box = document.getElementById('sl-neighborhood-results');
      if (box) box.setAttribute('data-neighborhood', area.name);
      if (hops) {
        hops.hidden = !nearby.length;
        hops.innerHTML = nearby.length ? '<div class="sl-nb-wrap"><h2>Hop nearby</h2><div class="sl-nb-hops">' + nearby.map(function (item) {
          return '<a class="sl-nb-hop" href="/neighborhoods/' + encodeURIComponent(item.slug) + '">' + esc(item.name) + '</a>';
        }).join('') + '</div></div>' : '';
      }
      bindPhotoFallback(hero);
    }
    function toolbar() {
      return '<div class="sl-nb-toolbar">' +
        '<div class="sl-nb-filters" role="group" aria-label="Venue type">' + categories.map(function (item) {
          return '<button type="button" class="sl-nb-chip" data-category="' + item.id + '" aria-pressed="' + (state.category === item.id ? 'true' : 'false') + '">' + item.label + '</button>';
        }).join('') + '</div>' +
        '<label class="sl-nb-sort-label">Sort' +
          '<select class="sl-nb-sort" aria-label="Sort venues">' +
            '<option value="name"' + (state.sort === 'name' ? ' selected' : '') + '>Name</option>' +
            '<option value="open"' + (state.sort === 'open' ? ' selected' : '') + '>Open now</option>' +
            '<option value="photo"' + (state.sort === 'photo' ? ' selected' : '') + '>Photos first</option>' +
          '</select></label></div>';
    }
    function venueCard(venue) {
      var href = venue.slug ? '/venues/' + encodeURIComponent(venue.slug) : '/explore?venue=' + encodeURIComponent(venue.id || '');
      var open = venue.open_now_status === 'open' ? '<span class="sl-nb-open">Open now</span>' : venue.open_now_status === 'closed' ? '<span class="sl-nb-closed">Closed</span>' : 'Hours not confirmed';
      var meta = [venue.cuisine || venue.type, venue.neighborhood, open].filter(Boolean);
      var photo = photoBlock(venue.thumbnail_url, monogram(venue.name), '');
      return '<a class="sl-nb-venue" href="' + esc(href) + '">' + photo +
        '<span class="sl-nb-venue-body"><strong>' + esc(venue.name) + '</strong>' +
        '<span class="sl-nb-venue-meta">' + meta.map(function (part) {
          return String(part).indexOf('<span') === 0 ? part : esc(part);
        }).join(' · ') + '</span></span></a>';
    }
    function loadVenues(append) {
      if (state.loading) return;
      state.loading = true;
      var area = state.area;
      var url = '/api/neighborhoods/' + encodeURIComponent(area.slug) + '/venues?limit=24&offset=' + state.offset +
        '&sort=' + encodeURIComponent(state.sort) +
        (state.category !== 'all' ? '&category=' + encodeURIComponent(state.category) : '');
      var grid = document.getElementById('slNbVenues');
      if (!append) results.innerHTML = toolbar() + '<p class="sl-nb-status" role="status">Loading ' + esc(area.name) + ' venues…</p><div id="slNbVenues" class="sl-nb-venues"></div>';
      getJson(url).then(function (data) {
        var venues = data && Array.isArray(data.venues) ? data.venues : [];
        var host = document.getElementById('slNbVenues');
        if (!host) return;
        if (!append && !venues.length) {
          host.outerHTML = '<p class="sl-nb-status" role="status">No active venues are listed in ' + esc(area.name) + ' for that filter.</p>';
        } else {
          host.insertAdjacentHTML('beforeend', venues.map(venueCard).join(''));
          bindPhotoFallback(host);
        }
        var more = document.getElementById('slNbMore');
        if (more) more.remove();
        if (data && data.has_more) {
          results.insertAdjacentHTML('beforeend', '<button type="button" class="sl-nb-btn sl-nb-btn--ghost sl-nb-more" id="slNbMore">Show more</button>');
        }
        var note = results.querySelector('.sl-nb-status');
        if (note && venues.length) note.textContent = (data.total || venues.length) + ' venues in ' + area.name;
      }).catch(function () {
        if (append) state.offset = Math.max(0, state.offset - 24);
        if (!append) results.innerHTML = toolbar() + '<p class="sl-nb-status" role="status">Venue list unavailable. No substitute places are shown.</p>';
      }).then(function () { state.loading = false; });
    }

    results.addEventListener('click', function (event) {
      var category = event.target.closest('[data-category]');
      if (category) {
        state.category = category.getAttribute('data-category') || 'all';
        state.offset = 0;
        loadVenues(false);
        return;
      }
      if (event.target.id === 'slNbMore') {
        state.offset += 24;
        loadVenues(true);
        event.target.disabled = true;
      }
    });
    results.addEventListener('change', function (event) {
      if (!event.target.classList.contains('sl-nb-sort')) return;
      state.sort = event.target.value;
      state.offset = 0;
      loadVenues(false);
    });

    Promise.all([
      getJson('/api/neighborhoods/' + encodeURIComponent(slug)),
      getJson('/api/neighborhoods')
    ]).then(function (pair) {
      var area = pair[0];
      if (!area || area.found === false) {
        hero.innerHTML = '<div class="sl-nb-wrap"><p class="sl-nb-crumb"><a href="/neighborhoods">Neighborhoods</a></p><h1>Neighborhood not found</h1><p class="sl-nb-lede">' + esc(area && area.message || 'No SceneLink neighborhood matches that name.') + '</p></div>';
        var suggestions = area && area.suggestions || [];
        results.innerHTML = suggestions.length ? '<div class="sl-nb-hops">' + suggestions.map(function (item) {
          return '<a class="sl-nb-hop" href="/neighborhoods/' + encodeURIComponent(item.slug) + '">' + esc(item.name) + '</a>';
        }).join('') + '</div>' : '';
        return;
      }
      state.area = area;
      var list = pair[1] && Array.isArray(pair[1].neighborhoods) ? pair[1].neighborhoods : [];
      var nearby = list.filter(function (item) {
        if (!item || item.slug === area.slug || !item.counts || !(item.counts.venues > 0)) return false;
        return item.region === area.region || item.parent_slug === area.slug || item.slug === area.parent_slug || (area.parent_slug && item.parent_slug === area.parent_slug);
      }).sort(function (a, b) { return distance(area.center, a.center) - distance(area.center, b.center); }).slice(0, 8);
      renderHero(area, nearby);
      loadVenues(false);
    }).catch(function () {
      if (results) results.textContent = 'Neighborhood directory unavailable. No substitute places are shown.';
    });
  }
})();
