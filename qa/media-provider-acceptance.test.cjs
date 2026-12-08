'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),{spawnSync}=require('node:child_process');
const operator=require('../src/operations/media-provider-acceptance.cjs'),lifecycle=require('../src/services/media-lifecycle'),cloudinary=require('../src/services/cloudinary-media');
const root=path.resolve(__dirname,'..');
const settings=()=>({MEDIA_ACCEPTANCE_DATABASE_URL:'postgresql://fictional:never-print@127.0.0.1:1/scenelink_media_acceptance_unit',MEDIA_ACCEPTANCE_TLS_MODE:'disable',
 MEDIA_ACCEPTANCE_CLOUDINARY_URL:'cloudinary://fictional-key:never-print-provider@fixturecloud',MEDIA_ACCEPTANCE_UPLOAD_PRESET:'fictional-preset',
 MEDIA_ACCEPTANCE_EXPECTED_CLOUD:'fixturecloud',MEDIA_ACCEPTANCE_PRODUCTION_CLOUD:'productioncloud'});
test('dedicated credentials never fall back to application configuration',()=>{
 assert.throws(()=>operator.configuration({DATABASE_URL:settings().MEDIA_ACCEPTANCE_DATABASE_URL,CLOUDINARY_URL:settings().MEDIA_ACCEPTANCE_CLOUDINARY_URL}));
 const binding=operator.configuration(settings());assert.match(binding.targetFingerprint,/^[a-f0-9]{64}$/);assert.match(binding.providerFingerprint,/^[a-f0-9]{64}$/);
 assert.throws(()=>operator.configuration({...settings(),MEDIA_ACCEPTANCE_CLOUDINARY_URL:undefined}));
});
test('production databases, URL overrides, insecure remote TLS and production cloud are refused',()=>{
 for(const change of [
  {MEDIA_ACCEPTANCE_DATABASE_URL:'postgresql://fictional:never-print@127.0.0.1:1/scenelink'},
  {MEDIA_ACCEPTANCE_DATABASE_URL:'postgresql://fictional:never-print@127.0.0.1:1/scenelink_media_acceptance_production'},
  {MEDIA_ACCEPTANCE_DATABASE_URL:settings().MEDIA_ACCEPTANCE_DATABASE_URL+'?host=attacker.invalid'},
  {MEDIA_ACCEPTANCE_DATABASE_URL:'postgresql://fictional:never-print@db.invalid:5432/scenelink_media_acceptance_unit'},
  {MEDIA_ACCEPTANCE_PRODUCTION_CLOUD:'fixturecloud'},
  {MEDIA_ACCEPTANCE_PRODUCTION_CLOUD:undefined},
  {MEDIA_ACCEPTANCE_EXPECTED_CLOUD:'differentcloud'},
  {MEDIA_ACCEPTANCE_EXPECTED_CLOUD:'prod',MEDIA_ACCEPTANCE_CLOUDINARY_URL:'cloudinary://key:secret@prod'}
 ])assert.throws(()=>operator.configuration({...settings(),...change}));
});
test('run authorization binds target, cloud credentials/preset and reviewed source',()=>{
 const binding=operator.configuration(settings()),env={...settings(),MEDIA_ACCEPTANCE_CONFIRM:'owned-fixture-in-isolated-staging',
  MEDIA_ACCEPTANCE_TARGET_SHA256:binding.targetFingerprint,MEDIA_ACCEPTANCE_PROVIDER_SHA256:binding.providerFingerprint,MEDIA_ACCEPTANCE_SOURCE_SHA256:binding.sourceFingerprint};
 assert.doesNotThrow(()=>operator.authorizeRun(binding,env));
 for(const key of ['MEDIA_ACCEPTANCE_CONFIRM','MEDIA_ACCEPTANCE_TARGET_SHA256','MEDIA_ACCEPTANCE_PROVIDER_SHA256','MEDIA_ACCEPTANCE_SOURCE_SHA256'])assert.throws(()=>operator.authorizeRun(binding,{...env,[key]:'wrong'}));
 assert.throws(()=>operator.authorizeRun(operator.configuration({...settings(),MEDIA_ACCEPTANCE_UPLOAD_PRESET:'changed-preset'}),env));
 assert.throws(()=>operator.authorizeRun(operator.configuration({...settings(),MEDIA_ACCEPTANCE_DATABASE_URL:settings().MEDIA_ACCEPTANCE_DATABASE_URL.replace('_unit','_different')}),env));
});
test('default and invalid CLI invocations never contact database/provider or reveal supplied secrets',()=>{
 for(const args of [[],['delete','arbitrary-id'],['run'],['status','untrusted-argument'],['prepare']]){
  const result=spawnSync(process.execPath,['src/operations/media-provider-acceptance.cjs',...args],{cwd:root,
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,DATABASE_URL:settings().MEDIA_ACCEPTANCE_DATABASE_URL,CLOUDINARY_URL:settings().MEDIA_ACCEPTANCE_CLOUDINARY_URL},encoding:'utf8',timeout:3000});
  assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/refused or failed/);assert.doesNotMatch(result.stderr,/never-print|fictional|ECONNREFUSED|127\.0\.0\.1/);
 }
});
test('unarmed run refuses before database work even with a complete provider binding',async()=>{
 const binding=operator.configuration(settings());let calls=0;
 await assert.rejects(operator.run({connect(){calls++;throw Error('Forbidden connection');}},binding,{env:settings(),fetchImpl(){calls++;throw Error('Forbidden provider');}}));
 assert.equal(calls,0);
});
test('working-directory .env is refused without loading or disclosing it',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scenelink-media-operator-'));
 try{
  fs.writeFileSync(path.join(dir,'.env'),'PRIVATE_VALUE=never-load-this-fictional-value\n');
  const result=spawnSync(process.execPath,[path.join(root,'src/operations/media-provider-acceptance.cjs'),'prepare'],{cwd:dir,
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,...settings()},encoding:'utf8',timeout:3000});
  assert.equal(result.status,1);assert.equal(result.stdout,'');assert.doesNotMatch(result.stderr,/never-load|never-print|ECONNREFUSED/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('status binding does not require or use provider secrets',()=>{
 const binding=operator.configuration({MEDIA_ACCEPTANCE_DATABASE_URL:settings().MEDIA_ACCEPTANCE_DATABASE_URL,MEDIA_ACCEPTANCE_TLS_MODE:'disable'},{providerRequired:false});
 assert.equal(binding.config,null);assert.equal(binding.providerFingerprint,null);
});
test('cleanup worker rejects empty, duplicate and malformed explicit scopes',()=>{
 const id=crypto.randomUUID();for(const intentIds of [[],[id,id],['https://foreign.invalid/image'],['not-an-id'],Array(101).fill(id)])assert.throws(()=>lifecycle.worker({pool:{},enabled:true,intentIds}));
 assert.doesNotThrow(()=>lifecycle.worker({pool:{},enabled:false,intentIds:[id]}));
});
test('generated image is a small valid PNG with no caller-controlled image source',()=>{
 const data=operator.fixtureImage(),bytes=Buffer.from(data.split(',')[1],'base64');assert.match(data,/^data:image\/png;base64,/);
 assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));assert.equal(bytes.readUInt32BE(16),128);assert.equal(bytes.readUInt32BE(20),128);assert(bytes.length<2048);
});
test('moderation summary distinguishes missing, empty, approved, pending, rejected and unknown observations',()=>{
 const config={cloud:'fixturecloud'},intent={id:crypto.randomUUID(),cloud:'fixturecloud',public_id:'scenelink/'+crypto.randomUUID()+'/post/'+crypto.randomUUID(),ownership_token:'a'.repeat(64)};
 const base={asset_id:'immutable_fixture_123',public_id:intent.public_id,resource_type:'image',type:'upload',format:'webp',width:16,height:16,bytes:100,
  context:{custom:{scenelink_intent:intent.id,scenelink_proof:intent.ownership_token}},secure_url:'https://res.cloudinary.com/fixturecloud/image/upload/v1/'+intent.public_id+'.webp'};
 for(const [moderation,summary,approved]of [[undefined,'not_reported',false],[[],'not_reported',false],[[{status:'approved'}],'approved',true],
  [[{status:'approved'},{status:'approved'}],'approved',true],[[{status:'pending'}],'pending',false],[[{status:'rejected'}],'rejected',false],
  [[{status:'unexpected'}],'unknown',false],[[{status:'queued'}],'unknown',false],[[{status:'aborted'}],'unknown',false],
  [[{status:'approved'},{status:'pending'}],'pending',false],[[{status:'approved'},{status:'rejected'}],'rejected',false],[[{status:'approved'},null],'unknown',false]]){
  const result=cloudinary.receipt(moderation===undefined?base:{...base,moderation},intent,config);assert.equal(result.moderation,summary);assert.equal(result.approved,approved);
 }
});
