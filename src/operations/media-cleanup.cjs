#!/usr/bin/env node
'use strict';
// Explicit bounded worker command. Never runs at web startup and never loads .env.
const fs=require('node:fs'),path=require('node:path');
const lifecycle=require('../services/media-lifecycle'),cloudinary=require('../services/cloudinary-media');
const {targetFromEnv}=require('./inactive-venue-intake.cjs');
async function main(){
 const [command,argument,...extra]=process.argv.slice(2),limit=argument===undefined?20:Number(argument);
 if(!['status','run','resume-configuration'].includes(command)||extra.length||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Use status, run or resume-configuration with an optional batch limit 1–100');
 if(fs.existsSync(path.resolve('.env'))||fs.existsSync(path.join(__dirname,'../../.env')))throw Error('Use a prepared environment without .env');
 if(!process.env.MEDIA_CLEANUP_DATABASE_URL)throw Error('Explicit MEDIA_CLEANUP_DATABASE_URL is required');
 const target=targetFromEnv({INTAKE_DATABASE_URL:process.env.MEDIA_CLEANUP_DATABASE_URL,INTAKE_TLS_MODE:process.env.MEDIA_CLEANUP_TLS_MODE});
 const {Pool}=require('pg'),pool=new Pool({connectionString:target.connectionString,ssl:target.ssl,max:2,connectionTimeoutMillis:10000});pool.on('error',()=>{});
 try{
  if(!await lifecycle.installed(pool))throw Error('Explicit migration022 is required');
  if(command==='status'){
   const rows=(await pool.query('SELECT state,last_error,count(*)::int AS jobs,min(created_at) AS oldest_created_at FROM media_cleanup_jobs GROUP BY state,last_error ORDER BY state,last_error')).rows;
   console.log(JSON.stringify({scope:'media-cleanup-status',jobs:rows}));return;
  }
  if(process.env.MEDIA_CLEANUP_ENABLED!=='true')throw Error('Media cleanup is explicitly disabled');
  const config=cloudinary.provider(process.env);if(!config)throw Error('Reviewed Cloudinary configuration is required');
  if(command==='resume-configuration'){
   const r=await pool.query(`WITH selected AS (SELECT j.id FROM media_cleanup_jobs j JOIN media_upload_intents i ON i.id=j.intent_id
     WHERE j.state='blocked' AND j.last_error='configuration_missing' AND i.cloud=$1 ORDER BY j.id FOR UPDATE OF j SKIP LOCKED LIMIT $2)
     UPDATE media_cleanup_jobs j SET state='pending',last_error=NULL,available_at=NOW() FROM selected s
     WHERE j.id=s.id AND j.state='blocked' AND j.last_error='configuration_missing' RETURNING j.id`,[config.cloud,limit]);
   console.log(JSON.stringify({scope:'media-cleanup-resume-configuration',resumed:r.rowCount}));return;
  }
  console.log(JSON.stringify({scope:'media-cleanup-batch',...await lifecycle.worker({pool,adapter:cloudinary.create({config}),enabled:true}).runBatch(limit)}));
 }finally{await pool.end();}
}
if(require.main===module)main().catch(()=>{console.error('Media cleanup operation failed; inspect controlled configuration and aggregate status without exposing credentials.');process.exitCode=1;});
