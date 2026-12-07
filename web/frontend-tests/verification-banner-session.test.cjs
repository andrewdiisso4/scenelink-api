'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../frontend/js/sl-verification-banner.js'),'utf8');
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject};}
function element(){return{children:[],style:{},disabled:false,attrs:{},setAttribute(key,value){this.attrs[key]=value;},addEventListener(key,fn){this[key]=fn;},appendChild(child){child.parentNode=this;this.children.push(child);},prepend(child){child.parentNode=this;this.children.unshift(child);},remove(){if(this.parentNode)this.parentNode.children.splice(this.parentNode.children.indexOf(this),1);}};}
function harness({legacy=false,core=false}={}){
 const body=element(),events={},requests=[],timers=new Map();let nextTimer=0,current={id:'account-a',email_verified:false},token='session-a',now=1000000,generation=0,epoch=0;
 const window={SLAuth:{user:()=>current,getToken:()=>token,accountSessionGeneration:()=>generation,sessionEpoch:()=>epoch},
  addEventListener(name,fn){events[name]=fn;},removeEventListener(name,fn){if(events[name]===fn)delete events[name];},dispatchEvent(event){events[event.type]?.(event);}};
 if(legacy)delete window.SLAuth.accountSessionGeneration;
 const stored=new Map([['sl_jwt_token',token],['sl_user_cache',JSON.stringify({user:current})]]);
 const context={window,document:{readyState:'complete',body,getElementById:()=>null,createElement:element},AbortController,Date:{now:()=>now},
  localStorage:{getItem:key=>stored.get(key)||null,setItem:(key,value)=>stored.set(key,String(value)),removeItem:key=>stored.delete(key)},
  CustomEvent:class{constructor(type,options){this.type=type;this.detail=options?.detail;}},console:{log(){}},
  setTimeout(fn,delay){const id=++nextTimer;timers.set(id,{fn,delay});return id;},clearTimeout(id){timers.delete(id);},
  fetch(url,options){const pending=deferred();requests.push({url,options,...pending});return pending.promise;}};
 if(core)vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../frontend/js/sl-auth-core.js'),'utf8'),context);
 vm.runInNewContext(source,context);
 const banner=()=>body.children.find(node=>node.id==='slVerificationBanner');
 return{requests,timers,banner,button:()=>banner()?.children[2],status:()=>banner()?.children[1].textContent||'',
  click(){return banner().children[2].click();},
  change(id,nextToken,verified=false){current=id?{id,email_verified:verified}:null;token=nextToken||'';events['sl-auth-changed']();},
  replaceGeneration(){generation++;epoch++;events['sl-auth-changed']();},
  refreshEpoch(){epoch++;events['sl-auth-changed']();},
  queuedStorageReturn(){
   const before=window.SLAuth.accountSessionGeneration();
   // Another tab changed A -> B -> A before this tab processed either event.
   // The real auth core reads final storage A while advancing its generation.
   for(const [oldValue,newValue]of [['session-a','session-b'],['session-b','session-a']])window.dispatchEvent({type:'storage',key:'sl_jwt_token',oldValue,newValue});
   assert.equal(window.SLAuth.getToken(),'session-a');assert.equal(window.SLAuth.user().id,'account-a');
   assert.equal(window.SLAuth.accountSessionGeneration(),before+2);
  },
  repeatReady(){events['sl-auth-ready']();},
  answer(index,status=202){requests[index].resolve({status,ok:status>=200&&status<300,headers:{get:()=> '60'}});},
  fire(delay){const found=[...timers].find(([,timer])=>timer.delay===delay);assert.ok(found,'expected a '+delay+'ms timer');timers.delete(found[0]);now+=delay;found[1].fn();}};
}

test('verification resend belongs to the account and session that requested it',async()=>{
 const h=harness(),first=h.click();
 assert.equal(h.requests.length,1);assert.equal(h.requests[0].options.headers.Authorization,'Bearer session-a');
 h.change('account-b','session-b');
 assert.equal(h.button().disabled,false,'the next account can request its own verification');
 assert.equal(h.status(),'','the previous request is not shown for the new account');
 const second=h.click();assert.equal(h.requests.length,2);assert.equal(h.requests[1].options.headers.Authorization,'Bearer session-b');
 h.answer(0);await first;
 assert.match(h.status(),/Requesting/);assert.equal(h.button().disabled,true,'an old completion cannot release the new request');
 h.answer(1,503);await second;
 assert.match(h.status(),/temporarily unavailable/);assert.equal(h.button().disabled,false);
});

test('sign-out and returning to the same account cannot revive an earlier resend',async()=>{
 const h=harness(),first=h.click();
 h.change(null,'');assert.equal(h.banner(),undefined);
 h.change('account-a','session-a');assert.equal(h.button().disabled,false);
 h.answer(0);await first;
 assert.equal(h.status(),'');assert.equal(h.button().disabled,false);
 assert.equal(h.requests[0].options.signal.aborted,true);
});

test('a replaced token resets the old cooldown and unchanged auth refresh preserves it',async()=>{
 const h=harness(),first=h.click();h.answer(0);await first;
 assert.equal(h.button().disabled,true);h.repeatReady();assert.equal(h.button().disabled,true);
 h.change('account-a','replacement-session');assert.equal(h.button().disabled,false);assert.equal(h.status(),'');
 const second=h.click();assert.equal(h.requests[1].options.headers.Authorization,'Bearer replacement-session');
 h.answer(1);await second;assert.match(h.status(),/delivery is not confirmed/);
});

test('a stalled resend times out, releases controls and ignores a late response',async()=>{
 const h=harness(),first=h.click();
 h.fire(15000);await first;
 assert.equal(h.requests[0].options.signal.aborted,true);assert.equal(h.button().disabled,false);assert.match(h.status(),/not confirmed/);
 const failure=h.status();h.answer(0);await Promise.resolve();await Promise.resolve();assert.equal(h.status(),failure);
 const second=h.click();assert.equal(h.requests.length,2);h.answer(1,503);await second;
 assert.equal(h.button().disabled,false);
});

test('canonical session generation cancels replaced credentials even when account and token match',async()=>{
 const h=harness(),first=h.click();h.replaceGeneration();
 assert.equal(h.requests[0].options.signal.aborted,true);assert.equal(h.button().disabled,false);assert.equal(h.status(),'');
 h.answer(0);await first;assert.equal(h.status(),'');
 const second=h.click();h.answer(1);await second;assert.equal(h.button().disabled,true);
 h.refreshEpoch();assert.equal(h.button().disabled,true,'ordinary request epoch changes preserve the same canonical session cooldown');
 h.replaceGeneration();assert.equal(h.button().disabled,false);assert.equal(h.status(),'');
});

test('legacy auth uses the session epoch when canonical generation is unavailable',async()=>{
 const h=harness({legacy:true}),first=h.click();h.refreshEpoch();
 assert.equal(h.requests[0].options.signal.aborted,true);assert.equal(h.button().disabled,false);
 h.answer(0);await first;assert.equal(h.status(),'');
});

test('real auth core queued storage events retire a resend after an unseen switch away and back',async()=>{
 const h=harness({core:true}),first=h.click();h.queuedStorageReturn();
 assert.equal(h.requests[0].options.signal.aborted,true);assert.equal(h.button().disabled,false);
 const second=h.click();h.answer(0);await first;
 assert.equal(h.button().disabled,true);assert.match(h.status(),/Requesting/);
 h.answer(1,503);await second;assert.equal(h.button().disabled,false);assert.match(h.status(),/temporarily unavailable/);
});
