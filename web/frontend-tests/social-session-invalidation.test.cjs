'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

function fixture(t){
  const dom=new JSDOM('',{url:'https://scenelink.test/',runScripts:'outside-only'}),w=dom.window;
  t.after(()=>dom.window.close());
  w.AbortController=AbortController;
  const calls=[],events=[];
  w.fetch=(url,opts)=>new Promise(resolve=>calls.push({url,opts,reply(status,data,{unreadable=false,bodyWait}={}){
    resolve({status,ok:status>=200&&status<300,text:async()=>{
      if(bodyWait)await bodyWait;
      if(unreadable)throw Error('Fictional unreadable response');
      return JSON.stringify(data);
    }});
  }}));
  for(const name of ['sl-auth-core.js','sl-social-core.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/js',name),'utf8'));
  w.addEventListener('sl-auth-changed',event=>events.push(event.detail));
  function signIn(token='fictional-A'){
    w.localStorage.setItem('sl_jwt_token',token);
    w.localStorage.setItem('sl_user_cache',JSON.stringify({user:{id:token}}));
    w.dispatchEvent(new w.StorageEvent('storage',{key:'sl_jwt_token',newValue:token}));
  }
  return {w,calls,events,signIn,request:(method='GET',route='/users/me')=>w.SL.social.request(method,route)};
}

for(const unreadable of [false,true])test('social protected 401 invalidates exactly the current session, unreadable='+unreadable,async t=>{
  const f=fixture(t);f.signIn();const before=f.events.length,p=f.request();
  f.calls[0].reply(401,{error:'Expired'}, {unreadable});
  const result=await p;
  assert.equal(result.loggedOut,true);assert.equal(result.status,401);
  assert.equal(f.w.SLAuth.token(),'');assert.equal(f.w.SLAuth.user(),null);
  assert.equal(f.events.length,before+1);assert.equal(f.calls.length,1);
});

for(const path of ['/auth/account','/auth/login','/auth/change-password','/users/me/password','/business/login']){
  for(const explicit of [false,true])test('social '+path+' distinguishes proof from revoked bearer, explicit='+explicit,async t=>{
    const f=fixture(t);f.signIn();const before=f.events.length,p=f.request(path==='/auth/account'?'DELETE':'POST',path);
    f.calls[0].reply(401,{error:'Fictional failed proof',...(explicit?{code:'AUTH_SESSION_INVALID'}:{})});
    const result=await p;
    assert.equal(result.ok,false);assert.equal(result.status,401);
    assert.equal(!!result.loggedOut,explicit);assert.equal(f.w.SLAuth.token(),explicit?'':'fictional-A');
    assert.equal(f.events.length,before+(explicit?1:0));
  });
}
test('social unreadable deletion proof cannot discard a valid bearer',async t=>{
  const f=fixture(t);f.signIn();const p=f.request('DELETE','/auth/account');
  f.calls[0].reply(401,null,{unreadable:true});const result=await p;
  assert.equal(result.status,401);assert.equal(result.loggedOut,undefined);assert.equal(f.w.SLAuth.token(),'fictional-A');
});

for(const status of [200,401])for(const restored of [false,true])test('social old '+status+' cannot affect switched or restored account, ABA='+restored,async t=>{
  const f=fixture(t);f.signIn();const p=f.request();f.signIn('fictional-B');if(restored)f.signIn();
  const before=f.events.length;f.calls[0].reply(status,{user:{id:'old account'},code:'AUTH_SESSION_INVALID'});
  const result=await p;
  assert.equal(result.sessionChanged,true);assert.equal(result.data,null);
  assert.equal(f.w.SLAuth.token(),restored?'fictional-A':'fictional-B');assert.equal(f.events.length,before);
});
test('social checks ownership again after the response body finishes',async t=>{
  const f=fixture(t);f.signIn();let release;const bodyWait=new Promise(resolve=>release=resolve),p=f.request();
  f.calls[0].reply(200,{user:{id:'old private body'}},{bodyWait});
  await Promise.resolve();await Promise.resolve();f.signIn('fictional-B');release();
  const result=await p;assert.equal(result.sessionChanged,true);assert.equal(result.data,null);assert.equal(f.w.SLAuth.token(),'fictional-B');
});
for(const status of [403,429,500,503])test('social '+status+' retains the authenticated account',async t=>{
  const f=fixture(t);f.signIn();const before=f.events.length,p=f.request();f.calls[0].reply(status,{error:'Fictional refusal'});
  const result=await p;assert.equal(result.status,status);assert.equal(result.ok,false);assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.events.length,before);
});
test('social a guest 401 reports sign-in without broadcasting an account change',async t=>{
  const f=fixture(t),p=f.request();f.calls[0].reply(401,{error:'Sign in required'});
  const result=await p;assert.equal(result.loggedOut,true);assert.equal(f.events.length,0);
});
test('photo reading cannot continue after an observed A to B to A session change',async t=>{
  const f=fixture(t);f.signIn();let reader;
  f.w.FileReader=class{constructor(){reader=this;}readAsDataURL(){}};
  const p=f.w.SL.social.uploadMedia({type:'image/png',size:20},'avatar');
  f.calls[0].reply(200,{enabled:true,contract:'server-upload-v1',max_bytes:4194304});
  await new Promise(resolve=>setTimeout(resolve,0));assert(reader);
  f.signIn('fictional-B');f.signIn();reader.result='data:image/png;base64,Zml4dHVyZQ==';reader.onload();
  const result=await p;assert.equal(result.sessionChanged,true);assert.equal(f.calls.length,1,'Never uploads the earlier photo under the restored session');
});
