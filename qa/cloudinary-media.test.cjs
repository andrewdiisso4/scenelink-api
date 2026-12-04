'use strict';
// Injected HTTP responses only. These tests never contact Cloudinary.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const media=require('../src/services/cloudinary-media');
const config={cloud:'fixturecloud',key:'fictional-key',secret:'fictional-secret',preset:'fictional-preset'};
const intent=()=>({id:crypto.randomUUID(),cloud:config.cloud,public_id:'scenelink/'+crypto.randomUUID()+'/avatar/'+crypto.randomUUID(),ownership_token:crypto.randomBytes(32).toString('hex')});
function payload(i){return{asset_id:crypto.randomBytes(16).toString('hex'),public_id:i.public_id,resource_type:'image',type:'upload',format:'webp',width:32,height:48,bytes:1024,moderation:[{status:'approved'}],
 secure_url:'https://res.cloudinary.com/'+config.cloud+'/image/upload/v1/'+i.public_id+'.webp',context:{custom:{scenelink_intent:i.id,scenelink_proof:i.ownership_token}}};}
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
test('signed upload binds generated path, proof, overwrite policy and normalized receipt',async()=>{
 const i=intent(),p=payload(i);let called=0;
 const adapter=media.create({config,clock:()=>1700000000000,fetchImpl:async(url,o)=>{
  called++;assert.equal(url,'https://api.cloudinary.com/v1_1/fixturecloud/image/upload');assert.equal(o.redirect,'error');assert(o.signal instanceof AbortSignal);
  const body=Object.fromEntries(o.body),{signature,api_key,file,...signed}=body;
  assert.equal(api_key,config.key);assert.equal(file,'data:image/png;base64,fictional');assert.equal(signed.public_id,i.public_id);
  assert.equal(signed.overwrite,'false');assert.equal(signed.format,'webp');assert.equal(signed.timestamp,'1700000000');
  assert.equal(signed.context,'scenelink_intent='+i.id+'|scenelink_proof='+i.ownership_token);
  assert.equal(signature,crypto.createHash('sha256').update(Object.keys(signed).sort().map(k=>k+'='+signed[k]).join('&')+config.secret).digest('hex'));
  return response(p);
 }});
 const receipt=await adapter.upload(i,'data:image/png;base64,fictional');assert.equal(called,1);assert.equal(receipt.asset_id,p.asset_id);assert.equal(receipt.approved,true);assert(Object.isFrozen(receipt));
 assert.equal(Object.hasOwn(receipt,'context'),false,'Provider payload and proof are not client output');
});
test('lookup is fixed-origin and requires matching provider ownership before receipt adoption',async()=>{
 const i=intent(),p=payload(i);let calls=0;
 const adapter=media.create({config,fetchImpl:async(url,o)=>{
  calls++;assert.equal(url,'https://api.cloudinary.com/v1_1/fixturecloud/resources/image/upload/'+i.public_id+'?context=true');assert.equal(o.method,'GET');assert.equal(o.redirect,'error');
  assert.equal(o.headers.Authorization,'Basic '+Buffer.from(config.key+':'+config.secret).toString('base64'));return calls===1?response({},404):response(p);
 }});
 assert.equal(await adapter.lookup(i),null);assert.equal((await adapter.lookup(i)).asset_id,p.asset_id);
});
for(const change of [p=>{p.public_id+='-other';},p=>{p.asset_id='bad';},p=>{p.type='private';},p=>{p.resource_type='video';},p=>{p.context.custom.scenelink_proof='0'.repeat(64);},p=>{p.context.custom.scenelink_intent=crypto.randomUUID();},p=>{delete p.context;}])test('unverified ownership is rejected before any destroy',()=>{
 const i=intent(),p=payload(i);change(p);assert.throws(()=>media.receipt(p,i,config),{code:'ownership_mismatch'});
});
for(const change of [p=>{p.secure_url='https://attacker.invalid/fake.webp';},p=>{p.secure_url+='?token=bad';},p=>{p.width=0;},p=>{p.bytes=Infinity;}])test('malformed provider metadata fails closed',()=>{
 const i=intent(),p=payload(i);change(p);assert.throws(()=>media.receipt(p,i,config),{code:'provider_malformed'});
});
test('moderation must be approved; immutable receipt changes are rejected',()=>{
 const i=intent(),p=payload(i);p.moderation=[{status:'pending'}];assert.equal(media.receipt(p,i,config).approved,false);
 i.provider_asset_id=crypto.randomBytes(16).toString('hex');assert.throws(()=>media.receipt(p,i,config),{code:'ownership_mismatch'});
});
for(const moderation of [undefined,[]])test((moderation?'empty':'missing')+' moderation preserves verified ownership without approving upload or lookup',async()=>{
 const i=intent(),p=payload(i);if(moderation===undefined)delete p.moderation;else p.moderation=moderation;
 const adapter=media.create({config,fetchImpl:async()=>response(p)});
 for(const receipt of [await adapter.upload(i,'data:image/png;base64,fictional'),await adapter.lookup(i)]){
  assert.equal(receipt.moderation,'not_reported');assert.equal(receipt.approved,false);
  assert.equal(receipt.asset_id,p.asset_id);assert.equal(receipt.public_id,i.public_id);assert.equal(receipt.cloud,config.cloud);assert(Object.isFrozen(receipt));
 }
});
test('present malformed moderation metadata can never approve attachment',()=>{
 for(const moderation of [null,{status:'rejected'},'approved',true]){const i=intent(),p=payload(i);p.moderation=moderation;assert.throws(()=>media.receipt(p,i,config),{code:'provider_malformed'});}
});
test('destruction uses verified immutable ID and never caller URL/public_id as deletion target',async()=>{
 const i=intent();let calls=0;
 const adapter=media.create({config,fetchImpl:async(url,o)=>{
  calls++;assert.equal(url,'https://api.cloudinary.com/v1_1/fixturecloud/image/destroy');assert.equal(o.body.get('asset_id'),i.provider_asset_id);
  assert.equal(o.body.get('invalidate'),'true');assert.equal(o.body.has('public_id'),false);assert.equal(o.body.has('url'),false);return response({result:'ok'});
 }});
 await assert.rejects(adapter.destroy(i),{code:'ownership_mismatch'});assert.equal(calls,0);
 i.provider_asset_id=crypto.randomBytes(16).toString('hex');i.verified_at=new Date();assert.equal(await adapter.destroy(i),'ok');assert.equal(calls,1);
 for(const public_id of ['https://res.cloudinary.com/fixturecloud/image/upload/other.webp','scenelink/not-a-user/avatar/not-a-uuid'])await assert.rejects(adapter.destroy({...i,public_id}),{code:'ownership_mismatch'});
 assert.equal(calls,1);
});
for(const [kind,make,code]of [
 ['timeout',()=>{throw Error('secret-bearing provider detail');},'provider_unavailable'],
 ['unauthorized',()=>response({secret:'never print'},401),'configuration_missing'],
 ['rate limit',()=>response({},429),'provider_rejected'],
 ['wrong content type',()=>new Response('{}'),'provider_malformed'],
 ['oversized body',()=>new Response(' '.repeat(65537),{headers:{'Content-Type':'application/json'}}),'provider_malformed'],
 ['malformed JSON',()=>new Response('{',{headers:{'Content-Type':'application/json'}}),'provider_malformed']
])test('provider '+kind+' is bounded and sanitized',async()=>{
 const adapter=media.create({config,fetchImpl:async()=>make()});await assert.rejects(adapter.lookup(intent()),e=>e.code===code&&e.message===code);
});
test('provider configuration validates a single product environment without URL overrides',()=>{
 const env={CLOUDINARY_URL:'cloudinary://fictional-key:fictional-secret@fixturecloud',CLOUDINARY_UPLOAD_PRESET:'fictional-preset'};
 assert.equal(media.provider(env).cloud,'fixturecloud');
 for(const url of ['https://fixturecloud','cloudinary://key:secret@fixturecloud/path','cloudinary://key:secret@fixturecloud?host=other','cloudinary://key:secret@fixturecloud:123'])assert.equal(media.provider({...env,CLOUDINARY_URL:url}),null);
});
