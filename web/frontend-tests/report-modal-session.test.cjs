'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const target='00000000-0000-4000-8000-000000000010';
function fixture(t){
  const dom=new JSDOM('<main></main>',{url:'https://fictional.invalid/messages',runScripts:'outside-only'}),w=dom.window;
  t.after(()=>w.close());const calls=[],toasts=[];w.console.log=()=>{};w.SLToast=message=>toasts.push(message);
  // Actual controllers with held fictional HTTP replies; no external requests.
  w.fetch=(url,opts)=>new Promise(resolve=>calls.push({url,opts,reply(data,status=200){resolve({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data),json:async()=>data});}}));
  for(const name of ['sl-auth-core.js','sl-api.js','sl-report-modal.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/js',name),'utf8'));
  function signIn(id){w.localStorage.setItem('sl_jwt_token','fictional-'+id);w.localStorage.setItem('sl_user_cache',JSON.stringify({user:{id}}));w.dispatchEvent(new w.StorageEvent('storage',{key:'sl_jwt_token'}));}
  const $=id=>w.document.getElementById(id);
  function open(label='this message'){
    w.SLReportModal.open('message',target,{label});return $('slReportOverlay');
  }
  function draft(value='Fictional private report context'){$('slRepDetails').value=value;w.document.querySelector('[data-k=harassment]').click();}
  signIn('A');return{w,calls,toasts,signIn,$,open,draft};
}

for(const change of ['account','logout','storage.clear'])test('report draft is wiped and dismissed on '+change,async t=>{
  const f=fixture(t);f.w.document.body.style.overflow='clip';f.open();f.draft();
  const input=f.$('slRepDetails'),submit=f.$('slRepSubmit');
  if(change==='account')f.signIn('B');
  else if(change==='storage.clear'){f.w.localStorage.clear();f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:null}));}
  else {const logout=f.w.SLAuth.logout({reload:false});f.calls[0].reply({ok:true,revoked:true});await logout;}
  assert.equal(input.value,'');assert.equal(f.$('slReportOverlay'),null);assert.equal(f.w.document.body.style.overflow,'clip');
  const before=f.calls.length;submit.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true}));assert.equal(f.calls.length,before,'A detached stale form cannot submit as the next account');
  assert.deepEqual(f.toasts,[]);
});
for(const event of ['sl-auth-changed','sl-auth-ready','sl-auth-change'])test('redundant same-account '+event+' preserves its current report draft',t=>{
  const f=fixture(t),modal=f.open();f.draft();f.w.dispatchEvent(new f.w.Event(event));f.w.document.dispatchEvent(new f.w.Event(event));
  assert.equal(f.$('slReportOverlay'),modal);assert.equal(f.$('slRepDetails').value,'Fictional private report context');assert.equal(f.w.document.body.style.overflow,'hidden');
});
for(const status of [200,503])test('old report '+status+' cannot toast, alter controls or unlock a newer account dialog',async t=>{
  const f=fixture(t);f.w.document.body.style.overflow='clip';f.open();f.draft();f.$('slRepSubmit').click();
  assert.equal(f.calls[0].opts.headers.Authorization,'Bearer fictional-A');f.signIn('B');
  const current=f.open('current account message');f.draft('Fictional B draft');
  f.calls[0].reply(status===200?{report:{id:target,status:'pending'}}:{error:'Fictional old failure'},status);await tick();
  assert.equal(f.$('slReportOverlay'),current);assert.equal(f.$('slRepDetails').value,'Fictional B draft');assert.equal(f.$('slRepSubmit').disabled,false);
  assert.equal(f.w.document.body.style.overflow,'hidden');assert.equal(f.$('slRepErr').textContent,'');assert.deepEqual(f.toasts,[]);
  f.$('slRepCancel').click();assert.equal(f.w.document.body.style.overflow,'clip');
});
test('observed account switch away and back cannot revive an earlier report form or completion',async t=>{
  const f=fixture(t);f.open();f.draft();const oldInput=f.$('slRepDetails'),oldButton=f.$('slRepSubmit');oldButton.click();
  f.signIn('B');f.signIn('A');const modal=f.open('fresh report');f.draft('Fresh fictional A draft');
  oldButton.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true}));assert.equal(f.calls.length,1);assert.equal(oldInput.value,'');
  f.calls[0].reply({already_reported:true});await tick();assert.equal(f.$('slReportOverlay'),modal);assert.equal(f.$('slRepDetails').value,'Fresh fictional A draft');assert.deepEqual(f.toasts,[]);
});
test('replacement in the same account ignores the old response and keeps its scroll ownership',async t=>{
  const f=fixture(t);f.w.document.body.style.overflow='auto';f.open();f.draft();const oldInput=f.$('slRepDetails');f.$('slRepSubmit').click();
  const current=f.open('replacement report');assert.equal(oldInput.value,'');f.calls[0].reply({report:{id:target}});await tick();
  assert.equal(f.$('slReportOverlay'),current);assert.equal(f.w.document.body.style.overflow,'hidden');assert.deepEqual(f.toasts,[]);
  f.$('slRepCancel').click();assert.equal(f.w.document.body.style.overflow,'auto');
});
test('duplicate pending submits coalesce, a current failure keeps the draft, and explicit retry succeeds',async t=>{
  const f=fixture(t);f.open();f.draft();const submit=f.$('slRepSubmit');submit.click();submit.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true}));
  assert.equal(f.calls.length,1);assert.equal(submit.disabled,true);
  f.calls[0].reply({error:'Fictional service unavailable'},503);await tick();assert.equal(submit.disabled,false);assert.equal(f.$('slRepDetails').value,'Fictional private report context');
  assert.match(f.$('slRepErr').textContent,/unavailable/);assert.deepEqual(f.toasts,[]);
  submit.click();assert.equal(f.calls.length,2);const input=f.$('slRepDetails');f.calls[1].reply({report:{id:target,status:'pending'}},201);await tick();
  assert.equal(f.$('slReportOverlay'),null);assert.equal(input.value,'');assert.deepEqual(f.toasts,['Report submitted. Our team will review it shortly.']);
});
test('server session invalidation closes the report and clears its private draft',async t=>{
  const f=fixture(t);f.open();f.draft();const input=f.$('slRepDetails');f.$('slRepSubmit').click();
  f.calls[0].reply({error:'Session expired',code:'AUTH_SESSION_INVALID'},401);await tick();
  assert.equal(f.w.SLAuth.token(),'');assert.equal(input.value,'');assert.equal(f.$('slReportOverlay'),null);assert.deepEqual(f.toasts,[]);
});
