'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PGlite}=require('@electric-sql/pglite');
const {makeAuth}=require('../src/launch/session');
const media=require('../src/launch/media');
const lifecycle=require('../src/services/media-lifecycle');
const cloudinary=require('../src/services/cloudinary-media');

test('media attachment rechecks current account and profile after provider work',async t=>{
 // Real HTTP/JWT/route/SQL with fictional accounts and a simulated provider.
 // Embedded PostgreSQL proves the interleavings below, not native lock contention
 // or external delivery/deletion of a provider object.
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE users(
  id uuid PRIMARY KEY,email text NOT NULL,role text DEFAULT 'user',auth_version int NOT NULL DEFAULT 0,
  is_active boolean DEFAULT true,is_suspended boolean DEFAULT false,is_private boolean DEFAULT true,
  allow_messages text DEFAULT 'friends',email_verified_at timestamptz,verified_email text,
  avatar_url text,profile_revision int NOT NULL DEFAULT 1,updated_at timestamptz DEFAULT now()
 );
 CREATE TABLE auth_revocations(token_hash char(64) PRIMARY KEY,user_id uuid REFERENCES users(id) ON DELETE CASCADE,expires_at timestamptz);
 CREATE TABLE media_assets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url text NOT NULL,thumb_url text,mime_type text,width int,height int,bytes int,kind text NOT NULL);
 CREATE TABLE launch_schema_versions(version text PRIMARY KEY);
 CREATE TABLE user_deletions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid);`);
 await db.exec(fs.readFileSync(path.join(__dirname,'../migrations/022_durable_media_cleanup.sql'),'utf8'));
 let rejectAvatarWrite=false,providerCalls=0,onProvider;
 const query=(sql,values)=>{
  if(rejectAvatarWrite&&sql.startsWith('UPDATE users SET avatar_url='))throw Error('Synthetic avatar write failure');
  return db.query(sql,values);
 };
 const pool={query,connect:async()=>({query,release(){}})};
 const auth=makeAuth({jwt,pool,secret:randomBytes(48).toString('hex')});
 const env={CLOUDINARY_URL:'cloudinary://fixture-key:fixture-secret@fixturecloud',CLOUDINARY_UPLOAD_PRESET:'fixture-preset',MEDIA_UPLOADS_ENABLED:'true',MEDIA_CLEANUP_ENABLED:'true'};
 const app=express(),router=express.Router();app.use(express.json({limit:'6mb'}));
 media.install({router,pool,auth,write:(req,res,next)=>next(),env,fetchImpl:async(url,options)=>{
  providerCalls++;assert.equal(url,'https://api.cloudinary.com/v1_1/fixturecloud/image/upload');
  const publicId=options.body.get('public_id');
  const extra=onProvider?await onProvider(publicId.split('/')[1]):{};
  const context=Object.fromEntries(options.body.get('context').split('|').map(x=>x.split('=')));
  assert.equal((await db.query('SELECT state FROM media_upload_intents WHERE id=$1',[context.scenelink_intent])).rows[0].state,'uploading','Intent commits before provider request');
  return new Response(JSON.stringify({asset_id:randomBytes(16).toString('hex'),public_id:publicId,resource_type:'image',type:'upload',context:{custom:context},format:'webp',width:64,height:64,bytes:128,moderation:[{status:'approved'}],
   secure_url:'https://res.cloudinary.com/fixturecloud/image/upload/v1/'+publicId+'.webp',...extra}),{status:200,headers:{'Content-Type':'application/json'}});
 }});
 app.use('/api',router);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const base='http://127.0.0.1:'+server.address().port+'/api';
 const image='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10,1,2,3,4]).toString('base64');
 async function owner(verified=true){
  const id=randomUUID(),email=id+'@example.invalid';
  await db.query('INSERT INTO users(id,email,email_verified_at,verified_email) VALUES($1,$2,$3,$4)',[id,email,verified?new Date():null,verified?email:null]);
  return{id,token:auth.generateToken({id,role:'user',auth_version:0})};
 }
 async function upload(account,body={kind:'avatar',data:image,revision:1}){
  const response=await fetch(base+'/media/upload',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+account.token},body:JSON.stringify(body)});
  return{status:response.status,data:await response.json()};
 }
 async function saved(account){return(await db.query('SELECT avatar_url,profile_revision FROM users WHERE id=$1',[account.id])).rows[0];}
 async function count(account){return(await db.query('SELECT count(*)::int n FROM media_assets WHERE owner_id=$1',[account.id])).rows[0].n;}

 await t.test('confirmed avatar and asset commit together and advance the saved revision',async()=>{
  const account=await owner(),response=await upload(account);
  assert.equal(response.status,201);assert.equal(response.data.asset.kind,'avatar');assert(response.data.asset.id);
  assert.deepEqual(await saved(account),{avatar_url:response.data.asset.url,profile_revision:2});assert.equal(await count(account),1);
 });
 await t.test('existing upload clients without revision remain compatible; post photos do not alter avatars',async()=>{
  const account=await owner(),avatar=await upload(account,{kind:'avatar',data:image});assert.equal(avatar.status,201);
  const post=await upload(account,{kind:'post',data:image});assert.equal(post.status,201);assert.equal(post.data.asset.kind,'post');
  assert.deepEqual(await saved(account),{avatar_url:avatar.data.asset.url,profile_revision:2});assert.equal(await count(account),2);
 });
 await t.test('invalid avatar revisions stop before contacting the provider',async()=>{
  const account=await owner(),before=providerCalls;
  for(const revision of [null,0,'1',1.5])assert.equal((await upload(account,{kind:'avatar',data:image,revision})).status,400);
  assert.equal(providerCalls,before);assert.equal(await count(account),0);
 });
 for(const scenario of ['deleted','disabled','suspended','auth version changed','token revoked'])await t.test(scenario+' during provider work prevents attachment',async()=>{
  const account=await owner();
  onProvider=async id=>{
   assert.equal(id,account.id);
   if(scenario==='deleted')await db.query('DELETE FROM users WHERE id=$1',[id]);
   if(scenario==='disabled')await db.query('UPDATE users SET is_active=false WHERE id=$1',[id]);
   if(scenario==='suspended')await db.query('UPDATE users SET is_suspended=true WHERE id=$1',[id]);
   if(scenario==='auth version changed')await db.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[id]);
   if(scenario==='token revoked')await db.query("INSERT INTO auth_revocations(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 day')",[createHash('sha256').update(account.token).digest('hex'),id]);
   return{};
  };
  let response;try{response=await upload(account);}finally{onProvider=null;}
  assert.equal(response.status,401);assert.equal(response.data.code,'SESSION_REVOKED');assert.equal(await count(account),0);
  if(scenario!=='deleted')assert.deepEqual(await saved(account),{avatar_url:null,profile_revision:1});
 });
 await t.test('a profile edit during upload keeps its newer photo and rejects the stale attachment',async()=>{
  const account=await owner();
  onProvider=async id=>{await db.query("UPDATE users SET avatar_url='https://example.invalid/newer.webp',profile_revision=2 WHERE id=$1",[id]);return{};};
  let response;try{response=await upload(account);}finally{onProvider=null;}
  assert.equal(response.status,409);assert.equal(response.data.code,'STALE_PROFILE');assert.equal(await count(account),0);
  assert.deepEqual(await saved(account),{avatar_url:'https://example.invalid/newer.webp',profile_revision:2});
 });
 await t.test('a failed avatar update rolls back the inserted asset',async()=>{
  const account=await owner();rejectAvatarWrite=true;
  let response;try{response=await upload(account);}finally{rejectAvatarWrite=false;}
  assert.equal(response.status,500);assert.equal(await count(account),0);assert.deepEqual(await saved(account),{avatar_url:null,profile_revision:1});
  const intent=(await db.query('SELECT state,provider_settled,provider_asset_id FROM media_upload_intents WHERE owner_id=$1',[account.id])).rows[0];
  assert.equal(intent.state,'cleanup_pending');assert.equal(intent.provider_settled,true);assert(intent.provider_asset_id);
  assert.equal((await db.query('SELECT reason FROM media_cleanup_jobs j JOIN media_upload_intents i ON i.id=j.intent_id WHERE i.owner_id=$1',[account.id])).rows[0].reason,'attachment_failed');
 });
 for(const kind of ['avatar','post'])for(const [label,moderation]of [
  ['missing',undefined],['empty',[]],['pending',[{status:'pending'}]],['rejected',[{status:'rejected'}]],
  ['unknown',[{status:'unexpected'}]],['partly approved',[{status:'approved'},{status:'pending'}]]
 ])await t.test(label+' moderation never attaches '+kind+' photos and retains cleanup authority',async()=>{
  const account=await owner();onProvider=async()=>({moderation});
  let response;try{response=await upload(account,{kind,data:image,...(kind==='avatar'?{revision:1}:{})});}finally{onProvider=null;}
  assert.equal(response.status,202);assert.equal(response.data.pending_review,true);assert.equal(response.data.cleanup_pending,true);
  assert.equal(response.data.asset,undefined);assert.equal(response.data.url,undefined);assert.doesNotMatch(JSON.stringify(response.data),/res\.cloudinary\.com/);
  assert.equal(await count(account),0);assert.deepEqual(await saved(account),{avatar_url:null,profile_revision:1});
  const intent=(await db.query('SELECT * FROM media_upload_intents WHERE owner_id=$1',[account.id])).rows[0];
  assert.equal(intent.kind,kind);assert.equal(intent.state,'cleanup_pending');assert.equal(intent.cancel_requested,true);
  assert.equal(intent.provider_settled,true);assert(intent.verified_at);assert(intent.provider_asset_id);
  const job=(await db.query('SELECT reason,state FROM media_cleanup_jobs WHERE intent_id=$1',[intent.id])).rows[0];
  assert.deepEqual(job,{reason:'moderation',state:'pending'});
  if(label==='missing'||label==='empty'){
   let attempts=0;const immutable=intent.provider_asset_id;
   const adapter=cloudinary.create({config:cloudinary.provider(env),fetchImpl:async(url,options)=>{
    attempts++;assert.equal(url,'https://api.cloudinary.com/v1_1/fixturecloud/image/destroy');
    assert.equal(options.body.get('asset_id'),immutable);assert.equal(options.body.has('public_id'),false);
    return new Response(JSON.stringify(attempts===1?{error:{message:'Fictional retry'}}:{result:'ok'}),{status:attempts===1?503:200,headers:{'Content-Type':'application/json'}});
   }});
   const worker=lifecycle.worker({pool,adapter,enabled:true,intentIds:[intent.id]});
   assert.deepEqual(await worker.runOne(),{status:'pending',reason:'provider_rejected'});
   const retry=(await db.query('SELECT state,attempts,last_error FROM media_cleanup_jobs WHERE intent_id=$1',[intent.id])).rows[0];
   assert.deepEqual(retry,{state:'pending',attempts:1,last_error:'provider_rejected'});
   await db.query("UPDATE media_cleanup_jobs SET available_at=NOW()-INTERVAL '1 second' WHERE intent_id=$1",[intent.id]);
   assert.deepEqual(await worker.runOne(),{status:'complete'});assert.equal(attempts,2);
   const cleaned=(await db.query('SELECT state,owner_id,public_id,ownership_token,provider_asset_id FROM media_upload_intents WHERE id=$1',[intent.id])).rows[0];
   assert.deepEqual(cleaned,{state:'cleaned',owner_id:null,public_id:null,ownership_token:null,provider_asset_id:null});
   assert.equal(await count(account),0);assert.deepEqual(await saved(account),{avatar_url:null,profile_revision:1});
  }
 });
 await t.test('an explicit approved retry attaches a separate intent while cleanup of the unreported upload preserves it',async()=>{
  const account=await owner();onProvider=async()=>({moderation:undefined});
  let first;try{first=await upload(account);}finally{onProvider=null;}
  assert.equal(first.status,202);assert.equal(await count(account),0);
  const old=(await db.query('SELECT * FROM media_upload_intents WHERE owner_id=$1',[account.id])).rows[0];
  const retry=await upload(account);assert.equal(retry.status,201);
  const current=(await db.query("SELECT * FROM media_upload_intents WHERE owner_id=$1 AND state='attached'",[account.id])).rows[0];
  assert.notEqual(current.id,old.id);assert.notEqual(current.provider_asset_id,old.provider_asset_id);
  assert.deepEqual(await saved(account),{avatar_url:retry.data.asset.url,profile_revision:2});
  assert.equal((await db.query('SELECT state FROM media_cleanup_jobs WHERE intent_id=$1',[old.id])).rows[0].state,'pending');
  let destroyed;const worker=lifecycle.worker({pool,enabled:true,intentIds:[old.id],adapter:{cloud:'fixturecloud',
   lookup:async()=>{throw Error('The settled unreported upload already has verified ownership');},
   destroy:async intent=>{destroyed=intent.provider_asset_id;return'ok';}}});
  assert.deepEqual(await worker.runOne(),{status:'complete'});assert.equal(destroyed,old.provider_asset_id);
  assert.equal(await count(account),1);assert.deepEqual(await saved(account),{avatar_url:retry.data.asset.url,profile_revision:2});
  assert.equal((await db.query('SELECT state FROM media_upload_intents WHERE id=$1',[current.id])).rows[0].state,'attached');
 });
 await t.test('unverified accounts cannot start uploads',async()=>{
  const account=await owner(false),before=providerCalls;
  const response=await upload(account);assert.equal(response.status,403);assert.equal(response.data.code,'EMAIL_VERIFICATION_REQUIRED');assert.equal(providerCalls,before);
 });
 await t.test('unconfigured storage is reported honestly and does not contact a provider',async()=>{
  const account=await owner(),before=providerCalls;delete env.CLOUDINARY_URL;
  const capability=await fetch(base+'/media/capability');assert.equal((await capability.json()).enabled,false);
  assert.equal((await upload(account)).status,503);assert.equal(providerCalls,before);assert.equal(await count(account),0);
 });
 await t.test('configured credentials do not enable uploads without both explicit rollout flags',async()=>{
  env.CLOUDINARY_URL='cloudinary://fixture-key:fixture-secret@fixturecloud';const account=await owner(),before=providerCalls;
  for(const flag of ['MEDIA_UPLOADS_ENABLED','MEDIA_CLEANUP_ENABLED']){
   delete env[flag];assert.equal((await (await fetch(base+'/media/capability')).json()).enabled,false);
   assert.equal((await upload(account)).status,503);env[flag]='true';
  }
  assert.equal(providerCalls,before);
 });
 await t.test('a forged provider ownership receipt never attaches and retains an unresolved intent',async()=>{
  const account=await owner();onProvider=async()=>({context:{custom:{scenelink_intent:randomUUID(),scenelink_proof:'0'.repeat(64)}}});
  let response;try{response=await upload(account);}finally{onProvider=null;}
  assert.equal(response.status,503);assert.equal(await count(account),0);
  const intent=(await db.query('SELECT state,provider_asset_id,provider_settled FROM media_upload_intents WHERE owner_id=$1',[account.id])).rows[0];
  assert.deepEqual(intent,{state:'cleanup_pending',provider_asset_id:null,provider_settled:false});
 });
});
