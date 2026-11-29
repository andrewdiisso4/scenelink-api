'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {installGate,issueCookie,COOKIE}=require('./gate.cjs');
const {configure}=require('./resend-verification.cjs');
const {installMailScope,bindAttempt}=require('./verification-mail-scope.cjs');
const {makeVerificationLanding}=require('./verification-landing.cjs');
const nav=require('./test-request.cjs');
const fs=require('node:fs');
const path=require('node:path');
const origin='https://scenelink-release-qa-20261123-pr55-sf75.onrender.com';
const clock=()=>Date.parse('2026-11-29T16:00:00Z');
const config={local:false,origin,databaseName:'scenelink_release_qa_20261123_pr55'};
const env=()=>({RENDER_SERVICE_ID:'srv-dc554oc9v7es7397jsu0',RENDER_EXTERNAL_URL:origin,
  ACCEPTANCE_RESEND_MODE:'one-verification',ACCEPTANCE_RESEND_KEY:'re_unit_fixture_no_external',
  ACCEPTANCE_RESEND_UNTIL:'2026-11-29T16:30:00Z',ACCEPTANCE_RESEND_RUN:'c'.repeat(32),
  ACCEPTANCE_RESEND_RECIPIENT:'info@scenelink.app'});
const message={to:'info@scenelink.app',subject:'Verify your SceneLink email',
  text:'Confirm your email to participate on SceneLink. This link expires in 24 hours: '+origin+
    '/verify-email.html#token='+'e'.repeat(64)+'\nIf you did not request this, ignore this email.'};
const mockReply=()=>new Response(JSON.stringify({id:'11111111-2222-3333-4444-555555555555'}),{headers:{'Content-Type':'application/json'}});

test('default off, refuse partial, wrong target, expired and non-owned recipients; remove secret variables',()=>{
  assert.equal(configure({},config),null);
  const base=env();delete base.ACCEPTANCE_RESEND_MODE;
  for(const e of [base,{...env(),ACCEPTANCE_RESEND_RECIPIENT:'other@scenelink.app'},{...env(),ACCEPTANCE_RESEND_UNTIL:'2026-11-29T17:01:00Z'},{...env(),RENDER_SERVICE_ID:'elsewhere'},{...env(),RENDER_EXTERNAL_URL:'https://scenelink.app'}]){
    assert.throws(()=>configure(e,config,{clock,claim:async()=>true}),/verification refused/);
    assert(!Object.keys(e).some(k=>k.startsWith('ACCEPTANCE_RESEND_')));
  }
  assert.throws(()=>configure(env(),{...config,databaseName:'wrong'},{clock,claim:async()=>true}),/verification refused/);
});
test('only approved message; durable permit precedes fixed one-shot egress',async()=>{
  const timeline=[];
  const adapter=configure(env(),config,{clock,claim:async run=>{timeline.push('claim');assert.equal(run,'c'.repeat(32));return true;},
    fetcher:async(url,opts)=>{timeline.push('send');assert.equal(url,'https://api.resend.com/emails');assert.equal(opts.redirect,'error');
      assert.equal(opts.headers['Idempotency-Key'],'scenelink-qa-verify-'+'c'.repeat(32));
      assert.deepEqual(JSON.parse(opts.body).to,[message.to]);return mockReply();}});
  for(const m of [{...message,to:'other@scenelink.app'},{...message,subject:'Welcome'},{...message,text:message.text.replace(origin,'https://scenelink.app')}])await assert.rejects(adapter.send(m));
  const results=await Promise.allSettled([adapter.send(message),adapter.send(message)]);
  assert.equal(results[0].value.ok,true);assert.equal(results[1].status,'rejected');assert.deepEqual(timeline,['claim','send']);
});
test('database refusal/expiry/provider ambiguity never retries and reconciled restarts are not ready',async()=>{
  let calls=0,now=clock();
  for(const claim of [async()=>false,async()=>{throw Error('db unavailable');},async()=>{now+=3600000;return true;}]) {
    now=clock();const a=configure(env(),config,{clock:()=>now,claim,fetcher:async()=>{calls++;return mockReply();}});
    assert.equal((await a.send(message)).ok,false);assert.equal(a.ready(),false);await assert.rejects(a.send(message));
  }
  assert.equal(calls,0); const a=configure(env(),config,{clock,claim:async()=>true,fetcher:async()=>{calls++;throw Error('ambiguous');}});
  assert.equal((await a.send(message)).ok,false);await assert.rejects(a.send(message));assert.equal(calls,1);
  const b=configure(env(),config,{clock,claim:async()=>true});await b.reconcile(async()=>true);assert.equal(b.ready(),false);
});
test('disabled mailer stays disabled outside the verification async scope including concurrent work',async()=>{
  const calls=[];const mailer={isReady:()=>false,isReadyFor:()=>false,sendMail:async()=>({skipped:true})};
  const scope=installMailScope(mailer,{ready:()=>true,send:async m=>{calls.push(m);return {ok:true};}});
  const inside=scope(async()=>{await new Promise(resolve=>setImmediate(resolve));assert.equal(mailer.isReady(),true);assert.equal(mailer.isReadyFor('signup-welcome'),false);return mailer.sendMail('verification');});
  assert.equal(mailer.isReady(),false);assert.deepEqual(await mailer.sendMail('recovery'),{skipped:true});assert.deepEqual(await inside,{ok:true});assert.deepEqual(calls,['verification']);
});
test('busy, duplicate or unbound ledger claims cannot authorize provider work',async()=>{
  const b=bindAttempt(),ids=new Set();assert.equal(await b.claim('a'.repeat(32)),false);
  b.attach({query:async({text,values})=>{const existed=ids.has(values[0]);if(text.startsWith('SELECT'))return {rowCount:Number(existed)};ids.add(values[0]);return {rowCount:Number(!existed)};}});
  assert.equal(await b.claim('b'.repeat(32)),true);assert.equal(await b.isClaimed('b'.repeat(32)),true);
  assert.equal(await b.claim('b'.repeat(32)),false);assert.equal(await b.claim('malformed'),false);
});
test('inbox landing from another origin contains no token, account or data; POST still needs gate',async t=>{
  const app=express(),conf={accessSecret:'unit fixture access key'.repeat(2),environmentId:'test'};
  const js=fs.readFileSync(path.join(__dirname,'../../web/frontend/js/sl-email-verification.js'),'utf8');
  installGate(app,conf,{verificationLanding:makeVerificationLanding(js)});
  app.post('/api/auth/verification/confirm',(req,res)=>res.sendStatus(204));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  conf.origin='http://127.0.0.1:'+server.address().port;
  const base=conf.origin,headers={'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'};
  const landing=await nav(base+'/verify-email.html',headers);
  assert.equal(landing.status,200);const html=await landing.text();assert.match(html,/Confirm your SceneLink test email/);
  assert.doesNotMatch(html,/info@scenelink|qa\.admin|fixture password/i);
  assert.equal((await nav(base+'/verify-email.html?x=1',headers)).status,403);
  const post=(headers={})=>fetch(base+'/api/auth/verification/confirm',{method:'POST',headers});
  assert.equal((await post({Origin:base})).status,401);
  const Cookie=COOKIE+'='+issueCookie(conf);
  assert.equal((await post({Origin:'https://webmail.example.invalid',Cookie})).status,403);
  assert.equal((await post({Origin:base,Cookie})).status,204);
});
