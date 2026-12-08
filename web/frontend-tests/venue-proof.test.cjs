'use strict';
// DOM contracts use injected API responses, never Google or booking-provider calls.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom'),root=path.resolve(__dirname,'../frontend');
const ID='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222';
const tick=()=>new Promise(r=>setTimeout(r,12));
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const source='https://maps.google.com/?cid=123456789';
function result(extra={}){return {venue_id:ID,source:'google_maps',status:'available',rating:4.3,review_count:37,name:'Harbor Table',address:'24 Harbor St, Boston, MA',source_url:source,attributions:[],reservation_confirmed:false,...extra};}
function venue(extra={}){return {id:ID,name:'Harbor Table',rating:4.9,review_count:9999,google_rating:{source:'google_maps',status:'available'},...extra};}
function setup(t,handler=()=>result()){
 const css=fs.readFileSync(path.join(root,'css/sl-interactions.css'),'utf8');
 const dom=new JSDOM('<!doctype html><html data-sl-design="unified"><head><style>'+css+'</style></head><body style="overflow:auto"><div id="map">Existing venue map</div><aside id="alreadyInert" inert>Hidden before opening</aside><main id="cards"></main></body></html>',{url:'https://scenelink.test/explore',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,d=w.document,calls=[];
 w.AbortController=AbortController;w.fetch=async(url,opts)=>{calls.push({url,opts});const value=await handler(url,opts,calls.length);return{ok:true,status:200,json:async()=>value};};
 for(const file of ['sl-connected-api.js','sl-venue-proof.js'])w.eval(fs.readFileSync(path.join(root,'js',file),'utf8'));
 t.after(()=>w.close());
 const add=v=>{d.getElementById('cards').insertAdjacentHTML('beforeend',w.SLVenueProof.ratingHTML(v));return d.getElementById('cards').lastElementChild;};
 return{w,d,calls,add,open(v=venue()){const button=add(v);assert(button);button.focus();button.click();return button;}};
}
function key(h,element,name,extra={}){element.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true,...extra}));}

test('rating capability creates an explicit action, never stars from legacy fields or an automatic request',async t=>{
 const h=setup(t);const button=h.add(venue());h.w.SLVenueProof.mount();await tick();
 assert.equal(h.calls.length,0);assert.equal(button.textContent,'Google rating');assert(!h.d.body.textContent.includes('4.9'));assert(!h.d.body.textContent.includes('9999'));assert(!h.d.querySelector('.sl-google-stars'));
 for(const v of [venue({google_rating:undefined}),venue({google_rating:{source:'google_maps',status:'unavailable'}}),venue({google_rating:{source:'legacy_import',status:'available'}}),venue({venue_available:false}),venue({is_active:false})])assert.equal(h.w.SLVenueProof.ratingHTML(v),'');
 let cardClicks=0;h.d.getElementById('cards').addEventListener('click',()=>cardClicks++);button.click();await tick();assert.equal(h.calls.length,1);assert.equal(cardClicks,0);assert.equal(h.calls[0].url,'/api/venues/'+ID+'/google-rating');assert.equal(h.calls[0].opts.cache,'no-store');
 assert.equal(h.d.querySelector('.sl-google-stars').getAttribute('aria-label'),'4.3 out of 5 stars');assert.match(h.d.querySelector('[data-proof-body]').textContent,/37 Google reviews/);assert(!h.d.querySelector('[data-proof-body]').textContent.includes('9999'));
});

test('provider stars appear in an opaque standalone view with attribution, trapped focus and exact close restoration',async t=>{
 const h=setup(t,()=>result({attributions:[{name:'Source credit',url:'https://provider.example.com/credit'}]})),opener=h.open();await tick();
 const modal=h.d.querySelector('.sl-proof-overlay'),first=modal.querySelector('[data-proof-close]'),links=[...modal.querySelectorAll('a')],last=links.at(-1);
 assert.equal(h.d.querySelector('[role="dialog"]').getAttribute('aria-modal'),'true');assert.equal(h.d.activeElement,first);assert.equal(h.d.body.style.overflow,'hidden');assert(h.d.getElementById('map').hasAttribute('inert'));assert.equal(h.w.getComputedStyle(h.d.getElementById('map')).visibility,'hidden');assert.equal(h.w.getComputedStyle(modal).visibility,'visible');
 assert.equal(links[0].href,source);assert.match(links[0].textContent,/Google Maps/);assert.equal(links[0].querySelector('[translate="no"]').textContent,'Google Maps');assert.equal(links[1].textContent,'Source credit');assert.match(links[1].rel,/noopener/);
 key(h,first,'Tab',{shiftKey:true});assert.equal(h.d.activeElement,last);key(h,last,'Tab');assert.equal(h.d.activeElement,first);key(h,first,'Escape');
 assert(!h.d.querySelector('.sl-proof-overlay'));assert.equal(h.d.activeElement,opener);assert.equal(h.d.body.style.overflow,'auto');assert(!h.d.getElementById('map').hasAttribute('inert'));assert(h.d.getElementById('alreadyInert').hasAttribute('inert'));assert.equal(h.w.getComputedStyle(h.d.getElementById('map')).visibility,'visible');
});

test('closing or replacing a pending modal discards late responses and pagehide cannot reopen it',async t=>{
 const first=defer(),second=defer(),h=setup(t,(_,__,n)=>n===1?first.promise:second.promise);
 const opener=h.open();await tick();h.d.querySelector('[data-proof-close]').click();assert.equal(h.d.activeElement,opener);
 const other=h.open(venue({id:OTHER,name:'Other Room'}));await tick();second.resolve(result({venue_id:OTHER,name:'Other Room',rating:4.1}));await tick();first.resolve(result({name:'Late Old Result',rating:5}));await tick();
 assert.match(h.d.querySelector('[data-proof-body]').textContent,/Other Room/);assert(!h.d.body.textContent.includes('Late Old Result'));assert.equal(h.d.querySelectorAll('.sl-proof-overlay').length,1);
 h.w.dispatchEvent(new h.w.Event('pagehide'));assert(!h.d.querySelector('.sl-proof-overlay'));assert.equal(h.d.activeElement,other);assert(!h.d.getElementById('map').hasAttribute('inert'));
});

test('retry is explicit and single-flight; a detached retry cannot start a fetch after closing',async t=>{
 const pending=defer(),h=setup(t,(_,__,n)=>{if(n===1)throw Error('Unavailable for now');return pending.promise;});h.open();await tick();
 assert.equal(h.calls.length,1);const retry=h.d.querySelector('[data-proof-retry]');assert(retry);retry.click();retry.click();await tick();assert.equal(h.calls.length,2);
 pending.resolve(result());await tick();assert(h.d.querySelector('.sl-google-stars'));h.d.querySelector('[data-proof-close]').click();retry.click();await tick();assert.equal(h.calls.length,2);assert(!h.d.querySelector('.sl-proof-overlay'));
});

test('unrated provider result remains unknown without legacy fallback',async t=>{
 const h=setup(t,()=>result({status:'unrated',rating:null,review_count:null}));h.open();await tick();
 assert.match(h.d.querySelector('[data-proof-body]').textContent,/No rating is available/);assert(!h.d.querySelector('.sl-google-stars'));assert(!h.d.querySelector('[data-proof-body]').textContent.includes('4.9'));assert(!h.d.querySelector('[data-proof-retry]'));
});

for(const [label,patch] of [
 ['wrong venue',{venue_id:OTHER}],['wrong source',{source:'legacy'}],['missing name',{name:null}],['missing address',{address:''}],['NaN',{rating:NaN}],['rating string',{rating:'4.9'}],['out of range',{rating:6}],['fractional count',{review_count:1.5}],['zero count',{review_count:0}],['redirect source',{source_url:'https://www.google.com/url?q=https://evil.example.com'}],['empty cid',{source_url:'https://maps.google.com/?cid='}],['bad credit',{attributions:[{name:'Bad',url:'javascript:alert(1)'}]}],['credit object',{attributions:{name:'Bad'}}]
])test('malformed provider '+label+' is rejected without displayed stars',async t=>{
 const h=setup(t,()=>result(patch));h.open();await tick();assert(!h.d.querySelector('.sl-google-stars'));assert(h.d.querySelector('[data-proof-retry]'));assert.match(h.d.querySelector('[data-proof-body]').textContent,/could not be verified/);
});

test('provider names, addresses, credits and errors cannot inject markup',async t=>{
 const value='<img src=x onerror=alert(1)>',h=setup(t,()=>result({name:value,address:'<script>bad()</script>',attributions:[{name:value,url:'https://provider.example.com/credit'}]}));h.open(venue({name:value}));await tick();
 assert.equal(h.d.getElementById('slProofTitle').textContent,value);assert.match(h.d.querySelector('[data-proof-body]').textContent,/<script>bad\(\)<\/script>/);assert(!h.d.querySelector('img,script,[onerror]'));assert.equal(h.d.querySelector('.sl-proof-credit a').textContent,value);
 const errorHarness=setup(t,()=>{throw Error('<svg onload=alert(1)>');});errorHarness.open();await tick();assert(!errorHarness.d.querySelector('svg,[onload]'));assert.match(errorHarness.d.querySelector('[data-proof-body]').textContent,/<svg onload=alert\(1\)>/);
});

test('booking action requires a safe explicit external booking link and never confirms inventory or a reservation',async t=>{
 const h=setup(t),proof=h.w.SLVenueProof;
 for(const url of ['https://resy.com/cities/bos/harbor','https://www.opentable.com/r/harbor','https://booking.example.com/venue']){
  const html=proof.bookingHTML(venue({booking:{status:'external_link',url,reservation_confirmed:true}}));h.d.getElementById('cards').innerHTML=html;const a=h.d.querySelector('#cards a');assert(a);assert.equal(a.href,url);assert.equal(a.target,'_blank');assert.match(a.rel,/noopener/);assert.match(a.textContent,/Check reservations/);assert(!/confirmed|available tonight|booked/i.test(a.textContent));assert.match(a.getAttribute('aria-label'),/opens external site/);
 }
 for(const url of ['javascript:alert(1)','http://resy.com/venue','https://user:pass@resy.com/venue','https://localhost/venue','https://127.0.0.1/venue','https://private.internal/venue','https://resy.com:8443/venue','//resy.com/venue'])assert.equal(proof.bookingHTML(venue({booking:{status:'external_link',url}})),'',url);
 assert.equal(proof.bookingHTML(venue({reservation_url:'https://resy.com/legacy'})),'');assert.equal(proof.bookingHTML(venue({booking:{status:'not_available',url:'https://resy.com/no-status'}})),'');assert.equal(proof.bookingHTML(venue({venue_available:false,booking:{status:'external_link',url:'https://resy.com/venue'}})),'');assert.equal(proof.bookingHTML(venue({is_active:false,booking:{status:'external_link',url:'https://resy.com/venue'}})),'');
 const escaped=proof.bookingHTML(venue({name:'"><img src=x onerror=alert(1)>',booking:{status:'external_link',url:'https://resy.com/venue'}}));h.d.getElementById('cards').innerHTML=escaped;assert(!h.d.querySelector('img,[onerror]'));assert.equal(h.calls.length,0);
});
