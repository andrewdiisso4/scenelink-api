'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const legacy = read('js/sl-search-enhanced.js');
const listId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const fixtures = [
  {id:listId, name:'Brunch Ideas', is_owner:true, is_public:false, can_add_venues:true, can_remove_venues:true, revision:1, venues:[], members:[]},
  {id:'33333333-3333-4333-8333-333333333333', name:'After Hours', is_owner:true, is_public:false, revision:1, venues:[], members:[]}
];
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }

async function harness(t, page, legacyFirst) {
  const errors = [], calls = [], timers = new Map(), vc = new VirtualConsole();
  let serial = 0;
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(read(page + '.html'), {url:'https://scenelink.test/' + page, runScripts:'outside-only', virtualConsole:vc});
  const w = dom.window, d = w.document;
  t.after(() => { w.close(); assert.deepEqual(errors, [], 'search must not attempt another page navigation'); });
  Object.defineProperty(d, 'readyState', {value:'complete'});
  w.AbortController = AbortController;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.matchMedia = () => ({matches:false});
  w.setTimeout = (fn, ms) => { timers.set(++serial, {fn, ms}); return serial; };
  w.clearTimeout = id => timers.delete(id);
  if (page === 'my-lists') w.localStorage.setItem('sl_jwt_token', 'fictional-search-test-session');
  w.fetch = async (input, options = {}) => {
    const url = new URL(String(input), w.location.href);
    calls.push({url, method:options.method || 'GET'});
    let data;
    if (url.pathname === '/api/events') data = {events:[], has_more:false};
    else if (url.pathname === '/api/venues' || url.pathname === '/api/venues/search') data = {venues:[{id:'fixture-venue', slug:'fixture-venue', name:'Fictional venue', type:'bar'}], total:1, has_more:false};
    else if (url.pathname === '/api/lists') data = {lists:fixtures, has_more:false};
    else if (url.pathname === '/api/lists/' + listId) data = {list:fixtures[0]};
    else if (url.pathname === '/api/lists/invitations') data = {invitations:[]};
    else if (url.pathname === '/api/favorites') data = {favorites:[]};
    else if (url.pathname === '/api/users/me') data = {user:{id:userId}};
    else if (url.pathname === '/api/checkins') data = {checkins:[]};
    else if (url.pathname === '/api/friends') data = {friends:[]};
    else throw new Error('Unexpected fixture request: ' + url.pathname);
    return {ok:true, status:200, json:async () => data};
  };
  if (legacyFirst) w.eval(legacy);
  w.eval(read('js/sl-connected-api.js'));
  w.eval(read('js/' + ({tonight:'tonight-v2', events:'sl-events', 'my-lists':'sl-connected-lists'})[page] + '.js'));
  if (!legacyFirst) w.eval(legacy);
  await flush();
  async function run(ms) {
    for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); }
    await flush();
  }
  function type(input, value) {
    input.value = value;
    input.dispatchEvent(new w.Event('input', {bubbles:true}));
  }
  function enter(input) {
    const event = new w.KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true});
    input.dispatchEvent(event);
    return event;
  }
  return {w, d, calls, run, type, enter};
}

for (const legacyFirst of [true, false]) for (const page of ['tonight', 'events', 'my-lists']) {
  test(page + ' real markup keeps page-owned search through late scans; legacy-first=' + legacyFirst, async t => {
    const h = await harness(t, page, legacyFirst);
    const id = {tonight:'tv2-search', events:'slEventQuery', 'my-lists':'slCollectionQuery'}[page];
    const input = h.d.getElementById(id);
    assert(input, 'the real page controller must render its search input');
    const parent = input.parentElement;
    await h.run(1000);
    await h.run(3000);
    h.w.SLSearchEnhanced.init();
    h.w.SLSearchEnhanced.attach(input);
    input.focus();
    h.type(input, page === 'my-lists' ? 'brunch' : 'jazz');
    await h.run(220); // Give a wrongly attached legacy autocomplete time to return a result.
    const beforeEnter = h.calls.length;
    const key = h.enter(input);
    if (page === 'tonight') {
      assert.equal(key.defaultPrevented, true, 'Tonight handles Enter with its own directory search');
      await flush();
      assert.equal(h.calls.length, beforeEnter + 1);
      assert.equal(h.calls.at(-1).url.pathname, '/api/venues');
      assert.equal(h.calls.at(-1).url.searchParams.get('q'), 'jazz');
      assert.equal(h.w.location.search, '?q=jazz');
    } else if (page === 'events') {
      assert.equal(key.defaultPrevented, false, 'Enter remains available for native form submission');
      // JSDOM does not perform implicit form submission after a synthetic key event.
      input.form.dispatchEvent(new h.w.Event('submit', {bubbles:true, cancelable:true}));
      await flush();
      assert.equal(h.calls.length, beforeEnter + 1);
      assert.equal(h.calls.at(-1).url.pathname, '/api/events');
      assert.equal(h.calls.at(-1).url.searchParams.get('q'), 'jazz');
      assert.equal(h.w.location.search, '?q=jazz');
    } else {
      await flush();
      assert.equal(key.defaultPrevented, false);
      assert.equal(h.calls.length, beforeEnter, 'collection filtering stays local and Enter makes no request');
      assert.deepEqual([...h.d.querySelectorAll('#slListIndex [data-list-action="open"]')].map(el => el.textContent), ['Brunch Ideas']);
      assert.match(h.d.getElementById('slCollectionResults').textContent, /1 of 2 collections match/);
    }
    assert.equal(input.__slSearchAttached, undefined);
    assert.equal(input.parentElement, parent, 'the page layout is not wrapped by the generic enhancer');
    assert.equal(input.closest('.sl-search-wrapper'), null);
    assert.equal(h.d.querySelector('[data-sl-search-owner="page"] .sl-search-dropdown'), null);
    assert.equal(h.calls.some(call => call.url.pathname === '/api/venues/search'), false);
    assert.equal(h.w.localStorage.getItem('sl_recent_searches'), null, 'page queries are not saved as generic venue recents');
    assert.equal(h.w.location.pathname, '/' + page);

    if (page === 'my-lists') {
      h.d.querySelector('#slListIndex [data-list-action="open"]').click();
      await flush();
      const venueInput = h.d.getElementById('slListVenueQuery');
      assert(venueInput, 'opening a collection renders its own venue search later');
      h.w.SLSearchEnhanced.init();
      h.w.SLSearchEnhanced.attach(venueInput);
      h.type(venueInput, 'dinner');
      await h.run(220);
      assert.equal(h.enter(venueInput).defaultPrevented, false);
      venueInput.form.dispatchEvent(new h.w.Event('submit', {bubbles:true, cancelable:true}));
      await flush();
      assert.equal(h.calls.at(-1).url.pathname, '/api/venues');
      assert.equal(h.calls.at(-1).url.searchParams.get('q'), 'dinner');
      assert.equal(venueInput.__slSearchAttached, undefined);
      assert.equal(venueInput.closest('.sl-search-wrapper'), null);
      assert.equal(h.calls.some(call => call.url.pathname === '/api/venues/search'), false);
      assert.equal(h.w.location.pathname, '/my-lists');
    }
  });
}
