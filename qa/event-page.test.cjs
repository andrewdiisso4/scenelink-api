'use strict';
// Dedicated event page and the event image fallback order (Andrew, Dec 17 2026):
// admin cover → licensed → credited venue photo → Mapillary street view → Google photo → branded tile.
// Ticketmaster images are used only from allowed provider hosts. Other feed artwork is ignored. Fictional rows only.
const test=require('node:test');const assert=require('node:assert/strict');
process.env.MAPILLARY_CLIENT_TOKEN=process.env.MAPILLARY_CLIENT_TOKEN||'fictional-token-for-tests';
const {eventVenuePhoto,publicEventPhoto,eventTileKind}=require('../src/services/event-photo');
const {renderEventPage,renderEventNotFound}=require('../src/services/event-html');
const {publicEvent}=require('../src/launch/events');

const base={id:'11111111-1111-4111-8111-111111111111',name:'Fictional Hall',slug:'fictional-hall',address:'1 Test St',city:'Boston',lat:42.35,lng:-71.06,is_active:true};
const google={google_photo_names:['places/ChIJfictional123/photos/AbCdEf123'],photo_source:null};
const credited={photo_credit:{kind:'venue_website',url:'https://fictional.example/hall.jpg',source_url:'https://fictional.example/'}};
const street={photo_credit:{kind:'mapillary',image_id:'1234567890',source_url:'https://www.mapillary.com/app/?pKey=1234567890',author:'Fictional mapper',license:'CC BY-SA 4.0'}};
const cover={admin_photo:{mode:'cover',url:'https://fictional.example/cover.jpg'}};

test('fallback order: admin cover, credited, Mapillary, Google, then none',()=>{
  const all={...base,...google,...credited,...cover};
  const a=eventVenuePhoto(all);assert.ok(a,'cover');assert.equal(a.kind,'admin_cover');
  const c=eventVenuePhoto({...base,...google,...credited});assert.equal(c.kind,'credited');
  const m=eventVenuePhoto({...base,...google,...street});assert.equal(m.kind,'mapillary');assert.equal(publicEventPhoto(m).street_view,true);
  const g=eventVenuePhoto({...base,...google});assert.equal(g.kind,'google');assert.match(g.url,/^\/api\/photo\?name=places\//);
  assert.equal(eventVenuePhoto({...base,...google},{allowGoogle:false}),null,'map surfaces skip Google photos');
  assert.equal(eventVenuePhoto({...base}),null,'no photo → branded tile');
  assert.equal(eventVenuePhoto(null),null);
  assert.equal(eventVenuePhoto({...base,...credited,is_active:false}),null,'inactive venues never lend a photo');
});
test('credited photos carry their credit; Google is labelled',()=>{
  const c=publicEventPhoto(eventVenuePhoto({...base,...credited}));assert.equal(c.credit.kind,'venue_website');assert.ok(c.credit.text);
  const g=publicEventPhoto(eventVenuePhoto({...base,...google}));assert.equal(g.credit.text,'Photo via Google');
});
test('unrelated feed artwork is ignored, Ticketmaster images are kept, and tiles get a category icon',()=>{
  const row={id:'22222222-2222-4222-8222-222222222222',title:'Fictional Jazz Night',category:'Music',date:'2026-12-20',start_time:'20:00:00',image_url:'https://feed.example/artwork.jpg',source:'ticketmaster',venue_photo_row:null};
  const ev=publicEvent(row);assert.equal(ev.image_url,null);assert.equal(ev.venue_photo,null);assert.equal(ev.hero_photo,null);assert.equal(ev.tile_kind,'music');
  const tm=publicEvent({...row,image_url:'https://s1.ticketm.net/dam/a/abc/fictional.jpg'});
  assert.equal(tm.image_url,'https://s1.ticketm.net/dam/a/abc/fictional.jpg');assert.equal(tm.hero_photo.kind,'ticketmaster');
  assert.equal(eventTileKind({category:'Sports'}),'sports');assert.equal(eventTileKind({category:'Comedy'}),'comedy');assert.equal(eventTileKind({category:''}),'event');
});
test('event page: canonical, large share image, JSON-LD Event, hero, CTA, RSVP, share, more like this',()=>{
  const ev={id:'33333333-3333-4333-8333-333333333333',title:'Fictional Hockey Night',category:'Sports',date:'2026-12-21',start_time:'19:00:00',venue_name:'Fictional Arena',venue_neighborhood:'West End',venue_slug:'fictional-arena',lat:42.366,lng:-71.062,event_url:'https://tickets.example/e/1',source:'ticketmaster',venue_photo:null,tile_kind:'sports'};
  const more=[{id:'44444444-4444-4444-8444-444444444444',title:'Fictional Game Two',date:'2026-12-22',start_time:'19:00:00',tile_kind:'sports',venue_photo:null}];
  const html=renderEventPage(ev,{more});
  assert.match(html,/<link rel="canonical" href="https:\/\/scenelink\.app\/events\/33333333-3333-4333-8333-333333333333">/);
  assert.match(html,/<meta name="twitter:card" content="summary_large_image">/);
  assert.match(html,/og:image" content="https:\/\/scenelink\.app\/images\/og\/scenelink-og-1200x630\.png"/);
  const ld=JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(ld['@type'],'Event');assert.equal(ld.name,'Fictional Hockey Night');assert.match(ld.startDate,/^2026-12-21T19:00/);assert.equal(ld.location.name,'Fictional Arena');assert.equal(ld.offers.url,'https://tickets.example/e/1');
  assert.match(html,/sle-hero--tile/);assert.match(html,/https:\/\/tickets\.example\/e\/1/);
  assert.match(html,/data-sle-rsvp="going"|data-rsvp="going"/);assert.match(html,/data-sle-rsvp="not_going"/);assert.match(html,/[Ss]hare/);
  assert.match(html,/calendar\.ics/);assert.match(html,/Add to calendar/);assert.match(html,/Get there/);assert.match(html,/Plan with friends/);
  assert.match(html,/sle-tile-label/);
  assert.match(html,/\/events\/44444444-4444-4444-8444-444444444444/);assert.match(html,/\/venues\/fictional-arena/);
  assert.doesNotMatch(html,/feed\.example|artwork/);
  const withPhoto=renderEventPage({...ev,venue_photo:{url:'https://fictional.example/hall.jpg',kind:'credited',credit:{kind:'venue_website',text:'Photo via venue website',source_url:'https://fictional.example/'}}});
  assert.match(withPhoto,/<img src="https:\/\/fictional\.example\/hall\.jpg"[^>]*fetchpriority="high"/);
  assert.match(withPhoto,/og:image" content="https:\/\/fictional\.example\/hall\.jpg"/);
  assert.match(renderEventNotFound(),/noindex/);
});
