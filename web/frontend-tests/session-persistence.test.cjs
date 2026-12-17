const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// Regression (Dec 17 2026, iPhone Safari): tapping a Home chip while the on-load /auth/me check was
// still in flight aborted the request, and sl-api.js treated ANY failure as a dead session and wiped
// the token. The next page showed the header signed out. Only a 401 may end a session.
const src=f=>fs.readFileSync(path.join(__dirname,'../frontend/js',f),'utf8');
function load(file,fetchImpl){
  const values=new Map([['sl_jwt_token','fictional-token'],['sl_user_cache',JSON.stringify({user:{id:'fictional-A'}})]]);
  const events=[];
  const w={localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)},
    console:{log(){},warn(){}},addEventListener(){},removeEventListener(){},dispatchEvent(e){events.push(e.type);},
    CustomEvent:class{constructor(t,o){this.type=t;this.detail=o&&o.detail;}},setTimeout:fn=>{Promise.resolve().then(fn);return 1;},clearTimeout(){},
    AbortController,location:{href:'/',origin:'https://scenelink.app',hostname:'scenelink.app',protocol:'https:'},fetch:fetchImpl};
  w.window=w;w.document={readyState:'complete',addEventListener(){},querySelector(){return null;}};
  vm.runInNewContext(src(file),w);return {w,values,events};
}
const tick=()=>new Promise(r=>setTimeout(r,20));
const reject=err=>async()=>{throw err;};
const status=code=>async()=>({ok:false,status:code,text:async()=>JSON.stringify({error:'x'}),json:async()=>({error:'x'})});

for(const [name,impl] of [['aborted by navigation',reject(Object.assign(new TypeError('Load failed'),{name:'TypeError'}))],
  ['AbortError',reject(Object.assign(new Error('aborted'),{name:'AbortError'}))],['503 API restart',status(503)],['500',status(500)],['403',status(403)]]){
  test('sl-api.js keeps the session when /auth/me is '+name,async()=>{
    const f=load('sl-api.js',impl);await tick();
    assert.equal(f.values.get('sl_jwt_token'),'fictional-token');
  });
}
test('sl-api.js ends the session only on 401',async()=>{
  const f=load('sl-api.js',status(401));await tick();
  assert.equal(f.values.has('sl_jwt_token'),false);assert.ok(f.events.includes('sl-auth-changed'));
});
test('header and home hero share one auth state',()=>{
  const h=src('sl-header.js');
  assert.match(h,/root\.classList\.toggle\('sl-home-member', on\)/);
  assert.match(h,/'sl-auth-changed'/);
});
test('verification and recovery POSTs send a real Origin (no-referrer makes Safari send Origin: null)',()=>{
  for(const f of ['sl-verification-banner.js','sl-auth-ui.js','sl-reset-password.js','sl-email-verification.js'])
    assert.doesNotMatch(src(f),/referrerPolicy:\s*'no-referrer'/,f);
});
