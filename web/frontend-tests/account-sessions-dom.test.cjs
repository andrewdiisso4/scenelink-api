'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(t){
  // Seeded local state and HTTP responses are fictional; no live service or
  // credential is used. The actual controller performs invalidation and logout.
  const dom=new JSDOM('<!doctype html><main></main>',{url:'https://fictional.invalid/profile.html',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  t.after(()=>dom.window.close());const w=dom.window,calls=[],confirms=[];
  w.confirm=message=>{confirms.push(message);return true;};
  w.fetch=(url,opts)=>new Promise(resolve=>calls.push({url,opts,reply(body,status=200){resolve({ok:status>=200&&status<300,status,json:async()=>body,text:async()=>JSON.stringify(body)});}}));
  const load=name=>w.eval(fs.readFileSync(path.join(__dirname,'../frontend/js',name),'utf8'));
  load('sl-auth-core.js');
  function signIn(id){w.localStorage.setItem('sl_jwt_token','fictional-'+id);w.localStorage.setItem('sl_user_cache',JSON.stringify({user:{id}}));w.dispatchEvent(new w.StorageEvent('storage',{key:'sl_jwt_token'}));}
  signIn('A');load('sl-account-settings.js');await tick();
  return{w,calls,confirms,signIn,load,$:id=>w.document.getElementById(id)};
}
test('all-device control explains scope, requires deliberate confirmation and makes one owned request',async t=>{
  const f=await fixture(t);assert.match(f.$('slAcctSettings').textContent,/includes this browser/);
  f.w.confirm=()=>false;f.$('slAcctLogoutAll').click();assert.equal(f.calls.length,0);assert.equal(f.w.SLAuth.token(),'fictional-A');
  f.w.confirm=message=>{f.confirms.push(message);return true;};f.$('slAcctLogoutAll').click();f.$('slAcctLogoutAll').click();
  assert.equal(f.calls.length,1);assert.match(f.confirms[0],/every SceneLink session, including this browser/);
  assert.match(f.calls[0].url,/\/auth\/logout-all$/);assert.equal(f.calls[0].opts.headers.Authorization,'Bearer fictional-A');
  assert.equal(f.$('slAcctLogout').disabled,true);assert.equal(f.$('slAcctLogoutAll').disabled,true);assert.equal(f.w.SLAuth.token(),'fictional-A');
  f.calls[0].reply({ok:true,revoked_all:true});await tick();assert.equal(f.w.SLAuth.token(),'');assert.equal(f.$('slAcctSettings'),null);
});
for(const status of [403,429,503])test('all-device failure '+status+' preserves the current account and supports an explicit retry',async t=>{
  const f=await fixture(t);f.$('slAcctLogoutAll').click();f.calls[0].reply({error:'Fictional failure'},status);await tick();
  assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.$('slAcctLogoutAll').disabled,false);assert.equal(f.$('slAcctLogout').disabled,false);
  assert.match(f.$('slAcctSessionStatus').textContent,status===429?/Wait a minute/:/could not be confirmed/);
  f.$('slAcctLogoutAll').click();assert.equal(f.calls.length,2);f.calls[1].reply({ok:true,revoked_all:true});await tick();assert.equal(f.w.SLAuth.token(),'');
});
test('a generic success response does not falsely sign out every session',async t=>{
  const f=await fixture(t);f.$('slAcctLogoutAll').click();f.calls[0].reply({ok:true});await tick();
  assert.equal(f.w.SLAuth.token(),'fictional-A');assert.match(f.$('slAcctSessionStatus').textContent,/could not be confirmed/);assert.equal(f.$('slAcctLogoutAll').disabled,false);
});
for(const status of [200,503])test('old all-device '+status+' completion cannot overwrite a newer signed-in account',async t=>{
  const f=await fixture(t);f.$('slAcctLogoutAll').click();const login=f.w.SLAuth.login('b@example.invalid','fictional-password');
  f.calls[1].reply({token:'fictional-B',user:{id:'B'}});await login;const current=f.$('slAcctSettings');
  f.calls[0].reply(status===200?{ok:true,revoked_all:true}:{error:'Old unavailable request'},status);await tick();
  assert.equal(f.w.SLAuth.token(),'fictional-B');assert.equal(f.$('slAcctSettings'),current);assert.equal(f.w.location.pathname,'/profile.html');assert.equal(f.$('slAcctSessionStatus').textContent,'');
});
test('a profile rerender cannot re-enable a pending all-device request',async t=>{
  const f=await fixture(t);f.$('slAcctLogoutAll').click();f.$('slAcctSettings').remove();f.w.dispatchEvent(new f.w.Event('sl-auth-changed'));
  assert.equal(f.$('slAcctLogoutAll').disabled,true);assert.equal(f.$('slAcctLogout').disabled,true);f.$('slAcctLogoutAll').click();assert.equal(f.calls.length,1);
  f.calls[0].reply({error:'Unavailable'},503);await tick();assert.equal(f.$('slAcctLogoutAll').disabled,false);assert.match(f.$('slAcctSessionStatus').textContent,/could not be confirmed/);
});
test('an uncertain timeout releases controls without retrying or accepting a late revocation receipt',async t=>{
  const f=await fixture(t);const original=f.w.setTimeout;let deadline;
  f.w.setTimeout=(fn,delay,...args)=>delay===15000?(deadline=fn,123456):original(fn,delay,...args);
  f.$('slAcctLogoutAll').click();assert.equal(typeof deadline,'function');deadline();await tick();
  assert.equal(f.calls.length,1);assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.$('slAcctLogoutAll').disabled,false);
  assert.match(f.$('slAcctSessionStatus').textContent,/could not be confirmed/);f.calls[0].reply({ok:true,revoked_all:true});await tick();assert.equal(f.w.SLAuth.token(),'fictional-A');
});
for(const later of ['none','B','B then A'])test('a deletion receipt survives same-session invalidation but not a later account: '+later,async t=>{
  const f=await fixture(t);f.load('sl-api.js');f.load('sl-connected-api.js');
  f.$('slAcctDeleteBtn').click();f.calls[0].reply({confirmation:{method:'password',provider:null,recent_sign_in_required:false,recent_sign_in_window_seconds:300,can_delete:true}});await tick();
  for(const [id,value]of [['slAcctConfirm','DELETE'],['slAcctPw','fictional-password']]){f.$(id).value=value;f.$(id).dispatchEvent(new f.w.Event('input',{bubbles:true}));}
  f.$('slAcctConfirmBtn').click();assert.equal(f.calls[1].opts.method,'DELETE');
  const check=f.w.SLConnected.request('/users/me').catch(error=>error);
  f.calls[2].reply({error:'Session expired or revoked',code:'AUTH_SESSION_INVALID'},401);await check;await tick();
  assert.equal(f.w.SLAuth.token(),'');assert.equal(f.$('slAcctSettings'),null);
  if(later!=='none')f.signIn('B');if(later==='B then A')f.signIn('A');
  f.calls[1].reply({ok:true,deleted:true,provider_cleanup:{status:'pending'},apple_revocation_required:true});await tick();
  if(later==='none'){
    assert.match(f.w.document.body.textContent,/Account deleted/);assert(f.$('slAcctMediaCleanupPending'));assert(f.$('slAcctAppleRevokeHelp'));
    assert.equal(f.w.SLAuth.token(),'');assert.equal(f.calls.length,3,'An already invalidated session needs no second revoke request');
  }else{
    assert.equal(f.w.SLAuth.token(),later==='B'?'fictional-B':'fictional-A');assert.equal(f.$('slAcctMediaCleanupPending'),null);assert.equal(f.$('slAcctAppleRevokeHelp'),null);
    assert.doesNotMatch(f.w.document.body.textContent,/Account deleted/);
  }
});
