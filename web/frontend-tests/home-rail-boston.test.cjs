'use strict';
// Home featured venues: City of Boston only (no Cambridge, Somerville, Brookline, Newton, Quincy ...), and every
// card must have a real photo (licensed/credited, or a displayable thumbnail). Never a placeholder.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../frontend'),read=f=>fs.readFileSync(path.join(root,f),'utf8');
const v=(id,extra)=>Object.assign({id,name:'Fixture '+id,address:id+' Fixture St',city:'Boston',neighborhood:'Back Bay',has_real_photo:true,thumbnail_url:'https://fixture.invalid/'+id+'.jpg'},extra);
const fixtures=[
 v('ok-1'),v('ok-2',{neighborhood:'North End'}),v('ok-3',{city:'BOSTON',neighborhood:'Seaport'}),
 v('cambridge',{city:'Cambridge',neighborhood:'Kendall Square'}),
 v('harvard',{neighborhood:'Harvard Square'}),
 v('davis',{neighborhood:'Davis Square'}),
 v('coolidge',{neighborhood:'Coolidge Corner'}),
 v('somerville',{city:'Somerville',neighborhood:'Union Square'}),
 v('quincy',{city:'Quincy',neighborhood:'Quincy'}),
 v('newton',{city:'Newton',neighborhood:''}),
 v('no-city',{city:''}),
 v('no-photo',{has_real_photo:false,thumbnail_url:null}),
 v('placeholder',{has_real_photo:true,thumbnail_url:'/assets/img/placeholder-venue.svg'}),
 v('empty-thumb',{has_real_photo:true,thumbnail_url:''}),
];
async function home(list){
 const dom=new JSDOM('<div id="phase8TonightGrid"></div>',{url:'https://scenelink.test/',runScripts:'outside-only'});
 dom.window.eval(read('js/sl-connected-api.js'));
 const calls=[];dom.window.SLVenueData.list=async p=>{calls.push(p);return {venues:list};};
 dom.window.eval(read('js/sl-boston.js'));dom.window.eval(read('js/sl-phase8-completion.js'));
 await new Promise(r=>setTimeout(r,20));
 return {dom,calls};
}
test('home rail drops non-Boston and photo-less venues',async()=>{
 const {dom,calls}=await home(fixtures);
 try{
  const ids=[...dom.window.document.querySelectorAll('#phase8TonightGrid article')].map(a=>a.dataset.slVenueId).sort();
  assert.deepEqual(ids,['ok-1','ok-2','ok-3']);
  assert(!dom.window.document.querySelector('#phase8TonightGrid img[src*="placeholder"]'));
  for (const card of dom.window.document.querySelectorAll('#phase8TonightGrid article')) {
    const name = card.querySelector('.sl-phase8-venue-name');
    const meta = card.querySelector('.sl-phase8-venue-meta');
    assert(name && name.textContent.trim() && name.textContent.trim() !== '–' && name.textContent.trim() !== '--', 'venue name');
    assert(meta && /·/.test(meta.textContent) && !/^[-–—\s·]+$/.test(meta.textContent), 'category and area');
  }
  // Extra rows are requested so client-side filtering keeps the rail full, and no area outside Boston is queried.
  assert(calls.length>=4 && calls.every(p=>p.limit>=16));
  assert(!calls.some(p=>/cambridge|somerville|brookline/i.test(p.neighborhood||'')));
 }finally{dom.window.close();}
});
test('credited photos are featured before Places-proxy photos, which only fill',async()=>{
 const list=[v('proxy-1',{thumbnail_url:'/api/photo?name=places/ChIJabcdefghij/photos/latest&w=600'}),v('direct-1',{neighborhood:'South End'})];
 const {dom}=await home(list);
 try{
  const w=dom.window;
  assert.equal(w.SLHomeRail.photoTier(list[0]),1);
  assert.equal(w.SLHomeRail.photoTier(list[1]),2);
  const ids=[...w.document.querySelectorAll('#phase8TonightGrid article')].map(a=>a.dataset.slVenueId);
  assert.deepEqual(ids,['direct-1','proxy-1']);
  assert.equal(w.SLHomeRail.isCityOfBoston({city:'boston',neighborhood:'Kendall'}),false);
  assert.equal(w.SLHomeRail.isCityOfBoston({city:'Boston',neighborhood:'Jamaica Plain'}),true);
 }finally{dom.window.close();}
});
test('home place cards keep the venue name, area and category visible',()=>{
 const css=read('css/sl-home-v2.css');
 assert.match(css,/sl-phase8-venue-name \{[^}]*min-height:\s*1\.25em/);
 assert.match(css,/sl-phase8-venue-card \{ min-height: 430px/);
 assert.doesNotMatch(css,/sl-phase8-venue-card \{ min-height: 348px; height: 348px; \}/);
});
test('home page features no Cambridge venue chip or tab',()=>{
 const html=read('index.html');
 const rail=html.slice(html.indexOf('Places to try around town.'),html.indexOf('id="phase8TonightGrid"'));
 assert(!/cambridge/i.test(rail));
 assert(!/Cambridge/.test(read('js/sl-phase8-completion.js').split('var HOME_AREAS')[1].split(';')[0]));
});
