'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom'),root=path.resolve(__dirname,'../frontend'),ID='11111111-1111-4111-8111-111111111111';
const flush=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
const payload=(index=0)=>({venue_id:ID,name:'Harbor Table',source:'google_maps',status:'available',index,total:3,photo:{url:'https://lh3.googleusercontent.com/photo-'+index,source_url:'https://www.google.com/maps/place/Harbor/photo/'+index,authors:[{name:'Photo contributor',url:'https://www.google.com/maps/contrib/123',avatar_url:'https://lh3.googleusercontent.com/avatar'}]},attributions:[{name:'Provider credit',url:'https://provider.example.com/credit'}]});
async function setup(t,handler,query='?venue='+ID){
 const dom=new JSDOM(fs.readFileSync(path.join(root,'venue-photos.html'),'utf8'),{url:'https://scenelink.test/venue-photos'+query,runScripts:'outside-only'}),w=dom.window,calls=[],timers=new Map();let serial=0;
 t.after(()=>w.close());w.AbortController=AbortController;w.setTimeout=(fn,ms)=>{timers.set(++serial,{fn,ms});return serial;};w.clearTimeout=id=>timers.delete(id);
 w.fetch=async(url,options)=>{calls.push({url,options});return handler?handler(url,options,calls.length):new Response(JSON.stringify(payload(Number(new URL(url,w.location.href).searchParams.get('index')))));};
 w.eval(fs.readFileSync(path.join(root,'js/sl-venue-photos.js'),'utf8'));await flush();
 return {w,d:w.document,calls,timers,$:id=>w.document.getElementById(id),loaded(){w.document.getElementById('slPhotoImage').dispatchEvent(new w.Event('load'));}};
}
test('real gallery markup shows photo and credits together after the image loads',async t=>{
 const h=await setup(t);assert.equal(h.calls.length,1);assert.equal(h.calls[0].options.cache,'no-store');assert(h.$('slPhotoCredits').hidden);assert(h.$('slPhotoImage').hidden);
 h.loaded();assert.equal(h.$('slPhotoTitle').textContent,'Harbor Table');assert.equal(h.$('slPhotoImage').hidden,false);assert.equal(h.$('slPhotoCredits').hidden,false);assert.match(h.$('slPhotoCredits').textContent,/Google Maps.*View original photo.*Photo by Photo contributor.*Provider credit/);assert.equal(h.$('slPhotoPosition').textContent,'Photo 1 of 3');assert.equal(h.d.querySelectorAll('.sl-gallery-avatar').length,1);assert.equal(h.w.localStorage.length,0);assert(!h.d.querySelector('#slMapCanvas'));
});
test('next photo failure retries the requested index and does not silently return to an older image',async t=>{
 let failed=false;const h=await setup(t,url=>{const i=Number(new URL(url,'https://scenelink.test').searchParams.get('index'));if(i===1&&!failed){failed=true;return new Response(JSON.stringify({error:'Temporarily unavailable'}),{status:503});}return new Response(JSON.stringify(payload(i)));});
 h.loaded();h.$('slPhotoNext').click();await flush();assert(!h.$('slPhotoRetry').hidden);assert(h.$('slPhotoCredits').hidden);assert(h.$('slPhotoImage').hidden);
 h.$('slPhotoRetry').click();await flush();h.loaded();assert.match(h.calls[1].url,/index=1/);assert.match(h.calls[2].url,/index=1/);assert.equal(h.$('slPhotoPosition').textContent,'Photo 2 of 3');
});
test('broken image clears its credits and requires an explicit fresh request',async t=>{
 const h=await setup(t);h.$('slPhotoImage').dispatchEvent(new h.w.Event('error'));assert(h.$('slPhotoImage').hidden);assert(h.$('slPhotoCredits').hidden);assert.equal(h.$('slPhotoCredits').children.length,0);assert.equal(h.calls.length,1);h.$('slPhotoRetry').click();await flush();assert.equal(h.calls.length,2);h.loaded();assert(!h.$('slPhotoImage').hidden);
});
for(const scenario of ['wrong venue','foreign image','missing credit','source redirect'])test(scenario+' cannot produce a confirmed photo',async t=>{
 const p=payload();if(scenario==='wrong venue')p.venue_id='22222222-2222-4222-8222-222222222222';if(scenario==='foreign image')p.photo.url='https://evil.example.com/photo';if(scenario==='missing credit')p.photo.authors[0].name='';if(scenario==='source redirect')p.photo.source_url='https://www.google.com/url?q=evil';
 const h=await setup(t,()=>new Response(JSON.stringify(p)));assert(h.$('slPhotoImage').hidden);assert.equal(h.$('slPhotoImage').getAttribute('src'),null);assert(h.$('slPhotoCredits').hidden);assert(!h.$('slPhotoRetry').hidden);
});
test('a held response cannot restore photo or credits after pagehide',async t=>{
 let finish;const h=await setup(t,()=>new Promise(resolve=>finish=resolve));h.w.dispatchEvent(new h.w.Event('pagehide'));finish(new Response(JSON.stringify(payload())));await flush();assert(h.$('slPhotoImage').hidden);assert.equal(h.$('slPhotoImage').getAttribute('src'),null);assert.equal(h.$('slPhotoCredits').children.length,0);assert.equal(h.calls[0].options.signal.aborted,true);
});
test('returning from bfcache obtains fresh provider metadata and image timeout remains retryable',async t=>{
 const h=await setup(t);h.loaded();h.w.dispatchEvent(new h.w.Event('pagehide'));h.w.dispatchEvent(new h.w.PageTransitionEvent('pageshow',{persisted:true}));await flush();assert.equal(h.calls.length,2);for(const entry of [...h.timers.values()])entry.fn();assert(h.$('slPhotoImage').hidden);assert(!h.$('slPhotoRetry').hidden);assert.match(h.$('slPhotoStatus').textContent,/too long/);
});
test('invalid venue links make no network request',async t=>{
 const h=await setup(t,null,'?venue=not-a-venue');assert.equal(h.calls.length,0);assert.match(h.$('slPhotoStatus').textContent,/Open a venue/);assert(h.$('slPhotoNext').disabled);
});
test('a shrinking photo collection resets retry to the first current photo',async t=>{
 const h=await setup(t,url=>{const i=Number(new URL(url,'https://scenelink.test').searchParams.get('index'));return i?new Response(JSON.stringify({code:'GOOGLE_PHOTOS_EMPTY',error:'Photo unavailable'}),{status:404}):new Response(JSON.stringify(payload(0)));});
 h.loaded();h.$('slPhotoNext').click();await flush();assert(h.$('slPhotoNext').disabled);assert(h.$('slPhotoPrevious').disabled);assert.match(h.$('slPhotoStatus').textContent,/photos have changed/);h.$('slPhotoRetry').click();await flush();assert.match(h.calls[2].url,/index=0/);h.loaded();assert(!h.$('slPhotoImage').hidden);
});
test('canonical Google cid and bounded short source links accepted by the server also display in the gallery',async t=>{
 for(const url of ['https://maps.google.com/?cid=123456','https://maps.app.goo.gl/abc123']){const p=payload();p.photo.source_url=url;p.photo.authors[0].url=url;const h=await setup(t,()=>new Response(JSON.stringify(p)));h.loaded();assert(!h.$('slPhotoImage').hidden);assert.equal(h.$('slPhotoCredits').querySelector('a').href,url);}
});
