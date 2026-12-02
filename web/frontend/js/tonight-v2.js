/* Tonight's Picks: directory-backed choices, account saves and private planning. */
(function () {
  'use strict';
  const esc = value => window.SLConnected ? window.SLConnected.esc(value) : String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const keys = ['type', 'cuisine', 'neighborhood', 'vibe', 'price_level', 'features'];
  const labels = {restaurant:'Restaurants',cafe:'Cafés',bar:'Bars',cocktail_bar:'Cocktail bars',wine_bar:'Wine bars',lounge:'Lounges',rooftop_bar:'Rooftop bars',nightclub:'Nightclubs',music:'Music venues',live_music:'Music venues',pub:'Pubs',brewery:'Breweries',beer_hall:'Beer halls',dive_bar:'Dive bars'};
  const guides = {
    all: 'Start with a place to eat, drink or enjoy music. Save your options and make a private plan when you are ready.',
    restaurant: 'Find a restaurant for your first stop. Compare the listed cuisine, location and price before making plans.',
    bar: 'Find a place for drinks. Add a venue to your list or start a private plan from its card.',
    music: 'Explore music venues, then check Events or the venue’s programme for a dated performance.',
    nightclub: 'Explore places to dance. Check the venue’s programme, age policy and entry details before you go.',
    rooftop_bar: 'Explore rooftop bars. Confirm seasonal access and weather arrangements directly with the venue.'
  };
  let venues = [], generation = 0, offset = 0, total = 0, more = false, loading = false, failed = false, retryAppend = false, searchTimer;
  const state = {q:'', type:'all', cuisine:'', neighborhood:'', vibe:'', price_level:'', features:''};
  let drawerFocus, drawerOverflow = '', initialized = false;

  function readURL() {
    const params = new URLSearchParams(location.search);
    state.q = (params.get('q') || params.get('search') || '').trim();
    keys.forEach(key => { state[key] = (params.get(key) || '').trim(); });
    if (!Object.hasOwn(labels, state.type)) state.type = 'all';
    if (!/^[1-4]$/.test(state.price_level)) state.price_level = '';
    state.features = featureValues(state.features).join(',');
  }
  function featureValues(value) {
    const seen = new Set();
    return String(value || '').split(',').map(v => v.trim()).filter(v => {
      if (!v || seen.has(v.toLowerCase())) return false;
      seen.add(v.toLowerCase()); return true;
    }).slice(0,6);
  }
  function syncURL(method) {
    if (method === 'none') return;
    const url = new URL(location.href);
    ['q', 'search', ...keys].forEach(key => url.searchParams.delete(key));
    if (state.q) url.searchParams.set('q', state.q);
    keys.forEach(key => { if (state[key] && state[key] !== 'all') url.searchParams.set(key, state[key]); });
    const next = url.pathname + url.search + url.hash;
    if (next !== location.pathname + location.search + location.hash) history[method === 'replace' ? 'replaceState' : 'pushState'](history.state, '', next);
  }
  function selectionLabels() {
    const parts = [];
    if (state.type !== 'all') parts.push(labels[state.type]);
    if (state.q) parts.push('Search: ' + state.q);
    if (state.neighborhood) parts.push(state.neighborhood);
    if (state.cuisine) parts.push('Cuisine: ' + state.cuisine);
    if (state.vibe) parts.push('Vibe: ' + state.vibe);
    if (state.price_level) parts.push('$'.repeat(Number(state.price_level)));
    featureValues(state.features).forEach(value => parts.push('Feature: ' + value));
    return parts;
  }
  function syncControls() {
    document.querySelectorAll('[data-tonight-type]').forEach(button => {
      const active = button.dataset.tonightType === state.type;
      button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
    });
    const form = document.getElementById('tv2-curation-form');
    if (form) keys.forEach(key => { const control = form.elements.namedItem(key); if (control) control.value = state[key]; });
    const search = document.getElementById('tv2-search'); if (search && search.value !== state.q) search.value = state.q;
    const guide = document.getElementById('tv2-intent-guide');
    if (guide) guide.textContent = guides[state.type] || 'Compare the listed details, save your options and build a private plan around the places you choose.';
    const summary = document.getElementById('tv2-selection');
    if (summary) summary.textContent = selectionLabels().join(' · ') || 'All venue ideas';
    const clear = document.getElementById('tv2-clear'); if (clear) clear.disabled = selectionLabels().length === 0;
  }
  function mapVenue(v) {
    const type = String(v.type || '').toLowerCase();
    const category = ['restaurant','cafe','bakery'].includes(type) ? 'food' : ['music','live_music','nightclub','club'].includes(type) ? 'music' : ['bar','lounge','pub','brewery','wine_bar','cocktail_bar','rooftop_bar','beer_hall','dive_bar'].includes(type) ? 'drinks' : 'other';
    return {raw:v, id:v.id, name:v.name, category, type:labels[type] || (v.type || 'Venue').replace(/_/g,' '), location:v.neighborhood || v.city || '', price:/^[1-4]$/.test(String(v.price_level)) ? '$'.repeat(Number(v.price_level)) : '', img:(window.SLVenueImages && window.SLVenueImages.pick(v)) || v.thumbnail_url || '/assets/img/placeholder-venue.svg'};
  }
  async function loadVenues(append, historyMethod) {
    clearTimeout(searchTimer);
    const seq = ++generation, requestOffset = append ? offset : 0;
    failed = false; loading = true; retryAppend = !!append;
    if (!append) { venues = []; offset = 0; total = 0; more = false; }
    syncURL(historyMethod || (append ? 'none' : 'push')); syncControls(); renderAll();
    try {
      const params = {limit:100, offset:requestOffset, q:state.q};
      keys.forEach(key => { if (state[key] && state[key] !== 'all') params[key] = state[key]; });
      const data = await window.SLVenueData.list(params);
      if (seq !== generation) return;
      const seen = new Set(venues.map(v => v.id));
      data.venues.forEach(v => { if (!seen.has(v.id)) { seen.add(v.id); venues.push(mapVenue(v)); } });
      offset = requestOffset + data.venues.length;
      total = Number(data.total) || venues.length;
      more = data.venues.length > 0 && data.has_more === true;
    } catch (_) {
      if (seq !== generation) return;
      failed = true; more = false;
    }
    loading = false; renderAll();
  }
  function factsFor(v) {
    const raw = v.raw, facts = [];
    if (raw.type) facts.push('Listed as ' + String(raw.type).replace(/_/g,' '));
    if (v.location) facts.push(v.location);
    if (state.cuisine && raw.cuisine) facts.push('Cuisine: ' + raw.cuisine);
    if (state.vibe && raw.vibe) facts.push('Listed vibe: ' + raw.vibe);
    if (v.price) facts.push('Listed price: ' + v.price);
    const selected = featureValues(state.features).map(value => value.toLowerCase());
    const features = (Array.isArray(raw.features) ? raw.features : []).filter(value => typeof value === 'string');
    features.filter(value => selected.includes(value.toLowerCase())).forEach(value => facts.push('Lists ' + value));
    if (!facts.length) facts.push('Included in the venue directory');
    return facts;
  }
  function proofHTML(v) {
    if (!window.SLVenueProof) return '';
    return window.SLVenueProof.ratingHTML(v.raw) + window.SLVenueProof.bookingHTML(v.raw);
  }
  function renderCard(v) {
    const saved = !!(window.SLVenueActions && window.SLVenueActions.isSaved && window.SLVenueActions.isSaved(v.id));
    const licensed = window.SLVenueData.licensedPhotoMarkup ? window.SLVenueData.licensedPhotoMarkup(v.raw) : '';
    const image = licensed || '<img src="' + esc(v.img) + '" alt="' + esc(v.img.includes('placeholder-') ? 'Venue photo unavailable' : v.name) + '" loading="lazy">';
    return '<article class="tv2-card" data-sl-venue-id="' + esc(v.id) + '">' +
      '<div class="tv2-card-img">' + image + '<button type="button" class="tv2-card-save' + (saved ? ' saved' : '') + '" data-sl-action="save" data-sl-venue-id="' + esc(v.id) + '" aria-pressed="' + saved + '" aria-label="Save ' + esc(v.name) + ' to Want to Try"><i class="' + (saved ? 'fas' : 'far') + ' fa-heart" aria-hidden="true"></i></button></div>' +
      '<div class="tv2-card-body"><div class="tv2-card-type">' + esc(v.type) + '</div>' +
      '<h3 class="tv2-card-name"><button type="button" data-tonight-detail="' + esc(v.id) + '">' + esc(v.name) + '</button></h3>' +
      (v.raw.description ? '<p class="tv2-card-desc">' + esc(v.raw.description) + '</p>' : '') +
      '<div class="sl-night-fit"><h4>Why this fits</h4><ul>' + factsFor(v).map(fact => '<li>' + esc(fact) + '</li>').join('') + '</ul></div>' +
      '<div class="sl-night-card-proof">' + proofHTML(v) + '</div>' +
      '<div class="tv2-card-actions"><button type="button" class="tv2-card-btn-view" data-tonight-detail="' + esc(v.id) + '">Details</button>' +
      '<button type="button" class="sl-night-add-list" data-sl-action="add-to-list" data-sl-venue-id="' + esc(v.id) + '">Add to list</button>' +
      '<a class="sl-night-plan-link" href="/plan-with-friends?venue_id=' + encodeURIComponent(v.id) + '">Private plan</a></div></div></article>';
  }
  function renderSections() {
    const el = document.getElementById('tv2-sections'); if (!el) return;
    el.setAttribute('aria-busy', String(loading));
    if (loading && !venues.length) {
      el.innerHTML = '<div class="sl-night-empty" role="status"><h3>Finding places that fit…</h3><p>Your selection searches the full venue directory.</p></div>'; return;
    }
    if (!venues.length) {
      el.innerHTML = failed ? '<div class="sl-night-empty"><h3>We could not load your picks.</h3><p>Your selection is still here. Try loading it again.</p></div>' : '<div class="sl-night-empty"><h3>No places match this combination yet.</h3><p>Try a different venue type, remove a feature or broaden the neighborhood.</p><button type="button" data-tonight-reset>Reset selection</button><a href="/events">Browse reviewed events</a></div>'; return;
    }
    const sections = [{id:'food',title:'Restaurants & cafés'}, {id:'drinks',title:'Bars & lounges'}, {id:'music',title:'Music & dancing'}, {id:'other',title:'More places to explore'}];
    el.innerHTML = sections.map(section => {
      const matches = venues.filter(v => v.category === section.id); if (!matches.length) return '';
      return '<section class="tv2-section" aria-labelledby="tv2-section-' + section.id + '"><div class="tv2-section-head"><h2 class="tv2-section-title" id="tv2-section-' + section.id + '">' + section.title + '<span class="tv2-section-count">' + matches.length + ' shown</span></h2></div><div class="tv2-grid">' + matches.map(renderCard).join('') + '</div></section>';
    }).join('');
    if (window.SLVenueProof && window.SLVenueProof.mount) window.SLVenueProof.mount(el);
    if (window.SLVenueActions && window.SLVenueActions.syncButtons) window.SLVenueActions.syncButtons();
  }
  function renderAll() {
    renderSections();
    const stats = document.getElementById('tv2-stats');
    if (stats) stats.textContent = loading ? 'Finding matching venues…' : failed && !venues.length ? 'Venue directory unavailable' : venues.length + ' of ' + total + ' matching venues';
    const order = document.getElementById('tv2-order'); if (order) order.textContent = state.q ? 'Grouped by venue type · matches ordered by search relevance' : 'Grouped by venue type · alphabetical within each group';
    const pagination = document.getElementById('slTonightPagination'); if (!pagination) return;
    const previous = document.activeElement, restore = previous && previous.id === 'slTonightMore';
    pagination.innerHTML = '<p role="status" tabindex="-1" id="tv2-page-status">' + (failed ? (venues.length ? 'The next page could not load. Your current results are still shown.' : 'Venue service unavailable. Retry your current selection.') : loading ? 'Loading your selection…' : 'Showing ' + venues.length + ' of ' + total + ' matching directory records. Confirm hours and admission directly with the venue.') + '</p>' + ((more || failed || loading) ? '<button type="button" id="slTonightMore"' + (loading ? ' disabled' : '') + '>' + (loading ? 'Loading…' : failed ? 'Retry' : 'Load more venues') + '</button>' : '');
    const button = document.getElementById('slTonightMore');
    if (button) button.onclick = () => loadVenues(failed ? retryAppend : true, 'none');
    if (restore) (button || document.getElementById('tv2-page-status')).focus();
  }
  function clearFilters() {
    state.q = ''; keys.forEach(key => { state[key] = key === 'type' ? 'all' : ''; });
    return loadVenues(false);
  }
  function openModal(id) { return window.SLVenueDetail.open(id); }
  function closeModal() { if (window.SLVenueDetail && window.SLVenueDetail.close) window.SLVenueDetail.close(); }
  function toggleSave(id, button) { return window.SLVenueActions.save(id, button); }
  function togglePlan(id) { window.location.href = '/plan-with-friends' + (id ? '?venue_id=' + encodeURIComponent(id) : ''); }
  function showToast(message) {
    const el = document.getElementById('tv2-toast-container'); if (el) el.textContent = message;
  }
  function draftPlan() {
    closePlanDrawer();
    const prompt = 'Plan my night';
    if (window.__SL_PHASE8D_RECOVERY__) window.dispatchEvent(new CustomEvent('sl-concierge-draft', {detail:{prompt}}));
    else if (window.SLConcierge && typeof window.SLConcierge.draft === 'function') window.SLConcierge.draft(prompt);
    else window.location.assign('/tonight?ask=' + encodeURIComponent(prompt));
  }
  function renderPlanDrawer() {
    const body = document.getElementById('tv2-plan-drawer-body'); if (!body) return;
    body.innerHTML = '<div class="sl-night-plan-choices"><a href="/plan-with-friends"><strong>Start a private plan</strong><span>Choose your stops, then decide whether to invite accepted friends.</span></a><a href="/my-lists"><strong>Open My Lists</strong><span>Revisit saved places and lists you share with other people.</span></a><button type="button" data-tv2-ask-draft><strong>Ask the Concierge</strong><span>Start with an editable draft of the night you have in mind.</span></button></div>';
    body.querySelector('[data-tv2-ask-draft]').addEventListener('click', draftPlan);
  }
  function openPlanDrawer() {
    const drawer = document.getElementById('tv2-plan-drawer'); if (!drawer || drawer.classList.contains('visible')) return;
    window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
    drawerFocus = document.activeElement; drawerOverflow = document.body.style.overflow;
    renderPlanDrawer(); drawer.hidden = false; drawer.classList.add('visible'); drawer.setAttribute('aria-hidden','false');
    document.body.style.overflow = 'hidden'; drawer.querySelector('button[data-close-plan-drawer]').focus();
  }
  function closePlanDrawer() {
    const drawer = document.getElementById('tv2-plan-drawer'); if (!drawer || !drawer.classList.contains('visible')) return;
    drawer.classList.remove('visible'); drawer.setAttribute('aria-hidden','true'); drawer.hidden = true;
    document.body.style.overflow = drawerOverflow;
    if (drawerFocus && drawerFocus.isConnected) drawerFocus.focus();
  }
  function bindControls() {
    document.querySelectorAll('[data-tonight-type]').forEach(button => button.addEventListener('click', () => { state.type = button.dataset.tonightType; loadVenues(false); }));
    const form = document.getElementById('tv2-curation-form');
    if (form) form.addEventListener('submit', event => {
      event.preventDefault();
      keys.forEach(key => { const control = form.elements.namedItem(key); if (control) state[key] = control.value.trim(); });
      state.features = featureValues(state.features).join(','); loadVenues(false);
    });
    const search = document.getElementById('tv2-search');
    if (search) {
      search.addEventListener('input', () => { state.q = search.value.trim(); clearTimeout(searchTimer); searchTimer = setTimeout(() => loadVenues(false,'replace'),250); });
      search.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); state.q = search.value.trim(); loadVenues(false); }
        if (event.key === 'Escape') { event.preventDefault(); state.q = ''; loadVenues(false); }
      });
    }
    const searchButton = document.getElementById('tv2-search-button'); if (searchButton) searchButton.addEventListener('click', () => { state.q = search.value.trim(); loadVenues(false); });
    const clear = document.getElementById('tv2-clear'); if (clear) clear.addEventListener('click',clearFilters);
    document.getElementById('tv2-sections').addEventListener('click', event => {
      const detail = event.target.closest('[data-tonight-detail]'); if (detail) openModal(detail.dataset.tonightDetail);
      if (event.target.closest('[data-tonight-reset]')) clearFilters();
    });
    document.querySelectorAll('[data-open-plan-drawer]').forEach(button => button.addEventListener('click',openPlanDrawer));
    const drawer = document.getElementById('tv2-plan-drawer');
    if (drawer) {
      drawer.addEventListener('click', event => { if (event.target.closest('[data-close-plan-drawer]')) closePlanDrawer(); });
      drawer.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePlanDrawer(); }
        if (event.key === 'Tab') {
          const controls = [...drawer.querySelectorAll('a[href],button:not([disabled])')].filter(control => !control.classList.contains('tv2-plan-drawer-backdrop'));
          if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus(); }
          else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
        }
      });
    }
    window.addEventListener('popstate', () => { clearTimeout(searchTimer); readURL(); loadVenues(false,'none'); });
  }
  function init() {
    if (initialized) return; initialized = true;
    window.TV2 = {openModal, closeModal, toggleSave, togglePlan, reserve:openModal, inviteFriend:()=>togglePlan(), inviteAll:togglePlan, clearFilters, showToast, openPlanDrawer, closePlanDrawer, renderPlanDrawer};
    readURL(); bindControls(); loadVenues(false,'replace');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init,{once:true}); else init();
})();
