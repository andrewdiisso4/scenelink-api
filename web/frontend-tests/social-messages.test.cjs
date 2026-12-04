'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const{JSDOM}=require('jsdom'),root=path.resolve(__dirname,'../frontend');
const ME='10000000-0000-4000-8000-000000000001',PEER='10000000-0000-4000-8000-000000000002',CID='20000000-0000-4000-8000-000000000001',OTHER='20000000-0000-4000-8000-000000000002';
const user={id:ME,display_name:'You',username:'me'},peer={id:PEER,display_name:'Peer',username:'peer'};
const msg=(id,n,body='Message '+n,sender=PEER)=>({id,conversation_id:CID,sender_id:sender,body,revision:1,change_seq:String(n),created_at:'2026-10-30T20:00:'+String(n).padStart(2,'0')+'.000Z',cursor_at:'2026-10-30T20:00:'+String(n).padStart(2,'0')+'.000000Z',username:sender===ME?'me':'peer'});
const MID='30000000-0000-4000-8000-000000000001',MID2='30000000-0000-4000-8000-000000000002';
const reply=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const tick=()=>new Promise(r=>setTimeout(r,20));
async function setup(handler,opts={}){
 const d=new JSDOM('<!doctype html><html><body><main id="slMessagesWorkspace"></main></body></html>',{url:'https://scenelink.test/messages'+(opts.query||''),runScripts:'outside-only',pretendToBeVisual:true}),w=d.window,calls=[],poll=[],intervals=new Map();let intervalId=0;
 w.AbortController=AbortController;w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=function(){};
 w.setInterval=fn=>{const id=++intervalId;poll.push(fn);intervals.set(id,fn);return id;};w.clearInterval=id=>intervals.delete(id);
 if(opts.token!==false)w.localStorage.setItem('sl_jwt_token','test-session');
 w.fetch=async(url,options={})=>{const call={url,method:options.method||'GET',body:options.body?JSON.parse(options.body):undefined};calls.push(call);const custom=await handler?.(call,w);if(custom!==undefined)return custom;
  if(url==='/api/users/me')return reply({user});
  if(url.startsWith('/api/conversations?'))return reply({conversations:[{id:CID,participants:[peer],last_message:'First',last_message_at:'2026-10-30',unread_count:0}],has_more:false,offset:0});
  if(url.includes('/messages?'))return reply({messages:[msg(MID,1)],participants:[user,peer],conversation:{id:CID,is_group:false},can_send:true,sync_seq:'1',has_more:false,next_cursor:null,read_receipts:[]});
  if(url.includes('/changes?'))return reply({messages:[],next_seq:'1',has_more:false,read_receipts:[],can_send:true});
  if(url.endsWith('/read'))return reply({ok:true,through_id:call.body.through_id});
  throw new Error('Unexpected request '+call.method+' '+url);
 };
 for(const name of ['sl-connected-api','sl-social-messages'])w.eval(fs.readFileSync(path.join(root,'js/'+name+'.js'),'utf8'));
 await tick();return{d,w,calls,poll,intervals,close:()=>w.close()};
}
const q=(ctx,s)=>ctx.w.document.querySelector(s);
async function open(ctx,id=CID){q(ctx,'[data-open-conversation="'+id+'"]').click();await tick();}
function compose(ctx,text){q(ctx,'[data-compose]').value=text;q(ctx,'[data-compose]').dispatchEvent(new ctx.w.Event('input',{bubbles:true}));q(ctx,'[data-compose-form]').dispatchEvent(new ctx.w.Event('submit',{bubbles:true,cancelable:true}));}

test('guest has an in-page login and exit without loading private conversations',async()=>{const c=await setup(null,{token:false});assert.match(q(c,'main').textContent,/Sign in/);assert(q(c,'a[href="/"]'));assert.equal(c.calls.length,0);assert(!q(c,'[data-compose]'));c.close();});
test('message text is escaped, real messages only, no fictional presence or delivery',async()=>{const bad='<img src=x onerror=alert(1)>';const c=await setup(call=>call.url.includes('/messages?')?reply({messages:[msg(MID,1,bad)],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false}):undefined);await open(c);assert(q(c,'[data-message-list]').textContent.includes(bad));assert(!q(c,'[data-message-list] img'));assert(!q(c,'[data-message-list]').textContent.includes('Delivered'));assert.match(q(c,'.slm-capabilities').textContent,/not available/);c.close();});
test('uncertain send retries the same id and original body, with only one confirmed bubble',async()=>{let sends=0,first;const c=await setup(call=>{if(call.method==='POST'&&call.url.endsWith('/messages')){sends++;if(sends===1){first=call.body;throw new TypeError('Connection lost');}assert.deepEqual(call.body,first);return reply({message:{...msg(call.body.client_id,2,call.body.body,ME),revision:1},replayed:true});}});await open(c);compose(c,'Retry me');await tick();assert(q(c,'[data-outbox-id]'));assert.match(q(c,'[data-outbox]').textContent,/may already be saved/);assert.equal(q(c,'[data-message-list]').textContent.includes('Retry me'),false);q(c,'[data-retry-message]').click();q(c,'[data-retry-message]')?.click();await tick();assert.equal(sends,2);assert.equal(c.w.document.querySelectorAll('[data-message-id="'+first.client_id+'"]').length,1);assert(!q(c,'[data-outbox-id]'));assert.match(q(c,'[data-message-list]').textContent,/Sent/);c.close();});
test('privacy-disabled composer is server-driven; history remains readable',async()=>{const c=await setup(call=>call.url.includes('/messages?')?reply({messages:[msg(MID,1)],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false,can_send:false}):undefined);await open(c);assert.equal(q(c,'[data-compose]').disabled,true);assert.equal(q(c,'[data-send]').disabled,true);assert.match(q(c,'[data-thread-status]').textContent,/not currently accepting/);assert(q(c,'[data-message-id]'));c.close();});
test('edit and delete use server revision, confirmation, and deleted tombstone',async()=>{let server=msg(MID,1,'Original',ME);const c=await setup(call=>{if(call.url.includes('/messages?'))return reply({messages:[server],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false});if(call.method==='PATCH'){assert.equal(call.body.revision,1);server={...server,body:call.body.body,revision:2,edited_at:'2026-10-30'};return reply({message:server});}if(call.method==='DELETE'){assert.equal(call.body.revision,2);server={...server,body:null,revision:3,deleted_at:'2026-10-30'};return reply({message:server});}});await open(c);q(c,'[data-edit]').click();q(c,'[data-edit-body]').value='Updated';q(c,'[data-edit-body]').dispatchEvent(new c.w.Event('input',{bubbles:true}));q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.match(q(c,'[data-message-list]').textContent,/Updated/);assert.match(q(c,'[data-message-list]').textContent,/Edited/);q(c,'[data-delete]').click();q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.match(q(c,'[data-message-list]').textContent,/Message deleted/);assert(!q(c,'[data-edit]'));assert(!q(c,'[data-delete]'));c.close();});
test('edit conflict preserves user text and offers latest server version without claiming save',async()=>{const c=await setup(call=>{if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1,'Original',ME)],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false});if(call.method==='PATCH')return reply({error:'Changed elsewhere',code:'STALE_MESSAGE'},409);if(call.url.includes('/changes?'))return reply({messages:[{...msg(MID,1,'Other edit',ME),revision:2}],next_seq:'2',has_more:false,read_receipts:[]});});await open(c);q(c,'[data-edit]').click();q(c,'[data-edit-body]').value='My draft';q(c,'[data-edit-body]').dispatchEvent(new c.w.Event('input',{bubbles:true}));q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.equal(q(c,'[data-edit-body]').value,'My draft');assert.match(q(c,'[data-message-editor]').textContent,/Current server message: Other edit/);assert.match(q(c,'[data-message-list]').textContent,/Other edit/);c.close();});
test('older pagination preserves change cursor; changes merge edit and deletion without duplicates',async()=>{let older=false;const c=await setup(call=>{if(call.url.includes('/messages?')){if(call.url.includes('cursor=')){older=true;return reply({messages:[msg(MID,1,'Older')],participants:[user,peer],conversation:{id:CID},sync_seq:'99',has_more:false,next_cursor:null});}return reply({messages:[msg(MID2,2,'Recent')],participants:[user,peer],conversation:{id:CID},sync_seq:'2',has_more:true,next_cursor:'older-cursor'});}if(call.url.includes('/changes?')){assert(call.url.includes('after_seq=2'));return reply({messages:[{...msg(MID2,2,null),revision:2,deleted_at:'2026-10-30'}],next_seq:'3',has_more:false,read_receipts:[]});}});await open(c);q(c,'[data-older]').click();await tick();assert(older);assert.equal(c.w.document.querySelectorAll('[data-message-id]').length,2);c.w.dispatchEvent(new c.w.Event('online'));await tick();assert.equal(c.w.document.querySelectorAll('[data-message-id]').length,2);assert.match(q(c,'[data-message-list]').textContent,/Message deleted/);assert(q(c,'[data-older]').hidden);c.close();});
test('read acknowledgement accepts actual higher server watermark; no fake own peer receipt',async()=>{const c=await setup(call=>{if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1)],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false,read_receipts:[{user_id:ME,last_read_message_id:MID},{user_id:PEER,last_read_message_id:MID}]});if(call.url.endsWith('/read'))return reply({ok:true,through_id:MID2});});await open(c);assert(c.calls.some(x=>x.url.endsWith('/read')));assert(!q(c,'[data-thread-status]').textContent.includes('not confirmed'));assert.equal(c.w.document.querySelectorAll('.slm-read-receipt').length,1);assert.match(q(c,'.slm-read-receipt').textContent,/Peer read through/);c.close();});
test('stale earlier thread response does not overwrite newer selection',async()=>{let resolveA;const c=await setup(call=>{if(call.url.startsWith('/api/conversations?'))return reply({conversations:[{id:CID,participants:[peer]},{id:OTHER,participants:[{...peer,display_name:'Other peer'}]}],has_more:false});if(call.url.includes('/'+CID+'/messages?'))return new Promise(r=>resolveA=r);if(call.url.includes('/'+OTHER+'/messages?'))return reply({messages:[],participants:[user,{...peer,display_name:'Other peer'}],conversation:{id:OTHER},sync_seq:'0',has_more:false});});q(c,'[data-open-conversation="'+CID+'"]').click();await tick();q(c,'[data-open-conversation="'+OTHER+'"]').click();await tick();resolveA(reply({messages:[msg(MID,1,'Should not appear')],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false}));await tick();assert.match(q(c,'[data-thread]').textContent,/Other peer/);assert(!q(c,'[data-thread]').textContent.includes('Should not appear'));c.close();});
test('search consumes results and suppresses stale query responses',async()=>{let resolveOld;const c=await setup(call=>{if(call.url.includes('/users/search')){if(call.url.includes('q=old'))return new Promise(r=>resolveOld=r);return reply({results:[peer],has_more:false});}});q(c,'[data-new-message]').click();q(c,'#slMessageSearch').value='old';q(c,'[data-search-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();q(c,'#slMessageSearch').value='peer';q(c,'[data-search-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();resolveOld(reply({results:[{...peer,display_name:'Old wrong match'}]}));await tick();assert.match(q(c,'[data-search-results]').textContent,/Peer/);assert(!q(c,'[data-search-results]').textContent.includes('Old wrong match'));c.close();});
test('new-message people search requires explicit server messaging permission',async()=>{
 const allowed='10000000-0000-4000-8000-000000000003',unknown='10000000-0000-4000-8000-000000000004';
 const c=await setup(call=>call.url.includes('/users/search')?reply({results:[{...peer,can_message:false},{...peer,id:allowed,can_message:true},{...peer,id:unknown}]}):undefined);
 try{q(c,'[data-new-message]').click();q(c,'#slMessageSearch').value='peer';q(c,'[data-search-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  assert.deepEqual([...c.w.document.querySelectorAll('[data-message-user]')].map(b=>b.dataset.messageUser),[allowed]);
  assert.equal(c.w.document.querySelectorAll('[data-search-results] a').length,3,'Profiles remain available without implying messaging permission');
  assert.match(q(c,'[data-search-results]').textContent,/Messaging unavailable/);
 }finally{c.close();}
});
test('logout clears private messages and in-memory drafts, late send cannot repaint',async()=>{let resolveSend;const c=await setup(call=>{if(call.method==='POST'&&call.url.endsWith('/messages'))return new Promise(r=>resolveSend=()=>r(reply({message:msg(call.body.client_id,2,call.body.body,ME)})));});await open(c);compose(c,'Private text');await tick();c.w.localStorage.removeItem('sl_jwt_token');c.w.dispatchEvent(new c.w.Event('sl-auth-change'));resolveSend();await tick();assert.match(q(c,'main').textContent,/Sign in/);assert(!q(c,'main').textContent.includes('Private text'));assert(!q(c,'[data-message-id]'));c.close();});
test('hidden tab does not mark messages read or poll their contents',async()=>{let hidden=true;const c=await setup(null);Object.defineProperty(c.w.document,'hidden',{configurable:true,get:()=>hidden});await open(c);assert.equal(c.calls.filter(x=>x.url.endsWith('/read')).length,0);const before=c.calls.length;c.poll.forEach(fn=>fn());await tick();assert.equal(c.calls.length,before);hidden=false;c.w.document.dispatchEvent(new c.w.Event('visibilitychange'));await tick();assert(c.calls.some(x=>x.url.endsWith('/read')));c.close();});
test('authoritative inbox refresh evicts blocked previews while preserving the loaded page span',async()=>{let blocked=false;const extra=Array.from({length:30},(_,i)=>({id:'extra-'+i,participants:[peer],last_message:'Extra '+i}));const c=await setup(call=>{if(call.url.startsWith('/api/conversations?')){const u=new URL(call.url,'https://test'),limit=Number(u.searchParams.get('limit')),offset=Number(u.searchParams.get('offset')),all=[...(blocked?[]:[{id:CID,participants:[peer],last_message:'Private preview'}]),...extra];return reply({conversations:all.slice(offset,offset+limit),has_more:offset+limit<all.length,offset});}if(blocked&&call.url.includes('/changes?'))return reply({error:'Conversation unavailable'},404);});await open(c);q(c,'[data-more-conversations]').click();await tick();assert.equal(c.w.document.querySelectorAll('[data-open-conversation]').length,31);blocked=true;c.w.dispatchEvent(new c.w.Event('online'));await tick();assert(!q(c,'[data-open-conversation="'+CID+'"]'));assert.equal(c.w.document.querySelectorAll('[data-open-conversation]').length,30);assert(!q(c,'[data-conversations]').textContent.includes('Private preview'));assert(!q(c,'[data-message-id]'));assert.equal(q(c,'[data-compose]').disabled,true);c.close();});

test('deleted direct peer clears cached author, profile link, receipts and editor on the next poll',async()=>{
 let deleted=false;
 const c=await setup(call=>{
  if(deleted&&call.url.startsWith('/api/conversations?'))return reply({conversations:[],has_more:false});
  if(deleted&&(call.url.includes('/changes?')||call.url.includes('/messages?')))return reply({error:'Conversation unavailable'},404);
  if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1,'Departed private message'),msg(MID2,2,'Stored survivor message',ME)],participants:[user,peer],conversation:{id:CID},sync_seq:'2',has_more:false,read_receipts:[{user_id:PEER,last_read_message_id:MID2}]});
 });
 try{await open(c);assert(q(c,'[data-thread] a[href="/profile?u='+PEER+'"]'));q(c,'[data-edit]').click();assert(q(c,'[data-edit-form]'));
  deleted=true;c.w.dispatchEvent(new c.w.Event('online'));await tick();
  assert(!q(c,'[data-message-id]'));assert(!q(c,'[data-thread]').textContent.includes('Peer'));
  assert(!q(c,'[data-thread] a[href="/profile?u='+PEER+'"]'));assert(!q(c,'[data-edit-form]'));assert(!q(c,'.slm-read-receipt'));
  assert.equal(q(c,'[data-compose]').disabled,true);assert.equal(q(c,'[data-send]').disabled,true);
  assert.match(q(c,'[data-thread-status]').textContent,/unavailable/);assert(!q(c,'[data-open-conversation="'+CID+'"]'));
 }finally{c.close();}
});

test('an older history response cannot resurrect a direct thread after its peer becomes unavailable',async()=>{
 let resolveOlder;
 const c=await setup(call=>{
  if(call.url.includes('cursor='))return new Promise(resolve=>{resolveOlder=resolve;});
  if(call.url.includes('/messages?'))return reply({messages:[msg(MID2,2)],participants:[user,peer],conversation:{id:CID},sync_seq:'2',has_more:true,next_cursor:'older'});
  if(call.url.includes('/changes?'))return reply({error:'Conversation unavailable'},404);
 });
 try{await open(c);q(c,'[data-older]').click();await tick();assert(resolveOlder);
  c.w.dispatchEvent(new c.w.Event('online'));await tick();assert(!q(c,'[data-message-id]'));
  resolveOlder(reply({messages:[msg(MID,1,'Late deleted-author history')],participants:[user,peer],conversation:{id:CID},sync_seq:'2',has_more:false}));await tick();
  assert(!q(c,'[data-message-id]'));assert(!q(c,'[data-thread]').textContent.includes('Late deleted-author history'));assert.equal(q(c,'[data-compose]').disabled,true);
 }finally{c.close();}
});

test('a group membership snapshot evicts deleted-author cache without closing the surviving conversation',async()=>{
 const survivor={id:'10000000-0000-4000-8000-000000000003',username:'survivor',display_name:'Fictional survivor'};let resolveOlder,departed=false;
 const c=await setup(call=>{
  if(call.url.startsWith('/api/conversations?'))return reply({conversations:[{id:CID,is_group:true,participants:departed?[survivor]:[peer,survivor],last_message:departed?'Keep survivor group message':'Departed group preview'}],has_more:false});
  if(call.url.includes('cursor='))return new Promise(resolve=>{resolveOlder=resolve;});
  if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1,'Departed group message'),{...msg(MID2,2,'Keep survivor group message',survivor.id),display_name:survivor.display_name}],participants:[user,peer,survivor],conversation:{id:CID,is_group:true},sync_seq:'2',has_more:true,next_cursor:'older'});
  if(call.url.includes('/changes?')){departed=true;return reply({messages:[],participants:[user,survivor],next_seq:'2',can_send:true,has_more:false,read_receipts:[]});}
 });
 try{await open(c);q(c,'[data-older]').click();await tick();assert(resolveOlder);
  c.w.dispatchEvent(new c.w.Event('online'));await tick();
  assert(!q(c,'[data-message-id="'+MID+'"]'));assert(q(c,'[data-message-id="'+MID2+'"]'));
  assert(!q(c,'[data-thread]').textContent.includes('Departed group message'));assert(!q(c,'[data-thread]').textContent.includes('Peer'));
  assert(!q(c,'[data-conversations]').textContent.includes('Peer'));assert(!q(c,'[data-conversations]').textContent.includes('Departed group preview'));
  assert.match(q(c,'[data-thread]').textContent,/Existing group conversation/);assert.equal(q(c,'[data-compose]').disabled,false);
  resolveOlder(reply({messages:[msg(MID,1,'Late departed group message')],participants:[user,peer,survivor],conversation:{id:CID,is_group:true},sync_seq:'2',has_more:false}));await tick();
  assert(!q(c,'[data-message-id="'+MID+'"]'));assert(q(c,'[data-message-id="'+MID2+'"]'));assert(!q(c,'[data-thread]').textContent.includes('Peer'));
 }finally{c.close();}
});

test('a successful send arriving after unavailable cannot repaint cleared history or claim confirmation',async()=>{
 let resolveSend;
 const c=await setup(call=>{
  if(call.method==='POST'&&call.url.endsWith('/messages'))return new Promise(resolve=>{resolveSend=()=>resolve(reply({message:msg(call.body.client_id,2,call.body.body,ME)}));});
  if(call.url.includes('/changes?'))return reply({error:'Conversation unavailable'},404);
 });
 try{await open(c);compose(c,'Survivor unconfirmed message');await tick();assert(resolveSend);
  c.w.dispatchEvent(new c.w.Event('online'));await tick();resolveSend();await tick();
  assert(!q(c,'[data-message-id]'));assert.equal(q(c,'[data-compose]').disabled,true);
  assert.match(q(c,'[data-thread-status]').textContent,/unavailable/);assert(!q(c,'[data-outbox]').textContent.includes('Saving to server'));
  assert(q(c,'[data-retry-message]').disabled);
 }finally{c.close();}
});

for(const code of ['MESSAGE_UNAVAILABLE',undefined])test('a delayed '+(code?'missing-message':'legacy')+' read acknowledgement keeps the surviving group open and polling',async()=>{
 const survivor={id:'10000000-0000-4000-8000-000000000003',username:'survivor',display_name:'Fictional survivor'};let resolveRead,departed=false;
 const c=await setup(call=>{
  if(call.url.startsWith('/api/conversations?'))return reply({conversations:[{id:CID,is_group:true,participants:departed?[survivor]:[peer,survivor]}],has_more:false});
  if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1,'Keep the survivor message',ME),msg(MID2,2,'Departed last message')],participants:[user,peer,survivor],conversation:{id:CID,is_group:true},sync_seq:'2',has_more:false});
  if(call.url.endsWith('/read')&&call.body.through_id===MID2)return new Promise(resolve=>{resolveRead=resolve;});
  if(call.url.includes('/changes?'))return reply({messages:[],participants:[user,survivor],next_seq:'2',can_send:true,has_more:false,read_receipts:[]});
 });
 try{await open(c);assert(resolveRead);departed=true;
  resolveRead(reply({error:'Message unavailable',code},404));await tick();
  assert.equal(q(c,'[data-compose]').disabled,false);assert(q(c,'[data-open-conversation="'+CID+'"]'));
  const before=c.calls.filter(call=>call.url.includes('/changes?')).length;c.poll.forEach(fn=>fn());await tick();
  assert(c.calls.filter(call=>call.url.includes('/changes?')).length>before,'A missing read target must not stop group polling');
  assert(q(c,'[data-message-id="'+MID+'"]'));assert(!q(c,'[data-message-id="'+MID2+'"]'));
  assert(!q(c,'[data-thread]').textContent.includes('Peer'));assert.match(q(c,'[data-thread]').textContent,/Existing group conversation/);
 }finally{c.close();}
});

for(const method of ['PATCH','DELETE'])test('a missing '+method+' message target does not close its valid group',async()=>{
 const c=await setup(call=>{
  if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1,'My original message',ME)],participants:[user,peer],conversation:{id:CID,is_group:true},sync_seq:'1',has_more:false});
  if(call.method===method)return reply({error:'Message unavailable',code:'MESSAGE_UNAVAILABLE'},404);
 });
 try{await open(c);q(c,method==='PATCH'?'[data-edit]':'[data-delete]').click();
  if(method==='PATCH'){q(c,'[data-edit-body]').value='Keep my unsaved edit';q(c,'[data-edit-body]').dispatchEvent(new c.w.Event('input',{bubbles:true}));}
  q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  assert.equal(q(c,'[data-compose]').disabled,false);assert(q(c,'[data-message-id="'+MID+'"]'));
  assert.match(q(c,'[data-message-editor]').textContent,/Message unavailable/);assert.match(q(c,'[data-thread]').textContent,/Existing group conversation/);
  if(method==='PATCH')assert.equal(q(c,'[data-edit-body]').value,'Keep my unsaved edit');
  assert(!q(c,'[data-message-list]').textContent.includes('Message deleted'));
 }finally{c.close();}
});

test('a conversation-level read failure still clears a deleted direct peer immediately',async()=>{
 let resolveRead;
 const c=await setup(call=>call.url.endsWith('/read')?new Promise(resolve=>{resolveRead=resolve;}):undefined);
 try{await open(c);assert(resolveRead);resolveRead(reply({error:'Conversation unavailable',code:'CONVERSATION_UNAVAILABLE'},404));await tick();
  assert.equal(q(c,'[data-compose]').disabled,true);assert(!q(c,'[data-message-id]'));assert(!q(c,'[data-thread]').textContent.includes('Peer'));
  assert.match(q(c,'[data-thread-status]').textContent,/unavailable/);
 }finally{c.close();}
});

test('a legacy read404 clears a direct thread only after conversation access is revalidated',async()=>{
 let resolveRead;
 const c=await setup(call=>{
  if(call.url.endsWith('/read'))return new Promise(resolve=>{resolveRead=resolve;});
  if(call.url.includes('/changes?'))return reply({error:'Conversation unavailable'},404);
 });
 try{await open(c);assert(resolveRead);resolveRead(reply({error:'Unavailable'},404));await tick();
  assert(c.calls.some(call=>call.url.includes('/changes?')),'An unclassified404 must be checked at the conversation boundary');
  assert.equal(q(c,'[data-compose]').disabled,true);assert(!q(c,'[data-message-id]'));assert(!q(c,'[data-thread]').textContent.includes('Peer'));
  assert.match(q(c,'[data-thread-status]').textContent,/unavailable/);
 }finally{c.close();}
});

test('legacy changes without participants cannot loop on the same missing read target',async()=>{
 let resolveRead,changes=0,publishNext=false;
 const reads=[],nextId='30000000-0000-4000-8000-000000000003';
 const c=await setup(call=>{
  if(call.url.includes('/messages?'))return reply({messages:[msg(MID,1,'Previously displayed group message')],participants:[user,peer],conversation:{id:CID,is_group:true},sync_seq:'1',has_more:false});
  if(call.url.endsWith('/read')){
   reads.push(call.body.through_id);
   if(reads.length===1)return new Promise(resolve=>{resolveRead=resolve;});
   if(call.body.through_id===nextId)return reply({ok:true,through_id:nextId});
   // Bound the regression fixture itself if a broken client repeats immediately.
   return reply({error:'Missing legacy read target'},reads.length<4?404:503);
  }
  if(call.url.includes('/changes?')){changes++;return reply({messages:publishNext?[msg(nextId,2,'New survivor message',ME)]:[],next_seq:publishNext?'2':'1',can_send:true,has_more:false,read_receipts:[]});}
 });
 try{await open(c);assert(resolveRead);resolveRead(reply({error:'Message unavailable'},404));await tick();
  assert.deepEqual(reads,[MID],'A missing target is not immediately retried after a legacy sync');assert.equal(changes,1);
  assert.equal(q(c,'[data-compose]').disabled,false);
  c.poll.forEach(fn=>fn());await tick();assert.equal(changes,2);assert.deepEqual(reads,[MID],'A scheduled poll must not acknowledge the same failed target');
  publishNext=true;c.poll.forEach(fn=>fn());await tick();assert.deepEqual(reads,[MID,nextId]);
  assert(q(c,'[data-message-id="'+nextId+'"]'));assert.equal(q(c,'[data-compose]').disabled,false);
 }finally{c.close();}
});

test('profile link checks the named recipient and requires an explicit open before any conversation write',async()=>{
 const c=await setup(call=>{
  if(call.url==='/api/users/'+PEER)return reply({user:peer,can_message:true});
  if(call.url==='/api/conversations'&&call.method==='POST'){assert.equal(call.body.user_id,PEER);return reply({conversation:{id:CID}});}
 },{query:'?to='+PEER});
 try{
  assert.equal(q(c,'.slm-layout').dataset.view,'review');
  const confirm=q(c,'[data-confirm-recipient]');assert(confirm);
  assert.equal(c.calls.filter(x=>x.method==='POST').length,0);
  confirm.click();await tick();
  assert.equal(q(c,'.slm-layout').dataset.view,'thread');
  assert.equal(c.calls.filter(x=>x.url==='/api/conversations'&&x.method==='POST').length,1);
  assert.equal(new URL(c.w.location.href).searchParams.get('conversation'),CID);
  assert.equal(new URL(c.w.location.href).searchParams.has('to'),false);
  assert.equal(q(c,'[data-compose]').disabled,false);
 }finally{c.close();}
});
test('profile link does not offer messaging or create a thread without confirmed permission',async()=>{
 const c=await setup(call=>call.url==='/api/users/'+PEER?reply({user:{...peer,display_name:'Unconfirmed member'}}):undefined,{query:'?to='+PEER});
 try{
  assert.equal(q(c,'.slm-layout').dataset.view,'review');
  assert(!q(c,'[data-confirm-recipient]'));
  assert.doesNotMatch(q(c,'[data-thread]').textContent,/Unconfirmed member/);
  assert.equal(c.calls.filter(x=>x.method==='POST').length,0);
  q(c,'[data-cancel-recipient]').click();assert.equal(q(c,'.slm-layout').dataset.view,'inbox');
  assert.equal(c.w.location.search,'');
 }finally{c.close();}
});
test('recipient response cannot navigate away from the inbox once review has been dismissed',async()=>{
 let finish;
 const c=await setup(call=>call.url==='/api/users/'+PEER?new Promise(r=>finish=r):undefined,{query:'?to='+PEER});
 try{
  q(c,'[data-cancel-recipient]').click();finish(reply({user:peer,can_message:true}));await tick();
  assert.equal(q(c,'.slm-layout').dataset.view,'inbox');
  assert(!q(c,'[data-confirm-recipient]'));assert.equal(c.calls.filter(x=>x.method==='POST').length,0);
 }finally{c.close();}
});
test('compose deep link opens people search without messaging and inbox return preserves the draft',async()=>{
 const c=await setup(null,{query:'?compose=1'});
 try{
  assert(!q(c,'[data-search-form]').hidden);
  assert.equal(q(c,'[data-new-message]').getAttribute('aria-expanded'),'true');
  assert.equal(c.calls.filter(x=>x.method==='POST').length,0);
  await open(c);
  q(c,'[data-compose]').value='Unsent in this tab';
  q(c,'[data-close-thread]').click();
  assert.equal(q(c,'.slm-layout').dataset.view,'inbox');
  assert.equal(c.w.document.activeElement,q(c,'[data-open-conversation]'));
  await open(c);
  assert.equal(q(c,'[data-compose]').value,'Unsent in this tab');
 }finally{c.close();}
});


for(const acknowledgement of [{},{success:true,blocked_id:ME},{success:false,blocked_id:PEER}])test('block requires exact confirmed peer acknowledgement '+JSON.stringify(acknowledgement),async()=>{
 const c=await setup(call=>call.method==='POST'&&call.url.endsWith('/block')?reply(acknowledgement):undefined);
 try{await open(c);q(c,'[data-block-person]').click();assert.equal(c.w.document.activeElement,q(c,'[data-confirm-block]'));
  q(c,'[data-confirm-block]').click();await tick();
  assert.equal(new URL(c.w.location).searchParams.get('conversation'),CID);assert(q(c,'[data-message-id="'+MID+'"]'));
  assert.match(q(c,'[data-thread-tools]').textContent,/Blocking was not confirmed/);assert(!q(c,'[data-confirm-block]').disabled);assert(!q(c,'[data-cancel-block]').disabled);
  assert.doesNotMatch(q(c,'[data-inbox-status]').textContent,/Account blocked/);
  q(c,'[data-cancel-block]').click();assert.equal(c.w.document.activeElement,q(c,'[data-block-person]'));
 }finally{c.close();}
});

test('late confirmed block invalidates old inbox/history while preserving a newer unrelated conversation and draft',async()=>{
 const third={id:'10000000-0000-4000-8000-000000000003',display_name:'Other friend',username:'other_friend'};
 let holdInbox=false,blocked=false,finishInbox,finishOlder,finishBlock;
 const all=[{id:CID,participants:[peer],last_message:'Blocked private preview'},{id:OTHER,participants:[third],last_message:'Unrelated preview'}];
 const c=await setup(call=>{
  if(call.url.startsWith('/api/conversations?')){if(holdInbox)return new Promise(resolve=>finishInbox=resolve);return reply({conversations:blocked?all.slice(1):all,has_more:false});}
  if(call.url.includes('/'+CID+'/messages?')){if(blocked)return reply({error:'Conversation unavailable',code:'CONVERSATION_UNAVAILABLE'},404);if(call.url.includes('cursor='))return new Promise(resolve=>finishOlder=resolve);return reply({messages:[msg(MID,1,'Original private thread')],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:true,next_cursor:'older'});}
  if(call.url.includes('/'+OTHER+'/messages?'))return reply({messages:[{...msg(MID2,2,'Unrelated thread',third.id),conversation_id:OTHER}],participants:[user,third],conversation:{id:OTHER},sync_seq:'2',has_more:false});
  if(call.method==='POST'&&call.url.endsWith('/block'))return new Promise(resolve=>finishBlock=()=>{blocked=true;resolve(reply({success:true,blocked_id:PEER},201));});
 });
 try{await open(c);q(c,'[data-older]').click();await tick();assert(finishOlder);
  holdInbox=true;q(c,'[data-refresh-inbox]').click();await tick();assert(finishInbox);
  q(c,'[data-block-person]').click();q(c,'[data-confirm-block]').click();await tick();assert(finishBlock);assert(q(c,'[data-cancel-block]').disabled,'an already-submitted block cannot imply cancellation');
  await open(c,OTHER);const draft=q(c,'[data-compose]');draft.value='Keep my unrelated draft';draft.dispatchEvent(new c.w.Event('input',{bubbles:true}));draft.focus();draft.setSelectionRange(5,9);
  finishBlock();await tick();
  assert.equal(new URL(c.w.location).searchParams.get('conversation'),OTHER);assert.equal(q(c,'[data-compose]'),draft);assert.equal(draft.value,'Keep my unrelated draft');assert.equal(c.w.document.activeElement,draft);
  assert(!q(c,'[data-open-conversation="'+CID+'"]'));assert(q(c,'[data-open-conversation="'+OTHER+'"]'));
  finishOlder(reply({messages:[msg(MID,1,'Late blocked content')],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false}));
  holdInbox=false;finishInbox(reply({conversations:all,has_more:false}));await tick();
  assert(!q(c,'[data-open-conversation="'+CID+'"]'));assert.doesNotMatch(q(c,'main').textContent,/Original private thread|Late blocked content|Blocked private preview/);
  assert.equal(new URL(c.w.location).searchParams.get('conversation'),OTHER);assert.equal(draft.value,'Keep my unrelated draft');
 }finally{c.close();}
});

test('a privacy refusal disables the visible new-message controls and retains confirmed history',async()=>{
 const c=await setup(call=>call.method==='POST'&&call.url.endsWith('/messages')?reply({error:'A participant is not accepting messages'},403):undefined);
 try{await open(c);compose(c,'Unconfirmed text');await tick();
  assert(q(c,'[data-compose]').disabled);assert(q(c,'[data-send]').disabled);assert.match(q(c,'[data-thread-status]').textContent,/not accepting/);assert(q(c,'[data-message-id="'+MID+'"]'));
  const sent=c.calls.filter(call=>call.method==='POST'&&call.url.endsWith('/messages')).length;compose(c,'Must not start another send');await tick();assert.equal(c.calls.filter(call=>call.method==='POST'&&call.url.endsWith('/messages')).length,sent);
  assert.match(q(c,'[data-outbox]').textContent,/Unconfirmed text/);
 }finally{c.close();}
});

test('a server failure leaves delivery uncertain and retry keeps the original message id',async()=>{
 let original,sends=0;
 const c=await setup(call=>{if(call.method==='POST'&&call.url.endsWith('/messages')){if(++sends===1){original=call.body;return reply({error:'Service temporarily unavailable'},503);}assert.deepEqual(call.body,original);return reply({message:msg(original.client_id,2,original.body,ME),replayed:true});}});
 try{await open(c);compose(c,'Possibly saved before failure');await tick();assert.match(q(c,'[data-outbox]').textContent,/Not confirmed.*may already be saved/);assert.doesNotMatch(q(c,'[data-outbox]').textContent,/Not sent/);
  q(c,'[data-retry-message]').click();await tick();assert.equal(c.w.document.querySelectorAll('[data-message-id="'+original.client_id+'"]').length,1);assert(!q(c,'[data-outbox-id]'));
 }finally{c.close();}
});

for(const wrong of ['conversation','sender','revision'])test('send does not confirm a substituted '+wrong+' record',async()=>{
 const c=await setup(call=>{if(call.method==='POST'&&call.url.endsWith('/messages')){const message=msg(call.body.client_id,2,call.body.body,ME);if(wrong==='conversation')message.conversation_id=OTHER;if(wrong==='sender')message.sender_id=PEER;if(wrong==='revision')delete message.revision;return reply({message});}});
 try{await open(c);compose(c,'Exact message identity');await tick();assert(q(c,'[data-outbox-id]'));assert.match(q(c,'[data-outbox]').textContent,/did not confirm/);assert.doesNotMatch(q(c,'[data-message-list]').textContent,/Exact message identity/);
 }finally{c.close();}
});

for(const outcome of ['different body','deleted record'])test('a fresh send acknowledgement with '+outcome+' stays unconfirmed and retries the original submission',async()=>{
 let first,sends=0;
 const c=await setup(call=>{if(call.method==='POST'&&call.url.endsWith('/messages')){
  if(++sends===1){first=call.body;const message=msg(first.client_id,2,'Unexpected acknowledgement text',ME);if(outcome==='deleted record'){message.body=null;message.deleted_at='2026-10-30T20:00:03.000Z';}return reply({message,replayed:false});}
  assert.deepEqual(call.body,first);return reply({message:msg(first.client_id,2,first.body,ME),replayed:true});
 }});
 try{await open(c);compose(c,'  Keep this exact message  ');await tick();
  assert.equal(first.body,'Keep this exact message');assert(q(c,'[data-outbox-id="'+first.client_id+'"]'));assert.match(q(c,'[data-outbox]').textContent,/did not confirm/);
  assert(!q(c,'[data-message-id="'+first.client_id+'"]'));assert.doesNotMatch(q(c,'[data-message-list]').textContent,/Unexpected acknowledgement text/);
  q(c,'[data-retry-message]').click();await tick();assert.equal(sends,2);assert(!q(c,'[data-outbox-id]'));assert.equal(q(c,'[data-message-id="'+first.client_id+'"] .slm-bubble p').textContent,first.body);
 }finally{c.close();}
});

for(const outcome of ['edited','deleted'])test('a replayed send may confirm the stored message after it was '+outcome+' elsewhere',async()=>{
 let first,sends=0;
 const c=await setup(call=>{if(call.method==='POST'&&call.url.endsWith('/messages')){
  if(++sends===1){first=call.body;throw new TypeError('Reply lost after saving');}
  assert.deepEqual(call.body,first);const message={...msg(first.client_id,2,'A later saved edit',ME),revision:2,edited_at:'2026-10-30T20:00:03.000Z'};
  if(outcome==='deleted'){message.body=null;message.revision=3;message.deleted_at='2026-10-30T20:00:04.000Z';}return reply({message,replayed:true});
 }});
 try{await open(c);compose(c,'Original submitted text');await tick();assert(q(c,'[data-outbox-id]'));
  q(c,'[data-retry-message]').click();await tick();assert.equal(sends,2);assert(!q(c,'[data-outbox-id]'));
  const row=q(c,'[data-message-id="'+first.client_id+'"]');assert(row);assert.equal(row.querySelector('.slm-bubble p').textContent,outcome==='deleted'?'Message deleted':'A later saved edit');assert.doesNotMatch(row.textContent,/Original submitted text/);
 }finally{c.close();}
});

for(const kind of ['edit','delete'])for(const revision of [1,2])test(kind+' acknowledgement must confirm its requested outcome at revision '+revision,async()=>{
 const original=msg(MID,1,'Original confirmed text',ME),submissions=[];
 const c=await setup(call=>{
  if(call.url.includes('/messages?'))return reply({messages:[original],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false});
  if(call.method!==(kind==='edit'?'PATCH':'DELETE'))return;
  submissions.push(call.body);
  if(submissions.length===1)return reply({message:{...original,revision,body:revision===1?original.body:'Unrelated server text'},replayed:false});
  assert.deepEqual(call.body,submissions[0]);return reply({message:{...original,revision:2,body:kind==='edit'?call.body.body:null,...(kind==='edit'?{edited_at:'2026-10-30T20:00:03.000Z'}:{deleted_at:'2026-10-30T20:00:03.000Z'})},replayed:true});
 });
 try{await open(c);q(c,'[data-'+kind+']').click();
  if(kind==='edit'){q(c,'[data-edit-body]').value='  Preserve my edit draft  ';q(c,'[data-edit-body]').dispatchEvent(new c.w.Event('input',{bubbles:true}));}
  q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  assert(q(c,'[data-edit-form]'),'an unconfirmed operation must keep its editor');assert.match(q(c,'[data-message-editor]').textContent,/This change was not confirmed/);
  assert.equal(q(c,'[data-message-id="'+MID+'"] .slm-bubble p').textContent,original.body);assert(!q(c,'[data-edit-form] [type="submit"]').disabled);
  if(kind==='edit'){assert.equal(q(c,'[data-edit-body]').value,'  Preserve my edit draft  ');assert.equal(submissions[0].body,'Preserve my edit draft');}
  assert.equal(submissions[0].revision,1);q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  assert.equal(submissions.length,2);assert(!q(c,'[data-edit-form]'));assert.equal(q(c,'[data-message-id="'+MID+'"] .slm-bubble p').textContent,kind==='edit'?'Preserve my edit draft':'Message deleted');
 }finally{c.close();}
});

test('an idempotent edit acknowledgement may retain its revision when the requested body is already saved',async()=>{
 const original=msg(MID,1,'Already saved text',ME);
 const c=await setup(call=>{
  if(call.url.includes('/messages?'))return reply({messages:[original],participants:[user,peer],conversation:{id:CID},sync_seq:'1',has_more:false});
  if(call.method==='PATCH'){assert.equal(call.body.body,original.body);assert.equal(call.body.revision,1);return reply({message:original,replayed:true});}
 });
 try{await open(c);q(c,'[data-edit]').click();q(c,'[data-edit-body]').value='  Already saved text  ';q(c,'[data-edit-body]').dispatchEvent(new c.w.Event('input',{bubbles:true}));
  q(c,'[data-edit-form]').dispatchEvent(new c.w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert(!q(c,'[data-edit-form]'));assert.equal(q(c,'[data-message-id="'+MID+'"] .slm-bubble p').textContent,original.body);
 }finally{c.close();}
});

test('storage clear removes private thread and pending draft immediately without a polling tick',async()=>{
 const c=await setup();try{await open(c);q(c,'[data-compose]').value='Clear this private draft';q(c,'[data-compose]').dispatchEvent(new c.w.Event('input',{bubbles:true}));c.w.localStorage.clear();c.w.dispatchEvent(new c.w.StorageEvent('storage',{key:null}));
  assert.match(q(c,'main').textContent,/Sign in/);assert(!q(c,'[data-message-id]'));assert.doesNotMatch(q(c,'main').textContent,/Clear this private draft/);assert.equal(c.intervals.size,0);
 }finally{c.close();}
});

test('restoring a cached page restarts one poller and refreshes persisted changes without losing its draft',async()=>{
 let restored=false;
 const c=await setup(call=>call.url.includes('/changes?')?reply({messages:restored?[msg(MID2,2,'Persisted while away')]:[],next_seq:restored?'2':'1',has_more:false,can_send:true,read_receipts:[]}):undefined);
 try{await open(c);const draft=q(c,'[data-compose]');draft.value='Draft before leaving';draft.dispatchEvent(new c.w.Event('input',{bubbles:true}));
  c.w.dispatchEvent(new c.w.PageTransitionEvent('pagehide',{persisted:true}));assert.equal(c.intervals.size,0);
  restored=true;c.w.dispatchEvent(new c.w.PageTransitionEvent('pageshow',{persisted:true}));await tick();assert.equal(c.intervals.size,1);assert(q(c,'[data-message-id="'+MID2+'"]'));assert.equal(q(c,'[data-compose]'),draft);assert.equal(draft.value,'Draft before leaving');
  c.w.dispatchEvent(new c.w.PageTransitionEvent('pageshow',{persisted:true}));await tick();assert.equal(c.intervals.size,1,'restoring twice must not duplicate polling');
  c.w.dispatchEvent(new c.w.PageTransitionEvent('pagehide',{persisted:true}));c.w.localStorage.removeItem('sl_jwt_token');c.w.dispatchEvent(new c.w.PageTransitionEvent('pageshow',{persisted:true}));await tick();assert.match(q(c,'main').textContent,/Sign in/);assert.equal(c.intervals.size,0);assert(!q(c,'[data-message-id]'));
 }finally{c.close();}
});

test('background message and inbox updates preserve keyboard action focus',async()=>{
 let changes=0;
 const c=await setup(call=>call.url.includes('/changes?')?reply({messages:++changes===1?[]:[msg(MID2,2,'New persisted update')],next_seq:changes===1?'1':'2',has_more:false,read_receipts:[]}):undefined);
 try{await open(c);const report=q(c,'[data-report="'+MID+'"]');report.focus();c.w.dispatchEvent(new c.w.Event('online'));await tick();assert.equal(c.w.document.activeElement,report,'unchanged poll retains the same action');
  c.w.dispatchEvent(new c.w.Event('online'));await tick();assert.equal(c.w.document.activeElement,q(c,'[data-report="'+MID+'"]'));assert(q(c,'[data-message-id="'+MID2+'"]'));
  const inbox=q(c,'[data-open-conversation="'+CID+'"]');inbox.focus();q(c,'[data-refresh-inbox]').click();await tick();assert.equal(c.w.document.activeElement,q(c,'[data-open-conversation="'+CID+'"]'));
 }finally{c.close();}
});
