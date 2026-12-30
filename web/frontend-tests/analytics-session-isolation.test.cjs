'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../frontend/js/sl-analytics.js'),'utf8');
const tick=()=>new Promise(r=>setImmediate(r));
async function fixture(){
 const dom=new JSDOM('<title>Analytics test</title>',{url:'https://example.invalid/social',runScripts:'outside-only'});
 const w=dom.window, requests=[],beacons=[];
 await new Promise(r=>w.addEventListener('load',r,{once:true}));
 w.localStorage.setItem('sl_jwt_token','fictional-a');
 w.localStorage.setItem('sl_analytics_queue','[{"event":"legacy-private"}]');
 w.fetch=(url,options)=>new Promise(resolve=>requests.push({url,options,resolve}));
 w.navigator.sendBeacon=(...args)=>beacons.push(args);
 w.eval(source);
 return{w,requests,beacons,analytics:w.SLAnalytics,close:()=>w.close(),
   switch(token){if(token)w.localStorage.setItem('sl_jwt_token',token);else w.localStorage.removeItem('sl_jwt_token');w.dispatchEvent(new w.Event('sl-auth-changed'));},
   events(i){return JSON.parse(requests[i].options.body).events;},
   names(i){return this.events(i).map(e=>e.event);}};
}
test('legacy and pending telemetry must never cross authenticated or guest accounts',async()=>{
 const f=await fixture();
 try{
  assert.equal(f.w.localStorage.getItem('sl_analytics_queue'),null);
  f.analytics.track('a-private'); const session=f.analytics.getSession().id;
  f.switch('fictional-b');f.analytics.track('b-action');f.analytics.flush();
  assert.deepEqual(f.names(0),['b-action']);
  assert.equal(f.requests[0].options.headers.Authorization,'Bearer fictional-b');
  assert.notEqual(f.events(0)[0].session_id,session);
  assert.equal(f.w.localStorage.getItem('sl_analytics_queue'),null);
  f.switch('');f.analytics.track('guest-action');f.analytics.flush();
  assert.deepEqual(f.names(1),['guest-action']);assert.equal(f.requests[1].options.headers.Authorization,undefined);
 }finally{f.close();}
});
test('an old response cannot clear a new account queue; same-session writes during flush survive',async()=>{
 const f=await fixture();
 try{
  f.analytics.track('a-action');f.analytics.flush();
  f.switch('fictional-b');f.analytics.track('b-action');f.analytics.flush();
  f.analytics.track('b-later');f.analytics.flush();
  assert.equal(f.requests.length,2);
  f.requests[0].resolve({ok:true});await tick();
  assert.deepEqual(Array.from(f.analytics.getQueue(),e=>e.event),['b-action','b-later']);
  f.requests[1].resolve({ok:true});await tick();
  assert.deepEqual(Array.from(f.analytics.getQueue(),e=>e.event),['b-later']);
  f.analytics.flush();assert.deepEqual(f.names(2),['b-later']);
 }finally{f.close();}
});
test('pagehide uses bearer-authenticated keepalive instead of anonymous beacon',async()=>{
 const f=await fixture();
 try{
  Object.defineProperty(f.w.document,'visibilityState',{value:'hidden'});
  f.analytics.track('private-action');f.w.dispatchEvent(new f.w.Event('pagehide'));
  assert.equal(f.beacons.length,0);assert.equal(f.requests[0].options.headers.Authorization,'Bearer fictional-a');
  assert.equal(f.requests[0].options.keepalive,true);
 }finally{f.close();}
});
