#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const lifecycle=require('../services/apple-lifecycle'),provider=require('../services/apple-provider');
const {targetFromEnv}=require('./inactive-venue-intake.cjs');
async function main(){
 const [command,argument,...extra]=process.argv.slice(2),limit=argument===undefined?20:Number(argument);
 if(!['status','run','resume-configuration'].includes(command)||extra.length||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid command');
 if(fs.existsSync(path.resolve('.env'))||fs.existsSync(path.join(__dirname,'../../.env')))throw Error('Prepared environment required');
 if(!process.env.APPLE_REVOCATION_DATABASE_URL)throw Error('Explicit target required');
 const target=targetFromEnv({INTAKE_DATABASE_URL:process.env.APPLE_REVOCATION_DATABASE_URL,INTAKE_TLS_MODE:process.env.APPLE_REVOCATION_TLS_MODE});
 const {Pool}=require('pg'),pool=new Pool({connectionString:target.connectionString,ssl:target.ssl,max:2,connectionTimeoutMillis:10000});pool.on('error',()=>{});
 try{
  if(!await lifecycle.installed(pool))throw Error('Explicit migration023 is required');
  if(command==='status'){
   const jobs=(await pool.query('SELECT state,last_error,count(*)::int AS jobs,min(created_at) AS oldest_created_at FROM apple_revocation_jobs GROUP BY state,last_error ORDER BY state,last_error')).rows;
   const unsettled=(await pool.query("SELECT state,count(*)::int AS authorizations,min(created_at) AS oldest_created_at FROM apple_authorizations WHERE state IN ('exchanging','captured') GROUP BY state ORDER BY state")).rows;
   console.log(JSON.stringify({scope:'apple-revocation-status',jobs,unsettled}));return;
  }
  if(process.env.APPLE_REVOCATION_WORKER_ENABLED!=='true')throw Error('Worker explicitly disabled');
  const configuration=provider.config(process.env),ring=provider.keyring(process.env);
  if(!configuration||!ring)throw Error('Reviewed provider and token-key configuration required');
  if(command==='resume-configuration'){
   // Never override binding/ciphertext/unknown-exchange review states.
   const r=await pool.query(`WITH selected AS (SELECT j.id FROM apple_revocation_jobs j JOIN apple_authorizations a ON a.id=j.authorization_id
    WHERE j.state='blocked' AND j.last_error IN ('configuration_missing','key_unavailable') AND a.client_id=$1
    AND a.token_envelope->>'key_version'=ANY($2::text[]) ORDER BY j.id FOR UPDATE OF j SKIP LOCKED LIMIT $3)
    UPDATE apple_revocation_jobs j SET state='pending',last_error=NULL,available_at=NOW() FROM selected s
    WHERE j.id=s.id AND j.state='blocked' AND j.last_error IN ('configuration_missing','key_unavailable') RETURNING j.id`,[configuration.clientId,[...ring.keys.keys()],limit]);
   console.log(JSON.stringify({scope:'apple-revocation-resume-configuration',resumed:r.rowCount}));return;
  }
  console.log(JSON.stringify({scope:'apple-revocation-batch',...await lifecycle.worker({pool,adapter:provider.create({configuration}),ring,enabled:true}).runBatch(limit)}));
 }finally{await pool.end();}
}
if(require.main===module)main().catch(()=>{console.error('Apple revocation operation failed; inspect controlled configuration and aggregate status without exposing credentials.');process.exitCode=1;});
module.exports={main};
