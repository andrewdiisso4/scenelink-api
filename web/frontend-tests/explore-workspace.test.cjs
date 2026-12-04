'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');const root=path.resolve(__dirname,'../frontend');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');const tick=()=>new Promise(r=>setTimeout(r,30));
function setup(t,search='',options={}){
  const calls=[],errors=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));
  const dom=new JSDOM(read('explore.html'),{url:'https://scenelink.test/explore'+search,runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});t.after(()=>dom.window.close());const w=dom.window;
  w.AbortController=AbortController;w.matchMedia=()=>({matches:true});w.HTMLElement.prototype.scrollIntoView=function(){};
  w.fetch=async url=>{calls.push(url);return{ok:true,status:200,json:async()=>({venues:[{id:'fixture',name:'Fictional place',type:'restaurant',lat:options.coordinates?42.35:null,lng:options.coordinates?-71.06:null,rating:4.9,review_count:99,features:['Live Music']}],total:1,has_more:false})};};
  if(options.map){
    const map={on(){},removeLayer(){},invalidateSize(){},fitBounds(){},panTo(){},getBounds(){return{getSouth:()=>42.3,getNorth:()=>42.4,getWest:()=>-71.2,getEast:()=>-71};}};
    w.L={map:()=>map,tileLayer:()=>({addTo(){return this;},on(){return this;}}),divIcon:value=>value,marker:()=>({addTo(){return this;},on(){return this;}}),latLngBounds:value=>value};
    w.SLLeaflet={load:async()=>w.L};
  }
  for(const name of ['sl-connected-api','sl-discovery-map','sl-discovery-filters','sl-explore-assistant','explore-premium'])w.eval(read('js/'+name+'.js'));
  return {w,calls,errors};
}
test('four filter groups send combined features to canonical paginated search and removable chips update the URL',async t=>{
  const {w,calls,errors}=setup(t);await tick();
  const d=w.document;assert.deepEqual(Array.from(d.querySelectorAll('.sl-filter-categories legend'),e=>e.textContent.replace(/^\d+\s*/,'')),['Cuisine','Vibe','Price','Features']);
  d.getElementById('slFilterBtn').click();const form=d.getElementById('slDiscoveryFilters');
  form.elements.namedItem('features').value='Live Music, Outdoor Seating';form.elements.namedItem('cuisine').value='Italian';form.elements.namedItem('price_level').value='2';
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  let q=new URL(calls.at(-1),'https://scenelink.test').searchParams;assert.equal(q.get('features'),'Live Music, Outdoor Seating');assert.equal(q.get('cuisine'),'italian');assert.equal(q.get('price_level'),'2');assert.equal(q.get('offset'),'0');
  assert.equal(new URL(w.location.href).searchParams.get('features'),'Live Music, Outdoor Seating');
  d.querySelector('[data-remove-filter="features"]').click();await tick();q=new URL(calls.at(-1),'https://scenelink.test').searchParams;assert.equal(q.get('features'),null);assert.equal(q.get('cuisine'),'italian');
  assert(!d.querySelector('.sl-list-card-rating'),'legacy stars never become provider ratings');assert.deepEqual(errors,[]);
});


test('preset toggles reflect edited draft but cancel never applies it',async t=>{
  const {w,calls}=setup(t,'?features=Live+Music');await tick();const d=w.document,before=calls.length;d.getElementById('slFilterBtn').click();const preset=d.querySelector('[data-filter-value="Live Music"]');assert.equal(preset.getAttribute('aria-pressed'),'true');preset.click();assert.equal(preset.getAttribute('aria-pressed'),'false');d.getElementById('slFilterClose').click();assert.equal(calls.length,before);d.getElementById('slFilterBtn').click();assert.equal(preset.getAttribute('aria-pressed'),'true');
});




test('a lowercase applied cuisine can be deselected with its selected title-case preset',async t=>{
  const {w,calls}=setup(t,'?cuisine=italian');await tick();const d=w.document;d.getElementById('slFilterBtn').click();
  const preset=d.querySelector('[data-filter-field="cuisine"][data-filter-value="Italian"]');
  assert.equal(preset.getAttribute('aria-pressed'),'true');preset.click();
  assert.equal(d.querySelector('[name="cuisine"]').value,'');assert.equal(preset.getAttribute('aria-pressed'),'false');
  d.getElementById('slDiscoveryFilters').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  assert.equal(new URL(calls.at(-1),'https://scenelink.test').searchParams.get('cuisine'),null);
});
for(const initial of ['empty','loading','error'])test('sidebar subscribes during initial '+initial+' state and recovers when results arrive',async t=>{
  const dom=new JSDOM('<div id="slRightPanel"><span id="slRightPanelCount">Finding venues</span><div id="slRightPanelCards">Initial skeleton</div></div>',{url:'https://scenelink.test/explore',runScripts:'outside-only'});t.after(()=>dom.window.close());const w=dom.window;
  let rows=[],state={total:0,loading:initial==='loading',error:initial==='error'};
  w.eval(read('js/sl-connected-api.js'));w.__slExploreData={getVenues:()=>rows,getFiltered:()=>rows,getStatus:()=>state};
  const timeout=w.setTimeout.bind(w);w.setTimeout=(fn,ms,...args)=>timeout(fn,ms===1000||ms===300?0:ms,...args);
  w.eval(read('js/sl-right-panel.js'));await tick();
  const cards=w.document.getElementById('slRightPanelCards');
  assert.doesNotMatch(cards.textContent,/Initial skeleton/);assert.match(cards.textContent,initial==='loading'?/Loading matching/:initial==='error'?/service unavailable/:/No venues match/);
  rows=[{id:'fixture',name:'Recovered fictional venue',type:'bar'}];state={total:1,loading:false,error:false};w.dispatchEvent(new w.Event('sl-venues-changed'));
  assert.match(cards.textContent,/Recovered fictional venue/);assert.equal(w.document.getElementById('slRightPanelCount').textContent,'1 of 1 matching venues');
});
test('automatic list-to-map selection keeps the selected view accessible state synchronized',async t=>{
  const {w,errors}=setup(t,'',{map:true,coordinates:true});await tick();const d=w.document;
  d.querySelector('[data-view="list"]').click();assert.equal(d.querySelector('[data-view="list"]').getAttribute('aria-pressed'),'true');
  d.querySelector('.sl-list-card-detail').click();
  assert.equal(d.querySelector('[data-view="map"]').getAttribute('aria-pressed'),'true');assert.equal(d.querySelector('[data-view="list"]').getAttribute('aria-pressed'),'false');
  assert.equal(d.getElementById('slListView').classList.contains('active'),false);assert.deepEqual(errors,[]);
});
test('coordinate availability does not claim a rendered map when the map fails',async t=>{
  const {w}=setup(t,'',{coordinates:true});await tick();
  assert.match(w.document.querySelector('.sl-map-status').textContent,/Map unavailable/);
  assert.equal(w.document.getElementById('slCrowdCount').textContent,'1 of 1 venues · 1 with coordinates');
});

test('map preview is absent from list mode and closed previews cannot receive taps or focus',async t=>{
  const {w,errors}=setup(t,'',{map:true,coordinates:true});await tick();const d=w.document;
  for(const file of ['explore-premium.css','sl-venue-popup-premium-5da.css','sl-explore-workspace.css']){
    const style=d.createElement('style');style.textContent=read('css/'+file);d.head.appendChild(style);
  }
  const wrap=d.getElementById('slVenueWrap'),cardSave=d.getElementById('slCardSaveBtn');
  const style=()=>w.getComputedStyle(wrap);
  assert.equal(style().visibility,'hidden','opacity alone does not hide a closed preview from hit testing');
  assert.equal(style().pointerEvents,'none');assert.equal(w.getComputedStyle(cardSave).visibility,'hidden');
  d.querySelector('[data-view="list"]').click();assert.equal(style().display,'none');
  w.__slExploreData.showVenue('fixture');
  assert(wrap.classList.contains('visible'),'selection can be retained for a later return to Map');
  assert.equal(style().display,'none','a late or programmatic selection must not expose the map preview over the list');
  d.querySelector('[data-view="map"]').click();
  assert.equal(w.__slExploreData.getActiveId(),'fixture');assert.notEqual(style().display,'none');
  assert.equal(style().visibility,'visible');assert.equal(style().pointerEvents,'auto');
  d.querySelector('[data-view="list"]').click();assert.equal(style().display,'none');
  d.querySelector('[data-view="map"]').click();assert.notEqual(style().display,'none');
  d.getElementById('slCardClose').click();
  assert.equal(style().visibility,'hidden');assert.equal(style().pointerEvents,'none');
  assert.equal(w.getComputedStyle(cardSave).visibility,'hidden');
  d.querySelector('[data-view="list"]').click();d.querySelector('.sl-list-card-detail').click();
  assert.equal(d.getElementById('slListView').classList.contains('active'),false);
  assert.equal(style().visibility,'visible');assert.notEqual(style().display,'none');assert.deepEqual(errors,[]);
});
