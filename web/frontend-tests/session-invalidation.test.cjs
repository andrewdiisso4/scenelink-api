'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
function fixture(){
  const values=new Map(),listeners=new Map(),calls=[],events=[];
  const storage={getItem:k=>values.get(k)||'',setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};
  const w={URL,URLSearchParams,AbortController,setTimeout,clearTimeout,console:{log(){}},localStorage:storage,
    CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts?.detail;}},
    addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},
    dispatchEvent(e){if(e.type==='sl-auth-changed')events.push(e.detail);for(const fn of listeners.get(e.type)||[])fn(e);},
    fetch(url,opts){return new Promise(resolve=>calls.push({url,opts,reply(status,data,malformed=false){resolve({status,ok:status>=200&&status<300,json:async()=>{if(malformed)throw Error('Unreadable fictional body');return data;},text:async()=>{if(malformed)throw Error('Unreadable fictional body');return JSON.stringify(data);}});}}));}};
  w.window=w;
  const load=name=>vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../frontend/js',name),'utf8'),w);
  for(const name of ['sl-auth-core.js','sl-connected-api.js','sl-api.js'])load(name);
  function signIn(token='fictional-A',id='A'){storage.setItem('sl_jwt_token',token);storage.setItem('sl_user_cache',JSON.stringify({user:{id}}));w.dispatchEvent({type:'storage',key:'sl_jwt_token',newValue:token});}
  return{w,calls,events,signIn,storage};
}
for(const malformed of [false,true])test('a current protected 401 clears the canonical account, even with unreadable body '+malformed,async()=>{
  const f=fixture();f.signIn();const before=f.events.length,p=f.w.SLConnected.request('/users/me');
  f.calls[0].reply(401,{error:'Session expired or revoked'},malformed);await assert.rejects(p,e=>e.status===401);
  assert.equal(f.w.SLAuth.isAuthed(),false);assert.equal(f.w.SLAuth.user(),null);assert.equal(f.storage.getItem('sl_user_cache'),'');
  assert.equal(f.events.length,before+1);assert.equal(f.calls.length,1,'Invalidation does not make another request');
});
for(const status of [403,429,500,503])test('a current '+status+' response does not discard a valid session',async()=>{
  const f=fixture();f.signIn();const before=f.events.length,p=f.w.SLConnected.request('/users/me');
  f.calls[0].reply(status,{error:'Fictional restriction'});await assert.rejects(p,e=>e.status===status);
  assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.events.length,before);
});
for(const status of [200,401])for(const restored of [false,true])test('old response '+status+' cannot affect another or restored account '+restored,async()=>{
  const f=fixture();f.signIn();const p=f.w.SLConnected.request('/users/me');f.signIn('fictional-B','B');if(restored)f.signIn('fictional-A','A');
  const before=f.events.length;f.calls[0].reply(status,status===200?{user:{id:'A'}}:{error:'Old expired token'});
  await assert.rejects(p,e=>e.code==='SESSION_CHANGED');assert.equal(f.w.SLAuth.token(),restored?'fictional-A':'fictional-B');assert.equal(f.events.length,before);
});
test('a guest 401 does not broadcast an account change',async()=>{
  const f=fixture(),p=f.w.SLConnected.request('/users/me');f.calls[0].reply(401,{error:'Sign in required'});await assert.rejects(p,e=>e.status===401);assert.equal(f.events.length,0);
});
const proofCases=[
  {path:'/auth/login',method:'POST',run:w=>w.SLApi.login('a@example.invalid','wrong-password')},
  {path:'/auth/account',method:'DELETE',run:w=>w.SLApi.deleteAccount('wrong-password','','DELETE')},
  {path:'/auth/reset-password',method:'POST',run:w=>w.SLApi.resetPassword('fictional-reset-token','fictional-password')}
];
for(const client of ['connected','compatibility'])for(const proof of proofCases)for(const explicit of [false,true])test(client+' '+proof.path+' distinguishes credential rejection from invalid bearer '+explicit,async()=>{
  const f=fixture();f.signIn();const before=f.events.length;
  const p=client==='connected'?f.w.SLConnected.request(proof.path,{method:proof.method,body:{password:'wrong-password'}}):proof.run(f.w);
  f.calls[0].reply(401,{error:'Fictional failed proof',...(explicit?{code:'AUTH_SESSION_INVALID'}:{})});await assert.rejects(p,e=>e.status===401);
  assert.equal(f.w.SLAuth.token(),explicit?'':'fictional-A');assert.equal(f.events.length,before+(explicit?1:0));
});
for(const client of ['connected','compatibility'])test(client+' unreadable credential-proof 401 never assumes token revocation',async()=>{
  const f=fixture();f.signIn();const p=client==='connected'?f.w.SLConnected.request('/auth/account',{method:'DELETE',body:{password:'wrong-password'}}):f.w.SLApi.deleteAccount('wrong-password','','DELETE');
  f.calls[0].reply(401,null,true);await assert.rejects(p);assert.equal(f.w.SLAuth.token(),'fictional-A');
});
for(const malformed of [false,true])test('compatibility protected 401 clears the rejected current bearer with unreadable body '+malformed,async()=>{
  const f=fixture();f.signIn();const before=f.events.length,p=f.w.SLApi.userMe();f.calls[0].reply(401,{error:'Expired'},malformed);
  await assert.rejects(p,e=>e.status===401);assert.equal(f.w.SLAuth.token(),'');assert.equal(f.events.length,before+1);
});
for(const restored of [false,true])test('compatibility old protected 401 does not invalidate another/restored session '+restored,async()=>{
  const f=fixture();f.signIn();const p=f.w.SLApi.userMe();f.signIn('fictional-B','B');if(restored)f.signIn('fictional-A','A');
  const before=f.events.length;f.calls[0].reply(401,{error:'Expired',code:'AUTH_SESSION_INVALID'});await assert.rejects(p,e=>e.status===401);
  assert.equal(f.w.SLAuth.token(),restored?'fictional-A':'fictional-B');assert.equal(f.events.length,before);
});
for(const path of ['/auth/change-password','/users/me/password','/auth/reauthenticate','/business/login'])test(path+' proof failure preserves existing authentication until the server explicitly rejects the bearer',async()=>{
  const f=fixture();f.signIn();let p=f.w.SLConnected.request(path,{method:'POST',body:{current_password:'wrong'}});
  f.calls[0].reply(401,{error:'Wrong current password',code:'PASSWORD_INCORRECT'});await assert.rejects(p,e=>e.status===401);assert.equal(f.w.SLAuth.token(),'fictional-A');
  p=f.w.SLConnected.request(path,{method:'POST',body:{current_password:'wrong'}});f.calls[1].reply(401,{error:'Session expired',code:'AUTH_SESSION_INVALID'});
  await assert.rejects(p,e=>e.status===401);assert.equal(f.w.SLAuth.token(),'');
});
