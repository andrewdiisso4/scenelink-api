'use strict';
// Injected provider responses only. No Google credentials, outbound provider calls, or database writes.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {createRequire}=require('node:module'),{once}=require('node:events');
const G=require('../src/services/google-place-ratings'),{publicVenue}=require('../src/services/venue-helpers');
const env={GOOGLE_PLACE_RATINGS_ENABLED:'true',GOOGLE_PLACES_API_KEY:'fictional-provider-key'};
const row={id:'11111111-1111-4111-8111-111111111111',google_place_id:'ChIJFictionalPlaceIdentity',name:'Harbor & Table',address:'24 Harbor Street',city:'Boston',state:'MA',rating:5,review_count:9999};
const stamp='2026-12-02T00:00:00.000Z';
function payload(extra={}){return {id:row.google_place_id,displayName:{text:'Harbor and Table'},formattedAddress:'24 Harbor St, Boston, MA 02110, USA',addressComponents:[{longText:'Boston',shortText:'Boston',types:['locality','political']},{longText:'Massachusetts',shortText:'MA',types:['administrative_area_level_1','political']}],rating:4.3,userRatingCount:37,googleMapsUri:'https://maps.google.com/?cid=123456789',businessStatus:'OPERATIONAL',attributions:[{provider:'Fictional provider credit',providerUri:'https://provider.example.com/credit'}],...extra};}
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const fetchFixture=(body=payload(),extra={})=>G.fetchRating(row,{env,fetchImpl:async()=>response(body),now:()=>new Date(stamp),...extra});
const error=(status,code)=>e=>e.status===status&&e.code===code;

test('Google ratings default off, require a nonblank key, and remain disabled in isolated acceptance',async()=>{
 let calls=0;const noFetch=()=>{calls++;throw Error('Provider must not be called');};
 for(const config of [{},{GOOGLE_PLACES_API_KEY:'fictional'}, {...env,GOOGLE_PLACE_RATINGS_ENABLED:'false'},{...env,GOOGLE_PLACES_API_KEY:'  '},{...env,GOOGLE_PLACES_API_KEY:true},{...env,ACCEPTANCE_MODE:'isolated-synthetic'}]){
  assert.equal(G.enabled(config),false);assert.equal(G.capability(row,config).status,'unavailable');
  await assert.rejects(G.fetchRating(row,{env:config,fetchImpl:noFetch}),error(503,'GOOGLE_RATINGS_DISABLED'));
 }
 assert.equal(calls,0);
 for(const entry of [{...row,google_place_id:'bad/id'},{...row,address:' '},{...row,city:''},{...row,state:null},{...row,is_active:false},{...row,venue_available:false}]){
  assert.equal(G.capability(entry,env).status,'unavailable');await assert.rejects(G.fetchRating(entry,{env,fetchImpl:noFetch}),error(404,'GOOGLE_PLACE_UNLINKED'));
 }
 assert.equal(calls,0);
});

test('fresh provider facts use only a fixed endpoint and explicit field mask, never legacy aggregates or a cache',async()=>{
 const calls=[];const fetchImpl=async(url,options)=>{calls.push({url,options});return response(payload({rating:calls.length===1?4.3:4.4}));};
 const first=await G.fetchRating(row,{env,fetchImpl,now:()=>new Date(stamp)}),second=await G.fetchRating(row,{env,fetchImpl,now:()=>new Date(stamp)});
 assert.equal(calls.length,2);assert.equal(first.rating,4.3);assert.equal(second.rating,4.4);assert.equal(first.review_count,37);assert.equal(first.source,'google_maps');assert.equal(first.fetched_at,stamp);assert.equal(first.reservation_confirmed,false);assert.deepEqual(first.attributions,[{name:'Fictional provider credit',url:'https://provider.example.com/credit'}]);
 for(const {url,options:o} of calls){assert.equal(url,'https://places.googleapis.com/v1/places/'+row.google_place_id);assert.equal(o.redirect,'error');assert.equal(o.cache,'no-store');assert.equal(o.credentials,'omit');assert(o.signal instanceof AbortSignal);assert.equal(o.headers['X-Goog-Api-Key'],env.GOOGLE_PLACES_API_KEY);assert.equal(o.headers['X-Goog-FieldMask'],G.FIELD_MASK);assert.match(G.FIELD_MASK,/addressComponents/);assert(!G.FIELD_MASK.includes('reviews'));}
 const absent=await fetchFixture(payload({rating:undefined,userRatingCount:undefined}));assert.equal(absent.status,'unrated');assert.equal(absent.rating,null);assert.equal(absent.review_count,null);assert(!JSON.stringify(absent).includes(env.GOOGLE_PLACES_API_KEY));
 const dto=publicVenue(row);assert.equal(dto.rating,null);assert.equal(dto.review_count,null);assert.equal(dto.metrics_status,'unverified');
});

test('exact place identity includes the street, city and state and never trusts a matching name alone',async()=>{
 const cases=[{id:'ChIJOtherPlaceIdentity'},{displayName:{text:'Different Table'}},{formattedAddress:'25 Harbor St, Boston, MA 02110, USA'},{addressComponents:[{longText:'Quincy',types:['locality']},{shortText:'MA',types:['administrative_area_level_1']}]},{addressComponents:[{longText:'Boston',types:['locality']},{shortText:'NH',types:['administrative_area_level_1']}]},{addressComponents:undefined},{addressComponents:[{longText:'Boston',types:['locality']}]},{addressComponents:[{longText:'Boston',types:['locality']},{longText:'Quincy',types:['postal_town']},{shortText:'MA',types:['administrative_area_level_1']}]},{businessStatus:'CLOSED_PERMANENTLY'}];
 for(const bad of cases)await assert.rejects(fetchFixture(payload(bad)),error(409,'GOOGLE_PLACE_IDENTITY_UNCONFIRMED'));
 assert.equal((await fetchFixture(payload({addressComponents:[{longText:'Boston',types:['postal_town']},{longText:'Massachusetts',shortText:'MA',types:['administrative_area_level_1']}]}))).status,'available');
});

test('recognized Google Maps URLs exclude generic Google redirects, lookalikes and credentials',()=>{
 for(const url of ['https://www.google.com/maps/place/Harbor','https://www.google.com/maps?cid=123','https://maps.google.com/?cid=123','https://maps.app.goo.gl/AbCdEf123'])assert.equal(G.googleUrl(url),new URL(url).href);
 for(const url of ['https://www.google.com/url?q=https://evil.example.com','https://www.google.com/search?q=venue','https://maps.google.com/url?q=elsewhere','https://maps.google.com/?cid=','https://maps.google.com/?cid=javascript:alert(1)','https://maps.google.com.evil.example.com/?cid=12','https://maps.app.goo.gl/','https://user:pass@www.google.com/maps','http://www.google.com/maps','https://www.google.com:8443/maps','javascript:alert(1)'])assert.equal(G.googleUrl(url),null,url);
});

test('malformed rating, count and attribution data fail closed instead of lending stars or omitting credits',async()=>{
 for(const bad of [{rating:'4.8'},{rating:0},{rating:6},{userRatingCount:'37'},{userRatingCount:-1},{userRatingCount:1.5},{attributions:null},{attributions:{}},{attributions:[null]},{attributions:[{provider:'Credit',providerUri:'javascript:alert(1)'}]},{attributions:Array.from({length:21},()=>({provider:'Credit',providerUri:'https://provider.example.com'}))},{googleMapsUri:'https://www.google.com/url?q=https://evil.example.com'}])await assert.rejects(fetchFixture(payload(bad)),error(502,'GOOGLE_RATINGS_UNAVAILABLE'));
 assert.throws(()=>G.present(row,payload({rating:NaN}),stamp),error(502,'GOOGLE_RATINGS_UNAVAILABLE'));
 for(const bad of [null,[],{},payload({displayName:{text:123}})])await assert.rejects(fetchFixture(bad),error(502,'GOOGLE_RATINGS_UNAVAILABLE'));
});

test('provider HTTP, redirect and malformed response failures expose a stable sanitized error',async()=>{
 for(const status of [301,302,401,403,500,429])await assert.rejects(fetchFixture(payload(),{fetchImpl:async()=>response({error:env.GOOGLE_PLACES_API_KEY},status)}),error(status===429?503:502,'GOOGLE_RATINGS_UNAVAILABLE'));
 for(const fetchImpl of [async()=>{throw Error('redirect failed '+env.GOOGLE_PLACES_API_KEY);},async()=>new Response('broken-json',{headers:{'content-type':'application/json'}}),async()=>new Response(JSON.stringify(payload()),{headers:{'content-type':'text/html'}}),async()=>Object.assign({},{ok:true,redirected:true,headers:new Headers({'content-type':'application/json'})})]){
  await assert.rejects(fetchFixture(payload(),{fetchImpl}),e=>e.status===502&&e.code==='GOOGLE_RATINGS_UNAVAILABLE'&&!e.message.includes(env.GOOGLE_PLACES_API_KEY));
 }
});

test('provider payload budget includes streamed chunks and cancels an oversized body',async()=>{
 const body=JSON.stringify(payload());assert(Buffer.byteLength(body)<32768);
 const atLimit=body+' '.repeat(32768-Buffer.byteLength(body));assert.equal((await fetchFixture(payload(),{fetchImpl:async()=>new Response(atLimit,{headers:{'content-type':'application/json'}})})).rating,4.3);
 let canceled=false;
 const stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(atLimit));c.enqueue(new Uint8Array([32]));},cancel(){canceled=true;}});
 await assert.rejects(fetchFixture(payload(),{fetchImpl:async()=>new Response(stream,{headers:{'content-type':'application/json'}})}),error(502,'GOOGLE_RATINGS_UNAVAILABLE'));assert.equal(canceled,true);
});

test('six-second timeout aborts the upstream request and returns no partial rating',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let signal;
 const pending=fetchFixture(payload(),{fetchImpl:async(_,o)=>{signal=o.signal;return new Promise((_,reject)=>o.signal.addEventListener('abort',()=>reject(new DOMException('Provider aborted','AbortError')),{once:true}));}});
 const assertion=assert.rejects(pending,error(502,'GOOGLE_RATINGS_UNAVAILABLE'));t.mock.timers.tick(5999);assert.equal(signal.aborted,false);t.mock.timers.tick(1);assert.equal(signal.aborted,true);await assertion;
});

async function route(t,{active=true,found=true}={}){
 const express=require('express'),router=express.Router(),queries=[],calls=[];
 const filename=path.resolve(__dirname,'../src/launch/provider-ratings.js'),localRequire=createRequire(filename),module={exports:{}};
 const injected={enabled:()=>active,fetchRating:r=>G.fetchRating(r,{env,fetchImpl:async(url,opts)=>{calls.push({url,opts});return response(payload());},now:()=>new Date(stamp)})};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,exports:module.exports,require:name=>name==='../services/google-place-ratings'?injected:localRequire(name)},{filename});
 module.exports.install({router,pool:{query:async(sql,params)=>{queries.push({sql,params});return{rows:found?[row]:[]};}}});
 const app=express();app.use('/api',router);app.use((e,req,res,next)=>res.status(e.status||500).json({error:e.message,code:e.code}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return{queries,calls,get:id=>fetch('http://127.0.0.1:'+server.address().port+'/api/venues/'+id+'/google-rating')};
}
test('public rating route validates identifiers and active catalog lookup before provider fetch',async t=>{
 const h=await route(t);let r=await h.get('bad');assert.equal(r.status,400);assert.match(r.headers.get('cache-control'),/no-store/);assert.equal(h.queries.length,0);assert.equal(h.calls.length,0);
 r=await h.get(row.id);assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/private, no-store/);assert.equal(r.headers.get('vary'),'Authorization');assert.equal((await r.json()).rating,4.3);assert.deepEqual([...h.queries[0].params],[row.id]);assert.match(h.queries[0].sql,/city,state/);assert.match(h.queries[0].sql,/is_active IS TRUE/);assert.match(h.queries[0].sql,/permanently_closed/);
});
test('disabled and missing-venue rating routes do not reach the provider',async t=>{
 const off=await route(t,{active:false}),missing=await route(t,{found:false});const a=await off.get(row.id),b=await missing.get(row.id);assert.equal(a.status,503);assert.equal(off.queries.length,0);assert.equal(off.calls.length,0);assert.equal(b.status,404);assert.equal(missing.calls.length,0);assert.match(b.headers.get('cache-control'),/no-store/);
});
test('public provider route bounds requests per client and does not fetch beyond its limit',async t=>{
 const h=await route(t);for(let i=0;i<12;i++)assert.equal((await h.get(row.id)).status,200);
 const blocked=await h.get(row.id);assert.equal(blocked.status,429);assert.match(blocked.headers.get('cache-control'),/no-store/);assert.equal(h.queries.length,12);assert.equal(h.calls.length,12);assert(blocked.headers.get('retry-after'));
});
