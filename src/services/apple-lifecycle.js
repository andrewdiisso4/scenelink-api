'use strict';
const crypto=require('node:crypto');
const H=require('../launch/shared');
const P=require('./apple-provider');
const linked=require('./oauth-linked-identities');
const HASH=/^[a-f0-9]{64}$/,hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const ERRORS=new Set(['configuration_missing','key_unavailable','ciphertext_invalid','binding_mismatch','provider_unavailable','provider_rejected','provider_malformed','exchange_outcome_unknown']);
async function installed(db){
 const r=(await db.query("SELECT to_regclass('public.apple_authorizations') AS authorizations,to_regclass('public.apple_revocation_jobs') AS jobs,to_regclass('public.apple_oauth_challenges') AS challenges,to_regclass('public.oauth_provider_identities') AS identities")).rows[0];
 return !!(r?.authorizations&&r.jobs&&r.challenges&&r.identities);
}
function enabled(env){return env.APPLE_TOKEN_LIFECYCLE_ENABLED==='true';}
async function settings(db,env){
 const configuration=P.config(env),ring=P.keyring(env);
 if(!enabled(env)||env.APPLE_REVOCATION_WORKER_ENABLED!=='true'||!configuration||!ring||!await installed(db))throw P.fail('configuration_missing');
 return{configuration,ring};
}
async function challenge(pool,verifier,configuration){
 if(!HASH.test(verifier||''))throw P.fail('OAUTH_TOKEN_INVALID');
 const id=crypto.randomUUID(),nonce=crypto.randomBytes(32).toString('hex'),state=crypto.randomBytes(32).toString('hex');
 await pool.query(`INSERT INTO apple_oauth_challenges(id,verifier_hash,nonce_hash,state_hash,client_id,redirect_uri,expires_at)
  VALUES($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '5 minutes')`,[id,hash(verifier),hash(nonce),hash(state),configuration.clientId,configuration.redirectURI]);
 return{mode:'authorization_code',challenge_id:id,nonce,state,client_id:configuration.clientId,redirect_uri:configuration.redirectURI,expires_in:300};
}
async function consume(pool,body,configuration){
 if(!H.UUID.test(body.challenge_id||'')||!HASH.test(body.browser_verifier||'')||!HASH.test(body.state||''))throw P.fail('OAUTH_TOKEN_INVALID');
 const row=(await pool.query(`UPDATE apple_oauth_challenges SET consumed_at=NOW() WHERE id=$1 AND verifier_hash=$2 AND state_hash=$3
  AND client_id=$4 AND redirect_uri=$5 AND consumed_at IS NULL AND expires_at>NOW() RETURNING *`,
 [body.challenge_id,hash(body.browser_verifier),hash(body.state),configuration.clientId,configuration.redirectURI])).rows[0];
 if(!row)throw P.fail('OAUTH_TOKEN_INVALID');return row;
}
function claims(payload,c){
 if(!payload||!P.bounded(payload.sub,255)||!P.bounded(payload.email,254)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)||![true,'true'].includes(payload.email_verified)
   ||!P.bounded(payload.nonce,256)||hash(payload.nonce)!==c.nonce_hash)throw P.fail('OAUTH_TOKEN_INVALID');
 return payload;
}
async function queue(db,id,reason){
 await db.query(`INSERT INTO apple_revocation_jobs(authorization_id,reason) VALUES($1,$2) ON CONFLICT(authorization_id) DO NOTHING`,[id,reason]);
}
async function abandon(pool,id){
 await H.transaction(pool,async db=>{
  const row=(await db.query('SELECT state FROM apple_authorizations WHERE id=$1 FOR UPDATE',[id])).rows[0];
  // A lost COMMIT acknowledgement must not revoke an attached authorization.
  if(!row||['attached','cleaned'].includes(row.state))return;
  await db.query("UPDATE apple_authorizations SET state='cleanup_pending',updated_at=NOW() WHERE id=$1",[id]);await queue(db,id,'sign_in_failed');
 });
}
async function signIn({pool,body,configuration,ring,adapter,username,welcome}){
 if(!P.bounded(body.authorization_code,4096)||!/^[\x21-\x7e]+$/.test(body.authorization_code)||!P.bounded(body.id_token))throw P.fail('OAUTH_TOKEN_INVALID');
 const c=await consume(pool,body,configuration),incoming=claims(await adapter.verify(body.id_token),c);
 const codeHash=crypto.createHash('sha256').update(body.authorization_code,'ascii').digest().subarray(0,16).toString('base64url');
 if(incoming.c_hash!==codeHash)throw P.fail('OAUTH_TOKEN_INVALID');
 const first=body.user?.name?.firstName,last=body.user?.name?.lastName;
 const displayName=[first,last].filter(x=>typeof x==='string').join(' ').trim().slice(0,80)||incoming.email.split('@')[0].slice(0,80);
 const input={provider:'apple',subject:incoming.sub,clientId:configuration.clientId,email:incoming.email.toLowerCase(),displayName,avatar:null};
 const intent=await H.transaction(pool,async db=>{
  const user=await linked.locate(db,input),accountId=user?.id||crypto.randomUUID();
  const row=(await db.query(`INSERT INTO apple_authorizations(id,account_binding,client_id,provider_subject,nonce_hash,state,exchange_until)
   VALUES($1,$2,$3,$4,$5,'exchanging',NOW()+INTERVAL '90 seconds') RETURNING *`,[c.id,accountId,input.clientId,input.subject,c.nonce_hash])).rows[0];
  return{...row,existing:!!user};
 });
 try{
  const exchanged=await adapter.exchange(body.authorization_code);
  // Retain the received token and signed proof before any further asynchronous
  // verification. Quarantine never grants attachment or revocation authority.
  const envelope=P.seal(JSON.stringify({refreshToken:exchanged.refreshToken,idToken:exchanged.idToken}),intent,ring);
  // Durable encrypted capture commits before the account can be authenticated.
  await H.transaction(pool,async db=>{
   const result=await db.query(`UPDATE apple_authorizations SET token_envelope=$2::jsonb,token_received_at=NOW(),state=CASE WHEN state='cleanup_pending' THEN state ELSE 'captured' END,updated_at=NOW()
    WHERE id=$1 AND state IN ('exchanging','cleanup_pending') RETURNING state`,[intent.id,JSON.stringify(envelope)]);
   if(!result.rows.length)throw P.fail('binding_mismatch');
   await db.query("UPDATE apple_revocation_jobs SET state='pending',last_error=NULL,available_at=NOW() WHERE authorization_id=$1 AND state='blocked' AND last_error='exchange_outcome_unknown'",[intent.id]);
  });
  const returned=claims(await adapter.verify(exchanged.idToken),c);
  if(returned.sub!==incoming.sub||returned.email.toLowerCase()!==incoming.email.toLowerCase())throw P.fail('binding_mismatch');
  await pool.query("UPDATE apple_authorizations SET token_verified=true WHERE id=$1 AND state<>'cleaned'",[intent.id]);
  const user=await H.transaction(pool,async db=>{
   // Account lock precedes authorization lock, matching deletion's order.
   const user=await linked.upsert(db,input,{expectedId:intent.account_binding,expectedExisting:intent.existing,username,welcome});
   const auth=(await db.query('SELECT state FROM apple_authorizations WHERE id=$1 FOR UPDATE',[intent.id])).rows[0];
   if(auth?.state!=='captured'||(await db.query('SELECT 1 FROM apple_revocation_jobs WHERE authorization_id=$1',[intent.id])).rows.length)throw P.fail('binding_mismatch');
   await db.query("UPDATE apple_authorizations SET owner_id=$2,state='attached',updated_at=NOW() WHERE id=$1",[intent.id,user.id]);return user;
  });
  welcome.kick();return user;
 }catch(error){try{await abandon(pool,intent.id);}catch{}throw error;}
}
async function accountDeletion(db,user){
 if(!await installed(db))return{status:user.oauth_provider==='apple'?'manual_action_required':'not_recorded',pending:0,manual:user.oauth_provider==='apple'?1:0};
 const rows=(await db.query("SELECT * FROM apple_authorizations WHERE account_binding=$1 AND state<>'cleaned' ORDER BY id FOR UPDATE",[user.id])).rows;
 for(const row of rows){await db.query("UPDATE apple_authorizations SET state='cleanup_pending',owner_id=NULL,updated_at=NOW() WHERE id=$1",[row.id]);await queue(db,row.id,'account_deleted');}
 const legacy=(await db.query("SELECT DISTINCT provider_subject FROM oauth_provider_identities WHERE user_id=$1 AND provider='apple'",[user.id])).rows;
 // A corrupt/duplicate historical binding must not prevent local deletion.
 if(user.oauth_provider==='apple'&&user.oauth_id&&!legacy.some(x=>x.provider_subject===user.oauth_id))legacy.push({provider_subject:user.oauth_id});
  const manual=legacy.filter(identity=>!rows.some(row=>row.provider_subject===identity.provider_subject&&row.token_envelope)).length;
  const uncertain=rows.filter(row=>!row.token_envelope).length,pending=rows.filter(row=>row.token_envelope).length;
 return{status:manual||uncertain?'manual_action_required':pending?'pending':'not_recorded',pending,manual:manual+uncertain};
}
async function recover(pool){
 return H.transaction(pool,async db=>{
  const rows=(await db.query(`SELECT id FROM apple_authorizations WHERE (state IN ('exchanging','captured') AND exchange_until<NOW())
   OR (state='attached' AND owner_id IS NULL) ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 100`)).rows;
  for(const row of rows){await db.query("UPDATE apple_authorizations SET state='cleanup_pending',updated_at=NOW() WHERE id=$1",[row.id]);await queue(db,row.id,'abandoned_exchange');}
  // Challenges carry only random hashes and expire after five minutes; remove bounded expired rows.
  await db.query("DELETE FROM apple_oauth_challenges WHERE id IN (SELECT id FROM apple_oauth_challenges WHERE expires_at<NOW()-INTERVAL '1 day' ORDER BY id LIMIT 100)");return rows.length;
 });
}
async function claim(pool){
 return H.transaction(pool,async db=>{
  const job=(await db.query(`SELECT * FROM apple_revocation_jobs WHERE (state='pending' AND available_at<=NOW()) OR (state='leased' AND lease_until<NOW())
   ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
  if(!job)return null;
  return(await db.query("UPDATE apple_revocation_jobs SET state='leased',lease_token=$2,lease_until=NOW()+INTERVAL '90 seconds',attempts=attempts+1 WHERE id=$1 RETURNING *",[job.id,crypto.randomUUID()])).rows[0];
 });
}
async function fence(pool,job){return(await pool.query("UPDATE apple_revocation_jobs SET lease_until=NOW()+INTERVAL '90 seconds' WHERE id=$1 AND state='leased' AND lease_token=$2 AND lease_until>NOW() RETURNING id",[job.id,job.lease_token])).rows.length===1;}
async function finish(pool,job,error){
 return H.transaction(pool,async db=>{
  // Deletion/capture lock authorization then queue. Keep the same order here.
  const row=(await db.query('SELECT * FROM apple_authorizations WHERE id=$1 FOR UPDATE',[job.authorization_id])).rows[0];
  const current=(await db.query("SELECT id FROM apple_revocation_jobs WHERE id=$1 AND state='leased' AND lease_token=$2 AND lease_until>NOW() FOR UPDATE",[job.id,job.lease_token])).rows[0];
  if(!current)return false;
  // A late successful exchange may commit after this worker's empty read but
  // before its acknowledgement. Recheck under the same locks as capture.
  if(error==='exchange_outcome_unknown'&&row?.token_envelope){
   await db.query("UPDATE apple_revocation_jobs SET state='pending',lease_token=NULL,lease_until=NULL,last_error=NULL,available_at=NOW() WHERE id=$1",[job.id]);return 'pending';
  }
  if(!error){
   if(row?.state!=='cleanup_pending'||!row.token_envelope)throw P.fail('binding_mismatch');
   await db.query("UPDATE apple_authorizations SET state='cleaned',account_binding=NULL,owner_id=NULL,client_id=NULL,provider_subject=NULL,token_envelope=NULL,nonce_hash=NULL,token_received_at=NULL,updated_at=NOW() WHERE id=$1",[row.id]);
   await db.query("UPDATE apple_revocation_jobs SET state='complete',lease_token=NULL,lease_until=NULL,last_error=NULL,completed_at=NOW() WHERE id=$1",[job.id]);return true;
  }
  const code=ERRORS.has(error)?error:'provider_unavailable';
  const blocked=['configuration_missing','key_unavailable','ciphertext_invalid','binding_mismatch','exchange_outcome_unknown'].includes(code);
  await db.query(`UPDATE apple_revocation_jobs SET state=$2,lease_token=NULL,lease_until=NULL,last_error=$3,
   available_at=NOW()+($4::int*INTERVAL '1 second') WHERE id=$1`,[job.id,blocked?'blocked':'pending',code,Math.min(3600,30*2**Math.min(job.attempts-1,7))]);return true;
 });
}
function worker({pool,adapter,ring,enabled=false}){
 return{
  async runOne(){
   if(!enabled)return{status:'disabled'};
   if(!adapter||!ring)return{status:'blocked',reason:'configuration_missing'};
   await recover(pool);const job=await claim(pool);if(!job)return{status:'idle'};
   try{
    const auth=(await pool.query('SELECT * FROM apple_authorizations WHERE id=$1',[job.authorization_id])).rows[0];
    if(auth?.state!=='cleanup_pending'||auth.client_id!==adapter.clientId)throw P.fail('binding_mismatch');
    if(!auth.token_envelope)throw P.fail('exchange_outcome_unknown');
    let receipt;try{receipt=JSON.parse(P.open(auth.token_envelope,auth,ring));}catch(error){throw P.fail(error.code||'ciphertext_invalid');}
    if(!P.bounded(receipt.refreshToken,8192)||!P.bounded(receipt.idToken))throw P.fail('ciphertext_invalid');
    if(!auth.token_verified){
     const payload=claims(await adapter.verify(receipt.idToken,{at:Math.floor(new Date(auth.token_received_at).getTime()/1000)}),auth);
     if(payload.sub!==auth.provider_subject)throw P.fail('binding_mismatch');
    }
    if(!await fence(pool,job))return{status:'lease_lost'};
    if(await adapter.revoke(receipt.refreshToken)!==true)throw P.fail('provider_malformed');
    return{status:await finish(pool,job,null)?'complete':'lease_lost'};
   }catch(error){
    const code=error.code==='OAUTH_TOKEN_INVALID'?'binding_mismatch':ERRORS.has(error.code)?error.code:'provider_unavailable';
    const result=await finish(pool,job,code);if(!result)return{status:'lease_lost'};if(result==='pending')return{status:'pending'};
    return{status:['configuration_missing','key_unavailable','ciphertext_invalid','binding_mismatch','exchange_outcome_unknown'].includes(code)?'blocked':'pending',reason:code};
   }
  },
  async runBatch(limit=20){if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid batch limit');const counts={complete:0,pending:0,blocked:0,lease_lost:0};for(let i=0;i<limit;i++){const result=await this.runOne();if(['idle','disabled'].includes(result.status))break;counts[result.status]++;if(result.reason==='configuration_missing'&&!adapter)break;}return counts;}
 };
}
module.exports={installed,enabled,settings,challenge,consume,claims,signIn,accountDeletion,abandon,recover,claim,fence,finish,worker,hash};
