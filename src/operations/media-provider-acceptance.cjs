#!/usr/bin/env node
'use strict';
// Explicit staging operator. No .env loading, schema initialization or web startup hook.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const lifecycle=require('../services/media-lifecycle'),cloudinary=require('../services/cloudinary-media'),H=require('../launch/shared');
const {targetFromEnv}=require('./inactive-venue-intake.cjs');
const ROOT=path.resolve(__dirname,'../..'),SHA=/^[a-f0-9]{64}$/;
const FAILURE=new Set(['provider_unavailable','provider_rejected','provider_malformed','ownership_mismatch','configuration_missing',
 'upload_outcome_unknown','moderation_pending','moderation_rejected','moderation_unknown','moderation_not_reported','lookup_missing','cleanup_incomplete','absence_unconfirmed']);
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const safeFailure=error=>FAILURE.has(error?.code)?error.code:'operation_failed';
function sourceFingerprint(){
 const files=['src/operations/media-provider-acceptance.cjs','src/operations/inactive-venue-intake.cjs','src/services/cloudinary-media.js',
  'src/services/media-lifecycle.js','src/launch/shared.js','migrations/022_durable_media_cleanup.sql'];
 return hash(JSON.stringify(files.map(file=>[file,hash(fs.readFileSync(path.join(ROOT,file)))])));
}
function configuration(env=process.env,{providerRequired=true}={}){
 if(fs.existsSync(path.resolve('.env'))||fs.existsSync(path.join(ROOT,'.env')))fail('prepared_environment_required');
 const target=targetFromEnv({INTAKE_DATABASE_URL:env.MEDIA_ACCEPTANCE_DATABASE_URL,INTAKE_TLS_MODE:env.MEDIA_ACCEPTANCE_TLS_MODE});
 const database=decodeURIComponent(new URL(target.connectionString).pathname.slice(1));
 if(!/^scenelink_media_acceptance_[a-z0-9_]{1,32}$/.test(database)||/(?:^|_)prod(?:uction)?(?:_|$)/.test(database))fail('dedicated_staging_database_required');
 let config=null,providerFingerprint=null;
 if(providerRequired){
  config=cloudinary.provider({CLOUDINARY_URL:env.MEDIA_ACCEPTANCE_CLOUDINARY_URL,CLOUDINARY_UPLOAD_PRESET:env.MEDIA_ACCEPTANCE_UPLOAD_PRESET});
  const expected=env.MEDIA_ACCEPTANCE_EXPECTED_CLOUD,production=env.MEDIA_ACCEPTANCE_PRODUCTION_CLOUD;
  if(!config||!/^[-a-z0-9_]+$/i.test(expected||'')||!/^[-a-z0-9_]+$/i.test(production||'')||config.cloud!==expected.toLowerCase()
    ||config.cloud===production.toLowerCase()||/(?:^|[-_])prod(?:uction)?(?:[-_]|$)/i.test(config.cloud))fail('distinct_reviewed_staging_cloud_required');
  providerFingerprint=hash(JSON.stringify({cloud:config.cloud,key:config.key,preset:config.preset,productionCloud:production.toLowerCase()}));
 }
 return {target,database,config,targetFingerprint:target.fingerprint,providerFingerprint,sourceFingerprint:sourceFingerprint()};
}
function authorizeRun(binding,env=process.env){
 if(env.MEDIA_ACCEPTANCE_CONFIRM!=='owned-fixture-in-isolated-staging')fail('staging_acknowledgement_required');
 for(const [key,value]of [['MEDIA_ACCEPTANCE_TARGET_SHA256',binding.targetFingerprint],['MEDIA_ACCEPTANCE_PROVIDER_SHA256',binding.providerFingerprint],['MEDIA_ACCEPTANCE_SOURCE_SHA256',binding.sourceFingerprint]]){
  if(!SHA.test(env[key]||'')||env[key]!==value)fail('reviewed_binding_mismatch');
 }
}
async function verifyDatabase(db,binding){
 const actual=(await db.query('SELECT current_database() AS name')).rows[0]?.name;
 if(actual!==binding.database)fail('database_binding_mismatch');
 if(!await lifecycle.installed(db))fail('explicit_migration_022_required');
}
async function occupancy(db){
 const tables=(await db.query(`SELECT c.relname,c.relkind,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname`)).rows;
 if(!tables.length||tables.length>200||tables.some(t=>t.relkind!=='r'||t.relrowsecurity))fail('ordinary_staging_schema_required');
 let populated=0;
 for(const table of tables){
  if(table.relname==='launch_schema_versions')continue;
  const identifier='"'+table.relname.replace(/"/g,'""')+'"';
  if((await db.query('SELECT EXISTS(SELECT 1 FROM public.'+identifier+' LIMIT 1) AS populated')).rows[0].populated)populated++;
 }
 return {application_tables:tables.length-1,populated_application_tables:populated,empty:populated===0};
}
async function readOnly(pool,fn){
 const db=await pool.connect();
 try{await db.query('BEGIN READ ONLY');await db.query("SET LOCAL statement_timeout='8000ms'");const result=await fn(db);await db.query('COMMIT');return result;}
 catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
}
async function prepare(pool,binding){
 return readOnly(pool,async db=>{
  await verifyDatabase(db,binding);const state=await occupancy(db);
  return {scope:'media-provider-acceptance-prepare',schema_ready:true,...state,target_sha256:binding.targetFingerprint,
   provider_sha256:binding.providerFingerprint,source_sha256:binding.sourceFingerprint,provider_requests:0,writes:0,
   ready_for_review:state.empty,run_will_upload_generated_fixture:true,real_provider_acceptance:false};
 });
}
async function status(pool,binding){
 return readOnly(pool,async db=>{
  await verifyDatabase(db,binding);
  const jobs=(await db.query(`SELECT state,last_error,count(*)::int AS jobs,min(created_at) AS oldest_created_at,
    max(attempts)::int AS max_attempts,count(*) FILTER(WHERE state='pending' AND available_at<=NOW())::int AS due,
    count(*) FILTER(WHERE state='leased' AND lease_until<NOW())::int AS expired_leases
    FROM media_cleanup_jobs GROUP BY state,last_error ORDER BY state,last_error`)).rows;
  const intents=(await db.query(`SELECT state,provider_settled,count(*)::int AS intents FROM media_upload_intents
    GROUP BY state,provider_settled ORDER BY state,provider_settled`)).rows;
  const unreconciled=(await db.query(`SELECT count(*)::int AS count FROM media_upload_intents i WHERE i.state<>'cleaned'
    AND NOT EXISTS(SELECT 1 FROM media_cleanup_jobs j WHERE j.intent_id=i.id)`)).rows[0].count;
  return {scope:'media-provider-acceptance-status',target_sha256:binding.targetFingerprint,jobs,intents,unqueued_intents:unreconciled,
   provider_requests:0,writes:0,real_provider_acceptance:false};
 });
}
// A generated 128x128 checkerboard, above the documented 80x80 Rekognition minimum.
// No photographs, caller file paths or external asset URLs.
function fixtureImage(){
 const crc=buffer=>{let c=0xffffffff;for(const b of buffer){c^=b;for(let n=0;n<8;n++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
 const chunk=(type,data)=>{const name=Buffer.from(type),length=Buffer.alloc(4),checksum=Buffer.alloc(4);length.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([length,name,data,checksum]);};
 const header=Buffer.alloc(13);header.writeUInt32BE(128,0);header.writeUInt32BE(128,4);header[8]=8;header[9]=2;
 const pixels=Buffer.alloc(128*(1+128*3));for(let y=0;y<128;y++)for(let x=0;x<128;x++){
  const offset=y*385+1+x*3,color=(Math.floor(x/32)+Math.floor(y/32))%2?[30,180,190]:[100,40,180];
  for(let c=0;c<3;c++)pixels[offset+c]=color[c];
 }
 return 'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
async function run(pool,binding,{env=process.env,fetchImpl,clock=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 authorizeRun(binding,env);const live=fetchImpl===undefined;
 const report={scope:'media-provider-acceptance-run',run_id:crypto.randomUUID(),started_at:new Date().toISOString(),
  target_sha256:binding.targetFingerprint,provider_sha256:binding.providerFingerprint,source_sha256:binding.sourceFingerprint,
  provider_transport:live?'live':'injected',provider_requests:{upload:0,lookup:0,destroy:0},
  checks:{durable_intent:false,signed_upload:false,ownership_lookup:false,wrong_proof_refused:false,moderation_approved:false,
   cleanup_queued:false,immutable_destroy:false,absence_readback:false,identifiers_purged:false},moderation:'not_observed',
  upload_moderation:'not_observed',lookup_moderation:'not_observed',moderation_observations:[],
  signed_in_attachment_acceptance:false,physical_device_acceptance:false,worker_schedule_acceptance:false,real_provider_acceptance:false};
 let owner=null,intent=null,primaryError=null,lock=null;
 const adapter=cloudinary.create({config:binding.config,fetchImpl:async(url,options)=>{
  const pathname=new URL(url).pathname;
  report.provider_requests[pathname.endsWith('/image/upload')?'upload':pathname.endsWith('/image/destroy')?'destroy':'lookup']++;
  return (fetchImpl||globalThis.fetch)(url,options);
 }});
 try{
  // Serialize this operator only; scoped worker filters additionally protect other queue rows.
  lock=await pool.connect();const held=(await lock.query("SELECT pg_try_advisory_lock(hashtextextended('scenelink:media-provider-acceptance',0)) AS held")).rows[0].held;
  if(!held)fail('acceptance_already_running');
  await verifyDatabase(lock,binding);if(!(await occupancy(lock)).empty)fail('nonempty_staging_database');
  owner=crypto.randomUUID();
  const user=(await pool.query(`INSERT INTO users(id,email,username,display_name,password_hash)
    VALUES($1,$2,$3,'Generated media acceptance fixture',NULL) RETURNING id,auth_version`,[owner,'media-acceptance-'+owner+'@example.invalid','media_acceptance_'+owner.replace(/-/g,'')])).rows[0];
  const request={user,authExpires:Math.floor(Date.now()/1000)+600,authTokenHash:hash(crypto.randomBytes(32))};
  intent=await lifecycle.begin(pool,request,'post',binding.config.cloud,null);report.checks.durable_intent=true;
  const uploaded=await adapter.upload(intent,fixtureImage());
  // Persist the immutable receipt immediately, before observations or compensation.
  intent=await lifecycle.verified(pool,intent.id,uploaded);report.checks.signed_upload=true;report.upload_moderation=uploaded.moderation;
  // Moderation is asynchronous. Recheck only pending observations, at most four
  // times, with no new lookup after the 15-second window. Each in-flight request
  // still has the adapter's 25-second deadline. Never infer approval from time.
  const deadline=clock()+15000,eligible=['approved','pending'].includes(uploaded.moderation);let observed;
  for(let attempt=0;attempt<4;attempt++){
   if(attempt){if(clock()+2000>deadline)break;await sleep(2000);if(clock()>deadline)break;}
   observed=await adapter.lookup(intent);if(!observed)fail('lookup_missing');
   if(observed.asset_id!==intent.provider_asset_id)fail('ownership_mismatch');report.checks.ownership_lookup=true;
   report.lookup_moderation=observed.moderation;report.moderation_observations.push(observed.moderation);
   if(observed.moderation!=='pending'||!eligible)break;
  }
  report.moderation=report.lookup_moderation;
  let refused=false;try{await adapter.lookup({...intent,ownership_token:crypto.randomBytes(32).toString('hex')});}
  catch(error){if(error?.code==='ownership_mismatch')refused=true;else throw error;}
  if(!refused)fail('ownership_mismatch');report.checks.wrong_proof_refused=true;
  report.checks.moderation_approved=eligible&&observed.moderation==='approved';
  if(!report.checks.moderation_approved)primaryError='moderation_'+(eligible?observed.moderation:uploaded.moderation);
 }catch(error){primaryError=safeFailure(error);}
 finally{
  // A failed begin/COMMIT can leave an intent whose result was never returned.
  // Discover only this invocation's generated owner; never derive provider ownership from a URL/prefix.
  if(owner){
   try{
    const owned=(await pool.query('SELECT * FROM media_upload_intents WHERE owner_id=$1 ORDER BY id',[owner])).rows;
    if(!intent&&owned.length===1)intent=owned[0];
    await H.transaction(pool,async db=>{
     for(const row of owned)await lifecycle.queue(db,row.id,report.moderation==='pending'||report.moderation==='rejected'?'moderation':'asset_removed');
     await db.query('DELETE FROM users WHERE id=$1',[owner]);
    });
    report.checks.cleanup_queued=owned.length===1;
   }catch{report.cleanup_scheduling='unconfirmed_durable_intent_retained';primaryError=primaryError||'operation_failed';}
  }
  if(intent&&report.checks.cleanup_queued){
   try{
    // Exactly this invocation's intent. No arbitrary IDs, public paths or caller URLs are accepted by the CLI.
    report.cleanup=await lifecycle.worker({pool,adapter,enabled:true,intentIds:[intent.id]}).runBatch(1);
    const saved=(await pool.query('SELECT state,owner_id,public_id,ownership_token,provider_asset_id FROM media_upload_intents WHERE id=$1',[intent.id])).rows[0];
    report.checks.immutable_destroy=report.cleanup.complete===1;
    report.checks.identifiers_purged=!!saved&&saved.state==='cleaned'&&['owner_id','public_id','ownership_token','provider_asset_id'].every(key=>saved[key]===null);
    if(report.checks.immutable_destroy){report.checks.absence_readback=(await adapter.lookup(intent))===null;if(!report.checks.absence_readback)primaryError=primaryError||'absence_unconfirmed';}
    else primaryError=primaryError||'cleanup_incomplete';
   }catch(error){primaryError=primaryError||safeFailure(error);}
  }
  if(lock){try{await lock.query("SELECT pg_advisory_unlock(hashtextextended('scenelink:media-provider-acceptance',0))");}catch{}lock.release();}
 }
 const passed=Object.values(report.checks).every(Boolean)&&!primaryError;
 report.result=passed?'passed':'incomplete';report.failure=primaryError;report.real_provider_acceptance=live&&passed;
 report.finished_at=new Date().toISOString();
 return report;
}
async function main(){
 const [command,...extra]=process.argv.slice(2);if(!['prepare','status','run'].includes(command)||extra.length)fail('invalid_command');
 const binding=configuration(process.env,{providerRequired:command!=='status'});
 if(command==='run')authorizeRun(binding);
 const {Pool}=require('pg'),pool=new Pool({connectionString:binding.target.connectionString,ssl:binding.target.ssl,max:3,connectionTimeoutMillis:10000});pool.on('error',()=>{});
 try{
  const result=command==='prepare'?await prepare(pool,binding):command==='status'?await status(pool,binding):await run(pool,binding);
  console.log(JSON.stringify(result));if(command==='run'&&result.result!=='passed')process.exitCode=2;
 }finally{await pool.end();}
}
if(require.main===module)main().catch(()=>{console.error('Media provider acceptance refused or failed; inspect reviewed staging bindings and sanitized status.');process.exitCode=1;});
module.exports={configuration,authorizeRun,prepare,status,run,fixtureImage,sourceFingerprint};
