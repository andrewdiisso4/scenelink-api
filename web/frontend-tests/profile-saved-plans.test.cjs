'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const profile=fs.readFileSync(path.resolve(__dirname,'../frontend/js/sl-social-profile.js'),'utf8');
const rooms=fs.readFileSync(path.resolve(__dirname,'../frontend/js/sl-connected-plans.js'),'utf8');
const authCore=fs.readFileSync(path.resolve(__dirname,'../frontend/js/sl-auth-core.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const settle=async()=>{for(let i=0;i<3;i++)await tick();};
const defer=()=>{let resolve;return{promise:new Promise(r=>{resolve=r}),resolve};};
const id='ab123456-7777-4888-8abc-012345678901',user='ab123456-7777-4888-8abc-012345678902';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const myRoom={id,name:'Dinner <with friends>',event_date:'2026-12-04',state:'confirmed',owner_name:'Fictional owner',members:[],options:[]};
const sample={name:'Drinks <and dinner>',updated_at:'2026-11-28T01:15:05Z',date:'2026-12-04',stops:[{venue_name:'Harbor <Room>'},{venue_name:'Old Stop',venue_available:false}],legacy_venues:[{name:'Bonus Stop'}]};
async function app(t,{url='/profile',session='A',intercept}={}){
  const dom=new JSDOM('<main id="slSocialProfile"></main>',{url:'https://scenelink.test'+url,runScripts:'outside-only'}),w=dom.window;t.after(()=>w.close());
  const calls=[];
  const request=async(path,opts={})=>{
    const call={path,session,method:opts.method||'GET'};calls.push(call);
    const value=intercept?.(call);if(value!==undefined)return await value;
    if(path==='/users/me')return{user:{id:user,display_name:session==='A'?'Test member A':'Test member B',username:'qa_member_a'}};
    if(path==='/users/me/achievements')return{source:'persisted_scenelink_activity',badges:[]};
    if(path==='/users/another')return{user:{id,display_name:'Another Person',username:'another'},can_view:true,is_me:false};
    if(path==='/rooms?limit=5&offset=0')return{rooms:[myRoom]};
    if(path==='/plans')return{plans:[sample]};
    throw new Error('Unexpected path '+path);
  };
  w.SLConnected={token:()=>session,esc,request,safeUrl:()=>''};w.eval(profile);await settle();
  return{w,calls,query:selector=>w.document.querySelector(selector),switchUser:async token=>{session=token;w.dispatchEvent(new w.CustomEvent('sl-auth-changed'));await settle();}};
}
test('show saved plans from own profile, reopen a real-route group plan and read ordered personal stops',async t=>{
  const h=await app(t);
  const button=h.query('#slspShowPlans'),target=h.query('#slspSavedPlans');
  assert(button);assert(target.hidden);
  assert(!h.calls.some(c=>c.path==='/plans'||c.path.startsWith('/rooms')));
  assert.equal(h.query('a[href="/my-lists#want-to-try"]').textContent,'Favorites');
  button.click();await settle();
  assert.equal(button.getAttribute('aria-expanded'),'true');assert(!target.hidden);
  const link=target.querySelector('a[href^="/plan-with-friends?"]');
  assert.equal(link.textContent,'Dinner <with friends>');
  assert.equal(link.pathname,'/plan-with-friends');
  assert.equal(new URL(link.href).searchParams.get('room_id'),id);
  assert.match(target.textContent,/Venue selected · not booked/);
  const itinerary=target.querySelector('details');assert(!itinerary.open);
  itinerary.querySelector('summary').click();assert(itinerary.open);
  assert.deepEqual([...itinerary.querySelectorAll('ol li')].map(li=>li.textContent),['Harbor <Room>','Old Stop · Currently unavailable']);
  assert.equal(itinerary.querySelector('ul li').textContent,'Bonus Stop');
  assert.match(itinerary.textContent,/not a reservation/);
  assert.deepEqual(h.calls.slice(-2).map(c=>[c.method,c.path]),[['GET','/rooms?limit=5&offset=0'],['GET','/plans']]);
  assert.equal(h.w.localStorage.length,0);assert.equal(h.w.sessionStorage.length,0);

  const reopened=new JSDOM('<main id="slConnectedPlans"></main>',{url:link.href,runScripts:'outside-only'}),w=reopened.window;t.after(()=>w.close());
  const detailCalls=[],reveals=[];
  w.HTMLElement.prototype.scrollIntoView=function(options){reveals.push({element:this,options:JSON.parse(JSON.stringify(options))});};
  w.SLConnected={token:()=> 'A',esc,request:async p=>{detailCalls.push(p);if(p==='/rooms/'+id)return{room:myRoom};if(p.startsWith('/rooms?'))return{rooms:[myRoom]};if(p.startsWith('/friends?'))return{friends:[]};if(p==='/rooms/invitations')return{invitations:[]};if(p==='/friends/pending')return{incoming:[],outgoing:[]};throw new Error('Unexpected '+p);}};
  w.eval(rooms);await settle();
  assert(detailCalls.includes('/rooms/'+id));
  assert.equal(w.document.querySelector('#slRoomDetail h2')?.textContent,'Dinner <with friends>');
  const detail=w.document.getElementById('slRoomDetail');
  assert.equal(w.document.activeElement,detail);
  assert.equal(detail.getAttribute('tabindex'),'-1');
  assert.deepEqual(reveals,[{element:detail,options:{behavior:'instant',block:'start'}}]);
  detail.querySelector('[data-act="refresh-room"]').click();await settle();
  assert.equal(reveals.length,1,'Refreshing a loaded room must not repeat the navigation reveal');
});
test('signed-out and other-member profiles cannot reveal private controls or fetch plans',async t=>{
  for(const scenario of [{session:''},{url:'/profile?user=another'}]){
    const h=await app(t,scenario);
    assert(!h.query('#slspShowPlans'));
    assert(!h.query('#slspSavedPlans'));
    assert(!h.calls.some(c=>c.path==='/plans'||c.path.startsWith('/rooms')));
  }
});
test('plan previews are isolated across account switches and delayed responses are ignored',async t=>{
  const d=defer();
  const h=await app(t,{intercept:c=>c.path==='/plans'?(c.session==='A'?d.promise:{plans:[]}):c.path.startsWith('/rooms')?{rooms:[]}:undefined});
  h.query('#slspShowPlans').click();const old=h.query('#slspSavedPlans');
  await h.switchUser('B');
  assert(!old.isConnected);
  h.query('#slspShowPlans').click();await settle();
  d.resolve({plans:[{name:'OLD_PRIVATE_PLAN',stops:[]}]});await settle();
  assert.match(h.query('#slspSavedPlans').textContent,/No saved itineraries yet/);
  assert.doesNotMatch(h.w.document.body.textContent,/OLD_PRIVATE_PLAN/);
});
test('a partial failure leaves the usable section available and refresh can recover',async t=>{
  let failed=true;
  const h=await app(t,{intercept:c=>c.path==='/plans'&&failed?Promise.reject(new Error('Internal error')):undefined});
  h.query('#slspShowPlans').click();await settle();
  assert(h.query('#slspSavedPlans a[href^="/plan-with-friends?"]'));
  assert.match(h.query('#slspSavedPlans').textContent,/Saved itineraries could not be loaded/);
  assert.equal(h.query('#slspShowPlans').textContent,'Refresh saved plans');
  failed=false;h.query('#slspShowPlans').click();await settle();
  assert.match(h.query('#slspSavedPlans details').textContent,/Drinks <and dinner>/);
  assert.equal(h.query('#slspPlansStatus').textContent,'Saved plans loaded.');
});

async function linkedRoom(t,{session='A',query=id,intercept,beforeStart}={}){
  const dom=new JSDOM('<main id="slConnectedPlans"></main>',{url:'https://scenelink.test/plan-with-friends?room_id='+query,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;t.after(()=>w.close());
  const calls=[],reveals=[];
  w.HTMLElement.prototype.scrollIntoView=function(options){reveals.push({element:this,options:JSON.parse(JSON.stringify(options))});};
  w.SLConnected={token:()=>session,esc,once:(_key,action)=>action(),request:async(path,opts={})=>{
    const call={path,session,method:opts.method||'GET'};calls.push(call);
    const result=intercept?.(call);if(result!==undefined)return await result;
    if(path==='/rooms/'+id)return{room:myRoom};
    if(path.startsWith('/rooms?'))return{rooms:[myRoom]};
    if(path.startsWith('/friends?'))return{friends:[]};
    if(path==='/rooms/invitations')return{invitations:[]};
    if(path==='/friends/pending')return{incoming:[],outgoing:[]};
    throw Object.assign(new Error('Plan unavailable'),{status:404});
  }};
  if(beforeStart)beforeStart(w);
  w.eval(rooms);await settle();
  return{w,calls,reveals,query:selector=>w.document.querySelector(selector),switchUser:async token=>{session=token;w.dispatchEvent(new w.CustomEvent('sl-auth-changed'));await settle();}};
}

test('linked pending invitations and unavailable rooms reveal their current result once',async t=>{
  for(const invitation of [true,false]){
    const h=await linkedRoom(t,{intercept:call=>{
      if(invitation&&call.path==='/rooms/invitations')return{invitations:[{id,name:'A private invitation',owner_name:'Fixture owner'}]};
      if(!invitation&&call.path==='/rooms/'+id)return Promise.reject(Object.assign(new Error('Plan unavailable'),{status:404}));
    }});
    assert.equal(h.query('#slRoomDetail h2').textContent,invitation?'Private plan invitation':'Plan unavailable');
    assert.equal(h.w.document.activeElement,h.query('#slRoomDetail'));
    assert.equal(h.reveals.length,1);
    assert.deepEqual(h.reveals[0].options,{behavior:'instant',block:'start'});
    if(invitation)assert(!h.calls.some(call=>call.path==='/rooms/'+id),'Opening an invitation does not join or fetch member-only detail');
    h.w.document.dispatchEvent(new h.w.Event('visibilitychange'));await settle();
    assert.equal(h.reveals.length,1,'A subsequent visibility refresh must not reveal again');
  }
});

test('a deep link preserves an existing editable focus and does not postpone a focus jump until refresh',async t=>{
  const pending=defer();let first=true;
  const h=await linkedRoom(t,{intercept:call=>call.path==='/rooms/'+id&&first?(first=false,pending.promise):undefined});
  const input=h.query('#slRoomName');input.focus();input.value='Typing a different plan';
  pending.resolve({room:myRoom});await settle();
  assert.equal(h.w.document.activeElement,input);assert.equal(input.value,'Typing a different plan');
  assert.equal(h.reveals.length,0);
  h.query('#slRoomDetail [data-act="refresh-room"]').click();await settle();
  assert.equal(h.w.document.activeElement,input);assert.equal(h.reveals.length,0);
});

test('a stale account response never reveals or focuses a private room in the next account',async t=>{
  const pending=defer();
  const h=await linkedRoom(t,{intercept:call=>call.path==='/rooms/'+id&&call.session==='A'?pending.promise:undefined});
  await h.switchUser('B');
  pending.resolve({room:{...myRoom,name:'OLD_ACCOUNT_ROOM'}});await settle();
  assert.equal(h.reveals.length,0);assert.doesNotMatch(h.w.document.body.textContent,/OLD_ACCOUNT_ROOM/);
  assert.notEqual(h.w.document.activeElement,h.query('#slRoomDetail'));
});

test('ordinary sign-in can finish the original guest room link once and malformed links never auto-reveal',async t=>{
  const h=await linkedRoom(t,{session:''});
  assert.equal(h.calls.length,0);assert.equal(h.reveals.length,0);
  await h.switchUser('A');
  assert.equal(h.reveals.length,1);assert.equal(h.w.document.activeElement,h.query('#slRoomDetail'));
  h.w.dispatchEvent(new h.w.CustomEvent('sl-auth-ready'));await settle();
  assert.equal(h.reveals.length,1);
  const invalid=await linkedRoom(t,{query:'not-a-room'});
  invalid.query('[data-act="open-room"]').click();await settle();
  assert.equal(invalid.reveals.length,0,'Manually selecting a room is not a deep-link navigation');
});

test('choosing another room discards the outstanding deep-link reveal',async t=>{
  const pending=defer();
  const h=await linkedRoom(t,{intercept:call=>{
    if(call.path.startsWith('/rooms?'))return{rooms:[myRoom,{...myRoom,id:user,name:'A different room'}]};
    if(call.path==='/rooms/'+id)return pending.promise;
    if(call.path==='/rooms/'+user)return{room:{...myRoom,id:user,name:'A different room'}};
  }});
  h.query('[data-act="open-room"][data-room="'+user+'"]').click();await settle();
  pending.resolve({room:myRoom});await settle();
  assert.equal(h.query('#slRoomDetail h2').textContent,'A different room');
  assert.equal(h.reveals.length,0);
});

test('actual delayed auth startup retains invitation focus through overlapping same-account reloads without scrolling again',async t=>{
  const auth=defer(),events=[],focuses=[];let authStarted=false;
  const h=await linkedRoom(t,{intercept:call=>call.path==='/rooms/invitations'?{invitations:[{id,name:'Pending private plan',owner_name:'Fixture owner'}]}:undefined,
    beforeStart(w){
      w.localStorage.setItem('sl_jwt_token','A');
      w.fetch=async()=>{authStarted=true;return auth.promise;};
      for(const name of ['sl-auth-changed','sl-auth-ready'])w.addEventListener(name,()=>events.push(name));
      const focus=w.HTMLElement.prototype.focus;
      w.HTMLElement.prototype.focus=function(options){if(this.id==='slRoomDetail')focuses.push(JSON.parse(JSON.stringify(options)));return focus.call(this,options);};
      w.eval(authCore);
    }});
  for(let i=0;i<50&&!authStarted;i++)await new Promise(resolve=>setTimeout(resolve,2));
  assert(authStarted);const original=h.query('#slRoomDetail');
  assert.equal(h.w.document.activeElement,original);assert.equal(h.reveals.length,1);
  auth.resolve({ok:true,status:200,json:async()=>({user:{id:user,display_name:'Fixture member'}})});await settle();
  assert.deepEqual(events,['sl-auth-changed','sl-auth-ready']);
  assert(!original.isConnected,'The existing refresh still replaces the container');
  assert.equal(h.query('#slRoomDetail h2').textContent,'Private plan invitation');
  assert.equal(h.w.document.activeElement,h.query('#slRoomDetail'));
  assert.equal(h.reveals.length,1,'Restoring owned focus does not repeat navigation scrolling');
  assert(focuses.length>=2);assert(focuses.every(options=>options.preventScroll===true));
});

test('moving focus to another control during a pending refresh cancels retained room focus',async t=>{
  for(const blurAfterEditing of [false,true]){
    const pending=defer();let refreshing=false;
    const h=await linkedRoom(t,{intercept:call=>refreshing&&call.path==='/rooms/invitations'?pending.promise:undefined});
    assert.equal(h.w.document.activeElement,h.query('#slRoomDetail'));
    const input=h.w.document.createElement('input');h.w.document.body.appendChild(input);
    refreshing=true;
    h.w.dispatchEvent(new h.w.CustomEvent('sl-auth-changed'));
    h.w.dispatchEvent(new h.w.CustomEvent('sl-auth-ready'));
    input.focus();input.value='Keep this focus';if(blurAfterEditing)input.blur();
    pending.resolve({invitations:[]});await settle();
    assert.equal(h.w.document.activeElement,blurAfterEditing?h.w.document.body:input);
    assert.equal(input.value,'Keep this focus');assert.equal(h.reveals.length,1);
  }
});

test('retained room focus is cancelled when the account or selected room changes before refresh completes',async t=>{
  for(const change of ['account','room']){
    const pending=defer();let refreshing=false;
    const h=await linkedRoom(t,{intercept:call=>{
      if(call.path.startsWith('/rooms?'))return{rooms:[myRoom,{...myRoom,id:user,name:'Another room'}]};
      if(refreshing&&call.path==='/rooms/'+id&&call.session==='A')return pending.promise;
      if(call.path==='/rooms/'+user)return{room:{...myRoom,id:user,name:'Another room'}};
    }});
    assert.equal(h.w.document.activeElement,h.query('#slRoomDetail'));refreshing=true;
    h.w.dispatchEvent(new h.w.CustomEvent('sl-auth-ready'));await settle();
    if(change==='account')await h.switchUser('B');
    else {h.query('[data-act="open-room"][data-room="'+user+'"]').click();await settle();}
    pending.resolve({room:myRoom});await settle();
    assert.equal(h.w.document.activeElement,h.w.document.body);
    assert.equal(h.query('#slRoomDetail h2').textContent,change==='account'?'Choose a plan':'Another room');
    assert.equal(h.reveals.length,1);
  }
});
