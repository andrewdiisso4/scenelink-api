#!/usr/bin/env node
'use strict';
// Explicit operator only: no HTTP route, startup hook, provider call or auto-activation.
const fs=require('node:fs'),crypto=require('node:crypto');
const intake=require('./inactive-venue-intake.cjs');
const {safePublicHttps}=require('../services/venue-helpers');
const {validDate}=require('../services/venue-facts');
const {hash,digest}=intake;
const KIND='reviewed_venue_publication_v1',VERSION='reviewed-venue-publication-2026-11-29';
const SHA=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_ROWS=20,MAX_AGE_DAYS=30,TABLES=['venues','venue_source_records','venue_import_batches','venue_publication_operations'];
const loadedProposals=new WeakSet(),explicitTargets=new WeakSet();
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
function exactKeys(value,keys,label){if(!object(value)||Object.keys(value).sort().join('|')!==keys.slice().sort().join('|'))fail('INVALID_PROPOSAL','Unexpected fields in '+label);}
function text(value,max,label){if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>max||/[\u0000-\u001f\u007f]/.test(value))fail('INVALID_PROPOSAL','Invalid '+label);return value;}
function url(value){const result=safePublicHttps(value);if(!result||result!==value)fail('INVALID_PROPOSAL','Use an exact canonical public HTTPS evidence URL');return result;}
function loadProposal(file,expectedSha,{intakeDirectory}={}){
  if(!SHA.test(expectedSha||''))fail('PROPOSAL_HASH_REQUIRED','Supply the independently reviewed proposal SHA-256');
  const stat=fs.statSync(file);if(!stat.isFile()||stat.size>2*1024*1024)fail('INVALID_PROPOSAL','Proposal must be a bounded regular file');
  const bytes=fs.readFileSync(file);if(hash(bytes)!==expectedSha)fail('PROPOSAL_HASH_MISMATCH','Proposal differs from the reviewed bytes');
  const proposal=JSON.parse(bytes);
  const publish=proposal.action==='publish';
  if(!publish&&proposal.action!=='withdraw')fail('INVALID_PROPOSAL','Choose publish or withdraw');
  exactKeys(proposal,['version','scope','preparation_status','action','rows',publish?'intake_packet_sha256':'publication_receipt_id'],'proposal');
  if(proposal.version!==1||proposal.scope!=='reviewed_venue_publication'||proposal.preparation_status!=='prepared_not_applied')fail('INVALID_PROPOSAL','Unsupported proposal or preparation status');
  if(!Array.isArray(proposal.rows)||!proposal.rows.length||proposal.rows.length>MAX_ROWS)fail('INVALID_PROPOSAL','Review between one and twenty records');
  let packet=null;
  if(publish){
    if(!SHA.test(proposal.intake_packet_sha256||'')||!intakeDirectory)fail('INVALID_PROPOSAL','Publication requires its exact reviewed intake packet');
    packet=intake.loadPacket(intakeDirectory,proposal.intake_packet_sha256);
  }else if(!UUID.test(proposal.publication_receipt_id||'')||intakeDirectory)fail('INVALID_PROPOSAL','Withdrawal requires the original publication receipt and no intake override');
  const seen=new Set();
  for(const row of proposal.rows){
    exactKeys(row,publish?['source','external_id','expected_identity','facts','review_note']:['source','external_id','reason'],'row');
    if(row.source!=='overture')fail('INVALID_PROPOSAL','This bounded operator accepts source-ledger-backed Overture intake only');
    text(row.external_id,300,'source identity');if(seen.has(row.external_id))fail('INVALID_PROPOSAL','Repeated source identity');seen.add(row.external_id);
    if(!publish){text(row.reason,1000,'withdrawal reason');continue;}
    const original=packet.bundle.rows.find(x=>x.external_id===row.external_id);
    if(!original||digest(row.expected_identity)!==digest(intake.canonicalRow(original)))fail('INVALID_PROPOSAL','Expected identity does not match the exact intake packet');
    exactKeys(row.facts,['name','address','website'],'reviewed facts');
    for(const [field,fact]of Object.entries(row.facts)){
      exactKeys(fact,['value','source_url','observed_at'],'fact evidence');
      text(fact.value,field==='website'?500:300,field);url(fact.source_url);
      if(!validDate(fact.observed_at))fail('INVALID_PROPOSAL','Use a valid, non-future evidence observation date');
      if(field==='website')url(fact.value);
      else if(fact.value!==row.expected_identity[field])fail('INVALID_PROPOSAL','Initial publication cannot rewrite the staged name or address');
    }
    if(Object.values(row.facts).some(fact=>new URL(fact.source_url).hostname!==new URL(row.facts.website.value).hostname))fail('INVALID_PROPOSAL','Initial name, address and website evidence must be on the proposed official website host');
    text(row.review_note,1000,'review note');
  }
  const result=freeze({sha256:expectedSha,proposal,intake:packet});loadedProposals.add(result);return result;
}
function targetFromEnv(env=process.env){
  if(!env.PUBLICATION_DATABASE_URL)fail('TARGET_REQUIRED','Set PUBLICATION_DATABASE_URL explicitly; DATABASE_URL is never used');
  const target=intake.targetFromEnv({INTAKE_DATABASE_URL:env.PUBLICATION_DATABASE_URL,INTAKE_TLS_MODE:env.PUBLICATION_TLS_MODE});
  explicitTargets.add(target);return target;
}
function invocation(pool,p,target){
  if(!loadedProposals.has(p))fail('INVALID_PROPOSAL','Use loadProposal to verify and freeze the reviewed bytes');
  if(!explicitTargets.has(target)||pool.options?.connectionString!==target.connectionString||digest(pool.options?.ssl??null)!==digest(target.ssl)
    ||['host','port','user','password','database'].some(key=>pool.options?.[key]!==undefined))fail('INVALID_TARGET','Pool must use only the explicit validated publication connection');
}
async function transaction(pool,readOnly,run){
  const db=await pool.connect();
  try{
    await db.query(readOnly?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
    await db.query("SET LOCAL lock_timeout='5s'");await db.query("SET LOCAL statement_timeout='30s'");
    await db.query("SET LOCAL idle_in_transaction_session_timeout='30s'");await db.query('SET LOCAL search_path=pg_catalog,public');
    const result=await run(db);await db.query('COMMIT');return result;
  }catch(error){try{await db.query('ROLLBACK');}catch(_){}throw error;}finally{db.release();}
}
async function schemaState(db){
  const relations=(await db.query(`SELECT c.relname,c.relkind,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname`,[TABLES])).rows;
  if(relations.length!==4||relations.some(x=>x.relkind!=='r'||x.relrowsecurity))fail('UNSAFE_SCHEMA','Require the ordinary non-RLS intake and publication tables');
  const columns=(await db.query(`SELECT table_name,column_name,udt_name,is_nullable,column_default,is_generated,is_identity,
    numeric_precision,numeric_scale,character_maximum_length,datetime_precision FROM information_schema.columns
    WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position`,[TABLES])).rows;
  const required={venues:{id:'uuid',field_provenance:'jsonb',is_active:'bool',needs_manual_review:'bool',review_reasons:'jsonb',updated_at:'timestamptz'},
    venue_source_records:{source:'text',external_id:'text',venue_id:'uuid',import_batch_id:'uuid',provenance:'jsonb'},
    venue_import_batches:{id:'uuid',source_report:'jsonb'},venue_publication_operations:{id:'uuid',action:'text',proposal_sha256:'bpchar',plan_sha256:'bpchar',target_fingerprint:'bpchar',operator:'text',publication_receipt_id:'uuid',proposal:'jsonb',preview:'jsonb',records:'jsonb',receipt:'jsonb'}};
  for(const [table,fields]of Object.entries(required))for(const [name,type]of Object.entries(fields)){
    const c=columns.find(x=>x.table_name===table&&x.column_name===name);
    if(!c||c.udt_name!==type||c.is_generated!=='NEVER'||c.is_identity==='YES')fail('UNSAFE_SCHEMA','Unexpected required field '+table+'.'+name);
  }
  for(const name of ['name','address','website','source','external_id']){
    const c=columns.find(x=>x.table_name==='venues'&&x.column_name===name);
    if(!c||!['varchar','text'].includes(c.udt_name))fail('UNSAFE_SCHEMA','Unexpected venue text field '+name);
  }
  if(columns.some(c=>c.is_generated!=='NEVER'||c.is_identity==='YES'))fail('UNSAFE_SCHEMA','Generated publication/intake columns require separate review');
  const constraints=(await db.query(`SELECT c.relname,con.contype,pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname,con.contype,definition`,[TABLES])).rows;
  const has=(table,type,pattern)=>constraints.some(x=>x.relname===table&&x.contype===type&&pattern.test(x.definition));
  if(!has('venues','p',/^PRIMARY KEY \(id\)$/)||!has('venue_import_batches','p',/^PRIMARY KEY \(id\)$/)
    ||!has('venue_source_records','p',/^PRIMARY KEY \(source, external_id\)$/)
    ||!has('venue_source_records','f',/^FOREIGN KEY \(venue_id\) REFERENCES (?:public\.)?venues\(id\) ON DELETE RESTRICT$/)
    ||!has('venue_source_records','f',/^FOREIGN KEY \(import_batch_id\) REFERENCES (?:public\.)?venue_import_batches\(id\) ON DELETE RESTRICT$/)
    ||!has('venue_publication_operations','p',/^PRIMARY KEY \(id\)$/)
    ||!has('venue_publication_operations','u',/^UNIQUE \(proposal_sha256\)$/)
    ||!has('venue_publication_operations','u',/^UNIQUE \(plan_sha256\)$/)
    ||!has('venue_publication_operations','f',/^FOREIGN KEY \(publication_receipt_id\) REFERENCES (?:public\.)?venue_publication_operations\(id\) ON DELETE RESTRICT$/))fail('UNSAFE_SCHEMA','Required identity, receipt or reference constraints are missing');
  const triggers=(await db.query(`SELECT c.relname,t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND NOT t.tgisinternal AND t.tgenabled<>'D'`,[TABLES])).rows;
  if(triggers.length)fail('UNSAFE_SCHEMA','Enabled custom publication/intake triggers require separate review');
  if(!(await db.query('SELECT 1 FROM public.launch_schema_versions WHERE version=$1',[VERSION])).rows.length)fail('UNSAFE_SCHEMA','Explicit migration 021 receipt is missing');
  return digest({relations,columns,constraints});
}
async function actualTarget(db,target){
  const identity=(await db.query(`SELECT current_database() AS database,current_user AS role,
    inet_server_addr()::text AS server_address,inet_server_port() AS server_port,current_setting('server_version_num') AS server_version`)).rows[0];
  return digest({connection:target.fingerprint,identity});
}
async function catalogState(db){
  const catalog={};
  for(const [key,table]of [['venues','venues'],['sources','venue_source_records'],['batches','venue_import_batches']])
    catalog[key]=(await db.query('SELECT to_jsonb(t) AS row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows.map(x=>x.row);
  return {...catalog,fingerprint:digest(catalog)};
}
function validateStoredOperation(row,targetFingerprint){
  const r=row.receipt;
  const plan=row.preview,unhashed={...plan};delete unhashed.plan_sha256;
  if(!object(r)||!object(plan)||!object(row.proposal)||r.kind!==KIND||plan.kind!==KIND||r.operation_id!==row.id
    ||r.proposal_sha256!==row.proposal_sha256||r.plan_sha256!==row.plan_sha256||r.action!==row.action||row.proposal.action!==row.action
    ||r.target_fingerprint!==targetFingerprint||row.target_fingerprint!==targetFingerprint||plan.target_fingerprint!==targetFingerprint
    ||plan.plan_sha256!==row.plan_sha256||digest(unhashed)!==row.plan_sha256||plan.proposal_sha256!==row.proposal_sha256||plan.action!==row.action
    ||!Array.isArray(row.records)||!row.records.length||row.records.length>MAX_ROWS||!Array.isArray(plan.outcomes)
    ||r.changed!==row.records.length||r.newly_changed!==row.records.length||r.replayed!==false||r.operator!==row.operator
    ||plan.record_count!==row.records.length||plan.outcomes.length!==row.records.length
    ||digest(r.venue_ids)!==digest(row.records.map(x=>x.venue_id))
    ||(row.action==='withdraw'?row.publication_receipt_id!==row.proposal.publication_receipt_id:row.publication_receipt_id!==null))fail('INVALID_RECEIPT','Stored publication receipt has inconsistent audit facts');
  for(let index=0;index<row.records.length;index++){
    const record=row.records[index],outcome=plan.outcomes[index];
    if(!object(record)||!object(outcome)||!object(record.before)||!object(record.after)||!object(record.source)
      ||!object(outcome.before)||!object(outcome.changes)||!object(outcome.source))fail('INVALID_RECEIPT','Stored audit record is incomplete');
    const expected={...outcome.before,...outcome.changes},actual={...record.after};delete expected.updated_at;delete actual.updated_at;
    if(record.venue_id!==outcome.venue_id||record.reason!==outcome.reason||digest(record.before)!==digest(outcome.before)
      ||digest(record.source)!==digest(outcome.source)||digest(expected)!==digest(actual))fail('INVALID_RECEIPT','Stored before/after audit differs from the reviewed plan');
  }
  return r;
}
function validatedReceipt(row,p,targetFingerprint){
  const r=validateStoredOperation(row,targetFingerprint);
  if(r.proposal_sha256!==p.sha256||r.action!==p.proposal.action||digest(row.proposal)!==digest(p.proposal))fail('INVALID_RECEIPT','Existing receipt does not match this proposal');
  return {...r,replayed:true,newly_changed:0,current_state_recertified:false};
}
async function priorReceipt(db,p,targetFingerprint){
  const rows=(await db.query('SELECT to_jsonb(t) AS row FROM public.venue_publication_operations t WHERE proposal_sha256=$1',[p.sha256])).rows;
  if(rows.length>1)fail('INVALID_RECEIPT','Ambiguous publication receipt');
  return rows.length?validatedReceipt(rows[0].row,p,targetFingerprint):null;
}
function initialSnapshot(snapshot,current){
  // Migration021 can add empty provenance after an older inactive intake.
  const expected={...snapshot};if(!Object.hasOwn(expected,'field_provenance'))expected.field_provenance={};
  return digest(expected)===digest(current);
}
function proposedFacts(row){return Object.fromEntries(Object.entries(row.facts).map(([key,value])=>[key,{status:'reviewed',...value}]));}
async function makePlan(db,p,catalog,schema,targetFingerprint){
  const publish=p.proposal.action==='publish',outcomes=[];
  const reconciled=publish?intake.planRows(p.intake,catalog):null;
  let publication=null;
  if(!publish){
    publication=(await db.query('SELECT to_jsonb(t) AS row FROM public.venue_publication_operations t WHERE id=$1',[p.proposal.publication_receipt_id])).rows[0]?.row;
    if(!publication||publication.action!=='publish'||!Array.isArray(publication.records)||publication.target_fingerprint!==targetFingerprint)fail('UNSAFE_RECORD','Withdrawal needs the original publication receipt on this target');
    validateStoredOperation(publication,targetFingerprint);
  }
  for(const row of p.proposal.rows){
    const source=catalog.sources.find(s=>s.source===row.source&&s.external_id===row.external_id);
    const before=source&&catalog.venues.find(v=>v.id===source.venue_id);
    if(!source||!before||before.source!==row.source||before.external_id!==row.external_id)fail('UNSAFE_RECORD','Target is not a matching persisted intake source identity');
    let changes;
    if(publish){
      const batch=catalog.batches.find(b=>b.id===source.import_batch_id),report=batch?.source_report;
      const snapshot=report?.inserted_snapshots?.find(s=>s.venue?.id===before.id);
      if(report?.operator_kind!=='inactive_venue_intake_v1'||report.packet_sha256!==p.proposal.intake_packet_sha256
        ||report.intake_receipt?.batch_id!==batch.id||report.intake_receipt?.packet_sha256!==p.proposal.intake_packet_sha256
        ||!snapshot||digest(snapshot.source)!==digest(source)||!initialSnapshot(snapshot.venue,before))fail('UNSAFE_RECORD','Staged venue or source differs from its audited intake snapshot');
      if(before.is_active!==false||before.needs_manual_review!==true||digest(Object.fromEntries(Object.keys(row.expected_identity).map(key=>[key,before[key]])))!==digest(row.expected_identity))fail('UNSAFE_RECORD','Publication only accepts the unchanged inactive intake identity');
      const match=reconciled.find(x=>x.external_id===row.external_id);
      if(match?.action!=='skip_existing'||match.existing_venue_ids.length!==1||match.existing_venue_ids[0]!==before.id)fail('UNSAFE_RECORD','Current catalog reconciliation requires independent identity review');
      if(Object.values(row.facts).some(f=>Date.now()-Date.parse(f.observed_at+'T00:00:00Z')>MAX_AGE_DAYS*86400000))fail('STALE_EVIDENCE','Refresh official-source evidence before preparing a new publication preview');
      if(digest(before.field_provenance)!==digest({}))fail('UNSAFE_RECORD','Initial publication requires unchanged empty staged field provenance');
      changes={name:row.facts.name.value,address:row.facts.address.value,website:row.facts.website.value,field_provenance:proposedFacts(row),is_active:true,needs_manual_review:false,review_reasons:[]};
    }else{
      const original=publication.records.find(r=>r.venue_id===before.id&&r.source?.source===row.source&&r.source?.external_id===row.external_id);
      if(!original||before.is_active!==true)fail('UNSAFE_RECORD','Only currently active records from the named publication can be withdrawn');
      changes={is_active:false,needs_manual_review:true,review_reasons:['reviewed_publication_withdrawn']};
    }
    outcomes.push({venue_id:before.id,source,before,changes,reason:publish?row.review_note:row.reason,
      ...(publication?{publication_snapshot_sha256:digest(publication)}:{})});
  }
  const plan={kind:KIND,action:p.proposal.action,proposal_sha256:p.sha256,target_fingerprint:targetFingerprint,
    schema_fingerprint:schema,catalog_fingerprint:catalog.fingerprint,record_count:outcomes.length,outcomes};
  return {...plan,plan_sha256:digest(plan)};
}
async function preview(pool,p,target){
  invocation(pool,p,target);
  return transaction(pool,true,async db=>{
    const schema=await schemaState(db),targetFingerprint=await actualTarget(db,target),prior=await priorReceipt(db,p,targetFingerprint);
    if(prior)return {kind:KIND,already_applied:true,receipt:prior,plan_sha256:prior.plan_sha256};
    return makePlan(db,p,await catalogState(db),schema,targetFingerprint);
  });
}
async function apply(pool,p,target,{planSha,operator}={}){
  invocation(pool,p,target);
  if(!SHA.test(planSha||'')||typeof operator!=='string'||!operator.trim()||operator.length>200||/[\u0000-\u001f\u007f]/.test(operator))fail('APPLY_REVIEW_REQUIRED','Apply requires the exact preview digest and an operator identity');
  return transaction(pool,false,async db=>{
    await db.query('LOCK TABLE public.venues,public.venue_source_records,public.venue_import_batches,public.venue_publication_operations IN SHARE ROW EXCLUSIVE MODE');
    const schema=await schemaState(db),targetFingerprint=await actualTarget(db,target),prior=await priorReceipt(db,p,targetFingerprint);
    if(prior){if(prior.plan_sha256!==planSha)fail('PLAN_CHANGED','This proposal was applied under a different preview');return prior;}
    const catalog=await catalogState(db),plan=await makePlan(db,p,catalog,schema,targetFingerprint);
    if(plan.plan_sha256!==planSha)fail('PLAN_CHANGED','Target, schema, catalog or reviewed before-state changed; review a new preview');
    const records=[];
    for(const outcome of plan.outcomes){
      const values=[],assignments=Object.entries(outcome.changes).map(([field,value])=>{
        values.push(['field_provenance','review_reasons'].includes(field)?JSON.stringify(value):value);
        return '"'+field+'"=$'+values.length+(['field_provenance','review_reasons'].includes(field)?'::jsonb':'');
      });
      values.push(outcome.venue_id);
      const after=(await db.query('UPDATE public.venues SET '+assignments.join(',')+',updated_at=clock_timestamp() WHERE id=$'+values.length+' RETURNING to_jsonb(venues) AS row',values)).rows[0]?.row;
      const expected={...outcome.before,...outcome.changes};delete expected.updated_at;
      const compared={...after};delete compared.updated_at;
      if(!after||digest(compared)!==digest(expected))fail('UNSAFE_WRITE','Stored record differs from the exact reviewed change mask');
      records.push({venue_id:outcome.venue_id,source:outcome.source,before:outcome.before,after,reason:outcome.reason});
    }
    const after=await catalogState(db),ids=new Set(records.map(r=>r.venue_id));
    const untouched=c=>({venues:c.venues.filter(v=>!ids.has(v.id)),sources:c.sources,batches:c.batches});
    if(digest(untouched(catalog))!==digest(untouched(after)))fail('BASELINE_CHANGED','Unselected venues or intake provenance changed');
    const id=crypto.randomUUID(),receipt={kind:KIND,operation_id:id,action:p.proposal.action,proposal_sha256:p.sha256,plan_sha256:planSha,target_fingerprint:targetFingerprint,
      changed:records.length,newly_changed:records.length,venue_ids:records.map(r=>r.venue_id),operator:operator.trim(),replayed:false};
    await db.query(`INSERT INTO public.venue_publication_operations(id,action,proposal_sha256,plan_sha256,target_fingerprint,operator,publication_receipt_id,proposal,preview,records,receipt)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb)`,[id,p.proposal.action,p.sha256,planSha,targetFingerprint,operator.trim(),p.proposal.publication_receipt_id||null,JSON.stringify(p.proposal),JSON.stringify(plan),JSON.stringify(records),JSON.stringify(receipt)]);
    return receipt;
  });
}
function parseArgs(args){
  const command=args.shift(),result={command},allowed=new Set(['proposal','proposal-sha','intake-packet','plan-sha','operator']);
  if(!['validate','preview','apply'].includes(command))fail('USAGE','Use validate, preview or apply');
  while(args.length){const key=args.shift();if(!key?.startsWith('--')||!allowed.has(key.slice(2))||Object.hasOwn(result,key.slice(2))||!args.length)fail('USAGE','Unknown, repeated or missing CLI option');result[key.slice(2)]=args.shift();}
  if(!result.proposal||!result['proposal-sha']||(command!=='apply'&&(result['plan-sha']||result.operator)))fail('USAGE','Use --proposal and --proposal-sha; apply additionally requires --plan-sha and --operator');
  return result;
}
async function main(){
  const args=parseArgs(process.argv.slice(2)),p=loadProposal(args.proposal,args['proposal-sha'],{intakeDirectory:args['intake-packet']});
  if(args.command==='validate'){console.log(JSON.stringify({kind:KIND,proposal_sha256:p.sha256,action:p.proposal.action,record_count:p.proposal.rows.length,database_accessed:false,publication_ready:false,preparation_status:'prepared_not_applied'},null,2));return;}
  const target=targetFromEnv(),{Pool}=require('pg'),pool=new Pool({connectionString:target.connectionString,ssl:target.ssl,max:1,connectionTimeoutMillis:10000});pool.on('error',()=>{});
  try{console.log(JSON.stringify(await(args.command==='preview'?preview(pool,p,target):apply(pool,p,target,{planSha:args['plan-sha'],operator:args.operator})),null,2));}finally{await pool.end();}
}
module.exports={loadProposal,targetFromEnv,preview,apply,hash,digest,MAX_ROWS,MAX_AGE_DAYS};
if(require.main===module)main().catch(error=>{
  const known=new Set(['PROPOSAL_HASH_REQUIRED','PROPOSAL_HASH_MISMATCH','INVALID_PROPOSAL','TARGET_REQUIRED','INVALID_TARGET','UNSAFE_SCHEMA','INVALID_RECEIPT','UNSAFE_RECORD','STALE_EVIDENCE','APPLY_REVIEW_REQUIRED','PLAN_CHANGED','UNSAFE_WRITE','BASELINE_CHANGED','USAGE']);
  const code=known.has(error.code)?error.code:'PUBLICATION_FAILED';
  console.error(JSON.stringify({error:code,message:known.has(error.code)?error.message:'Publication operation failed; inspect controlled diagnostics without logging credentials.'}));process.exitCode=1;
});
