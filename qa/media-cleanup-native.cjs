#!/usr/bin/env node
'use strict';
// Real PostgreSQL 18 transactions and concurrent HTTP requests. All provider
// responses are injected fictional fixtures; no Cloudinary acceptance is claimed.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Pool}=require('pg'),express=require('express'),jwt=require('jsonwebtoken'),bcrypt=require('bcryptjs'),{once}=require('node:events');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const H=require('../src/launch/shared'),identity=require('../src/launch/identity'),media=require('../src/launch/media'),profile=require('../src/launch/profile');
const lifecycle=require('../src/services/media-lifecycle'),{makeAuth}=require('../src/launch/session');
const root=path.resolve(__dirname,'..'),connection=process.env.TEST_DATABASE_URL;
let target;try{target=new URL(connection);}catch{throw Error('REFUSED: explicit disposable native media database required');}
assert(process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT==='yes'&&['postgres:','postgresql:'].includes(target.protocol)&&['127.0.0.1','[::1]'].includes(target.hostname)&&target.port&&
 ['/scenelink_test_media_cleanup','/scenelink_test_ci'].includes(target.pathname)&&!target.search&&!target.hash&&!/[?#]/.test(connection),'REFUSED: explicit fresh loopback media fixture required');
assert(!fs.existsSync(path.join(root,'.env')),'REFUSED: checkout must not contain .env');
const deferred=()=>Promise.withResolvers();
async function bounded(p,label){let timer;try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timed out: '+label)),6000);})]);}finally{clearTimeout(timer);}}
test('durable media ownership, compensation and cleanup on native PostgreSQL',async t=>{
 const pool=new Pool({connectionString:connection,max:12,connectionTimeoutMillis:3000,application_name:'scenelink-media-fixture'});t.after(()=>pool.end());
 assert.equal((await pool.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n,0,'Refuse nonempty fixture');
 const version=(await pool.query('SHOW server_version')).rows[0].server_version;assert(Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num)>=180000);
 await pool.query(fs.readFileSync(path.join(root,'src/config/schema.sql'),'utf8'));
 const migrations=['migrations','src/migrations'].flatMap(dir=>fs.readdirSync(path.join(root,dir)).filter(file=>/^(002_|003_|004_|005_|006_|007_|008_|009_|010_|011_|012_|013_|014_|016_|018_).*\.sql$/.test(file)).map(file=>path.join(root,dir,file))).sort((a,b)=>path.basename(a).localeCompare(path.basename(b))||a.localeCompare(b));
 for(const file of migrations)await pool.query(fs.readFileSync(file,'utf8'));
 assert.equal(await lifecycle.installed(pool),false);
 const migration=fs.readFileSync(path.join(root,'migrations/022_durable_media_cleanup.sql'),'utf8');await pool.query(migration);await pool.query(migration);assert.equal(await lifecycle.installed(pool),true);
 let hook=null,providerHook=null,failAvatar=false,failDelete=false,loseAttachCommit=false,providerCalls=0;
 function wrappedPool(role){return{query:(...args)=>pool.query(...args),async connect(){
  const client=await pool.connect();let attached=false;return{async query(sql,values){
   if(role==='delete'&&hook&&/FROM users WHERE id=\$1 FOR UPDATE/.test(sql)){hook.deletePid=client.processID;hook.deleteStarted.resolve();}
   if(role==='delete'&&failDelete&&sql==='DELETE FROM users WHERE id=$1')throw Error('Injected deletion rollback');
   if(role==='upload'&&failAvatar&&sql.startsWith('UPDATE users SET avatar_url='))throw Error('Injected attachment rollback');
   const result=await client.query(sql,values);
   if(role==='upload'&&/^INSERT INTO media_assets/.test(sql))attached=true;
   if(role==='upload'&&loseAttachCommit&&attached&&sql==='COMMIT')throw Error('Injected lost COMMIT acknowledgement after durable attachment');
   if(role==='upload'&&hook&&/^INSERT INTO media_assets/.test(sql)){hook.uploadPid=client.processID;hook.inserted.resolve();await hook.gate.promise;}
   return result;
  },release:()=>client.release()};
 }};}
 const auth=makeAuth({pool,jwt,secret:crypto.randomBytes(48).toString('hex')}),next=(_q,_s,n)=>n();
 const env={CLOUDINARY_URL:'cloudinary://fictional-key:fictional-secret@fixturecloud',CLOUDINARY_UPLOAD_PRESET:'fictional-preset'};
 const app=express(),router=express.Router();app.use(express.json({limit:'6mb'}));
 identity.install({router,pool:wrappedPool('delete'),auth,write:next,authLimit:next,resetLimit:next,bcrypt,mailer:{isReady:()=>false}});
 media.install({router,pool:wrappedPool('upload'),auth,write:next,env,fetchImpl:async(url,options)=>{
  providerCalls++;assert.equal(url,'https://api.cloudinary.com/v1_1/fixturecloud/image/upload');
  const form=options.body,context=Object.fromEntries(form.get('context').split('|').map(x=>x.split('='))),id=context.scenelink_intent;
  const stored=(await pool.query('SELECT * FROM media_upload_intents WHERE id=$1',[id])).rows[0];assert(stored,'Intent must commit before network');
  assert.equal(stored.ownership_token,context.scenelink_proof);
  if(providerHook)await providerHook(stored);
  const publicId=form.get('public_id');
  return new Response(JSON.stringify({asset_id:crypto.randomBytes(16).toString('hex'),public_id:publicId,resource_type:'image',type:'upload',format:'webp',width:48,height:64,bytes:512,moderation:[{status:'approved'}],
   context:{custom:context},secure_url:'https://res.cloudinary.com/fixturecloud/image/upload/v1/'+publicId+'.webp'}),{headers:{'Content-Type':'application/json'}});
 }});
 app.use('/api',router);const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const origin='http://127.0.0.1:'+server.address().port,originalFetch=global.fetch;let externalAttempts=0;
 global.fetch=(url,options)=>{if(new URL(String(url)).origin!==origin){externalAttempts++;throw Error('Live providers forbidden');}return originalFetch(url,options);};t.after(()=>{global.fetch=originalFetch;});
 const password='Fictional media acceptance password',hash=await bcrypt.hash(password,4),image='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10,1,2,3,4]).toString('base64');
 async function account(){const id=crypto.randomUUID();const u=(await pool.query(`INSERT INTO users(id,email,username,password_hash,email_verified_at,verified_email)
  VALUES($1,$2::text,$3,$4,NOW(),$2::text) RETURNING *`,[id,id+'@example.invalid','media_'+id.slice(0,8),hash])).rows[0];return{...u,token:auth.generateToken(u)};}
 const req=u=>({user:{id:u.id,auth_version:u.auth_version},authExpires:Math.floor(Date.now()/1000)+3600,authTokenHash:crypto.createHash('sha256').update(u.token).digest('hex')});
 async function api(u,method,route,body){const r=await fetch(origin+'/api'+route,{method,headers:{'Content-Type':'application/json',...(u?{Authorization:'Bearer '+u.token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,data:await r.json()};}
 const upload=(u,revision=1,kind='avatar')=>api(u,'POST','/media/upload',{kind,revision,data:image}),remove=u=>api(u,'DELETE','/auth/account',{password});
 async function reset(){hook=null;providerHook=null;failAvatar=false;failDelete=false;loseAttachCommit=false;env.MEDIA_UPLOADS_ENABLED='true';env.MEDIA_CLEANUP_ENABLED='true';await pool.query('TRUNCATE media_cleanup_jobs,media_assets,media_upload_intents,users,user_deletions CASCADE');}
 const row=async(sql,values)=>(await pool.query(sql,values)).rows[0];
 const intentFor=async u=>row('SELECT * FROM media_upload_intents WHERE owner_id=$1 ORDER BY created_at LIMIT 1',[u.id]);
 const jobFor=async i=>row('SELECT * FROM media_cleanup_jobs WHERE intent_id=$1',[i.id]);
 const due=async i=>pool.query("UPDATE media_cleanup_jobs SET available_at=NOW()-INTERVAL '1 second' WHERE intent_id=$1",[i.id]);
 function receipt(i){return{cloud:i.cloud,public_id:i.public_id,asset_id:crypto.randomBytes(16).toString('hex'),url:'https://res.cloudinary.com/'+i.cloud+'/image/upload/v1/'+i.public_id+'.webp',width:48,height:64,bytes:512,approved:true};}
 async function tracked(u,kind='avatar'){const i=await lifecycle.begin(pool,req(u),kind,'fixturecloud',null),r=receipt(i);await lifecycle.verified(pool,i.id,r);const a=await lifecycle.attach(pool,req(u),i.id,r,null);return{i,r,a};}
 async function cancelled({settled=true}={}){const u=await account(),i=await lifecycle.begin(pool,req(u),'post','fixturecloud',null),r=receipt(i);if(settled)await lifecycle.verified(pool,i.id,r);await lifecycle.cancel(pool,i.id,'attachment_failed');return{u,i,r};}
 const destroys=[];
 function worker(overrides={}){return lifecycle.worker({pool,enabled:true,adapter:{cloud:'fixturecloud',lookup:async()=>{throw Error('Unexpected lookup');},destroy:async i=>{assert(i.verified_at&&i.provider_asset_id,'Only verified asset identity can be destroyed');destroys.push(i.provider_asset_id);return'ok';},...overrides}});}

 await t.test('credentials alone never enable capability or provider work',async()=>{
  const u=await account(),before=providerCalls;assert.equal((await api(null,'GET','/media/capability')).data.enabled,false);assert.equal((await upload(u)).status,503);assert.equal(providerCalls,before);
  assert.equal((await row('SELECT count(*)::int n FROM media_upload_intents')).n,0);
  let calls=0;assert.equal((await lifecycle.worker({pool:{query(){calls++;throw Error('Disabled DB');}},adapter:{destroy(){calls++;}},enabled:false}).runOne()).status,'disabled');assert.equal(calls,0);
 });
 await t.test('successful upload has durable proof and exactly one atomic attachment',async()=>{
  await reset();const u=await account(),r=await upload(u);assert.equal(r.status,201);const i=await intentFor(u);
  assert.equal(i.state,'attached');assert.equal(i.provider_settled,true);assert(i.verified_at&&i.provider_asset_id);assert.equal((await row('SELECT upload_intent_id FROM media_assets WHERE id=$1',[r.data.asset.id])).upload_intent_id,i.id);
  assert.equal((await row('SELECT profile_revision FROM users WHERE id=$1',[u.id])).profile_revision,2);
  assert.equal((await row('SELECT count(*)::int n FROM media_cleanup_jobs')).n,0);
 });
 await t.test('attachment rollback preserves verified receipt and compensating job',async()=>{
  await reset();const u=await account();failAvatar=true;const r=await upload(u);failAvatar=false;assert.equal(r.status,500);const i=await intentFor(u);
  assert.equal(i.state,'cleanup_pending');assert.equal(i.provider_settled,true);assert(i.provider_asset_id);assert.equal((await jobFor(i)).reason,'attachment_failed');
  assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,0);assert.equal((await row('SELECT profile_revision FROM users WHERE id=$1',[u.id])).profile_revision,1);
  assert.equal((await worker().runOne()).status,'complete');
 });
 await t.test('deletion rollback restores user, attachment, receipt and all cleanup state',async()=>{
  await reset();const u=await account(),{i}=await tracked(u);failDelete=true;const r=await remove(u);failDelete=false;assert.equal(r.status,500);
  assert.equal((await row('SELECT state FROM media_upload_intents WHERE id=$1',[i.id])).state,'attached');assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,1);
  assert.equal((await row('SELECT count(*)::int n FROM users')).n,1);assert.equal((await row('SELECT count(*)::int n FROM media_cleanup_jobs')).n,0);assert.equal((await row('SELECT count(*)::int n FROM user_deletions')).n,0);
 });
 await t.test('lost attachment COMMIT acknowledgement never schedules destruction of committed photo',async()=>{
  await reset();const u=await account();loseAttachCommit=true;const r=await upload(u);loseAttachCommit=false;assert.equal(r.status,500);
  const i=await intentFor(u);assert.equal(i.state,'attached');assert.equal(i.cancel_requested,false);assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,1);
  const asset=await row('SELECT url FROM media_assets');assert.equal((await row('SELECT avatar_url FROM users WHERE id=$1',[u.id])).avatar_url,asset.url);
  const before=destroys.length;assert.equal((await row('SELECT count(*)::int n FROM media_cleanup_jobs')).n,0);assert.equal((await worker().runOne()).status,'idle');assert.equal(destroys.length,before);
  assert.equal((await remove(u)).data.provider_cleanup.pending,1);assert.equal((await jobFor(i)).reason,'account_deleted');assert.equal((await worker().runOne()).status,'complete');
 });
 await t.test('legacy URL-only photos report manual review and never become destroy authority',async()=>{
  await reset();const u=await account();await pool.query("UPDATE users SET avatar_url='https://untrusted.invalid/avatar.webp' WHERE id=$1",[u.id]);
  await pool.query("INSERT INTO posts(user_id,body,image_url) VALUES($1,'Fictional legacy photo','https://untrusted.invalid/post.webp')",[u.id]);
  const r=await remove(u);assert.equal(r.status,200);assert.deepEqual(r.data.provider_cleanup,{status:'manual_review_required',pending:0,unverified:2});
  assert.equal((await row('SELECT media_cleanup_unverified FROM user_deletions')).media_cleanup_unverified,2);assert.equal((await row('SELECT count(*)::int n FROM media_cleanup_jobs')).n,0);
  assert.equal((await worker().runOne()).status,'idle');
 });
 await t.test('account deletion during network work preserves obligation and rejects late attachment',async()=>{
  await reset();const u=await account(),started=deferred(),gate=deferred();let i;
  providerHook=async intent=>{i=intent;started.resolve();await gate.promise;};let pending;
  try{
   pending=upload(u);await bounded(started.promise,'upload network gate');const deleted=await remove(u);assert.equal(deleted.status,200);assert.equal(deleted.data.provider_cleanup.status,'pending');
   assert.equal((await row('SELECT owner_id,state FROM media_upload_intents WHERE id=$1',[i.id])).owner_id,null);assert.equal((await jobFor(i)).reason,'account_deleted');
   gate.resolve();const r=await bounded(pending,'late upload');assert.equal(r.status,401);assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,0);
   assert.equal((await row('SELECT provider_settled FROM media_upload_intents WHERE id=$1',[i.id])).provider_settled,true);assert.equal((await worker().runOne()).status,'complete');
   const clean=await row('SELECT owner_id,public_id,ownership_token,provider_asset_id,state FROM media_upload_intents WHERE id=$1',[i.id]);
   assert.deepEqual(clean,{owner_id:null,public_id:null,ownership_token:null,provider_asset_id:null,state:'cleaned'});
  }finally{gate.resolve();await Promise.allSettled([pending]);providerHook=null;}
 });
 await t.test('native account row lock serializes attachment before deletion',async()=>{
  await reset();const u=await account();const c=hook={inserted:deferred(),gate:deferred(),deleteStarted:deferred()};let uploading,deleting;
  try{
   uploading=upload(u);await bounded(c.inserted.promise,'attachment transaction');deleting=remove(u);await bounded(c.deleteStarted.promise,'deletion lock attempt');
   const until=Date.now()+4000;let blocked=false;while(Date.now()<until){blocked=(await row('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked',[c.uploadPid,c.deletePid])).blocked;if(blocked)break;}
   assert.equal(blocked,true,'Real concurrent deletion must wait for attachment account lock');c.gate.resolve();assert.equal((await bounded(uploading,'attachment commit')).status,201);
   const deleted=await bounded(deleting,'deletion commit');assert.equal(deleted.status,200);assert.equal(deleted.data.provider_cleanup.pending,1);assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,0);
   assert.equal((await row('SELECT owner_id FROM media_upload_intents')).owner_id,null);assert.equal((await worker().runOne()).status,'complete');
  }finally{c.gate.resolve();await Promise.allSettled([uploading,deleting]);hook=null;}
 });
 await t.test('avatar replacement and removal queue only the superseded owned assets',async()=>{
  await reset();const u=await account(),other=await account(),first=await tracked(u),post=await tracked(u,'post'),unrelated=await tracked(other);
  const second=await tracked(u);assert.equal((await jobFor(first.i)).reason,'avatar_replaced');assert.equal(await jobFor(post.i),undefined);assert.equal(await jobFor(unrelated.i),undefined);
  await profile.update(pool,u.id,{avatar_url:null});assert.equal((await jobFor(second.i)).reason,'avatar_removed');assert.equal((await row('SELECT count(*)::int n FROM media_assets WHERE owner_id=$1',[u.id])).n,1);
  const before=destroys.length;assert.equal((await worker().runBatch(10)).complete,2);assert.equal(destroys.length-before,2);assert.equal((await row('SELECT state FROM media_upload_intents WHERE id=$1',[post.i.id])).state,'attached');
 });
 await t.test('concurrent workers claim one live lease and perform no provider work under DB locks',async()=>{
  await reset();const {i}=await cancelled(),started=deferred(),gate=deferred();let calls=0;
  const w=worker({destroy:async()=>{calls++;started.resolve();await gate.promise;return'ok';}});let first;
  try{
   first=w.runOne();await bounded(started.promise,'destroy started');assert.equal((await w.runOne()).status,'idle');assert.equal(calls,1);
   await H.transaction(pool,async db=>{await db.query("SET LOCAL lock_timeout='500ms'");await db.query('SELECT * FROM media_upload_intents WHERE id=$1 FOR UPDATE',[i.id]);await db.query('SELECT * FROM media_cleanup_jobs WHERE intent_id=$1 FOR UPDATE',[i.id]);});
   gate.resolve();assert.equal((await bounded(first,'worker completion')).status,'complete');
  }finally{gate.resolve();await Promise.allSettled([first]);}
 });
 await t.test('expired worker lease is reclaimable and stale acknowledgements cannot finish it',async()=>{
  await reset();const {i}=await cancelled(),old=await lifecycle.claim(pool);await pool.query("UPDATE media_cleanup_jobs SET lease_until=NOW()-INTERVAL '1 second' WHERE id=$1",[old.id]);
  const current=await lifecycle.claim(pool);assert.notEqual(current.lease_token,old.lease_token);assert.equal(current.attempts,2);
  assert.equal(await lifecycle.finish(pool,old,'complete'),false);assert.equal((await jobFor(i)).state,'leased');assert.equal(await lifecycle.finish(pool,current,'complete'),true);
 });
 for(const found of [false,true])await t.test('lookup '+(found?'receipt':'absence')+' after lease loss cannot destroy or acknowledge newer work',async()=>{
  await reset();const {i,r}=await cancelled({settled:false}),started=deferred(),gate=deferred();let calls=0,pending,current;
  try{
   pending=worker({lookup:async()=>{started.resolve();await gate.promise;return found?r:null;},destroy:async()=>{calls++;return'ok';}}).runOne();
   await bounded(started.promise,'lookup started');await pool.query("UPDATE media_cleanup_jobs SET lease_until=NOW()-INTERVAL '1 second' WHERE intent_id=$1",[i.id]);current=await lifecycle.claim(pool);
   gate.resolve();assert.equal((await bounded(pending,'stale lookup completion')).status,'lease_lost');assert.equal(calls,0);assert.equal((await jobFor(i)).lease_token,current.lease_token);
   await lifecycle.finish(pool,current,'upload_outcome_unknown');
  }finally{gate.resolve();await Promise.allSettled([pending]);}
 });
 await t.test('destroy failure persists sanitized retry with backoff and succeeds on retry',async()=>{
  await reset();const {i}=await cancelled(),before=Date.now();assert.equal((await worker({destroy:async()=>{throw Object.assign(Error('provider secret must not escape'),{code:'provider_unavailable'});}}).runOne()).status,'pending');
  const job=await jobFor(i);assert.equal(job.last_error,'provider_unavailable');assert.equal(job.state,'pending');assert(job.available_at.getTime()>=before+29000);assert.equal(job.lease_token,null);
  await due(i);assert.equal((await worker({destroy:async()=>'not found'}).runOne()).status,'complete');assert.equal((await jobFor(i)).attempts,2);
 });
 await t.test('wrong cloud and unowned receipts block without destruction',async()=>{
  await reset();const {i,r}=await cancelled({settled:false});let calls=0;
  assert.equal((await worker({cloud:'anothercloud',destroy:async()=>{calls++;return'ok';}}).runOne()).status,'blocked');assert.equal((await jobFor(i)).last_error,'ownership_mismatch');assert.equal(calls,0);
  await reset();const next=await cancelled({settled:false});const result=await worker({lookup:async()=>{throw Object.assign(Error('foreign object'),{code:'ownership_mismatch'});},destroy:async()=>{calls++;return'ok';}}).runOne();assert.equal(result.status,'blocked');assert.equal(calls,0);
  assert.equal((await row('SELECT provider_asset_id FROM media_upload_intents WHERE id=$1',[next.i.id])).provider_asset_id,null);
 });
 await t.test('missing configuration never claims success or touches a provider',async()=>{
  await reset();const {i}=await cancelled();assert.deepEqual(await lifecycle.worker({pool,enabled:true,adapter:null}).runOne(),{status:'blocked',reason:'configuration_missing'});assert.equal((await jobFor(i)).attempts,0);
  assert.equal((await worker({destroy:async()=>{throw Object.assign(Error('bad credentials'),{code:'configuration_missing'});}}).runOne()).status,'blocked');assert.equal((await jobFor(i)).last_error,'configuration_missing');
 });
 await t.test('explicit operator status and configuration resumption remain target and cloud bound',async()=>{
  await reset();const first=await cancelled(),mismatch=await cancelled(),u=await account(),foreign=await lifecycle.begin(pool,req(u),'post','othercloud',null);
  await lifecycle.cancel(pool,foreign.id,'provider_uncertain');
  await pool.query("UPDATE media_cleanup_jobs SET state='blocked',last_error='configuration_missing'");
  await pool.query("UPDATE media_cleanup_jobs SET last_error='ownership_mismatch' WHERE intent_id=$1",[mismatch.i.id]);
  const operatorEnv={PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,MEDIA_CLEANUP_DATABASE_URL:connection,MEDIA_CLEANUP_TLS_MODE:'disable',MEDIA_CLEANUP_ENABLED:'true',CLOUDINARY_URL:env.CLOUDINARY_URL,CLOUDINARY_UPLOAD_PRESET:env.CLOUDINARY_UPLOAD_PRESET};
  const invoke=async command=>JSON.parse((await promisify(execFile)(process.execPath,['src/operations/media-cleanup.cjs',command,'10'],{cwd:root,env:operatorEnv,timeout:5000})).stdout);
  const status=await invoke('status');assert.equal(status.scope,'media-cleanup-status');assert.equal(status.jobs.reduce((n,r)=>n+r.jobs,0),3);assert.equal(JSON.stringify(status).includes(first.i.id),false);
  assert.equal((await invoke('resume-configuration')).resumed,1);assert.equal((await jobFor(first.i)).state,'pending');assert.equal((await jobFor(mismatch.i)).state,'blocked');assert.equal((await jobFor(foreign)).state,'blocked');
 });
 await t.test('timeout and early absence remain pending; late upload is reconciled before settlement',async()=>{
  await reset();const {i,r}=await cancelled({settled:false});let object=null,calls=0;const w=worker({lookup:async()=>object,destroy:async owned=>{assert.equal(owned.provider_asset_id,r.asset_id);calls++;object=null;return'ok';}});
  assert.equal((await w.runOne()).status,'pending');assert.equal(calls,0);assert.equal((await jobFor(i)).last_error,'upload_outcome_unknown');
  object=r;await due(i);assert.equal((await w.runOne()).status,'pending');assert.equal(calls,1);assert.equal((await row('SELECT provider_settled FROM media_upload_intents WHERE id=$1',[i.id])).provider_settled,false);
  await due(i);assert.equal((await w.runOne()).status,'pending');assert.equal(calls,1,'Early absence after destroy still does not settle upload');
  await lifecycle.verified(pool,i.id,r);await due(i);assert.equal((await w.runOne()).status,'complete');assert.equal(calls,2);assert.equal((await jobFor(i)).state,'complete');
 });
 await t.test('late completion cannot silently replace an already verified immutable asset identity',async()=>{
  await reset();const {i,r}=await cancelled({settled:false});let calls=0;
  assert.equal((await worker({lookup:async()=>r,destroy:async()=>{calls++;return'ok';}}).runOne()).status,'pending');
  await due(i);const changed={...r,asset_id:crypto.randomBytes(16).toString('hex')};
  assert.equal((await worker({lookup:async()=>changed,destroy:async()=>{calls++;return'ok';}}).runOne()).status,'blocked');assert.equal(calls,1);
  assert.equal((await jobFor(i)).last_error,'ownership_mismatch');assert.equal((await row('SELECT provider_asset_id FROM media_upload_intents WHERE id=$1',[i.id])).provider_asset_id,r.asset_id);
 });
 await t.test('crash recovery handles expired uploads and FK-orphaned owners without starvation',async()=>{
  await reset();const existing=await cancelled({settled:false}),u=await account(),i=await lifecycle.begin(pool,req(u),'post','fixturecloud',null);await pool.query("UPDATE media_upload_intents SET upload_lease_until=NOW()-INTERVAL '1 second'");
  assert.equal(await lifecycle.recover(pool,1),1);assert.equal((await jobFor(i)).reason,'abandoned_upload');assert.equal((await jobFor(existing.i)).reason,'attachment_failed');
  const other=await account(),attached=await tracked(other);await pool.query('DELETE FROM users WHERE id=$1',[other.id]);assert.equal(await lifecycle.recover(pool,1),1);assert.equal((await jobFor(attached.i)).reason,'abandoned_upload');
 });
 await t.test('cleanup job and verified obligation survive local deletion; legacy media remains unresolved',async()=>{
  await reset();const u=await account(),{i}=await tracked(u);await pool.query("INSERT INTO media_assets(owner_id,url,kind) VALUES($1,'https://untrusted.invalid/legacy.webp','post')",[u.id]);
  const r=await remove(u);assert.deepEqual(r.data.provider_cleanup,{status:'pending_and_manual_review',pending:1,unverified:1});
  assert.equal((await row('SELECT owner_id FROM media_upload_intents WHERE id=$1',[i.id])).owner_id,null);assert.equal((await jobFor(i)).state,'pending');assert.equal((await worker().runOne()).status,'complete');
  assert.deepEqual(await row('SELECT media_cleanup_pending,media_cleanup_unverified FROM user_deletions'),{media_cleanup_pending:1,media_cleanup_unverified:1},'Deletion receipt records obligations observed at commit, not a fabricated completion');
 });
 assert.equal(externalAttempts,0);console.log(JSON.stringify({native_postgres:version,injected_provider:true,real_provider_acceptance:false,external_requests:externalAttempts,migration_022_explicit:true,multi_connection_lock_races:true}));
});
