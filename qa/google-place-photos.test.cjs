'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const G=require('../src/services/google-place-photos');
const env={GOOGLE_PLACES_API_KEY:'fictional-photos-key'};
const row={id:'11111111-1111-4111-8111-111111111111',name:'Harbor & Table',address:'24 Harbor Street',city:'Boston',state:'MA',google_place_id:'ChIJFictionalPlaceIdentity'};
const name=suffix=>'places/'+row.google_place_id+'/photos/'+suffix;
function place(extra={}){return {id:row.google_place_id,displayName:{text:'Harbor and Table'},formattedAddress:'24 Harbor St, Boston, MA 02110, USA',addressComponents:[{longText:'Boston',types:['locality']},{shortText:'MA',types:['administrative_area_level_1']}],businessStatus:'OPERATIONAL',googleMapsUri:'https://www.google.com/maps/place/Harbor',attributions:[{provider:'Provider credit',providerUri:'https://provider.example.com/credit'}],photos:[{name:name('fresh-photo'),authorAttributions:[{displayName:'Photo contributor',uri:'https://www.google.com/maps/contrib/123',photoUri:'https://lh3.googleusercontent.com/avatar'}],googleMapsUri:'https://www.google.com/maps/place/Harbor/photo/1'}],...extra};}
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
function fixture(data=place(),media={photoUri:'https://lh3.googleusercontent.com/real-image'}){const calls=[];return {calls,fetchImpl:async(url,options)=>{calls.push({url,options});return response(url.includes('/media?')?media:data);}};}
const matches=(status,code)=>error=>error.status===status&&error.code===code;
test('fresh photo request verifies the place then retrieves current media with its full credits',async()=>{
 const f=fixture(),out=await G.fetchPhoto(row,{env,...f,now:()=>new Date('2026-12-04T00:00:00Z')});
 assert.equal(f.calls.length,2);assert.equal(out.venue_id,row.id);assert.equal(out.photo.url,'https://lh3.googleusercontent.com/real-image');assert.equal(out.photo.authors[0].name,'Photo contributor');assert.equal(out.photo.source_url,place().photos[0].googleMapsUri);assert.equal(out.attributions[0].name,'Provider credit');assert.equal(out.availability_confirmed,false);
 assert.equal(f.calls[0].url,'https://places.googleapis.com/v1/places/'+row.google_place_id);assert.match(f.calls[1].url,/\/photos\/fresh-photo\/media\?maxWidthPx=1200&skipHttpRedirect=true$/);
 for(const call of f.calls){assert.equal(call.options.redirect,'error');assert.equal(call.options.cache,'no-store');assert.equal(call.options.headers['X-Goog-Api-Key'],env.GOOGLE_PLACES_API_KEY);assert(!call.url.includes(env.GOOGLE_PLACES_API_KEY));}
 assert(!JSON.stringify(out).includes('fresh-photo'));assert(!JSON.stringify(out).includes(env.GOOGLE_PLACES_API_KEY));
});
test('each read obtains a new photo name rather than replaying a stored or cached reference',async()=>{
 let generation=0;const media=[];const fetchImpl=async url=>{if(!url.includes('/media?')){generation++;const p=place();p.photos[0].name=name('current-'+generation);return response(p);}media.push(url);return response({photoUri:'https://lh3.googleusercontent.com/current-'+generation});};
 const input={...row,google_photo_names:[name('expired')]};await G.fetchPhoto(input,{env,fetchImpl});await G.fetchPhoto(input,{env,fetchImpl});
 assert.equal(generation,2);assert.match(media[0],/current-1/);assert.match(media[1],/current-2/);assert(media.every(url=>!url.includes('expired')));
});
test('missing key, explicit disable and isolated acceptance never make provider requests',async()=>{
 for(const config of [{},{GOOGLE_PLACES_API_KEY:' '},{...env,GOOGLE_PLACE_PHOTOS_ENABLED:'false'},{...env,ACCEPTANCE_MODE:'isolated-synthetic'}]){
 let calls=0;assert.equal(G.enabled(config),false);await assert.rejects(G.fetchPhoto(row,{env:config,fetchImpl:()=>{calls++;throw Error('must not fetch');}}),matches(503,'GOOGLE_PHOTOS_DISABLED'));assert.equal(calls,0);
 }
});
test('historical references supply only an unambiguous lookup hint, never identity proof',async()=>{
 const input={...row,google_place_id:null,google_photo_names:[name('expired')]};assert.equal(G.linkedPlace(input),row.google_place_id);
 const bad=place({displayName:{text:'Another restaurant'}}),f=fixture(bad);await assert.rejects(G.fetchPhoto(input,{env,...f}),matches(409,'GOOGLE_PLACE_IDENTITY_UNCONFIRMED'));assert.equal(f.calls.length,1);
 assert.equal(G.linkedPlace({...input,google_photo_names:[name('old'),'places/ChIJOtherPlaceIdentity/photos/old']}),null);
 assert.equal(G.linkedPlace({...input,google_place_id:'bad/id'}),null);
});
test('matching ID cannot authorize a different street, city, state or closed venue photo',async()=>{
 for(const extra of [{formattedAddress:'25 Harbor St, Boston, MA'},{addressComponents:[{longText:'Quincy',types:['locality']},{shortText:'MA',types:['administrative_area_level_1']}]},{addressComponents:[{longText:'Boston',types:['locality']},{shortText:'NH',types:['administrative_area_level_1']}]},{businessStatus:'CLOSED_PERMANENTLY'}]){const f=fixture(place(extra));await assert.rejects(G.fetchPhoto(row,{env,...f}),matches(409,'GOOGLE_PLACE_IDENTITY_UNCONFIRMED'));assert.equal(f.calls.length,1);}
});
test('foreign photo resources, unsafe or missing credits and absent source links fail before media fetch',async()=>{
 const changes=[p=>{p.name='places/ChIJOtherPlaceIdentity/photos/photo';},p=>{p.authorAttributions=null;},p=>{p.authorAttributions[0].uri='https://evil.example.com/user';},p=>{p.authorAttributions[0].photoUri='https://evil.example.com/photo';},p=>{delete p.googleMapsUri;}];
 for(const change of changes){const p=place();change(p.photos[0]);const f=fixture(p);await assert.rejects(G.fetchPhoto(row,{env,...f}),matches(502,'GOOGLE_PHOTOS_UNAVAILABLE'));assert.equal(f.calls.length,1);}
});
test('no photos and index bounds are explicit and never borrow another venue image',async()=>{
 const f=fixture(place({photos:[]}));await assert.rejects(G.fetchPhoto(row,{env,...f}),matches(404,'GOOGLE_PHOTOS_EMPTY'));assert.equal(f.calls.length,1);
 for(const index of [-1,10,0.5,'0'])await assert.rejects(G.fetchPhoto(row,{env,index,fetchImpl:()=>{throw Error('unexpected network');}}),e=>e.status===400);
});
test('media destinations cannot leak keys or redirect to untrusted hosts',async()=>{
 for(const url of ['http://lh3.googleusercontent.com/image','https://lh3.googleusercontent.com.evil.example.com/image','https://user:pass@lh3.googleusercontent.com/image','https://lh3.googleusercontent.com/image?key=secret','https://127.0.0.1/image'])await assert.rejects(G.fetchPhoto(row,{env,...fixture(place(),{photoUri:url})}),matches(502,'GOOGLE_PHOTOS_UNAVAILABLE'));
});
test('provider failures, malformed bodies and oversized JSON are sanitized',async()=>{
 for(const make of [()=>response({error:'secret '+env.GOOGLE_PLACES_API_KEY},403),()=>new Response('not JSON',{headers:{'content-type':'text/plain'}}),()=>response({padding:'x'.repeat(140000)})]){
  const error=await G.fetchPhoto(row,{env,fetchImpl:async()=>make()}).catch(e=>e);assert.equal(error.code,'GOOGLE_PHOTOS_UNAVAILABLE');assert(!error.message.includes(env.GOOGLE_PLACES_API_KEY));
 }
});
test('rejected response bodies are cancelled without waiting on a broken cancellation',async()=>{
 for(const status of [429,200]){let cancelled=0;const stream=new ReadableStream({cancel(){cancelled++;return new Promise(()=>{});}});
  await assert.rejects(G.fetchPhoto(row,{env,fetchImpl:async()=>new Response(stream,{status,headers:{'content-type':'text/plain'}})}),matches(status===429?503:502,'GOOGLE_PHOTOS_UNAVAILABLE'));assert.equal(cancelled,1);
 }
});
test('a provider reader that ignores abort cannot hold the photo operation past its deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let cancelled=0;
 const pending=G.fetchPhoto(row,{env,fetchImpl:async()=>new Response(new ReadableStream({cancel(){cancelled++;return new Promise(()=>{});}}),{headers:{'content-type':'application/json'}})});
 const check=assert.rejects(pending,matches(502,'GOOGLE_PHOTOS_UNAVAILABLE'));for(let i=0;i<12;i++)await Promise.resolve();t.mock.timers.tick(12000);await check;assert.equal(cancelled,1);
});
async function route(t,{active=true,found=true,database=null}={}){
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module'),{once}=require('node:events');
 const express=require('express'),router=express.Router(),queries=[],calls=[];
 const filename=path.resolve(__dirname,'../src/launch/provider-photos.js'),localRequire=createRequire(filename),module={exports:{}};
 const injected={enabled:()=>active,fetchPhoto:(r,options)=>G.fetchPhoto(r,{...options,env,fetchImpl:async(url,opts)=>{calls.push({url,opts});return response(url.includes('/media?')?{photoUri:'https://lh3.googleusercontent.com/photo'}:place());}})};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,exports:module.exports,require:name=>name==='../services/google-place-photos'?injected:localRequire(name)},{filename});
 module.exports.install({router,pool:{query:async(sql,params)=>{queries.push({sql,params});return database?database.query(sql,params):{rows:found?[row]:[]};}}});
 const app=express();app.use('/api',router);app.use((e,req,res,next)=>res.status(e.status||500).json({error:e.message,code:e.code}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return{queries,calls,get:(id,suffix='')=>fetch('http://127.0.0.1:'+server.address().port+'/api/venues/'+id+'/photos'+suffix)};
}
test('photo HTTP route rejects malformed selections and excludes unavailable venues before provider fetch',async t=>{
 const h=await route(t);for(const [id,query]of[['bad',''],[row.id,'?index=10'],[row.id,'?width=99']]){const r=await h.get(id,query);assert.equal(r.status,400);assert.match(r.headers.get('cache-control'),/no-store/);}assert.equal(h.queries.length,0);assert.equal(h.calls.length,0);
 const r=await h.get(row.id,'?width=900');assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/private, no-store/);assert.equal(r.headers.get('vary'),'Authorization');assert.equal((await r.json()).venue_id,row.id);assert.match(h.queries[0].sql,/is_active IS TRUE/);assert.match(h.queries[0].sql,/permanently_closed/);assert.doesNotMatch(h.queries[0].sql,/reviewed_duplicate/);assert.deepEqual([...h.queries[0].params],[row.id]);assert.match(h.calls[1].url,/maxWidthPx=900/);
});
test('SQL-backed saved duplicate photo access preserves its ID without reopening inactive or closed venues',async t=>{
 const {PGlite}=require('@electric-sql/pglite');
 const {visibleDiscoveryVenueSQL}=require('../src/services/venue-duplicate-discovery');
 const db=await PGlite.create();t.after(()=>db.close());
 await db.exec(`CREATE TABLE venues(id uuid PRIMARY KEY,name text,address text,city text,state text,
  google_place_id text,google_photo_names jsonb,image_url text,is_active boolean,business_status text,
  duplicate_of uuid,duplicate_review jsonb)`);
 const alias='22222222-2222-4222-8222-222222222222',inactive='33333333-3333-4333-8333-333333333333',
  closed='44444444-4444-4444-8444-444444444444',changed='55555555-5555-4555-8555-555555555555';
 for(const [id,active,status,address] of [[row.id,true,null,row.address],[alias,true,null,row.address],
  [inactive,false,null,row.address],[closed,true,'permanently_closed',row.address],[changed,true,null,'25 Harbor Street']]){
  await db.query(`INSERT INTO venues(id,name,address,city,state,google_place_id,is_active,business_status)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,row.name,address,row.city,row.state,row.google_place_id,active,status]);
 }
 const identity={name:row.name,address:row.address,city:row.city};
 await db.query('UPDATE venues SET duplicate_of=$2,duplicate_review=$3 WHERE id=$1',[alias,row.id,
  JSON.stringify({status:'reviewed_duplicate',canonical_id:row.id,alias_identity:identity,canonical_identity:identity})]);
 assert.deepEqual((await db.query(`SELECT id FROM venues v WHERE id=$1 AND ${visibleDiscoveryVenueSQL('v')}`,[alias])).rows,[],
  'the fixture alias must actually be suppressed from discovery');
 const h=await route(t,{database:db});
 for(const id of [alias,row.id]){
  const r=await h.get(id);assert.equal(r.status,200);const body=await r.json();assert.equal(body.venue_id,id);
  assert.equal(body.source,'google_maps');assert.equal(body.photo.url,'https://lh3.googleusercontent.com/photo');
  assert.equal(body.photo.authors[0].name,'Photo contributor');assert.match(r.headers.get('cache-control'),/private, no-store/);
 }
 assert.equal(h.calls.length,4);
 const priorQueries=h.queries.length;
 assert.equal((await h.get('invalid-id')).status,400);assert.equal(h.queries.length,priorQueries);
 for(const id of [inactive,closed,'66666666-6666-4666-8666-666666666666'])assert.equal((await h.get(id)).status,404);
 assert.equal(h.calls.length,4,'unavailable records cannot request provider data');
 const mismatch=await h.get(changed);assert.equal(mismatch.status,409);
 assert.equal((await mismatch.json()).code,'GOOGLE_PLACE_IDENTITY_UNCONFIRMED');
 assert.equal(h.calls.length,5,'identity mismatch can fetch place details but never media');
 assert.equal((await db.query('SELECT duplicate_of FROM venues WHERE id=$1',[alias])).rows[0].duplicate_of,row.id);
});
test('SQL-backed gallery honors its legacy image hint while refreshing and checking the exact place identity',async t=>{
 const {PGlite}=require('@electric-sql/pglite');
 const db=await PGlite.create();t.after(()=>db.close());
 await db.exec(`CREATE TABLE venues(id uuid PRIMARY KEY,name text,address text,city text,state text,
  google_place_id text,google_photo_names jsonb,image_url text,is_active boolean,business_status text)`);
 const historical='/api/photo?name='+name('expired-thumbnail')+'&w=600';
 await db.query(`INSERT INTO venues(id,name,address,city,state,google_place_id,google_photo_names,image_url,is_active)
  VALUES($1,$2,$3,$4,$5,NULL,'[]',$6,true)`,[row.id,row.name,row.address,row.city,row.state,historical]);
 // Discovery derives thumbnail_url from image_url when the photo-name list is
 // empty. The gallery must resolve the same lookup hint it advertises there.
 const advertised=(await db.query('SELECT id,name,address,city,state,google_place_id,image_url AS thumbnail_url FROM venues WHERE id=$1',[row.id])).rows[0];
 assert.equal(G.capability(advertised,env).status,'available');
 const h=await route(t,{database:db}),response=await h.get(row.id);
 assert.equal(response.status,200);const result=await response.json();
 assert.equal(result.venue_id,row.id);assert.equal(result.photo.url,'https://lh3.googleusercontent.com/photo');
 assert.match(response.headers.get('cache-control'),/private, no-store/);
 assert.equal(h.calls.length,2);assert.equal(h.calls[0].url,'https://places.googleapis.com/v1/places/'+row.google_place_id);
 assert.match(h.calls[1].url,/\/photos\/fresh-photo\/media\?/);
 assert(h.calls.every(call=>!call.url.includes('expired-thumbnail')),'historical media references are never replayed');
 await db.query('UPDATE venues SET address=$2 WHERE id=$1',[row.id,'25 Harbor Street']);
 const changed=await h.get(row.id);assert.equal(changed.status,409);
 assert.equal((await changed.json()).code,'GOOGLE_PLACE_IDENTITY_UNCONFIRMED');
 assert.equal(h.calls.length,3,'changed identity cannot proceed to photo media');
 await db.query('UPDATE venues SET address=$2,google_photo_names=$3 WHERE id=$1',[row.id,row.address,JSON.stringify(['places/ChIJOtherPlaceIdentity/photos/conflict'])]);
 const ambiguous=await h.get(row.id);assert.equal(ambiguous.status,404);
 assert.equal((await ambiguous.json()).code,'GOOGLE_PLACE_UNLINKED');
 assert.equal(h.calls.length,3,'conflicting stored place hints never call a provider');
 assert.equal((await db.query('SELECT image_url FROM venues WHERE id=$1',[row.id])).rows[0].image_url,historical);
});
test('disabled and missing photo routes never call Google, and repeated requests are bounded',async t=>{
 const off=await route(t,{active:false}),missing=await route(t,{found:false}),on=await route(t);
 assert.equal((await off.get(row.id)).status,503);assert.equal(off.queries.length,0);assert.equal(off.calls.length,0);assert.equal((await missing.get(row.id)).status,404);assert.equal(missing.calls.length,0);
 for(let i=0;i<12;i++)assert.equal((await on.get(row.id)).status,200);const blocked=await on.get(row.id);assert.equal(blocked.status,429);assert.match(blocked.headers.get('cache-control'),/no-store/);assert.equal(on.calls.length,24);assert(blocked.headers.get('retry-after'));
});
