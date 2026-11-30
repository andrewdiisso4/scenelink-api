#!/usr/bin/env node
'use strict';
// Real native PostgreSQL, injected Cloudinary responses, no external requests.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Pool}=require('pg'),operator=require('../src/operations/media-provider-acceptance.cjs'),lifecycle=require('../src/services/media-lifecycle'),cloudinary=require('../src/services/cloudinary-media');
const root=path.resolve(__dirname,'..'),connection=process.env.SCENELINK_TEST_DATABASE_URL||process.env.TEST_DATABASE_URL;
let url;try{url=new URL(connection);}catch{throw Error('Explicit isolated media acceptance fixture database required');}
assert(process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT==='yes'&&['postgres:','postgresql:'].includes(url.protocol)&&['127.0.0.1','[::1]'].includes(url.hostname)&&url.port&&
 ['/scenelink_media_acceptance_native','/scenelink_media_acceptance_ci'].includes(url.pathname)&&!url.search&&!url.hash&&!/[?#]/.test(connection),'Refuse non-loopback or non-fixture target');
assert(!fs.existsSync(path.join(root,'.env')),'Refuse checkout .env');
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
test('native isolated provider acceptance operator',async t=>{
 const pool=new Pool({connectionString:connection,max:6,connectionTimeoutMillis:3000});t.after(()=>pool.end());
 const original=global.fetch;let externalRequests=0;global.fetch=async()=>{externalRequests++;throw Error('External network forbidden');};t.after(()=>{global.fetch=original;});
 const row=async(sql,values)=>(await pool.query(sql,values)).rows[0];
 assert.equal((await row("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'")).n,0);
 const version=(await row('SHOW server_version')).server_version;assert(Number((await row('SHOW server_version_num')).server_version_num)>=180000);
 await pool.query(fs.readFileSync(path.join(root,'src/config/schema.sql'),'utf8'));
 const migrations=['migrations','src/migrations'].flatMap(dir=>fs.readdirSync(path.join(root,dir)).filter(file=>/^(002_|003_|004_|005_|006_|007_|008_|009_|010_|011_|012_|013_|014_|016_|018_|022_).*\.sql$/.test(file)).map(file=>path.join(root,dir,file))).sort((a,b)=>path.basename(a).localeCompare(path.basename(b))||a.localeCompare(b));
 for(const file of migrations)await pool.query(fs.readFileSync(file,'utf8'));
 const base={MEDIA_ACCEPTANCE_DATABASE_URL:connection,MEDIA_ACCEPTANCE_TLS_MODE:'disable',MEDIA_ACCEPTANCE_CLOUDINARY_URL:'cloudinary://fictional-key:never-log-secret@fixturecloud',
  MEDIA_ACCEPTANCE_UPLOAD_PRESET:'fictional-preset',MEDIA_ACCEPTANCE_EXPECTED_CLOUD:'fixturecloud',MEDIA_ACCEPTANCE_PRODUCTION_CLOUD:'productioncloud'};
 const binding=operator.configuration(base),env={...base,MEDIA_ACCEPTANCE_CONFIRM:'owned-fixture-in-isolated-staging',MEDIA_ACCEPTANCE_TARGET_SHA256:binding.targetFingerprint,
  MEDIA_ACCEPTANCE_PROVIDER_SHA256:binding.providerFingerprint,MEDIA_ACCEPTANCE_SOURCE_SHA256:binding.sourceFingerprint};
 async function reset(){await pool.query('TRUNCATE media_cleanup_jobs,media_assets,media_upload_intents,users,user_deletions,venues CASCADE');}
 const timing=()=>{let now=0;return{clock:()=>now,sleep:async ms=>{now+=ms;}};};
 function fixture({moderation='approved',lookupModerations,lookupAssetChangeAt,uploadLost=false,destroyFails=false,lookupBadProof=false,onUpload}={}){
  const objects=new Map(),calls=[];let failures=destroyFails?1:0,lookups=0;
  const fetchImpl=async(address,options)=>{
   calls.push({method:options.method,path:new URL(address).pathname});assert.equal(new URL(address).origin,'https://api.cloudinary.com');assert.equal(options.redirect,'error');
   if(address.endsWith('/image/upload')){
    const form=options.body,context=Object.fromEntries(form.get('context').split('|').map(pair=>pair.split('=')));
    const intent=await row('SELECT * FROM media_upload_intents WHERE id=$1',[context.scenelink_intent]);assert(intent,'Durable intent exists before provider request');assert.equal(intent.ownership_token,context.scenelink_proof);
    assert.equal(form.get('overwrite'),'false');assert.equal(form.get('format'),'webp');assert.equal(form.get('file'),operator.fixtureImage());
    const body={asset_id:crypto.randomBytes(16).toString('hex'),public_id:form.get('public_id'),resource_type:'image',type:'upload',format:'webp',width:128,height:128,bytes:120,
     secure_url:'https://res.cloudinary.com/fixturecloud/image/upload/v1/'+form.get('public_id')+'.webp',context:{custom:context}};
    if(moderation!=='not_reported')body.moderation=[{status:moderation}];objects.set(body.public_id,body);if(onUpload)await onUpload(intent);
    if(uploadLost)throw Error('Injected lost upload response; secret never printed');return response(body);
   }
   if(address.includes('/resources/image/upload/')){
    const id=new URL(address).pathname.split('/resources/image/upload/')[1].split('/').map(decodeURIComponent).join('/'),body=objects.get(id);
    if(!body)return response({},404);
    lookups++;const observed={...body};
    if(lookupModerations){const selected=lookupModerations[Math.min(lookups-1,lookupModerations.length-1)];if(selected==='not_reported')delete observed.moderation;else observed.moderation=[{status:selected}];}
    if(lookupAssetChangeAt===lookups)observed.asset_id=crypto.randomBytes(16).toString('hex');
    return response(lookupBadProof?{...observed,context:{custom:{...body.context.custom,scenelink_proof:'f'.repeat(64)}}}:observed);
   }
   assert(address.endsWith('/image/destroy'));assert.equal(options.body.has('public_id'),false);assert.equal(options.body.has('url'),false);assert.equal(options.body.get('invalidate'),'true');
   if(failures-->0)return response({error:'private provider detail'},503);
   const id=options.body.get('asset_id');for(const [key,value]of objects)if(value.asset_id===id){objects.delete(key);return response({result:'ok'});}
   return response({result:'not found'});
  };
  return {fetchImpl,objects,calls};
 }
 function assertSanitized(report){const json=JSON.stringify(report);assert.doesNotMatch(json,/never-log-secret|fictional-key|example\.invalid|res\.cloudinary|ownership_token|provider_asset_id|scenelink\/|private provider detail/);assert.equal(report.real_provider_acceptance,false);}
 await t.test('prepare and status are read-only and make no provider requests',async()=>{
  const before=await row('SELECT txid_current() AS tx');const p=await operator.prepare(pool,binding),s=await operator.status(pool,binding);
  assert.equal(p.ready_for_review,true);assert.equal(p.writes,0);assert.equal(p.provider_requests,0);assert.equal(s.writes,0);assert.deepEqual(s.jobs,[]);
  assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);assert.equal(externalRequests,0);assert(before.tx);
 });
 await t.test('existing unrelated application data refuses run before any provider activity',async()=>{
  await reset();await pool.query("INSERT INTO venues(name,slug) VALUES('Unrelated fictional venue','unrelated-fixture')");const transport=fixture(),p=await operator.prepare(pool,binding);
  assert.equal(p.ready_for_review,false);const r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(r.result,'incomplete');assert.equal(transport.calls.length,0);
  assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);assert.equal((await row('SELECT count(*)::int n FROM venues')).n,1);assertSanitized(r);
 });
 await t.test('owned fixture completes adapter cycle and reports only injected evidence',async()=>{
  await reset();const transport=fixture(),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(r.result,'passed');assert.equal(r.failure,null);
  assert(Object.values(r.checks).every(Boolean));assert.equal(r.provider_transport,'injected');assert.equal(r.signed_in_attachment_acceptance,false);assert.equal(r.worker_schedule_acceptance,false);
  assert.deepEqual(r.provider_requests,{upload:1,lookup:3,destroy:1});assert.equal(transport.objects.size,0);assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);
  assert.deepEqual(await row('SELECT state,owner_id,public_id,ownership_token,provider_asset_id FROM media_upload_intents'),{state:'cleaned',owner_id:null,public_id:null,ownership_token:null,provider_asset_id:null});
  assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,0);assertSanitized(r);
  const again=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(again.result,'incomplete');assert.equal(again.provider_requests.upload,0,'Never overwrite previous evidence or unresolved work');
 });
 for(const moderation of ['pending','rejected','not_reported','unexpected'])await t.test('moderation '+moderation+' never becomes accepted provider evidence or attachment',async()=>{
  await reset();const transport=fixture({moderation}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(r.result,'incomplete');assert.equal(r.checks.moderation_approved,false);
  assert.equal(r.moderation,moderation==='unexpected'?'unknown':moderation);assert.equal(r.checks.immutable_destroy,true);assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,0);assertSanitized(r);
 });
 await t.test('initial pending upload passes only after a later owned lookup explicitly approves',async()=>{
  await reset();const transport=fixture({moderation:'pending',lookupModerations:['pending','approved']}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});
  assert.equal(r.result,'passed');assert.equal(r.upload_moderation,'pending');assert.equal(r.lookup_moderation,'approved');assert.deepEqual(r.moderation_observations,['pending','approved']);
  assert.equal(r.checks.moderation_approved,true);assert.equal(r.checks.immutable_destroy,true);assert.deepEqual(r.provider_requests,{upload:1,lookup:4,destroy:1});
  assert.equal((await row('SELECT count(*)::int n FROM media_assets')).n,0);assertSanitized(r);
 });
 await t.test('pending moderation exhausts the fixed attempt bound without approval and still cleans up',async()=>{
  await reset();let now=0;const waits=[],transport=fixture({moderation:'pending'}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,clock:()=>now,sleep:async ms=>{waits.push(ms);now+=ms;}});
  assert.equal(r.result,'incomplete');assert.equal(r.failure,'moderation_pending');assert.equal(r.checks.moderation_approved,false);assert.deepEqual(r.moderation_observations,['pending','pending','pending','pending']);
  assert.deepEqual(waits,[2000,2000,2000]);assert.equal(r.checks.immutable_destroy,true);assert.equal(transport.objects.size,0);assertSanitized(r);
 });
 await t.test('elapsed observation deadline prevents another lookup rather than accepting pending',async()=>{
  await reset();let now=0,waits=0;const transport=fixture({moderation:'pending',lookupModerations:['pending','approved']}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,clock:()=>now,sleep:async()=>{waits++;now+=16000;}});
  assert.equal(r.result,'incomplete');assert.equal(r.failure,'moderation_pending');assert.deepEqual(r.moderation_observations,['pending']);assert.equal(waits,1);assert.equal(r.checks.immutable_destroy,true);assertSanitized(r);
 });
 await t.test('each pending lookup rejects immutable identity changes before accepting moderation',async()=>{
  await reset();const transport=fixture({moderation:'pending',lookupModerations:['pending','approved'],lookupAssetChangeAt:2}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});
  assert.equal(r.result,'incomplete');assert.equal(r.failure,'ownership_mismatch');assert.equal(r.checks.moderation_approved,false);assert.deepEqual(r.moderation_observations,['pending']);
  assert.equal(r.provider_requests.destroy,1,'Cleanup may destroy only the originally verified immutable asset');assert.equal(transport.objects.size,0);assertSanitized(r);
 });
 for(const moderation of ['rejected','not_reported','unexpected'])await t.test('initial '+moderation+' cannot be accepted by a later approved lookup',async()=>{
  await reset();const transport=fixture({moderation,lookupModerations:['approved']}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});
  assert.equal(r.result,'incomplete');assert.equal(r.checks.moderation_approved,false);assert.equal(r.moderation_observations.length,1);assert.equal(r.checks.immutable_destroy,true);assertSanitized(r);
 });
 await t.test('lost upload reply preserves unknown outcome after lookup and owned destruction',async()=>{
  await reset();const transport=fixture({uploadLost:true}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(r.result,'incomplete');
  const saved=await row('SELECT * FROM media_upload_intents'),job=await row('SELECT * FROM media_cleanup_jobs');assert.equal(saved.provider_settled,false);assert.equal(saved.state,'cleanup_pending');
  assert(saved.public_id&&saved.ownership_token&&saved.provider_asset_id);assert.equal(job.state,'pending');assert.equal(job.last_error,'upload_outcome_unknown');assert.equal(transport.objects.size,0);
  await pool.query("UPDATE media_cleanup_jobs SET available_at=NOW()-INTERVAL '1 second'");
  const retry=await lifecycle.worker({pool,adapter:cloudinary.create({config:binding.config,fetchImpl:transport.fetchImpl}),enabled:true,intentIds:[saved.id]}).runOne();
  assert.equal(retry.status,'pending');assert.equal(retry.reason,'upload_outcome_unknown');assert.equal((await row('SELECT state FROM media_upload_intents')).state,'cleanup_pending');assertSanitized(r);
 });
 await t.test('provider outage queues a sanitized retry that a later bounded worker can finish',async()=>{
  await reset();const transport=fixture({destroyFails:true}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(r.result,'incomplete');
  const saved=await row('SELECT * FROM media_upload_intents'),job=await row('SELECT * FROM media_cleanup_jobs');assert.equal(saved.provider_settled,true);assert.equal(job.state,'pending');assert.equal(job.last_error,'provider_rejected');
  assert.equal(transport.objects.size,1);await pool.query("UPDATE media_cleanup_jobs SET available_at=NOW()-INTERVAL '1 second'");
  const retry=await lifecycle.worker({pool,adapter:cloudinary.create({config:binding.config,fetchImpl:transport.fetchImpl}),enabled:true,intentIds:[saved.id]}).runOne();assert.equal(retry.status,'complete');assert.equal(transport.objects.size,0);assertSanitized(r);
 });
 await t.test('lost begin COMMIT acknowledgement discovers and preserves its committed obligation',async()=>{
  await reset();let lost=false;
  const wrapped={query:(...args)=>pool.query(...args),async connect(){const db=await pool.connect();let inserted=false;return{
   async query(sql,values){const result=await db.query(sql,values);if(sql.startsWith('INSERT INTO media_upload_intents'))inserted=true;
    if(sql==='COMMIT'&&inserted&&!lost){lost=true;throw Error('Injected lost acknowledgement after commit');}return result;},release:()=>db.release()};}};
  const transport=fixture(),r=await operator.run(wrapped,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(lost,true);assert.equal(r.result,'incomplete');
  assert.equal(r.provider_requests.upload,0);assert.equal(r.checks.cleanup_queued,true);assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);
  assert.equal((await row('SELECT last_error FROM media_cleanup_jobs')).last_error,'upload_outcome_unknown');assert.equal((await row('SELECT state FROM media_upload_intents')).state,'cleanup_pending');assertSanitized(r);
 });
 await t.test('untrusted lookup context never authorizes destruction and is retained as a blocked job',async()=>{
  await reset();const transport=fixture({uploadLost:true,lookupBadProof:true}),r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});
  assert.equal(r.result,'incomplete');assert.equal(r.provider_requests.destroy,0);assert.equal((await row('SELECT last_error FROM media_cleanup_jobs')).last_error,'ownership_mismatch');
  assert.equal((await row('SELECT state FROM media_cleanup_jobs')).state,'blocked');assert.equal(transport.objects.size,1);assertSanitized(r);
 });
 await t.test('scoped recovery and claim leave unrelated intents/jobs unchanged even if inserted after preflight',async()=>{
  await reset();let foreignId,foreignBefore;
  const transport=fixture({onUpload:async()=>{
   foreignId=crypto.randomUUID();await pool.query(`INSERT INTO media_upload_intents(id,owner_id,kind,cloud,public_id,ownership_token,upload_lease_until)
    VALUES($1,NULL,'post','fixturecloud',$2,$3,NOW()-INTERVAL '1 second')`,[foreignId,'scenelink/'+crypto.randomUUID()+'/post/'+crypto.randomUUID(),'b'.repeat(64)]);
   await lifecycle.cancel(pool,foreignId,'abandoned_upload');foreignBefore=await row('SELECT * FROM media_cleanup_jobs WHERE intent_id=$1',[foreignId]);
  }});
  const r=await operator.run(pool,binding,{env,fetchImpl:transport.fetchImpl,...timing()});assert.equal(r.result,'passed');assert.deepEqual(await row('SELECT * FROM media_cleanup_jobs WHERE intent_id=$1',[foreignId]),foreignBefore);
  assert.equal(r.provider_requests.destroy,1);assertSanitized(r);
 });
 await t.test('scoped worker recovery does not queue an unrelated abandoned intent',async()=>{
  await reset();const a=crypto.randomUUID(),b=crypto.randomUUID();for(const id of [a,b])await pool.query(`INSERT INTO media_upload_intents(id,owner_id,kind,cloud,public_id,ownership_token,upload_lease_until)
    VALUES($1,NULL,'post','fixturecloud',$2,$3,NOW()-INTERVAL '1 second')`,[id,'scenelink/'+crypto.randomUUID()+'/post/'+crypto.randomUUID(),'c'.repeat(64)]);
  assert.equal(await lifecycle.recover(pool,20,[a]),1);assert.equal((await row('SELECT count(*)::int n FROM media_cleanup_jobs WHERE intent_id=$1',[b])).n,0);
  const claimed=await lifecycle.claim(pool,[b]);assert.equal(claimed,null);assert.equal((await row('SELECT attempts FROM media_cleanup_jobs WHERE intent_id=$1',[a])).attempts,0);
 });
 assert.equal(externalRequests,0);console.log(JSON.stringify({native_postgres:version,provider_transport:'injected',real_provider_acceptance:false,external_requests:externalRequests,scoped_cleanup:true}));
});
