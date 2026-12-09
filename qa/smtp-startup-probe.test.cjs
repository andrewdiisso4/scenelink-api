'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createStartupProbe,classify}=require('../src/services/smtp-startup-probe');

function fixture({flag='true',secure=false, configured=true, error}={}) {
  const lines=[], stats={created:0, verified:0, closed:0};
  const add=s=>lines.push(s);
  const run=createStartupProbe({
    env:{SMTP_VERIFY_ON_STARTUP:flag}, logger:{info:add,warn:add},
    buildOptions:()=>configured ? {secure,host:'private-host.example',auth:{user:'private-user@example.com',pass:'private-password'}} : null,
    createTransport:options=>{
      stats.created++; stats.options=options;
      return {
        async verify(){stats.verified++;if(error) throw error;},
        sendMail(){assert.fail('Verification must never send email');},
        close(){stats.closed++;},
      };
    },
  });
  return {run,lines,stats};
}

test('opt-in exact flag only',async()=>{
  const x=fixture({flag:'1'});
  await x.run();
  assert.equal(x.stats.created,0);
  assert.deepEqual(x.lines,[]);
});
test('one authenticated verify, no mail, even under concurrent repeat invocation',async()=>{
  const x=fixture();
  await Promise.all([x.run(),x.run(),x.run()]);
  assert.equal(x.stats.created,1);
  assert.equal(x.stats.verified,1);
  assert.equal(x.stats.closed,1);
  assert.equal(x.stats.options.requireTLS,true);
  assert.equal(x.stats.options.debug,false);
  assert.match(x.lines[0],/SMTP auth ok/);
  assert.doesNotMatch(x.lines[0],/private-/);
});
test('existing implicit TLS is preserved',async()=>{
  const x=fixture({secure:true});
  await x.run();
  assert.equal(x.stats.options.secure,true);
  assert.equal(x.stats.options.requireTLS,false);
});
test('not configured does not attempt auth',async()=>{
  const x=fixture({configured:false});
  await x.run();
  assert.equal(x.stats.created,0);
  assert.match(x.lines[0],/skipped/);
});
test('auth failure emits only allowlisted code and numeric response',async()=>{
  const x=fixture({error:Object.assign(new Error('provider said private-password private-user@example.com'),{
    code:'EAUTH',responseCode:535,command:'AUTH LOGIN',response:'raw private SMTP reply',
  })});
  await x.run();
  assert.equal(x.stats.closed,1);
  assert.deepEqual(x.lines,['[smtp-startup] verify failed stage=authentication code=EAUTH response=535']);
});
test('connection/DNS/TLS and unknown errors cannot inject free text',()=>{
  assert.deepEqual(classify({code:'ETIMEDOUT',command:'CONN'}),{stage:'connection',code:'ETIMEDOUT',response:null});
  assert.equal(classify({code:'EDNS'}).stage,'dns');
  assert.equal(classify({code:'ESOCKET',command:'STARTTLS'}).stage,'tls');
  assert.deepEqual(classify({code:'name@example.com',command:'password',responseCode:'535 rejected'}),
    {stage:'unknown',code:'UNKNOWN',response:null});
});
