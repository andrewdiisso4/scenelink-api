'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const script=fs.readFileSync(require.resolve('../frontend/js/sl-connected-plans.js'),'utf8');
const id='ab123456-7777-4888-8abc-012345678901',memberId=id.replace(/1$/,'2'),rid=id.replace(/1$/,'3'),vid=id.replace(/1$/,'4');
const endpoint='/rooms/from-itinerary/'+id, confirmation='e'.repeat(64);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tick=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
const fixture={state:'preview',name:'Dinner <with friends>',event_date:null,date_omitted:true,options:[{id:vid,name:'Harbor <Room>'}],unavailable_count:1,over_limit_count:2,confirmation};
async function setup(t,{support=true,intercept}={}){
 const {window:w}=new JSDOM('<main id="slConnectedPlans"></main>',{url:'https://scenelink.test/plan-with-friends',runScripts:'outside-only'});t.after(()=>w.close());
 let session='A',created=false;
 const calls=[],room={id:rid,name:'Dinner with friends',description:'',is_owner:true,revision:1,event_date:null,state:'planning',owner_name:'Owner fixture',members:[],options:[]};
 w.SLConnected={token:()=>session,esc,request:async(path,opts={})=>{
   const call={session,path,method:opts.method||'GET',body:opts.body};calls.push(call);
   const custom=intercept?.(call);if(custom!==undefined)return await custom;
   if(path.startsWith('/rooms?'))return {rooms:created?[room]:[]};
   if(path.startsWith('/friends?'))return {friends:[]};
   if(path==='/rooms/invitations')return {invitations:[]};
   if(path==='/friends/pending')return {incoming:[],outgoing:[]};
   if(path==='/plans')return {itinerary_copy_supported:support,plans:[{id,name:'Original itinerary',is_owner:session==='A',stops:[]},{id:memberId,name:'Former shared itinerary',is_owner:false,stops:[]}]};
   if(path===endpoint&&call.method==='GET')return fixture;
   if(path===endpoint&&call.method==='POST'){created=true;return {room_id:rid,replayed:false};}
   if(path==='/rooms/'+rid)return {room};
   throw Error('Unexpected '+path);
 }};
 w.eval(script);await tick();
 const act=name=>w.document.querySelector('[data-act="'+name+'"]');
 const click=async name=>{assert(act(name),name);act(name).click();await tick();};
 await click('legacy');
 return {w,act,click,calls,switchAccount:async next=>{session=next;w.dispatchEvent(new w.CustomEvent('sl-auth-changed'));await tick();}};
}
test('only the owner sees copy; preview is read-only, confirmation opens the persisted canonical room',async t=>{
 const h=await setup(t);
 assert.equal(h.w.document.querySelectorAll('[data-act="preview-copy"]').length,1);
 assert(!h.calls.some(c=>c.path===endpoint));
 await h.click('preview-copy');
 const target=h.w.document.querySelector('[data-itinerary-preview]');
 assert.match(target.textContent,/Harbor <Room>/);assert.match(target.textContent,/unavailable venue/);
 assert.match(target.textContent,/A group plan supports up to 30 options/);
 assert.match(target.textContent,/No one is invited and nothing is booked/);
 assert.match(target.textContent,/original date will not be copied/);
 assert.equal(h.w.document.activeElement,h.act('confirm-copy'));
 assert.deepEqual(h.calls.filter(c=>c.path===endpoint).map(c=>c.method),['GET']);
 h.act('confirm-copy').click();h.act('confirm-copy').click();await tick();
 assert.deepEqual(h.calls.filter(c=>c.method==='POST').map(c=>[c.path,c.body.confirmation]),[[endpoint,confirmation]]);
 assert.equal(h.w.document.querySelector('#slRoomDetail h2').textContent,'Dinner with friends');
 assert.match(h.w.document.querySelector('#slPlanStatus').textContent,/No invitations or bookings/);
});
test('older backend, blocked copy and stale confirmation fail closed',async t=>{
 const older=await setup(t,{support:false});assert(!older.act('preview-copy'));
 const blocked=await setup(t,{intercept:c=>c.path===endpoint?{state:'unavailable'}:undefined});
 await blocked.click('preview-copy');assert(!blocked.act('confirm-copy'));assert(!blocked.act('open-copied-room'));
 const stale=await setup(t,{intercept:c=>c.path===endpoint&&c.method==='POST'?Promise.reject(Object.assign(new Error('Venues changed.'),{status:409})):undefined});
 await stale.click('preview-copy');await stale.click('confirm-copy');
 assert.match(stale.w.document.querySelector('[data-itinerary-preview]').textContent,/Venues changed.*review again/);
 assert(!stale.act('confirm-copy'));assert.equal(stale.w.document.activeElement,stale.act('preview-copy'));
 await stale.click('preview-copy');assert(stale.act('confirm-copy'));
});
test('opening an existing copy never posts again',async t=>{
 const h=await setup(t,{intercept:c=>c.path===endpoint?{state:'exists',room_id:rid}:undefined});
 await h.click('preview-copy');assert(!h.act('confirm-copy'));await h.click('open-copied-room');
 assert(!h.calls.some(c=>c.method==='POST'));assert.match(h.w.document.querySelector('#slRoomDetail').textContent,/Dinner with friends/);
});
test('old account preview and successful copy responses do not leak across a switch',async t=>{
 for(const method of ['GET','POST']){
   let resolve;const pending=new Promise(r=>{resolve=r;});
   const h=await setup(t,{intercept:c=>c.path===endpoint&&c.method===method?pending:undefined});
   h.act('preview-copy').click();await tick();
   if(method==='POST'){h.act('confirm-copy').click();await tick();}
   await h.switchAccount('B');
   resolve(method==='GET'?{...fixture,name:'PRIVATE OLD ACCOUNT'}:{room_id:rid,replayed:false});await tick();
   assert.doesNotMatch(h.w.document.body.textContent,/PRIVATE OLD ACCOUNT|private group plan created|Dinner with friends/i);
   assert(!h.calls.some(c=>c.session==='B'&&c.path==='/rooms/'+rid));
 }
});
