'use strict';
// Durable media state. Network I/O never occurs inside these transactions.
const crypto=require('node:crypto');
const H=require('../launch/shared');
const {ASSET}=require('./cloudinary-media');
const VERSION='durable-media-cleanup-2026-11-29';
const REASONS=new Set(['account_deleted','avatar_replaced','avatar_removed','attachment_failed','provider_uncertain','moderation','abandoned_upload','asset_removed']);
const ERRORS=new Set(['provider_unavailable','provider_rejected','provider_malformed','ownership_mismatch','configuration_missing','upload_outcome_unknown']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
async function installed(db){
 const r=(await db.query("SELECT to_regclass('public.media_upload_intents') AS intents,to_regclass('public.media_cleanup_jobs') AS jobs")).rows[0];
 if(!r?.intents||!r.jobs)return false;
 return !!(await db.query('SELECT 1 FROM launch_schema_versions WHERE version=$1',[VERSION])).rows.length;
}
async function lockAccount(db,req,revision=null){
 const u=(await db.query('SELECT id,auth_version,is_active,is_suspended,profile_revision,avatar_url FROM users WHERE id=$1 FOR UPDATE',[req.user.id])).rows[0];
 if(!u||u.is_active!==true||u.is_suspended===true||Number(u.auth_version)!==Number(req.user.auth_version)||!Number.isInteger(req.authExpires)||req.authExpires<=Math.floor(Date.now()/1000)
  ||(await db.query('SELECT 1 FROM auth_revocations WHERE token_hash=$1 AND expires_at>NOW()',[req.authTokenHash])).rows.length)throw new H.HttpError(401,'Your session changed while uploading. Sign in again.','SESSION_REVOKED');
 if(revision!==null&&u.profile_revision!==revision)throw new H.HttpError(409,'Your profile changed while uploading. Reload the saved profile before retrying.','STALE_PROFILE');
 return u;
}
async function begin(pool,req,kind,cloud,revision){
 if(!['avatar','post'].includes(kind)||!/^[-a-z0-9_]+$/i.test(cloud||''))throw new H.HttpError(400,'Invalid media intent');
 return H.transaction(pool,async db=>{
  await lockAccount(db,req,revision);
  const id=crypto.randomUUID(),publicId='scenelink/'+req.user.id+'/'+kind+'/'+crypto.randomUUID(),token=crypto.randomBytes(32).toString('hex');
  return (await db.query(`INSERT INTO media_upload_intents(id,owner_id,kind,cloud,public_id,ownership_token,upload_lease_until)
   VALUES($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '90 seconds') RETURNING *`,[id,req.user.id,kind,cloud,publicId,token])).rows[0];
 });
}
async function queue(db,id,reason){
 if(!UUID.test(id||'')||!REASONS.has(reason))throw Error('Invalid cleanup obligation');
 // COMMIT acknowledgement can be lost after attachment actually committed.
 // Compensation must never destroy that still-attached image. Account deletion
 // and explicit retirement are the only paths that cancel attached media.
 const rows=(await db.query("UPDATE media_upload_intents SET cancel_requested=true,state='cleanup_pending',updated_at=NOW() WHERE id=$1 AND state<>'cleaned' AND ($2<>'attachment_failed' OR state<>'attached') RETURNING id",[id,reason])).rows;
 if(!rows.length)return false;
 await db.query('INSERT INTO media_cleanup_jobs(intent_id,reason) VALUES($1,$2) ON CONFLICT(intent_id) DO NOTHING',[id,reason]);
 return true;
}
async function cancel(pool,id,reason){return H.transaction(pool,db=>queue(db,id,reason));}
function validateReceipt(intent,receipt){
 if(!receipt||receipt.cloud!==intent.cloud||receipt.public_id!==intent.public_id||!ASSET.test(receipt.asset_id||'')
  ||intent.provider_asset_id&&intent.provider_asset_id!==receipt.asset_id)throw Object.assign(Error('ownership_mismatch'),{code:'ownership_mismatch'});
}
async function recordReceipt(db,id,receipt,settled){
 const intent=(await db.query('SELECT * FROM media_upload_intents WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!intent||intent.state==='cleaned')throw Error('Media intent is unavailable');
 validateReceipt(intent,receipt);
 return (await db.query(`UPDATE media_upload_intents SET provider_asset_id=$2,verified_at=COALESCE(verified_at,NOW()),
   provider_settled=provider_settled OR $3,updated_at=NOW() WHERE id=$1 RETURNING *`,[id,receipt.asset_id,settled===true])).rows[0];
}
async function verified(pool,id,receipt){return H.transaction(pool,db=>recordReceipt(db,id,receipt,true));}
async function retireAvatar(db,owner,url,reason){
 if(!url||!await installed(db))return 0;
 const rows=(await db.query("SELECT id,upload_intent_id FROM media_assets WHERE owner_id=$1 AND url=$2 AND kind='avatar' AND upload_intent_id IS NOT NULL ORDER BY id",[owner,url])).rows;
 for(const row of rows){await queue(db,row.upload_intent_id,reason);await db.query('DELETE FROM media_assets WHERE id=$1 AND owner_id=$2',[row.id,owner]);}
 return rows.length;
}
async function attach(pool,req,intentId,receipt,revision){
 return H.transaction(pool,async db=>{
  const user=await lockAccount(db,req,revision);
  const intent=(await db.query('SELECT * FROM media_upload_intents WHERE id=$1 FOR UPDATE',[intentId])).rows[0];
  if(!intent||intent.owner_id!==req.user.id||intent.state!=='uploading'||intent.cancel_requested||!intent.provider_settled||!intent.verified_at)throw new H.HttpError(409,'This upload is being removed. Please select the image again.','UPLOAD_CANCELLED');
  validateReceipt(intent,receipt);
  const asset=(await db.query(`INSERT INTO media_assets(owner_id,url,thumb_url,mime_type,width,height,bytes,kind,upload_intent_id)
   VALUES($1,$2,$2,'image/webp',$3,$4,$5,$6,$7) RETURNING id,url,thumb_url,width,height,kind`,[req.user.id,receipt.url,receipt.width,receipt.height,receipt.bytes,intent.kind,intentId])).rows[0];
  if(intent.kind==='avatar'){
   await db.query('UPDATE users SET avatar_url=$1,profile_revision=profile_revision+1,updated_at=NOW() WHERE id=$2',[receipt.url,req.user.id]);
   await retireAvatar(db,req.user.id,user.avatar_url,'avatar_replaced');
  }
  await db.query("UPDATE media_upload_intents SET state='attached',updated_at=NOW() WHERE id=$1",[intentId]);
  return asset;
 });
}
async function accountDeletion(db,owner,receiptId){
 const ready=await installed(db);
 const relations=(await db.query("SELECT to_regclass('public.media_assets') AS media,to_regclass('public.posts') AS posts")).rows[0];
 let legacy=relations.media?(await db.query(ready?'SELECT count(*)::int AS n FROM media_assets WHERE owner_id=$1 AND upload_intent_id IS NULL':'SELECT count(*)::int AS n FROM media_assets WHERE owner_id=$1',[owner])).rows[0].n:0;
 // Older APIs stored URLs without a media record. A URL is not provider
 // ownership; count unresolved references without copying it into a destroy job.
 // JSON field extraction keeps the pre-media historical receipt schema usable.
 legacy+=(await db.query(`SELECT count(*)::int AS n FROM users u WHERE u.id=$1 AND NULLIF(btrim(to_jsonb(u)->>'avatar_url'),'') IS NOT NULL
  ${relations.media?"AND NOT EXISTS(SELECT 1 FROM media_assets m WHERE m.owner_id=u.id AND m.url=to_jsonb(u)->>'avatar_url')":''}`,[owner])).rows[0].n;
 if(relations.posts)legacy+=(await db.query(`SELECT count(DISTINCT p.image_url)::int AS n FROM posts p WHERE p.user_id=$1 AND NULLIF(btrim(p.image_url),'') IS NOT NULL
  ${relations.media?'AND NOT EXISTS(SELECT 1 FROM media_assets m WHERE m.owner_id=p.user_id AND m.url=p.image_url)':''}
  AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id=p.user_id AND to_jsonb(u)->>'avatar_url'=p.image_url)`,[owner])).rows[0].n;
 let pending=0;
 if(ready){
  const intents=(await db.query("SELECT id FROM media_upload_intents WHERE owner_id=$1 AND state<>'cleaned' ORDER BY id FOR UPDATE",[owner])).rows;
  for(const intent of intents)if(await queue(db,intent.id,'account_deleted'))pending++;
  await db.query('UPDATE user_deletions SET media_cleanup_pending=$2,media_cleanup_unverified=$3 WHERE id=$1',[receiptId,pending,legacy]);
 }
 return {status:pending?(legacy?'pending_and_manual_review':'pending'):(legacy?'manual_review_required':'not_required'),pending,unverified:legacy};
}
function intentScope(ids){
 if(ids===undefined)return null;
 if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string'||!UUID.test(id))||new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)throw Error('Invalid cleanup scope');
 return Object.freeze(ids.map(id=>id.toLowerCase()));
}
async function recover(pool,limit=20,intentIds){
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid recovery batch');
 const scope=intentScope(intentIds);
 return H.transaction(pool,async db=>{
  const rows=(await db.query(`SELECT id FROM media_upload_intents i WHERE state<>'cleaned' AND
   (owner_id IS NULL OR state='uploading' AND upload_lease_until<NOW())
   AND NOT EXISTS(SELECT 1 FROM media_cleanup_jobs j WHERE j.intent_id=i.id)
   ${scope?'AND i.id=ANY($2::uuid[])':''}
   ORDER BY id FOR UPDATE SKIP LOCKED LIMIT $1`,scope?[limit,scope]:[limit])).rows;
  for(const row of rows)await queue(db,row.id,'abandoned_upload');
  return rows.length;
 });
}
async function claim(pool,intentIds){
 const scope=intentScope(intentIds);
 return H.transaction(pool,async db=>{
  const token=crypto.randomUUID();
  const r=await db.query(`WITH candidate AS (SELECT id FROM media_cleanup_jobs WHERE
    ((state='pending' AND available_at<=NOW()) OR (state='leased' AND lease_until<NOW()))
    ${scope?'AND intent_id=ANY($2::uuid[])':''}
    ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
   UPDATE media_cleanup_jobs j SET state='leased',lease_token=$1,lease_until=NOW()+INTERVAL '90 seconds',attempts=attempts+1
   FROM candidate c WHERE j.id=c.id RETURNING j.*`,scope?[token,scope]:[token]);return r.rows[0]||null;
 });
}
async function finish(pool,job,outcome){
 return H.transaction(pool,async db=>{
  const intent=(await db.query('SELECT * FROM media_upload_intents WHERE id=$1 FOR UPDATE',[job.intent_id])).rows[0];
  if(!intent)return false;
  const current=(await db.query("SELECT * FROM media_cleanup_jobs WHERE id=$1 AND state='leased' AND lease_token=$2 FOR UPDATE",[job.id,job.lease_token])).rows[0];
  if(!current)return false;
  const complete=outcome==='complete'&&intent.provider_settled;
  const error=complete?null:(ERRORS.has(outcome)?outcome:'provider_unavailable');
  const blocked=error==='ownership_mismatch'||error==='configuration_missing';
  const delay=Math.min(3600,Math.max(30,Math.pow(2,Math.min(current.attempts,10))*15));
  await db.query(`UPDATE media_cleanup_jobs SET state=$3,lease_token=NULL,lease_until=NULL,last_error=$4,
    available_at=NOW()+($5::int*INTERVAL '1 second'),completed_at=CASE WHEN $3='complete' THEN NOW() ELSE NULL END
    WHERE id=$1 AND lease_token=$2`,[job.id,job.lease_token,complete?'complete':blocked?'blocked':'pending',error,delay]);
  if(complete){
   // Do not retain the former owner/path/provider identifiers after confirmed cleanup.
   await db.query(`UPDATE media_upload_intents SET state='cleaned',owner_id=NULL,public_id=NULL,ownership_token=NULL,
    provider_asset_id=NULL,updated_at=NOW() WHERE id=$1`,[intent.id]);
  }
  return true;
 });
}
async function renew(pool,job){
 return !!(await pool.query("UPDATE media_cleanup_jobs SET lease_until=NOW()+INTERVAL '90 seconds' WHERE id=$1 AND state='leased' AND lease_token=$2 AND lease_until>NOW() RETURNING id",[job.id,job.lease_token])).rows.length;
}
function worker({pool,adapter,enabled=false,intentIds}){
 const scope=intentScope(intentIds);
 async function runOne(){
  if(!enabled)return {status:'disabled'};
  if(!await installed(pool))throw Error('Durable media migration required');
  if(!adapter)return {status:'blocked',reason:'configuration_missing'};
  await recover(pool,20,scope||undefined);
  const job=await claim(pool,scope||undefined);if(!job)return {status:'idle'};
  let outcome='provider_unavailable';
  try{
   let intent=(await pool.query('SELECT * FROM media_upload_intents WHERE id=$1',[job.intent_id])).rows[0];
   if(!intent||intent.cloud!==adapter.cloud||!intent.cancel_requested||intent.state!=='cleanup_pending')throw Object.assign(Error('ownership_mismatch'),{code:'ownership_mismatch'});
   if(!intent.provider_asset_id||!intent.provider_settled){
    const receipt=await adapter.lookup(intent);
    if(!receipt){outcome='upload_outcome_unknown';const recorded=await finish(pool,job,outcome);return{status:recorded?'pending':'lease_lost',reason:outcome};}
    intent=await H.transaction(pool,db=>recordReceipt(db,intent.id,receipt,false));
   }
   // Fence and renew after any lookup/receipt work, before destructive I/O.
   if(!await renew(pool,job))return{status:'lease_lost'};
   const result=await adapter.destroy(intent);
   if(!['ok','not found'].includes(result))throw Object.assign(Error('provider_malformed'),{code:'provider_malformed'});
   // An uncertain request may still complete later. Its absence/destruction is
   // never a terminal proof; retain the durable identifier and keep reconciling.
   outcome=intent.provider_settled?'complete':'upload_outcome_unknown';
  }catch(error){outcome=ERRORS.has(error?.code)?error.code:'provider_unavailable';}
  const recorded=await finish(pool,job,outcome);
  return {status:recorded?(outcome==='complete'?'complete':['configuration_missing','ownership_mismatch'].includes(outcome)?'blocked':'pending'):'lease_lost',...(outcome==='complete'?{}:{reason:outcome})};
 }
 async function runBatch(limit=20){
  if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid cleanup batch');
  const counts={complete:0,pending:0,blocked:0,lease_lost:0};
  for(let n=0;n<limit;n++){const r=await runOne();if(['idle','disabled'].includes(r.status))return{...counts,stopped:r.status};counts[r.status]++;if(r.status==='blocked'&&r.reason==='configuration_missing')break;}
  return counts;
 }
 return {runOne,runBatch};
}
module.exports={VERSION,installed,begin,queue,cancel,verified,attach,retireAvatar,accountDeletion,recover,claim,finish,worker};
