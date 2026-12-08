'use strict';
// Bounded server-to-provider upload. Never trust a browser-supplied asset URL/receipt.
const H = require('./shared');
const {expectedRevision} = require('./profile');
const lifecycle=require('../services/media-lifecycle');
const cloudinary=require('../services/cloudinary-media');
const {provider,assetURL}=cloudinary;
const MAX_BYTES = 4 * 1024 * 1024;
function image(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_BYTES * 4 / 3) + 100) throw new H.HttpError(400, 'Image must be PNG, JPEG, or WebP, at most 4 MB');
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) throw new H.HttpError(400, 'Invalid image');
  const b = Buffer.from(m[2], 'base64');
  const valid = m[1] === 'png' ? b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : m[1] === 'jpeg' ? b[0] === 255 && b[1] === 216 && b[2] === 255 : b.subarray(0,4).toString() === 'RIFF' && b.subarray(8,12).toString() === 'WEBP';
  if (!valid || b.length < 12 || b.length > MAX_BYTES || b.toString('base64') !== m[2]) throw new H.HttpError(400, 'Invalid or oversized image');
  return {bytes:b.length,mime:'image/'+m[1],data:value};
}
function install({router,pool,auth,write,fetchImpl=globalThis.fetch,env=process.env}) {
  async function enabled(){return env.MEDIA_UPLOADS_ENABLED==='true'&&env.MEDIA_CLEANUP_ENABLED==='true'&&!!provider(env)&&await lifecycle.installed(pool);}
  router.get('/media/capability', H.noStore, H.wrap(async(req,res)=>{const ready=await enabled();res.json({enabled:ready,provider:ready?'cloudinary':null,max_bytes:MAX_BYTES,formats:['image/png','image/jpeg','image/webp'],contract:'server-upload-v1'});}));
  router.post('/media/upload',auth.requireAuth,H.noStore,write,H.wrap(async(req,res)=>{
    const p=provider(env);if(!p||!await enabled())throw new H.HttpError(503,'Media uploads are not enabled');
    const kind=req.body?.kind;if(!['avatar','post'].includes(kind))throw new H.HttpError(400,'Invalid upload kind');
    const revision=kind==='avatar'?expectedRevision(req.body?.revision):null;
    const source=image(req.body?.data),intent=await lifecycle.begin(pool,req,kind,p.cloud,revision);
    const adapter=cloudinary.create({config:p,fetchImpl});
    async function compensate(reason){try{await lifecycle.cancel(pool,intent.id,reason);}catch{console.warn('[media] cleanup scheduling delayed; durable upload intent retained');}}
    let receipt;
    try {
      receipt=await adapter.upload(intent,source.data);
      // Receipt survives a later attachment rollback or process crash.
      await lifecycle.verified(pool,intent.id,receipt);
    }catch(_){await compensate('provider_uncertain');throw new H.HttpError(503,'Image upload could not be confirmed. It has not been attached; cleanup will reconcile any uploaded image.');}
    if(!receipt.approved){await compensate('moderation');return res.status(202).json({pending_review:true,cleanup_pending:true,message:'The image was not approved for attachment and is being removed. Please choose another image.'});}
    let asset;
    try{asset=await lifecycle.attach(pool,req,intent.id,receipt,revision);}
    catch(error){await compensate('attachment_failed');throw error;}
    res.status(201).json({asset});
  }));
  for(const route of ['/media/sign','/media/record'])router.post(route,auth.requireAuth,H.noStore,(req,res)=>res.status(409).json({error:'Update the app to use verified image uploads',code:'CLIENT_UPDATE_REQUIRED'}));
}
module.exports={install,provider,image,assetURL,MAX_BYTES};
