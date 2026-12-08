const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// Only fictional responses are used. The fixture has no network implementation.
const source=()=>fs.readFileSync(path.join(__dirname,'../frontend/js/sl-auth-core.js'),'utf8');
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
function fixture(){
  const values=new Map(),listeners=new Map(),requests=[],events=[],apiTokens=[],timers=new Map();let timer=0,location='/profile.html';
  const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),clear:()=>values.clear()};
  const w={localStorage:storage,console:{log(){}},SLApi:{setToken:t=>apiTokens.push(t)},
    addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);},
    removeEventListener(type,fn){listeners.get(type)?.delete(fn);},
    dispatchEvent(e){if(e.type==='sl-auth-changed')events.push(e.detail);for(const fn of listeners.get(e.type)||[])fn(e);},
    location:{get href(){return location;},set href(v){location=v;}},
    CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts?.detail;}},
    setTimeout(fn){const id=++timer;timers.set(id,fn);return id;},clearTimeout(id){timers.delete(id);},
    setInterval(){throw Error('Unexpected interval');},clearInterval(){},alert(){throw Error('Unexpected alert');},AbortController,
    fetch(url,options){const d=deferred();requests.push({url,options,respond(body,status=200){d.resolve({ok:status>=200&&status<300,status,json:async()=>body});}});return d.promise;}
  };
  w.window=w;vm.runInNewContext(source(),w);
  function external(token,user){
    const oldValue=storage.getItem('sl_jwt_token');
    if(token)storage.setItem('sl_jwt_token',token);else storage.removeItem('sl_jwt_token');
    if(user)storage.setItem('sl_user_cache',JSON.stringify({user}));else storage.removeItem('sl_user_cache');
    w.dispatchEvent({type:'storage',key:'sl_jwt_token',oldValue,newValue:token});
  }
  function reply(index,id){requests[index].respond({token:'fictional-'+id,user:{id,display_name:id}});}
  return {w,storage,requests,events,apiTokens,external,reply,timers,get location(){return location;}};
}
const methods={
  password:w=>w.SLAuth.login('a@example.invalid','fictional-password'),
  signup:w=>w.SLAuth.signup({email:'a@example.invalid',password:'fictional-password',display_name:'A',username:'fictional_a'}),
  google:w=>w.SLAuth.loginWithGoogle('fictional-provider-token'),
  apple:w=>w.SLAuth.loginWithApple({id_token:'fictional-provider-token'})
};
function outcome(p){return p.then(value=>({value}),error=>({error}));}
function superseded(result){assert.equal(result.error?.code,'AUTH_SUPERSEDED');}

for(const [name,start] of Object.entries(methods)){
  test(name+': delayed sign-in cannot undo logout',async()=>{
    const f=fixture(),pending=outcome(start(f.w));await f.w.SLAuth.logout({reload:false});
    const events=f.events.length;f.reply(0,'A');superseded(await pending);
    assert.equal(f.w.SLAuth.token(),'');assert.equal(f.w.SLAuth.user(),null);assert.equal(f.storage.getItem('sl_user_cache'),null);
    assert.equal(f.events.length,events);assert.deepEqual(f.apiTokens,[]);
  });
  test(name+': late response cannot replace a newer successful login',async()=>{
    const f=fixture(),old=outcome(start(f.w)),latest=f.w.SLAuth.login('b@example.invalid','fictional-password');
    f.reply(1,'B');await latest;const events=f.events.length;f.reply(0,'A');superseded(await old);
    assert.equal(f.w.SLAuth.token(),'fictional-B');assert.equal(f.w.SLAuth.user().id,'B');assert.equal(JSON.parse(f.storage.getItem('sl_user_cache')).user.id,'B');
    assert.equal(f.events.length,events);assert.deepEqual(f.apiTokens,['fictional-B']);
  });
  test(name+': current response still authenticates normally',async()=>{
    const f=fixture(),pending=start(f.w);f.reply(0,'A');assert.equal((await pending).id,'A');
    assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.w.SLAuth.user().id,'A');assert.equal(f.events.length,1);
  });
}
test('newer failed attempt does not permit an older account response to win',async()=>{
  const f=fixture(),old=outcome(methods.password(f.w)),latest=outcome(methods.google(f.w));
  f.requests[1].respond({error:'Provider unavailable'},503);assert.equal((await latest).error.status,503);
  f.reply(0,'A');superseded(await old);assert.equal(f.w.SLAuth.token(),'');assert.equal(f.events.length,0);
});
test('cross-tab account switch invalidates an outstanding sign-in',async()=>{
  const f=fixture(),pending=outcome(methods.password(f.w));f.external('fictional-B',{id:'B'});f.reply(0,'A');superseded(await pending);
  assert.equal(f.w.SLAuth.token(),'fictional-B');assert.equal(f.w.SLAuth.user().id,'B');
});
test('cross-tab switch away and back still invalidates an outstanding sign-in',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(methods.google(f.w));
  f.external('fictional-B',{id:'B'});f.external('fictional-A',{id:'A'});f.reply(0,'C');superseded(await pending);
  assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.w.SLAuth.user().id,'A');
});
test('storage.clear invalidates pending sign-in and clears cached user state',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(methods.password(f.w));
  f.storage.clear();f.w.dispatchEvent({type:'storage',key:null});assert.equal(f.w.SLAuth.user(),null);
  f.reply(0,'B');superseded(await pending);assert.equal(f.w.SLAuth.token(),'');
});
test('signed-out currentUser never returns a lingering profile cache',()=>{
  const f=fixture();f.storage.setItem('sl_user_cache',JSON.stringify({user:{id:'A'}}));assert.equal(f.w.SLAuth.user(),null);
});
for(const status of [200,401,403])test('refresh '+status+' from before an account switch cannot affect the current session',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=f.w.SLAuth.refresh();
  f.external('fictional-B',{id:'B'});f.external('fictional-A',{id:'A',display_name:'Fresh A'});const events=f.events.length;
  f.requests[0].respond(status===200?{user:{id:'A',display_name:'Stale A'}}:{error:'Expired old request'},status);await pending;
  assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.w.SLAuth.user().display_name,'Fresh A');assert.equal(f.events.length,events);
});
test('pending login owns the session ahead of a previous refresh failure',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const refresh=f.w.SLAuth.refresh(),login=methods.password(f.w);
  f.requests[0].respond({error:'Expired old request'},401);await refresh;f.reply(1,'B');assert.equal((await login).id,'B');assert.equal(f.w.SLAuth.token(),'fictional-B');
});
test('delayed logout completion does not navigate away from a newer login',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const logout=f.w.SLAuth.logout(),login=methods.password(f.w);
  f.reply(1,'B');await login;f.requests[0].respond({revoked:true});await logout;
  assert.equal(f.w.SLAuth.token(),'fictional-B');assert.equal(f.location,'/profile.html');assert.equal(f.timers.size,0);
});
test('ordinary logout still revokes its bearer, clears local data and redirects',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=f.w.SLAuth.logout();assert.equal(f.w.SLAuth.token(),'');
  assert.equal(f.requests[0].options.headers.Authorization,'Bearer fictional-A');f.requests[0].respond({revoked:true});assert.equal((await pending).revoked,true);assert.equal(f.location,'/');assert.equal(f.timers.size,0);
});

test('server invalidation clears only the captured current session and broadcasts once without a logout request',()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});f.w.SL_USER={id:'A'};
  f.storage.setItem('sl_token','legacy-A');const epoch=f.w.SLAuth.sessionEpoch(),events=f.events.length;
  assert.equal(f.w.SLAuth.invalidateSession('fictional-B',epoch),false);
  assert.equal(f.w.SLAuth.invalidateSession('fictional-A',epoch),true);
  assert.equal(f.w.SLAuth.token(),'');assert.equal(f.w.SLAuth.user(),null);assert.equal(f.w.SL_USER,null);
  assert.equal(f.storage.getItem('sl_token'),null);assert.equal(f.storage.getItem('sl_user_cache'),null);
  assert.equal(f.events.length,events+1);assert.equal(f.requests.length,0);
  assert.equal(f.w.SLAuth.invalidateSession('fictional-A',epoch),false);assert.equal(f.events.length,events+1);
});
test('an old invalidation cannot clear a restored token after an observed account switch',()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const epoch=f.w.SLAuth.sessionEpoch();
  f.external('fictional-B',{id:'B'});f.external('fictional-A',{id:'A'});
  assert.equal(f.w.SLAuth.invalidateSession('fictional-A',epoch),false);assert.equal(f.w.SLAuth.token(),'fictional-A');
});
test('sign out everywhere retains the local session until explicit server confirmation and deduplicates clicks',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const first=f.w.SLAuth.logoutAll({reload:false}),second=f.w.SLAuth.logoutAll({reload:false});
  assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.requests.length,1);
  assert.match(f.requests[0].url,/\/auth\/logout-all$/);assert.equal(f.requests[0].options.headers.Authorization,'Bearer fictional-A');
  f.requests[0].respond({ok:true,revoked_all:true});assert.equal((await first).revoked_all,true);await second;
  assert.equal(f.w.SLAuth.token(),'');assert.equal(f.w.SLAuth.user(),null);assert.equal(f.location,'/profile.html');
});
for(const response of [{ok:true},{ok:true,revoked_all:false},{revoked_all:true},null])test('sign out everywhere rejects unconfirmed success '+JSON.stringify(response),async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(f.w.SLAuth.logoutAll());f.requests[0].respond(response);
  assert.match((await pending).error.message,/not be confirmed/);assert.equal(f.w.SLAuth.token(),'fictional-A');assert.equal(f.location,'/profile.html');
});
for(const status of [403,429,503])test('sign out everywhere failure '+status+' keeps the current session and allows retry',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(f.w.SLAuth.logoutAll());f.requests[0].respond({error:'Unavailable'},status);
  assert.equal((await pending).error.status,status);assert.equal(f.w.SLAuth.token(),'fictional-A');
  const retry=f.w.SLAuth.logoutAll({reload:false});assert.equal(f.requests.length,2);f.requests[1].respond({ok:true,revoked_all:true});await retry;assert.equal(f.w.SLAuth.token(),'');
});
test('sign out everywhere timeout is uncertain and a late success cannot clear a newer sign-in',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(f.w.SLAuth.logoutAll());
  assert.equal(f.timers.size,1);[...f.timers.values()][0]();assert.equal((await pending).error.code,'AUTH_TIMEOUT');assert.equal(f.w.SLAuth.token(),'fictional-A');
  const login=f.w.SLAuth.login('b@example.invalid','fictional-password');f.reply(1,'B');await login;
  f.requests[0].respond({ok:true,revoked_all:true});await Promise.resolve();assert.equal(f.w.SLAuth.token(),'fictional-B');assert.equal(f.location,'/profile.html');
});
for(const status of [200,401])test('delayed sign-out-everywhere '+status+' cannot clear or navigate a newer account',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(f.w.SLAuth.logoutAll()),login=f.w.SLAuth.login('b@example.invalid','fictional-password');
  f.reply(1,'B');await login;f.requests[0].respond(status===200?{ok:true,revoked_all:true}:{error:'Expired'},status);await pending;
  assert.equal(f.w.SLAuth.token(),'fictional-B');assert.equal(f.location,'/profile.html');
});
test('a rejected current session during all-session logout becomes signed out without claiming all-session revocation',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const pending=outcome(f.w.SLAuth.logoutAll({reload:false}));f.requests[0].respond({error:'Expired'},401);
  assert.equal((await pending).error.status,401);assert.equal(f.w.SLAuth.token(),'');assert.equal(f.requests.length,1);
});
test('a failed newer sign-in attempt cannot keep a positively revoked session signed in',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const all=f.w.SLAuth.logoutAll({reload:false});
  const attempted=outcome(f.w.SLAuth.login('b@example.invalid','wrong-password'));
  f.requests[1].respond({error:'Invalid email or password'},401);assert.equal((await attempted).error.status,401);
  f.requests[0].respond({ok:true,revoked_all:true});const result=await all;
  assert.equal(result.sessionChanged,false);assert.equal(f.w.SLAuth.token(),'');assert.equal(f.w.SLAuth.user(),null);assert.equal(f.storage.getItem('sl_user_cache'),null);
});
test('all-session receipt still belongs to a credential invalidated by a concurrent protected request',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const all=f.w.SLAuth.logoutAll({reload:false});
  f.w.SLAuth.invalidateSession('fictional-A',f.w.SLAuth.sessionEpoch());f.requests[0].respond({ok:true,revoked_all:true});
  assert.equal((await all).sessionChanged,false);assert.equal(f.w.SLAuth.token(),'');
});
test('an observed switch away and back prevents an old all-session receipt from clearing the restored account',async()=>{
  const f=fixture();f.external('fictional-A',{id:'A'});const all=f.w.SLAuth.logoutAll({reload:false});
  f.external('fictional-B',{id:'B'});f.external('fictional-A',{id:'A'});f.requests[0].respond({ok:true,revoked_all:true});
  assert.equal((await all).sessionChanged,true);assert.equal(f.w.SLAuth.token(),'fictional-A');
});
