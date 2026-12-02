#!/usr/bin/env node
'use strict';
// Run deliberately from an approved, exact operator bundle; never start from the app.
const fs=require('node:fs'), c=require('node:crypto');
const op=require('./reviewed-organizer-event-pilot.cjs');
function target(env) {
  const raw=env.EVENT_PUBLICATION_DATABASE_URL;
  if(typeof raw!=='string')throw Error('EXPLICIT_DATABASE_REQUIRED');
  let u; try{u=new URL(raw);}catch{throw Error('INVALID_DATABASE_URL');}
  if(u.protocol!=='postgresql:'||!u.username||!u.password||u.search||u.hash||/[?#]/.test(raw))throw Error('INVALID_DATABASE_URL');
  const isolated=env.EVENT_PUBLICATION_LOOPBACK_QA==='1';
  const prod=env.EVENT_PUBLICATION_APPROVED_HOST;
  const usable=isolated
    ?u.hostname==='127.0.0.1'&&/^[0-9]+$/.test(u.port)&&Number(u.port)>1024&&Number(u.port)<=65535&&/^\/scenelink_restore_[ab]$/.test(u.pathname)
    :typeof prod==='string'&&/^dpg-[a-z0-9-]+\.[a-z0-9-]+-postgres\.render\.com$/.test(prod)&&u.hostname===prod&&u.port==='5432'&&u.pathname==='/scenelink';
  if(!usable)throw Error('UNAPPROVED_DATABASE_TARGET');
  const mode=isolated?'isolated_loopback':'verify-full';
  const serverPin=c.createHash('sha256').update(JSON.stringify({host:u.hostname,port:u.port,db:u.pathname,role:u.username,mode})).digest('hex');
  return {options:{connectionString:raw,ssl:isolated?false:{rejectUnauthorized:true,servername:prod},max:1,connectionTimeoutMillis:10000},serverPin};
}
async function main(argv,env){
  const [cmd,file,planSha,operator,...extra]=argv;
  if(!['validate','preview','apply'].includes(cmd)||!file||extra.length||(cmd==='apply'?(!planSha||!operator):!!planSha||!!operator))throw Error('USAGE');
  const stat=fs.statSync(file);
  if(!stat.isFile()||stat.size>32768)throw Error('INVALID_PACKET_FILE');
  const packet=op.loadPacket(fs.readFileSync(file));
  if(cmd==='validate')return {rows:packet.length,databaseAccessed:false};
  const {options,serverPin}=target(env);
  const pool=new (require('pg').Pool)(options);
  try{return await (cmd==='preview'?op.preview(pool,packet,serverPin):op.apply(pool,packet,serverPin,planSha,operator));}
  finally{await pool.end();}
}
if(require.main===module)main(process.argv.slice(2),process.env).then(x=>console.log(JSON.stringify(x,null,2))).catch(e=>{
  const approvedCodes=new Set(['USAGE','INVALID_PACKET_FILE','EXPLICIT_DATABASE_REQUIRED','INVALID_DATABASE_URL','UNAPPROVED_DATABASE_TARGET']);
  const text=approvedCodes.has(e.message)?e.message:/^[A-Z0-9_]{3,40}$/.test(e.code??'')?e.code:'REVIEWED_EVENT_PUBLICATION_ABORTED';
  console.error(text);process.exitCode=1;
});
module.exports={target,main};
