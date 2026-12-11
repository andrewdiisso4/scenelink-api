'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../frontend');
const read=name=>fs.readFileSync(path.join(root,'js',name),'utf8');

function connected(){
  const storage=new Map();
  const context={URL,URLSearchParams,AbortController,setTimeout,clearTimeout,Map,console,localStorage:{getItem:k=>storage.get(k)||'',setItem:(k,v)=>storage.set(k,v)},fetch};
  context.window=context;
  vm.runInNewContext(read('sl-connected-api.js'),context);
  return context;
}
const base={id:'00000000-0000-4000-8000-000000000099',name:'Fixture',lat:null,lng:null};

test('client has_real_photo follows a displayable image or a licensed photo',()=>{
  const c=connected();
  const junk=c.SLVenueData.normalize({...base,has_real_photo:true,thumbnail_url:'/api/photo?name=not-a-photo&w=600'});
  assert.equal(junk.has_real_photo,false);
  assert.match(junk.thumbnail_url,/placeholder-/);
  assert.equal(junk.image_urls.length,0);

  const real=c.SLVenueData.normalize({...base,has_real_photo:false,thumbnail_url:'/api/photo?name=places/ChIJabcdefghij/photos/AbCdEf&w=480'});
  assert.equal(real.has_real_photo,true);
  assert.match(real.thumbnail_url,/places\/ChIJabcdefghij\/photos\/AbCdEf/);

  const licensed=c.SLVenueData.normalize({
    id:'e9d0198f-956d-457f-9b3a-f76c30a8b943',name:'Cheers Beacon Hill',address:'84 Beacon Street',city:'Boston',
    lat:42.355953,lng:-71.071258,has_real_photo:false,thumbnail_url:null
  });
  assert.equal(licensed.has_real_photo,true);
  assert.match(licensed.thumbnail_url,/placeholder-/,'licensed URL is not copied onto an uncredited card image');
});

test('map cards do not present an unsourced stored rating',()=>{
  const dom=new JSDOM('<!doctype html><div id="m"></div>',{url:'https://scenelink.test/map',runScripts:'outside-only'});
  const w=dom.window;
  w.L={divIcon:o=>o};
  w.matchMedia=()=>({matches:false,addEventListener(){},addListener(){}});
  w.eval(read('sl-map-core.js'));
  const stored=w.SLMapCore.previewCard({name:'Harbor Bar',meta:'Seaport',href:'/venues/harbor-bar',rating:4.5,review_count:88});
  assert.doesNotMatch(stored,/4\.5/);
  assert.doesNotMatch(stored,/slmc-rate/);
  const members=w.SLMapCore.previewCard({name:'Harbor Bar',meta:'Seaport',rating:8.2,rating_source:'member_rankings'});
  assert.match(members,/8\.2/);
  assert.match(members,/slmc-rate/);
  const explorer=read('sl-map-explorer.js');
  assert.doesNotMatch(explorer,/p\.rating/);
  assert.doesNotMatch(explorer,/slm-rate/);
  w.close();
});

test('explore popup does not print a stored rating or review count',()=>{
  const dom=new JSDOM('<!doctype html><div id="host"></div>',{url:'https://scenelink.test/explore',runScripts:'outside-only'});
  const w=dom.window;
  Object.defineProperty(w.document,'readyState',{value:'complete'});
  w.SLConnected={safeUrl(){return null;}};
  w.eval(read('sl-map-popup-premium.js'));
  w.document.body.innerHTML='<div id="slVenueWrap"><article class="sl-venue-card"><div class="sl-venue-card-info"><h2 id="slCardName"></h2><p id="slCardType"></p><p class="sl-venue-card-meta">old</p></div><div class="sl-venue-card-actions"></div></article></div>';
  w.SLMapPopupPremium.upgrade({id:'1',name:'Harbor Bar',type:'bar',neighborhood:'Seaport',rating:4.62,review_count:88});
  const meta=w.document.querySelector('.sl-venue-card-meta').innerHTML;
  assert.doesNotMatch(meta,/4\.62|4\.6/);
  assert.doesNotMatch(meta,/88/);
  assert.doesNotMatch(meta,/star/);
  w.SLMapPopupPremium.upgrade({id:'1',name:'Harbor Bar',type:'bar',rating:8.2,rating_source:'member_rankings',review_count:5});
  assert.match(w.document.querySelector('.sl-venue-card-meta').innerHTML,/8\.2/);
  w.close();
});
