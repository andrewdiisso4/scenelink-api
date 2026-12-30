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

  function silhouetteSvg(path) {
    var d = String(path || '');
    if (!/^[\d.\sMLZ-]+$/i.test(d)) return '';
    return '<svg class="sl-nb-silhouette" viewBox="0 0 100 64" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="' + d + '"></path></svg>';
  }
  function photoBlock(url, fallback, badge, silhouette) {
    var mark = esc(fallback);
    var src = safeUrl(url);
    var extra = badge || '';
    var shape = silhouetteSvg(silhouette);
    var shapeAttr = shape ? ' data-silhouette="' + esc(String(silhouette || '')) + '"' : '';
    if (!src) {
      if (shape) return '<div class="sl-nb-photo sl-nb-photo--shape"' + shapeAttr + '>' + extra + shape + '</div>';
      return '<div class="sl-nb-photo sl-nb-photo--fallback" data-fallback="' + mark + '">' + extra +
        '<span class="sl-nb-monogram" aria-hidden="true">' + mark + '</span></div>';
    }
    return '<div class="sl-nb-photo" data-fallback="' + mark + '"' + shapeAttr + '><img loading="lazy" decoding="async" src="' + esc(src) + '" alt="">' + extra + '</div>';
  }
  function bindPhotoFallback(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll('.sl-nb-photo img, .sl-nb-hero-photo'), function (img) {
      if (img.__slNb) return;
      img.__slNb = true;
      img.addEventListener('error', function () {
        var frame = img.closest('.sl-nb-photo');
        if (frame) {
          var badge = frame.querySelector('.sl-nb-badge');
          var shape = silhouetteSvg(frame.getAttribute('data-silhouette'));
          if (shape) {
            frame.classList.remove('sl-nb-photo--fallback');
            frame.classList.add('sl-nb-photo--shape');
            frame.innerHTML = (badge ? badge.outerHTML : '') + shape;
            return;
          }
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
    // The results area keeps its loading height until the directory answers, so the newsletter band below never jumps.
    function loaded() { var box = status && status.closest('.sl-nb-results'); if (box) box.removeAttribute('data-sl-loading'); }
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
        var photo = photoBlock(area.hero_photo_url, monogram(area.name), '<span class="sl-nb-badge">' + esc(countLabel(area.counts.venues)) + '</span>', area.silhouette);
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
      loaded();
      state.areas = data && Array.isArray(data.neighborhoods) ? data.neighborhoods : [];
      if (data && Array.isArray(data.regions) && data.regions.length) state.regions = data.regions;
      var totals = data && data.totals || {};
      var withVenues = state.areas.filter(function (area) { return area.counts && area.counts.venues > 0; }).length;
      stats.innerHTML =
        '<li><strong>' + esc(withVenues) + '</strong><span>Neighborhoods</span></li>' +
        '<li><strong>' + esc(totals.venues != null ? Number(totals.venues).toLocaleString('en-US') : '—') + '</strong><span>Venues</span></li>' +
        (function () { var n = (state.regions || []).filter(function (r) { return r && r.id !== 'all'; }).length; return n ? '<li><strong>' + esc(n) + '</strong><span>Regions</span></li>' : ''; })();
      renderRegions();
      renderGrid();
    }).catch(function () {
      clearTimeout(timer);
      loaded();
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
    function previewPhotos(area) {
      return (area.preview_photos || []).map(function (item) {
        if (!item) return null;
        if (typeof item === 'string') return {url: item, venue_name: '', venue_slug: ''};
        return {url: item.url, venue_name: item.venue_name || '', venue_slug: item.venue_slug || ''};
      }).filter(function (item) { return item && safeUrl(item.url); });
    }
    function fitArea(map, L, area) {
      var b = area.bbox || {};
      var nums = [b.sw_lat, b.sw_lng, b.ne_lat, b.ne_lng].map(Number);
      if (nums.every(function (n) { return Number.isFinite(n); })) {
        map.fitBounds([[nums[0], nums[1]], [nums[2], nums[3]]], { padding: [28, 28], maxZoom: 16, animate: false });
        return;
      }
      var c = area.center || {};
      if (Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))) map.setView([Number(c.lat), Number(c.lng)], 14, { animate: false });
    }
    function drawBoundary(map, L, area) {
      if (!area.geojson || !L.geoJSON) return null;
      return L.geoJSON(area.geojson, {
        interactive: false,
        style: function () { return { color: '#e3bc54', weight: 2.5, opacity: 0.95, fillColor: '#e3bc54', fillOpacity: 0.12 }; }
      }).addTo(map);
    }
    function leafletReady() {
      var api = window.SLLeaflet;
      if (!api || typeof api.load !== 'function') return Promise.reject(new Error('unavailable'));
      return api.load();
    }
    function mountHeroMap(area) {
      var el = document.getElementById('slNbHeroMap');
      if (!el || el.__slNb) return;
      el.__slNb = true;
      leafletReady().then(function (L) {
        if (!el.isConnected) return;
        var map = L.map(el, {
          zoomControl: false, attributionControl: true, scrollWheelZoom: false, dragging: false,
          doubleClickZoom: false, boxZoom: false, keyboard: false, tap: false, touchZoom: false
        });
        if (window.SLMapCore) window.SLMapCore.decorate(L, map, { controls: false, keyboard: false, label: area.name + ' map' });
        drawBoundary(map, L, area);
        fitArea(map, L, area);
        setTimeout(function () { if (map.invalidateSize) map.invalidateSize(); }, 50);
      }).catch(function () {
        el.remove();
        hero.classList.add('sl-nb-hero--fallback');
      });
    }
    function renderGallery(area) {
      var host = document.getElementById('slNbGallery');
      if (!host) return;
      var photos = previewPhotos(area);
      if (photos.length < 2) { host.hidden = true; host.innerHTML = ''; return; }
      host.hidden = false;
      host.innerHTML = '<div class="sl-nb-wrap"><h2>Venue photos</h2><div class="sl-nb-strip">' + photos.map(function (item) {
        var href = item.venue_slug ? '/venues/' + encodeURIComponent(item.venue_slug) : '';
        var body = '<img loading="lazy" decoding="async" src="' + esc(safeUrl(item.url)) + '" alt="' + esc(item.venue_name || 'Venue photo') + '">' +
          '<span class="sl-nb-shot-name">' + esc(item.venue_name || 'Venue') + '</span>';
        return href ? '<a class="sl-nb-shot" href="' + esc(href) + '">' + body + '</a>' : '<div class="sl-nb-shot">' + body + '</div>';
      }).join('') + '</div></div>';
    }
    function venueHref(point) {
      if (point.slug) return '/venues/' + encodeURIComponent(point.slug);
      if (point.venue_slug) return '/venues/' + encodeURIComponent(point.venue_slug);
      return point.url || '';
    }
    function drawPins(map, L, points) {
      var C = window.SLMapCore;
      if (!C || !map.__slPins) return;
      map.__slPins.clearLayers();
      var zoom = map.getZoom ? map.getZoom() : 14;
      var cell = zoom >= 16 ? 0 : (zoom >= 14 ? 48 : 68);
      var groups = {}, order = [];
      points.forEach(function (point) {
        if (!Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng))) return;
        var key = 'all';
        if (cell && map.project) {
          var pt = map.project([Number(point.lat), Number(point.lng)], zoom);
          key = Math.floor(pt.x / cell) + ':' + Math.floor(pt.y / cell);
        }
        if (!groups[key]) { groups[key] = []; order.push(key); }
        groups[key].push(point);
      });
      order.forEach(function (key) {
        var group = groups[key];
        if (group.length === 1 || !cell) {
          group.forEach(function (point) {
            var name = point.name || point.title || 'Place';
            var category = point.kind === 'event' ? 'event' : (C.categories[point.category] ? point.category : C.categoryOf(point));
            var marker = L.marker([Number(point.lat), Number(point.lng)], {
              icon: C.pin(L, { item: point, category: category }),
              title: name, alt: name, keyboard: true, riseOnHover: true
            });
            var href = venueHref(point);
            marker.bindPopup(C.previewCard({
              name: name,
              image: point.thumbnail_url || '',
              kicker: point.kind === 'event' ? 'Event' : (point.cuisine || point.category || 'Venue'),
              meta: [point.neighborhood || point.venue_neighborhood || '', point.open_now_status === 'open' ? 'Open now' : ''].filter(Boolean).join(' · '),
              href: href,
              cta: 'View venue'
            }), { closeButton: true, autoPanPadding: [24, 24] });
            if (C.previewOnHover) C.previewOnHover(marker);
            marker.addTo(map.__slPins);
          });
          return;
        }
        var lat = 0, lng = 0, events = 0;
        group.forEach(function (point) { lat += Number(point.lat); lng += Number(point.lng); if (point.kind === 'event') events++; });
        var marker = L.marker([lat / group.length, lng / group.length], {
          icon: C.clusterIcon(L, group.length, { events: events === group.length }),
          title: group.length + ' places here. Zoom in', keyboard: true
        });
        marker.on('click', function () {
          var bounds = L.latLngBounds(group.map(function (point) { return [Number(point.lat), Number(point.lng)]; }));
          if (map.getZoom() >= 18) map.setView(bounds.getCenter(), 19, { animate: false });
          else map.fitBounds(bounds.pad(0.35), { maxZoom: 18, animate: false });
        });
        marker.addTo(map.__slPins);
      });
    }
    function mountAreaMap(area, immediate) {
      var canvas = document.getElementById('slNbMapCanvas');
      var link = document.getElementById('slNbMapFull');
      var href = '/map?neighborhood=' + encodeURIComponent(area.slug);
      if (link) link.href = href;
      if (!canvas || canvas.__slNbMap) return;
      function start() {
        if (canvas.__slNbMap) return;
        canvas.__slNbMap = true;
        leafletReady().then(function (L) {
          if (!canvas.isConnected) return;
          var map = L.map(canvas, { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
          if (window.SLMapCore) window.SLMapCore.decorate(L, map, { label: area.name + ' map' });
          drawBoundary(map, L, area);
          fitArea(map, L, area);
          map.__slPins = L.layerGroup ? L.layerGroup().addTo(map) : L.featureGroup().addTo(map);
          var points = [];
          var draw = function () { drawPins(map, L, points); };
          map.on('zoomend', draw);
          getJson('/api/map/points?neighborhood=' + encodeURIComponent(area.slug)).then(function (data) {
            points = (data && data.venues || []).concat(data && data.events || []);
            draw();
            setTimeout(function () { if (map.invalidateSize) map.invalidateSize(); }, 40);
          }).catch(function () {
            if (window.SLMapCore) window.SLMapCore.status(map, 'Places in ' + area.name + ' could not load.', 'warn', 6000);
          });
        }).catch(function () {
          canvas.innerHTML = '<p class="sl-nb-map-fallback">The map could not load. <a href="' + esc(href) + '">Open full map</a></p>';
        });
      }
      if (immediate || !('IntersectionObserver' in window)) { start(); return; }
      var watcher = new IntersectionObserver(function (entries) {
        if (entries.some(function (entry) { return entry.isIntersecting; })) {
          watcher.disconnect();
          start();
        }
      }, { rootMargin: '200px' });
      watcher.observe(canvas);
    }
    function renderHero(area, nearby) {
      var photo = area.hero_mode === 'photo' ? safeUrl(area.hero_photo_url) : '';
      var credit = (area.photo_credits || []).filter(function (item) { return item && item.url === area.hero_photo_url; })[0];
      var mapHref = '/map?neighborhood=' + encodeURIComponent(area.slug);
      hero.className = 'sl-nb-hero' + (photo ? '' : ' sl-nb-hero--map');
      hero.innerHTML =
        (photo
          ? '<img class="sl-nb-hero-photo" src="' + esc(photo) + '" alt="">'
          : '<div class="sl-nb-hero-map" id="slNbHeroMap" data-needs-leaflet></div>') +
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
      document.title = area.name + ' | SceneLink';
      var box = document.getElementById('sl-neighborhood-results');
      if (box) box.setAttribute('data-neighborhood', area.name);
      if (hops) {
        hops.hidden = !nearby.length;
        hops.innerHTML = nearby.length ? '<div class="sl-nb-wrap"><h2>Hop nearby</h2><div class="sl-nb-hops">' + nearby.map(function (item) {
          return '<a class="sl-nb-hop" href="/neighborhoods/' + encodeURIComponent(item.slug) + '">' + esc(item.name) + '</a>';
        }).join('') + '</div></div>' : '';
      }
      bindPhotoFallback(hero);
      renderGallery(area);
      if (!photo) mountHeroMap(area);
      mountAreaMap(area, !photo);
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
