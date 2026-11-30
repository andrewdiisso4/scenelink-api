'use strict';
// No raw provider response, signing key, code or token may escape an error.
const crypto=require('node:crypto');
const jwt=require('jsonwebtoken');
const net=require('node:net');
const {providerUnavailable}=require('./oauth-errors');
const fail=code=>Object.assign(new Error(code),{code});
const bounded=(value,max=16384)=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\r\n\u0000]/.test(value);
function config(env=process.env){
 try{
  const clientId=env.APPLE_CLIENT_ID||env.APPLE_SERVICE_ID,teamId=env.APPLE_TEAM_ID,keyId=env.APPLE_KEY_ID;
  if(!bounded(clientId,200)||!/^[-A-Za-z0-9.]+$/.test(clientId)||!/^[A-Z0-9]{10}$/.test(teamId||'')||!/^[A-Z0-9]{10}$/.test(keyId||''))return null;
  const u=new URL(env.APPLE_REDIRECT_URI||'');
  if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search||net.isIP(u.hostname)||u.hostname==='localhost'||!u.hostname.includes('.'))return null;
  const privateKey=crypto.createPrivateKey(env.APPLE_PRIVATE_KEY||'');
  if(privateKey.asymmetricKeyType!=='ec'||privateKey.asymmetricKeyDetails?.namedCurve!=='prime256v1')return null;
  return Object.freeze({clientId,teamId,keyId,privateKey,redirectURI:u.href});
 }catch{return null;}
}
function keyring(env=process.env){
 try{
  const active=env.APPLE_TOKEN_KEY_VERSION,raw=JSON.parse(env.APPLE_TOKEN_KEYS_JSON||'{}');
  if(!/^[a-zA-Z0-9_-]{1,40}$/.test(active||'')||!raw||Array.isArray(raw)||typeof raw!=='object'||Object.keys(raw).length>8)return null;
  const keys=new Map();
  for(const [version,value] of Object.entries(raw)){
   if(!/^[a-zA-Z0-9_-]{1,40}$/.test(version)||typeof value!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(value))return null;
   const key=Buffer.from(value,'base64');if(key.length!==32||key.toString('base64')!==value)return null;
   // Never accept application session material as the encryption key.
   if(value===env.JWT_SECRET||key.equals(Buffer.from(env.JWT_SECRET||'')))return null;
   keys.set(version,key);
  }
  return keys.has(active)?Object.freeze({active,keys}):null;
 }catch{return null;}
}
function aad(binding){
 const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!binding||!uuid.test(binding.account_binding||'')||!bounded(binding.client_id,200)||!bounded(binding.provider_subject,255)||!uuid.test(binding.id||''))throw fail('binding_mismatch');
 return Buffer.from(JSON.stringify(['scenelink-apple-v1',binding.id,binding.account_binding,'apple',binding.client_id,binding.provider_subject]));
}
function seal(token,binding,ring){
 if(!ring||!bounded(token,32768))throw fail('configuration_missing');
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',ring.keys.get(ring.active),iv);cipher.setAAD(aad(binding));
 const ciphertext=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
 return{v:1,key_version:ring.active,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')};
}
function open(envelope,binding,ring){
 if(!ring||!envelope||!ring.keys.has(envelope.key_version))throw fail('key_unavailable');
 try{
  if(envelope.v!==1||typeof envelope.ciphertext!=='string'||envelope.ciphertext.length>45000)throw Error();
  const iv=Buffer.from(envelope.iv,'base64'),tag=Buffer.from(envelope.tag,'base64'),ct=Buffer.from(envelope.ciphertext,'base64');
  if(iv.length!==12||tag.length!==16||!ct.length||ct.length>32768)throw Error();
  const cipher=crypto.createDecipheriv('aes-256-gcm',ring.keys.get(envelope.key_version),iv);cipher.setAAD(aad(binding));cipher.setAuthTag(tag);
  const token=Buffer.concat([cipher.update(ct),cipher.final()]).toString('utf8');if(!bounded(token,32768))throw Error();return token;
 }catch{throw fail('ciphertext_invalid');}
}
async function json(response){
 if(!/^application\/json\b/i.test(response.headers.get('content-type')||''))throw fail('provider_malformed');
 const reader=response.body?.getReader();if(!reader)throw fail('provider_malformed');
 let size=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();throw fail('provider_malformed');}chunks.push(value);}}
 finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('provider_malformed');}
}
function create({configuration,fetchImpl=globalThis.fetch,verifyToken,clock=Date.now}={}){
 const p=configuration;if(!p)return null;
 let keys;
 async function verify(token,{at}={}){
  if(!bounded(token))throw fail('OAUTH_TOKEN_INVALID');
  try{
   let payload;
   const now=at===undefined?Math.floor(clock()/1000):at;
   if(!Number.isInteger(now)||now>Math.floor(clock()/1000)+60)throw Error();
   if(verifyToken)payload=await verifyToken(token,{issuer:'https://appleid.apple.com',audience:p.clientId,algorithms:['RS256'],clockTimestamp:now});
   else {
   const decoded=jwt.decode(token,{complete:true});
   if(decoded?.header?.alg!=='RS256'||!bounded(decoded.header.kid,200))throw Error();
   keys ||= require('jwks-rsa')({jwksUri:'https://appleid.apple.com/auth/keys',cache:true,cacheMaxEntries:5,cacheMaxAge:600000,timeout:10000,rateLimit:true,jwksRequestsPerMinute:10});
   const key=await keys.getSigningKey(decoded.header.kid);
   payload=jwt.verify(token,key.getPublicKey(),{algorithms:['RS256'],issuer:'https://appleid.apple.com',audience:p.clientId,clockTimestamp:now});
   }
   if(!payload||payload.iss!=='https://appleid.apple.com'||payload.aud!==p.clientId||!Number.isInteger(payload.exp)||payload.exp<=now||!Number.isInteger(payload.iat)||payload.iat>now+60||payload.iat<now-600)throw Error();
   return payload;
  }catch(e){throw fail(e?.code==='provider_unavailable'||providerUnavailable(e)?'provider_unavailable':'OAUTH_TOKEN_INVALID');}
 }
 function secret(){
  const now=Math.floor(clock()/1000);
  return jwt.sign({iss:p.teamId,iat:now,exp:now+300,aud:'https://appleid.apple.com',sub:p.clientId},p.privateKey,{algorithm:'ES256',keyid:p.keyId});
 }
 async function call(path,fields){
  let response;
  try{response=await fetchImpl('https://appleid.apple.com/auth/'+path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:p.clientId,client_secret:secret(),...fields}),redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch{throw fail('provider_unavailable');}
  if(response.status!==200){let reason;try{reason=(await json(response))?.error;}catch{}
   throw fail(['invalid_client','unauthorized_client'].includes(reason)?'configuration_missing':response.status===429||response.status>=500?'provider_unavailable':'provider_rejected');}
  return response;
 }
 return Object.freeze({clientId:p.clientId,redirectURI:p.redirectURI,verify,
  async exchange(code){
   if(!bounded(code,4096))throw fail('OAUTH_TOKEN_INVALID');
   const data=await json(await call('token',{code,grant_type:'authorization_code',redirect_uri:p.redirectURI}));
   if(!data||typeof data.token_type!=='string'||!/^Bearer$/i.test(data.token_type)||!bounded(data.id_token)||!bounded(data.refresh_token,8192))throw fail('provider_malformed');
   return{idToken:data.id_token,refreshToken:data.refresh_token};
  },
  async revoke(token){
   if(!bounded(token,8192))throw fail('ciphertext_invalid');
   const response=await call('revoke',{token,token_type_hint:'refresh_token'});
   // Apple specifies 200 with no response body, also for previously invalid tokens.
   await response.body?.cancel();return true;
  }
 });
}
module.exports={config,keyring,seal,open,create,fail,bounded};
