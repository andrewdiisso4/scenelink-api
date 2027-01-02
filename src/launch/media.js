'use strict';
// Bounded server-to-provider upload. Never trust a browser-supplied asset URL/receipt.
const crypto = require('node:crypto');
const H = require('./shared');
const {expectedRevision} = require('./profile');
const MAX_BYTES = 4 * 1024 * 1024;
function provider(env = process.env) {
  try {
    const u = new URL(env.CLOUDINARY_URL || '');
    if (u.protocol !== 'cloudinary:' || !/^[a-z0-9_-]+$/i.test(u.hostname) || !u.username || !u.password || !env.CLOUDINARY_UPLOAD_PRESET) return null;
    return { cloud: u.hostname, key: decodeURIComponent(u.username), secret: decodeURIComponent(u.password), preset: env.CLOUDINARY_UPLOAD_PRESET };
  } catch (_) { return null; }
}
function image(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_BYTES * 4 / 3) + 100) throw new H.HttpError(400, 'Image must be PNG, JPEG, or WebP, at most 4 MB');
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) throw new H.HttpError(400, 'Invalid image');
  const b = Buffer.from(m[2], 'base64');
  const valid = m[1] === 'png' ? b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : m[1] === 'jpeg' ? b[0] === 255 && b[1] === 216 && b[2] === 255 : b.subarray(0,4).toString() === 'RIFF' && b.subarray(8,12).toString() === 'WEBP';
  if (!valid || b.length < 12 || b.length > MAX_BYTES || b.toString('base64') !== m[2]) throw new H.HttpError(400, 'Invalid or oversized image');
  return {bytes:b.length,mime:'image/'+m[1],data:value,buffer:b};
}
function assetURL(url, p, publicId) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== 'res.cloudinary.com' || !u.pathname.startsWith('/'+p.cloud+'/image/upload/') || !u.pathname.endsWith('/'+publicId+'.webp') || u.username || u.password || u.search || u.hash) throw new H.HttpError(502, 'Invalid media-provider response');
  return u.href;
}
function filePath(id) { return '/api/media/file/' + id; }
async function attachAsset(pool, req, {kind, revision, url, mime, width, height, bytes, blob}) {
  return H.transaction(pool, async db => {
    const account=(await db.query('SELECT id,auth_version,is_active,is_suspended,profile_revision FROM users WHERE id=$1 FOR UPDATE',[req.user.id])).rows[0];
    if(!account||account.is_active!==true||account.is_suspended===true||account.auth_version!==req.user.auth_version||!Number.isInteger(req.authExpires)||req.authExpires<=Math.floor(Date.now()/1000))throw new H.HttpError(401,'Your session changed while uploading. Sign in again.','SESSION_REVOKED');
    if((await db.query('SELECT 1 FROM auth_revocations WHERE token_hash=$1 AND expires_at>NOW()',[req.authTokenHash])).rows.length)throw new H.HttpError(401,'Your session changed while uploading. Sign in again.','SESSION_REVOKED');
    if(revision!==null&&account.profile_revision!==revision)throw new H.HttpError(409,'Your profile changed while uploading. Reload the saved profile before retrying.','STALE_PROFILE');
    const r=await db.query(`INSERT INTO media_assets(id,owner_id,url,thumb_url,mime_type,width,height,bytes,kind) VALUES($1,$2,$3,$3,$4,$5,$6,$7,$8) RETURNING id,url,thumb_url,width,height,kind`,[blob?blob.id:crypto.randomUUID(),req.user.id,url,mime,width,height,bytes,kind]);
    if(blob)await db.query('INSERT INTO media_blobs(asset_id,mime_type,bytes) VALUES($1,$2,$3)',[r.rows[0].id,mime,blob.buffer]);
    if(kind==='avatar')await db.query('UPDATE users SET avatar_url=$1,profile_revision=profile_revision+1,updated_at=NOW() WHERE id=$2',[url,req.user.id]);
    if(kind==='cover')await db.query('UPDATE users SET cover_url=$1,profile_revision=profile_revision+1,updated_at=NOW() WHERE id=$2',[url,req.user.id]);
    return r.rows[0];
  });
}
function install({router,pool,auth,write,fetchImpl=globalThis.fetch,env=process.env}) {
  router.get('/media/capability', H.noStore, (req,res)=>{
    const p=provider(env);
    res.json({enabled:true,provider:p?'cloudinary':'database',max_bytes:MAX_BYTES,formats:['image/png','image/jpeg','image/webp'],contract:'server-upload-v1'});
  });
  router.get('/media/file/:id', H.wrap(async(req,res)=>{
    const id=H.id(req.params.id,'id');
    const row=(await pool.query('SELECT b.mime_type,b.bytes FROM media_blobs b JOIN media_assets a ON a.id=b.asset_id WHERE a.id=$1',[id])).rows[0];
    if(!row)throw new H.HttpError(404,'Image unavailable');
    res.set({'Content-Type':row.mime_type,'Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'});
    res.end(row.bytes);
  }));
  router.post('/media/upload',auth.requireAuth,H.noStore,write,H.wrap(async(req,res)=>{
    const kind=req.body?.kind;if(!['avatar','post','cover','review'].includes(kind))throw new H.HttpError(400,'Invalid upload kind');
    const revision=kind==='avatar'?expectedRevision(req.body?.revision):null;
    const source=image(req.body?.data);
    const p=provider(env);
    if(!p){
      const id=crypto.randomUUID();
      const url=filePath(id);
      const asset=await attachAsset(pool,req,{kind,revision,url,mime:source.mime,width:null,height:null,bytes:source.bytes,blob:{id,buffer:source.buffer}});
      return res.status(201).json({asset});
    }
    const publicId=`scenelink/${req.user.id}/${kind}/${crypto.randomUUID()}`;
    const form=new URLSearchParams({file:source.data,public_id:publicId,upload_preset:p.preset,overwrite:'false',format:'webp'});
    let response,payload;
    try {
      response=await fetchImpl(`https://api.cloudinary.com/v1_1/${p.cloud}/image/upload`,{method:'POST',headers:{Authorization:'Basic '+Buffer.from(p.key+':'+p.secret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:form,signal:AbortSignal.timeout(25000),redirect:'error'});
      payload=await response.json();
    }catch(_){throw new H.HttpError(503,'Image upload unavailable. Please retry.');}
    if(!response.ok)throw new H.HttpError(502,'The image provider could not accept this upload');
    if(payload.public_id!==publicId||payload.resource_type!=='image'||payload.format!=='webp')throw new H.HttpError(502,'Invalid media-provider response');
    if(Array.isArray(payload.moderation)&&payload.moderation.some(x=>x.status!=='approved'))return res.status(202).json({pending_review:true,message:'Image is awaiting provider moderation. It has not been attached to your account or post.'});
    const url=assetURL(payload.secure_url,p,publicId);
    const asset=await attachAsset(pool,req,{kind,revision,url,mime:'image/webp',width:Number(payload.width)||null,height:Number(payload.height)||null,bytes:Number(payload.bytes)||null});
    res.status(201).json({asset});
  }));
  for(const route of ['/media/sign','/media/record'])router.post(route,auth.requireAuth,H.noStore,(req,res)=>res.status(409).json({error:'Update the app to use verified image uploads',code:'CLIENT_UPDATE_REQUIRED'}));
}
module.exports={install,provider,image,assetURL,MAX_BYTES};
