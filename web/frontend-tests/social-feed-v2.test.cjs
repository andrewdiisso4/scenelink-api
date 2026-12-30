'use strict';
// Social feed v2: optimistic likes, post menus, safe rich text, venue photo cards, relative time.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');const root=path.resolve(__dirname,'../frontend');
const tick=()=>new Promise(r=>setTimeout(r,30));
const ME='10000000-0000-4000-8000-000000000001',PEER='10000000-0000-4000-8000-000000000002',CID='20000000-0000-4000-8000-000000000001';
async function make(t,{token='session-a',handle}={}){
 const d=new JSDOM('<!doctype html><html><head></head><body><div id="socialLanding">Guest landing</div><div id="socialFeed"><button class="sf-tab active" data-tab="all" aria-pressed="true">All Activity</button><button class="sf-tab" data-tab="friends" aria-pressed="false">Friends &amp; You</button><div class="sf-create"><button class="sf-create-action" data-act="visit">Log a visit</button><div id="sfUserAvatar"></div><input id="sfCreateInput"><button id="sfPostBtn">Post</button></div><div id="sfFeedContent"></div><aside class="sf-sidebar"><div class="sf-sidebar-card"><div class="sf-sidebar-title">People</div><div id="sfSuggestions"></div></div><div id="sfTrending"></div><span id="sfStatCheckins"></span><span id="sfStatReviews"></span><span id="sfStatSaved"></span><span id="sfStatScene"></span></aside></div></body></html>',{url:'https://scenelink.test/social-feed',runScripts:'outside-only',pretendToBeVisual:true}),w=d.window;t.after(()=>w.close());if(token)w.localStorage.setItem('sl_jwt_token',token);w.AbortController=AbortController;
 const calls=[];w.fetch=async(url,opts={})=>{const call={url:String(url),token:opts.headers?.Authorization,method:opts.method,body:opts.body?JSON.parse(opts.body):null};calls.push(call);const reply=handle&&await handle(call);if(reply&&reply.networkFailure)throw Error('Simulated isolated connection loss');let data=reply;
 if(!data){if(call.url==='/api/posts'&&call.method==='POST')data={post:{id:call.body.client_id}};else if(call.url.includes('/users/me'))data={user:{id:ME,display_name:call.token==='Bearer session-b'?'NEW ACCOUNT':'OLD ACCOUNT'}};else if(call.url.includes('/posts/feed'))data={items:[{id:'post1',kind:'post',user_id:PEER,body:call.token==='Bearer session-b'?'NEW PRIVATE POST':'OLD PRIVATE POST',display_name:'Peer',created_at:'2026-11-08T00:00:00Z'}]};else if(call.url.includes('/conversations'))data={conversations:[{id:CID,participants:[{id:ME,display_name:'Me'},{id:PEER,display_name:'Named Peer'}],last_message:'PRIVATE PREVIEW',unread_count:1}]};else if(call.url.includes('/friends/pending'))data={incoming:[]};else if(call.url.includes('/suggestions'))data={suggestions:[]};else if(call.url.includes('/media/capability'))data={enabled:false};else data={};}
 return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
 };
 w.eval(fs.readFileSync(path.join(root,'js/sl-social-core.js'),'utf8'));w.eval(fs.readFileSync(path.join(root,'js/sl-social-feed-9a.js'),'utf8'));await tick();
 return{w,calls,$:id=>w.document.getElementById(id),change(next,type='sl-auth-changed'){if(next)w.localStorage.setItem('sl_jwt_token',next);else w.localStorage.removeItem('sl_jwt_token');w.dispatchEvent(type==='storage'?new w.StorageEvent('storage',{key:'sl_jwt_token'}):new w.Event(type));}};
}

const post=(id,extra={})=>({id,kind:'post',user_id:PEER,display_name:'Peer Person',username:'peer_person',body:'Body '+id,like_count:2,comment_count:0,liked_by_me:false,created_at:new Date(Date.now()-5*60000).toISOString(),...extra});
test('like is optimistic, reverts when the request fails and confirms the server count',async t=>{
 let mode='fail';const m=await make(t,{handle:c=>c.url.includes('/posts/feed')?{items:[post('p1')]}:c.url.includes('/like')?(mode==='fail'?{networkFailure:true}:{liked:true,like_count:7}):null});
 const like=m.w.document.querySelector('.sf-like');like.click();
 assert(like.classList.contains('is-on'));assert.equal(like.querySelector('.sf-like-count').textContent,'3');
 await tick();
 assert(!like.classList.contains('is-on'));assert.equal(like.querySelector('.sf-like-count').textContent,'2');
 mode='ok';like.click();await tick();assert(like.classList.contains('is-on'));assert.equal(like.querySelector('.sf-like-count').textContent,'7');
});
test('post menu offers delete only on own posts and moderation only on others',async t=>{
 const m=await make(t,{handle:c=>c.url.includes('/posts/feed')?{items:[post('mine',{user_id:ME}),post('theirs')]}:null});
 const [mine,theirs]=m.w.document.querySelectorAll('.sf-card');
 assert(mine.querySelector('.sf2-delete'));assert(!mine.querySelector('.sf-report,.sf-mute,.sf-block'));
 assert(!theirs.querySelector('.sf2-delete'));assert(theirs.querySelector('.sf-report'));assert(theirs.querySelector('.sf-mute'));assert.equal(theirs.querySelectorAll('.sf-block').length,1);
 assert(mine.querySelector('.sf2-copy')&&theirs.querySelector('.sf2-copy'));
});
test('delete asks first, removes the card and calls the API once',async t=>{
 const m=await make(t,{handle:c=>c.url.includes('/posts/feed')?{items:[post('mine',{user_id:ME})]}:c.method==='DELETE'?{success:true}:null});
 m.w.confirm=()=>true;m.w.document.querySelector('.sf2-delete').click();await tick();await new Promise(r=>setTimeout(r,250));
 assert.equal(m.calls.filter(c=>c.method==='DELETE'&&c.url.includes('/posts/mine')).length,1);
 assert(!m.w.document.querySelector('.sf-card[data-id="mine"]'));
});
test('mentions and links are linked safely and markup in a post is escaped',async t=>{
 const m=await make(t,{handle:c=>c.url.includes('/posts/feed')?{items:[post('p1',{body:'Hi @riley_test see https://scenelink.app/x <img src=x onerror=alert(1)>'})]}:null});
 const text=m.w.document.querySelector('.sf2-text');
 assert.equal(text.querySelector('a.sf2-mention').getAttribute('href'),'/profile?u=riley_test');
 assert(text.querySelector('a[href="https://scenelink.app/x"]'));
 assert(!text.querySelector('img'));assert.match(text.textContent,/<img src=x/);
});
test('venue photo card shows a real photo with its credit and links to the venue',async t=>{
 const m=await make(t,{handle:c=>c.url.includes('/posts/feed')?{items:[post('p1',{venue_id:CID,venue_name:'Photo Place',venue_neighborhood:'Back Bay',venue_photo:{url:'https://images.example.com/a.jpg',credit:{text:'Photo: Wikimedia Commons',href:'https://commons.wikimedia.org/x'}}}),post('p2',{venue_id:CID,venue_name:'No Photo Place'})]}:null});
 const [a,b]=m.w.document.querySelectorAll('.sf-card');
 assert.equal(a.querySelector('.sf2-venue-photo img').getAttribute('src'),'https://images.example.com/a.jpg');
 assert.match(a.querySelector('.sf2-credit').textContent,/Wikimedia Commons/);
 assert.equal(a.querySelector('.sf2-media-link').getAttribute('href'),'/explore?venue='+CID);
 assert(!b.querySelector('img'));assert(b.querySelector('.sf2-venue-row'));
});
test('relative timestamps read like an app and keep the full date on hover',async t=>{
 const m=await make(t,{handle:c=>c.url.includes('/posts/feed')?{items:[post('p1')]}:null});
 const time=m.w.document.querySelector('.sf2-meta time');assert.equal(time.textContent,'5m');assert(time.getAttribute('title').length>5);
});
