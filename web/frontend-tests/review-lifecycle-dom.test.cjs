'use strict';
const {JSDOM}=require('jsdom');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../frontend/js/sl-review-modal.js'),'utf8');
const tick=()=>new Promise(r=>setTimeout(r,20));
function make(t,read) {
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://example.test',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window, calls=[];
  let token='fixture-a';
  w.SLApi={isLoggedIn:()=>!!token,getToken:()=>token,reviewsForVenue:read,
    editReview:async(id,payload)=>{calls.push(['edit',id,payload]);return {review:{id}};},
    deleteReview:async(id,rev)=>{calls.push(['delete',id,rev]);return {deleted:true};},
    postReview:async(payload)=>{calls.push(['post',payload]);return {review:{id:'new'}};}};
  w.eval(code);
  return {w,calls,el:id=>w.document.getElementById(id),switchAccount:()=>{token='fixture-b';w.dispatchEvent(new w.Event('sl-auth-change'));}};
}
test('own review opens for editing, sends revision, and removal requires confirmation',async t=>{
  const {w,calls,el}=make(t,async()=>({my_review:{id:'review',rating:4,content:'Good',review_revision:5}}));
  w.SLReviewModal.open('venue','Venue');await tick();
  assert.equal(el('slReviewText').value,'Good');
  assert.equal(w.document.querySelector('[data-rating="4"]').getAttribute('aria-pressed'),'true');
  w.document.querySelector('[data-rating="5"]').click();
  el('slReviewText').value='Excellent';el('slReviewSubmit').click();await tick();
  assert.equal(calls.length,1);assert.equal(calls[0][0],'edit');assert.equal(calls[0][1],'review');assert.equal(calls[0][2].review_revision,5);assert.equal(calls[0][2].rating,5);
  w.SLReviewModal.open('venue','Venue');await tick();
  el('slReviewDelete').click();assert.equal(calls.length,1);
  el('slReviewDelete').click();await tick();assert.deepEqual(calls[1],['delete','review',5]);
});
test('switching account suppresses late prior-account review content',async t=>{
  let resolve;const {w,calls,el,switchAccount}=make(t,()=>new Promise(r=>resolve=r));
  w.SLReviewModal.open('old','Old');switchAccount();
  resolve({my_review:{id:'private',rating:4,content:'private text',review_revision:0}});await tick();
  assert.equal(el('slReviewText').value,'');assert(!el('slReviewModal').classList.contains('active'));assert.equal(calls.length,0);
});
test('moderated review cannot be republished and may be removed',async t=>{
  const {w,el}=make(t,async()=>({my_review:{id:'moderated',rating:2,content:'old',review_revision:3,moderated:true}}));
  w.SLReviewModal.open('venue','Venue');await tick();
  assert.equal(el('slReviewSubmit').disabled,true);assert.equal(el('slReviewText').disabled,true);
  assert.equal(el('slReviewDelete').disabled,false);assert.match(el('slReviewStatus').textContent,/cannot republish/i);
});
