'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {JSDOM} = require('jsdom');
const source = readFileSync(require.resolve('../frontend/js/sl-events.js'), 'utf8');
const eventId = '20000000-0000-4000-8000-000000000001';
const venueId = '30000000-0000-4000-8000-000000000001';
const row = {id:eventId,title:'Reviewed Boston event',date:'2027-01-01',venue_id:venueId,source_review_status:'reviewed',rsvp_is_reservation:false};
function fixture(t, {instant='2027-01-01T02:00:00.000Z',route='/events',event=row}={}) {
  const dom = new JSDOM('<main id="slConnectedEvents"></main>',{runScripts:'outside-only',url:'https://scenelink.test'+route});
  const {window:w}=dom;
  t.after(()=>w.close());
  const NativeDate=w.Date;
  w.Date=class extends NativeDate { constructor(...args){super(...(args.length?args:[instant]));} };
  const calls=[];
  const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  w.SLConnected={esc:escape,token:()=>null,safeUrl:()=>null,request:async(path,options)=>{
    calls.push({path,options});return path.startsWith('/events/')?{event}:{events:[event]};
  }};
  w.eval(source);
  return {w,calls,date:w.document.getElementById('slEventDate'),query:w.document.getElementById('slEventQuery'),
    shortcut:key=>w.document.querySelector('[data-event-date-shortcut="'+key+'"]'),
    settle:()=>new Promise(resolve=>setImmediate(resolve)),
    last:()=>new URL(calls.at(-1).path,'https://scenelink.test').searchParams};
}
test('Today and Tomorrow use Boston at UTC/year rollover; clear keeps the text and each control requests once',async t=>{
  const a=fixture(t);await a.settle();
  a.query.value='  jazz & dinner ';
  a.shortcut('today').click();await a.settle();
  assert.equal(a.calls.length,2);
  assert.equal(a.date.value,'2026-12-31');
  assert.equal(a.last().get('date'),'2026-12-31');
  assert.equal(a.last().get('q'),'jazz & dinner');
  assert.equal(a.shortcut('today').getAttribute('aria-pressed'),'true');
  a.shortcut('tomorrow').click();await a.settle();
  assert.equal(a.calls.length,3);
  assert.equal(a.last().get('date'),'2027-01-01');
  assert.equal(a.shortcut('today').getAttribute('aria-pressed'),'false');
  assert.equal(a.shortcut('tomorrow').getAttribute('aria-pressed'),'true');
  a.shortcut('clear').click();await a.settle();
  assert.equal(a.calls.length,4);
  assert.equal(a.date.value,'');
  assert.equal(a.last().has('date'),false);
  assert.equal(a.last().get('q'),'jazz & dinner');
  assert(a.calls.every(x=>x.options===undefined));
});
test('Tomorrow advances Boston calendar day even on a 23-hour DST date',async t=>{
  const a=fixture(t,{instant:'2027-03-14T23:30:00.000Z'});
  a.shortcut('tomorrow').click();await a.settle();
  assert.equal(a.last().get('date'),'2027-03-15');
});
test('a direct event opens first and its RSVP remains independent; an explicit date moves to filtered browse',async t=>{
  const a=fixture(t,{route:'/events?event='+eventId+'#preserve',event:{...row,my_rsvp:'interested'}});
  await a.settle();
  assert.equal(a.calls[0].path,'/events/'+eventId);
  assert.equal(a.w.document.querySelector('[data-rsvp=interested]').getAttribute('aria-pressed'),'true');
  a.date.value='2027-01-03';a.query.value='jazz';
  a.w.document.getElementById('slEventFilters').dispatchEvent(new a.w.Event('submit',{cancelable:true,bubbles:true}));
  await a.settle();
  assert.equal(a.calls.length,2);
  assert.equal(a.last().get('date'),'2027-01-03');
  assert.equal(a.last().get('q'),'jazz');
  assert.deepEqual(Object.fromEntries(new URL(a.w.location.href).searchParams),{q:'jazz',date:'2027-01-03'});
  assert.equal(a.w.location.hash,'#preserve');
  assert.equal(a.w.document.querySelector('[data-rsvp=interested]').getAttribute('aria-pressed'),'true');
});
test('venue details uses the canonical Explore href or an available modal; no fabricated malformed venue',async t=>{
  const a=fixture(t);await a.settle();
  const link=a.w.document.querySelector('[data-event-venue]');
  assert.equal(link.getAttribute('href'),'/explore?venue='+venueId);
  const click=options=>new a.w.MouseEvent('click',{bubbles:true,cancelable:true,...options});
  let opened;
  a.w.SLVenueDetail={open:id=>{opened=id;}};
  const open=click({button:0});link.dispatchEvent(open);
  assert.equal(open.defaultPrevented,true);assert.equal(opened,venueId);
  a.w.SLVenueDetail={};
  let preventedBeforeFallback;
  a.w.document.addEventListener('click',e=>{preventedBeforeFallback=e.defaultPrevented;e.preventDefault();},{once:true});
  link.dispatchEvent(click({button:0}));
  assert.equal(preventedBeforeFallback,false);
  const invalid=fixture(t,{event:{...row,venue_id:'unreviewed slug'}});
  await invalid.settle();assert.equal(invalid.w.document.querySelector('[data-event-venue]'),null);
});
