'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend'), tick = () => new Promise(resolve => setTimeout(resolve, 30));
const ID = 'a0000001-0000-4000-8000-000000000001';
const secondID = 'a0000001-0000-4000-8000-000000000002';
const event = extra => ({id: ID, title: 'Fictional reviewed concert', date: '2040-03-02', start_time: '19:30:00', category: 'Live Music', venue_id: secondID, source_review_status: 'reviewed', rsvp_is_reservation: false, ...extra});
async function make(t, {route = '', handle, now = '2040-03-01T01:15:00Z', token = 'test-session'} = {}) {
  const dom = new JSDOM('<main id="slConnectedEvents"></main>', {url: 'https://scenelink.test/events' + route, runScripts: 'outside-only'}), w = dom.window, calls = [];
  t.after(() => w.close());
  const RealDate = w.Date;
  w.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return new RealDate(now).getTime(); } };
  w.AbortController = AbortController;
  if (token) w.localStorage.setItem('sl_jwt_token', token);
  w.SLAuthUI = {open() {}};
  w.fetch = async (url, options = {}) => {
    const request = {url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null}; calls.push(request);
    const result = await handle?.(request, calls.length) || {events: [], has_more: false};
    return new Response(JSON.stringify(result), {status: result.__status || 200});
  };
  for (const name of ['sl-connected-api.js', 'sl-events.js']) w.eval(fs.readFileSync(path.join(root, 'js', name), 'utf8'));
  await tick();
  return {w, calls, doc: w.document, click: selector => w.document.querySelector(selector).click(), submit: () => w.document.getElementById('slEventFilters').dispatchEvent(new w.Event('submit', {bubbles: true, cancelable: true}))};
}
test('calendar uses Boston today across UTC midnight and represents a leap-day month', async t => {
  const m = await make(t);
  assert.equal(m.doc.querySelector('[data-date-today]').dataset.eventDate, '2040-02-29');
  assert.equal(m.doc.querySelector('[aria-current="date"]').dataset.calendarDate, '2040-02-29');
  assert.match(m.doc.getElementById('slCalendarMonth').textContent, /February 2040/);
  assert.equal(m.doc.querySelectorAll('[data-calendar-date][tabindex="0"]').length, 1);
  assert.equal(m.doc.querySelectorAll('[data-calendar-date="2040-02-29"]').length, 1);
  assert.match(m.doc.getElementById('slCalendarHelp').textContent, /loaded results/);
});
test('reviewed organizer information can link to a distinct explicit ticket provider without weakening confirmation checks', async t => {
  const source = 'https://organizer.example.org/program', tickets = 'https://tickets.example.org/show';
  const booking = {status:'external_link',url:tickets,reservation_confirmed:false,requires_external_confirmation:true};
  const rows = [event({source_url:source,event_url:tickets,booking_status:'not_booked',booking}),
    event({id:secondID,source_url:source,event_url:tickets,booking_status:'not_booked',booking:{...booking,url:'https://other.example.org/show'}}),
    event({id:'a0000001-0000-4000-8000-000000000003',source_url:source,event_url:tickets,booking_status:'not_booked',booking:{...booking,reservation_confirmed:true}})];
  const m = await make(t,{handle:() => ({events:rows,has_more:false})});
  const link = m.doc.querySelector('[data-external-event-page]');
  assert.equal(m.doc.querySelectorAll('[data-external-event-page]').length,1);
  assert.equal(link.href,tickets); assert.equal(link.target,'_blank'); assert.equal(link.rel,'noopener noreferrer');
  assert.equal(m.doc.querySelector('.sl-event-source a').href,source);
  assert.match(m.doc.querySelector('[data-event]').textContent,/does not reserve admission, book a table or buy a ticket/);
  assert.equal(m.calls.filter(call => call.method !== 'GET').length,0);
});
test('calendar day, category and search filter the server and preserve sharable route state', async t => {
  const m = await make(t, {handle: () => ({events: [event()], has_more: false})});
  m.doc.getElementById('slEventQuery').value = 'jazz';
  m.doc.getElementById('slEventCategory').value = 'music';
  m.click('[data-calendar-date="2040-03-02"]'); await tick();
  const query = new URL(m.calls.at(-1).url, 'https://scenelink.test').searchParams;
  assert.equal(query.get('date'), '2040-03-02'); assert.equal(query.get('q'), 'jazz'); assert.equal(query.get('category'), 'music');
  assert.equal(query.get('include_past'), null);
  assert.equal(m.w.location.search, '?q=jazz&date=2040-03-02&category=music');
  assert.equal(m.doc.getElementById('slEventDate').value, '2040-03-02');
  assert.equal(m.doc.querySelector('[data-calendar-date="2040-03-02"]').getAttribute('aria-pressed'), 'true');
  assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-02', 'date focus survives result readback');
  assert.match(m.doc.querySelector('[data-event]').textContent, /7:30 PM Eastern/);
  assert.equal(m.doc.querySelector('[data-sl-action="add-to-list"]').dataset.slVenueId, secondID);
  assert.equal(m.doc.querySelector('[data-event] a[href^="/plan-with-friends"]').getAttribute('href'), '/plan-with-friends?venue_id=' + secondID);
});
test('calendar keyboard navigates across months without querying until selection', async t => {
  const m = await make(t), day = m.doc.querySelector('[data-calendar-date="2040-02-29"]');
  day.focus(); day.dispatchEvent(new m.w.KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));
  assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-01');
  assert.match(m.doc.getElementById('slCalendarMonth').textContent, /March 2040/);
  assert.equal(m.calls.length, 1, 'moving calendar focus does not filter the agenda');
  m.doc.activeElement.dispatchEvent(new m.w.KeyboardEvent('keydown', {key: 'PageDown', bubbles: true, cancelable: true}));
  assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-04-01');
  m.doc.activeElement.click(); await tick();
  assert(new URL(m.calls.at(-1).url, 'https://scenelink.test').searchParams.get('date') === '2040-04-01');
});
test('same-month keyboard moves win over old focus and survive asynchronous result readback', async t => {
  let release;
  const m = await make(t, {route: '?date=2040-03-15', handle: () => new Promise(resolve => { release = resolve; })});
  const press = key => m.doc.activeElement.dispatchEvent(new m.w.KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
  m.doc.querySelector('[data-calendar-date="2040-03-15"]').focus();
  press('ArrowRight'); assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-16');
  press('ArrowDown'); assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-23');
  assert.equal(m.calls.length, 1, 'moving focus must not change the applied date');
  release({events: [event({date: '2040-03-15'})], has_more: false}); await tick();
  assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-23', 'readback retains the day the user is exploring');
  assert.equal(m.doc.querySelector('[data-calendar-date="2040-03-15"]').getAttribute('aria-pressed'), 'true');
  assert.equal(m.doc.querySelectorAll('[data-calendar-date][tabindex="0"]').length, 1);
  press('ArrowLeft'); assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-22');
  press('ArrowUp'); assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-15');
});
test('selecting a different date within the focused month keeps selection and focus on that new date', async t => {
  const m = await make(t, {route: '?date=2040-03-15', handle: req => ({events: [event({date: new URL(req.url, 'https://scenelink.test').searchParams.get('date')})], has_more: false})});
  m.doc.querySelector('[data-calendar-date="2040-03-15"]').focus();
  m.click('[data-calendar-date="2040-03-16"]'); await tick();
  assert.equal(m.doc.activeElement.dataset.calendarDate, '2040-03-16');
  assert.equal(m.doc.querySelector('[data-calendar-date="2040-03-16"]').getAttribute('aria-pressed'), 'true');
  assert.equal(m.doc.getElementById('slEventDate').value, '2040-03-16');
  assert.equal(new URL(m.calls.at(-1).url, 'https://scenelink.test').searchParams.get('date'), '2040-03-16');
});
test('delayed results preserve unfinished query, category and date drafts while summarizing applied filters', async t => {
  let release;
  const m = await make(t, {route: '?q=applied&category=music&date=2040-03-02', handle: () => new Promise(resolve => { release = resolve; })});
  const query = m.doc.getElementById('slEventQuery'), category = m.doc.getElementById('slEventCategory'), date = m.doc.getElementById('slEventDate');
  query.value = 'unsent jazz draft'; query.focus(); query.setSelectionRange(6, 10);
  query.dispatchEvent(new m.w.Event('input', {bubbles: true}));
  category.value = 'comedy'; date.value = '2040-03-07';
  release({events: [event()], has_more: false}); await tick();
  assert.equal(query.value, 'unsent jazz draft'); assert.equal(query.selectionStart, 6); assert.equal(query.selectionEnd, 10);
  assert.equal(m.doc.activeElement, query); assert.equal(category.value, 'comedy'); assert.equal(date.value, '2040-03-07');
  assert.match(m.doc.getElementById('slEventFilterSummary').textContent, /Live music.*March 2, 2040.*applied/);
  assert.doesNotMatch(m.doc.getElementById('slEventFilterSummary').textContent, /Comedy|March 7|unsent jazz draft/);
  assert.equal(m.calls.length, 1, 'draft fields are not silently applied');
});
test('explicit past dates request history and close new RSVPs; all-upcoming clears history', async t => {
  const m = await make(t, {route: '?date=2030-01-01&category=comedy', handle: () => ({events: [event({date: '2030-01-01'})], has_more: false})});
  assert.equal(new URL(m.calls[0].url, 'https://scenelink.test').searchParams.get('include_past'), 'true');
  assert.match(m.doc.querySelector('[data-event]').textContent, /New RSVPs are closed/);
  assert.equal(m.doc.querySelector('[data-rsvp]'), null);
  m.click('[data-event-date=""]'); await tick();
  const query = new URL(m.calls.at(-1).url, 'https://scenelink.test').searchParams;
  assert.equal(query.get('date'), null); assert.equal(query.get('include_past'), null); assert.equal(query.get('category'), 'comedy');
});
test('browser Back restores applied filter state and calendar without stale content', async t => {
  const m = await make(t, {route: '?q=initial&date=2040-03-02', handle: req => ({events: [event({title: new URL(req.url, 'https://scenelink.test').searchParams.get('q') || 'All'})], has_more: false})});
  m.doc.getElementById('slEventQuery').value = 'new search'; m.submit(); await tick();
  assert.match(m.doc.querySelector('[data-event]').textContent, /new search/);
  m.w.history.back(); await tick(); await tick();
  assert.equal(m.doc.getElementById('slEventQuery').value, 'initial');
  assert.equal(m.doc.getElementById('slEventDate').value, '2040-03-02');
  assert.match(m.doc.querySelector('[data-event]').textContent, /initial/);
  assert.doesNotMatch(m.doc.querySelector('[data-event]').textContent, /new search/);
  assert.equal(m.calls.length, 3, 'Back reloads the restored filter once');
  m.w.history.forward(); await tick(); await tick();
  assert.equal(m.doc.getElementById('slEventQuery').value, 'new search');
  assert.match(m.doc.querySelector('[data-event]').textContent, /new search/);
  assert.equal(m.calls.length, 4, 'Forward reloads the next filter once');
});
for (const direct of [false, true]) test((direct ? 'direct event' : 'filtered agenda') + ' venue hash Back and Forward preserve rows, drafts and return focus without event refetch', {timeout: 5000}, async t => {
  const m = await make(t, {
    route: '?' + (direct ? 'event=' + ID + '&' : '') + 'q=applied&date=2040-03-02&category=music&month=2040-04',
    token: '',
    handle: req => {
      const url = new URL(req.url, 'https://scenelink.test');
      if (url.pathname === '/api/events/' + ID) return {event: event()};
      if (url.pathname === '/api/events') return {events: [event()], has_more: false};
      if (url.pathname === '/api/venues/' + secondID) return {id: secondID, name: 'Fictional event venue', booking: {status: 'not_available'}};
      if (url.pathname === '/api/reviews') return {reviews: []};
      throw new Error('Unexpected request: ' + req.url);
    }
  });
  m.w.eval(fs.readFileSync(path.join(root, 'js/sl-venue-detail.js'), 'utf8'));
  if (!direct) {
    m.click('[data-date-tomorrow]'); await tick();
    m.click('[data-calendar-month="1"]');
  }
  const route = m.w.location.search, card = m.doc.querySelector('[data-event]');
  const opener = card.querySelector('[data-event-venue]'), calendarDay = m.doc.querySelector('[data-calendar-date][tabindex="0"]');
  const query = m.doc.getElementById('slEventQuery'), category = m.doc.getElementById('slEventCategory'), date = m.doc.getElementById('slEventDate');
  query.value = 'unfinished search'; query.setSelectionRange(2, 7); category.value = 'comedy'; date.value = '2040-04-09';
  const eventReads = () => m.calls.filter(call => new URL(call.url, 'https://scenelink.test').pathname.startsWith('/api/events')).length;
  const readsBeforeModal = eventReads();
  const nextNavigation = () => new Promise(resolve => m.w.addEventListener('popstate', resolve, {once: true}));
  const unchangedAgenda = () => {
    assert.equal(eventReads(), readsBeforeModal, 'venue history must not request event rows');
    assert.equal(m.w.location.search, route);
    assert.equal(m.doc.querySelector('[data-event]'), card, 'the current card must remain connected');
    assert.equal(m.doc.querySelector('[data-calendar-date][tabindex="0"]'), calendarDay);
    assert.equal(query.value, 'unfinished search'); assert.equal(query.selectionStart, 2); assert.equal(query.selectionEnd, 7);
    assert.equal(category.value, 'comedy'); assert.equal(date.value, '2040-04-09');
  };
  opener.focus(); opener.click(); await tick();
  assert.equal(m.w.location.hash, '#venue=' + secondID);
  assert.match(m.doc.querySelector('.sl-vd-content').textContent, /Fictional event venue/);
  unchangedAgenda();
  const closed = nextNavigation(); m.w.SLVenueDetail.close(); await closed; await tick();
  unchangedAgenda(); assert.equal(m.w.location.hash, ''); assert.equal(m.doc.activeElement, opener);
  const forward = nextNavigation(); m.w.history.forward(); await forward; await tick();
  unchangedAgenda(); assert(m.doc.querySelector('.sl-vd-overlay').classList.contains('sl-open'));
  const back = nextNavigation(); m.w.history.back(); await back; await tick();
  unchangedAgenda(); assert.equal(m.doc.activeElement, opener);
  assert(!m.doc.querySelector('.sl-vd-overlay').classList.contains('sl-open'));
});
test('pagination advances by received rows, excludes unreviewed duplicates and preserves cards on retry', async t => {
  let pageTwoAttempts = 0;
  const m = await make(t, {handle: req => {
    const offset = new URL(req.url, 'https://scenelink.test').searchParams.get('offset');
    if (offset === '0') return {events: [event(), event({id: 'unreviewed', source_review_status: 'unreviewed'}), event()], has_more: true};
    assert.equal(offset, '3');
    if (++pageTwoAttempts === 1) return {__status: 503, error: 'Temporary fixture outage'};
    return {events: [event({id: secondID, title: 'Fictional second concert', date: '2040-03-03'})], has_more: false};
  }});
  assert.equal(m.doc.querySelectorAll('[data-event]').length, 1);
  m.click('#slMoreEvents'); await tick();
  assert.equal(m.doc.querySelectorAll('[data-event]').length, 1);
  assert.match(m.doc.getElementById('slMoreEvents').textContent, /Retry/);
  assert.equal(m.doc.getElementById('slMoreEvents').disabled, false);
  m.click('#slMoreEvents'); await tick();
  assert.equal(m.doc.querySelectorAll('[data-event]').length, 2);
  assert.equal(m.doc.getElementById('slMoreEvents').hidden, true);
  assert.equal(m.doc.querySelectorAll('.sl-event-day-group').length, 2);
});
test('late search response cannot replace a newer date selection or calendar markers', async t => {
  let release;
  const m = await make(t, {handle: (req, count) => count === 1 ? new Promise(resolve => release = resolve) : {events: [event({title: 'Latest date'})], has_more: false}});
  m.click('[data-calendar-date="2040-03-02"]'); await tick();
  release({events: [event({title: 'Stale first response', date: '2040-02-29'})], has_more: false}); await tick();
  assert.match(m.doc.querySelector('[data-event]').textContent, /Latest date/);
  assert.doesNotMatch(m.doc.body.textContent, /Stale first response/);
  assert.equal(m.doc.querySelector('[data-calendar-date="2040-02-29"] .sl-calendar-dot'), null);
});
test('malformed route date is not sent to the API and arbitrary filter text stays escaped', async t => {
  const m = await make(t, {route: '?date=2040-02-31&category=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E&q=%3Cscript%3Ealert(1)%3C%2Fscript%3E'});
  assert.equal(new URL(m.calls[0].url, 'https://scenelink.test').searchParams.get('date'), null);
  assert.equal(m.doc.querySelector('img,script'), null);
  assert.equal(m.doc.getElementById('slEventDate').value, '');
});
test('account changes discard a delayed personal event response', async t => {
  let release;
  const m = await make(t, {handle: (req, count) => count === 1 ? new Promise(resolve => release = resolve) : {events: [], has_more: false}});
  m.w.localStorage.removeItem('sl_jwt_token'); m.w.dispatchEvent(new m.w.Event('sl-auth-changed'));
  release({events: [event({title: 'Old account event', my_rsvp: 'going'})], has_more: false}); await tick();
  assert.doesNotMatch(m.doc.body.textContent, /Old account event/);
  assert.equal(m.doc.querySelector('[data-rsvp]'), null);
});
test('RSVP action queued in one account cannot submit under the next account', async t => {
  const m = await make(t);
  const pending = m.w.SLEventRSVP.update(event(), 'going', 'private');
  m.w.localStorage.setItem('sl_jwt_token', 'different-session');
  await assert.rejects(pending, /account changed/);
  assert.equal(m.calls.filter(call => call.method !== 'GET').length, 0);
});
