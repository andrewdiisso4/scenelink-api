'use strict';
// Pure helpers behind feed photos and @mention notifications. No database or network.
const test=require('node:test'),assert=require('node:assert/strict');
const {attachVenuePhotos,mentionHandles}=require('../src/launch/posts');

test('mentionHandles finds distinct handles, ignores emails and caps at ten',()=>{
  assert.deepEqual(mentionHandles('Hey @Jordan_test and @riley_test, also @jordan_test.'),['jordan_test','riley_test']);
  assert.deepEqual(mentionHandles('mail me at someone@example.com'),[]);
  assert.deepEqual(mentionHandles(''),[]);
  const many=Array.from({length:15},(_,i)=>'@user'+i).join(' ');
  assert.equal(mentionHandles(many).length,10);
});

test('attachVenuePhotos uses real stored photos and never the paid Google proxy',async()=>{
  const rows=[
    {id:'v1',name:'Stored',image_url:'https://images.example.com/front.jpg'},
    {id:'v2',name:'Proxy only',google_photo_names:['places/abc/photos/def'],photo_source:'google_live'},
    {id:'v3',name:'Nothing'}
  ];
  const db={query:async(sql,params)=>{assert.match(sql,/FROM venues/);return{rows:rows.filter(r=>params[0].includes(r.id))};}};
  const items=[{venue_id:'v1'},{venue_id:'v2'},{venue_id:'v3'},{venue_id:null}];
  await attachVenuePhotos(db,items);
  assert.equal(items[0].venue_photo.url,'https://images.example.com/front.jpg');
  assert(!items[1].venue_photo||!String(items[1].venue_photo.url).startsWith('/api/photo'));
  assert.equal(items[2].venue_photo,undefined);
  assert.equal(items[3].venue_photo,undefined);
});

test('attachVenuePhotos leaves items untouched when the venue lookup fails',async()=>{
  const items=[{venue_id:'v1'}];
  await attachVenuePhotos({query:async()=>{throw Error('down');}},items);
  assert.equal(items[0].venue_photo,undefined);
});

test('mention lookups exclude demo, reviewer and flagged test accounts',async()=>{
  const {notifyMentions}=require('../src/launch/posts');const seen=[];
  const db={query:async(sql,params)=>{seen.push(sql);return{rows:[]};}};
  const sent=await notifyMentions(db,'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','hi @qa9e_tester');
  assert.equal(sent,0);
  assert.match(seen[0],/is_test_account/);assert.match(seen[0],/NOT \(/);
});
