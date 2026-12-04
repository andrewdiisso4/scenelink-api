'use strict';
// Disposable DOM and injected HTTP fixtures. No production writes or provider evidence.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const {JSDOM,VirtualConsole} = require('jsdom');
const root = path.resolve(__dirname,'../frontend');
const tick = () => new Promise(resolve => setTimeout(resolve,20));
const id = n => 'd0000000-0000-4000-8000-' + String(n).padStart(12,'0'), venueId = id(900);
const stamp = '2026-12-01T18:00:00.000Z';
function event(n = 1, patch = {}) {
  const url = 'https://events.example.org/event/' + n;
  return {id:id(n),title:'Fictional event fixture ' + n,description:'An isolated test description.',venue_id:venueId,date:'2099-03-01',start_time:'19:30:00',end_time:'21:00:00',
    source:'organizer',source_url:url,source_review_status:'reviewed',source_reviewed_at:stamp,event_url:url,
    my_rsvp:null,my_rsvp_audience:null,my_rsvp_revision:null,rsvp_is_reservation:false,booking_status:'not_booked',
    booking:{status:'external_link',url,reservation_confirmed:false,requires_external_confirmation:true},...patch};
}
const response = (body,status = 200) => {
  const wire = JSON.stringify(body);
  return {ok:status >= 200 && status < 300,status,json:async () => JSON.parse(wire)};
};
function page(rows,offset = 0,total = rows.length) { return {events:rows,total,limit:6,offset,has_more:offset + rows.length < total}; }
function ack(value, removed = false) {
  if (removed) return {removed:true,my_rsvp:null,my_rsvp_audience:null,my_rsvp_revision:null,rsvp_is_reservation:false,booking_status:'not_booked'};
  return {rsvp:{event_id:value.id,status:value.my_rsvp,audience:value.my_rsvp_audience,revision:value.my_rsvp_revision,created_at:stamp,updated_at:stamp},
    replayed:false,my_rsvp:value.my_rsvp,my_rsvp_audience:value.my_rsvp_audience,my_rsvp_revision:value.my_rsvp_revision,rsvp_is_reservation:false,booking_status:'not_booked'};
}
function setup(t, options = {}) {
  const errors = [], calls = [], logins = [], vc = new VirtualConsole(); vc.on('jsdomError',error => errors.push(error.message));
  const dom = new JSDOM('<!doctype html><body><button id="outside">Outside</button><button id="foreign" data-ve-action="going">Unrelated action</button><section id="events"></section></body>',
    {url:'https://scenelink.test/venue?venue=' + venueId,runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});
  const w = dom.window, d = w.document, host = d.getElementById('events');
  let token = options.token === undefined ? 'fixture-A' : options.token, generation = 1, handle;
  if (options.now) { const NativeDate = w.Date; w.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [options.now])); } static now() { return new NativeDate(options.now).getTime(); } }; }
  w.AbortController = AbortController;
  w.SLAuth = {token:() => token,sessionEpoch:() => generation,accountSessionGeneration:() => generation,
    isSessionRejection:(_p,_m,status,data) => status === 401 && data?.code === 'AUTH_SESSION_INVALID',
    invalidateSession:() => { token = ''; generation++; w.dispatchEvent(new w.Event('sl-auth-changed')); }};
  w.SLAuthUI = {open:(...args) => logins.push(args)};
  const rows = (options.rows || [event()]).map(row => JSON.parse(JSON.stringify(row)));
  function session(next) { token = next; generation++; w.dispatchEvent(new w.Event('sl-auth-changed')); }
  function abortable(promise,signal) {
    return new Promise((resolve,reject) => {
      const stop = () => reject(Object.assign(new Error('Aborted'),{name:'AbortError'}));
      if (signal.aborted) { stop(); return; }
      signal.addEventListener('abort',stop,{once:true});
      Promise.resolve(promise).then(resolve,reject).finally(() => signal.removeEventListener('abort',stop));
    });
  }
  w.fetch = (url,opts = {}) => {
    const u = new URL(String(url),'https://scenelink.test'), call = {url:u,method:opts.method || 'GET',opts,body:opts.body ? JSON.parse(opts.body) : null}; calls.push(call);
    const work = (async () => {
      if (u.pathname === '/api/events') {
        if (options.list) { const custom = await options.list(call,rows); if (custom !== undefined) return custom; }
        const offset = Number(u.searchParams.get('offset') || 0); return response(page(rows.slice(offset,offset + 6),offset,rows.length));
      }
      const match = u.pathname.match(/^\/api\/events\/([^/]+)(\/rsvp)?$/), current = match && rows.find(row => row.id === match[1]);
      if (!match) throw new Error('Unexpected request ' + u.pathname);
      if (match[2]) {
        if (options.write) { const custom = await options.write(call,rows); if (custom !== undefined) return custom; }
        if (!current) return response({error:'Unavailable'},404);
        if (call.method === 'DELETE') { current.my_rsvp = null; current.my_rsvp_audience = null; current.my_rsvp_revision = null; return response(ack(current,true)); }
        Object.assign(current,{my_rsvp:call.body.status,my_rsvp_audience:call.body.audience,my_rsvp_revision:(current.my_rsvp_revision || 0) + 1});
        return response(ack(current));
      }
      if (options.detail) { const custom = await options.detail(call,rows); if (custom !== undefined) return custom; }
      return current ? response({event:JSON.parse(JSON.stringify(current))}) : response({error:'Unavailable'},404);
    })();
    return abortable(work,opts.signal);
  };
  for (const file of ['sl-connected-api','sl-venue-events']) w.eval(fs.readFileSync(path.join(root,'js/' + file + '.js'),'utf8'));
  handle = w.SLVenueEvents.mount(host,{venueId:options.venueId || venueId});
  t.after(() => { handle.destroy(); w.close(); });
  const card = (n = 1) => host.querySelector('[data-ve-event="' + id(n) + '"]');
  const control = (action,n = 1) => card(n)?.querySelector('[data-ve-action="' + action + '"]');
  async function click(action,n = 1) { const button = control(action,n); button.focus(); button.click(); await tick(); return button; }
  function audience(value,n = 1) { const select = card(n).querySelector('select'); select.value = value; select.dispatchEvent(new w.Event('change',{bubbles:true})); }
  return {w,d,host,rows,calls,errors,logins,card,control,click,audience,session,get handle() { return handle; },remount() { handle = w.SLVenueEvents.mount(host,{venueId}); return handle; }};
}

test('mount loads only venue-scoped reviewed events, uses native private defaults, escapes content and gates ticket links',async t => {
  const h = setup(t,{rows:[event(1,{title:'<img src=x onerror=alert(1)>',description:'<script>unsafe()</script>'}),event(2,{booking:{status:'external_link',url:'https://elsewhere.example.org/tickets',reservation_confirmed:false,requires_external_confirmation:true}})]});
  await tick();
  assert.equal(h.calls.length,1); assert.equal(h.calls[0].url.pathname,'/api/events');
  assert.deepEqual(Object.fromEntries(h.calls[0].url.searchParams),{venue_id:venueId,limit:'6',offset:'0'});
  assert.equal(h.host.querySelectorAll('.sl-ve-event').length,2); assert.equal(h.host.querySelector('img,script'),null);
  assert.equal(h.card().querySelector('h3').textContent,'<img src=x onerror=alert(1)>');
  assert.equal(h.card().querySelector('select').value,'private'); assert.equal(h.control('going').tagName,'BUTTON');
  assert.equal(h.control('going').getAttribute('aria-pressed'),'false'); assert.equal(h.control('remove').hidden,true);
  const tickets = Array.from(h.card().querySelectorAll('a')).find(a => a.textContent.includes('tickets'));
  assert.equal(tickets.href,'https://events.example.org/event/1'); assert.equal(tickets.rel,'noopener noreferrer');
  assert.equal(Array.from(h.card(2).querySelectorAll('a')).find(a => a.textContent.includes('tickets')).hidden,true);
  assert.match(h.host.textContent,/does not buy a ticket, reserve admission or book a table/);
  h.d.getElementById('foreign').click(); await tick(); assert.equal(h.calls.length,1,'no global delegated actions'); assert.deepEqual(h.errors,[]);
});

test('empty, past and Boston-local date boundaries remain truthful',async t => {
  const h = setup(t,{now:'2026-12-04T02:00:00Z',rows:[event(1,{date:'2026-12-02'}),event(2,{date:'2026-12-03'}),event(3,{date:'2026-12-04'})]});
  await tick(); assert.equal(h.card(1),null); assert(h.card(2)); assert(h.card(3));
  const empty = setup(t,{rows:[]}); await tick(); assert.equal(empty.host.querySelectorAll('.sl-ve-event').length,0);
  assert.match(empty.host.textContent,/No upcoming events from reviewed sources/); assert.equal(empty.host.querySelector('[data-ve-action="more"]').hidden,true);
});

test('a reviewed organizer source may link to a distinct explicit ticket provider',async t => {
  const source = 'https://organizer.example.org/program', tickets = 'https://tickets.example.org/event/1';
  const h = setup(t,{rows:[event(1,{source_url:source,event_url:tickets,booking:{status:'external_link',url:tickets,reservation_confirmed:false,requires_external_confirmation:true}})]});
  await tick();
  const links = Array.from(h.card().querySelectorAll('a')), ticket = links.find(a => a.textContent.includes('tickets'));
  assert.equal(links.find(a => a.textContent.includes('source')).href,source);
  assert.equal(ticket.hidden,false); assert.equal(ticket.href,tickets); assert.equal(ticket.target,'_blank'); assert.equal(ticket.rel,'noopener noreferrer');
  assert.match(h.host.textContent,/does not buy a ticket/); assert.equal(h.calls.filter(c => c.method !== 'GET').length,0);
});

test('incorrect venue, source, identity, calendar and personal RSVP contracts fail closed and can retry',async t => {
  const invalid = [['wrong venue',event(1,{venue_id:id(901)})],['invalid identity',event(1,{id:'invented-event'})],['unreviewed source',event(1,{source_review_status:'unreviewed'})],['fixture source',event(1,{source:'acceptance_fixture'})],
    ['unsafe source URL',event(1,{source_url:'javascript:alert(1)'})],['invalid calendar date',event(1,{date:'2099-02-30'})],['invalid personal RSVP',event(1,{my_rsvp:'going',my_rsvp_audience:null,my_rsvp_revision:1})],['false reservation claim',event(1,{rsvp_is_reservation:true})]];
  for (const [name,bad] of invalid) await t.test(name,async tt => {
    let valid = false; const h = setup(tt,{list:() => response(page([valid ? event() : bad]))}); await tick();
    assert.equal(h.host.querySelectorAll('.sl-ve-event').length,0); const retry = h.host.querySelector('[data-ve-action="retry"]'); assert.equal(retry.hidden,false);
    valid = true; retry.focus(); retry.click(); await tick(); assert(h.card()); assert.equal(h.d.activeElement,h.card().querySelector('h3')); assert.deepEqual(h.errors,[]);
  });
  const guest = setup(t,{token:'',rows:[event(1,{my_rsvp:'going',my_rsvp_audience:'private',my_rsvp_revision:1})]}); await tick(); assert.equal(guest.card(),null,'guest cannot render personal RSVP data');
});

test('pagination is user-driven, preserves loaded drafts and retries a failed next page without duplicating records',async t => {
  const rows = Array.from({length:7},(_,i) => event(i + 1)); let fail = true, held, pending;
  const h = setup(t,{rows,list:call => {
    if (call.url.searchParams.get('offset') !== '6') return;
    if (fail) return response({error:'temporarily unavailable'},503);
    return new Promise(resolve => { held = resolve; pending = call; });
  }});
  await tick(); h.audience('public'); assert.equal(h.calls.length,1);
  const more = h.host.querySelector('[data-ve-action="more"]'); more.focus(); more.click(); await tick();
  assert.equal(h.host.querySelectorAll('.sl-ve-event').length,6); assert.match(h.host.textContent,/loaded events are still available/);
  const retry = h.host.querySelector('[data-ve-action="retry"]'); assert.equal(h.d.activeElement,retry);
  fail = false; retry.click(); retry.dispatchEvent(new h.w.MouseEvent('click',{bubbles:true})); await tick();
  assert.equal(h.calls.filter(c => c.url.searchParams.get('offset') === '6').length,2); assert(pending);
  held(response(page([rows[6]],6,7))); await tick();
  assert.equal(h.host.querySelectorAll('.sl-ve-event').length,7); assert.equal(h.card().querySelector('select').value,'public');
  assert.equal(more.hidden,true); assert.equal(h.d.activeElement,h.card(7).querySelector('h3')); assert.deepEqual(h.errors,[]);
});

test('RSVP writes preserve exact intent and revision, stay pending until readback, prevent duplicates and restore keyboard focus',async t => {
  let finishRead, hold = true;
  const h = setup(t,{detail:(_call,rows) => hold ? new Promise(resolve => { finishRead = () => resolve(response({event:{...rows[0]}})); }) : undefined});
  await tick(); const going = await h.click('going');
  const put = h.calls.find(c => c.method === 'PUT'); assert.deepEqual(put.body,{status:'going',audience:'private',revision:0});
  assert.equal(put.opts.headers.Authorization,'Bearer fixture-A'); assert.equal(put.opts.credentials,'omit');
  assert.equal(going.getAttribute('aria-pressed'),'false'); assert.equal(going.disabled,true); assert.match(h.card().textContent,/Saving your RSVP/);
  going.dispatchEvent(new h.w.MouseEvent('click',{bubbles:true})); await tick(); assert.equal(h.calls.filter(c => c.method === 'PUT').length,1);
  finishRead(); await tick(); assert.equal(going.getAttribute('aria-pressed'),'true'); assert.equal(going.disabled,false); assert.equal(h.d.activeElement,going);
  hold = false; h.audience('public'); assert.equal(h.calls.filter(c => c.method === 'PUT').length,1,'audience edit alone never writes');
  await h.click('interested'); assert.deepEqual(h.calls.filter(c => c.method === 'PUT').at(-1).body,{status:'interested',audience:'public',revision:1});
  assert.match(h.card().textContent,/Interested · Public/);
  await h.click('remove'); assert.equal(h.calls.filter(c => c.method === 'DELETE').length,1); assert.equal(h.control('remove').hidden,true);
  assert.equal(h.d.activeElement,going); assert.equal(going.getAttribute('aria-pressed'),'false'); assert.match(h.card().textContent,/RSVP is removed/); assert.deepEqual(h.errors,[]);
});

test('malformed write acknowledgement requires read-only status recovery before another write',async t => {
  const h = setup(t,{write:(call,rows) => {
    Object.assign(rows[0],{my_rsvp:call.body.status,my_rsvp_audience:call.body.audience,my_rsvp_revision:1});
    const data = ack(rows[0]); data.rsvp.event_id = id(88); return response(data);
  }});
  await tick(); await h.click('going');
  assert.equal(h.control('going').getAttribute('aria-pressed'),'false'); assert.equal(h.control('going').disabled,true); assert.equal(h.control('check').hidden,false);
  assert.match(h.card().textContent,/could not be confirmed/); assert.equal(h.calls.filter(c => c.url.pathname === '/api/events/' + id(1)).length,0);
  await h.click('check'); assert.equal(h.control('going').getAttribute('aria-pressed'),'true'); assert.equal(h.control('check').hidden,true);
  assert.equal(h.calls.filter(c => c.method === 'PUT').length,1,'status retry does not repeat the write'); assert.equal(h.d.activeElement,h.control('going'));
});

test('a failed readback never becomes optimistic success and recovery respects newer server state',async t => {
  let fail = true;
  const h = setup(t,{detail:() => fail ? response({error:'readback unavailable'},503) : undefined}); await tick(); await h.click('going');
  assert.equal(h.control('going').getAttribute('aria-pressed'),'false'); assert.match(h.card().textContent,/could not be confirmed/);
  Object.assign(h.rows[0],{my_rsvp:'interested',my_rsvp_audience:'public',my_rsvp_revision:7}); fail = false;
  await h.click('check'); assert.equal(h.control('interested').getAttribute('aria-pressed'),'true'); assert.equal(h.card().querySelector('select').value,'public');
  assert.match(h.card().textContent,/differs from that request/); assert.equal(h.calls.filter(c => c.method === 'PUT').length,1);
  await h.click('going'); assert.equal(h.calls.filter(c => c.method === 'PUT').at(-1).body.revision,7);
});

test('a readback older than the acknowledged revision stays unconfirmed',async t => {
  const h = setup(t,{rows:[event(1,{my_rsvp:'interested',my_rsvp_audience:'private',my_rsvp_revision:1})],
    detail:(_call,rows) => response({event:{...rows[0],my_rsvp_revision:1}})});
  await tick(); await h.click('going');
  assert.equal(h.control('going').getAttribute('aria-pressed'),'false'); assert.equal(h.control('interested').getAttribute('aria-pressed'),'true');
  assert.equal(h.control('check').hidden,false); assert.match(h.card().textContent,/could not be confirmed/);
});

test('stale revision and verification errors show actionable state without automatic write retry',async t => {
  let conflict = true;
  const h = setup(t,{write:() => conflict ? response({error:'Changed elsewhere',code:'STALE_RSVP'},409) : undefined});
  await tick(); await h.click('going'); assert.match(h.card().textContent,/changed elsewhere/); assert.equal(h.control('check').hidden,false);
  await h.click('check'); assert.equal(h.control('going').disabled,false); assert.equal(h.calls.filter(c => c.method === 'PUT').length,1);
  conflict = false; await h.click('interested'); assert.equal(h.control('interested').getAttribute('aria-pressed'),'true');
  const unverified = setup(t,{write:() => response({error:'Verify',code:'EMAIL_VERIFICATION_REQUIRED'},403)}); await tick(); await unverified.click('going');
  assert.match(unverified.card().textContent,/Verify your email/); assert.equal(unverified.control('going').getAttribute('aria-pressed'),'false'); assert.equal(unverified.control('going').disabled,false);
});

test('guest intent opens the shared sign-in UI without writing; redundant account events preserve an explicit audience draft',async t => {
  const guest = setup(t,{token:''}); await tick(); const trigger = await guest.click('going');
  assert.deepEqual(guest.logins[0],['login',trigger]); assert.equal(guest.calls.filter(c => c.method !== 'GET').length,0);
  const h = setup(t); await tick(); h.audience('public'); const before = h.calls.length;
  h.w.dispatchEvent(new h.w.Event('sl-auth-changed')); h.w.dispatchEvent(new h.w.Event('sl-auth-ready')); await tick();
  assert.equal(h.calls.length,before); assert.equal(h.card().querySelector('select').value,'public');
});

test('account switches, ABA and storage.clear invalidate pending writes and drafts without applying a stale acknowledgement',async t => {
  let finish;
  const h = setup(t,{write:() => new Promise(resolve => { finish = resolve; })}); await tick(); h.audience('public'); await h.click('going');
  const write = h.calls.find(c => c.method === 'PUT'); h.session('fixture-B'); h.session('fixture-A'); await tick();
  assert.equal(write.opts.signal.aborted,true); assert.equal(h.card().querySelector('select').value,'private');
  finish(response(ack(event(1,{my_rsvp:'going',my_rsvp_audience:'public',my_rsvp_revision:1})))); await tick();
  assert.equal(h.control('going').getAttribute('aria-pressed'),'false'); assert(!h.card().textContent.includes('saved as Going'));
  h.audience('public'); h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:null})); await tick();
  assert.equal(h.card().querySelector('select').value,'private'); assert.deepEqual(h.errors,[]);
});

test('remount/destroy aborts obsolete work, removes local handlers and does not move focus from another control',async t => {
  let finish, first = true;
  const h = setup(t,{list:() => { if (first) { first = false; return new Promise(resolve => { finish = resolve; }); } }});
  await tick(); const old = h.calls[0]; h.remount(); await tick(); assert.equal(old.opts.signal.aborted,true); assert(h.card());
  finish(response(page([event(77)]))); await tick(); assert.equal(h.card(77),null);
  const going = h.control('going'); going.focus(); going.click(); h.d.getElementById('outside').focus(); await tick(); assert.equal(h.d.activeElement,h.d.getElementById('outside'));
  const count = h.calls.length; h.handle.destroy(); going.click(); h.session('fixture-B'); await tick(); assert.equal(h.calls.length,count);
  assert.deepEqual(h.errors,[]);
});

test('a withdrawn event is removed after readback and malformed pagination never invents a complete page',async t => {
  const h = setup(t,{detail:() => response({error:'Event unavailable'},404)}); await tick(); await h.click('going');
  assert.equal(h.card(),null); assert.match(h.host.textContent,/no longer available/); assert.equal(h.d.activeElement,h.host.querySelector('h2'));
  const bad = setup(t,{list:() => response({events:[],total:9,limit:6,offset:0,has_more:true})}); await tick();
  assert.equal(bad.host.querySelectorAll('.sl-ve-event').length,0); assert.equal(bad.host.querySelector('[data-ve-action="retry"]').hidden,false);
});
