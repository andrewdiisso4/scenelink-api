'use strict';
const crypto=require('node:crypto');
const {verified}=require('../launch/verification');
const {transaction}=require('../launch/shared');
const {oauthError}=require('./oauth-errors');
const FIELDS='id,email,display_name,username,avatar_url,bio,neighborhood,city,role,created_at,auth_version,is_active,is_suspended,email_verified_at,verified_email,oauth_provider,oauth_id';
async function installed(db){return !!(await db.query("SELECT to_regclass('public.oauth_provider_identities') AS relation")).rows[0]?.relation;}
async function locate(db,input){
 const {provider,subject,clientId,email}=input;
 const ids=(await db.query(`SELECT DISTINCT user_id AS id FROM oauth_provider_identities WHERE provider=$1 AND provider_subject=$2 AND client_id IN ('',$3)
  UNION SELECT id FROM users WHERE oauth_provider=$1 AND oauth_id=$2`,[provider,subject,clientId])).rows;
 if(ids.length>1)throw oauthError(409,'OAUTH_IDENTITY_CONFLICT');
 let row=ids.length?(await db.query('SELECT '+FIELDS+' FROM users WHERE id=$1',[ids[0].id])).rows[0]:(await db.query('SELECT '+FIELDS+' FROM users WHERE lower(email)=lower($1)',[email])).rows[0];
 if(row){
  if(!row.is_active||row.is_suspended)throw oauthError(403,'OAUTH_ACCOUNT_UNAVAILABLE');
  if(row.email.toLowerCase()!==email.toLowerCase())throw oauthError(401,'OAUTH_TOKEN_INVALID');
  if(!ids.length&&!verified(row))throw oauthError(409,'ACCOUNT_LINK_VERIFICATION_REQUIRED');
 }
 return row||null;
}
async function remember(db,userId,provider,clientId,subject){
 if(!['google','apple'].includes(provider)||!subject)return;
 const result=await db.query(`INSERT INTO oauth_provider_identities(user_id,provider,client_id,provider_subject) VALUES($1,$2,$3,$4)
  ON CONFLICT(provider,client_id,provider_subject) DO UPDATE SET provider_subject=EXCLUDED.provider_subject
  WHERE oauth_provider_identities.user_id=EXCLUDED.user_id RETURNING user_id`,[userId,provider,clientId||'',subject]);
 if(!result.rows.length)throw oauthError(409,'OAUTH_IDENTITY_CONFLICT');
}
async function upsert(db,input,{expectedId,expectedExisting,username,welcome}={}){
 const email=input.email.toLowerCase();
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scenelink:oauth-email:'+email]);
 let user=await locate(db,{...input,email});
 if(expectedId&&((user&&user.id!==expectedId)||(!user&&expectedExisting)))throw oauthError(409,'OAUTH_ACCOUNT_CHANGED');
 if(user){
  user=(await db.query('SELECT '+FIELDS+' FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
  if(!user||!user.is_active||user.is_suspended)throw oauthError(403,'OAUTH_ACCOUNT_UNAVAILABLE');
  if(user.email.toLowerCase()!==email)throw oauthError(401,'OAUTH_TOKEN_INVALID');
  const alreadyBound=(user.oauth_provider===input.provider&&user.oauth_id===input.subject)||(await db.query("SELECT 1 FROM oauth_provider_identities WHERE user_id=$1 AND provider=$2 AND provider_subject=$3 AND client_id IN ('',$4)",[user.id,input.provider,input.subject,input.clientId])).rows.length>0;
  if(!alreadyBound&&!verified(user))throw oauthError(409,'ACCOUNT_LINK_VERIFICATION_REQUIRED');
  // Preserve every previous binding before updating the compatibility columns.
  if(user.oauth_provider!==input.provider||user.oauth_id!==input.subject)await remember(db,user.id,user.oauth_provider,'',user.oauth_id);
  await remember(db,user.id,input.provider,input.clientId,input.subject);
  // The verified exact-client binding supersedes only its own historical duplicate.
  await db.query("DELETE FROM oauth_provider_identities WHERE user_id=$1 AND provider=$2 AND provider_subject=$3 AND client_id=''",[user.id,input.provider,input.subject]);
  await db.query('UPDATE users SET oauth_provider=$2,oauth_id=$3,email_verified_at=NOW(),verified_email=lower(email),updated_at=NOW() WHERE id=$1',[user.id,input.provider,input.subject]);
  return{...user,oauth_provider:input.provider,oauth_id:input.subject,email_verified:true,_is_new:false};
 }
 const id=expectedId||crypto.randomUUID();
 for(let i=0;i<5;i++){
  const name=username(email),r=await db.query(`INSERT INTO users(id,email,password_hash,display_name,username,avatar_url,bio,neighborhood,oauth_provider,oauth_id,email_verified_at,verified_email)
   VALUES($1,$2::text,NULL,$3,$4,$5,'','Back Bay',$6,$7,NOW(),lower($2::text)) ON CONFLICT DO NOTHING RETURNING ${FIELDS}`,
   [id,email,input.displayName,name,input.avatar||null,input.provider,input.subject]);
  if(r.rows[0]){user=r.rows[0];await remember(db,user.id,input.provider,input.clientId,input.subject);await welcome.enqueue(db,user);return{...user,email_verified:true,_is_new:true};}
  const taken=await db.query('SELECT 1 FROM users WHERE lower(username)=lower($1)',[name]);if(!taken.rows.length)throw oauthError(409,'OAUTH_ACCOUNT_CHANGED');
 }
 throw oauthError(503,'OAUTH_USERNAME_UNAVAILABLE');
}
async function signIn(pool,input,helpers){return transaction(pool,db=>upsert(db,input,helpers));}
module.exports={installed,locate,remember,upsert,signIn};
