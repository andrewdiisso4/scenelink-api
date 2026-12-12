'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const jwt=require('jsonwebtoken');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {makeAuth}=require('../src/launch/session');

async function start(t, mailer) {
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE users(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL, password_hash text,
      username text UNIQUE, display_name text, avatar_url text, bio text, neighborhood text,
      city text DEFAULT 'Boston', role text DEFAULT 'user', created_at timestamptz DEFAULT NOW(),
      updated_at timestamptz DEFAULT NOW(), auth_version int DEFAULT 0, is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false, is_private boolean DEFAULT false, allow_messages text DEFAULT 'friends',
      profile_revision int DEFAULT 1, social_links jsonb DEFAULT '[]', discoverable boolean DEFAULT true,
      show_achievements boolean DEFAULT true, share_read_receipts boolean DEFAULT false,
      saved_visibility text NOT NULL DEFAULT 'private', visits_visibility text NOT NULL DEFAULT 'public',
      email_verified_at timestamptz, verified_email text);
    CREATE TABLE email_verification_tokens(
      token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email text NOT NULL, created_at timestamptz NOT NULL DEFAULT NOW(), expires_at timestamptz NOT NULL,
      consumed_at timestamptz);
    CREATE TABLE signup_welcome_emails(user_id uuid PRIMARY KEY, recipient_hash text);
  `);
  const pool={query:(sql,values)=>db.query(sql,values), connect:async()=>({query:(sql,values)=>db.query(sql,values), release(){}})};
  const auth=makeAuth({jwt, pool, secret:randomBytes(48).toString('hex')});
  const {install}=require('../src/launch/identity');
  const router=express.Router();
  install({
    router, pool, auth, bcrypt:require('bcryptjs'), mailer,
    write:(req,res,next)=>next(), authLimit:(req,res,next)=>next(), resetLimit:(req,res,next)=>next(),
    env:{APP_BASE_URL:'https://scenelink.test', NODE_ENV:'test'},
    welcome:{enqueue:async()=>{}, kick(){}},
  });
  const app=express();
  app.use(express.json());
  app.use('/api', router);
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  return {db, base:'http://127.0.0.1:'+server.address().port};
}

async function signup(base) {
  const response=await fetch(base+'/api/auth/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    email:'new-person@example.invalid', username:'new_person', display_name:'New Person', password:'local-test-password',
  })});
  const body=await response.json();
  return {response, body};
}

test('signup sends a verification email without failing when SMTP blips', async t => {
  const sent=[];
  let fail=false;
  const mailer={
    isReady:()=>true,
    verificationEmail:({verifyUrl})=>({subject:'Verify your SceneLink email', text:'Confirm your email to participate on SceneLink. This link expires in 24 hours: '+verifyUrl}),
    sendMail:async message=>{if(fail) throw new Error('smtp blip'); sent.push(message); return {ok:true};},
  };
  const {db, base}=await start(t, mailer);
  const first=await signup(base);
  assert.equal(first.response.status, 201);
  assert.equal(first.body.user.email_verified, false);
  assert.equal(first.body.verification_required, true);
  assert.equal(first.body.verification_delivery, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'new-person@example.invalid');
  assert.match(sent[0].text, /https:\/\/scenelink\.test\/verify-email\.html#token=[a-f0-9]{64}/);
  const open=(await db.query('SELECT count(*)::int n FROM email_verification_tokens WHERE consumed_at IS NULL')).rows[0].n;
  assert.equal(open, 1);
  await db.query("UPDATE users SET email='other@example.invalid' WHERE email='new-person@example.invalid'");
  fail=true;
  const second=await fetch(base+'/api/auth/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    email:'second-person@example.invalid', username:'second_person', display_name:'Second Person', password:'local-test-password',
  })});
  const secondBody=await second.json();
  assert.equal(second.status, 201);
  assert.equal(secondBody.verification_delivery, 'failed');
  assert.equal((await db.query("SELECT count(*)::int n FROM email_verification_tokens WHERE email='second-person@example.invalid' AND consumed_at IS NULL")).rows[0].n, 0);
});

test('signup does not queue a verification token when the mailer is not ready', async t => {
  const mailer={isReady:()=>false, sendMail:async()=>{throw new Error('must not send');}, verificationEmail:()=>({})};
  const {db, base}=await start(t, mailer);
  const result=await signup(base);
  assert.equal(result.response.status, 201);
  assert.equal(result.body.verification_delivery, 'unavailable');
  assert.equal((await db.query('SELECT count(*)::int n FROM email_verification_tokens')).rows[0].n, 0);
});
