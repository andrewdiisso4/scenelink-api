'use strict';
// Credentials and provider response bodies never leave this server adapter.
const crypto=require('node:crypto');
const ASSET=/^[A-Za-z0-9_-]{8,128}$/;
const UUID='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const fail=code=>Object.assign(new Error(code),{code});
function provider(env=process.env){
 try{
  const u=new URL(env.CLOUDINARY_URL||'');
  if(u.protocol!=='cloudinary:'||!/^[-a-z0-9_]+$/i.test(u.hostname)||!u.username||!u.password||u.port||u.search||u.hash||u.pathname&&!['','/'].includes(u.pathname)||!env.CLOUDINARY_UPLOAD_PRESET)return null;
  return Object.freeze({cloud:u.hostname,key:decodeURIComponent(u.username),secret:decodeURIComponent(u.password),preset:env.CLOUDINARY_UPLOAD_PRESET});
 }catch{return null;}
}
function assetURL(url,p,publicId){
 let u;try{u=new URL(url);}catch{throw fail('provider_malformed');}
 if(u.protocol!=='https:'||u.hostname!=='res.cloudinary.com'||!u.pathname.startsWith('/'+p.cloud+'/image/upload/')||!u.pathname.endsWith('/'+publicId+'.webp')||u.username||u.password||u.port||u.search||u.hash)throw fail('provider_malformed');
 return u.href;
}
function validateIntent(intent,p){
 if(!intent||intent.cloud!==p.cloud||!new RegExp('^scenelink/'+UUID+'/(avatar|post)/'+UUID+'$').test(intent.public_id||'')||!new RegExp('^'+UUID+'$').test(intent.id||'')||!/^([a-f0-9]{64})$/.test(intent.ownership_token||''))throw fail('ownership_mismatch');
}
function receipt(payload,intent,p){
 validateIntent(intent,p);
 if(!payload||!ASSET.test(payload.asset_id||'')||payload.public_id!==intent.public_id||payload.resource_type!=='image'||payload.type!=='upload'||payload.format!=='webp'
   ||payload.context?.custom?.scenelink_intent!==intent.id||payload.context?.custom?.scenelink_proof!==intent.ownership_token
   ||intent.provider_asset_id&&payload.asset_id!==intent.provider_asset_id)throw fail('ownership_mismatch');
 const url=assetURL(payload.secure_url,p,intent.public_id);
 for(const key of ['width','height','bytes'])if(!Number.isSafeInteger(payload[key])||payload[key]<1)throw fail('provider_malformed');
 if(Object.hasOwn(payload,'moderation')&&!Array.isArray(payload.moderation))throw fail('provider_malformed');
 const moderation=!payload.moderation?.length?'not_reported':payload.moderation.every(x=>x&&x.status==='approved')?'approved':
  payload.moderation.some(x=>x&&x.status==='rejected')?'rejected':payload.moderation.some(x=>x&&x.status==='pending')?'pending':'unknown';
 // Verified ownership permits cleanup; only explicit moderation approval permits attachment.
 return Object.freeze({asset_id:payload.asset_id,public_id:intent.public_id,cloud:p.cloud,url,width:payload.width,height:payload.height,bytes:payload.bytes,
  approved:moderation==='approved',moderation});
}
async function boundedJSON(response){
 if(!/^application\/json\b/i.test(response.headers?.get('content-type')||''))throw fail('provider_malformed');
 const reader=response.body?.getReader();if(!reader)throw fail('provider_malformed');
 const chunks=[];let length=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>65536){await reader.cancel();throw fail('provider_malformed');}chunks.push(value);}}
 finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('provider_malformed');}
}
function create({config,fetchImpl=globalThis.fetch,clock=Date.now}={}){
 const p=config;
 if(!p)return null;
 const root='https://api.cloudinary.com/v1_1/'+p.cloud;
 async function call(path,options,allowMissing=false){
  let r;try{r=await fetchImpl(root+path,{...options,redirect:'error',signal:AbortSignal.timeout(25000)});}catch{throw fail('provider_unavailable');}
  if(allowMissing&&r.status===404){await r.body?.cancel();return null;}
  if(!r.ok){await r.body?.cancel();throw fail(r.status===401||r.status===403?'configuration_missing':'provider_rejected');}
  return boundedJSON(r);
 }
 function signed(fields){
  const data={...fields,timestamp:String(Math.floor(clock()/1000))};
  const text=Object.keys(data).sort().map(k=>k+'='+data[k]).join('&');
  return new URLSearchParams({...data,api_key:p.key,signature:crypto.createHash('sha256').update(text+p.secret).digest('hex')});
 }
 return Object.freeze({cloud:p.cloud,
  async upload(intent,data){
   validateIntent(intent,p);
   const form=signed({public_id:intent.public_id,upload_preset:p.preset,overwrite:'false',format:'webp',context:'scenelink_intent='+intent.id+'|scenelink_proof='+intent.ownership_token});form.set('file',data);
   return receipt(await call('/image/upload',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form}),intent,p);
  },
  async lookup(intent){
   validateIntent(intent,p);
   const path='/resources/image/upload/'+intent.public_id.split('/').map(encodeURIComponent).join('/')+'?context=true';
   const payload=await call(path,{method:'GET',headers:{Authorization:'Basic '+Buffer.from(p.key+':'+p.secret).toString('base64')}},true);
   return payload===null?null:receipt(payload,intent,p);
  },
  async destroy(intent){
   validateIntent(intent,p);if(!ASSET.test(intent.provider_asset_id||'')||!intent.verified_at)throw fail('ownership_mismatch');
   // Immutable, server-verified asset ID only; never a caller URL/public ID.
   const payload=await call('/image/destroy',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:signed({asset_id:intent.provider_asset_id,invalidate:'true'})});
   if(!payload||!['ok','not found'].includes(payload.result))throw fail('provider_malformed');
   return payload.result;
  }
 });
}
module.exports={provider,assetURL,receipt,create,ASSET};
