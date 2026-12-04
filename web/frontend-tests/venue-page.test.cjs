'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom'),root=path.resolve(__dirname,'../frontend');
const ID='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222';
const tick=()=>new Promise(resolve=>setTimeout(resolve,25));
const venue=(extra={})=>({id:ID,name:'Harbor Table',type:'restaurant',cuisine:'Seafood',address:'24 Harbor Street',city:'Boston',state:'MA',description:'A neighborhood table.',features:['Outdoor seating'],website:'https://harbortable.example.com',google_maps_url:'https://www.google.com/maps/place/Harbor',booking:{status:'external_link',url:'https://resy.com/cities/boston/harbor-table'},...extra});
const reply=(d,status=200)=>new Response(JSON.stringify(d),{status});
async function setup(t,{handle,query='?venue='+ID,token=''}={}){
 const dom=new JSDOM(fs.readFileSync(path.join(root,'venue.html'),'utf8'),{url:'https://scenelink.test/venue'+query,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,calls=[],eventMounts=[];
 t.after(()=>w.close());w.AbortController=AbortController;if(token)w.localStorage.setItem('sl_jwt_token',token);
 w.fetch=async(url,opts={})=>{const call={url:String(url),method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):null,opts};calls.push(call);const custom=await handle?.(call,calls);if(custom)return custom;return reply(url.includes('/reviews')?{reviews:[]}:url.includes('/checkins')?{checkins:[]}:venue());};
 w.SLVenueEvents={mount(host,options){eventMounts.push(options);host.innerHTML='<h2>Upcoming events</h2>';return{destroy(){}};}};
 const gallery='sl-venue-photos.js',names=['sl-connected-api.js','sl-venue-proof.js',gallery,'sl-venue-detail.js'];
 for(const name of names)w.eval(fs.readFileSync(path.join(root,'js',name),'utf8'));w.document.dispatchEvent(new w.Event('DOMContentLoaded'));await tick();
 return{w,d:w.document,calls,eventMounts,$:selector=>w.document.querySelector(selector)};
}
test('full venue route has real information, attributed photo entry, external booking and working shared actions',async t=>{
 const h=await setup(t);assert.match(h.d.title,/Harbor Table/);assert.equal(h.$('h1').textContent,'Harbor Table');assert.match(h.$('.sl-vd-fields').textContent,/24 Harbor Street.*Boston/);assert.match(h.$('.sl-vd-features').textContent,/Outdoor seating/);
 assert.equal(h.$('.sl-proof-booking').href,'https://resy.com/cities/boston/harbor-table');assert.equal(h.$('.sl-proof-booking').target,'_blank');assert.match(h.$('.sl-vd-booking-note').textContent,/confirmed there/);assert.equal(h.$('[data-mark-been]').textContent,'Mark Been');assert(h.$('[data-review-venue]'));assert.equal(h.d.querySelectorAll('[role="dialog"]').length,0);assert.equal(h.d.body.style.overflow,'');assert(!h.$('#slMapCanvas'));assert.deepEqual(h.eventMounts.map(x=>x.venueId),[ID]);
 assert(h.$('a[href="/business#business-access"]'));assert(h.$('a[href="/explore?ai=1"]'));assert(!/Plan Builder — Beta|Powered by Netlify|Press & Media/.test(h.d.body.textContent));
});
test('Google photo gallery is embedded on the full venue page with credits shown only for a loaded real response',async t=>{
 const h=await setup(t,{handle:call=>call.url.includes('/photos?')?reply({venue_id:ID,name:'Harbor Table',source:'google_maps',status:'available',index:0,total:1,photo:{url:'https://lh3.googleusercontent.com/venue-image',source_url:'https://maps.google.com/?cid=1234',authors:[{name:'Venue photographer',url:'https://www.google.com/maps/contrib/123'}]},attributions:[]}):call.url==='/api/venues/'+ID?reply(venue({google_photos:{source:'google_maps',status:'available'}})):null});
 assert.equal(h.calls.filter(x=>x.url.includes('/photos?')).length,1);assert(h.$('#slPhotoCredits').hidden);h.$('#slPhotoImage').dispatchEvent(new h.w.Event('load'));assert(!h.$('#slPhotoCredits').hidden);assert.match(h.$('#slPhotoCredits').textContent,/Google Maps.*Venue photographer/);assert.equal(h.d.title,'Harbor Table · SceneLink');assert(!h.$('iframe'));assert(!h.$('.sl-vd-image'));
});
test('posting refreshes only the current venue reviews and keeps community ratings separate from Google',async t=>{
 let reviews=0;const h=await setup(t,{handle:call=>call.url.includes('/reviews')?reply({reviews:++reviews>1?[{id:OTHER,venue_id:ID,display_name:'Actual member',rating:4,content:'A thoughtful meal.',created_at:'2026-12-03T18:00:00Z'}]:[]}):null});
 const before=h.calls.length;h.w.dispatchEvent(new h.w.CustomEvent('sl-review-posted',{detail:{venue_id:OTHER}}));await tick();assert.equal(h.calls.length,before);
 h.w.dispatchEvent(new h.w.CustomEvent('sl-review-posted',{detail:{venue_id:ID}}));await tick();assert.match(h.$('[data-venue-reviews]').textContent,/Actual member.*4\/5.*thoughtful meal/);assert(!h.$('[data-venue-reviews]').textContent.includes('Google'));assert.equal(reviews,2);
});
test('reviews from an earlier account cannot restore private content after an account switch',async t=>{
 let release,reads=0;const h=await setup(t,{token:'account-a',handle:call=>call.url.includes('/reviews')&&++reads===1?new Promise(resolve=>release=resolve):call.url.includes('/reviews')?reply({reviews:[]}):null});
 h.w.localStorage.setItem('sl_jwt_token','account-b');h.w.dispatchEvent(new h.w.Event('sl-auth-changed'));await tick();release(reply({reviews:[{venue_id:ID,display_name:'Previous private account',rating:5,content:'Private older response'}]}));await tick();assert(!h.$('[data-venue-reviews]').textContent.includes('Previous private'));assert.match(h.$('[data-venue-reviews]').textContent,/Be the first/);
});
test('invalid venue responses cannot lend details or reviews to another ID',async t=>{
 const h=await setup(t,{handle:call=>call.url==='/api/venues/'+ID?reply(venue({id:OTHER})):null});assert.match(h.$('#slVenuePage').textContent,/did not identify this venue/);assert(!h.$('.sl-proof-booking'));assert.equal(h.calls.filter(x=>x.url.includes('/reviews')).length,0);
});
test('a missing venue link has an actionable empty page and does not request fabricated venues',async t=>{
 const h=await setup(t,{query:''});assert.equal(h.calls.length,0);assert.match(h.$('#slVenuePage').textContent,/Choose a venue/);assert(h.$('#slVenuePage a[href="/explore"]'));
});
test('back-forward cache clears private review content before leaving and reads current data on return',async t=>{
 let current='Original private review';const h=await setup(t,{token:'account-a',handle:call=>call.url.includes('/reviews')?reply({reviews:[{venue_id:ID,display_name:'Member',rating:5,content:current}]}):null});assert.match(h.$('[data-venue-reviews]').textContent,/Original private/);
 h.w.dispatchEvent(new h.w.PageTransitionEvent('pagehide',{persisted:true}));assert.equal(h.$('[data-venue-reviews]').textContent,'');current='Current account review';h.w.dispatchEvent(new h.w.PageTransitionEvent('pageshow',{persisted:true}));await tick();assert.match(h.$('[data-venue-reviews]').textContent,/Current account/);assert(!h.$('[data-venue-reviews]').textContent.includes('Original private'));
});
test('new page routes are explicitly resolved before the unknown route fallback',()=>{
 const redirects=fs.readFileSync(path.join(root,'_redirects'),'utf8');for(const route of ['venue','venue-photos']){assert.match(redirects,new RegExp('^/'+route+'\\s+/'+route+'\\.html\\s+200','m'));assert(redirects.indexOf('/'+route+' ')<redirects.indexOf('/*  /404.html'));}
 const html=fs.readFileSync(path.join(root,'venue.html'),'utf8');for(const name of ['sl-connected-api','sl-venue-detail','sl-review-modal','sl-venue-events','sl-venue-photos'])assert(html.includes('/js/'+name+'.js'));
});

// Exercise the actual auth, request, save and page controllers together. These
// fictional responses test account ownership, never a real account/provider.
async function saveHarness(t,{held=false}={}){
 const dom=new JSDOM(fs.readFileSync(path.join(root,'venue.html'),'utf8'),{url:'https://scenelink.test/venue?venue='+ID,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 t.after(()=>w.close());w.AbortController=AbortController;w.console.log=()=>{};
 const actors={a:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',b:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},saved={a:new Set(),b:new Set()},writes=[];
 let signins=0;
 const select=account=>{
  const old=w.localStorage.getItem('sl_jwt_token');
  w.localStorage.setItem('sl_jwt_token','account-'+account);
  w.localStorage.setItem('sl_user_cache',JSON.stringify({user:{id:actors[account],email_verified:true}}));
  w.dispatchEvent(new w.StorageEvent('storage',{key:'sl_jwt_token',oldValue:old,newValue:'account-'+account,storageArea:w.localStorage}));
 };
 select('a');w.SLAuthUI={open(){signins++;}};
 w.fetch=async(url,opts={})=>{
  const account=(opts.headers?.Authorization||'').slice(-1);
  if(url==='/api/auth/me')return reply({user:{id:actors[account],email_verified:true}});
  if(url==='/api/auth/logout')return reply({ok:true});
  if(url==='/api/favorites')return reply({favorites:[...(saved[account]||[])].map(id=>({id}))});
  if(url==='/api/favorites/'+ID){
   if(!held){saved[account].add(ID);return reply({favorited:true});}
   return new Promise(resolve=>writes.push({account,finish(status=200){if(status===200)saved[account].add(ID);resolve(reply(status===200?{favorited:true}:{error:'Fictional interrupted save'},status));}}));
  }
  if(url.startsWith('/api/reviews'))return reply({reviews:[]});
  if(url==='/api/checkins')return reply({checkins:[]});
  if(url==='/api/venues/'+ID)return reply(venue());
  throw new Error('Unexpected fixture request');
 };
 for(const name of ['sl-api','sl-auth-core','sl-connected-api','sl-connected-actions','sl-venue-detail'])w.eval(fs.readFileSync(path.join(root,'js',name+'.js'),'utf8'));
 w.document.dispatchEvent(new w.Event('DOMContentLoaded'));await tick();
 return{w,select,saved,writes,get signins(){return signins;},$:selector=>w.document.querySelector(selector)};
}

for(const transition of ['account-switch','logout','storage-clear'])test('full venue Save clears the prior account confirmation on '+transition,async t=>{
 const h=await saveHarness(t),button=h.$('[data-save-venue]');button.click();await tick();
 assert.equal(button.textContent,'Saved to Want to Try');assert(h.saved.a.has(ID));
 h.w.dispatchEvent(new h.w.Event('sl-auth-changed'));h.w.document.dispatchEvent(new h.w.Event('sl-auth-ready'));
 assert.equal(button.textContent,'Saved to Want to Try','redundant same-account events preserve confirmed state');
 if(transition==='account-switch')h.select('b');
 else if(transition==='logout')await h.w.SLAuth.logout({reload:false});
 else{h.w.localStorage.clear();h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:null,storageArea:h.w.localStorage}));}
 await tick();assert.equal(button.textContent,'Want to Try');assert.equal(button.disabled,false);assert.equal(h.$('[data-venue-status]').textContent,'');assert.equal(h.saved.b.has(ID),false);assert.equal(h.signins,0);
});

for(const status of [200,503])test('an old-account Save '+status+' cannot disturb the next account pending save',async t=>{
 const h=await saveHarness(t,{held:true}),button=h.$('[data-save-venue]');button.click();await tick();assert.equal(h.writes.length,1);assert.equal(h.writes[0].account,'a');
 h.select('b');await tick();button.click();await tick();assert.equal(h.writes.length,2);assert.equal(h.writes[1].account,'b');
 h.writes[0].finish(status);await tick();assert.equal(h.w.SLAuth.token(),'account-b');assert.equal(button.disabled,true);assert.equal(button.textContent,'Want to Try');assert.equal(h.$('[data-venue-status]').textContent,'');assert.equal(h.signins,0);assert.equal(h.saved.b.has(ID),false);
 h.writes[1].finish();await tick();assert.equal(button.textContent,'Saved to Want to Try');assert.match(h.$('[data-venue-status]').textContent,/Venue saved/);assert(h.saved.b.has(ID));
});

test('an observed A to B to A account change still rejects the first Save completion',async t=>{
 const h=await saveHarness(t,{held:true}),button=h.$('[data-save-venue]');button.click();await tick();
 const original=h.w.SLAuth.accountSessionGeneration();h.select('b');h.select('a');await tick();assert(h.w.SLAuth.accountSessionGeneration()>original);
 h.writes[0].finish();await tick();assert.equal(h.w.SLAuth.token(),'account-a');assert.equal(button.textContent,'Want to Try');assert.equal(button.disabled,false);assert.equal(h.$('[data-venue-status]').textContent,'');assert.equal(h.signins,0);
});
