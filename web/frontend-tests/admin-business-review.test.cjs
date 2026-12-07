'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const root=path.join(__dirname,'../frontend');
const html=fs.readFileSync(path.join(root,'admin.html'),'utf8');
const source=name=>fs.readFileSync(path.join(root,'js',name),'utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
const OWNER='a532045e-1a5f-4d78-950a-4daa0c801001';
const MAIN='a532045e-1a5f-4d78-950a-4daa0c802001';
const ANNEX='a532045e-1a5f-4d78-950a-4daa0c802002';
const LEGACY='a532045e-1a5f-4d78-950a-4daa0c802003';
const AUDIT='a532045e-1a5f-4d78-950a-4daa0c803001';
const admin={id:'a532045e-1a5f-4d78-950a-4daa0c801002',role:'admin',username:'fixture_admin',email:'admin@example.invalid'};
const venue=(id,name)=>({id,name,address:'1 Fixture Street',city:'Boston',photo_count:2,promo_count:1});
const locations=[venue(MAIN,'Fictional Main'),venue(ANNEX,'Fictional Annex'),venue(LEGACY,'Fictional Former Location')];
const response=(data,status=200)=>({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data),json:async()=>data});
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}

async function setup(t,{fetch:intercept,initialStatus='pending'}={}){
 const dom=new JSDOM(html,{url:'https://scenelink.test/admin.html',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
 const w=dom.window,calls=[];t.after(()=>w.close());
 let account={id:OWNER,email:'owner@example.invalid',venue_name:'Fictional claim',status:initialStatus,tier:'pro',auth_version:4,venue_id:LEGACY,created_at:'2026-01-01T00:00:00Z',assigned_count:1};
 let assignments=[{venue_id:LEGACY,is_primary:true}],history=[];
 const read=()=>({business_user:{...account},assignments:structuredClone(assignments),venues:locations.filter(v=>assignments.some(a=>a.venue_id===v.id)),history:structuredClone(history)});
 const preview=body=>({selection:body,state:{business_user:{...account},assignments:structuredClone(assignments),venues:locations,conflicts:[]},
  can_approve:true,blockers:[],added_venue_ids:body.venue_ids.filter(id=>!assignments.some(a=>a.venue_id===id)),removed_venue_ids:assignments.filter(a=>!body.venue_ids.includes(a.venue_id)).map(a=>a.venue_id),expires_at:'2099-01-01T00:00:00Z',preview_token:'fixture-signed-preview'});
 const approved=(selected={venue_ids:[MAIN,ANNEX],primary_venue_id:MAIN})=>({ok:true,business_user:{...account,status:'active',auth_version:account.auth_version+1,venue_id:selected.primary_venue_id},
  assignments:selected.venue_ids.map(venue_id=>({venue_id,is_primary:venue_id===selected.primary_venue_id})),audit:{id:AUDIT,created_at:'2026-12-01T00:00:00Z'},sessions_invalidated:true});
 const apply=result=>{account=result.business_user;if(result.assignments)assignments=result.assignments;history=[{id:AUDIT,operation:account.status==='active'?'approve':'status',actor:{reviewer_label:'Fictional reviewer'},reason:'PRIVATE_REVIEW_NOTES',evidence:[],created_at:'2026-12-01T00:00:00Z'}];return result;};
 w.localStorage.setItem('sl_jwt_token','admin-token');w.localStorage.setItem('sl_user_cache',JSON.stringify({user:admin}));
 w.fetch=async(url,init={})=>{
  const u=new URL(url,w.location.origin),call={path:u.pathname,query:Object.fromEntries(u.searchParams),method:init.method||'GET',headers:init.headers||{},body:init.body?JSON.parse(init.body):null};calls.push(call);
  if(intercept){const handled=await intercept(call,{read,preview,approved,apply});if(handled!==undefined)return handled;}
  if(call.path==='/api/auth/me')return response({user:admin});
  if(call.path==='/api/auth/logout')return response({ok:true,revoked:true});
  if(call.path==='/api/admin/venues/summary')return response({total:3,active:3});
  if(call.path==='/api/admin/stats')return response({users:{total:1},venues:{total:3,active:3}});
  if(call.path==='/api/admin/business')return response({business_users:[account],total:1});
  if(call.path==='/api/business/venues/search')return response({venues:[{...locations[0],claimed:false}]});
  if(call.path.endsWith('/ownership'))return response(read());
  if(call.path.endsWith('/ownership/preview'))return response(preview(call.body));
  throw new Error('Unexpected fixture request '+call.method+' '+call.path);
 };
 w.eval(source('sl-auth-core.js'));w.eval(source('sl-admin-portal.js'));await tick();
 const $=selector=>w.document.querySelector(selector),click=selector=>$(selector).click();
 const writes=()=>calls.filter(c=>c.method==='PATCH'||c.path.endsWith('/ownership/approve'));
 async function open(){click('[data-section="business"]');await tick();click('[data-business-review]');await tick();}
 function ids(values=[MAIN,ANNEX]){$('#businessReviewIDs').value=values.join('\n');$('#businessReviewIDs').dispatchEvent(new w.Event('input',{bubbles:true}));}
 async function prepare(){ids();click('#businessReviewPreviewBtn');await tick();}
 function evidence(){
  $('#businessReviewReviewer').value='Fictional reviewer';$('#businessReviewReason').value='PRIVATE_DECISION_NOTES';
  for(const group of w.document.querySelectorAll('[data-business-evidence]'))for(const [key,value] of Object.entries({method:'official_contact',reference:'PRIVATE_CASE_REFERENCE',notes:'PRIVATE_EVIDENCE_NOTES',verified_at:'2026-12-01T00:00:00Z'}))group.querySelector('[data-proof="'+key+'"]').value=value;
  $('#businessReviewConfirm').checked=true;$('#businessReviewConfirm').dispatchEvent(new w.Event('change',{bubbles:true}));
 }
 return{w,$,click,calls,writes,open,ids,prepare,evidence,approved,read};
}

test('review needs a preview, evidence and confirmation; positive receipt reloads exact assignments and history',async t=>{
 const pending=deferred();let receipt;
 const h=await setup(t,{fetch:(c,api)=>{if(c.path.endsWith('/ownership/approve')){receipt=api.approved();return pending.promise.then(()=>response(api.apply(receipt)));}}});
 await h.open();assert.equal(h.writes().length,0);assert.match(h.$('#businessReviewCurrent').textContent,/Former Location/);
 h.$('#businessReviewSearch').value='Fictional Main';h.click('#businessReviewSearchBtn');await tick();h.click('#businessReviewSearchResults button');
 assert(h.$('#businessReviewIDs').value.includes(MAIN));assert.equal(h.writes().length,0);
 await h.prepare();assert.match(h.$('#businessReviewPreview').textContent,/Fictional Main/);assert.match(h.$('#businessReviewPreview').textContent,/2 existing photos/);assert(h.$('#businessReviewPreview').textContent.includes(LEGACY));
 h.$('#businessReviewReviewer').value='Fictional reviewer';h.$('#businessReviewReason').value='Reason';h.$('#businessReviewConfirm').checked=true;h.$('#businessReviewConfirm').dispatchEvent(new h.w.Event('change'));
 h.click('#businessReviewApprove');await tick();assert.equal(h.writes().length,0);assert.match(h.$('#businessReviewError').textContent,/evidence for every/);
 h.evidence();h.click('#businessReviewApprove');h.click('#businessReviewApprove');await tick();assert.equal(h.writes().length,1);
 assert.equal(h.$('#businessReviewClose').disabled,true);assert.equal(h.$('#businessReviewIDs').disabled,true);
 const sent=h.writes()[0].body;assert.equal(sent.preview_token,'fixture-signed-preview');assert.equal(sent.ownership_confirmed,true);assert.equal(sent.replace_assignments,true);assert.deepEqual(sent.evidence.map(e=>e.venue_id),[MAIN,ANNEX]);
 pending.resolve();await tick();assert.match(h.$('#toastStack .success').textContent,/Reviewed assignments approved/);assert.match(h.$('#businessReviewHistory').textContent,/PRIVATE_REVIEW_NOTES/);
 assert.equal(h.$('#businessReviewIDs').value,[MAIN,ANNEX].join('\n'));assert.equal(h.$('#businessReviewEvidence').textContent,'');assert.equal(h.$('#businessReviewApprove').disabled,true);
});

test('editing selected IDs while a preview is in flight discards the old result',async t=>{
 const pending=deferred();let old;
 const h=await setup(t,{fetch:(c,api)=>{if(c.path.endsWith('/ownership/preview')){old=api.preview(c.body);return pending.promise;}}});
 await h.open();h.ids();h.click('#businessReviewPreviewBtn');await tick();h.ids([ANNEX]);pending.resolve(response(old));await tick();
 assert.equal(h.$('#businessReviewPreview').textContent,'');assert.equal(h.$('#businessReviewEvidence').textContent,'');assert.equal(h.$('#businessReviewApprove').disabled,true);assert.equal(h.$('#businessReviewPreviewBtn').disabled,false);assert.equal(h.writes().length,0);
});

test('a conflict remains visible and never exposes an enabled approval',async t=>{
 const h=await setup(t,{fetch:(c,api)=>{if(c.path.endsWith('/ownership/preview'))return response({...api.preview(c.body),can_approve:false,preview_token:null,blockers:['Location already assigned'],state:{...api.preview(c.body).state,conflicts:[{venue_id:MAIN,email:'other@example.invalid',status:'disabled'}]}});}});
 await h.open();await h.prepare();assert.match(h.$('#businessReviewPreview').textContent,/Location already assigned/);assert.match(h.$('#businessReviewPreview').textContent,/other@example.invalid/);
 assert.equal(h.$('#businessReviewEvidence').textContent,'');h.evidence();h.click('#businessReviewApprove');assert.equal(h.$('#businessReviewApprove').disabled,true);assert.equal(h.writes().length,0);
});

for(const [label,change] of [
 ['empty response',()=>({})],['false success',r=>({...r,ok:false})],['wrong account',r=>({...r,business_user:{...r.business_user,id:LEGACY}})],
 ['missing audit',r=>({...r,audit:null})],['no session invalidation',r=>({...r,sessions_invalidated:false})],
 ['unchanged version',r=>({...r,business_user:{...r.business_user,auth_version:r.business_user.auth_version-1}})],
 ['wrong primary',r=>({...r,business_user:{...r.business_user,venue_id:ANNEX}})],['missing assignment',r=>({...r,assignments:r.assignments.slice(0,1)})],
 ['duplicate assignment',r=>({...r,assignments:[r.assignments[0],r.assignments[0]]})]
])test('approval refuses an unconfirmed receipt: '+label,async t=>{
 const h=await setup(t,{fetch:(c,api)=>{if(c.path.endsWith('/ownership/approve'))return response(change(api.approved()));}});
 await h.open();await h.prepare();h.evidence();h.click('#businessReviewApprove');await tick();
 assert.equal(h.writes().length,1);assert.equal(h.$('#toastStack .success'),null);assert(h.$('#businessReviewError').textContent);
 assert.equal(h.$('#businessReviewApprove').disabled,true);assert.equal(h.$('#businessReviewConfirm').checked,false);assert.equal(h.$('#businessReviewClose').disabled,false);
});

for(const status of [409,503,'network'])test('failed approval '+status+' keeps evidence but requires a new preview before any retry',async t=>{
 const h=await setup(t,{fetch:c=>{if(!c.path.endsWith('/ownership/approve'))return;if(status==='network')throw new Error('Connection lost; saved outcome is unknown.');return response({error:'The ownership preview could not be saved. Review again.'},status);}});
 await h.open();await h.prepare();h.evidence();h.click('#businessReviewApprove');await tick();
 assert.equal(h.$('#toastStack .success'),null);assert(h.$('#businessReviewError').textContent);assert.equal(h.$('[data-proof="notes"]').value,'PRIVATE_EVIDENCE_NOTES');
 h.click('#businessReviewApprove');assert.equal(h.writes().length,1);assert.equal(h.$('#businessReviewPreviewBtn').disabled,false);
});

test('logout clears private review data and a late ownership read cannot return it',async t=>{
 const pending=deferred();let late;
 const h=await setup(t,{fetch:(c,api)=>{if(c.path.endsWith('/ownership')){late={...api.read(),history:[{id:AUDIT,actor:{reviewer_label:'PRIVATE_REVIEWER'},reason:'PRIVATE_LATE_REASON',evidence:[]}]};return pending.promise;}}});
 await h.open();h.click('#sbLogout');await tick();pending.resolve(response(late));await tick();
 assert.equal(h.$('#businessReviewPanel').hidden,true);assert.equal(h.$('#businessReviewHistory').textContent,'');assert.equal(h.$('#businessReviewAccount').textContent,'');assert.equal(h.$('#sl-admin-app').style.display,'none');assert.doesNotMatch(h.$('#businessReviewPanel').textContent,/PRIVATE_LATE_REASON|PRIVATE_REVIEWER/);
});

test('a prior-session approval cannot unlock or announce success over a new pending review',async t=>{
 const saves=[];
 const h=await setup(t,{fetch:(c,api)=>{if(c.path.endsWith('/ownership/approve')){const pending=deferred();saves.push({...pending,receipt:api.approved()});return pending.promise;}}});
 await h.open();await h.prepare();h.evidence();h.click('#businessReviewApprove');await tick();
 h.w.localStorage.setItem('sl_jwt_token','new-admin-token');h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:'sl_jwt_token',oldValue:'admin-token',newValue:'new-admin-token'}));await tick();
 assert.equal(h.$('#businessReviewPanel').hidden,true);assert.equal(h.$('#businessReviewReason').value,'');assert.equal(h.$('#businessReviewEvidence').textContent,'');
 await h.open();await h.prepare();h.evidence();h.click('#businessReviewApprove');await tick();assert.equal(saves.length,2);
 saves[0].resolve(response(saves[0].receipt));await tick();assert.equal(h.$('#businessReviewClose').disabled,true);assert.equal(h.$('#businessReviewApprove').disabled,true);assert.equal(h.$('#toastStack .success'),null);
 saves[1].resolve(response(saves[1].receipt));await tick();assert.match(h.$('#toastStack .success').textContent,/Reviewed assignments approved/);
});

test('disable uses the reviewed account version and requires confirmed revocation before success',async t=>{
 const h=await setup(t,{initialStatus:'active',fetch:(c,api)=>{if(c.method==='PATCH')return response(api.apply({ok:true,business_user:{...api.read().business_user,status:'disabled',auth_version:5},audit:{id:AUDIT},changed:true,sessions_invalidated:true}));}});
 await h.open();h.$('#businessReviewReviewer').value='Fictional reviewer';h.$('#businessReviewReason').value='Access withdrawn after review';h.click('#businessReviewDisable');await tick();
 assert.deepEqual(h.writes()[0].body,{status:'disabled',expected_auth_version:4,reviewer_label:'Fictional reviewer',reason:'Access withdrawn after review'});
 assert.match(h.$('#toastStack .success').textContent,/disabled.*invalidated/);assert.equal(h.$('#businessReviewDisable').disabled,true);
});

test('disable cannot announce success without a matching changed-version audit receipt',async t=>{
 const h=await setup(t,{initialStatus:'active',fetch:c=>c.method==='PATCH'?response({ok:true,business_user:{id:OWNER,status:'disabled',auth_version:4},changed:true,sessions_invalidated:false}):undefined});
 await h.open();h.$('#businessReviewReviewer').value='Fictional reviewer';h.$('#businessReviewReason').value='Access withdrawal';h.click('#businessReviewDisable');await tick();
 assert.equal(h.$('#toastStack .success'),null);assert.match(h.$('#businessReviewError').textContent,/could not be confirmed/);assert.equal(h.$('#businessReviewClose').disabled,false);
});
