'use strict';
// Actual PostgreSQL, fictional identities and injected Apple. No provider network.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {Pool}=require('pg'),H=require('../src/launch/shared'),L=require('../src/services/apple-lifecycle'),P=require('../src/services/apple-provider'),I=require('../src/services/oauth-linked-identities');
const root=path.resolve(__dirname,'..'),url=process.env.APPLE_REVOCATION_TEST_DATABASE_URL||process.env.SCENELINK_TEST_DATABASE_URL;
test('Apple authorization lifecycle on isolated native PostgreSQL',async t=>{
 assert.equal(process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT,'yes');assert(url,'Explicit native database required');
 const u=new URL(url);assert(['127.0.0.1','[::1]'].includes(u.hostname));assert(u.port);assert(/^\/(scenelink_test_apple_revocation|scenelink_test_ci)$/.test(u.pathname));assert(!u.search&&!u.hash);
 const pool=new Pool({connectionString:url,max:10});t.after(()=>pool.end());const row=async(sql,args)=>(await pool.query(sql,args)).rows[0];
 assert.equal((await row("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'")).n,0,'Refuse a nonempty database');
 assert(Number((await row('SHOW server_version_num')).server_version_num)>=180000);
 await pool.query(fs.readFileSync(path.join(root,'src/config/schema.sql'),'utf8'));
 const migrations=['migrations','src/migrations'].flatMap(dir=>fs.readdirSync(path.join(root,dir)).filter(file=>/^(002_|003_|004_|005_|006_|007_|008_|009_|010_|011_|012_|013_|014_|016_|018_).*\.sql$/.test(file)).map(file=>path.join(root,dir,file))).sort((a,b)=>path.basename(a).localeCompare(path.basename(b))||a.localeCompare(b));
 for(const file of migrations)await pool.query(fs.readFileSync(file,'utf8'));
 assert.equal(await L.installed(pool),false);const migration=fs.readFileSync(path.join(root,'migrations/023_apple_authorization_lifecycle.sql'),'utf8');await pool.query(migration);await pool.query(migration);assert.equal(await L.installed(pool),true);
 const originalFetch=global.fetch;let networkCalls=0;global.fetch=()=>{networkCalls++;throw Error('External network forbidden in native fixture');};t.after(()=>{global.fetch=originalFetch;});
 const configuration={clientId:'com.example.scenelink.test',redirectURI:'https://qa.example.invalid/'},ring=P.keyring({APPLE_TOKEN_KEY_VERSION:'v1',APPLE_TOKEN_KEYS_JSON:JSON.stringify({v1:crypto.randomBytes(32).toString('base64')})});
 const welcome={async enqueue(){},kick(){}},username=()=>('apple_'+crypto.randomBytes(8).toString('hex'));
 const reset=async()=>pool.query('TRUNCATE apple_revocation_jobs,apple_authorizations,apple_oauth_challenges,oauth_provider_identities,users,user_deletions CASCADE');
 async function account({provider=null,subject=null,email,verified=true}={}){const id=crypto.randomUUID(),em=email||id+'@example.invalid';return(await pool.query(`INSERT INTO users(id,email,username,display_name,avatar_url,oauth_provider,oauth_id,email_verified_at,verified_email)
  VALUES($1,$2::text,$3,'Chosen name','https://example.invalid/chosen.webp',$4,$5,CASE WHEN $6 THEN NOW() ELSE NULL END,CASE WHEN $6 THEN $2::text ELSE NULL END) RETURNING *`,[id,em,username(),provider,subject,verified])).rows[0];}
 async function attempt({user,subject='fictional-'+crypto.randomUUID(),overrides={},exchangeHook,verifyHook}={}){
  const verifier=crypto.randomBytes(32).toString('hex'),c=await L.challenge(pool,verifier,configuration),now=Math.floor(Date.now()/1000);
  const payload={iss:'https://appleid.apple.com',aud:configuration.clientId,iat:now,exp:now+300,nonce:c.nonce,c_hash:crypto.createHash('sha256').update('fictional-code').digest().subarray(0,16).toString('base64url'),sub:subject,email:user?.email||crypto.randomUUID()+'@example.invalid',email_verified:true};let exchanges=0;
  const body={id_token:'fictional-id',authorization_code:'fictional-code',challenge_id:c.challenge_id,browser_verifier:verifier,state:c.state,user:{name:{firstName:'Test',lastName:'User'}},...overrides};
  const adapter={clientId:configuration.clientId,verify:async token=>verifyHook?verifyHook(token,payload):payload,exchange:async()=>{exchanges++;if(exchangeHook)await exchangeHook();return{idToken:'fictional-returned-id',refreshToken:'fixture-refresh-'+c.challenge_id};}};
  const input={pool,body,configuration,ring,adapter,username,welcome};return{c,payload,body,adapter,input,run:()=>L.signIn(input),exchanges:()=>exchanges};
 }
 const authFor=async id=>row('SELECT * FROM apple_authorizations WHERE id=$1',[id]);
 const jobFor=async id=>row('SELECT * FROM apple_revocation_jobs WHERE authorization_id=$1',[id]);
 async function deleteAccount(user,{rollback=false}={}){return H.transaction(pool,async db=>{
  const current=(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];assert(current);
  const status=await L.accountDeletion(db,current);await db.query('DELETE FROM users WHERE id=$1',[user.id]);if(rollback)throw Error('Injected rollback');return status;
 });}
 const destroys=[];function worker(overrides={}){return L.worker({pool,ring,enabled:true,adapter:{clientId:configuration.clientId,revoke:async token=>{destroys.push(token);return true;},...overrides}});}
 const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
 const bounded=async p=>Promise.race([p,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Native fixture timeout')),5000);timer.unref();})]);

 await t.test('flags default off and invalid challenge never reaches Apple',async()=>{
  assert.equal(L.enabled({}),false);assert.deepEqual(await L.worker({pool:{query(){throw Error('No disabled DB access');}},enabled:false}).runOne(),{status:'disabled'});
  const a=await attempt({overrides:{state:'0'.repeat(64)}});await assert.rejects(a.run(),/OAUTH_TOKEN_INVALID/);assert.equal(a.exchanges(),0);
  const b=await attempt();await pool.query("UPDATE apple_oauth_challenges SET expires_at=NOW()-INTERVAL '1 second' WHERE id=$1",[b.c.challenge_id]);await assert.rejects(b.run(),/OAUTH_TOKEN_INVALID/);assert.equal(b.exchanges(),0);
 });
 await t.test('single-use nonce-bound exchange commits encrypted capture before issuing account result',async()=>{
  await reset();const user=await account(),a=await attempt({user});const result=await a.run(),auth=await authFor(a.c.challenge_id);
  assert.equal(result.id,user.id);assert.equal(result.avatar_url,user.avatar_url);assert.equal(auth.state,'attached');assert.equal(auth.owner_id,user.id);
  assert(auth.token_envelope);assert(!JSON.stringify(auth).includes('fixture-refresh-'));assert.equal(JSON.parse(P.open(auth.token_envelope,auth,ring)).refreshToken,'fixture-refresh-'+a.c.challenge_id);
  assert.equal((await row("SELECT count(*)::int n FROM oauth_provider_identities WHERE user_id=$1 AND provider='apple'",[user.id])).n,1);
  await assert.rejects(a.run(),/OAUTH_TOKEN_INVALID/);assert.equal(a.exchanges(),1);
 });
 await t.test('wrong nonce fails before exchange; wrong returned subject never authenticates',async()=>{
  await reset();const a=await attempt({verifyHook:(_token,p)=>({...p,nonce:'not-the-nonce'})});await assert.rejects(a.run(),/OAUTH_TOKEN_INVALID/);assert.equal(a.exchanges(),0);
  const b=await attempt({verifyHook:(token,p)=>token==='fictional-returned-id'?{...p,sub:'wrong-subject'}:p});await assert.rejects(b.run(),/binding_mismatch/);
  assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);assert.equal((await authFor(b.c.challenge_id)).state,'cleanup_pending');
  assert.equal((await worker({verify:async()=>({...b.payload,sub:'wrong-subject'})}).runOne()).status,'blocked');assert.equal((await jobFor(b.c.challenge_id)).last_error,'binding_mismatch');
 });
 await t.test('authorization code substitution is refused by the signed c_hash before exchange',async()=>{
  await reset();const a=await attempt({overrides:{authorization_code:'substituted-code'}});await assert.rejects(a.run(),/OAUTH_TOKEN_INVALID/);assert.equal(a.exchanges(),0);assert.equal((await row('SELECT count(*)::int n FROM apple_authorizations')).n,0);
 });
 await t.test('a received token survives verification outage and is verified before later revocation',async()=>{
  await reset();const a=await attempt({verifyHook:(token,p)=>{if(token==='fictional-returned-id')throw P.fail('provider_unavailable');return p;}});
  await assert.rejects(a.run(),/provider_unavailable/);const auth=await authFor(a.c.challenge_id);assert(auth.token_envelope);assert.equal(auth.token_verified,false);assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);
  let verified=false;assert.equal((await worker({verify:async(token,options)=>{assert.equal(token,'fictional-returned-id');assert.equal(options.at,Math.floor(auth.token_received_at.getTime()/1000));verified=true;return a.payload;},revoke:async()=>{assert(verified);return true;}}).runOne()).status,'complete');
 });
 await t.test('unverified email match cannot be linked and cannot obtain a provider exchange',async()=>{
  await reset();const user=await account({verified:false}),a=await attempt({user});await assert.rejects(a.run(),e=>e.code==='ACCOUNT_LINK_VERIFICATION_REQUIRED');assert.equal(a.exchanges(),0);assert.equal((await row('SELECT count(*)::int n FROM apple_authorizations')).n,0);
 });
 await t.test('email verification is rechecked after acquiring the account lock',async()=>{
  await reset();const user=await account();let changed=false;
  const wrapped={query:(...args)=>pool.query(...args),async connect(){const db=await pool.connect();return{async query(sql,args){
   if(!changed&&sql.includes('FROM users WHERE id=$1 FOR UPDATE')){changed=true;await pool.query('UPDATE users SET email_verified_at=NULL,verified_email=NULL WHERE id=$1',[user.id]);}
   return db.query(sql,args);
  },release:()=>db.release()};}};
  await assert.rejects(I.signIn(wrapped,{provider:'google',subject:'new-google',clientId:'google-fixture',email:user.email,displayName:'Provider name',avatar:null},{username,welcome}),e=>e.code==='ACCOUNT_LINK_VERIFICATION_REQUIRED');
  assert(changed);assert.equal((await row('SELECT count(*)::int n FROM oauth_provider_identities WHERE user_id=$1',[user.id])).n,0);
 });
 await t.test('Google linking preserves Apple and returns to the same account without profile replacement',async()=>{
  await reset();const a=await attempt(),user=await a.run();await I.signIn(pool,{provider:'google',subject:'fictional-google',clientId:'google-fixture',email:user.email,displayName:'Provider name',avatar:'https://example.invalid/provider.webp'},{username,welcome});
  const ids=(await pool.query('SELECT provider,provider_subject FROM oauth_provider_identities WHERE user_id=$1',[user.id])).rows;assert(ids.some(x=>x.provider==='apple'&&x.provider_subject===a.payload.sub));assert(ids.some(x=>x.provider==='google'));
  const b=await attempt({user,subject:a.payload.sub});assert.equal((await b.run()).id,user.id);
  const status=await deleteAccount(user);assert.equal(status.pending,2);assert.equal(status.manual,0);assert.equal(status.status,'pending');
 });
 await t.test('known legacy Apple identity remains manual after another provider is linked',async()=>{
  await reset();const user=await account({provider:'apple',subject:'legacy-apple'});await I.signIn(pool,{provider:'google',subject:'new-google',clientId:'google-fixture',email:user.email,displayName:'Provider name',avatar:null},{username,welcome});
  const status=await deleteAccount(user);assert.equal(status.manual,1);assert.equal(status.pending,0);assert.equal(status.status,'manual_action_required');assert.equal((await row('SELECT count(*)::int n FROM apple_revocation_jobs')).n,0);
 });
 await t.test('local deletion atomically queues revocation; rollback restores account and credentials',async()=>{
  await reset();const a=await attempt(),user=await a.run();await assert.rejects(deleteAccount(user,{rollback:true}),/Injected rollback/);
  assert(await row('SELECT id FROM users WHERE id=$1',[user.id]));assert.equal((await authFor(a.c.challenge_id)).state,'attached');assert.equal(await jobFor(a.c.challenge_id),undefined);
  const result=await deleteAccount(user);assert.equal(result.status,'pending');assert.equal((await authFor(a.c.challenge_id)).owner_id,null);assert.equal((await jobFor(a.c.challenge_id)).reason,'account_deleted');
  assert.equal((await worker().runOne()).status,'complete');const done=await authFor(a.c.challenge_id);
  for(const key of ['account_binding','owner_id','client_id','provider_subject','token_envelope'])assert.equal(done[key],null);assert.equal(done.state,'cleaned');assert.equal((await jobFor(a.c.challenge_id)).state,'complete');
 });
 await t.test('deletion during exchange refuses late attachment but preserves a revocable token',async()=>{
  await reset();const user=await account(),started=deferred(),gate=deferred();const a=await attempt({user,exchangeHook:async()=>{started.resolve();await gate.promise;}});let signing;
  try{signing=a.run();await bounded(started.promise);const status=await deleteAccount(user);assert.equal(status.manual,1);gate.resolve();await assert.rejects(signing,e=>['OAUTH_ACCOUNT_CHANGED','binding_mismatch'].includes(e.code));
   assert.equal((await authFor(a.c.challenge_id)).state,'cleanup_pending');assert((await authFor(a.c.challenge_id)).token_envelope);assert.equal((await worker().runOne()).status,'complete');assert.equal(await row('SELECT id FROM users WHERE id=$1',[user.id]),undefined);
  }finally{gate.resolve();await Promise.allSettled([signing]);}
 });
 await t.test('exchange timeout keeps a manual obligation; no token is invented or authenticated',async()=>{
  await reset();const a=await attempt({exchangeHook:async()=>{throw P.fail('provider_unavailable');}});await assert.rejects(a.run(),/provider_unavailable/);assert.equal((await row('SELECT count(*)::int n FROM users')).n,0);
  const before=destroys.length;assert.equal((await worker().runOne()).status,'blocked');assert.equal((await jobFor(a.c.challenge_id)).last_error,'exchange_outcome_unknown');assert.equal(destroys.length,before);
 });
 await t.test('a late capture racing an empty worker read resumes under acknowledgement locks',async()=>{
  await reset();const user=await account(),started=deferred(),gate=deferred(),a=await attempt({user,exchangeHook:async()=>{started.resolve();await gate.promise;}});let signing;
  try{signing=a.run();await bounded(started.promise);await deleteAccount(user);const job=await L.claim(pool);assert.equal((await authFor(a.c.challenge_id)).token_envelope,null);
   gate.resolve();await assert.rejects(signing);assert((await authFor(a.c.challenge_id)).token_envelope);
   assert.equal(await L.finish(pool,job,'exchange_outcome_unknown'),'pending');assert.equal((await jobFor(a.c.challenge_id)).state,'pending');assert.equal((await worker().runOne()).status,'complete');
  }finally{gate.resolve();await Promise.allSettled([signing]);}
 });
 await t.test('lost account attachment COMMIT acknowledgement never revokes a committed authorization',async()=>{
  await reset();const a=await attempt();let lost=false;
  const wrapped={query:(...args)=>pool.query(...args),async connect(){const db=await pool.connect();let attached=false;return{async query(sql,args){const r=await db.query(sql,args);if(sql.startsWith("UPDATE apple_authorizations SET owner_id="))attached=true;if(sql==='COMMIT'&&attached&&!lost){lost=true;throw Error('Lost COMMIT acknowledgement');}return r;},release:()=>db.release()};}};
  await assert.rejects(L.signIn({...a.input,pool:wrapped}),/Lost COMMIT/);assert.equal((await authFor(a.c.challenge_id)).state,'attached');assert.equal(await jobFor(a.c.challenge_id),undefined);assert.equal((await worker().runOne()).status,'idle');
 });
 await t.test('concurrent worker claims and fenced leases prevent stale acknowledgement',async()=>{
  await reset();const a=await attempt(),user=await a.run();await deleteAccount(user);const first=await L.claim(pool);assert.equal(await L.claim(pool),null);
  await pool.query("UPDATE apple_revocation_jobs SET lease_until=NOW()-INTERVAL '1 second' WHERE id=$1",[first.id]);const next=await L.claim(pool);assert.notEqual(first.lease_token,next.lease_token);assert.equal(await L.fence(pool,first),false);assert.equal(await L.finish(pool,first,null),false);assert.equal((await jobFor(a.c.challenge_id)).state,'leased');assert.equal(await L.finish(pool,next,null),true);
 });
 await t.test('provider failure backs off and restart retries the same encrypted authorization',async()=>{
  await reset();const a=await attempt(),user=await a.run();await deleteAccount(user);const result=await worker({revoke:async()=>{throw P.fail('provider_unavailable');}}).runOne();assert.equal(result.status,'pending');
  const job=await jobFor(a.c.challenge_id);assert.equal(job.last_error,'provider_unavailable');assert(job.available_at.getTime()>Date.now()+20000);assert((await authFor(a.c.challenge_id)).token_envelope);
  await pool.query("UPDATE apple_revocation_jobs SET available_at=NOW()-INTERVAL '1 second' WHERE id=$1",[job.id]);assert.equal((await worker().runOne()).status,'complete');assert.equal((await jobFor(a.c.challenge_id)).attempts,2);
 });
 await t.test('wrong client or tampered ciphertext blocks without touching provider',async()=>{
  await reset();const a=await attempt(),user=await a.run();await deleteAccount(user);const before=destroys.length;assert.equal((await worker({clientId:'different-client'}).runOne()).status,'blocked');assert.equal(destroys.length,before);
  await reset();const b=await attempt(),u=await b.run();await deleteAccount(u);await pool.query("UPDATE apple_authorizations SET token_envelope=jsonb_set(token_envelope,'{tag}',to_jsonb($2::text)) WHERE id=$1",[b.c.challenge_id,crypto.randomBytes(16).toString('base64')]);assert.equal((await worker().runOne()).status,'blocked');assert.equal((await jobFor(b.c.challenge_id)).last_error,'ciphertext_invalid');assert.equal(destroys.length,before);
 });
 await t.test('provider network executes without held account or authorization locks',async()=>{
  await reset();const a=await attempt(),user=await a.run();await deleteAccount(user);let checked=false;
  assert.equal((await worker({revoke:async()=>{await H.transaction(pool,async db=>{await db.query("SET LOCAL lock_timeout='500ms'");await db.query('SELECT * FROM apple_authorizations WHERE id=$1 FOR UPDATE',[a.c.challenge_id]);await db.query('SELECT * FROM apple_revocation_jobs WHERE authorization_id=$1 FOR UPDATE',[a.c.challenge_id]);});checked=true;return true;}}).runOne()).status,'complete');assert(checked);
 });
 assert.equal(networkCalls,0);console.log(JSON.stringify({scope:'apple-revocation-native',database:'PostgreSQL18+',external_requests:networkCalls,provider:'injected',real_apple_acceptance:false}));
});
