[... earlier output omitted: 763 lines, 42961 characters dropped from the start ...]
        '.sl-h-step:hover .sl-h-num{background:#D4AF37;color:#000}</style>' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px;">' +
        '<div>' +
          '<div style="color:#D4AF37;font-size:10px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;margin-bottom:2px;">Next steps</div>' +
          '<div style="font-size:15px;font-weight:700;color:#fff;">Make SceneLink yours</div>' +
        '</div>' +
        '<button id="sl-h-close" aria-label="Dismiss" style="background:transparent;border:none;color:rgba(255,255,255,0.5);font-size:18px;cursor:pointer;padding:0;width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:6px;" onmouseover="this.style.background=\'rgba(255,255,255,0.1)\';this.style.color=\'#fff\'" onmouseout="this.style.background=\'transparent\';this.style.color=\'rgba(255,255,255,0.5)\'">&times;</button>' +
      '</div>' +
      '<div>' +
        '<a href="explore.html" class="sl-h-step">' +
          '<div class="sl-h-num">1</div>' +
          '<div><div style="font-size:12px;font-weight:600;color:#fff;">Save a venue</div>' +
          '<div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:1px;">Tap the heart on any spot</div></div>' +
        '</a>' +
        '<a href="my-lists.html" class="sl-h-step">' +
          '<div class="sl-h-num">2</div>' +
          '<div><div style="font-size:12px;font-weight:600;color:#fff;">Create your first list</div>' +
          '<div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:1px;">"Date night picks", "Best rooftops"\u2026</div></div>' +
        '</a>' +
        '<a href="plan-with-friends.html" class="sl-h-step">' +
          '<div class="sl-h-num">3</div>' +
          '<div><div style="font-size:12px;font-weight:600;color:#fff;">Invite a friend to plan</div>' +
          '<div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:1px;">SceneLink is better with your crew</div></div>' +
        '</a>' +
      '</div>' +
      '<button id="sl-h-gotit" style="width:100%;margin-top:12px;background:transparent;border:1px solid rgba(212,175,55,0.4);color:#D4AF37;font-weight:600;padding:9px;border-radius:10px;cursor:pointer;font-size:12px;font-family:inherit;transition:all 0.2s;" onmouseover="this.style.background=\'rgba(212,175,55,0.08)\'" onmouseout="this.style.background=\'transparent\'">Got it</button>';

    document.body.appendChild(wrap);
    document.getElementById('sl-h-close').addEventListener('click', closeCard);
    document.getElementById('sl-h-gotit').addEventListener('click', closeCard);
  }

  function init() {
    if (!shouldShow()) return;
    // Small delay so it doesn't fight with main onboarding teardown
    setTimeout(show, 1600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.SLHint = {
    show: function () { try { localStorage.removeItem(HINT_KEY); } catch (_) {} show(); },
    reset: function () { try { localStorage.removeItem(HINT_KEY); } catch (_) {} }
  };
})();

/* === js/sl-search-enhanced.js === */
/**
 * SceneLink — Enhanced Search (Tier 4D)
 * Attaches an autocomplete dropdown to any search input on the page.
 * Remembers recent searches in localStorage.
 * Hooks: .header-search-input, #searchInput, [data-sl-search], .sl-search-input
 */
(function () {
  'use strict';

  var RECENT_KEY = 'sl_recent_searches';
  var MAX_RECENT = 6;
  var DEBOUNCE_MS = 220;

  function apiBase() {
    return (window.SLConfig && (window.SLConfig.API_URL || window.SLConfig.API_BASE_URL)) ||
           (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) ||
           '/api';
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function loadRecents() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (_) { return []; }
  }

  function saveRecent(q) {
    q = String(q || '').trim();
    if (!q) return;
    var list = loadRecents().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); });
    list.unshift(q);
    if (list.length > MAX_RECENT) list = list.slice(0, MAX_RECENT);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch (_) {}
  }

  function ensureStyles() {
    if (document.getElementById('sl-search-enhanced-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-search-enhanced-style';
    st.textContent =
      '.sl-search-wrapper { position: relative; }' +
      '.sl-search-dropdown {' +
        'position: absolute; top: calc(100% + 6px); left: 0; right: 0;' +
        'background: #111; border: 1px solid rgba(212,175,55,0.2); border-radius: 12px;' +
        'box-shadow: 0 20px 60px rgba(0,0,0,0.6); z-index: 9998;' +
        'max-height: 440px; overflow-y: auto; display: none;' +
      '}' +
      '.sl-search-dropdown.open { display: block; }' +
      '.sl-search-section { padding: 10px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }' +
      '.sl-search-section:last-child { border-bottom: none; }' +
      '.sl-search-section-title {' +
        'font-size: 0.7rem; font-weight: 700; color: rgba(255,255,255,0.4);' +
        'text-transform: uppercase; letter-spacing: 0.08em; padding: 0 14px 6px;' +
      '}' +
      '.sl-search-item {' +
        'display: flex; align-items: center; gap: 10px; padding: 8px 14px;' +
        'cursor: pointer; transition: background 0.12s; color: #f5f5f5; font-size: 0.88rem;' +
      '}' +
      '.sl-search-item:hover, .sl-search-item.active { background: rgba(212,175,55,0.08); }' +
      '.sl-search-item-img { width: 34px; height: 34px; border-radius: 8px; object-fit: cover; background: #222; flex-shrink: 0; }' +
      '.sl-search-item-body { flex: 1; min-width: 0; }' +
      '.sl-search-item-name { font-weight: 600; color: #f5f5f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
      '.sl-search-item-meta { font-size: 0.74rem; color: rgba(255,255,255,0.5); margin-top: 2px; }' +
      '.sl-search-item-icon { width: 34px; height: 34px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(212,175,55,0.1); color: #D4AF37; flex-shrink: 0; }' +
      '.sl-search-empty { padding: 18px 14px; text-align: center; color: rgba(255,255,255,0.45); font-size: 0.85rem; }' +
      '.sl-search-loading { padding: 16px 14px; text-align: center; color: rgba(255,255,255,0.5); font-size: 0.85rem; }' +
      '.sl-search-recent-clear { font-size: 0.7rem; color: rgba(255,255,255,0.4); cursor: pointer; float: right; padding-right: 14px; }' +
      '.sl-search-recent-clear:hover { color: #D4AF37; }';
    document.head.appendChild(st);
  }

  function buildDropdown(input) {
    // Wrap input in a positioned container if not already
    var parent = input.parentElement;
    if (!parent.classList.contains('sl-search-wrapper')) {
      var wrap = document.createElement('div');
      wrap.className = 'sl-search-wrapper';
      parent.insertBefore(wrap, input);
      wrap.appendChild(input);
      parent = wrap;
    }
    var dd = parent.querySelector(':scope > .sl-search-dropdown');
    if (dd) return dd;
    dd = document.createElement('div');
    dd.className = 'sl-search-dropdown';
    parent.appendChild(dd);
    return dd;
  }

  function renderRecents(dd) {
    var recents = loadRecents();
    if (!recents.length) {
      dd.innerHTML = '<div class="sl-search-empty">Start typing to search venues, cuisines, or neighborhoods</div>';
      return;
    }
    dd.innerHTML =
      '<div class="sl-search-section">' +
        '<div class="sl-search-section-title">Recent <span class="sl-search-recent-clear" data-action="clear-recents">Clear</span></div>' +
        recents.map(function (q) {
          return '<div class="sl-search-item" data-query="' + escapeHtml(q) + '">' +
            '<div class="sl-search-item-icon"><i class="fas fa-clock-rotate-left"></i></div>' +
            '<div class="sl-search-item-body"><div class="sl-search-item-name">' + escapeHtml(q) + '</div></div>' +
          '</div>';
        }).join('') +
      '</div>';
  }

  function renderResults(dd, venues, query) {
    if (!venues.length) {
      dd.innerHTML = '<div class="sl-search-empty">No venues match “' + escapeHtml(query) + '”</div>';
      return;
    }
    dd.innerHTML =
      '<div class="sl-search-section">' +
        '<div class="sl-search-section-title">Venues</div>' +
        venues.slice(0, 8).map(function (v) {
          var img = v.image_url || '/assets/img/placeholder-venue.svg';
          var meta = [v.category || v.type, v.neighborhood, v.price_label].filter(Boolean).join(' · ');
          return '<div class="sl-search-item" data-venue-slug="' + escapeHtml(v.slug || '') + '" data-venue-id="' + escapeHtml(v.id || '') + '">' +
            '<img src="' + escapeHtml(img) + '" class="sl-search-item-img" alt="" loading="lazy" onerror="this.style.display=\'none\'">' +
            '<div class="sl-search-item-body">' +
              '<div class="sl-search-item-name">' + escapeHtml(v.name || '') + '</div>' +
              '<div class="sl-search-item-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
          '</div>';
        }).join('') +
      '</div>';
  }

  function attach(input) {
    // The shared header owns its keyboard, results and navigation contract.
    // Skip it on initial attach and every delayed scan. Dedicated page search stays intact.
    if (input.closest('.sl-universal-search, .sl-phase8-search-field') || input.__slSearchAttached) return;
    input.__slSearchAttached = true;
    ensureStyles();

    var dd = buildDropdown(input);
    var timer = null;
    var abortCtrl = null;

    function open() { dd.classList.add('open'); }
    function close() { dd.classList.remove('open'); }

    function navigateToVenue(slug, id) {
      if (slug) window.location.href = 'venue-details.html?slug=' + encodeURIComponent(slug);
      else if (id) window.location.href = 'venue-details.html?id=' + encodeURIComponent(id);
    }

    input.addEventListener('focus', function () {
      if (!input.value.trim()) renderRecents(dd);
      open();
    });

    input.addEventListener('input', function () {
      var q = input.value.trim();
      if (timer) clearTimeout(timer);
      if (abortCtrl) { try { abortCtrl.abort(); } catch (_) {} }
      if (!q) {
        renderRecents(dd);
        open();
        return;
      }
      dd.innerHTML = '<div class="sl-search-loading"><i class="fas fa-spinner fa-spin"></i> Searching…</div>';
      open();
      timer = setTimeout(function () {
        abortCtrl = new AbortController();
        fetch(apiBase() + '/venues/search?q=' + encodeURIComponent(q) + '&limit=10', { signal: abortCtrl.signal })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            var venues = (data && (data.venues || data.results)) || [];
            renderResults(dd, venues, q);
          })
          .catch(function (err) {
            if (err && err.name === 'AbortError') return;
            dd.innerHTML = '<div class="sl-search-empty">Could not search right now</div>';
          });
      }, DEBOUNCE_MS);
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        var q = input.value.trim();
        if (q) saveRecent(q);
        // First item dispatch
        var first = dd.querySelector('.sl-search-item');
        if (first) {
          var slug = first.getAttribute('data-venue-slug');
          var id = first.getAttribute('data-venue-id');
          var query = first.getAttribute('data-query');
          if (slug || id) { navigateToVenue(slug, id); return; }
          if (query) { input.value = query; input.dispatchEvent(new Event('input')); return; }
        }
      } else if (e.key === 'Escape') {
        close();
      }
    });

    dd.addEventListener('click', function (e) {
      var item = e.target.closest('.sl-search-item');
      var clearBtn = e.target.closest('[data-action="clear-recents"]');
      if (clearBtn) {
        e.stopPropagation();
        try { localStorage.removeItem(RECENT_KEY); } catch (_) {}
        renderRecents(dd);
        return;
      }
      if (!item) return;
      var slug = item.getAttribute('data-venue-slug');
      var id = item.getAttribute('data-venue-id');
      var query = item.getAttribute('data-query');
      if (slug || id) {
        saveRecent(input.value.trim() || item.querySelector('.sl-search-item-name').textContent);
        navigateToVenue(slug, id);
      } else if (query) {
        input.value = query;
        input.dispatchEvent(new Event('input'));
        input.focus();
      }
    });

    // Close on outside click
    document.addEventListener('click', function (e) {
      if (!dd.contains(e.target) && e.target !== input) close();
    });
  }

  function init() {
    var selectors = [
      '.header-search-input',
      '#searchInput',
      '[data-sl-search]',
      '.sl-search-input',
      'input[type="search"]'
    ];
    document.querySelectorAll(selectors.join(',')).forEach(function (inp) {
      if (inp.tagName !== 'INPUT') return;
      attach(inp);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Re-scan for late-added search inputs
  setTimeout(init, 1000);
  setTimeout(init, 3000);

  window.SLSearchEnhanced = { init: init, attach: attach };
})();

/* === js/sl-search-ai-bridge.js === */
/* =====================================================
 * SceneLink — AI-Powered Search Bridge (launch-polish)
 * Adds AI concierge augmentation to the search bars on
 * nightlife.html + explore.html.
 *
 * Behavior:
 *  - If the user types a short keyword query (<= 3 words, no verbs),
 *    normal filter behavior runs (existing search).
 *  - If the user types a natural-language query ("where can I get
 *    tapas under $40 in the Seaport"), we detect intent and surface
 *    a small "Ask SceneLink" chip that opens the concierge with that
 *    exact query pre-filled.
 *  - We also add a sparkle button next to the search icon that
 *    ALWAYS opens the concierge with the current input contents.
 * ===================================================== */
(function () {
    'use strict';

    // Phase 5D-C4: Run on Home, Tonight, Explore, Nightlife, Events, Plans, Friends, Business
    var path = (location.pathname || '').toLowerCase();
    var onTargetPage = (
        /(index|home|tonight|nightlife|explore|events|plans|friends|business)\.html?$/.test(path) ||
        ['/','/index','/home','/tonight','/nightlife','/explore','/events','/plans','/friends','/business'].indexOf(path.replace(/\/$/,'')) >= 0
    );
    if (!onTargetPage) return;

    // Phase 5D-C4: Collect active filter chips on the page so they ride with the AI query.
    // We look for buttons with class names containing 'chip' that have aria-pressed='true' OR class 'active'
    function collectActiveFilters() {
        var chips = document.querySelectorAll('.tv2-chip.active, .nl-chip.active, .filter-chip.active, [class*="chip"][aria-pressed="true"]');
        var labels = [];
        chips.forEach(function (c) {
            var t = (c.getAttribute('data-vibe') || c.getAttribute('data-type') || c.getAttribute('data-price') || c.getAttribute('data-time') || c.textContent || '').trim();
            if (t && labels.indexOf(t) < 0) labels.push(t);
        });
        return labels;
    }

    function buildAIQuery(rawInput) {
        var q = (rawInput || '').trim();
        var filters = collectActiveFilters();
        if (!filters.length) return q || 'Help me plan my night in Boston';
        var filterStr = filters.join(', ');
        if (!q) return 'Recommend Boston venues matching: ' + filterStr;
        return q + ' (filters: ' + filterStr + ')';
    }

    function looksLikeNaturalQuery(q) {
        if (!q) return false;
        q = q.trim();
        if (q.length < 10) return false;
        // Word count > 3 suggests natural language
        var words = q.split(/\s+/).length;
        if (words >= 4) return true;
        // Contains question words or common intent phrases
        return /\b(where|what|when|who|how|best|top|near me|good for|under \$|cheap|fancy|date night|for my birthday|first date)\b/i.test(q);
    }

    function openConciergeWith(query) {
        query = String(query || '').slice(0,500);
        // Search handoffs are editable drafts. Never call ask() or click an auto-send CTA.
        if (window.__SL_PHASE8D_RECOVERY__) {
            window.dispatchEvent(new CustomEvent('sl-concierge-draft', {detail:{prompt:query}}));
        } else if (window.SLConcierge && typeof window.SLConcierge.draft === 'function') {
            window.SLConcierge.draft(query);
        } else {
            window.location.href = 'tonight.html?ask=' + encodeURIComponent(query);
        }
        return true;
    }

    function injectAIChip(inputEl) {
        if (!inputEl || inputEl._slAIChip) return;
        // Header search and the home hero already have one Concierge action.
        // A second sparkle here is the duplicate "Ask AI" beside "Ask Concierge".
        if (inputEl.closest && inputEl.closest('.sl-universal-search, .sl-phase8-search-row, .sl-phase8-search-field')) return;
        inputEl._slAIChip = true;

        // Wrap input in a relative container if not already
        var parent = inputEl.parentElement;
        if (!parent) return;
        parent.classList.add('sl-search-ai-host');
        if (getComputedStyle(parent).position === 'static') {
            parent.style.position = 'relative';
        }

        // Create sparkle button
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sl-search-ai-btn';
        btn.title = 'Ask SceneLink Concierge';
        btn.setAttribute('aria-label', 'Ask SceneLink Concierge');
        btn.innerHTML = '<i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span class="sl-search-ai-label">Ask AI</span>';
        btn.style.cssText = [
            'position:static',
            'flex:0 0 44px',
            'transform:none',
            'width:44px',
            'height:44px',
            'border-radius:10px',
            'border:none',
            'cursor:pointer',
            'display:flex',
            'align-items:center',
            'justify-content:center',
            'background:linear-gradient(135deg,#D4AF37,#B8941F)',
            'color:#0a0a0a',
            'box-shadow:0 4px 12px rgba(212,175,55,0.35)',
            'z-index:10',
            'transition:transform .15s ease,box-shadow .15s ease'
        ].join(';');
        btn.onmouseenter = function () {
            this.style.transform = 'none';
            this.style.boxShadow = '0 6px 18px rgba(212,175,55,0.55)';
        };
        btn.onmouseleave = function () {
            this.style.transform = 'none';
            this.style.boxShadow = '0 4px 12px rgba(212,175,55,0.35)';
        };
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            // Phase 5D-C4: build AI query that includes active filter chips
            var q = buildAIQuery(inputEl.value);
            openConciergeWith(q);
        });

        parent.appendChild(btn);

        // Also: intercept Enter key when query looks natural — offer AI path
        inputEl.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                var q = (inputEl.value || '').trim();
                if (looksLikeNaturalQuery(q)) {
                    // Show a soft suggestion toast (non-blocking)
                    showAISuggestion(q, inputEl);
                }
            }
        });

        // The action is in normal flow; no overlay padding is needed.

    }

    function showAISuggestion(query, inputEl) {
        // Remove existing suggestion
        var existing = document.getElementById('slAISuggestChip');
        if (existing) existing.remove();

        var chip = document.createElement('div');
        chip.id = 'slAISuggestChip';
        chip.style.cssText = [
            'position:fixed',
            'bottom:90px',
            'right:20px',
            'background:linear-gradient(135deg,rgba(212,175,55,0.98),rgba(184,148,31,0.98))',
            'color:#0a0a0a',
            'padding:14px 18px',
            'border-radius:14px',
            'box-shadow:0 16px 40px rgba(0,0,0,0.45),0 0 0 1px rgba(212,175,55,0.3)',
            'cursor:pointer',
            'z-index:10000',
            'max-width:340px',
            'font-family:inherit',
            'display:flex',
            'align-items:center',
            'gap:10px',
            'animation:slChipIn .4s cubic-bezier(0.18,0.89,0.32,1.28)'
        ].join(';');
        chip.innerHTML =
            '<i class="fas fa-wand-magic-sparkles" style="font-size:18px;flex-shrink:0"></i>' +
            '<div style="flex:1;min-width:0">' +
            '<div style="font-weight:700;font-size:13px;margin-bottom:2px">Try this with AI Concierge</div>' +
            '<div style="font-size:12px;opacity:0.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
            query.replace(/</g, '&lt;') + '</div></div>' +
            '<button type="button" aria-label="Dismiss" style="background:rgba(10,10,10,0.15);border:none;width:26px;height:26px;border-radius:8px;cursor:pointer;color:#0a0a0a;font-weight:700;flex-shrink:0">&times;</button>';

        chip.addEventListener('click', function (e) {
            if (e.target.tagName === 'BUTTON') {
                chip.remove();
                return;
            }
            openConciergeWith(query);
            chip.remove();
        });

        document.body.appendChild(chip);
        setTimeout(function () { if (chip.parentNode) chip.remove(); }, 8000);
    }

    function init() {
        // Inject keyframe once
        if (!document.getElementById('slAIBridgeStyles')) {
            var st = document.createElement('style');
            st.id = 'slAIBridgeStyles';
            st.textContent = '@keyframes slChipIn{from{transform:translateY(20px);opacity:0}to{transform:translateY(0);opacity:1}}';
            document.head.appendChild(st);
        }

        // Primary search inputs on both pages
        var selectors = [
            '#slSearchInput',
            '#slMapSearchInput',
            '.sl-map-searchbar input',
            '.sl-search-input',
            'input[data-sl-search]',
            'input[placeholder*="earch" i]'
        ];
        selectors.forEach(function (sel) {
            var els = document.querySelectorAll(sel);
            els.forEach(injectAIChip);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
    // Also re-scan once after delayed script loads
    setTimeout(init, 1200);
})();

/* === js/smart-routing.js === */
// Smart Routing System - Enhanced Navigation & Page Transitions
// Handles intelligent routing to enhanced pages with smooth transitions

class SmartRouter {
    constructor() {
        // Explicit public route aliases from _redirects, plus the legacy profile page.
        this.routes = new Map();
        const aliases = {
            'social-feed.html': ['social-feed', 'social', 'social.html', 'feed', 'feed.html'],
            'my-lists.html': ['my-lists', 'lists', 'lists.html', 'saved', 'saved.html', 'favorites'],
            'profile.html': ['profile', 'profile-v2.html', 'friends', 'friends.html'],
            'explore.html': ['explore'],
            'plan-with-friends.html': ['plan-with-friends', 'group-planning', 'group', 'plan-night', 'plan', 'plan.html', 'plans', 'plans.html'],
            'events.html': ['events'],
            'nightlife.html': ['nightlife']
        };
        Object.entries(aliases).forEach(([target, paths]) => {
            [target, ...paths].forEach(path => this.routes.set('/' + path, '/' + target));
        });
        
        this.init();
    }

    init() {
        this.setupNavigationInterceptors();
        this.setupSmoothTransitions();
        this.updateAllNavigationLinks();
        this.setupBackButton();
    }

    setupNavigationInterceptors() {
        // Intercept all navigation clicks
        document.addEventListener('click', (e) => {
            const link = e.target.closest('a[href]');
            if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey ||
                e.shiftKey || e.altKey || link.hasAttribute('download') ||
                (link.target && link.target !== '_self')) return;

            const href = link.getAttribute('href');
            
            // Check if it's an internal link that needs routing
            if (this.shouldIntercept(href)) {
                e.preventDefault();
                this.navigateTo(href, link);
            }
        });
    }

    routeURL(href) {
        // Fragment-only links are in-page controls, not page aliases.
        if (!href || !href.trim() || href.trim().startsWith('#')) return null;
        try {
            const url = new URL(href, document.baseURI);
            if (!['http:', 'https:'].includes(url.protocol) || url.origin !== window.location.origin ||
                url.username || url.password || !this.routes.has(url.pathname)) return null;
            url.pathname = this.routes.get(url.pathname);
            return url;
        } catch (_) {
            return null;
        }
    }

    shouldIntercept(href) {
        return !!this.routeURL(href);
    }

    navigateTo(href, element) {
        // Add transition class
        document.body.classList.add('page-transitioning');
        
        // Smooth scroll to top
        window.scrollTo({ top: 0, behavior: 'smooth' });
        
        // Navigate after transition
        setTimeout(() => {
            window.location.href = href;
        }, 300);
    }

    setupSmoothTransitions() {
        // Add CSS for smooth transitions
        if (!document.getElementById('smoothTransitionStyles')) {
            const style = document.createElement('style');
            style.id = 'smoothTransitionStyles';
            style.textContent = `
                body {
                    transition: opacity 0.3s ease;
                }
                
                body.page-transitioning {
                    opacity: 0.95;
                }
                
                /* Micro-interactions */
                .nav-link,
                .nav-icon-btn,
                .btn-header-primary,
                .mobile-menu-btn {
                    transition: all 0.2s ease;
                    position: relative;
                }
                
                .nav-link:hover,
                .nav-icon-btn:hover {
                    transform: translateY(-2px);
                }
                
                .nav-link:active,
                .nav-icon-btn:active {
                    transform: translateY(0);
                }
                
                /* Button ripple effect */
                .btn-header-primary {
                    overflow: hidden;
                }
                
                .btn-header-primary::after {
                    content: '';
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    width: 0;
                    height: 0;
                    border-radius: 50%;
                    background: rgba(255, 255, 255, 0.3);
                    transform: translate(-50%, -50%);
                    transition: width 0.6s, height 0.6s;
                }
                
                .btn-header-primary:active::after {
                    width: 300px;
                    height: 300px;
                }
                
                /* Icon animations */
                .nav-icon-btn svg {
                    transition: all 0.3s ease;
                }
                
                .nav-icon-btn:hover svg {
                    stroke: #D4AF37;
                    filter: drop-shadow(0 0 8px rgba(212, 175, 55, 0.5));
                }
                
                /* Active page indicator */
                .nav-link.active::after {
                    content: '';
                    position: absolute;
                    bottom: -8px;
                    left: 0;
                    right: 0;
                    height: 2px;
                    background: #D4AF37;
                    animation: slideIn 0.3s ease;
                }
                
                @keyframes slideIn {
                    from {
                        transform: scaleX(0);
                    }
                    to {
                        transform: scaleX(1);
                    }
                }
                
                /* Card hover effects */
                .venue-card,
                .event-card,
                .list-card,
                .post-card {
                    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
                }
                
                .venue-card:hover,
                .event-card:hover,
                .list-card:hover,
                .post-card:hover {
                    transform: translateY(-8px);
                    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
                }
                
                /* Button hover effects */
                .btn-primary,
                .btn-secondary {
                    transition: all 0.2s ease;
                    position: relative;
                    overflow: hidden;
                }
                
                .btn-primary::before,
                .btn-secondary::before {
                    content: '';
                    position: absolute;
                    top: 0;
                    left: -100%;
                    width: 100%;
                    height: 100%;
                    background: linear-gradient(90deg, transparent, rgba(255,255,255,0.2), transparent);
                    transition: left 0.5s ease;
                }
                
                .btn-primary:hover::before,
                .btn-secondary:hover::before {
                    left: 100%;
                }
                
                /* Loading animation */
                .loading-indicator {
                    display: inline-block;
                    width: 20px;
                    height: 20px;
                    border: 3px solid rgba(212, 175, 55, 0.3);
                    border-top-color: #D4AF37;
                    border-radius: 50%;
                    animation: spin 0.8s linear infinite;
                }
                
                @keyframes spin {
                    to { transform: rotate(360deg); }
                }
                
                /* Fade in animation for content */
                .fade-in {
                    animation: fadeIn 0.5s ease;
                }
                
                @keyframes fadeIn {
                    from {
                        opacity: 0;
                        transform: translateY(20px);
                    }
                    to {
                        opacity: 1;
                        transform: translateY(0);
                    }
                }
                
                /* Stagger animation for lists */
                .stagger-item {
                    opacity: 0;
                    animation: staggerFadeIn 0.5s ease forwards;
                }
                
                .stagger-item:nth-child(1) { animation-delay: 0.1s; }
                .stagger-item:nth-child(2) { animation-delay: 0.2s; }
                .stagger-item:nth-child(3) { animation-delay: 0.3s; }
                .stagger-item:nth-child(4) { animation-delay: 0.4s; }
                .stagger-item:nth-child(5) { animation-delay: 0.5s; }
                
                @keyframes staggerFadeIn {
                    to {
                        opacity: 1;
                        transform: translateY(0);
                    }
                }
            `;
            document.head.appendChild(style);
        }
    }

    updateAllNavigationLinks() {
        document.querySelectorAll('a[href]').forEach(link => {
            const url = this.routeURL(link.getAttribute('href'));
            if (url) link.setAttribute('href', url.pathname + url.search + url.hash);
        });
        this.markActivePage();
    }

    markActivePage() {
        const currentPage = window.location.pathname.split('/').pop() || 'index.html';
        
        // Remove active class from all nav links
        document.querySelectorAll('.nav-link').forEach(link => {
            link.classList.remove('active');
        });
        
        // Add active class to current page link
        document.querySelectorAll('.nav-link').forEach(link => {
            const href = link.getAttribute('href');
            if (href && href.includes(currentPage)) {
                link.classList.add('active');
            }
        });
        
        // Special handling for home page
        if (currentPage === 'index.html' || currentPage === '') {
            const homeLink = document.querySelector('.nav-link[href="index.html"], .nav-link[href="/"]');
            if (homeLink) homeLink.classList.add('active');
        }
    }

    setupBackButton() {
        // Handle browser back button
        window.addEventListener('popstate', () => {
            document.body.classList.add('page-transitioning');
            setTimeout(() => {
                document.body.classList.remove('page-transitioning');
            }, 300);
        });
    }

    // Utility function to add loading indicator
    showLoading(element) {
        const loader = document.createElement('span');
        loader.className = 'loading-indicator';
        element.appendChild(loader);
        return loader;
    }

    hideLoading(loader) {
        if (loader && loader.parentNode) {
            loader.parentNode.removeChild(loader);
        }
    }

    // Add fade-in animation to elements
    animateFadeIn(selector) {
        const elements = document.querySelectorAll(selector);
        elements.forEach((el, index) => {
            el.classList.add('fade-in');
            el.style.animationDelay = `${index * 0.1}s`;
        });
    }

    // Add stagger animation to list items
    animateStagger(selector) {
        const elements = document.querySelectorAll(selector);
        elements.forEach(el => {
            el.classList.add('stagger-item');
        });
    }
}

// Initialize smart router when DOM is ready
let smartRouter;
document.addEventListener('DOMContentLoaded', () => {
    smartRouter = new SmartRouter();
    
    // Add fade-in animations to main content
    smartRouter.animateFadeIn('.hero-section, .section');
    
    // Add stagger animations to cards
    smartRouter.animateStagger('.venue-card, .event-card, .list-card, .post-card');
});

// Export for use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = SmartRouter;
}

/* === js/sl-phase7d-polish.js === */
/* Phase 7D — Premium polish runtime hooks
 * - Top loading bar during navigation
 * - Heart-pop animation when favoriting (hooks into existing favorite buttons)
 * - AI Concierge typing-dots polisher
 * - Image lazy-load fade-in
 *
 * Runs after DCL. Idempotent.
 */
(function () {
  'use strict';
  if (window.__sl_polish_loaded) return;
  window.__sl_polish_loaded = true;

  // ── Top loading bar ───────────────────────────────────────────────
  function ensureLoaderEl() {
    var el = document.getElementById('sl-top-loader');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sl-top-loader';
      el.className = 'sl-top-loader';
      document.body && document.body.appendChild(el);
    }
    return el;
  }
  function showLoader() {
    var el = ensureLoaderEl();
    if (el) el.classList.add('active');
  }
  function hideLoader() {
    var el = document.getElementById('sl-top-loader');
    if (el) el.classList.remove('active');
  }
  // Fire on link click that navigates within site
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    if (a.target === '_blank') return;
    try {
      var u = new URL(href, location.href);
      if (u.origin !== location.origin) return;
      if (u.pathname === location.pathname && u.search === location.search) return;
    } catch (_) { return; }
    showLoader();
  }, true);
  window.addEventListener('pageshow', hideLoader);
  window.addEventListener('beforeunload', showLoader);

  // ── Heart pop when favorite button is clicked ─────────────────────
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-fav-btn], .sl-fav-btn, .sl-venue-save-btn, .fav-btn, [data-action="favorite"]');
    if (!btn) return;
    var icon = btn.querySelector('i.fa-heart, .fa-heart, .fas');
    if (icon) {
      icon.classList.remove('sl-heart-pop');
      // restart animation
      void icon.offsetWidth;
      icon.classList.add('sl-heart-pop');
      setTimeout(function () { icon.classList.remove('sl-heart-pop'); }, 500);
    }
  });

  // ── Image fade-in on load ─────────────────────────────────────────
  function markLoaded(img) {
    if (img.complete && img.naturalWidth > 0) {
      img.classList.add('sl-img-loaded');
    } else {
      img.addEventListener('load', function () { img.classList.add('sl-img-loaded'); }, { once: true });
      img.addEventListener('error', function () { img.classList.add('sl-img-loaded'); }, { once: true });
    }
  }
  function markAll() {
    document.querySelectorAll('img[loading="lazy"]:not(.sl-img-loaded)').forEach(markLoaded);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markAll);
  } else {
    markAll();
  }
  // Watch for newly inserted images (venue cards, etc.)
  if ('MutationObserver' in window) {
    var mo = new MutationObserver(function (records) {
      for (var r of records) {
        for (var n of r.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.matches && n.matches('img[loading="lazy"]')) markLoaded(n);
          if (n.querySelectorAll) n.querySelectorAll('img[loading="lazy"]').forEach(markLoaded);
        }
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  // ── AI Concierge typing indicator helper ─────────────────────────
  // Public API: window.SLPolish.showTyping(container) returns the typing element.
  // Concierge can call SLPolish.showTyping(panel) → polished dots, .hideTyping() to remove.
  window.SLPolish = window.SLPolish || {};
  window.SLPolish.showTyping = function (container) {
    if (!container) return null;
    var existing = container.querySelector('.sl-typing-dots');
    if (existing) return existing;
    var d = document.createElement('div');
    d.className = 'sl-typing-dots';
    d.setAttribute('aria-label', 'Thinking…');
    d.innerHTML = '<span></span><span></span><span></span>';
    container.appendChild(d);
    return d;
  };
  window.SLPolish.hideTyping = function (container) {
    if (!container) return;
    var d = container.querySelector('.sl-typing-dots');
    if (d) d.remove();
  };
  window.SLPolish.showLoader = showLoader;
  window.SLPolish.hideLoader = hideLoader;
})();
