'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const root=path.resolve(__dirname,'../frontend');
const venue={id:'00000000-0000-4000-8000-000000000001',slug:'fictional-save-venue',name:'TEST ONLY Save Venue',type:'bar',neighborhood:'Quincy',city:'Quincy',lat:null,lng:null,source:'local-test-fixture',thumbnail_url:null,booking:{status:'not_available'}};
const user={id:'00000000-0000-4000-8000-000000000002',display_name:'Fictional member',username:'fictional_member',email:'fixture@example.invalid',email_verified_at:'2026-11-29T00:00:00Z',verified_email:'fixture@example.invalid'};
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,label){for(let i=0;i<200;i++){if(await check())return;await pause(20);}throw new Error('Timed out: '+label);}
function server(){return{saved:false,written:false,blockReadback:null,failReadback:false};}
async function page(t,{signedIn=false,legacy='broken legacy JSON',state=server()}={}){
  const errors=[],calls=[],vc=new VirtualConsole();
  vc.on('jsdomError',e=>{if(!/Not implemented: (navigation|window.scrollTo|HTMLCanvasElement)/.test(e.message))errors.push(e.message);});
  const d=new JSDOM(fs.readFileSync(path.join(root,'explore.html'),'utf8'),{url:'https://scenelink.test/explore',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc}),w=d.window;t.after(()=>w.close());
  w.Response=Response;w.Request=Request;w.Headers=Headers;w.AbortController=AbortController;
  w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}});
  w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=function(){};
  w.localStorage.setItem('sl_saved_venues',legacy);
  if(signedIn){w.localStorage.setItem('sl_jwt_token','fictional-session-A');w.localStorage.setItem('sl_user_cache',JSON.stringify({user}));}
  w.fetch=async(input,opts={})=>{
    const url=new URL(typeof input==='string'?input:input.url,w.location.href),method=opts.method||'GET';
    calls.push({path:url.pathname,method});
    if(url.origin!==w.location.origin)return response({error:'External services disabled in this test'},503);
    if(url.pathname==='/api/auth/me')return signedIn?response({user}):response({error:'Guest fixture'},401);
    if(url.pathname==='/api/auth/providers')return response({google:{enabled:false},apple:{enabled:false}});
    if(url.pathname==='/api/auth/apple/challenge'){
      assert.equal(method,'POST');assert.match(JSON.parse(opts.body).browser_verifier,/^[a-f0-9]{64}$/);
      return response({mode:'legacy'});
    }
    // The real header and unread poller run on this full route. Their protected
    // reads must represent the same valid fictional session as /auth/me: a 401
    // means revoked authentication, not an unimplemented fixture endpoint.
    if(['/api/social/summary','/api/notifications/unread-count','/api/conversations/unread-count'].includes(url.pathname)){
      const bearer=new Headers(opts.headers||{}).get('Authorization');
      if(!signedIn||bearer!=='Bearer fictional-session-A')return response({error:'Guest fixture'},401);
      if(url.pathname==='/api/social/summary')return response({friends:0,pending_friend_requests:0,unread_notifications:0,unread_messages:0,posts:0,lists:0,saved_venues:Number(state.saved),plans:0});
      return response({unread:0});
    }
    if(url.pathname==='/api/venues')return response({venues:[venue],total:1,has_more:false});
    if(url.pathname==='/api/venues/'+venue.id||url.pathname==='/api/venues/slug/'+venue.slug)return response(venue);
    if(url.pathname==='/api/favorites'){
      if(state.written&&state.blockReadback)await state.blockReadback;
      if(state.written&&state.failReadback)return response({error:'Saved venues could not be read back'},503);
      return response({favorites:state.saved?[venue]:[]});
    }
    if(url.pathname==='/api/favorites/'+venue.id&&['POST','DELETE'].includes(method)){
      state.saved=method==='POST';state.written=true;return response({favorited:state.saved,venue_id:venue.id});
    }
    if(url.pathname==='/api/lists')return response({lists:[]});
    if(url.pathname==='/api/plans')return response({plans:[]});
    if(url.pathname==='/api/checkins')return response({checkins:[]});
    if(url.pathname==='/api/health')return response({ok:true});
    if(url.pathname==='/version.json')return response(JSON.parse(fs.readFileSync(path.join(root,'version.json'))));
    return response({error:'Unsupported isolated fixture request'},404);
  };
  // Evaluate every shipped local script in HTML order, including the legacy
  // visual helpers whose delayed capture listeners caused the original bug.
  for(const script of [...w.document.scripts]){
    const src=script.getAttribute('src');
    if(src&&/^(https?:|\/\/)/.test(src)||['application/ld+json','application/json'].includes(script.type))continue;
    const code=src?fs.readFileSync(path.join(root,src.split('?')[0].replace(/^\//,'')),'utf8'):script.textContent;
    try{w.eval(code);}catch(e){errors.push((src||'inline')+': '+e.message);}
  }
  await until(()=>w.document.querySelector('#slListCards .sl-list-card')?.dataset.ppEnhanced==='1','delayed discovery helpers');
  w.document.querySelector('[data-view="list"]').click();
  const card=w.document.querySelector('#slListCards .sl-list-card'),button=card.querySelector('.sl-list-card-save');
  assert.deepEqual(errors,[]);
  assert.equal(card.querySelectorAll('[data-sl-action="save"]').length,1,'Delayed helpers must not add another save control');
  assert.equal(card.querySelectorAll('.sl-save-btn').length,0);
  assert.equal(w.document.getElementById('slEvoSaveModal'),null);
  assert.equal(button.dataset.slVenueId,venue.id);
  if(signedIn){
    assert.equal(w.SLAuth.token(),'fictional-session-A','Unrelated route fixtures must not revoke the authenticated Save actor');
    assert.equal(w.SLAuth.user()?.id,user.id,'The Save journey must still belong to its authenticated fictional member');
  }
  // Auth resets and map selection may replace directory cards. All later
  // interaction/confirmation assertions must target the currently live control.
  return{w,d,calls,get button(){return w.document.querySelector('#slListCards .sl-list-card-save');},state,errors,success:()=>[...w.document.querySelectorAll('.sl-toast-success')].map(x=>x.textContent)};
}

test('the full Explore route ignores stale local saves and guests get sign-in instead of a fabricated list picker',async t=>{
  for(const legacy of ['invalid JSON',JSON.stringify({[venue.id]:{...venue,name:'Old browser-only save'}})]){
    const h=await page(t,{legacy});
    assert.equal(h.button.getAttribute('aria-pressed'),'false');assert(!h.button.classList.contains('saved'));
    const before=h.calls.length;h.button.click();
    await until(()=>!!h.w.document.querySelector('.sl-auth-overlay.open'),'real sign-in dialog');
    assert.equal(h.w.document.querySelectorAll('.sl-save-option').length,0);
    // Opening sign-in may prepare one ephemeral authentication challenge. It
    // must not write a favorite, list, account or call a provider token endpoint.
    assert.deepEqual(h.calls.slice(before).filter(c=>c.method!=='GET'),[{path:'/api/auth/apple/challenge',method:'POST'}]);
    assert.deepEqual(h.success(),[]);assert.deepEqual(h.errors,[]);
    assert.equal(h.w.localStorage.getItem('sl_saved_venues'),legacy,'Legacy values are not silently imported or deleted');
    h.w.close();
  }
});

test('Explore list content keeps its natural height after delayed layout helpers',async t=>{
  const h=await page(t),doc=h.w.document;
  // JSDOM checks the computed containment contract; native Chromium acceptance
  // exercises normal pointer clicks at 390px, including the actual clipping.
  // Load the feature layout sheets from the route in their shipped order.
  for(const link of doc.querySelectorAll('link[rel="stylesheet"]')){
    const href=link.getAttribute('href').split('?')[0];
    if(!/\/(explore-premium|sl-recovery-layout)\.css$/.test(href))continue;
    const style=doc.createElement('style');
    style.textContent=fs.readFileSync(path.join(root,href.replace(/^\//,'')),'utf8');
    link.replaceWith(style);
  }
  const css=el=>h.w.getComputedStyle(el),list=doc.getElementById('slListView');
  assert.equal(css(list).display,'flex');
  assert.equal(css(list).flexDirection,'column');
  assert.equal(css(list).overflowY,'auto','The bounded list panel, not each card, owns scrolling');
  assert.equal(css(list).flexShrink,'1','The panel still fits the available viewport');
  for(const child of list.children){
    assert.equal(css(child).flexShrink,'0',child.id||child.className+' must not collapse and clip its children');
  }
  const card=h.button.closest('.sl-list-card'),image=h.button.parentElement;
  assert.equal(css(card).overflow,'hidden','Preserve rounded card clipping');
  assert(image.classList.contains('sl-list-card-imgwrap'));
  assert.equal(css(image).position,'relative');
  assert.equal(css(h.button).position,'absolute');
  assert.equal(css(h.button).pointerEvents,'auto');
  assert.equal(css(h.button).width,'44px');
  assert.equal(css(h.button).height,'44px');
  h.button.click();
  await until(()=>!!doc.querySelector('.sl-auth-overlay.open'),'guest auth after delayed layout');
  assert.deepEqual(h.errors,[]);
});

test('full-route saves wait for server readback, survive reload, remove through the API and clear on sign-out',async t=>{
  const state=server();let release;state.blockReadback=new Promise(resolve=>{release=resolve;});
  const h=await page(t,{signedIn:true,state});const before=h.calls.length;
  h.button.click();await until(()=>state.written,'favorite write');
  assert.equal(h.button.getAttribute('aria-pressed'),'false');assert(h.button.disabled);assert.deepEqual(h.success(),[]);
  release();state.blockReadback=null;
  await until(()=>h.button.getAttribute('aria-pressed')==='true'&&!h.button.disabled,'confirmed saved state');
  assert.deepEqual(h.calls.slice(before).filter(c=>c.path.startsWith('/api/favorites')).map(c=>c.method),['GET','POST','GET']);
  assert(h.success().includes('Venue saved to your account.'));
  h.w.localStorage.removeItem('sl_jwt_token');h.w.dispatchEvent(new h.w.CustomEvent('sl-auth-changed'));
  assert.equal(h.w.SLAuth.token(),'');
  assert.equal(Object.keys(h.w._slSavedVenues||{}).length,0,'Sign-out clears the account-owned saved cache immediately');
  assert.equal(h.w.document.querySelectorAll('[data-sl-action="save"][aria-pressed="true"]').length,0,'Connected Save controls cannot retain signed-out account state');
  // Clearing account-owned AI state refreshes the ordinary directory and
  // replaces its cards. Assert the live replacement, not the detached card
  // that previously displayed the confirmed save, and let its read settle.
  await until(()=>!h.w.__slExploreData.getStatus().loading&&!!h.w.document.querySelector('#slListCards .sl-list-card-save'),'signed-out directory refresh');
  const signedOutButton=h.w.document.querySelector('#slListCards .sl-list-card-save');
  assert(signedOutButton.isConnected);assert.equal(signedOutButton.getAttribute('aria-pressed'),'false');assert(!signedOutButton.classList.contains('saved'));assert.equal(signedOutButton.disabled,false);
  h.w.close();
  const reopened=await page(t,{signedIn:true,state});
  assert.equal(reopened.button.getAttribute('aria-pressed'),'true','The backend owns saved state after a fresh document');
  assert.equal(reopened.calls.filter(c=>c.method==='POST'&&c.path.includes('/favorites/')).length,0);
  reopened.w.__slExploreData.showVenue(venue.id);
  const mapSave=reopened.w.document.getElementById('slCardSaveBtn');
  assert.equal(mapSave.dataset.slVenueId,venue.id);assert.equal(mapSave.getAttribute('aria-pressed'),'true');
  const start=reopened.calls.length;mapSave.click();
  await until(()=>!state.saved&&!reopened.button.disabled,'confirmed removal');
  assert.equal(reopened.button.getAttribute('aria-pressed'),'false');
  assert.equal(mapSave.getAttribute('aria-pressed'),'false','Map and list controls share confirmed account state');
  assert.deepEqual(reopened.calls.slice(start).filter(c=>c.path.startsWith('/api/favorites')).map(c=>c.method),['GET','DELETE','GET']);
  assert.deepEqual(reopened.errors,[]);
});

test('a failed full-route save readback shows an error and retry checks the same choice without another write',async t=>{
  const state=server();state.failReadback=true;
  const h=await page(t,{signedIn:true,state});h.button.click();
  await until(()=>state.written&&!h.button.disabled,'readback failure');
  assert(state.saved,'The synthetic server committed the write before readback failed');
  assert.equal(h.button.getAttribute('aria-pressed'),'false');assert.deepEqual(h.success(),[]);
  assert.match(h.w.document.querySelector('.sl-toast-error').textContent,/Saved venues could not be read back.*Retry keeps the same save choice/);
  state.failReadback=false;h.button.click();
  await until(()=>h.button.getAttribute('aria-pressed')==='true'&&!h.button.disabled,'retry readback');
  assert.equal(h.calls.filter(c=>c.method==='POST'&&c.path==='/api/favorites/'+venue.id).length,1);
  assert(h.success().includes('Venue saved to your account.'));assert.deepEqual(h.errors,[]);
});
