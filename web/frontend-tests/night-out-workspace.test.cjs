'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
const reply = (body, status = 200) => ({ok:status >= 200 && status < 300, status, json:async()=>body});
const venue = (id, extra = {}) => ({id, name:'Fixture ' + id, type:'bar', neighborhood:'Back Bay', lat:null, lng:null, source:'Synthetic test fixture', ...extra});
async function until(check, message) {
  for (let i = 0; i < 80; i++) { if (check()) return; await pause(); }
  assert.fail(message);
}
async function harness(t, page, serve, query = '', options = {}) {
  const errors = [], calls = [], details = [], proofRecords = [], proofMounts = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(read(page + '.html'), {url:'https://scenelink.test/' + page + query, runScripts:'outside-only', pretendToBeVisual:true, virtualConsole:vc});
  const w = dom.window;
  t.after(() => { dom.window.close(); assert.deepEqual(errors, []); });
  w.AbortController = AbortController;
  w.matchMedia = () => ({matches:false});
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.localStorage.setItem('tp-saved-v2', options.legacySaved || 'malformed stale browser data');
  w.localStorage.setItem('tp-plan-v2', 'malformed stale browser data');
  if (options.signedIn) w.localStorage.setItem('sl_jwt_token', 'fixture-session-A');
  w.fetch = async (input, opts = {}) => {
    const url = new URL(String(input), w.location.href), call = {url, method:opts.method || 'GET', opts}; calls.push(call);
    return serve(call, w);
  };
  w.eval(read('js/sl-connected-api.js'));
  w.eval(read('js/sl-connected-actions.js'));
  w.SLVenueDetail = {open:id => details.push(id), close() {}};
  if (options.proof) w.SLVenueProof = {
    ratingHTML(v) { proofRecords.push(v); return v.google_rating?.status === 'available' ? '<button type="button" class="sl-proof-rating">Google rating</button>' : ''; },
    bookingHTML(v) { return v.booking.status === 'external_link' ? '<a class="sl-proof-booking" href="' + w.SLConnected.esc(v.booking.url) + '">Booking site</a>' : ''; },
    mount(el) { proofMounts.push(el); }
  };
  if (page === 'nightlife') {
    for (const script of ['sl-perf-loader', 'sl-discovery-map', 'sl-discovery-filters']) w.eval(read('js/' + script + '.js'));
    w.SLDiscoveryMap.mount = function () {};
  }
  w.eval(read('js/' + (page === 'tonight' ? 'tonight-v2' : 'nightlife-explore-match') + '.js'));
  await pause();
  return {w, d:w.document, calls, details, errors, proofRecords, proofMounts};
}
const directoryCalls = h => h.calls.filter(call => /^\/api\/venues(?:\/nightlife)?$/.test(call.url.pathname));

test('Tonight sends intent and detailed filters to the full directory, and reset issues a fresh unfiltered search', async t => {
  const h = await harness(t, 'tonight', async ({url}) => reply({venues:[venue(url.searchParams.get('type') || 'all', {type:url.searchParams.get('type') || 'bar', cuisine:'Italian', vibe:'cozy', features:['Live Music','Outdoor Seating'], price_level:2})], total:1}), '?q=original');
  h.d.querySelector('[data-tonight-type="music"]').click(); await pause();
  let params = directoryCalls(h).at(-1).url.searchParams;
  assert.equal(params.get('type'), 'music'); assert.equal(params.get('offset'), '0'); assert.equal(params.get('q'), 'original');
  assert.equal(h.d.querySelector('[data-tonight-type="music"]').getAttribute('aria-pressed'), 'true');
  assert.match(h.d.getElementById('tv2-intent-guide').textContent, /dated performance/);
  const form = h.d.getElementById('tv2-curation-form');
  for (const [key,value] of Object.entries({type:'lounge', cuisine:'Italian', neighborhood:'Back Bay', vibe:'cozy', price_level:'2', features:'Live Music, Outdoor Seating,live music'})) form.elements.namedItem(key).value = value;
  form.dispatchEvent(new h.w.Event('submit', {bubbles:true, cancelable:true})); await pause();
  params = directoryCalls(h).at(-1).url.searchParams;
  for (const [key,value] of Object.entries({type:'lounge', cuisine:'Italian', neighborhood:'Back Bay', vibe:'cozy', price_level:'2', features:'Live Music,Outdoor Seating'})) assert.equal(params.get(key),value);
  assert.match(h.d.querySelector('.sl-night-fit').textContent, /Cuisine: Italian/);
  assert.match(h.d.querySelector('.sl-night-fit').textContent, /Listed vibe: cozy/);
  assert.match(h.d.querySelector('.sl-night-fit').textContent, /Lists Outdoor Seating/);
  assert.equal(h.d.querySelector('.sl-night-plan-link').getAttribute('href'), '/plan-with-friends?venue_id=lounge');
  h.d.getElementById('tv2-clear').click(); await pause();
  params = directoryCalls(h).at(-1).url.searchParams;
  for (const key of ['q','type','cuisine','neighborhood','vibe','price_level','features']) assert.equal(params.get(key), null);
  assert.equal(h.d.getElementById('tv2-search').value, '');
  assert.equal(h.d.getElementById('tv2-selection').textContent, 'All venue ideas');
  assert.equal(h.w.location.search, '');
});

test('Tonight shows every loaded matching venue, preserves matches on a failed next page, and retries the same offset', async t => {
  let secondPageCalls = 0;
  const h = await harness(t, 'tonight', async ({url}) => {
    if (url.searchParams.get('offset') === '8') {
      secondPageCalls++;
      return secondPageCalls === 1 ? reply({error:'Fixture page unavailable'},503) : reply({venues:[venue('bar-8'),venue('bar-9')], total:10, has_more:false});
    }
    return reply({venues:Array.from({length:8},(_,i)=>venue('bar-' + i)), total:10, has_more:true});
  });
  assert.equal(h.d.querySelectorAll('.tv2-card').length,8,'category sections must not truncate at six');
  h.d.getElementById('slTonightMore').click(); await pause();
  assert.equal(h.d.querySelectorAll('.tv2-card').length,8);
  assert.match(h.d.getElementById('tv2-page-status').textContent,/next page could not load/);
  assert.equal(h.d.getElementById('slTonightMore').textContent,'Retry');
  h.d.getElementById('slTonightMore').click(); await pause();
  assert.deepEqual(directoryCalls(h).map(call=>call.url.searchParams.get('offset')),['0','8','8']);
  assert.equal(h.d.querySelectorAll('.tv2-card').length,10);
  assert.match(h.d.getElementById('tv2-stats').textContent,/10 of 10/);
});

test('Tonight binds controls during loading and discards obsolete queries and pages', async t => {
  const pending = [];
  const h = await harness(t, 'tonight', ({url}) => new Promise(resolve => pending.push({url,resolve})));
  assert.equal(pending.length,1);
  h.d.querySelector('[data-tonight-type="music"]').click();
  h.d.querySelector('[data-tonight-type="nightclub"]').click();
  assert.equal(pending.length,3);
  pending[2].resolve(reply({venues:[venue('chosen',{type:'nightclub'})],total:2,has_more:true})); await pause();
  h.d.getElementById('slTonightMore').click();
  assert.equal(pending[3].url.searchParams.get('offset'),'1');
  h.d.querySelector('[data-tonight-type="bar"]').click();
  pending[4].resolve(reply({venues:[venue('latest')],total:1})); await pause();
  pending[0].resolve(reply({venues:[venue('stale-initial')],total:1}));
  pending[1].resolve(reply({venues:[venue('stale-music')],total:1}));
  pending[3].resolve(reply({venues:[venue('stale-next-page')],total:2})); await pause();
  assert.deepEqual([...h.d.querySelectorAll('.tv2-card')].map(card=>card.dataset.slVenueId),['latest']);
  assert.match(h.d.getElementById('tv2-stats').textContent,/1 of 1/);
});

test('Tonight restores query filters on browser navigation without losing unrelated URL state', async t => {
  const h = await harness(t,'tonight',async()=>reply({venues:[],total:0}), '?keep=yes&type=bar&features=Live+Music');
  assert.equal(h.d.querySelector('[data-tonight-type="bar"]').getAttribute('aria-pressed'),'true');
  h.w.history.pushState({},'', '/tonight?keep=yes&type=music&neighborhood=Quincy#pick');
  h.w.dispatchEvent(new h.w.PopStateEvent('popstate')); await pause();
  const query = directoryCalls(h).at(-1).url.searchParams;
  assert.equal(query.get('type'),'music'); assert.equal(query.get('neighborhood'),'Quincy'); assert.equal(query.get('features'),null);
  assert.equal(h.d.getElementById('tv2-curation-form').elements.namedItem('neighborhood').value,'Quincy');
  h.d.getElementById('tv2-clear').click(); await pause();
  assert.equal(h.w.location.search,'?keep=yes'); assert.equal(h.w.location.hash,'#pick');
});

for (const page of ['nightlife','tonight']) test(page + ' ignores stale browser saves, waits for account readback, and clears saved state on an account change', async t => {
  let saved = false, finishReadback, readsAfterWrite = 0;
  const h = await harness(t,page,async ({url,method},w) => {
    if (url.pathname === '/api/favorites/real') { assert.equal(method,'POST'); saved=true; return reply({favorited:true}); }
    if (url.pathname === '/api/favorites') {
      if (saved && w.localStorage.getItem('sl_jwt_token') === 'fixture-session-A') { readsAfterWrite++; if (readsAfterWrite === 1) await new Promise(resolve=>{finishReadback=resolve;}); }
      return reply({favorites:saved && w.localStorage.getItem('sl_jwt_token') === 'fixture-session-A' ? [venue('real')] : []});
    }
    return reply({venues:[venue('real')],total:1});
  },'',{signedIn:true,legacySaved:'["real"]'});
  const button = h.d.querySelector((page === 'tonight' ? '.tv2-card' : '.sl-list-card') + ' [data-sl-action="save"]');
  assert.equal(button.getAttribute('aria-pressed'),'false');
  button.click(); await until(()=>!!finishReadback,'save readback starts');
  assert.equal(button.getAttribute('aria-pressed'),'false','an unconfirmed write must not announce Saved');
  finishReadback(); await until(()=>button.getAttribute('aria-pressed') === 'true','server confirms saved state');
  h.w.localStorage.setItem('sl_jwt_token','fixture-session-B'); h.w.dispatchEvent(new h.w.Event('sl-auth-changed')); await pause();
  assert.equal(button.getAttribute('aria-pressed'),'false');
  assert.equal(h.w.localStorage.getItem('tp-saved-v2'),'["real"]','legacy storage is neither imported nor silently modified');
  assert.equal(h.d.getElementById('tv2-plan-strip'),null);
});

for (const page of ['nightlife','tonight']) test(page + ' preserves raw proof capabilities and omits unsupported ratings', async t => {
  const h = await harness(t,page,async()=>reply({venues:[venue('proof',{google_rating:{source:'google_maps',status:'available'},booking:{status:'external_link',url:'https://www.opentable.com/r/test-fixture'},rating:4.9}),venue('unverified',{rating:4.8,review_count:123})],total:2}), '', {proof:true});
  assert.equal(h.proofRecords[0].type,'bar','shared helper receives the original API type, not a presentation label');
  assert.equal(h.proofRecords[0].booking.status,'external_link');
  assert.equal(h.proofRecords[0].rating,null,'legacy stars do not survive normalization');
  assert(h.proofMounts.length > 0);
  const cards = h.d.querySelectorAll(page === 'tonight' ? '.tv2-card' : '.sl-list-card');
  assert.equal(cards[0].querySelectorAll('.sl-proof-rating').length,1);
  assert.equal(cards[1].querySelectorAll('.sl-proof-rating,.sl-proof-booking,.sl-list-card-rating').length,0);
  const booking=cards[0].querySelector('.sl-proof-booking');booking.addEventListener('click',event=>event.preventDefault());booking.click();
  assert.deepEqual(h.details,[],'an external booking link must not also select or open the card');
  assert.equal(cards[0].querySelector('[data-sl-action="add-to-list"]').dataset.slVenueId,'proof');
});

test('Nightlife feature selection and clear controls operate on directory queries and accessible chips', async t => {
  const h = await harness(t,'nightlife',async()=>reply({venues:[venue('nightlife')],total:1}), '?type=music&features=Live+Music&vibe=cozy&bbox=42.3,-71.2,42.4,-71');
  let query = directoryCalls(h).at(-1).url.searchParams;
  assert.equal(query.get('features'),'Live Music');
  assert.equal(h.d.querySelector('[data-cat="music"]').getAttribute('aria-pressed'),'true');
  assert.match(h.d.getElementById('slNightlifeGuideText').textContent,/dated performances/);
  assert.match(h.d.getElementById('slNightlifeSelection').textContent,/Features: Live Music/);
  assert.match(h.d.getElementById('slNightlifeSelection').textContent,/Searched map area/);
  h.d.getElementById('slFilterBtn').click();
  const form=h.d.getElementById('slDiscoveryFilters');form.elements.namedItem('features').value='Outdoor Seating';
  form.dispatchEvent(new h.w.Event('submit',{bubbles:true,cancelable:true}));await pause();
  query=directoryCalls(h).at(-1).url.searchParams;assert.equal(query.get('features'),'Outdoor Seating');
  h.d.getElementById('slNightlifeReset').click();await pause();
  query=directoryCalls(h).at(-1).url.searchParams;
  assert.equal(query.get('features'),null);assert.equal(query.get('vibe'),null);
  assert.equal(query.get('bbox'),null);
  assert.equal(h.d.querySelector('[data-cat="all"]').getAttribute('aria-pressed'),'true');
  assert.equal(h.d.getElementById('slNightlifeReset').hidden,true);
  assert.equal(h.d.querySelectorAll('#slDiscoveryFilters fieldset').length,4);
});

test('Tonight planning choices contain real routes and support Escape, focus return and keyboard containment', async t => {
  const h=await harness(t,'tonight',async()=>reply({venues:[],total:0}));
  const trigger=h.d.querySelector('[data-open-plan-drawer]');trigger.focus();trigger.click();
  const drawer=h.d.getElementById('tv2-plan-drawer'),close=drawer.querySelector('button[data-close-plan-drawer]'),draft=drawer.querySelector('[data-tv2-ask-draft]');
  assert.equal(drawer.hidden,false);assert.equal(h.d.activeElement,close);
  assert.equal(drawer.querySelector('[role="dialog"]').getAttribute('aria-modal'),'true');
  assert.equal(drawer.querySelector('a').getAttribute('href'),'/plan-with-friends');
  draft.focus();draft.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));assert.equal(h.d.activeElement,close);
  close.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));assert.equal(h.d.activeElement,draft);
  draft.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(drawer.hidden,true);assert.equal(h.d.activeElement,trigger);assert.equal(h.d.body.style.overflow,'');
  assert.equal(h.calls.filter(call=>call.method!=='GET').length,0);
});
