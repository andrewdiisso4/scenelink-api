'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom'),root=path.resolve(__dirname,'../frontend');
const tick=()=>new Promise(r=>setTimeout(r,15));
const L='11111111-1111-4111-8111-111111111111',M='22222222-2222-4222-8222-222222222222',N='33333333-3333-4333-8333-333333333333',U='44444444-4444-4444-8444-444444444444';
const V='55555555-5555-4555-8555-555555555555';
const reply=(data,status=200)=>({ok:status<400,status,json:async()=>data});
function fixture(options={}){
 const dom=new JSDOM('<!doctype html><body><main id="slConnectedLists"></main></body>',{url:'https://scenelink.test/my-lists'+(options.query||''),runScripts:'outside-only'}),w=dom.window,calls=[];
 if(options.token!==false)w.localStorage.setItem('sl_jwt_token','account-a');
 w.AbortController=AbortController;w.confirm=()=>true;w.HTMLElement.prototype.scrollIntoView=function(){};
 const state={lists:options.lists||[],favorites:options.favorites||[],invitations:options.invitations||[]};
 w.fetch=async(url,opts={})=>{
  const p=String(url).replace(/^\/api/,''),method=opts.method||'GET',body=opts.body&&JSON.parse(opts.body);calls.push({p,method,body});
  if(options.handle){const value=await options.handle(p,method,body,state,w);if(value!==undefined)return value.json?value:reply(value);}
  if(p==='/lists'&&method==='GET')return reply({lists:state.lists,has_more:options.more===true});
  if(p==='/favorites')return reply({favorites:state.favorites});
  if(p==='/lists/invitations')return reply({invitations:state.invitations});
  if(p==='/users/me')return reply({user:{id:U}});
  if(p==='/checkins')return reply({checkins:[]});
  if(p.startsWith('/friends?'))return reply({friends:[]});
  const item=state.lists.find(l=>p==='/lists/'+l.id);if(item)return reply({list:item});
  throw Error('Unexpected '+method+' '+p);
 };
 for(const file of ['sl-connected-api.js','sl-connected-lists.js'])w.eval(fs.readFileSync(path.join(root,'js',file),'utf8'));
 return {dom,w,d:w.document,state,calls};
}
function list(id,name,props={}){return {id,name,is_owner:true,is_public:false,can_add_venues:true,can_remove_venues:true,revision:1,venues:[],members:[],...props};}
function change(h,id,value,event='change'){const el=h.d.getElementById(id);el.value=value;el.dispatchEvent(new h.w.Event(event,{bubbles:true}));}
const names=h=>[...h.d.querySelectorAll('#slListIndex [data-list-action="open"]')].map(b=>b.textContent);
const click=(h,sel)=>{const el=h.d.querySelector(sel);assert(el,sel);el.click();};
const submit=(h,id)=>h.d.getElementById(id).dispatchEvent(new h.w.Event('submit',{bubbles:true,cancelable:true}));

test('collection search, access filters and sorting use loaded account records without writes',async t=>{
 const h=fixture({lists:[list(L,'Date Night',{description:'Dinner by the harbor',updated_at:'2026-10-01T12:00:00Z',venues:[{id:V,name:'Quiet Table'}]}),list(M,'Brunch Ideas',{updated_at:'2026-11-30T12:00:00Z',is_public:true}),list(N,'After Hours',{updated_at:'2026-11-15T12:00:00Z',is_owner:false,can_leave:true,members:[{id:U,status:'accepted'}],venues:[{id:L,name:'Music Hall'},{id:M,name:'Nightcap'}]})],favorites:[{id:V,name:'Saved Table'}]});t.after(()=>h.w.close());await tick();
 assert.deepEqual(names(h),['Brunch Ideas','After Hours','Date Night']);
 assert.equal(h.d.querySelector('[data-list-count="lists"]').textContent,'3');assert.equal(h.d.querySelector('[data-list-count="favorites"]').textContent,'1');
 change(h,'slCollectionSort','places');assert.deepEqual(names(h),['After Hours','Date Night','Brunch Ideas']);
 change(h,'slCollectionQuery','quiet','input');assert.deepEqual(names(h),['Date Night']);assert.match(h.d.getElementById('slCollectionResults').textContent,/1 of 3 collections match/);
 change(h,'slCollectionQuery','','input');change(h,'slCollectionAccess','shared');assert.deepEqual(names(h),['After Hours']);
 change(h,'slCollectionAccess','collaborative');assert.deepEqual(names(h),['After Hours']);
 change(h,'slCollectionAccess','public');assert.deepEqual(names(h),['Brunch Ideas']);
 change(h,'slCollectionAccess','private');assert.deepEqual(names(h),['After Hours','Date Night']);
 change(h,'slCollectionQuery','nothing-matches','input');assert.equal(names(h).length,0);assert.match(h.d.getElementById('slListIndex').textContent,/No matching collections/);
 click(h,'[data-list-action="clear-collection-filters"]');assert.equal(h.d.activeElement.id,'slCollectionQuery');assert.equal(names(h).length,3);
 click(h,'[data-list-action="layout-list"]');assert(h.d.getElementById('slListIndex').classList.contains('is-list'));assert.equal(h.d.querySelector('[data-list-action="layout-list"]').getAttribute('aria-pressed'),'true');
 click(h,'[data-list-action="layout-grid"]');assert(!h.d.getElementById('slListIndex').classList.contains('is-list'));assert(h.calls.every(c=>c.method==='GET'));
});

test('search preserves pagination and explains that results cover only loaded collections',async t=>{
 const h=fixture({lists:[list(L,'First collection')],more:true,handle:p=>p==='/lists?limit=100&offset=1'?{lists:[list(M,'More brunch')],has_more:false}:undefined});t.after(()=>h.w.close());await tick();
 change(h,'slCollectionQuery','brunch','input');assert.equal(names(h).length,0);assert.match(h.d.getElementById('slCollectionResults').textContent,/loaded collections.*Load more/);
 click(h,'[data-list-action="more-lists"]');await tick();assert.deepEqual(names(h),['More brunch']);assert.match(h.d.getElementById('slCollectionResults').textContent,/1 of 2 collections/);assert(!h.d.querySelector('[data-list-action="more-lists"]'));
});

test('templates fill a private draft and do not save, invite, or fabricate places until submission',async t=>{
 const h=fixture({handle:(p,m,b,state)=>{if(p==='/lists'&&m==='POST'){const created=list(b.client_id,b.name,{description:b.description});state.lists.push(created);return{list:created};}}});t.after(()=>h.w.close());await tick();
 assert.equal(h.d.querySelectorAll('[data-list-action="template"]').length,4);
 click(h,'[data-template="0"]');assert.equal(h.d.getElementById('slListName').value,'Date Night');assert(h.d.getElementById('slCreateListPanel').open);assert.equal(h.d.activeElement.id,'slListName');assert(h.calls.every(c=>c.method==='GET'));
 assert.match(h.d.getElementById('slCreateListStatus').textContent,/No venues or invitations/);
 change(h,'slListName','My unsaved choice','input');h.w.confirm=()=>false;click(h,'[data-template="1"]');assert.equal(h.d.getElementById('slListName').value,'My unsaved choice');
 h.w.confirm=()=>true;click(h,'[data-template="3"]');assert.equal(h.d.getElementById('slListName').value,'Group Night Out');
 submit(h,'slCreateList');await tick();await tick();const writes=h.calls.filter(c=>c.method!=='GET');assert.equal(writes.length,1);assert.equal(writes[0].p,'/lists');assert.equal(writes[0].body.is_public,false);assert.equal(writes[0].body.name,'Group Night Out');assert.equal(h.state.lists[0].venues.length,0);assert.match(h.d.getElementById('slListDetail').textContent,/Group Night Out/);assert.equal(h.d.getElementById('slListName').value,'');
});

test('collection controls and drafts clear on account changes and never appear for guests',async t=>{
 const h=fixture({lists:[list(L,'Private A')],handle:(p,m,b,s,w)=>p==='/lists'&&w.localStorage.getItem('sl_jwt_token')==='account-b'?{lists:[]}:undefined});t.after(()=>h.w.close());await tick();
 change(h,'slCollectionQuery','Private A','input');click(h,'[data-list-action="layout-list"]');click(h,'[data-template="0"]');
 h.w.localStorage.setItem('sl_jwt_token','account-b');h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:'sl_jwt_token'}));await tick();
 assert.equal(h.d.getElementById('slCollectionQuery').value,'');assert.equal(h.d.getElementById('slListName').value,'');assert(!h.d.body.textContent.includes('Private A'));assert.equal(h.d.querySelector('[data-list-count="lists"]').textContent,'0');
 h.w.localStorage.removeItem('sl_jwt_token');h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:'sl_jwt_token'}));await tick();
 assert(!h.d.getElementById('slCreateList'));assert(!h.d.getElementById('slCollectionSummary'));assert(!h.d.querySelector('[data-list-action="template"]'));assert.match(h.d.body.textContent,/Sign in to save venues/);
});

test('failed counts remain unknown and filtering does not turn a failed load into empty success',async t=>{
 const h=fixture({handle:p=>p==='/lists'||p==='/favorites'?reply({error:'Temporarily unavailable'},503):undefined});t.after(()=>h.w.close());await tick();
 assert.equal(h.d.querySelector('[data-list-count="lists"]').textContent,'—');assert.equal(h.d.querySelector('[data-list-count="favorites"]').textContent,'—');
 change(h,'slCollectionQuery','hello','input');assert.match(h.d.getElementById('slListIndex').textContent,/Temporarily unavailable/);assert(!h.d.getElementById('slListIndex').textContent.includes('No lists yet'));
});

test('collection covers use available safe venue images and escape text, with an honest image failure state',async t=>{
 const h=fixture({lists:[list(L,'<img src=x onerror=alert(1)>',{venues:[{id:V,name:'Available Room',venue_available:true,image_url:'https://venues.example.com/room.jpg'}]}),list(M,'No invented cover',{venues:[{id:L,name:'Withdrawn',venue_available:false,image_url:'https://venues.example.com/withdrawn.jpg'},{id:M,name:'Unsafe',image_url:'javascript:alert(1)'},{id:N,name:'Stock',image_url:'https://images.unsplash.com/stock.jpg'}]})]});t.after(()=>h.w.close());await tick();
 const images=h.d.querySelectorAll('#slListIndex img');assert.equal(images.length,1);assert.equal(images[0].getAttribute('src'),'https://venues.example.com/room.jpg');assert(!h.d.querySelector('[onerror]'));assert.match(h.d.getElementById('slListIndex').textContent,/<img src=x onerror=alert\(1\)>/);
 images[0].dispatchEvent(new h.w.Event('error'));assert.equal(h.d.querySelectorAll('#slListIndex img').length,0);assert.match(h.d.getElementById('slListIndex').textContent,/Venue photo unavailable/);
});

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};

test('search and view controls preserve initial loading until a confirmed list response arrives',async t=>{
 const pending=deferred(),h=fixture({handle:p=>p==='/lists'?pending.promise:undefined});t.after(()=>h.w.close());await tick();
 change(h,'slCollectionQuery','brunch','input');change(h,'slCollectionSort','name');change(h,'slCollectionAccess','private');click(h,'[data-list-action="layout-list"]');
 const index=h.d.getElementById('slListIndex');assert.equal(index.getAttribute('aria-busy'),'true');assert.match(index.textContent,/Loading lists/);assert.doesNotMatch(index.textContent,/No lists yet|No matching collections|Start your first/);assert.equal(h.d.querySelector('[data-list-count="lists"]').textContent,'—');assert.match(h.d.getElementById('slCollectionResults').textContent,/Loading/);assert.equal(h.calls.filter(c=>c.p==='/lists').length,1);
 pending.resolve({lists:[list(L,'Brunch Ideas'),list(M,'Date Night')],has_more:false});await tick();
 assert(!index.hasAttribute('aria-busy'));assert.deepEqual(names(h),['Brunch Ideas']);assert.equal(h.d.querySelector('[data-list-count="lists"]').textContent,'2');assert(index.classList.contains('is-list'));assert.equal(h.d.getElementById('slCollectionQuery').value,'brunch');
});

for(const kind of ['lists','invitations'])for(const outcome of ['success','error'])test(kind+' older pagination '+outcome+' cannot alter refreshed data or release newer request ownership',async t=>{
 const old=deferred(),fresh=deferred(),key=kind==='lists'?'lists':'invitations',base=kind==='lists'?'/lists':'/lists/invitations',action=kind==='lists'?'more-lists':'more-invites',target=kind==='lists'?'slListIndex':'slListInvitations';
 const entry=(id,name)=>kind==='lists'?list(id,name):{id,name,invitation_id:U,owner_name:'Friend'};
 let indexes=0,pages=0;
 const h=fixture({handle:p=>{
  if(p===base)return{[key]:[entry(++indexes===1?L:M,indexes===1?'Original first page':'Refreshed first page')],has_more:true};
  if(p===base+'?limit=100&offset=1')return ++pages===1?old.promise:fresh.promise;
 }});t.after(()=>h.w.close());await tick();
 click(h,'[data-list-action="'+action+'"]');await tick();assert.equal(pages,1);assert(h.d.querySelector('[data-list-action="'+action+'"]').disabled);
 click(h,'[data-list-action="refresh"]');await tick();assert.match(h.d.getElementById(target).textContent,/Refreshed first page/);assert.doesNotMatch(h.d.getElementById(target).textContent,/Original first page/);
 click(h,'[data-list-action="'+action+'"]');await tick();assert.equal(pages,2);const currentStatus=h.d.getElementById('slListsStatus').textContent;
 if(outcome==='success')old.resolve({[key]:[entry(N,'Stale old page')],has_more:false});else old.reject(Error('Stale page failed'));
 await tick();
 assert.match(h.d.getElementById(target).textContent,/Refreshed first page/);assert.doesNotMatch(h.d.getElementById(target).textContent,/Stale old page/);assert.equal(h.d.getElementById('slListsStatus').textContent,currentStatus);assert.equal(h.d.querySelector('[data-list-count="'+key+'"]').textContent,'1');
 const busyButton=h.d.querySelector('[data-list-action="'+action+'"]');assert(busyButton.disabled,'the old finally must not release the newer request');busyButton.click();await tick();assert.equal(pages,2);
 if(kind==='lists'){change(h,'slCollectionQuery','page','input');assert(h.d.querySelector('[data-list-action="'+action+'"]').disabled,'rerendered controls retain current request ownership');}
 fresh.resolve({[key]:[entry(V,'Current second page')],has_more:false});await tick();assert.match(h.d.getElementById(target).textContent,/Refreshed first page/);assert.match(h.d.getElementById(target).textContent,/Current second page/);assert.doesNotMatch(h.d.getElementById(target).textContent,/Stale old page/);assert.equal(h.d.querySelector('[data-list-count="'+key+'"]').textContent,'2');assert(!h.d.querySelector('[data-list-action="'+action+'"]'));
});

for(const kind of ['lists','invitations'])test(kind+' refresh invalidates pagination immediately while its first page is still pending',async t=>{
 const old=deferred(),refresh=deferred(),key=kind==='lists'?'lists':'invitations',base=kind==='lists'?'/lists':'/lists/invitations',action=kind==='lists'?'more-lists':'more-invites',target=kind==='lists'?'slListIndex':'slListInvitations';
 const entry=(id,name)=>kind==='lists'?list(id,name):{id,name,invitation_id:U,owner_name:'Friend'};let indexes=0,pages=0;
 const h=fixture({handle:p=>{if(p===base)return ++indexes===1?{[key]:[entry(L,'Initially loaded')],has_more:true}:refresh.promise;if(p===base+'?limit=100&offset=1'){pages++;return old.promise;}}});t.after(()=>h.w.close());await tick();
 click(h,'[data-list-action="'+action+'"]');await tick();click(h,'[data-list-action="refresh"]');await tick();
 assert.equal(h.d.getElementById(target).getAttribute('aria-busy'),'true');
 if(kind==='lists')change(h,'slCollectionQuery','loaded','input');
 const button=h.d.querySelector('[data-list-action="'+action+'"]');assert(button.disabled);button.click();assert.equal(pages,1);
 old.resolve({[key]:[entry(N,'Stale during refresh')],has_more:false});await tick();assert.doesNotMatch(h.d.getElementById(target).textContent,/Stale during refresh/);assert.equal(h.d.getElementById('slListsStatus').textContent,'');assert.equal(h.d.getElementById(target).getAttribute('aria-busy'),'true');
 refresh.resolve({[key]:[entry(M,'Freshly loaded')],has_more:false});await tick();assert.match(h.d.getElementById(target).textContent,/Freshly loaded/);assert.doesNotMatch(h.d.getElementById(target).textContent,/Initially loaded|Stale during refresh/);assert(!h.d.getElementById(target).hasAttribute('aria-busy'));assert.equal(pages,1);
});
