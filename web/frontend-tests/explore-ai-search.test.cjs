'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const root=path.resolve(__dirname,'../frontend'),read=file=>fs.readFileSync(path.join(root,file),'utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
const id=n=>'a0000000-0000-4000-8000-'+String(n).padStart(12,'0');
const venue=n=>({id:id(n),slug:'fixture-'+n,name:'Fictional test venue '+n,type:'restaurant',lat:42.35+n/100000,lng:-71.06,thumbnail_url:'/assets/img/placeholder-venue.svg'});
const response=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
const disabledStatus='AI search is not enabled on this service. You can still use the directory and manual filters.';
const disabledCapabilities={enabled:false,source:null,requires_opt_in:true};
const ai=(rows,extra={})=>({ok:true,mode:'ai',source:'openai',query:'Dinner',venues:rows,ranked_ids:rows.map(v=>v.id),interpreted:{intent:'search',cuisines:['Italian'],excluded_features:[]},refinement:{interpreted:{intent:'search',cuisines:['Italian'],excluded_features:[]},exclude_ids:[]},limitations:['Confirm current hours with the venue.'],...extra});
function setup(t,options={}){
  const errors=[],calls=[],vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));
  const dom=new JSDOM(read('explore.html'),{url:'https://scenelink.test/explore'+(options.search||''),runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});
  const w=dom.window,d=w.document; t.after(()=>w.close());
  // Real deferred scripts see interactive before later deferred auth installs.
  if(options.lateAuth)Object.defineProperty(d,'readyState',{configurable:true,value:'interactive'});
  w.AbortController=AbortController;w.matchMedia=()=>({matches:true});w.HTMLElement.prototype.scrollIntoView=function(){};
  let token='',generation=0;if(!options.lateAuth)w.SLAuth={token:()=>token,accountSessionGeneration:()=>generation,sessionEpoch:()=>generation,
    isSessionRejection:(p,m,status,body)=>status===401&&body?.code==='AUTH_SESSION_INVALID',
    invalidateSession:()=>{token='';generation++;w.dispatchEvent(new w.Event('sl-auth-changed'));}};
  function session(next,notify=true){token=next;generation++;if(notify)w.dispatchEvent(new w.Event('sl-auth-changed'));}
  const markers=new Set(),pans=[],fits=[],events={},tileEvents={};
  const map={on:(name,fn)=>{events[name]=fn;return map;},invalidateSize(){},removeLayer(marker){markers.delete(marker);marker.element.remove();},remove(){},
    fitBounds(points){fits.push(points.map(p=>Array.from(p)));},panTo(p){pans.push(Array.from(p));},panInside(){},zoomIn(){},zoomOut(){},
    getBounds(){return{getSouth:()=>42.3,getWest:()=>-71.2,getNorth:()=>42.4,getEast:()=>-71};}};
  const L={map:()=>map,latLngBounds:p=>p,divIcon:p=>p,tileLayer:()=>({on(name,fn){tileEvents[name]=fn;return this;},addTo(){queueMicrotask(()=>tileEvents.load?.());return this;},redraw(){queueMicrotask(()=>tileEvents.load?.());}}),
    marker(point,opts){const element=d.createElement('div'),handlers={};element.className=opts.icon.className;element.innerHTML=opts.icon.html;element.tabIndex=0;
      const marker={element,point,addTo(){markers.add(marker);d.getElementById('slMapCanvas').appendChild(element);return this;},on(name,fn){handlers[name]=fn;return this;},fire(name){handlers[name]?.();},getElement:()=>element,setZIndexOffset(){},setLatLng(p){this.point=p;}};
      element.addEventListener('click',()=>marker.fire('click'));return marker;}};
  if(options.map!==false){w.L=L;w.SLLeaflet={load:async()=>L};}
  const defaultRows=options.rows||[venue(1)];
  w.fetch=async (url,opts={})=>{
    const u=new URL(String(url),'https://scenelink.test'),call={url:u,method:opts.method||'GET',opts,body:opts.body?JSON.parse(opts.body):null};calls.push(call);
    if(u.pathname.endsWith('/ai-search/capabilities'))return options.capabilities?options.capabilities(call):response({enabled:true,source:'openai',requires_opt_in:true});
    if(u.pathname.endsWith('/ai-search'))return options.ai?options.ai(call):response(ai([venue(2),venue(3)]));
    if(options.fetch){const result=await options.fetch(call);if(result!==undefined)return result;}
    const offset=Number(u.searchParams.get('offset')||0),limit=Number(u.searchParams.get('limit')||100),rows=defaultRows.slice(offset,offset+limit);
    return response({venues:rows,total:defaultRows.length,offset,has_more:offset+rows.length<defaultRows.length});
  };
  for(const file of ['sl-connected-api','sl-discovery-map','sl-discovery-filters','sl-explore-assistant','explore-premium','sl-search-ai-bridge'])w.eval(read('js/'+file+'.js'));
  const api=()=>w.__slExploreData;
  const open=async()=>{d.querySelector('[data-open-ai-search]').click();await tick();return d.querySelector('.sl-assistant-overlay');};
  const submit=async text=>{d.getElementById('slAssistantInput').value=text;d.querySelector('[data-assistant-form]').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();};
  return{w,d,api,calls,errors,markers,pans,fits,session,open,submit,installAuth:()=>w.eval(read('js/sl-auth-core.js'))};
}
test('an interactive deep link waits for the actual deferred guest auth core before its owned capability check',async t=>{
  let finish;const h=setup(t,{lateAuth:true,search:'?ai=1&keep=yes',capabilities:()=>new Promise(resolve=>{finish=resolve;})});
  assert.equal(h.d.readyState,'interactive');assert.equal(h.w.SLAuth,undefined);
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),null,'interactive is not proof that the later deferred auth bundle has executed');
  assert.equal(h.calls.filter(c=>c.url.pathname.endsWith('/ai-search/capabilities')).length,0);
  let authEvents=0;for(const name of ['sl-auth-changed','sl-auth-ready'])h.w.addEventListener(name,()=>authEvents++);
  h.installAuth();assert.equal(h.w.SLAuth.__core,true);assert.equal(h.w.SLAuth.accountSessionGeneration(),0);assert.equal(authEvents,0);
  await tick();assert(h.d.querySelector('.sl-assistant-overlay'));
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,'Checking AI availability…');
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true);
  await h.submit('A draft while availability is pending');assert.equal(h.calls.filter(c=>c.method==='POST').length,0);
  finish(response(disabledCapabilities));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,disabledStatus);
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true);
  assert.equal(h.calls.filter(c=>c.url.pathname.endsWith('/ai-search/capabilities')).length,1);
  assert.equal(h.w.location.search,'?keep=yes');assert.equal(authEvents,0);
  assert.equal(h.calls.filter(c=>c.method==='POST').length,0);assert.deepEqual(h.errors,[]);
});
for(const first of ['held JSON','failed request'])test('early manual opening discards '+first+' from before real auth installation and makes a fresh owned GET',async t=>{
  let finishOld,failOld,finishCurrent,checks=0;
  const h=setup(t,{lateAuth:true,capabilities:()=>{
    if(++checks===1)return first==='held JSON'?{ok:true,status:200,json:()=>new Promise(resolve=>{finishOld=resolve;})}:new Promise((resolve,reject)=>{failOld=reject;});
    return new Promise(resolve=>{finishCurrent=resolve;});
  }});
  await h.open();const original=h.d.querySelector('.sl-assistant-overlay');h.d.getElementById('slAssistantInput').value='A draft that has not been sent';
  assert.equal(h.w.SLAuth,undefined);assert.equal(checks,1);
  h.installAuth();assert.equal(h.w.SLAuth.accountSessionGeneration(),0);
  if(first==='held JSON')finishOld({enabled:true,source:'openai',requires_opt_in:true});else failOld(new Error('Fictional interrupted check'));
  await tick();assert.equal(checks,2,'the obsolete response is replaced, never accepted as current');
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),original);assert.equal(h.d.getElementById('slAssistantInput').value,'A draft that has not been sent');
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,'Checking AI availability…');
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true,'old completion cannot unlock the fresh check');
  await h.submit('Still only a draft');assert.equal(h.calls.filter(c=>c.method==='POST').length,0);
  finishCurrent(response(disabledCapabilities));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,disabledStatus);
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true);
  assert.equal(checks,2);assert.equal(h.calls.filter(c=>c.method==='POST').length,0);assert.deepEqual(h.errors,[]);
});
test('Check AI availability reconciles late real auth once and ignores an older overlapping check',async t=>{
  const holds=[];const h=setup(t,{lateAuth:true,capabilities:()=>new Promise(resolve=>holds.push(resolve))});
  await h.open();holds[0](response(disabledCapabilities));await tick();
  h.d.getElementById('slAssistantInput').value='Keep this unsent draft';h.installAuth();
  h.d.querySelector('[data-ai-check]').click();await tick();assert.equal(holds.length,2,'one fresh GET adopts the initial auth installation');
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,'Checking AI availability…');
  // A superseding request still owns the same dialog; a late previous body cannot enable it.
  h.d.querySelector('[data-ai-check]').click();await tick();assert.equal(holds.length,3);
  holds[1](response({enabled:true,source:'openai',requires_opt_in:true}));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,'Checking AI availability…');
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true);
  holds[2](response(disabledCapabilities));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-status').textContent,disabledStatus);
  assert.equal(h.d.getElementById('slAssistantInput').value,'Keep this unsent draft');
  assert.equal(h.calls.filter(c=>c.method==='POST').length,0);assert.deepEqual(h.errors,[]);
});
for(const change of ['same-token logout','account A-to-B-to-A','storage.clear'])test('real '+change+' cannot be treated as initial auth readiness or update a newer capability dialog',async t=>{
  const holds=[];const h=setup(t,{lateAuth:true,capabilities:()=>new Promise(resolve=>holds.push(resolve))});h.installAuth();await tick();
  const crossTab=token=>{if(token)h.w.localStorage.setItem('sl_jwt_token',token);else h.w.localStorage.removeItem('sl_jwt_token');h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:'sl_jwt_token'}));};
  if(change==='account A-to-B-to-A')crossTab('fictional-A');
  await h.open();const oldForm=h.d.querySelector('[data-assistant-form]');h.d.getElementById('slAssistantInput').value='Only the prior account should see this';
  if(change==='same-token logout')await h.w.SLAuth.logout({reload:false});
  else if(change==='account A-to-B-to-A'){crossTab('fictional-B');crossTab('fictional-A');}
  else{h.w.localStorage.clear();h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:null}));}
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);assert(h.w.SLAuth.accountSessionGeneration()>0);
  await h.open();const current=h.d.querySelector('.sl-assistant-overlay');assert.equal(h.d.getElementById('slAssistantInput').value,'');
  holds[0](response({enabled:true,source:'openai',requires_opt_in:true}));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),current);assert.equal(h.d.querySelector('.sl-assistant-status').textContent,'Checking AI availability…');
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true);
  oldForm.dispatchEvent(new h.w.Event('submit',{bubbles:true,cancelable:true}));
  holds[1](response(disabledCapabilities));await tick();assert.equal(h.d.querySelector('.sl-assistant-status').textContent,disabledStatus);
  assert.equal(h.calls.filter(c=>c.method==='POST').length,0);assert.deepEqual(h.errors,[]);
});
test('the canonical AI navigation URL opens only the disclosure and preserves other route state',async t=>{
  const h=setup(t,{search:'?ai=1&cuisine=Italian&keep=yes#results'});await tick();
  assert(h.d.querySelector('.sl-assistant-overlay'));assert.match(h.d.querySelector('.sl-assistant-disclosure').textContent,/sends this prompt.*OpenAI/);
  assert.equal(h.calls.filter(c=>c.method==='POST').length,0);const params=new URLSearchParams(h.w.location.search);assert.equal(params.has('ai'),false);assert.equal(params.get('cuisine'),'italian');assert.equal(params.get('keep'),'yes');assert.equal(h.w.location.hash,'#results');
  assert.equal(h.w.localStorage.length,0);assert.equal(h.w.sessionStorage.length,0);
  h.d.querySelector('[data-assistant-close]').click();
  const link=h.d.querySelector('a[data-sl-real-ai-link]');
  let prevented;h.d.addEventListener('click',event=>{if(event.target===link){prevented=event.defaultPrevented;event.preventDefault();}});
  link.dispatchEvent(new h.w.MouseEvent('click',{bubbles:true,cancelable:true,ctrlKey:true}));assert.equal(prevented,false);assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);
  link.click();assert.equal(prevented,true);assert(h.d.querySelector('.sl-assistant-overlay'));assert.equal(h.calls.filter(c=>c.method==='POST').length,0);assert.deepEqual(h.errors,[]);
});
test('AI is explicit, discloses exactly what is sent and renders the returned real IDs in both list and map',async t=>{
  const h=setup(t,{search:'?cuisine=italian&features=Outdoor+Seating&price_level=2'});await tick();const original=h.w.location.href;
  assert.equal(h.d.querySelector('[data-open-assistant-preview]'),null);assert.equal(h.d.querySelector('.sl-search-ai-btn'),null,'legacy Concierge bridge does not claim the owned search');
  await h.open();assert.match(h.d.querySelector('.sl-assistant-disclosure').textContent,/sends this prompt.*selected filters.*OpenAI/);
  h.d.querySelector('[data-sample]').click();await tick();assert.equal(h.calls.filter(c=>c.method==='POST').length,0,'sample buttons only draft text');
  await h.submit('Italian dinner with outdoor seating');
  const call=h.calls.find(c=>c.method==='POST');
  assert.deepEqual(call.body,{query:'Italian dinner with outdoor seating',ai:true,filters:{features:'Outdoor Seating',price_level:2,cuisine:'italian'}});
  assert.equal(call.opts.credentials,'omit');assert.equal(call.opts.cache,'no-store');assert.equal(call.opts.headers.Authorization,undefined);
  assert.deepEqual(Array.from(h.api().getFiltered(),v=>v.id),[id(2),id(3)]);
  assert.deepEqual(Array.from(h.api().getMarkers(),m=>m.venue.id),[id(2),id(3)]);
  assert.match(h.d.getElementById('slExploreAIStatus').textContent,/AI-ranked catalog matches/);
  assert.equal(h.w.location.href,original);assert.equal(h.w.localStorage.length,0);assert.equal(h.w.sessionStorage.length,0);
  assert.deepEqual(h.errors,[]);
});
test('refinements roundtrip only structured server context; history clicks never send automatically',async t=>{
  const calls=[];const first=ai([venue(2)]);first.refinement={interpreted:{intent:'search',excluded_cuisines:['Japanese']},exclude_ids:[id(1)]};
  const h=setup(t,{ai:call=>{calls.push(call);return response(calls.length===1?first:ai([venue(3)]));}});await tick();await h.open();
  await h.submit('Dinner but not Japanese');await h.submit('With outdoor seating');
  assert.deepEqual(calls[1].body.context,first.refinement);
  assert.deepEqual(Object.keys(calls[1].body).sort(),['ai','context','filters','query']);
  assert.equal(calls[1].body.messages,undefined);assert.equal(calls[1].body.history,undefined);
  h.d.querySelector('[data-ai-history-index]').click();await tick();assert.equal(calls.length,2);assert.equal(h.d.getElementById('slAssistantInput').value,'Dinner but not Japanese');
  h.d.querySelector('[data-ai-start-over]').click();await h.submit('A new dinner');
  assert.equal(calls[2].body.context,undefined);assert.deepEqual(h.errors,[]);
});
test('a real model clarification shows no venue cards or pins and remains a refinable state',async t=>{
  const h=setup(t,{ai:()=>response(ai([],{mode:'clarify',message:'Which neighborhood would you like?'}))});await tick();await h.open();await h.submit('Something nearby');
  assert.equal(h.api().getFiltered().length,0);assert.equal(h.markers.size,0);
  assert.match(h.d.getElementById('slExploreAIStatus').textContent,/AI needs one more detail/);
  assert.match(h.d.querySelector('[role="log"]').textContent,/Which neighborhood/);
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').textContent,'Refine with AI');assert.deepEqual(h.errors,[]);
});
for(const [name,body,status] of [
  ['unavailable',{ok:false,mode:'unavailable',code:'VENUE_AI_UNAVAILABLE'},503],
  ['verification',{ok:false,code:'EMAIL_VERIFICATION_REQUIRED'},403],
  ['directory fallback',ai([venue(2)],{source:'rule-based'}),200],
  ['mismatched ranking',ai([venue(2)],{ranked_ids:[id(9)]}),200],
  ['invented duplicate ID',ai([venue(2),venue(2)]),200]
])test('AI '+name+' is an honest failure with no substitute results',async t=>{
  const h=setup(t,{ai:()=>response(body,status)});await tick();await h.open();await h.submit('Italian dinner');
  assert.equal(h.api().getFiltered().length,0);assert.equal(h.markers.size,0);assert.equal(h.api().getStatus().error,true);
  assert.match(h.d.getElementById('slExploreAIStatus').textContent,/AI search unavailable/);
  assert.equal(h.d.getElementById('slAssistantInput').value,'Italian dinner','the failed query is available for explicit retry');
  assert(!h.calls.filter(c=>c.url.pathname==='/api/venues').slice(1).length,'failure does not silently present directory results');
  assert.deepEqual(h.errors,[]);
});
test('disabled capability remains unavailable until explicitly checked again',async t=>{
  let enabled=false;const h=setup(t,{capabilities:()=>response({enabled})});await tick();await h.open();
  assert.equal(h.d.querySelector('[data-assistant-form] [type="submit"]').disabled,true);assert.match(h.d.querySelector('.sl-assistant-status').textContent,/not enabled/);
  await h.submit('Dinner');assert.equal(h.calls.filter(c=>c.method==='POST').length,0);
  enabled=true;h.d.querySelector('[data-ai-check]').click();await tick();await h.submit('Dinner');
  assert.equal(h.calls.filter(c=>c.method==='POST').length,1);assert.equal(h.api().getStatus().error,false);
});
test('manual filter changes cancel pending AI and stale replies cannot replace the new directory or submit from a detached form',async t=>{
  let finish;const h=setup(t,{ai:()=>new Promise(resolve=>{finish=resolve;})});await tick();await h.open();await h.submit('A private wording');
  const oldForm=h.d.querySelector('[data-assistant-form]'),oldRequest=h.calls.find(c=>c.method==='POST');
  await h.api().setFilters({cuisine:'seafood'});await tick();
  assert.equal(oldRequest.opts.signal.aborted,true);assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);
  finish(response(ai([venue(8)])));await tick();assert.equal(h.api().getSearchMode(),'directory');assert.deepEqual(Array.from(h.api().getFiltered(),v=>v.id),[id(1)]);
  oldForm.dispatchEvent(new h.w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.equal(h.calls.filter(c=>c.method==='POST').length,1);
  await h.open();assert.equal(h.d.querySelectorAll('[data-ai-history-index]').length,0);assert.deepEqual(h.errors,[]);
});
test('same-account events retain drafts, but account switch and A-to-B-to-A invalidate pending results and history',async t=>{
  const holds=[];const h=setup(t,{ai:()=>new Promise(resolve=>holds.push(resolve))});await tick();h.session('fictional-A');await h.open();
  h.d.getElementById('slAssistantInput').value='Same account draft';h.w.dispatchEvent(new h.w.Event('sl-auth-changed'));
  assert.equal(h.d.getElementById('slAssistantInput').value,'Same account draft');
  await h.submit('Only A should see this prompt');h.session('fictional-B');h.session('fictional-A');
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);assert.equal(h.api().getSearchMode(),'directory');
  holds[0](response(ai([venue(8)])));await tick();assert.deepEqual(Array.from(h.api().getFiltered(),v=>v.id),[id(1)]);
  await h.open();assert.equal(h.d.querySelectorAll('[data-ai-history-index]').length,0);assert.doesNotMatch(h.d.querySelector('[role="log"]').textContent,/Only A/);
  assert.deepEqual(h.errors,[]);
});
test('storage.clear and canonical server session invalidation clear AI drafts and pending ownership',async t=>{
  let finish;const h=setup(t,{ai:()=>new Promise(resolve=>{finish=resolve;})});await tick();await h.open();await h.submit('Anonymous draft');
  h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:null}));finish(response(ai([venue(4)])));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);assert.equal(h.api().getSearchMode(),'directory');
  h.session('fictional-A');await h.open();await h.submit('Account request');finish(response({ok:false,code:'AUTH_SESSION_INVALID'},401));await tick();
  assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);assert.equal(h.api().getSearchMode(),'directory');assert.deepEqual(h.errors,[]);
});
test('closing pending AI cancels it, restores manual results and focus, and escapes arbitrary prompt markup',async t=>{
  let finish;const h=setup(t,{ai:()=>new Promise(resolve=>{finish=resolve;})});await tick();const opener=h.d.querySelector('[data-open-ai-search]');await h.open();
  await h.submit('<img src=x onerror="window.pwned=1">');
  assert.equal(h.d.querySelector('.sl-assistant-log img'),null);assert.equal(h.w.pwned,undefined);
  h.d.querySelector('.sl-assistant-dialog').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(h.d.activeElement,opener);assert.equal(h.d.querySelector('.sl-assistant-overlay'),null);
  finish(response(ai([venue(5)])));await tick();assert.equal(h.api().getSearchMode(),'directory');assert.deepEqual(Array.from(h.api().getFiltered(),v=>v.id),[id(1)]);
});
test('catalog map pages beyond list100, keeps supplied coordinates and selects a map-only result without corrupting list pagination',async t=>{
  const rows=Array.from({length:502},(_,i)=>venue(i+1));rows[501].lat=null;
  const h=setup(t,{rows});await tick();await tick();
  const mapCalls=h.calls.filter(c=>c.url.pathname==='/api/venues/map');assert.deepEqual(mapCalls.map(c=>c.url.searchParams.get('offset')),['0','500']);
  assert.equal(h.api().getFiltered().length,100);assert.equal(h.markers.size,501);assert.equal(h.api().getMapStatus().complete,true);
  h.api().showVenue(id(501));assert.equal(h.api().getActiveId(),id(501));
  assert.match(h.d.querySelector('.sl-map-selected-label').textContent,/Selected on map/);assert.equal(h.api().getFiltered().length,101);
  const marker=h.api().getMarkers().find(m=>m.venue.id===id(501));assert.equal(marker.leaflet.getElement().getAttribute('aria-current'),'true');
  h.d.querySelector('[data-view="list"]').click();h.d.querySelector('#slVenuePagination button').click();await tick();
  const lists=h.calls.filter(c=>c.url.pathname==='/api/venues');assert.equal(lists.at(-1).url.searchParams.get('offset'),'100');
  assert.equal(h.api().getMapStatus().offset,502);h.d.getElementById('slCardClose').click();assert.equal(h.api().getActiveId(),null);
  assert.equal(h.d.querySelector('.sl-map-selected-label'),null);assert.deepEqual(h.errors,[]);
});
test('map request cap is explicit and source retry replaces a failed partial request only after user action',async t=>{
  const rows=Array.from({length:2001},(_,i)=>venue(i+1));let fail=true;
  const h=setup(t,{rows,fetch:call=>{
    if(call.url.pathname==='/api/venues/map'&&Number(call.url.searchParams.get('offset'))===500&&fail)return response({ok:false},503);
  }});await tick();await tick();
  assert.equal(h.api().getMapStatus().error,true);assert.equal(h.markers.size,500);
  assert.match(h.d.querySelector('[data-map-source-status]').textContent,/could not be loaded/);
  const before=h.calls.length;await tick();assert.equal(h.calls.length,before,'there is no background retry loop');
  fail=false;h.d.querySelector('[data-map-source-retry]').click();await tick();await tick();
  assert.equal(h.api().getMapStatus().capped,true);assert.equal(h.api().getMapStatus().offset,2000);assert.equal(h.markers.size,2000);
  assert.match(h.d.querySelector('[data-map-source-status]').textContent,/first 2000 catalog matches.*Narrow/);
  assert.deepEqual(h.calls.filter(c=>c.url.pathname==='/api/venues/map').slice(2).map(c=>c.url.searchParams.get('offset')),['0','500','1000','1500']);
  assert.deepEqual(h.errors,[]);
});
test('old map pages cannot reappear after a newer filter, AI mode, or List view interruption',async t=>{
  const holds=[];const h=setup(t,{fetch:call=>call.url.pathname==='/api/venues/map'?new Promise(resolve=>holds.push({resolve,call})):undefined});await tick();
  const first=holds[0];await h.api().setFilters({type:'bar'});await tick();assert(first.call.opts.signal.aborted);
  const second=holds[1];second.resolve(response({venues:[venue(2)],total:1,offset:0,has_more:false}));await tick();
  first.resolve(response({venues:[venue(9)],total:1,offset:0,has_more:false}));await tick();assert.deepEqual(Array.from(h.api().getMarkers(),m=>m.venue.id),[id(2)]);
  await h.api().setFilters({type:'restaurant'});await tick();const third=holds[2];await h.open();await h.submit('Italian dinner');assert(third.call.opts.signal.aborted);
  third.resolve(response({venues:[venue(9)],total:1,offset:0,has_more:false}));await tick();assert.deepEqual(Array.from(h.api().getMarkers(),m=>m.venue.id),[id(2),id(3)]);
  h.d.querySelector('[data-assistant-close]').click();await h.api().restoreDirectory();await tick();const fourth=holds[3];h.d.querySelector('[data-view="list"]').click();
  assert(fourth.call.opts.signal.aborted);fourth.resolve(response({venues:[venue(9)],total:1,offset:0,has_more:false}));await tick();
  assert.equal(h.api().getMapVenues().some(v=>v.id===id(9)),false);h.d.querySelector('[data-view="map"]').click();await tick();assert.equal(holds.length,5,'Map return explicitly restarts an incomplete catalog request');
  holds[4].resolve(response({venues:[venue(1)],total:1,offset:0,has_more:false}));await tick();assert.deepEqual(h.errors,[]);
});
test('Google photos use the map-free gallery while image failures are labeled without replacing venue facts',async t=>{
  const h=setup(t,{rows:[{...venue(1),thumbnail_url:'/api/photo?name=places/x/photos/y&w=600',google_photos:{source:'google_maps',status:'available',gallery_url:'https://not-the-gallery.example.invalid/'}},{...venue(2),thumbnail_url:'https://photos.example.org/actual-venue.jpg'}]});await tick();
  const cards=h.d.querySelectorAll('.sl-list-card');
  assert.match(cards[0].querySelector('img').src,/placeholder-venue.svg/);assert.equal(cards[0].querySelector('img').alt,'Venue photo unavailable');
  assert.equal(cards[0].querySelector('.sl-photo-unavailable-label').textContent,'Photo unavailable');
  assert.equal(cards[0].querySelector('a[href^="/venue-photos"]').getAttribute('href'),'/venue-photos?venue='+id(1));
  assert.equal(cards[1].querySelector('a[href^="/venue-photos"]'),null);
  const image=cards[1].querySelector('img');image.dispatchEvent(new h.w.Event('error'));
  assert.match(image.src,/placeholder-venue.svg/);assert.equal(image.alt,'Venue photo unavailable');assert(cards[1].querySelector('.sl-list-card-imgwrap').classList.contains('sl-photo-unavailable'));
  assert.equal(cards[1].querySelector('.sl-list-card-name').textContent,'Fictional test venue 2');
  assert.deepEqual(h.errors,[]);
});

test('a later map page retains the focused marker and closing its card returns focus without moving the camera',async t=>{
  let finish;const h=setup(t,{rows:[venue(1),venue(2),venue(3)],fetch:call=>{
    if(call.url.pathname!=='/api/venues/map')return;
    return call.url.searchParams.get('offset')==='0'?response({venues:[venue(1),venue(2)],total:3,offset:0,has_more:true}):new Promise(resolve=>{finish=resolve;});
  }});await tick();
  const marker=h.api().getMarkers()[0],element=marker.leaflet.getElement();element.focus();const fits=h.fits.length;
  finish(response({venues:[venue(3)],total:3,offset:2,has_more:false}));await tick();
  assert.equal(h.api().getMarkers()[0].leaflet,marker.leaflet);assert.equal(h.d.activeElement,element);assert.equal(h.fits.length,fits);
  element.click();const close=h.d.getElementById('slCardClose');close.focus();close.click();
  assert.equal(h.api().getActiveId(),null);assert.equal(h.d.activeElement,element);assert.deepEqual(h.errors,[]);
});

test('returning from List resumes an interrupted matching map page without losing its selected venue',async t=>{
  const holds=[];const h=setup(t,{fetch:call=>{
    if(call.url.pathname==='/api/venues')return response({venues:[venue(1)],total:3,offset:0,has_more:true});
    if(call.url.pathname!=='/api/venues/map')return;
    return call.url.searchParams.get('offset')==='0'?response({venues:[venue(1),venue(2)],total:3,offset:0,has_more:true}):new Promise(resolve=>holds.push({resolve,call}));
  }});await tick();
  h.api().showVenue(id(2));h.d.querySelector('[data-view="list"]').click();
  assert.equal(holds[0].call.opts.signal.aborted,true);assert.equal(h.api().getActiveId(),id(2));
  h.d.querySelector('[data-view="map"]').click();await tick();
  assert.equal(holds[1].call.url.searchParams.get('offset'),'2');assert.equal(h.api().getActiveId(),id(2));
  holds[0].resolve(response({venues:[venue(9)],total:3,offset:2,has_more:false}));
  holds[1].resolve(response({venues:[venue(3)],total:3,offset:2,has_more:false}));await tick();
  assert.equal(h.api().getActiveId(),id(2));assert.deepEqual(Array.from(h.api().getMarkers(),m=>m.venue.id),[id(1),id(2),id(3)]);
  assert.equal(h.api().getMarkers().find(m=>m.venue.id===id(2)).leaflet.getElement().getAttribute('aria-current'),'true');assert.deepEqual(h.errors,[]);
});

test('opening AI owns the pending header debounce and shows only the filters actually sent to AI',async t=>{
  let finish;const h=setup(t,{search:'?q=sushi&cuisine=italian',ai:()=>new Promise(resolve=>{finish=resolve;})});await tick();
  assert.match(h.d.querySelector('[data-remove-filter="q"]').textContent,/sushi/);
  const header=h.d.getElementById('slSearchInput');header.value='Italian dinner';header.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  await h.open();await h.submit('Italian dinner');const calls=h.calls.length;
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(h.calls.length,calls,'the older header debounce cannot issue a directory query');
  assert.equal(h.api().getSearchMode(),'ai');assert(h.d.querySelector('.sl-assistant-overlay'));
  assert.equal(h.d.querySelector('[data-remove-filter="q"]'),null);assert(h.d.querySelector('[data-remove-filter="cuisine"]'));
  assert.equal(h.d.querySelector('.sl-ai-query').textContent,'Italian dinner');assert.equal(h.w.location.search,'?q=sushi&cuisine=italian');
  finish(response(ai([venue(2)])));await tick();h.d.querySelector('[data-assistant-close]').click();
  await h.api().restoreDirectory();await tick();assert.match(h.d.querySelector('[data-remove-filter="q"]').textContent,/sushi/);assert.equal(header.value,'sushi');assert.deepEqual(h.errors,[]);
});

test('choosing a manual category commits the current text draft and cancels its redundant delayed search',async t=>{
  const h=setup(t);await tick();const input=h.d.getElementById('slSearchInput');input.value='Seafood';input.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  h.d.querySelector('[data-cat="restaurant"]').click();await tick();const calls=h.calls.length;
  assert.equal(h.calls.filter(c=>c.url.pathname==='/api/venues').at(-1).url.searchParams.get('q'),'seafood');
  assert.equal(h.calls.filter(c=>c.url.pathname==='/api/venues').at(-1).url.searchParams.get('type'),'restaurant');
  await new Promise(resolve=>setTimeout(resolve,300));assert.equal(h.calls.length,calls);assert.deepEqual(h.errors,[]);
});
