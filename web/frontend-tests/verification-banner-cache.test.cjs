'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const vm=require('node:vm');
const root=path.join(__dirname,'../frontend');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const release='connected-20261203-real-discovery';
const digest=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'js/sl-verification-banner.js'))).digest('hex').slice(0,12);
const expected=release+'-verification-'+digest;
function files(dir,prefix=''){
 return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
  const file=prefix+entry.name;
  return entry.isDirectory()?files(path.join(dir,entry.name),file+'/'):[file];
 });
}

test('every verification banner reference matches its content hash and release metadata',()=>{
 const metadata=JSON.parse(read('version.json'));
 assert.equal(metadata.verification_banner_cache_key,expected);
 assert.equal(metadata.sw_version,'sl-'+release,'the focused asset revision preserves the shared release marker');
 const included=new Set();
 for(const file of files(root).filter(name=>/\.(?:html|js)$/.test(name))){
  const references=[...read(file).matchAll(/["'](\/?js\/sl-verification-banner\.js(?:\?[^"'\s<>]*)?)["']/g)];
  for(const reference of references){
   included.add(file);
   assert.equal(reference[1].replace(/^\//,''),'js/sl-verification-banner.js?v='+expected,file);
  }
 }
 for(const page of ['index.html','explore.html','profile.html','venue.html','social-feed.html','business.html']){
  assert(included.has(page),page+' must load the versioned verification banner');
 }
});

test('the service worker fetches the content-addressed banner despite a cached previous banner',async()=>{
 const origin='https://scenelink.test',listeners={};
 const oldURL=origin+'/js/sl-verification-banner.js?v='+release;
 const controller=read('index.html').match(/src="([^"]*js\/sl-verification-banner\.js[^"]*)"/)[1];
 const newURL=new URL(controller,origin).href;
 assert.equal(newURL,origin+'/js/sl-verification-banner.js?v='+expected);
 assert.notEqual(newURL,oldURL);
 const cached=new Map([[oldURL,new Response('old-unbounded-banner')]]);
 let fetched=0;
 vm.runInNewContext(read('sw.js'),{
  URL,Response,
  self:{location:{origin},addEventListener(name,handler){listeners[name]=handler;}},
  caches:{open:async()=>({match:async request=>cached.get(request.url),put:async(request,response)=>cached.set(request.url,response)})},
  fetch:async request=>{assert.equal(request.url,newURL);fetched++;return new Response('current-session-bound-banner');}
 });
 let completion;
 listeners.fetch({request:new Request(newURL),respondWith(promise){completion=promise;}});
 assert.equal(await(await completion).text(),'current-session-bound-banner');
 assert.equal(fetched,1);assert.equal(await cached.get(oldURL).text(),'old-unbounded-banner');
 assert.equal(await cached.get(newURL).text(),'current-session-bound-banner');
});
