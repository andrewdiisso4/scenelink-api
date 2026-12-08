'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002';
const venue='00000000-0000-4000-8000-000000000010',other='00000000-0000-4000-8000-000000000011';
function fixture(t){
  const dom=new JSDOM('<button id="opener">Write a review</button><main></main>',{url:'https://fictional.invalid/venue?venue='+venue,runScripts:'outside-only'}),w=dom.window;
  t.after(()=>w.close());const calls=[],toasts=[],events=[],deadlines=new Map();let timerId=1000;
  const set=w.setTimeout.bind(w),clear=w.clearTimeout.bind(w);
  w.setTimeout=(fn,ms,...args)=>{if(ms!==20000)return set(fn,ms,...args);deadlines.set(++timerId,fn);return timerId;};
  w.clearTimeout=id=>{deadlines.delete(id);clear(id);};
  w.SLToast=message=>toasts.push(message);w.addEventListener('sl-review-posted',e=>events.push(JSON.parse(JSON.stringify(e.detail))));
  w.fetch=(url,opts)=>new Promise((resolve,reject)=>calls.push({url,opts,body:opts?.body?JSON.parse(opts.body):null,
    reply(data,status=200){resolve({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data),json:async()=>data});},reject}));
  for(const name of ['sl-auth-core.js','sl-api.js','sl-review-modal.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/js',name),'utf8'));
  function signIn(id){w.localStorage.setItem('sl_jwt_token','fictional-'+id);w.localStorage.setItem('sl_user_cache',JSON.stringify({user:{id}}));w.dispatchEvent(new w.StorageEvent('storage',{key:'sl_jwt_token'}));}
  const $=id=>w.document.getElementById(id),posts=()=>calls.filter(c=>c.url.endsWith('/reviews')&&c.opts.method==='POST');
  function open(id=venue){w.SLReviewModal.open(id,'Fictional venue');return $('slReviewModal');}
  function draft(text='Fictional review draft',rating=4){const r=w.document.querySelector('#slRatingStars input[value="'+rating+'"]');r.checked=true;r.dispatchEvent(new w.Event('change',{bubbles:true}));$('slReviewText').value=text;$('slReviewText').dispatchEvent(new w.Event('input'));}
  function submit(){w.document.querySelector('#slReviewModal form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));}
  function receipt(call=posts().at(-1),author=A,patch={}){return {review:{id:call.body.client_id,venue_id:call.body.venue_id,user_id:author,rating:call.body.rating,content:call.body.content,created_at:'2026-12-04T00:00:00Z',...patch},replayed:false};}
  signIn(A);return{w,$,calls,posts,toasts,events,deadlines,signIn,open,draft,submit,receipt};
}

test('accessible rating, dialog focus and exact persisted acknowledgement drive one matching event',async t=>{
  const f=fixture(t);f.$('opener').focus();const modal=f.open();
  assert.equal(modal.querySelector('[role=dialog]').getAttribute('aria-modal'),'true');assert.equal(modal.querySelector('legend').textContent,'Your rating');
  const first=modal.querySelector('input[value="1"]');assert.equal(f.w.document.activeElement,first);
  first.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));
  assert.equal(modal.querySelector('input:checked').value,'5');assert.equal(f.w.document.activeElement,modal.querySelector('input[value="5"]'));
  f.$('slReviewText').value='  A useful fictional review  ';f.submit();
  assert.equal(f.posts().length,1);assert.equal(f.posts()[0].body.rating,5);assert.equal(f.posts()[0].body.content,'A useful fictional review');
  assert.equal(f.posts()[0].opts.headers.Authorization,'Bearer fictional-'+A);assert(f.posts()[0].body.client_id);
  f.posts()[0].reply(f.receipt(),201);await tick();
  assert.equal(f.$('slReviewModal'),null);assert.equal(f.w.document.activeElement,f.$('opener'));assert.deepEqual(f.toasts,['Review saved.']);
  assert.deepEqual(f.events,[{venue_id:venue,review_id:f.posts()[0].body.client_id,user_id:A}]);
});

for(const change of ['account','logout','storage.clear'])test('review draft is wiped and detached forms cannot submit after '+change,async t=>{
  const f=fixture(t);f.w.document.body.style.overflow='clip';const modal=f.open();f.draft();const text=f.$('slReviewText'),form=modal.querySelector('form');
  if(change==='account')f.signIn(B);
  else if(change==='storage.clear'){f.w.localStorage.clear();f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:null}));}
  else{const logout=f.w.SLAuth.logout({reload:false});f.calls.find(c=>c.url.endsWith('/auth/logout')).reply({ok:true,revoked:true});await logout;}
  assert.equal(text.value,'');assert.equal(f.$('slReviewModal'),null);assert.equal(f.w.document.body.style.overflow,'clip');
  form.dispatchEvent(new f.w.Event('submit',{bubbles:true,cancelable:true}));assert.equal(f.posts().length,0);assert.deepEqual(f.toasts,[]);assert.deepEqual(f.events,[]);
});

test('same-account redundant auth events preserve review text and rating',t=>{
  const f=fixture(t),modal=f.open();f.draft();
  for(const name of ['sl-auth-changed','sl-auth-ready','sl-auth-change']){f.w.dispatchEvent(new f.w.Event(name));f.w.document.dispatchEvent(new f.w.Event(name));}
  assert.equal(f.$('slReviewModal'),modal);assert.equal(f.$('slReviewText').value,'Fictional review draft');assert.equal(modal.querySelector('input:checked').value,'4');
});

for(const outcome of ['success','failure'])test('old account response cannot toast, refresh or unlock a new review dialog: '+outcome,async t=>{
  const f=fixture(t);f.w.document.body.style.overflow='auto';f.open();f.draft();f.submit();const old=f.posts()[0],oldReceipt=f.receipt(old);
  f.signIn(B);const newer=f.open(other);f.draft('Current B draft');
  old.reply(outcome==='success'?oldReceipt:{error:'Old failure'},outcome==='success'?201:503);await tick();
  assert.equal(f.$('slReviewModal'),newer);assert.equal(f.$('slReviewText').value,'Current B draft');assert.equal(f.$('slReviewStatus').textContent,'');
  assert.equal(f.$('slReviewSubmit').disabled,false);assert.equal(f.w.document.body.style.overflow,'hidden');assert.deepEqual(f.events,[]);assert.deepEqual(f.toasts,[]);
  f.w.SLReviewModal.close();assert.equal(f.w.document.body.style.overflow,'auto');
});

test('observed account ABA rejects old receipts while a later same-account receipt reconciles only its own venue',async t=>{
  const f=fixture(t);f.open();f.draft();f.submit();const old=f.posts()[0],data=f.receipt(old);
  f.signIn(B);f.signIn(A);const current=f.open(other);f.draft('New A venue draft');
  old.reply(data,201);await tick();assert.equal(f.$('slReviewModal'),current);assert.equal(f.$('slReviewText').value,'New A venue draft');assert.deepEqual(f.events,[]);assert.deepEqual(f.toasts,[]);
  f.submit();const second=f.posts()[1],secondData=f.receipt(second);const replacement=f.open(venue);
  second.reply(secondData,201);await tick();assert.equal(f.$('slReviewModal'),replacement);assert.deepEqual(f.events,[{venue_id:other,review_id:second.body.client_id,user_id:A}]);assert.deepEqual(f.toasts,[]);
});

for(const replacement of ['closed','same-venue','different-venue'])test('an exact late receipt reconciles its account after the original dialog is '+replacement,async t=>{
  const f=fixture(t);f.w.document.body.style.overflow='clip';f.open();f.draft();f.submit();const old=f.posts()[0],data=f.receipt(old),oldText=f.$('slReviewText');
  f.w.SLReviewModal.close();assert.equal(oldText.value,'');
  let modal,status,disabled;
  if(replacement!=='closed'){
    modal=f.open(replacement==='same-venue'?venue:other);f.draft('Keep this newer draft',5);
    if(replacement==='same-venue')f.submit(); // Even a newer pending attempt owns its controls.
    status=f.$('slReviewStatus').textContent;disabled=f.$('slReviewSubmit').disabled;
  }
  old.reply(data,201);await tick();
  assert.deepEqual(f.events,[{venue_id:venue,review_id:old.body.client_id,user_id:A}]);assert.deepEqual(f.toasts,[]);
  if(modal){assert.equal(f.$('slReviewModal'),modal);assert.equal(f.$('slReviewText').value,'Keep this newer draft');assert.equal(f.$('slReviewStatus').textContent,status);assert.equal(f.$('slReviewSubmit').disabled,disabled);assert.equal(modal.querySelector('input:checked').value,'5');assert.equal(f.w.document.body.style.overflow,'hidden');}
  else{assert.equal(f.$('slReviewModal'),null);assert.equal(f.w.document.body.style.overflow,'clip');}
});

for(const outcome of ['malformed','failure'])test('a closed dialog cannot reconcile an unconfirmed '+outcome+' response into a newer draft',async t=>{
  const f=fixture(t);f.open();f.draft();f.submit();const old=f.posts()[0];
  const newer=f.open();f.draft('Unchanged newer draft');
  old.reply(outcome==='malformed'?{ok:true}:{error:'Fictional failure'},outcome==='malformed'?201:503);await tick();
  assert.equal(f.$('slReviewModal'),newer);assert.equal(f.$('slReviewText').value,'Unchanged newer draft');assert.equal(f.$('slReviewStatus').textContent,'');assert.equal(f.$('slReviewSubmit').disabled,false);assert.deepEqual(f.events,[]);assert.deepEqual(f.toasts,[]);
});

test('duplicate pending submits and uncertain retries use one frozen payload and client ID',async t=>{
  const f=fixture(t);f.open();f.draft('  Same submission  ');f.submit();f.submit();assert.equal(f.posts().length,1);
  const first=f.posts()[0];assert.equal(f.$('slReviewText').disabled,true);assert.equal(f.$('slReviewSubmit').disabled,true);
  f.w.document.querySelector('#slRatingStars input[value="5"]').click();f.submit();assert.equal(f.posts().length,1);assert.equal(first.body.rating,4);assert.equal(f.w.document.querySelector('#slRatingStars input:checked').value,'4');
  first.reject(new TypeError('Fictional connection loss'));await tick();
  assert.equal(f.$('slReviewText').value,'  Same submission  ');assert.equal(f.$('slReviewText').disabled,true);assert.equal(f.$('slReviewSubmit').disabled,false);
  f.$('slReviewText').value='Programmatic stale edit';f.submit();assert.equal(f.posts().length,2);assert.deepEqual(f.posts()[1].body,first.body);
  const data=f.receipt(f.posts()[1]);data.replayed=true;f.posts()[1].reply(data,200);await tick();assert.deepEqual(f.toasts,['Review saved.']);assert.equal(f.events.length,1);
});

test('a held request times out locally and reconciles a late receipt once without changing the current retry UI',async t=>{
  const f=fixture(t);f.open();f.draft();f.submit();const first=f.posts()[0],oldData=f.receipt(first);
  [...f.deadlines.values()][0]();assert.equal(f.$('slReviewSubmit').disabled,false);assert.match(f.$('slReviewStatus').textContent,/taking too long/);
  f.submit();assert.deepEqual(f.posts()[1].body,first.body);first.reply(oldData,201);await tick();
  assert(f.$('slReviewModal'));assert.equal(f.$('slReviewSubmit').disabled,true);assert.equal(f.events.length,1);assert.deepEqual(f.toasts,[]);
  const data=f.receipt(f.posts()[1]);data.replayed=true;f.posts()[1].reply(data,200);await tick();assert.equal(f.$('slReviewModal'),null);assert.equal(f.events.length,1);
});

test('a retry acknowledged first prevents a later original receipt from refreshing or toasting twice',async t=>{
  const f=fixture(t);f.open();f.draft();f.submit();const first=f.posts()[0],original=f.receipt(first);
  [...f.deadlines.values()][0]();f.submit();const retry=f.posts()[1],replayed=f.receipt(retry);replayed.replayed=true;
  retry.reply(replayed,200);await tick();assert.equal(f.$('slReviewModal'),null);assert.equal(f.events.length,1);assert.deepEqual(f.toasts,['Review saved.']);
  const replacement=f.open();f.draft('Keep draft after retry');first.reply(original,201);await tick();
  assert.equal(f.$('slReviewModal'),replacement);assert.equal(f.$('slReviewText').value,'Keep draft after retry');assert.equal(f.events.length,1);assert.deepEqual(f.toasts,['Review saved.']);
});

for(const field of ['id','venue_id','user_id','rating','content','created_at','replayed'])test('a successful HTTP status with mismatched '+field+' is never acknowledged',async t=>{
  const f=fixture(t);f.open();f.draft();f.submit();const data=f.receipt();
  if(field==='replayed')delete data.replayed;
  else data.review[field]=field==='rating'?3:field==='content'?'Different text':field==='created_at'?'invalid':other;
  f.posts()[0].reply(data,201);await tick();assert(f.$('slReviewModal'));assert.deepEqual(f.toasts,[]);assert.deepEqual(f.events,[]);assert.match(f.$('slReviewStatus').textContent,/could not be confirmed/);
  assert.equal(f.$('slReviewText').disabled,true);
});

test('definitive verification rejection preserves an editable draft; genuine session invalidation clears it',async t=>{
  const f=fixture(t);f.open();f.draft();f.submit();
  f.posts()[0].reply({error:'Verify email',code:'EMAIL_VERIFICATION_REQUIRED'},403);await tick();
  assert.equal(f.$('slReviewText').value,'Fictional review draft');assert.equal(f.$('slReviewText').disabled,false);assert.match(f.$('slReviewStatus').textContent,/Verify your email/);
  f.submit();assert.notEqual(f.posts()[0].body.client_id,f.posts()[1].body.client_id);
  const input=f.$('slReviewText');f.posts()[1].reply({error:'Revoked',code:'AUTH_SESSION_INVALID'},401);await tick();
  assert.equal(f.w.SLAuth.token(),'');assert.equal(input.value,'');assert.equal(f.$('slReviewModal'),null);assert.deepEqual(f.events,[]);
});

test('newly inserted venue triggers work, Escape restores focus, and other modal/navigation events clear drafts',t=>{
  const f=fixture(t),button=f.w.document.createElement('button');button.dataset.writeReview='';button.dataset.venueId=venue;button.dataset.venueName='Dynamic venue';f.w.document.body.appendChild(button);
  button.focus();button.click();assert.match(f.$('slReviewVenueLabel').textContent,/Dynamic venue/);f.draft();
  f.$('slReviewText').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(f.$('slReviewModal'),null);assert.equal(f.w.document.activeElement,button);
  for(const event of ['sl:explicit-modal','popstate','pagehide']){f.open();f.draft();const text=f.$('slReviewText');f.w.dispatchEvent(new f.w.Event(event));assert.equal(text.value,'');assert.equal(f.$('slReviewModal'),null);}
});

function installVenueReader(f){
  f.w.history.replaceState(null,'','/explore');f.w.AbortController=AbortController;
  for(const name of ['sl-connected-api.js','sl-venue-detail.js'])f.w.eval(fs.readFileSync(path.join(__dirname,'../frontend/js',name),'utf8'));
  return async id=>{
    const opening=f.w.SLVenueDetail.open(id);
    f.calls.findLast(call=>call.url==='/api/venues/'+id).reply({id,name:'Fictional review venue',booking:{status:'not_available'}});
    await opening;
    for(const call of f.calls.filter(call=>call.url==='/api/checkins'))call.reply({checkins:[]});
    return f.calls.findLast(call=>call.url.startsWith('/api/reviews?'));
  };
}

for(const status of [200,503])test('a confirmed review refreshes the visible venue and a late earlier read '+status+' cannot replace it',async t=>{
  const f=fixture(t),show=installVenueReader(f),earlier=await show(venue);
  f.open();f.draft('Persisted exact fixture review');f.submit();const post=f.posts()[0];
  post.reply(f.receipt(post),201);await tick();
  const reads=f.calls.filter(call=>call.url.startsWith('/api/reviews?'));assert.equal(reads.length,2);
  reads[1].reply({reviews:[{...f.receipt(post).review,display_name:'Fictional reviewer'}]});await tick();
  const host=f.w.document.querySelector('[data-venue-reviews]');assert.match(host.textContent,/Persisted exact fixture review/);assert.equal(f.w.document.body.style.overflow,'hidden');
  earlier.reply(status===200?{reviews:[]}:{error:'Older read failed'},status);await tick();assert.match(host.textContent,/Persisted exact fixture review/);assert.equal(f.events.length,1);
});

test('a late exact receipt refreshes its still-visible venue after close without changing a replacement draft',async t=>{
  const f=fixture(t),show=installVenueReader(f),initial=await show(venue);initial.reply({reviews:[]});await tick();
  f.open();f.draft('Persisted after closing');f.submit();const post=f.posts()[0];f.w.SLReviewModal.close();const replacement=f.open();f.draft('Keep visible replacement draft',5);
  post.reply(f.receipt(post),201);await tick();const reads=f.calls.filter(call=>call.url.startsWith('/api/reviews?'));assert.equal(reads.length,2);
  reads[1].reply({reviews:[{...f.receipt(post).review,display_name:'Fictional reviewer'}]});await tick();
  assert.match(f.w.document.querySelector('[data-venue-reviews]').textContent,/Persisted after closing/);assert.equal(f.$('slReviewModal'),replacement);assert.equal(f.$('slReviewText').value,'Keep visible replacement draft');assert.equal(f.$('slReviewSubmit').disabled,false);assert.equal(f.w.document.body.style.overflow,'hidden');assert.deepEqual(f.toasts,[]);
});

test('a late exact first-venue receipt neither refreshes the visible second venue nor changes its draft',async t=>{
  const f=fixture(t),show=installVenueReader(f);(await show(venue)).reply({reviews:[]});await tick();
  f.open();f.draft();f.submit();const post=f.posts()[0];(await show(other)).reply({reviews:[]});await tick();const replacement=f.open(other);f.draft('Keep second venue draft');
  const reads=f.calls.filter(call=>call.url.startsWith('/api/reviews?')).length;post.reply(f.receipt(post),201);await tick();
  assert.equal(f.calls.filter(call=>call.url.startsWith('/api/reviews?')).length,reads);assert.equal(f.$('slReviewModal'),replacement);assert.equal(f.$('slReviewText').value,'Keep second venue draft');assert.equal(f.w.document.body.style.overflow,'hidden');assert.equal(f.events.length,1);assert.deepEqual(f.toasts,[]);
});
