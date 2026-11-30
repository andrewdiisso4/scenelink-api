'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),jwt=require('jsonwebtoken');
const P=require('../src/services/apple-provider');
const {scrubEvent}=require('../src/services/telemetry-privacy');
const keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const env={APPLE_CLIENT_ID:'com.example.scenelink.test',APPLE_TEAM_ID:'ABCDE12345',APPLE_KEY_ID:'FGHIJ67890',APPLE_REDIRECT_URI:'https://scenelink.example.invalid/',
 APPLE_PRIVATE_KEY:keys.privateKey.export({type:'pkcs8',format:'pem'}),APPLE_TOKEN_KEY_VERSION:'v1',APPLE_TOKEN_KEYS_JSON:JSON.stringify({v1:crypto.randomBytes(32).toString('base64')})};
const binding={id:crypto.randomUUID(),account_binding:crypto.randomUUID(),client_id:env.APPLE_CLIENT_ID,provider_subject:'fictional-subject'};
test('Apple configuration requires approved exact identities and a dedicated versioned keyring',()=>{
 assert(P.config(env));assert(P.keyring(env));assert.equal(P.config({}),null);assert.equal(P.keyring({}),null);
 for(const redirect of ['http://localhost/','https://127.0.0.1/','https://example.invalid/#token','https://user:password@example.invalid/'])assert.equal(P.config({...env,APPLE_REDIRECT_URI:redirect}),null);
 assert.equal(P.keyring({...env,APPLE_TOKEN_KEYS_JSON:JSON.stringify({v1:'not-an-encryption-key'})}),null);
 const same=crypto.randomBytes(32).toString('base64');assert.equal(P.keyring({...env,JWT_SECRET:same,APPLE_TOKEN_KEYS_JSON:JSON.stringify({v1:same})}),null);
});
test('authenticated encryption binds authorization, account, provider subject and client; rotation retains old decryption',()=>{
 const ring=P.keyring(env),token='fictional-refresh-token-'+crypto.randomBytes(16).toString('hex'),sealed=P.seal(token,binding,ring);
 assert(!JSON.stringify(sealed).includes(token));assert.equal(P.open(sealed,binding,ring),token);
 const rotated=P.keyring({...env,APPLE_TOKEN_KEY_VERSION:'v2',APPLE_TOKEN_KEYS_JSON:JSON.stringify({...JSON.parse(env.APPLE_TOKEN_KEYS_JSON),v2:crypto.randomBytes(32).toString('base64')})});
 assert.equal(P.open(sealed,binding,rotated),token);assert.equal(P.seal(token,binding,rotated).key_version,'v2');
 for(const property of ['id','account_binding','client_id','provider_subject'])assert.throws(()=>P.open(sealed,{...binding,[property]:property.includes('id')||property==='account_binding'?crypto.randomUUID():'different'},ring),/ciphertext_invalid/);
 assert.throws(()=>P.open({...sealed,tag:crypto.randomBytes(16).toString('base64')},binding,ring),/ciphertext_invalid/);
 assert.throws(()=>P.open(sealed,binding,P.keyring({...env,APPLE_TOKEN_KEYS_JSON:JSON.stringify({v1:crypto.randomBytes(32).toString('base64')})})),/ciphertext_invalid/);
 assert.throws(()=>P.open({...sealed,key_version:'missing'},binding,ring),/key_unavailable/);
});
test('Apple exchange and revocation use fixed endpoints and bounded signed exact-client forms',async()=>{
 let calls=0;const configuration=P.config(env),adapter=P.create({configuration,fetchImpl:async(url,options)=>{
  calls++;assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert(options.signal);
  assert.equal(options.body.get('client_id'),env.APPLE_CLIENT_ID);
  const secret=jwt.verify(options.body.get('client_secret'),keys.publicKey,{algorithms:['ES256'],issuer:env.APPLE_TEAM_ID,audience:'https://appleid.apple.com',subject:env.APPLE_CLIENT_ID});assert(secret.exp-secret.iat<=300);
  if(url.endsWith('/token')){assert.equal(url,'https://appleid.apple.com/auth/token');assert.equal(options.body.get('code'),'fictional-code');assert.equal(options.body.get('grant_type'),'authorization_code');assert.equal(options.body.get('redirect_uri'),env.APPLE_REDIRECT_URI);return Response.json({token_type:'Bearer',id_token:'fictional-id-token',refresh_token:'fictional-refresh'});}
  assert.equal(url,'https://appleid.apple.com/auth/revoke');assert.equal(options.body.get('token'),'fictional-refresh');assert.equal(options.body.get('token_type_hint'),'refresh_token');return new Response(null,{status:200});
 }});
 assert.deepEqual(await adapter.exchange('fictional-code'),{idToken:'fictional-id-token',refreshToken:'fictional-refresh'});assert.equal(await adapter.revoke('fictional-refresh'),true);assert.equal(calls,2);
});
test('token verification rejects wrong issuer/audience/expiry and accepts only bounded current claims',async()=>{
 const now=Math.floor(Date.now()/1000),valid={iss:'https://appleid.apple.com',aud:env.APPLE_CLIENT_ID,iat:now,exp:now+300,sub:'fixture'};
 for(const patch of [{iss:'https://untrusted.invalid'},{aud:'another-client'},{exp:now-1},{exp:undefined},{iat:now+1000},{iat:now-1000}]){
  const adapter=P.create({configuration:P.config(env),verifyToken:async(_token,options)=>{assert.deepEqual(options.algorithms,['RS256']);return{...valid,...patch};}});
  await assert.rejects(adapter.verify('fixture-token'),/OAUTH_TOKEN_INVALID/);
 }
 const good=P.create({configuration:P.config(env),verifyToken:async()=>valid});assert.deepEqual(await good.verify('fixture-token'),valid);
});
test('provider outages, malformed responses and rejected revoke never become success or raw-error output',async()=>{
 const lowercase=P.create({configuration:P.config(env),fetchImpl:async()=>Response.json({token_type:'bearer',id_token:'fictional-id',refresh_token:'fictional-refresh'})});assert.equal((await lowercase.exchange('fixture-code')).refreshToken,'fictional-refresh');
 const cases=[{status:400,body:{error:'invalid_client',secret:'never-log-me'},code:'configuration_missing'},{status:429,body:{error:'rate_limit'},code:'provider_unavailable'},{status:400,body:{error:'invalid_grant'},code:'provider_rejected'}];
 for(const c of cases){const adapter=P.create({configuration:P.config(env),fetchImpl:async()=>Response.json(c.body,{status:c.status})});await assert.rejects(adapter.revoke('fictional-refresh'),e=>e.code===c.code&&!e.message.includes('never-log-me'));}
 const oversized=P.create({configuration:P.config(env),fetchImpl:async()=>Response.json({token_type:'Bearer',refresh_token:'x'.repeat(70000)})});await assert.rejects(oversized.exchange('fixture-code'),/provider_malformed/);
 const network=P.create({configuration:P.config(env),fetchImpl:async()=>{throw Error('raw private provider body');}});await assert.rejects(network.exchange('fixture-code'),e=>e.code==='provider_unavailable'&&!e.message.includes('raw private'));
});
test('JWKS service outages and throttles remain retryable without provider exception text',async()=>{
 for(const error of [{name:'JwksError'},{name:'JwksRateLimitError'},{code:'EAI_AGAIN'},{code:'provider_unavailable'},{response:{status:503}}]){
  const adapter=P.create({configuration:P.config(env),verifyToken:async()=>{throw Object.assign(Error('secret provider context'),error);}});
  await assert.rejects(adapter.verify('fixture-token'),e=>e.code==='provider_unavailable'&&!e.message.includes('secret'));
 }
});
test('telemetry strips authorization codes and credentials in nested bodies, headers, traces and exceptions',()=>{
 const secret='SHOULD_NOT_LEAVE_SERVER',event={message:secret,request:{headers:{AUTHORIZATION:secret,'X-Api-Key':secret,'cOoKiE':secret},data:{authorization_code:secret,client_secret:secret},url:'https://api.example.invalid/?authorization%5Fcode='+secret+'&safe=yes#token='+secret},contexts:{nested:{credential:secret,private_key:secret,deep:[{browser_verifier:secret}]}},exception:{values:[{type:'Error',value:secret}]},breadcrumbs:[{message:secret,data:{refresh_token:secret}}],user:{id:'fixture',email:secret},extra:{clientSecret:secret}};
 const scrubbed=scrubEvent(event);assert(!JSON.stringify(scrubbed).includes(secret));assert.equal(scrubbed.exception.values[0].type,'Error');assert.equal(scrubbed.user.id,'fixture');assert.match(scrubbed.request.url,/safe=yes/);
 const deep={};let tail=deep;for(let i=0;i<16;i++){tail.next={};tail=tail.next;}tail.authorization_code=secret;
 const traces=scrubEvent({spans:[{op:'http.client',description:'POST https://example.invalid/?client_secret='+secret,data:{'http.request.body':'code='+secret}}],extra:deep});
 assert(!JSON.stringify(traces).includes(secret));assert.equal(traces.spans[0].op,'http.client');
});
