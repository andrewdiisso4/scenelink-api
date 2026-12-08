'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const read=p=>fs.readFileSync(path.resolve(__dirname,'../frontend',p),'utf8');
const tick=()=>new Promise(r=>setTimeout(r,50));
const button=w=>w.document.getElementById('slExploreAskConcierge');
function open(t,search='',result={venues:[],total:0}){
  const virtualConsole=new VirtualConsole();
  const dom=new JSDOM(read('explore.html'),{url:'https://scenelink.test/explore'+search,runScripts:'outside-only',virtualConsole}),w=dom.window;
  const observers=[], Observer=w.MutationObserver;
  w.MutationObserver=class extends Observer { constructor(fn){super(fn);observers.push(this);} };
  t.after(()=>{observers.forEach(o=>o.disconnect());w.close();});
  const calls=[],drafts=[];
  w.fetch=async url=>{calls.push(String(url));return result instanceof Error ? {ok:false,status:503,json:async()=>({})} : {ok:true,status:200,json:async()=>result};};
  w.addEventListener('sl-concierge-draft',e=>drafts.push(e.detail.prompt));
  for(const script of ['sl-connected-api','sl-discovery-map','sl-discovery-filters','explore-premium']) w.eval(read('js/'+script+'.js'));
  return {w,calls,drafts};
}
test('Explore no-match URL and typed search open only the current unsent draft',async t=>{
  const original='Quiet Jazz & Cocktails',current='Dinner Near The Common';
  const {w,calls,drafts}=open(t,'?q='+encodeURIComponent(original));await tick();
  const first=button(w);
  assert.ok(first?.closest('.sl-map-toolbar'),'draft visible on default map toolbar');
  assert.deepEqual(drafts,[]);
  first.click();assert.deepEqual(drafts,[original]);
  const input=w.document.getElementById('slSearchInput');
  input.value=current; input.dispatchEvent(new w.Event('input'));
  assert.equal(button(w),null);
  first.click();assert.deepEqual(drafts,[original]);
  w.document.getElementById('slSearchBtn').click();await tick();
  assert.ok(button(w));button(w).click();assert.deepEqual(drafts,[original,current]);
  assert.equal(calls.filter(x=>x.includes('concierge')).length,0);
});
for(const [name,search,result] of [
 ['filter without text','?type=restaurant',undefined],
 ['service outage','?q=concert',new Error('fixture outage')],
 ['matched result','?q=place',{venues:[{id:'test',name:'Place'}],total:1}],
])test('Explore does not offer an Ask draft after '+name,async t=>{
  const {w,drafts}=open(t,search,result);await tick();
  assert.equal(button(w),null);assert.deepEqual(drafts,[]);
});
