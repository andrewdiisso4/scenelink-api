'use strict';
// Public venue facts: unsourced stored ratings stay hidden, member rankings stay
// visible, and has_real_photo matches a photo the API can actually return.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
process.env.JWT_SECRET=process.env.JWT_SECRET&&process.env.JWT_SECRET.length>=32?process.env.JWT_SECRET:'test-only-jwt-secret-for-public-facts-32b';
const {publicVenue,venueHasDisplayablePhoto}=require('../src/services/venue-helpers');
const {renderVenuePage}=require('../src/services/venue-html');
const {venueCard}=require('../src/services/concierge-tools');

const CHEERS={
  id:'e9d0198f-956d-457f-9b3a-f76c30a8b943',
  name:'Cheers Beacon Hill',
  address:'84 Beacon Street',
  city:'Boston',
  lat:42.355953,
  lng:-71.071258,
  has_real_photo:false,
  thumbnail_url:null
};
const GOOD_PHOTO='/api/photo?name=places/ChIJabcdefghij/photos/AbCdEf&w=600';

test('has_real_photo is true only for a photo the API can return, including a licensed photo',()=>{
  const bogus=publicVenue({has_real_photo:true,thumbnail_url:'/api/photo?name=not-a-photo&w=600',image_url:'https://images.unsplash.com/x'});
  assert.equal(bogus.has_real_photo,false);
  assert.equal(bogus.thumbnail_url,null);
  assert.equal(bogus.image_url,null);

  const placeholder=publicVenue({has_real_photo:true,image_url:'https://cdn.example.test/placeholder-venue.svg'});
  assert.equal(placeholder.has_real_photo,false);
  assert.equal(placeholder.image_url,null);

  const real=publicVenue({has_real_photo:false,thumbnail_url:GOOD_PHOTO});
  assert.equal(real.has_real_photo,true);
  assert.equal(real.thumbnail_url,GOOD_PHOTO);

  const namesOnly=publicVenue({has_real_photo:false,google_photo_names:['places/ChIJabcdefghij/photos/AbCdEf'],thumbnail_url:null});
  assert.equal(namesOnly.has_real_photo,true);
  assert.equal(namesOnly.thumbnail_url,'/api/photo?name=places/ChIJabcdefghij/photos/AbCdEf&w=600');

  const licensed=publicVenue(CHEERS);
  assert.equal(licensed.has_real_photo,true);
  assert.equal(licensed.thumbnail_url,null,'licensed photos stay out of uncredited image fields');
  assert.equal(publicVenue({...CHEERS,name:'Some other bar'}).has_real_photo,false);
  assert.equal(venueHasDisplayablePhoto({has_real_photo:true}),false);
});

test('a server-rendered venue page does not publish an unsourced rating or an undisplayable photo',()=>{
  const hidden=renderVenuePage({
    id:'11111111-1111-4111-8111-111111111111',slug:'harbor-room',name:'Harbor Room',
    type:'restaurant',neighborhood:'Back Bay',city:'Boston',
    thumbnail_url:'/api/photo?name=not-a-photo',rating:4.9,review_count:400
  });
  assert.doesNotMatch(hidden,/4\.9/);
  assert.doesNotMatch(hidden,/>400</);
  assert.match(hidden,/No verified photo is stored for this venue/);
  assert.doesNotMatch(hidden,/\/api\/photo/);

  const shown=renderVenuePage({
    id:'11111111-1111-4111-8111-111111111111',slug:'harbor-room',name:'Harbor Room',
    type:'restaurant',city:'Boston',thumbnail_url:GOOD_PHOTO
  });
  assert.match(shown,/\/api\/photo\?name=places\/ChIJabcdefghij\/photos\/AbCdEf/);

  const licensed=renderVenuePage({...CHEERS,slug:'cheers-beacon-hill',type:'bar'});
  assert.match(licensed,/\/images\/venues\/2497c9406b6e87e4791dbba18bf2ddc9d90430b01029b018f9b6118188612eb8\.jpg/);
  assert.match(licensed,/CC-BY-SA-4\.0/);
  assert.match(licensed,/Farragutful/);
});

test('member rankings stay on concierge cards while stored venue ratings do not',()=>{
  const card=venueCard({
    id:'11111111-1111-4111-8111-111111111111',slug:'member-favorite',name:'Member Favorite',
    type:'bar',neighborhood:'North End',address:'1 Test St',city:'Boston',
    rating:4.8,review_count:220,buzz_score:99,
    community_count:5,community_score:8.4
  });
  assert.equal(card.rating,undefined);
  assert.equal(card.review_count,undefined);
  assert.deepEqual(card.community,{score:8.4,rankings:5});
  const tooFew=venueCard({id:'11111111-1111-4111-8111-111111111112',name:'Quiet',rating:4.2,community_count:2,community_score:9});
  assert.equal(tooFew.community,null);
});

function withDatabase(mod,handler,fn){
  const dbPath=require.resolve('../src/config/database');
  const previous=require.cache[dbPath];
  require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{query:handler}};
  const resolved=require.resolve(mod);
  delete require.cache[resolved];
  return Promise.resolve().then(()=>fn(require(mod))).finally(()=>{
    if(previous) require.cache[dbPath]=previous; else delete require.cache[dbPath];
    delete require.cache[resolved];
  });
}
async function call(app,url){
  const server=app.listen(0);
  try{
    const response=await fetch('http://127.0.0.1:'+server.address().port+url);
    return {status:response.status,body:await response.json()};
  }finally{server.close();}
}

test('GET /api/map/points does not return a stored venue rating',async()=>{
  await withDatabase('../src/routes/map',async text=>{
    if(text.includes('AS venues_total')) return {rows:[{venues_total:1,venues_with_coords:1,events_total:0,events_with_coords:0}]};
    if(text.includes('FROM venues v WHERE')) return {rows:[{
      id:'11111111-1111-4111-8111-111111111111',slug:'harbor-bar',name:'Harbor Bar',type:'bar',category:'bar',
      neighborhood:'Seaport',lat:'42.351',lng:'-71.045',hours_json:null,hours_display:null,image_url:null,
      rating:'4.62',review_count:88
    }]};
    return {rows:[]};
  },async map=>{
    const app=express();
    app.use('/api/map',map);
    const res=await call(app,'/api/map/points?kinds=venue');
    assert.equal(res.status,200);
    assert.equal(res.body.venues.length,1);
    assert.equal(res.body.venues[0].rating,null);
    assert.equal(res.body.venues[0].review_count,undefined);
    assert.equal(JSON.stringify(res.body).includes('4.62'),false);
    assert.equal(JSON.stringify(res.body).includes('88'),false);
  });
});

test('activity feed does not publish a copied venue rating',async()=>{
  await withDatabase('../src/routes/activity',async ()=>({rows:[{id:1,user_id:'11111111-1111-4111-8111-111111111111',venue_name:'Harbor Bar',venue_rating:'4.62',rating:5,content:'Loved it'}]}),async activity=>{
    const app=express();
    app.use('/api/activity',activity);
    const res=await call(app,'/api/activity');
    assert.equal(res.status,200);
    assert.equal(res.body.activities[0].venue_rating,null);
    assert.equal(res.body.activities[0].rating,5);
    assert.equal(JSON.stringify(res.body).includes('4.62'),false);
  });
});

test('legacy universal search does not return stored venue ratings',async()=>{
  const row={id:'11111111-1111-4111-8111-111111111111',slug:'harbor-bar',name:'Harbor Bar',type:'bar',
    rating:'4.62',review_count:88,buzz_score:9,thumbnail_url:'/api/photo?name=not-a-photo&w=480',has_real_photo:true};
  await withDatabase('../src/routes/search',async ()=>({rows:[row]}),async search=>{
    const app=express();
    app.use('/api/search',search);
    const res=await call(app,'/api/search/universal?q=harbor');
    assert.equal(res.status,200);
    assert.equal(res.body.venues[0].rating,null);
    assert.equal(res.body.venues[0].review_count,null);
    assert.equal(res.body.venues[0].buzz_score,null);
    assert.equal(res.body.venues[0].metrics_status,'unverified');
    assert.equal(res.body.venues[0].has_real_photo,false);
    assert.equal(res.body.venues[0].thumbnail_url,null);
  });
});
