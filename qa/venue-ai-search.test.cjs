'use strict';
// Actual HTTP/auth/SQL; model responses are injected and never provider evidence.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PGlite}=require('@electric-sql/pglite');
const S=require('../src/services/venue-ai-search');
const route=require('../src/routes/venue-ai-search');
const {makeAuth}=require('../src/launch/session');
const env={VENUE_AI_SEARCH_ENABLED:'true',OPENAI_API_KEY:'fictional-injected-provider-only',OPENAI_MODEL:'gpt-4o-mini'};
const ids={a:crypto.randomUUID(),b:crypto.randomUUID(),c:crypto.randomUUID(),d:crypto.randomUUID(),e:crypto.randomUUID(),f:crypto.randomUUID(),g:crypto.randomUUID(),h:crypto.randomUUID()};
const plan=patch=>({intent:'search',types:[],neighborhoods:[],cities:[],cuisines:[],vibes:[],features:[],terms:[],
  excluded_types:[],excluded_neighborhoods:[],excluded_cities:[],excluded_cuisines:[],excluded_features:[],excluded_terms:[],unsupported:[],price_level:null,price_max:null,...patch});
const result=value=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]}),{status:200,headers:{'Content-Type':'application/json'}});
function model(interpretation=plan(),ranking=[ids.a],hook=null) {
  const calls=[];
  const fetcher=async(url,opts)=>{
    const body=JSON.parse(opts.body),input=JSON.parse(body.input[0].content[0].text);
    calls.push({url,opts,body,input});
    if(hook)await hook({body,input,calls});
    return result(body.text.format.name==='venue_search_interpretation'?interpretation:{ranked_ids:ranking});
  };
  return {fetcher,calls};
}
function minimalPool() {
  return {async connect(){return {release(){},async query(sql){
    if(sql.includes('to_regclass'))return {rows:[{isolated:false}]};
    if(sql.includes('WITH eligible'))return {rows:[{kind:'types',value:'restaurant'},{kind:'cuisines',value:'Italian'}]};
    return {rows:[]};
  }}}};
}

test('request contract rejects implicit consent, transcript/profile context and unbounded values',()=>{
  for(const body of [{query:'dinner'},{query:'dinner',ai:false},{query:'dinner',ai:true,history:[]},{query:'dinner',ai:true,context:{messages:[]}},
    {query:'dinner',ai:true,filters:{user_id:ids.a}},{query:'x'.repeat(401),ai:true},{query:'dinner',ai:true,filters:{price_max:0}},
    {query:'dinner',ai:true,filters:{bbox:[42,-71,41,-70]}},{query:'dinner',ai:true,context:{exclude_ids:['not-a-uuid']}},
    {query:'dinner',ai:true,filters:{features:Array(7).fill('a')}}])assert.throws(()=>S.validate(body));
  assert.deepEqual(S.validate({query:' dinner ',ai:true,filters:{price_level:'2',features:'Outdoor seating,Quiet',bbox:'42,-72,43,-70'}}).filters,
    {features:['Outdoor seating','Quiet'],price_level:2,bbox:[42,-72,43,-70]});
});

test('HTTP search uses current eligible SQL facts, exact model boundaries and real auth policy',async t=>{
  const db=await PGlite.create(); t.after(()=>db.close());
  await db.exec(`CREATE TABLE venues(id uuid PRIMARY KEY,slug text,name text,type text,category text,cuisine text,neighborhood text,city text,state text,address text,
    google_place_id text,price_level integer,price_label text,field_provenance jsonb,source text,enriched_at timestamptz,last_enriched_at timestamptz,
    needs_manual_review boolean,lat numeric,lng numeric,website text,has_real_photo boolean,reservation_url text,opentable_url text,resy_url text,
    reservation_live boolean,reservation_provider text,trending boolean,featured boolean,spotlight boolean,google_photo_names jsonb,image_url text,
    is_active boolean,business_status text,features jsonb,vibe text,vibe_tags jsonb,tags jsonb,duplicate_of uuid,duplicate_review jsonb);
    CREATE TABLE users(id uuid PRIMARY KEY,email text,role text,auth_version integer,is_private boolean,allow_messages text,email_verified_at timestamptz,
      verified_email text,is_active boolean,is_suspended boolean);
    CREATE TABLE auth_revocations(token_hash text,expires_at timestamptz);`);
  const priceEvidence=p=>JSON.stringify({price_level:{status:'reviewed',value:p,source_url:'https://example.org/reviewed-menu',observed_at:'2020-01-01'}});
  const fixtures=[
    [ids.a,'Harbor Kitchen','restaurant','Italian','North End',true,null,2,priceEvidence(2),'test_catalog',['Outdoor seating'],'Quiet'],
    [ids.b,'Canal Lounge','bar','American','Back Bay',true,null,3,priceEvidence(3),'test_catalog',['Live music'],'Lively'],
    [ids.c,'Inactive Kitchen','restaurant','Italian','North End',false,null,2,priceEvidence(2),'test_catalog',['Outdoor seating'],'Quiet'],
    [ids.d,'Closed Kitchen','restaurant','Italian','North End',true,'CLOSED_PERMANENTLY',2,priceEvidence(2),'test_catalog',['Outdoor seating'],'Quiet'],
    [ids.e,'Harbor Alias','restaurant','Italian','North End',true,null,2,priceEvidence(2),'test_catalog',['Outdoor seating'],'Quiet'],
    [ids.f,'Unknown Price','restaurant','Italian','North End',true,null,1,null,'test_catalog',['Outdoor seating'],'Quiet'],
    [ids.g,'Garden Cafe','cafe','Coffee','South End',true,null,1,priceEvidence(1),'test_catalog',['Outdoor seating'],'Quiet'],
    [ids.h,'Synthetic Kitchen','restaurant','Italian','North End',true,null,2,priceEvidence(2),'acceptance_fixture',['Outdoor seating'],'Quiet']
  ];
  for(const row of fixtures)await db.query(`INSERT INTO venues(id,name,type,cuisine,neighborhood,is_active,business_status,price_level,field_provenance,source,features,vibe,
    city,address,lat,lng,has_real_photo,image_url,vibe_tags,tags,website) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'Boston','1 Fictional Street',42.36,-71.05,true,'https://images.example.org/catalog.jpg','[]','[]','https://example.org/venue')`,[...row.slice(0,10),JSON.stringify(row[10]),row[11]]);
  await db.query('UPDATE venues SET duplicate_of=$1,duplicate_review=$2 WHERE id=$3',[ids.a,JSON.stringify({status:'reviewed_duplicate',canonical_id:ids.a,
    alias_identity:{name:'Harbor Alias',address:'1 Fictional Street',city:'Boston'},canonical_identity:{name:'Harbor Kitchen',address:'1 Fictional Street',city:'Boston'}}),ids.e]);
  const queryLog=[];
  const pool={query:async(sql,values)=>{queryLog.push({sql,values});return db.query(sql,values);},connect:async()=>({query:async(sql,values)=>{queryLog.push({sql,values});return db.query(sql,values);},release(){}})};
  const secret='fictional-auth-secret-for-isolated-venue-search-tests';
  const auth=makeAuth({jwt,pool,secret});
  const user={id:crypto.randomUUID(),email:'verified@example.invalid',role:'user',auth_version:0};
  const unverified={id:crypto.randomUUID(),email:'unverified@example.invalid',role:'user',auth_version:0};
  for(const u of [user,unverified])await db.query('INSERT INTO users VALUES($1,$2,$3,0,false,\'everyone\',$4,$5,true,false)',[u.id,u.email,u.role,u===user?new Date():null,u===user?u.email:null]);
  async function http({fetcher=model().fetcher,config=env,service,trustProxy=false}={}) {
    const app=express();if(trustProxy)app.set('trust proxy',1);app.use(express.json());
    const router=express.Router();route.install({router,pool,auth,env:config,fetcher,service});app.use('/api',router);
    const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>new Promise(resolve=>server.close(resolve)));
    const base='http://127.0.0.1:'+server.address().port+'/api/venues/ai-search';
    return {base,async request(body={query:'Italian dinner',ai:true},headers={}){const r=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});return {status:r.status,headers:r.headers,body:await r.json()};}};
  }
  await t.test('model interpretation and ranking are genuine calls; SQL enforces filters, eligibility and reviewed price',async()=>{
    const m=model(plan({cuisines:['Italian'],excluded_types:['bar'],price_max:2})),api=await http({fetcher:m.fetcher});
    const r=await api.request({query:'Italian dinner, not a bar, at most $$',ai:true,filters:{neighborhood:'North End',features:['Outdoor seating'],bbox:[42,-72,43,-70]}});
    assert.equal(r.status,200);assert.equal(r.body.source,'openai');assert.equal(r.body.mode,'ai');
    assert.deepEqual(r.body.ranked_ids,[ids.a]);assert.equal(r.body.venues[0].name,'Harbor Kitchen');
    assert.equal(r.body.venues[0].price_level,2);assert.equal(r.body.venues[0].price_status,'source_checked');
    assert.equal(r.body.venues[0].thumbnail_url,'https://images.example.org/catalog.jpg');assert.equal(Number(r.body.venues[0].lat),42.36);
    assert.equal(r.body.venues[0].rating,null);assert.equal(r.body.venues[0].is_open_now,null);
    assert.equal(m.calls.length,2);assert.deepEqual(m.calls[1].input.candidates.map(v=>v.id),[ids.a]);
    for(const c of m.calls){assert.equal(c.url,'https://api.openai.com/v1/responses');assert.equal(c.body.store,false);assert.equal(c.body.text.format.strict,true);assert.equal(c.opts.redirect,'error');
      assert(c.body.max_output_tokens<=1600);assert(!JSON.stringify(c.body).includes(user.email));assert(!JSON.stringify(c.body).includes(user.id));}
    assert.equal(r.headers.get('cache-control'),'private, no-store');
  });
  await t.test('fresh facts are reread after ranking and withdrawals cannot be returned',async()=>{
    const m=model(plan({types:['restaurant'],price_max:2}),[ids.a],async({body})=>{
      if(body.text.format.name==='venue_search_ranking')await db.query('UPDATE venues SET is_active=false WHERE id=$1',[ids.a]);
    }),api=await http({fetcher:m.fetcher});
    try {const r=await api.request();assert.equal(r.status,200);assert.deepEqual(r.body.ranked_ids,[]);assert.deepEqual(r.body.venues,[]);assert(r.body.limitations.some(s=>s.includes('became unavailable')));}
    finally {await db.query('UPDATE venues SET is_active=true WHERE id=$1',[ids.a]);}
  });
  await t.test('changed public facts replace pre-model facts without generated copy',async()=>{
    const m=model(plan({types:['restaurant'],price_max:2}),[ids.a],async({body})=>{
      if(body.text.format.name==='venue_search_ranking')await db.query('UPDATE venues SET name=$1,lat=$2 WHERE id=$3',['Harbor Kitchen Updated',42.37,ids.a]);
    }),api=await http({fetcher:m.fetcher});
    try {const r=await api.request();assert.equal(r.status,200);assert.equal(r.body.venues[0].name,'Harbor Kitchen Updated');assert.equal(Number(r.body.venues[0].lat),42.37);}
    finally {await db.query('UPDATE venues SET name=$1,lat=42.36 WHERE id=$2',['Harbor Kitchen',ids.a]);}
  });
  await t.test('follow-up preferences are bounded public context and enforce exclusions across SQL',async()=>{
    const previous=plan({cuisines:['Italian'],neighborhoods:['North End']});
    const m=model(plan({types:['bar'],excluded_cuisines:['Italian']}),[ids.b]),api=await http({fetcher:m.fetcher});
    const r=await api.request({query:'Instead, a bar anywhere, not Italian',ai:true,context:{interpreted:previous,exclude_ids:[ids.g]}});
    assert.equal(r.status,200);assert.deepEqual(r.body.ranked_ids,[ids.b]);
    assert.deepEqual(m.calls[0].input.previous_preferences,previous);assert.equal(m.calls[0].input.query,'Instead, a bar anywhere, not Italian');
    assert.deepEqual(m.calls[1].input.candidates.map(v=>v.id),[ids.b]);assert.deepEqual(r.body.refinement.exclude_ids,[ids.g]);
  });
  await t.test('explicit manual filters cannot be broadened by a valid model',async()=>{
    const m=model(plan({types:['bar']}),[ids.b]),api=await http({fetcher:m.fetcher});
    const r=await api.request({query:'Find a bar',ai:true,filters:{type:'restaurant'}});
    assert.equal(r.status,200);assert.equal(r.body.mode,'ai');assert.deepEqual(r.body.venues,[]);assert.equal(m.calls.length,1);
  });
  await t.test('catalog city constraints work independently of neighborhood labels and enforce exclusions',async()=>{
    await db.query("UPDATE venues SET city='Cambridge' WHERE id=$1",[ids.g]);
    try {
      const m=model(plan({cities:['Cambridge'],excluded_cities:['Boston']}),[ids.g]),api=await http({fetcher:m.fetcher});
      const r=await api.request({query:'A cafe in Cambridge, not Boston',ai:true,filters:{type:'cafe'}});
      assert.equal(r.status,200);assert.deepEqual(r.body.ranked_ids,[ids.g]);assert.equal(r.body.venues[0].city,'Cambridge');
      assert(m.calls[0].input.catalog_facets.cities.includes('Cambridge'));assert.deepEqual(m.calls[1].input.candidates.map(v=>v.id),[ids.g]);
    } finally {await db.query("UPDATE venues SET city='Boston' WHERE id=$1",[ids.g]);}
  });
  await t.test('unsupported live claims clarify only after a model response',async()=>{
    const m=model(plan({intent:'clarify',unsupported:['live_availability']})),api=await http({fetcher:m.fetcher});
    const r=await api.request({query:'A table available right now',ai:true});assert.equal(r.status,200);assert.equal(r.body.mode,'clarify');assert.equal(r.body.source,'openai');
    assert.deepEqual(r.body.venues,[]);assert.equal(m.calls.length,1);
  });
  await t.test('a large eligible catalog is explicitly bounded and never described as an exhaustive ranking',async()=>{
    const extra=Array.from({length:45},()=>crypto.randomUUID());
    try {
      for(let i=0;i<extra.length;i++)await db.query(`INSERT INTO venues(id,name,type,cuisine,neighborhood,is_active,price_level,field_provenance,source,features,vibe,city,address)
        VALUES($1,$2,'restaurant','Italian','North End',true,2,$3,'test_catalog','[]','Quiet','Boston','2 Fictional Street')`,[extra[i],'Bounded candidate '+String(i).padStart(2,'0'),priceEvidence(2)]);
      const m=model(plan({types:['restaurant'],price_max:2}),[extra[0]]),api=await http({fetcher:m.fetcher});
      const r=await api.request();assert.equal(r.status,200);assert.equal(r.body.candidate_count,40);assert.equal(r.body.candidate_truncated,true);
      assert.equal(m.calls[1].input.candidates.length,40);assert.deepEqual(r.body.ranked_ids,[extra[0]]);
      assert(r.body.limitations.some(s=>s.includes('bounded candidate set')));
    } finally {await db.query('DELETE FROM venues WHERE id=ANY($1::uuid[])',[extra]);}
  });
  await t.test('case variants are deduplicated before the facet bound so later unique labels remain available',async()=>{
    const extra=Array.from({length:81},()=>crypto.randomUUID());
    try {
      for(let i=0;i<extra.length;i++) {
        const variant='abcdefgh'.split('').map((s,bit)=>i&(1<<bit)?s.toUpperCase():s).join('');
        await db.query(`INSERT INTO venues(id,name,type,cuisine,neighborhood,city,address,is_active,source,features,vibe_tags)
          VALUES($1,$2,'restaurant',$3,'North End','Boston','3 Fictional Street',true,'test_catalog','[]','[]')`,[extra[i],'Case variant '+i,variant]);
      }
      const m=model(plan({intent:'clarify'})),api=await http({fetcher:m.fetcher});
      const r=await api.request({query:'Find dinner',ai:true});assert.equal(r.status,200);
      const values=m.calls[0].input.catalog_facets.cuisines.map(v=>v.toLowerCase());
      assert.equal(values.filter(v=>v==='abcdefgh').length,1);assert(values.includes('italian'));assert(values.includes('coffee'));
      assert(!r.body.limitations.some(s=>s.includes('filter vocabulary is bounded')));
    } finally {await db.query('DELETE FROM venues WHERE id=ANY($1::uuid[])',[extra]);}
  });
  await t.test('negative feature requests exclude unknown or malformed metadata and explain catalog evidence',async()=>{
    const extra=Array.from({length:6},()=>crypto.randomUUID());
    const invalid=[null,{},[],[''],[null],['Outdoor seating',{unknown:true}]];
    try {
      for(let i=0;i<extra.length;i++)await db.query(`INSERT INTO venues(id,name,type,cuisine,neighborhood,city,address,is_active,source,features,vibe_tags)
        VALUES($1,$2,'restaurant','Italian','North End','Boston','4 Fictional Street',true,'test_catalog',$3,'[]')`,[extra[i],'Unknown features '+i,invalid[i]===null?null:JSON.stringify(invalid[i])]);
      const m=model(plan({excluded_features:['Live music']}),[ids.a]),api=await http({fetcher:m.fetcher});
      const r=await api.request({query:'Dinner without live music',ai:true});assert.equal(r.status,200);
      const returned=m.calls[1].input.candidates.map(v=>v.id);
      assert(returned.includes(ids.a));assert(!returned.includes(ids.b));assert(extra.every(id=>!returned.includes(id)));
      assert(r.body.limitations.some(s=>s.includes('do not confirm that a feature is absent')));
    } finally {await db.query('DELETE FROM venues WHERE id=ANY($1::uuid[])',[extra]);}
  });
  await t.test('invented, duplicate and extra-field model rankings fail honestly',async()=>{
    for(const ranking of [[crypto.randomUUID()],[ids.a,ids.a]]) {
      const m=model(plan(),ranking),api=await http({fetcher:m.fetcher});const r=await api.request();
      assert.equal(r.status,503);assert.equal(r.body.mode,'unavailable');assert.equal(r.body.source,undefined);assert.deepEqual(r.body.directory.query,'Italian dinner');
    }
    const api=await http({fetcher:async(_url,opts)=>JSON.parse(opts.body).text.format.name==='venue_search_interpretation'?result(plan()):result({ranked_ids:[ids.a],name:'Invented claim'})});
    assert.equal((await api.request()).status,503);
  });
  await t.test('invented facets, extra interpretation claims and SQL metacharacters never broaden the query',async()=>{
    for(const interpretation of [plan({cuisines:['Imaginary Cuisine']}),{...plan(),reason:'Invented best rating'}]) {
      const api=await http({fetcher:model(interpretation).fetcher});assert.equal((await api.request()).status,503);
    }
    const literal="%'; DROP TABLE venues; --",m=model(plan({terms:[literal]})),api=await http({fetcher:m.fetcher});
    const r=await api.request();assert.equal(r.status,200);assert.deepEqual(r.body.venues,[]);
    const sql=queryLog.findLast(q=>q.sql.includes('SELECT v.id,v.slug'));assert(!sql.sql.includes(literal));assert(sql.values.some(v=>typeof v==='string'&&v.includes('DROP TABLE venues')));
    assert.equal((await db.query('SELECT count(*)::int AS n FROM venues')).rows[0].n,8);
  });
  await t.test('malformed manual filters fail before model use',async()=>{
    const m=model(),api=await http({fetcher:m.fetcher});const r=await api.request({query:'Dinner',ai:true,filters:{cuisine:'Unlisted Cuisine'}});
    assert.equal(r.status,400);assert.equal(m.calls.length,0);
  });
  await t.test('configuration, acceptance mode and database marker fail closed without provider calls',async()=>{
    for(const config of [{},{...env,VENUE_AI_SEARCH_ENABLED:'false'},{...env,ACCEPTANCE_MODE:'isolated-synthetic'},{...env,ACCEPTANCE_ENVIRONMENT_ID:'fictional'}]) {
      const m=model(),api=await http({fetcher:m.fetcher,config});assert.equal((await api.request()).status,503);
      const capability=await fetch(api.base+'/capabilities');assert.equal((await capability.json()).enabled,false);assert.equal(m.calls.length,0);
    }
    await db.exec('CREATE TABLE scenelink_acceptance_environment(id integer)');
    try {const m=model(),api=await http({fetcher:m.fetcher});assert.equal((await api.request()).status,503);assert.equal(m.calls.length,0);}
    finally {await db.exec('DROP TABLE scenelink_acceptance_environment');}
  });
  await t.test('provider outages, refusals, incomplete/malformed/oversized output never become AI success',async()=>{
    const cases=[
      ()=>Promise.reject(new Error('PRIVATE provider body and prompt')),
      ()=>new Response('PRIVATE provider error',{status:429}),
      ()=>new Response(JSON.stringify({status:'incomplete',output:[]}),{status:200}),
      ()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'refusal',refusal:'PRIVATE text'}]}]}),{status:200}),
      ()=>new Response('not-json',{status:200}),
      ()=>new Response('x'.repeat(S.LIMITS.responseBytes+1),{status:200})
    ];
    for(const fetcher of cases){const api=await http({fetcher});const r=await api.request();assert.equal(r.status,503);assert.equal(r.body.code,'VENUE_AI_UNAVAILABLE');assert(!JSON.stringify(r.body).includes('PRIVATE'));}
  });
  await t.test('optional authentication preserves revoked-session401 and verification403; guests use public data',async()=>{
    const m=model(),api=await http({fetcher:m.fetcher});
    let r=await api.request(undefined,{Authorization:'Bearer invalid'});assert.equal(r.status,401);assert.equal(r.body.code,'AUTH_SESSION_INVALID');
    r=await api.request(undefined,{Authorization:'Bearer '+auth.generateToken(unverified)});assert.equal(r.status,403);assert.equal(r.body.code,'EMAIL_VERIFICATION_REQUIRED');assert.equal(m.calls.length,0);
    r=await api.request(undefined,{Authorization:'Bearer '+auth.generateToken(user)});assert.equal(r.status,200);assert.equal(m.calls.length,2);
    const payload=JSON.stringify(m.calls.map(c=>c.body));assert(!payload.includes(user.id));assert(!payload.includes(user.email));assert(!payload.includes('provider_auth'));
  });
  await t.test('per-IP and per-account HTTP budgets apply independently',async()=>{
    let requests=0;const service={capabilities:async()=>({enabled:true}),search:async()=>{requests++;return {ok:true,source:'openai',mode:'ai',venues:[],ranked_ids:[]};}};
    const api=await http({service,trustProxy:true});
    for(let i=0;i<12;i++)assert.equal((await api.request({query:'Dinner',ai:true},{'X-Forwarded-For':'192.0.2.1'})).status,200);
    let r=await api.request({query:'Dinner',ai:true},{'X-Forwarded-For':'192.0.2.1'});assert.equal(r.status,429);assert.equal(requests,12);assert(r.headers.get('retry-after'));
    const token=auth.generateToken(user);
    for(let i=0;i<20;i++)assert.equal((await api.request({query:'Dinner',ai:true},{Authorization:'Bearer '+token,'X-Forwarded-For':'198.51.100.'+(i+1)})).status,200);
    r=await api.request({query:'Dinner',ai:true},{Authorization:'Bearer '+token,'X-Forwarded-For':'198.51.100.100'});assert.equal(r.status,429);assert.equal(requests,32);
  });
});

test('provider abort releases the concurrency slot; global budget is bounded without raw error output',async()=>{
  let calls=0,clock=1000;
  const fetcher=async()=>{calls++;return result(plan({intent:'clarify',unsupported:['other']}));};
  const service=S.create({pool:minimalPool(),env,fetcher,now:()=>clock});
  for(let i=0;i<S.LIMITS.requests;i++)assert.equal((await service.search(S.validate({query:'Dinner',ai:true}))).mode,'clarify');
  await assert.rejects(service.search(S.validate({query:'Dinner',ai:true})),e=>e.code==='VENUE_AI_RATE_LIMITED');assert.equal(calls,S.LIMITS.requests);
  clock+=S.LIMITS.windowMs;assert.equal((await service.search(S.validate({query:'Dinner',ai:true}))).mode,'clarify');
  let release;const held=new Promise(resolve=>{release=resolve;});
  const concurrent=S.create({pool:minimalPool(),env,fetcher:async()=>{await held;return result(plan({intent:'clarify'}));}});
  const running=Array.from({length:S.LIMITS.concurrency},()=>concurrent.search(S.validate({query:'Dinner',ai:true})));
  await new Promise(resolve=>setImmediate(resolve));await assert.rejects(concurrent.search(S.validate({query:'Dinner',ai:true})),e=>e.code==='VENUE_AI_RATE_LIMITED');
  release();await Promise.all(running);
  let shouldHold=true;
  const abortable=S.create({pool:minimalPool(),env,fetcher:()=>shouldHold?new Promise(()=>{}):Promise.resolve(result(plan({intent:'clarify'})))});
  const controller=new AbortController();const aborted=abortable.search(S.validate({query:'Dinner',ai:true}),{signal:controller.signal});
  await new Promise(resolve=>setImmediate(resolve));controller.abort();await assert.rejects(aborted,e=>e.code==='VENUE_AI_UNAVAILABLE');
  shouldHold=false;assert.equal((await abortable.search(S.validate({query:'Dinner',ai:true}))).mode,'clarify');
});

test('a held provider body is cancelled on deadline even if its cancellation never settles',async()=>{
  let cancelled=0,ready;
  const started=new Promise(resolve=>{ready=resolve;});
  const body=new ReadableStream({start(controller){controller.enqueue(Buffer.from('{"status":'));},cancel(){cancelled++;return new Promise(()=>{});}});
  const fetcher=async()=>{ready();return new Response(body,{status:200});};
  const service=S.create({pool:minimalPool(),env,fetcher});
  const controller=new AbortController(),pending=service.search(S.validate({query:'Dinner',ai:true}),{signal:controller.signal});
  await started;await new Promise(resolve=>setImmediate(resolve));controller.abort();
  await assert.rejects(pending,e=>e.code==='VENUE_AI_UNAVAILABLE');assert.equal(cancelled,1);
});

test('the canonical AI mount precedes generic discovery and preserves the existing Concierge pilot',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const router=fs.readFileSync(path.join(__dirname,'../src/launch/router.js'),'utf8');
  assert(router.indexOf("require('../routes/venue-ai-search')")<router.indexOf("for(const name of ['people','posts','messages','discovery'"));
  const source=fs.readFileSync(path.join(__dirname,'../src/routes/conciergeAI.js'),'utf8');
  assert(source.includes("process.env.CONCIERGE_AI_PILOT_ENABLED !== 'true'"));assert(source.includes('CONCIERGE_AI_PILOT_USER_IDS'));
});
