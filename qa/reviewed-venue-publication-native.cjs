#!/usr/bin/env node
'use strict';
// Real PostgreSQL transaction/locking acceptance. Fixtures are deliberately
// fictional and local; this runner refuses remote, reused or unnamed databases.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const assert=require('node:assert/strict'),{createRequire}=require('node:module'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),connection=process.env.TEST_DATABASE_URL;
const refused='REFUSED: new literal-loopback publication/CI fixture database and explicit QA opt-in required';
let url;try{url=new URL(connection);}catch(_){throw Error(refused);}
if(process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT!=='yes'||!['postgres:','postgresql:'].includes(url.protocol)
  ||!['127.0.0.1','[::1]'].includes(url.hostname)||!url.port||!['/scenelink_test_venue_publication','/scenelink_test_ci'].includes(url.pathname)
  ||url.search||url.hash||/[?#]/.test(connection)||fs.existsSync(path.join(root,'.env')))throw Error(refused);
process.chdir(root);process.env.NODE_ENV='test';process.env.DATABASE_URL=connection;
process.env.JWT_SECRET=crypto.randomBytes(48).toString('hex');process.env.ALLOW_DEMO_SEED='false';process.env.FORCE_RESEED='false';process.env.EMAIL_PROVIDER='disabled';
for(const key of ['SMTP_HOST','SMTP_USER','SMTP_PASS','CLOUDINARY_URL','CLOUDINARY_UPLOAD_PRESET','SENTRY_DSN','OPENAI_API_KEY','ADMIN_SECRET','RUN_ALL_SQL_MIGRATIONS'])delete process.env[key];
const req=createRequire(path.join(root,'package.json')),intake=req('./src/operations/inactive-venue-intake.cjs');
const publication=req('./src/operations/reviewed-venue-publication.cjs'),{Pool}=req('pg');
const target=publication.targetFromEnv({PUBLICATION_DATABASE_URL:connection,PUBLICATION_TLS_MODE:'disable'});
const intakeTarget=intake.targetFromEnv({INTAKE_DATABASE_URL:connection,INTAKE_TLS_MODE:'disable'});
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'scenelink-native-publication-'));
const today=new Date().toISOString().slice(0,10),sha=intake.hash;
let appPool,operatorPool,server;
const tables=['venues','venue_source_records','venue_import_batches','venue_publication_operations','users','favorites'];
function write(directory,file,value){
  const bytes=Buffer.from(typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
  fs.writeFileSync(path.join(directory,file),bytes);return sha(bytes);
}
function candidate(id,name,address){return {source:'overture',external_id:id,name,address,type:'restaurant',category:'restaurant',city:'Boston',state:'MA',zip_code:'02110',lat:42.355123,lng:-71.061234,is_active:false,needs_manual_review:true,phone:null,website:null};}
function packet(rows){
  const directory=path.join(temporary,'intake');fs.mkdirSync(directory);
  const provenance=Object.fromEntries(rows.map(row=>[row.external_id,{release:'fictional-native-publication',existence_confidence:.99,
    verification_status:'provider_record_not_independently_verified',sources:[{dataset:'fictional_native_qa_only',property:'',record_id:row.external_id}],intake_identity_keys:[],raw_provider_fields:{}}]));
  const manifest={version:1,scope:'inactive_venue_intake',files:{
    'candidate-import.json':write(directory,'candidate-import.json',{ifExists:'skip',rows}),
    'provenance.json':write(directory,'provenance.json',provenance),
    'report.json':write(directory,'report.json',{release:'fictional-native-publication',input_sha256:sha('fictional local input'),candidate_count:rows.length,production_import_ready:false,production_writes:false})},
    evidence:[{kind:'source',path:'source.txt',sha256:write(directory,'source.txt','Fictional native QA only; never real venue evidence.\n')},
      {kind:'notice',path:'notice.txt',sha256:write(directory,'notice.txt','Fictional native QA only.\n')}],held:[]};
  const packetSha=write(directory,'intake-manifest.json',manifest);
  return {directory,packetSha,loaded:intake.loadPacket(directory,packetSha)};
}
function proposal(name,p,rows,mutate){
  const value={version:1,scope:'reviewed_venue_publication',preparation_status:'prepared_not_applied',action:'publish',intake_packet_sha256:p.packetSha,
    rows:rows.map(row=>({source:row.source,external_id:row.external_id,expected_identity:intake.canonicalRow(row),
      facts:Object.fromEntries(Object.entries({name:row.name,address:row.address,website:'https://example.com/fictional/'+row.external_id}).map(([key,value])=>[key,{value,source_url:'https://example.com/fictional/'+row.external_id,observed_at:today}])),
      review_note:'Fictional native test evidence; no real venue or publication claim.'}))};
  if(mutate)mutate(value);
  const file=path.join(temporary,name+'.json'),proposalSha=write(temporary,name+'.json',value);
  return {file,proposalSha,value,load:()=>publication.loadProposal(file,proposalSha,{intakeDirectory:p.directory})};
}
function withdrawal(name,receipt,rows){
  const value={version:1,scope:'reviewed_venue_publication',preparation_status:'prepared_not_applied',action:'withdraw',publication_receipt_id:receipt.operation_id,
    rows:rows.map(row=>({source:row.source,external_id:row.external_id,reason:'Fictional native withdrawal to exercise reference preservation.'}))};
  const file=path.join(temporary,name+'.json'),proposalSha=write(temporary,name+'.json',value);
  return {file,proposalSha,load:()=>publication.loadProposal(file,proposalSha)};
}
async function allRows(table){return (await appPool.query('SELECT to_jsonb(t) AS row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows.map(item=>item.row);}
async function snapshot(){const result={};for(const table of tables)result[table]=await allRows(table);return result;}
async function apply(p,plan,operator='native-disposable-qa'){return publication.apply(operatorPool,p,target,{planSha:plan.plan_sha256,operator});}
async function waitForRelationWaiters(want){
  for(let attempt=0;attempt<150;attempt++){
    const count=(await appPool.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='relation' AND query LIKE 'LOCK TABLE public.venues,%'")).rows[0].n;
    if(count>=want)return;await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.fail('Expected '+want+' actual PostgreSQL relation lock waiters');
}
function assertOnlyReviewedChanged(before,after,action){
  const allowed=action==='publish'?['name','address','website','field_provenance','is_active','needs_manual_review','review_reasons','updated_at']:['is_active','needs_manual_review','review_reasons','updated_at'];
  for(const key of Object.keys(before))if(!allowed.includes(key))assert.deepEqual(after[key],before[key],'Unexpected changed field '+key);
  for(const key of ['hours_json','hours_display','is_open_now','image_url','cover_image_url','image_urls','rating','review_count','buzz_score','going_count','friends_going','phone','price_level','reservation_url','reservation_live'])assert.equal(after[key],null,'Unknown claim must remain null: '+key);
  assert.equal(after.id,before.id);
}
async function run(){
  const baselineId=crypto.randomUUID(),user=crypto.randomUUID();
  await appPool.query("INSERT INTO venues(id,slug,name,address,type,source,is_active) VALUES($1,'native-existing-magnolia','Existing Magnolia','100 Unrelated Road','restaurant','manual',true)",[baselineId]);
  await appPool.query("INSERT INTO users(id,username,email,display_name) VALUES($1,'native_publication_private','native-publication@example.invalid','Fictional local fixture')",[user]);
  const rows=[candidate('pub-a','Aster Pavilion','501 Meadow Street'),candidate('pub-b','Cedar Lantern','502 Meadow Street'),candidate('pub-c','Zinnia Hall','503 Meadow Street'),candidate('pub-d','Iris Stage','504 Meadow Street'),candidate('pub-e','Myrtle Kitchen','505 Meadow Street'),candidate('pub-f','Poppy House','506 Meadow Street')];
  const p=packet(rows),first=proposal('first',p,rows.slice(0,2)),loaded=first.load();
  assert.throws(()=>publication.targetFromEnv({DATABASE_URL:connection}),error=>error.code==='TARGET_REQUIRED');
  assert.throws(()=>publication.targetFromEnv({PUBLICATION_DATABASE_URL:connection+'?host=example.com',PUBLICATION_TLS_MODE:'disable'}),error=>error.code==='INVALID_TARGET');
  assert.throws(()=>publication.targetFromEnv({PUBLICATION_DATABASE_URL:'postgresql://user@example.com:5432/test',PUBLICATION_TLS_MODE:'disable'}),error=>error.code==='INVALID_TARGET');
  assert.throws(()=>publication.loadProposal(first.file,'f'.repeat(64),{intakeDirectory:p.directory}),error=>error.code==='PROPOSAL_HASH_MISMATCH');
  assert.throws(()=>{loaded.proposal.rows[0].facts.name.value='Mutation';},TypeError);
  await assert.rejects(publication.preview(operatorPool,structuredClone(loaded),target),error=>error.code==='INVALID_PROPOSAL');
  await assert.rejects(publication.preview({options:{connectionString:'postgresql://wrong@127.0.0.1:5432/db',ssl:false}},loaded,target),error=>error.code==='INVALID_TARGET');
  for(const [name,mutate]of [
    ['extra-claim',x=>{x.rows[0].facts.hours_display={value:'Always open',source_url:'https://example.com/',observed_at:today};}],
    ['identity-rewrite',x=>{x.rows[0].expected_identity.address='Changed location';}],
    ['foreign-evidence',x=>{x.rows[0].facts.name.source_url='https://other.example.com/';}],
    ['rename',x=>{x.rows[0].facts.name.value='Renamed without intake review';}],
    ['repeat',x=>{x.rows.push(x.rows[0]);}]
  ])assert.throws(()=>proposal(name,p,rows.slice(0,1),mutate).load(),error=>error.code==='INVALID_PROPOSAL');
  const validated=spawnSync(process.execPath,['src/operations/reviewed-venue-publication.cjs','validate','--proposal',first.file,'--proposal-sha',first.proposalSha,'--intake-packet',p.directory],{cwd:root,encoding:'utf8',env:{...process.env,PUBLICATION_DATABASE_URL:'deliberately-invalid',DATABASE_URL:'deliberately-invalid'}});
  assert.equal(validated.status,0,validated.stderr);assert.equal(JSON.parse(validated.stdout).database_accessed,false);
  await assert.rejects(publication.preview(operatorPool,loaded,target),error=>error.code==='UNSAFE_SCHEMA');
  const intakePlan=await intake.preview(operatorPool,p.loaded,intakeTarget);assert.equal(intakePlan.insert_count,6);
  await intake.apply(operatorPool,p.loaded,intakeTarget,{planSha:intakePlan.plan_sha256,operator:'native-inactive-intake'});
  const migration=fs.readFileSync(path.join(root,'migrations/021_reviewed_venue_publication.sql'),'utf8');
  await appPool.query(migration);await appPool.query(migration);
  const ids=Object.fromEntries((await allRows('venues')).filter(v=>v.external_id).map(v=>[v.external_id,v.id]));
  await appPool.query('INSERT INTO favorites(user_id,venue_id) VALUES($1,$2),($1,$3)',[user,ids['pub-a'],baselineId]);
  const base='http://127.0.0.1:'+server.address().port+'/api';
  assert.equal((await fetch(base+'/venues/'+ids['pub-a'])).status,404);
  console.log('PASS offline exact-byte validation, immutable source identity, claim mask, explicit target and migration guards; original pre-021 intake accepted');

  let plan=await publication.preview(operatorPool,loaded,target),before=await snapshot();
  await assert.rejects(publication.apply(operatorPool,loaded,target,{planSha:'0'.repeat(64),operator:'native'}),error=>error.code==='PLAN_CHANGED');
  assert.deepEqual(await snapshot(),before);
  await appPool.query("UPDATE venues SET description='Independent catalog correction' WHERE id=$1",[baselineId]);
  before=await snapshot();await assert.rejects(apply(loaded,plan),error=>error.code==='PLAN_CHANGED');assert.deepEqual(await snapshot(),before);
  await appPool.query('UPDATE venues SET website=$2 WHERE id=$1',[ids['pub-a'],'https://example.com/unreviewed']);
  before=await snapshot();await assert.rejects(publication.preview(operatorPool,loaded,target),error=>error.code==='UNSAFE_RECORD');assert.deepEqual(await snapshot(),before);
  await appPool.query('UPDATE venues SET website=NULL WHERE id=$1',[ids['pub-a']]);
  const source=(await appPool.query("SELECT provenance FROM venue_source_records WHERE external_id='pub-a'")).rows[0].provenance;
  await appPool.query("UPDATE venue_source_records SET provenance=provenance||'{\"drift\":true}'::jsonb WHERE external_id='pub-a'");
  before=await snapshot();await assert.rejects(publication.preview(operatorPool,loaded,target),error=>error.code==='UNSAFE_RECORD');assert.deepEqual(await snapshot(),before);
  await appPool.query("UPDATE venue_source_records SET provenance=$1::jsonb WHERE external_id='pub-a'",[JSON.stringify(source)]);
  const duplicate=crypto.randomUUID();
  await appPool.query("INSERT INTO venues(id,slug,name,address,city,state,type,is_active) VALUES($1,'native-new-duplicate','Aster Pavilion','501 Meadow St.','Boston','MA','restaurant',false)",[duplicate]);
  await assert.rejects(publication.preview(operatorPool,loaded,target),error=>error.code==='UNSAFE_RECORD');await appPool.query('DELETE FROM venues WHERE id=$1',[duplicate]);
  const stale=proposal('stale-evidence',p,rows.slice(2,3),x=>{for(const fact of Object.values(x.rows[0].facts))fact.observed_at=new Date(Date.now()-35*86400000).toISOString().slice(0,10);}).load();
  await assert.rejects(publication.preview(operatorPool,stale,target),error=>error.code==='STALE_EVIDENCE');
  plan=await publication.preview(operatorPool,loaded,target);before=await snapshot();
  await appPool.query('ALTER TABLE venues ALTER COLUMN website TYPE varchar(501)');
  await assert.rejects(apply(loaded,plan),error=>error.code==='PLAN_CHANGED');assert.deepEqual(await snapshot(),before);
  await appPool.query('ALTER TABLE venues ALTER COLUMN website TYPE varchar(500)');
  console.log('PASS stale catalog and schema previews, changed staged facts, altered source ledger, new duplicate identity and stale source observations reject without writes');

  await appPool.query("ALTER TABLE venues ADD CONSTRAINT qa_publish_second_row_failure CHECK(NOT is_active OR external_id <> 'pub-b')");
  plan=await publication.preview(operatorPool,loaded,target);before=await snapshot();
  await assert.rejects(apply(loaded,plan),error=>error.code==='23514');assert.deepEqual(await snapshot(),before);
  await appPool.query('ALTER TABLE venues DROP CONSTRAINT qa_publish_second_row_failure');
  await appPool.query("ALTER TABLE venue_publication_operations ADD CONSTRAINT qa_audit_failure CHECK(operator <> 'native-reject-audit')");
  plan=await publication.preview(operatorPool,loaded,target);before=await snapshot();
  await assert.rejects(apply(loaded,plan,'native-reject-audit'),error=>error.code==='23514');assert.deepEqual(await snapshot(),before);
  await appPool.query('ALTER TABLE venue_publication_operations DROP CONSTRAINT qa_audit_failure');
  console.log('PASS second-venue constraint failure and final audit insertion failure each roll back every earlier update and receipt');

  plan=await publication.preview(operatorPool,loaded,target);before=await snapshot();
  const receipt=await apply(loaded,plan),after=await snapshot();assert.equal(receipt.changed,2);
  const selected=new Set(receipt.venue_ids);
  assert.deepEqual(after.venues.filter(v=>!selected.has(v.id)),before.venues.filter(v=>!selected.has(v.id)));
  for(const table of ['venue_source_records','venue_import_batches','users','favorites'])assert.deepEqual(after[table],before[table]);
  for(const id of selected){const old=before.venues.find(v=>v.id===id),current=after.venues.find(v=>v.id===id);assertOnlyReviewedChanged(old,current,'publish');assert.equal(current.is_active,true);assert.deepEqual(Object.keys(current.field_provenance).sort(),['address','name','website']);}
  const audit=after.venue_publication_operations[0];assert.equal(audit.operator,'native-disposable-qa');assert.equal(audit.records.length,2);assert.deepEqual(audit.preview,plan);
  const detailResponse=await fetch(base+'/venues/'+ids['pub-a']);assert.equal(detailResponse.status,200);
  const detail=await detailResponse.json();assert.deepEqual(detail.reviewed_fields,['address','name','website']);assert.equal(detail.hours_json,null);assert.equal(detail.rating,null);assert.equal(detail.booking.status,'not_available');
  const replay=await apply(loaded,plan);assert.equal(replay.replayed,true);assert.equal(replay.newly_changed,0);assert.equal(replay.current_state_recertified,false);assert.deepEqual(await snapshot(),after);
  assert.equal((await publication.preview(operatorPool,loaded,target)).already_applied,true);
  await assert.rejects(publication.apply(operatorPool,loaded,target,{planSha:'f'.repeat(64),operator:'native'}),error=>error.code==='PLAN_CHANGED');
  console.log('PASS exact selected-ID publication, original private references and all unknown claims preserved, public evidence visible, immutable before/after audit and no-write replay');

  const withdraw=withdrawal('withdraw-first',receipt,rows.slice(0,1)).load(),withdrawPlan=await publication.preview(operatorPool,withdraw,target);
  before=await snapshot();await appPool.query("UPDATE venues SET description='Later ordinary correction' WHERE id=$1",[baselineId]);
  await assert.rejects(apply(withdraw,withdrawPlan),error=>error.code==='PLAN_CHANGED');
  const currentWithdrawal=await publication.preview(operatorPool,withdraw,target);before=await snapshot();
  const withdrawn=await apply(withdraw,currentWithdrawal),afterWithdrawal=await snapshot();assert.equal(withdrawn.changed,1);
  const hidden=afterWithdrawal.venues.find(v=>v.id===ids['pub-a']);assert.equal(hidden.is_active,false);assertOnlyReviewedChanged(before.venues.find(v=>v.id===hidden.id),hidden,'withdraw');
  assert.deepEqual(afterWithdrawal.venues.filter(v=>v.id!==hidden.id),before.venues.filter(v=>v.id!==hidden.id));
  for(const table of ['venue_source_records','venue_import_batches','users','favorites'])assert.deepEqual(afterWithdrawal[table],before[table]);
  assert.equal((await fetch(base+'/venues/'+hidden.id)).status,404);
  assert.equal((await apply(withdraw,currentWithdrawal)).replayed,true);
  assert.equal((await apply(loaded,plan)).replayed,true);assert.deepEqual(await snapshot(),afterWithdrawal,'Delayed old publication replay must never reactivate a withdrawn venue');
  console.log('PASS stale withdrawal rejected, exact audited withdrawal preserves identity and saves, and delayed publication retry cannot reactivate it');

  const race=proposal('concurrent-publication',p,rows.slice(2,3)).load(),racePlan=await publication.preview(operatorPool,race,target);
  let control=await appPool.connect(),pending;
  try{
    await control.query('BEGIN');await control.query('LOCK TABLE venues IN ROW EXCLUSIVE MODE');
    pending=Promise.all([apply(race,racePlan),apply(race,racePlan)]);pending.catch(()=>{});await waitForRelationWaiters(2);
  }finally{await control.query('ROLLBACK');control.release();}
  const raced=await pending;assert.equal(raced.filter(r=>r.replayed).length,1);assert.equal(new Set(raced.map(r=>r.operation_id)).size,1);
  const writer=proposal('ordinary-writer',p,rows.slice(3,4)).load(),writerPlan=await publication.preview(operatorPool,writer,target);
  const receipts=(await allRows('venue_publication_operations')).length;control=await appPool.connect();
  try{
    await control.query('BEGIN');await control.query("UPDATE venues SET short_desc='Concurrent correction retained' WHERE id=$1",[baselineId]);
    pending=apply(writer,writerPlan);pending.catch(()=>{});await waitForRelationWaiters(1);await control.query('COMMIT');
  }finally{await control.query('ROLLBACK');control.release();}
  await assert.rejects(pending,error=>error.code==='PLAN_CHANGED');assert.equal((await allRows('venue_publication_operations')).length,receipts);
  assert.equal((await appPool.query('SELECT is_active FROM venues WHERE id=$1',[ids['pub-d']])).rows[0].is_active,false);
  assert.equal((await appPool.query('SELECT short_desc FROM venues WHERE id=$1',[baselineId])).rows[0].short_desc,'Concurrent correction retained');
  console.log('PASS actual PostgreSQL table locks serialize concurrent publication retries and reject stale state after ordinary writers commit');
}
(async()=>{
  appPool=req('./src/config/database');
  assert.equal((await appPool.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n,0,'Refuse nonempty schema');
  const app=req('./src/server');await app.locals.initializeDatabase();
  assert(parseInt((await appPool.query('SHOW server_version_num')).rows[0].server_version_num)>=180000,'Requires native PostgreSQL 18+');
  operatorPool=new Pool({connectionString:target.connectionString,ssl:target.ssl,max:4,connectionTimeoutMillis:5000});operatorPool.on('error',()=>{});
  server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
  await run();console.log('PASS reviewed venue publication native acceptance completed; production_writes=false');
})().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;}).finally(async()=>{
  if(server)await new Promise(resolve=>server.close(resolve));if(operatorPool)await operatorPool.end();if(appPool)await appPool.end();fs.rmSync(temporary,{recursive:true,force:true});
});
