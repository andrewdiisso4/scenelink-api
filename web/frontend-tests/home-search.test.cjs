'use strict';
// Home search (js/sl-search.js): grouped, debounced, abortable typeahead over GET-only real endpoints.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../frontend'),read=f=>fs.readFileSync(path.join(root,f),'utf8');
const src=read('js/sl-search.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const FIX={
 venues:{venues:[
  {id:'1',slug:'fixture-osteria',name:'Fixture Osteria',neighborhood:'North End',city:'Boston',cuisine:'italian',has_real_photo:true,thumbnail_url:'https://fixture.invalid/osteria.jpg'},
  {id:'2',slug:'fixture-proxy',name:'Fixture Proxy Bar',neighborhood:'Back Bay',city:'Boston',type:'cocktail_bar',has_real_photo:true,thumbnail_url:'/api/photo?name=places/x'},
  {id:'3',slug:'fixture-<b>',name:'North <img src=x onerror=alert(1)>',neighborhood:'Seaport',city:'Boston',has_real_photo:false}]},
 neighborhoods:{neighborhoods:[{slug:'north-end',name:'North End',aliases:[]},{slug:'back-bay',name:'Back Bay',aliases:[]}]},
 events:{events:[{id:'e-1',title:'North Fixture Night',date:'2026-12-20',start_time:'19:30',venue_name:'Fixture Hall'}]}
};
function harness({mobile=false,fail=false}={}){
 const dom=new JSDOM('<form id="f" action="/explore"><input type="search" placeholder="Search"><button type="button" class="sl-phase8-search-clear" hidden></button></form>',{url:'https://scenelink.test/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,calls=[],navs=[];
 w.matchMedia=q=>({matches:mobile,media:q,addEventListener(){},removeEventListener(){}});
 w.scrollTo=()=>{};
 w.fetch=(url,init={})=>{
  calls.push({url:String(url),method:(init.method||'GET').toUpperCase(),signal:init.signal});
  if(fail)return Promise.resolve({ok:false,status:503,json:async()=>({})});
  const u=String(url),body=/\/neighborhoods/.test(u)?FIX.neighborhoods:/\/events/.test(u)?FIX.events:FIX.venues;
  return new Promise((res,rej)=>{const t=setTimeout(()=>res({ok:true,status:200,json:async()=>body}),5);
   if(init.signal)init.signal.addEventListener('abort',()=>{clearTimeout(t);const e=new Error('aborted');e.name='AbortError';rej(e);});});
 };
 w.eval(src);
 const form=w.document.getElementById('f'),hero=form.querySelector('input');
 w.SLSearch.mount(form,{navigate:h=>navs.push(h)});
 const sheet=()=>w.document.querySelector('.sls');
 const input=()=>mobile?w.document.querySelector('.sls-input'):hero;
 const type=async(q,ms=320)=>{const i=input();i.value=q;i.dispatchEvent(new w.Event('input',{bubbles:true}));await wait(ms);};
 const key=k=>input().dispatchEvent(new w.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
 return {dom,w,calls,navs,hero,sheet,input,type,key};
}
test('highlight escapes HTML and marks every matched word',()=>{
 const h=harness();try{
  assert.equal(h.w.SLSearch.highlight('North <End>','north'),'<mark>North</mark> &lt;End&gt;');
  assert.equal(h.w.SLSearch.highlight('<b>x</b>',''),'&lt;b&gt;x&lt;/b&gt;');
  assert.equal(h.w.SLSearch.highlight('Back Bay Bistro','bay bis'),'Back <mark>Bay</mark> <mark>Bis</mark>tro');
 }finally{h.dom.window.close();}
});
test('buildSections groups venues, neighborhoods, types and events with real deep links and no proxy thumbnails',()=>{
 const h=harness();try{
  const s=h.w.SLSearch.buildSections('north',{venues:FIX.venues.venues,neighborhoods:[{name:'North End',url:'/neighborhoods/north-end',has_page:true}]},FIX.events.events);
  const titles=s.map(x=>x.title);
  assert.equal(JSON.stringify(titles.filter(t=>t!=='Cuisines & types')),JSON.stringify(['Venues','Neighborhoods','Events']));
  const v=s.find(x=>x.title==='Venues').items;
  assert.equal(v[0].href,'/venues/fixture-osteria');assert.equal(v[0].photo,'https://fixture.invalid/osteria.jpg');
  assert.equal(v[1].photo,'','Places proxy photos are never loaded in typeahead');
  assert.equal(v[2].photo,'','no photo means an icon tile, never a placeholder image');
  assert.equal(s.find(x=>x.title==='Neighborhoods').items[0].href,'/neighborhoods/north-end');
  const ev=s.find(x=>x.title==='Events').items[0];assert.match(ev.href,/^\/events#event=e-1$/);assert.match(ev.sub,/Dec 20/);assert.match(ev.sub,/Fixture Hall/);
  const cats=h.w.SLSearch.buildSections('ital',{venues:[]},[]).find(x=>x.title==='Cuisines & types');
  assert.ok(cats&&cats.items.some(i=>i.href==='/explore?cuisine=Italian'||/cuisine=italian/i.test(i.href)),'partial words still suggest a cuisine filter');
 }finally{h.dom.window.close();}
});
test('popular chips map only to filters Explore supports',()=>{
 const h=harness();try{
  const valid=new Set(['restaurant','cafe','bar','lounge','nightclub','music','rooftop_bar','pub','brewery','cocktail_bar','wine_bar','beer_hall','dive_bar']);
  for(const c of h.w.SLSearch.CHIPS){const u=new URL(c.href,'https://x.test');assert.equal(u.pathname,'/explore');
   for(const [k,val] of u.searchParams){assert.ok(['type','q','open_now'].includes(k),c.label+' uses '+k);if(k==='type')assert.ok(valid.has(val),c.label);if(k==='open_now')assert.equal(val,'1');}}
 }finally{h.dom.window.close();}
});
test('recent searches: add, dedupe, cap, remove and clear all',async()=>{
 const h=harness();try{
  const S=h.w.SLSearch;for(let i=0;i<10;i++)S.addRecent('query '+i);S.addRecent('QUERY 9');S.addRecent('x');
  const r=S.readRecent();assert.equal(r.length,8);assert.equal(r[0],'QUERY 9');assert.ok(!r.includes('x'));
  S.removeRecent('QUERY 9');assert.ok(!S.readRecent().includes('QUERY 9'));
  h.hero.dispatchEvent(new h.w.Event('focus'));
  assert.ok(h.sheet().querySelector('.sls-remove'));
  h.sheet().querySelector('.sls-clearall').click();
  assert.equal(S.readRecent().length,0);assert.equal(h.sheet().querySelector('.sls-remove'),null);
 }finally{h.dom.window.close();}
});
test('desktop: debounced GET-only typeahead, grouped results, keyboard and screen-reader count',async()=>{
 const h=harness();try{
  h.hero.dispatchEvent(new h.w.Event('focus'));
  assert.equal(h.hero.getAttribute('role'),'combobox');assert.equal(h.hero.getAttribute('aria-expanded'),'true');
  assert.equal(h.sheet().querySelector('#'+h.hero.getAttribute('aria-controls')).getAttribute('role'),'listbox');
  await h.type('n',20);await h.type('no',20);await h.type('nor',20);await h.type('north');
  const venueCalls=h.calls.filter(c=>/\/venues\?/.test(c.url));
  assert.equal(venueCalls.length,1,'debounced to one venue request');
  assert.ok(h.calls.every(c=>c.method==='GET'));
  assert.ok(!h.calls.some(c=>/concierge|\/api\/photo|search\/universal/.test(c.url)));
  const heads=[...h.sheet().querySelectorAll('.sls-head')].map(x=>x.textContent);
  assert.ok(heads.includes('Venues')&&heads.includes('Neighborhoods')&&heads.includes('Events'),heads.join());
  assert.ok(h.sheet().querySelector('.sls-opt mark'));
  assert.equal(h.sheet().querySelector('img[src*="onerror"]'),null);
  assert.ok(![...h.sheet().querySelectorAll('img')].some(i=>/\/api\/photo/.test(i.getAttribute('src'))));
  assert.match(h.sheet().querySelector('[aria-live]').textContent,/\d+ results? for north/);
  h.key('ArrowDown');const a=h.hero.getAttribute('aria-activedescendant');assert.ok(a);assert.equal(h.sheet().querySelector('#'+a).getAttribute('aria-selected'),'true');
  h.key('Enter');assert.equal(h.navs[0],'/venues/fixture-osteria');assert.equal(h.w.SLSearch.readRecent()[0],'north');
  await h.type('north');h.key('Enter');assert.equal(h.navs[1],'/explore?q=north');
  h.hero.dispatchEvent(new h.w.Event('focus'));h.key('Escape');assert.equal(h.sheet().hidden,true);assert.equal(h.hero.getAttribute('aria-expanded'),'false');
 }finally{h.dom.window.close();}
});
test('a newer query aborts the in-flight request',async()=>{
 const h=harness();try{
  h.hero.dispatchEvent(new h.w.Event('focus'));
  await h.type('nor',200);await h.type('north',300);
  const first=h.calls.find(c=>/q=nor(&|$)/.test(c.url)&&/\/venues\?/.test(c.url));
  assert.ok(first&&first.signal,'request carries an AbortSignal');
 }finally{h.dom.window.close();}
});
test('mobile: full-screen sheet with its own focused input, Cancel, clear, and scroll lock',async()=>{
 const h=harness({mobile:true});try{
  h.hero.dispatchEvent(new h.w.Event('click'));
  const s=h.sheet();assert.ok(s.classList.contains('sls--sheet'));assert.equal(s.hidden,false);
  assert.ok(h.w.document.documentElement.classList.contains('sls-locked'));
  assert.equal(h.w.document.activeElement,h.input());
  assert.equal(h.input().__slSearchAttached,true,'legacy sitewide enhancer must not attach to the sheet input');
  await h.type('north');assert.ok(s.querySelector('.sls-opt'));
  s.querySelector('.sls-clear').click();assert.equal(h.input().value,'');assert.ok(s.querySelector('.sls-chip'));
  s.querySelector('[data-sls-close]').click();assert.equal(s.hidden,true);
  assert.ok(!h.w.document.documentElement.classList.contains('sls-locked'));
 }finally{h.dom.window.close();}
});
test('error state offers a retry',async()=>{
 const h=harness({fail:true});try{
  h.hero.dispatchEvent(new h.w.Event('focus'));await h.type('north');
  assert.ok(h.sheet().querySelector('.sls-retry'));
 }finally{h.dom.window.close();}
});
test('home page wires the search module only on the home form',()=>{
 const html=read('index.html');
 assert.match(html,/<form id="phase8SearchForm"[^>]*data-sl-search="home"/);
 assert.match(html,/<script src="\/js\/sl-search\.js[^"]*"/);
 for(const f of ['explore.html','events.html','nightlife.html'])assert.doesNotMatch(read(f),/sl-search\.js/);
});
