'use strict';
// Unverified accounts may save venues and make private lists; anything others can see stays gated.
const test=require('node:test');const assert=require('node:assert/strict');
const {unverifiedPrivateSave:ok}=require('../src/launch/session');
const L='/api/lists/11111111-1111-4111-8111-111111111111',V='22222222-2222-4222-8222-222222222222';
test('allowed before verification',()=>{
  assert.equal(ok('POST','/api/favorites/'+V),true);
  assert.equal(ok('DELETE','/api/favorites/'+V),true);
  assert.equal(ok('POST','/api/favorites/toggle',{venue_id:V}),true);
  assert.equal(ok('POST','/api/lists',{name:'Date night'}),true);
  assert.equal(ok('POST','/api/lists',{name:'x',visibility:'private'}),true);
  assert.equal(ok('POST',L+'/venues',{venue_id:V}),true);
  assert.equal(ok('DELETE',L+'/venues/'+V),true);
  assert.equal(ok('PUT',L+'/order',{}),true);
  assert.equal(ok('PATCH',L,{name:'Renamed'}),true);
  assert.equal(ok('DELETE',L),true);
});
test('still gated until verified',()=>{
  assert.equal(ok('POST','/api/favorites/share'),false);
  assert.equal(ok('POST','/api/lists',{name:'x',visibility:'public'}),false);
  assert.equal(ok('POST','/api/lists',{name:'x',visibility:'friends'}),false);
  assert.equal(ok('POST','/api/lists',{name:'x',is_public:true}),false);
  assert.equal(ok('PATCH',L,{visibility:'public'}),false);
  assert.equal(ok('PATCH',L,{is_public:true}),false);
  for(const p of ['/invitations','/message','/share'])assert.equal(ok('POST',L+p,{}),false,p);
  assert.equal(ok('PUT',L+'/invitation',{response:'accepted'}),false);
  for(const p of ['/api/posts','/api/friends/request','/api/conversations','/api/plans','/api/reviews'])assert.equal(ok('POST',p,{}),false,p);
});
