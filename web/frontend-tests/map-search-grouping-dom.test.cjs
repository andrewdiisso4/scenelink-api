'use strict';
// Interactive map list mode, grouped event time slots and sitewide event search.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../frontend'),tick=(ms=30)=>new Promise(r=>setTimeout(r,ms));
const slots=[1,2,3].map(i=>({id:'slot-'+i,start_time:(9+i)+':00:00',event_url:'https://www.ticketmaster.com/event/tour-'+i}));
const points={venues:[{kind:'venue',id:'v1',slug:'harbor-bar',name:'Harbor Bar',type:'bar',category:'bars',neighborhood:'Seaport',lat:42.351,lng:-71.045,open_now_status:'open',url:'/venues/harbor-bar'}],
 events:[{kind:'event',id:'slot-1',title:'The Sports Museum Tour',venue_name:'The Sports Museum',date:'2026-12-10',start_time:'10:00:00',lat:42.366,lng:-71.062,grouped:true,slot_count:3,slots,url:'/events#event=slot-1'},
  {kind:'event',id:'c1',title:'Fixture Concert',venue_name:'The Sports Museum',date:'2026-12-10',start_time:'19:00:00',lat:42.366,lng:-71.062,grouped:false,slot_count:1,slots:[{id:'c1',start_time:'19:00:00',event_url:'https://www.ticketmaster.com/event/c1'}],url:'/events#event=c1'}],
 coverage:{venues:{total:2,with_coords:1,without_coords:1},events:{total:5,with_coords:4,without_coords:1}},events_without_coords:1,total:3};

test('map page ships every control and loads the explorer after shared discovery',()=>{
 const html=fs.readFileSync(path.join(root,'map.html'),'utf8');
 for(const id of ['slmQ','slmCanvas','slmArea','slmFit','slmList','slmCoverage','slmRetry','slmDate'])assert.match(html,new RegExp('id="'+id+'"'),id);
 assert.match(html,/data-sl-universal-search-host/);assert.match(html,/data-slm-open/);assert.match(html,/data-slm-when="tonight"/);
 assert(html.indexOf('sl-global-discovery.js')<html.indexOf('sl-map-explorer.js'));
 assert.match(fs.readFileSync(path.join(root,'_redirects'),'utf8'),/^\/map\s+\/map\.html\s+200$/m);
});

test('without map tiles the explorer still lists real points, grouped slots and coverage, with URL-synced filters',async t=>{
 const body=fs.readFileSync(path.join(root,'map.html'),'utf8').match(/<body[^>]*>([\s\S]*)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g,'');
 const d=new JSDOM('<!doctype html><html><body>'+body+'</body></html>',{url:'https://scenelink.test/map?kinds=event,venue&q=museum',runScripts:'outside-only',pretendToBeVisual:true});
 const w=d.window,calls=[];t.after(()=>w.close());
 w.fetch=async url=>{calls.push(String(url));return new Response(JSON.stringify(points),{status:200,headers:{'Content-Type':'application/json'}});};
 w.eval(fs.readFileSync(path.join(root,'js/sl-map-explorer.js'),'utf8'));
 w.document.dispatchEvent(new w.Event('DOMContentLoaded'));await tick(250);
 assert(calls.some(u=>u.includes('/api/map/points')&&u.includes('q=museum')),calls.join(' '));
 const list=w.document.getElementById('slmList');
 assert.match(list.textContent,/Harbor Bar/);assert.match(list.textContent,/The Sports Museum Tour/);
 const tourBtn=Array.from(list.querySelectorAll('button')).find(b=>/Sports Museum Tour/.test(b.textContent));
 assert(tourBtn,'grouped event row button exists');
 tourBtn.click();await tick(50);
 const preview=w.document.getElementById('slmPreviewBody');
 assert(preview&&preview.querySelector('a[href="/events/slot-1"]'),'map slot 1 links to slot-1 detail');
 assert(preview&&preview.querySelector('a[href="/events/slot-3"]'),'map slot 3 links to slot-3 detail');assert.match(list.textContent,/Fixture Concert/);
 assert.equal(w.document.getElementById('slmQ').value,'museum');
 assert.match(w.document.getElementById('slmCoverage').textContent,/1/);
 const status=w.document.getElementById('slmMapNote')?.textContent+' '+w.document.getElementById('slmStatus').textContent;
 assert.match(status,/list|map/i,'tile failure is explained, not silent');
});

test('events list shows one card per grouped attraction with per-slot ticket links',async t=>{
 const d=new JSDOM('<main id="slConnectedEvents"></main>',{url:'https://scenelink.test/events',runScripts:'outside-only'}),w=d.window,calls=[];
 t.after(()=>w.close());w.AbortController=AbortController;
 const card={id:'slot-1',title:'The Sports Museum Tour',venue_name:'The Sports Museum',date:'2026-12-10',start_time:'10:00:00',source:'ticketmaster',source_review_status:'reviewed',rsvp_is_reservation:false,event_url:slots[0].event_url,grouped:true,slot_count:3,slots,lat:42.366,lng:-71.062};
 const solo={id:'c1',title:'Fixture Concert',venue_name:'The Sports Museum',date:'2026-12-10',start_time:'19:00:00',source:'ticketmaster',source_review_status:'reviewed',rsvp_is_reservation:false,event_url:'https://www.ticketmaster.com/event/c1',grouped:false,slot_count:1,slots:[{id:'c1',start_time:'19:00:00',event_url:'https://www.ticketmaster.com/event/c1'}]};
 w.fetch=async(url,opts={})=>{calls.push(String(url));return new Response(JSON.stringify(String(url).includes('/events')&&!String(url).includes('rsvps')?{events:[card,solo],has_more:false,total:2}:{rsvps:[]}),{status:200});};
 for(const file of ['sl-connected-api.js','sl-events.js'])w.eval(fs.readFileSync(path.join(root,'js',file),'utf8'));
 await tick(200);
 assert(calls.some(u=>u.includes('group=slots')),calls.join(' '));
 const selects=w.document.querySelectorAll('[data-slot-select]');assert.equal(selects.length,1,'only the grouped card offers times');
 assert.equal(selects[0].options.length,3);
 const ticket=w.document.querySelector('[data-slot-ticket]');assert.equal(ticket.getAttribute('href'),slots[0].event_url);
 selects[0].value='slot-3';selects[0].dispatchEvent(new w.Event('change',{bubbles:true}));await tick();
 assert.equal(w.document.querySelector('[data-slot-ticket]').getAttribute('href'),slots[2].event_url);
 const groupedCard=w.document.querySelector('.sle-card[data-card="slot-1"]');
 assert.equal(groupedCard.getAttribute('data-event'),'slot-3','card data-event tracks selected slot');
 assert.equal(groupedCard.querySelector('.sle-title a').getAttribute('href'),'/events/slot-3','title link opens selected slot detail');
 assert.equal(groupedCard.querySelector('.sle-media').getAttribute('href'),'/events/slot-3','media link opens selected slot detail');
 assert.equal(groupedCard.querySelector('.sle-more').getAttribute('href'),'/events/slot-3','Details link opens selected slot detail');
 assert.equal(groupedCard.querySelector('[data-share-event]').getAttribute('data-share-event'),'slot-3','Share button targets selected slot');
 assert.match(w.document.body.textContent,/Fixture Concert/);
});

test('sitewide search lists grouped events and offers the map after the Concierge draft',async()=>{
 const d=new JSDOM('<header></header>',{url:'https://scenelink.test/',runScripts:'outside-only'}),w=d.window;
 w.fetch=async()=>({ok:true,status:200,text:async()=>JSON.stringify({venues:[],users:[],neighborhoods:[],categories:[],events:[{id:'slot-1',title:'The Sports Museum Tour',venue_name:'The Sports Museum',date:'2026-12-10',start_time:'10:00:00',grouped:true,slot_count:3}]})});
 try{w.__SL_PHASE8D_RECOVERY__=true;w.eval(fs.readFileSync(path.join(root,'js/sl-universal-search.js'),'utf8'));await tick(5);
  const input=w.document.querySelector('.slus-input');input.value='museum';input.dispatchEvent(new w.Event('input'));await tick(200);
  const ev=w.document.querySelector('a.slus-item[href="/events/slot-1"]');assert(ev,'event result links to its event page');assert.match(ev.textContent,/Sports Museum Tour/);
  assert(w.document.querySelector('a[href="/map?q=museum"]'),'map row');
  const html=w.document.querySelector('.slus-results, [role="listbox"]')?.innerHTML||w.document.body.innerHTML;
  assert(html.indexOf('data-slus-ask-ai')<html.indexOf('/map?q=museum'),'Concierge draft stays first after results');
 }finally{w.close();}
});

test('global discovery reports page context from the page, not from user input',()=>{
 const d=new JSDOM('<head><meta name="sl-page-context" content=\'{"type":"venue","slug":"harbor-bar","name":"Harbor Bar"}\'></head><body></body>',{url:'https://scenelink.test/venues/harbor-bar',runScripts:'outside-only'}),w=d.window;
 try{w.SL_DISABLE_GLOBAL_DISCOVERY_AUTOLOAD=true;w.eval(fs.readFileSync(path.join(root,'js/sl-global-discovery.js'),'utf8'));
  assert.equal(typeof w.SLPageContext,'function');const ctx=w.SLPageContext();assert.equal(ctx.type,'venue');assert.equal(ctx.slug,'harbor-bar');
 }finally{w.close();}
 const e=new JSDOM('<body></body>',{url:'https://scenelink.test/events#event=11111111-1111-4111-8111-000000000001',runScripts:'outside-only'});
 try{e.window.eval(fs.readFileSync(path.join(root,'js/sl-global-discovery.js'),'utf8'));const ctx=e.window.SLPageContext();assert.equal(ctx.type,'event');assert.equal(ctx.id,'11111111-1111-4111-8111-000000000001');}finally{e.window.close();}
});

test('every public page loads shared discovery so search and Concierge exist everywhere',()=>{
 const pages=fs.readdirSync(root).filter(f=>f.endsWith('.html')&&!/^(admin|reset-password|business-reset-password|newsletter-email|verify-email|auth|offline)/.test(f)).concat(fs.readdirSync(path.join(root,'neighborhoods')).map(f=>'neighborhoods/'+f));
 const missing=pages.filter(p=>!fs.readFileSync(path.join(root,p),'utf8').includes('/js/sl-global-discovery.js'));
 assert.deepEqual(missing,[]);
});
