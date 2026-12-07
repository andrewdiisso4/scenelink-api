'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const {resolve} = require('../src/services/mail-identity');
const {create} = require('../src/services/resend-signup');

// All SMTP evidence below is compiled by Nodemailer's in-memory transport.
// No socket, provider credentials, inbox delivery or external requests are used.
function loadMailer(t, overrides = {}) {
  const env = {
    EMAIL_PROVIDER:'smtp', SMTP_HOST:'smtp.example.invalid', SMTP_PORT:'587', SMTP_SECURE:'false',
    SMTP_USER:'fictional-api-login', SMTP_PASS:'fictional-password',
    FROM_EMAIL:'sender@example.invalid', FROM_NAME:'SceneLink', SUPPORT_EMAIL:'support@example.invalid',
    CONTACT_FORWARD_TO:'team@example.invalid', APP_BASE_URL:'https://scenelink.app',
    SIGNUP_MAIL_TRANSPORT:undefined, RESEND_SIGNUP_API_KEY:undefined,
    RESEND_SIGNUP_WELCOME_NOT_BEFORE:undefined, ACCEPTANCE_MODE:undefined,
    ...overrides,
  };
  const original = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
  for (const [key,value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const path = require.resolve('../src/services/mailer');
  delete require.cache[path];
  t.after(() => {
    for (const [key,value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    delete require.cache[path];
  });
  return require(path);
}

function offlineSmtp(t) {
  const transport = nodemailer.createTransport({streamTransport:true,buffer:true,disableFileAccess:true,disableUrlAccess:true});
  const configurations = [], messages = [];
  t.after(() => transport.close());
  t.mock.method(nodemailer,'createTransport',config => {
    configurations.push(config);
    return {sendMail:async message => {
      const compiled = await transport.sendMail(message);
      messages.push({input:message,envelope:compiled.envelope,raw:compiled.message.toString()});
      return {accepted:compiled.envelope.to,messageId:compiled.messageId};
    }};
  });
  t.mock.method(globalThis,'fetch',async () => assert.fail('No provider HTTP permitted'));
  return {configurations,messages};
}

const message = {to:'recipient@example.invalid',subject:'Fictional identity check',text:'Offline fixture only.',privateLog:true};
const resendEnv = {SIGNUP_MAIL_TRANSPORT:'resend',RESEND_SIGNUP_API_KEY:'re_fictional_identity',
  RESEND_SIGNUP_WELCOME_NOT_BEFORE:'2026-11-28T00:00:00Z',SUPPORT_EMAIL:'support@example.invalid'};
const signup = {...message,to:{address:message.to},purpose:'signup-welcome'};

test('identity defaults stay compatible and never use the SMTP login as the support inbox', () => {
  assert.deepEqual(resolve({}), {fromEmail:'info@scenelink.app',fromName:'SceneLink',
    supportEmail:'info@scenelink.app',contactForwardTo:'info@scenelink.app'});
  const values = resolve({SMTP_USER:'fictional-api-login',FROM_EMAIL:'sender@example.invalid',
    SUPPORT_EMAIL:'public@example.invalid',CONTACT_FORWARD_TO:'private@example.invalid'});
  assert.equal(values.fromEmail,'sender@example.invalid');
  assert.equal(values.supportEmail,'public@example.invalid');
  assert.equal(values.contactForwardTo,'private@example.invalid');
  assert.equal(resolve({SMTP_USER:'legacy@example.invalid'}).fromEmail,'legacy@example.invalid');
  assert.equal(resolve({SUPPORT_EMAIL:'public@example.invalid'}).contactForwardTo,'public@example.invalid');
});

test('SMTP compiles independent sender/auth, configured default Reply-To and explicit customer Reply-To', async t => {
  const {configurations,messages} = offlineSmtp(t);
  const mailer = loadMailer(t,{FROM_NAME:'SceneLink "Support", Boston'});
  assert.equal(mailer.isReady(),true);
  assert.equal((await mailer.sendMail(message)).ok,true);
  assert.equal((await mailer.sendMail({...message,to:mailer.CONTACT_FORWARD_TO,replyTo:'customer+help@example.invalid'})).ok,true);
  assert.equal((await mailer.sendMail({...message,from:'alerts@example.invalid',fromName:'SceneLink Alerts',replyTo:'replies@example.invalid'})).ok,true);
  assert.equal(configurations.length,1);
  assert.deepEqual(configurations[0].auth,{user:'fictional-api-login',pass:'fictional-password'});
  assert.deepEqual(messages.map(row => row.envelope.from),['sender@example.invalid','sender@example.invalid','alerts@example.invalid']);
  assert.deepEqual(messages[1].envelope.to,['team@example.invalid']);
  assert.match(messages[0].raw,/^Reply-To: support@example\.invalid\r?$/m);
  assert.match(messages[1].raw,/^Reply-To: customer\+help@example\.invalid\r?$/m);
  assert.match(messages[2].raw,/^Reply-To: replies@example\.invalid\r?$/m);
  assert.deepEqual(messages[0].input.from,{name:'SceneLink "Support", Boston',address:'sender@example.invalid'});
  for (const row of messages) assert.doesNotMatch(row.raw,/fictional-api-login|fictional-password|info@scenelink/);
});

test('legacy SMTP sender fallback and existing support default still compile', async t => {
  const {messages} = offlineSmtp(t);
  const mailer = loadMailer(t,{FROM_EMAIL:undefined,SMTP_USER:'legacy@example.invalid',SUPPORT_EMAIL:undefined,CONTACT_FORWARD_TO:undefined});
  assert.equal((await mailer.sendMail(message)).ok,true);
  assert.equal(messages[0].envelope.from,'legacy@example.invalid');
  assert.match(messages[0].raw,/^Reply-To: info@scenelink\.app\r?$/m);
  assert.equal(mailer.CONTACT_FORWARD_TO,'info@scenelink.app');
});

test('SMTP refuses malformed effective identity fields before transport without disabling readiness', async t => {
  const {messages} = offlineSmtp(t);
  const mailer = loadMailer(t);
  const invalid = ['not-a-mailbox','a@example.invalid,b@example.invalid','a@example.invalid; b@example.invalid',
    'Name <a@example.invalid>','a@example.invalid\r\nBcc: b@example.invalid',
    'a@example.invalid\0','a@example.invalid\x7f',['a@example.invalid'],{address:'a@example.invalid'}];
  for (const value of invalid) {
    for (const field of ['from','replyTo']) {
      assert.deepEqual(await mailer.sendMail({...message,[field]:value}),{ok:false,error:'Mail identity is invalid'});
    }
  }
  assert.deepEqual(await mailer.sendMail({...message,fromName:'SceneLink\nBcc: b@example.invalid'}),{ok:false,error:'Mail identity is invalid'});
  assert.equal(mailer.isReady(),true);
  assert.equal(messages.length,0);
  assert.equal((await mailer.sendMail({...message,from:' sender@example.invalid ',replyTo:' customer@example.invalid '})).ok,true);
  assert.equal(messages[0].envelope.from,'sender@example.invalid');
  assert.match(messages[0].raw,/^Reply-To: customer@example\.invalid\r?$/m);
});

test('invalid configured identities do not throw at startup or change configured SMTP readiness', async t => {
  for (const configuration of [
    {SUPPORT_EMAIL:'a@example.invalid,b@example.invalid'},
    {SUPPORT_EMAIL:'a@example.invalid\nBcc: b@example.invalid'},
    {FROM_EMAIL:'not-a-mailbox'},
    {FROM_EMAIL:undefined,SMTP_USER:'fictional-api-login'},
  ]) await t.test(Object.keys(configuration).join('/'),async t => {
    const {messages} = offlineSmtp(t);
    const mailer = loadMailer(t,configuration);
    assert.equal(mailer.isReady(),true);
    assert.deepEqual(await mailer.sendMail(message),{ok:false,error:'Mail identity is invalid'});
    assert.equal(messages.length,0);
  });
});

test('optional Resend uses the shared support/default or explicit Reply-To while keeping its fixed sender', async () => {
  const requests = [];
  const client = create({env:{...resendEnv,FROM_EMAIL:'different@example.invalid',SMTP_USER:'fictional-login'},
    fetcher:async (url,options) => {requests.push({url,options,body:JSON.parse(options.body)});return {ok:true,json:async()=>({id:'fictional'})};}});
  for (const purpose of ['signup-welcome','newsletter-confirm']) assert.equal((await client.send({...signup,purpose})).ok,true);
  assert.equal((await client.send({...signup,replyTo:'customer@example.invalid',from:'ignored@example.invalid'})).ok,true);
  assert.deepEqual(requests.map(row => row.body.reply_to),['support@example.invalid','support@example.invalid','customer@example.invalid']);
  for (const row of requests) {
    assert.equal(row.url,'https://api.resend.com/emails');
    assert.equal(row.options.redirect,'error');
    assert.equal(row.body.from,'SceneLink <hello@mail.scenelink.app>');
    assert.deepEqual(row.body.to,[message.to]);
  }
});

test('Resend rejects invalid Reply-To before egress without broadening purposes, readiness or fallback', async t => {
  let smtpCalls=0,providerCalls=0;
  t.mock.method(nodemailer,'createTransport',() => ({sendMail:async()=>{smtpCalls++;throw Error('SMTP must not be used');}}));
  t.mock.method(globalThis,'fetch',async () => {providerCalls++;throw Error('Provider must not be used');});
  const mailer = loadMailer(t,{...resendEnv,SUPPORT_EMAIL:'a@example.invalid,b@example.invalid'});
  assert.equal(mailer.isReady(),true);
  assert.equal(mailer.isReadyFor('signup-welcome'),true);
  assert.deepEqual(await mailer.sendMail(signup),{ok:false,error:'Mail identity is invalid'});
  for (const replyTo of ['a@example.invalid\r\nBcc: b@example.invalid','a@example.invalid;b@example.invalid',['a@example.invalid']]) {
    assert.deepEqual(await mailer.sendMail({...signup,replyTo}),{ok:false,error:'Mail identity is invalid'});
  }
  const scoped=create({env:resendEnv,fetcher:async()=>assert.fail('Unsupported purpose cannot send')});
  for (const purpose of ['account-verify','password-reset','contact','campaign']) {
    assert.equal(scoped.ready(purpose),false);
    assert.equal((await scoped.send({...signup,purpose})).reason,'mailer-not-ready');
  }
  assert.equal(smtpCalls,0);
  assert.equal(providerCalls,0);
});

test('configuring identity alone cannot enable SMTP or Resend', async t => {
  let transports=0;
  t.mock.method(nodemailer,'createTransport',() => {transports++;assert.fail('Disabled transport must stay disabled');});
  t.mock.method(globalThis,'fetch',async()=>assert.fail('No external mail permitted'));
  const mailer = loadMailer(t,{EMAIL_PROVIDER:'disabled',SMTP_HOST:undefined,SMTP_USER:undefined,SMTP_PASS:undefined});
  assert.equal(mailer.isReady(),false);
  assert.equal(mailer.isReadyFor('signup-welcome'),false);
  assert.equal((await mailer.sendMail(message)).reason,'mailer-not-ready');
  const scoped=create({env:{SUPPORT_EMAIL:'support@example.invalid'},fetcher:async()=>assert.fail('Identity is not transport configuration')});
  assert.equal(scoped.ready('signup-welcome'),false);
  assert.equal((await scoped.send(signup)).reason,'mailer-not-ready');
  assert.equal(transports,0);
});
