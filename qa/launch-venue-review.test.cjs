'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const source=fs.readFileSync(path.join(__dirname,'launch-venue-review.sql'),'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
test('private venue triage returns exact review reasons, bounded pages and anonymous reference counts without writes',async()=>{
 const db=await PGlite.create();
 const tables=['venues','favorites','reviews','list_venues','plan_venues','plan_stops','events','event_rsvps','business_users','business_venues'];
 try{
  await db.exec(`CREATE TABLE venues(id uuid,name text,address text,city text,state text,zip_code text,website text,lat numeric,lng numeric,is_active boolean,business_status text);
   CREATE TABLE favorites(venue_id uuid,user_id text);CREATE TABLE reviews(venue_id uuid,user_id text,body text);
   CREATE TABLE list_venues(venue_id uuid);CREATE TABLE plan_venues(venue_id uuid);CREATE TABLE plan_stops(venue_id uuid);
   CREATE TABLE events(id uuid,venue_id uuid);CREATE TABLE event_rsvps(event_id uuid,user_id text);
   CREATE TABLE business_users(id uuid,venue_id uuid,email text);CREATE TABLE business_venues(business_user_id uuid,venue_id uuid);`);
  const add=async(n,name,address,lat=42,active=true,status=null)=>db.query(
   "INSERT INTO venues VALUES($1,$2,$3,'Boston','MA','02110','https://example.com/location',$4,-71,$5,$6)",[id(n),name,address,lat,active,status]);
  await add(1,'Clear Cafe','10 Fiction Street');
  await add(2,'Address Needed',null);
  await add(3,'Address Needed',' ');
  await add(4,'Same Place','20 Fiction Street');
  await add(5,' same place ','20 FICTION STREET');
  await add(6,'Bad Coordinates','30 Fiction Street',91);
  await add(7,'Not Active',null,42,false);
  await add(8,'Permanently Closed',null,42,true,'permanently_closed');
  await add(9,'Temporarily Closed',null,42,true,'CLOSED_TEMPORARILY');
  await db.query('INSERT INTO favorites VALUES($1,$2),($1,$3)',[id(4),'private-user-a','private-user-b']);
  await db.query('INSERT INTO reviews VALUES($1,$2,$3)',[id(4),'private-user-a','PRIVATE REVIEW TEXT']);
  for(const name of ['list_venues','plan_venues','plan_stops'])await db.query('INSERT INTO '+name+' VALUES($1)',[id(4)]);
  await db.query('INSERT INTO events VALUES($1,$2)',[id(20),id(4)]);
  await db.query('INSERT INTO event_rsvps VALUES($1,$2)',[id(20),'private-user-a']);
  await db.query('INSERT INTO business_users VALUES($1,$2,$3)',[id(30),id(4),'owner@example.invalid']);
  await db.query('INSERT INTO business_venues VALUES($1,$2)',[id(30),id(4)]);
  const snapshot=async()=>Promise.all(tables.map(async table=>(await db.query('SELECT * FROM '+table)).rows));
  const before=await snapshot();
  await db.exec('BEGIN READ ONLY');
  const run=async(cursor=null,size=50)=>(await db.query(source.replace('NULL::uuid AS after_id, 50::int AS page_size',
   (cursor?"'"+cursor+"'":'NULL')+'::uuid AS after_id, '+size+'::int AS page_size'))).rows;
  const rows=await run();
  assert.deepEqual(rows.map(r=>r.id),[2,3,4,5,6].map(id));
  assert(rows.every(r=>Number(r.total_flagged)===5&&!r.has_more));
  for(const n of [2,3]){const r=rows.find(r=>r.id===id(n));assert.equal(r.missing_street_address,true);assert.equal(Number(r.exact_identity_candidates),0);}
  assert.equal(rows.find(r=>r.id===id(6)).invalid_coordinates,true);
  const linked=rows.find(r=>r.id===id(4));assert.equal(Number(linked.exact_identity_candidates),2);
  assert.equal(Number(linked.favorite_refs),2);
  for(const key of ['review_refs','list_refs','legacy_plan_refs','plan_stop_refs','event_refs','event_rsvp_refs','business_account_refs'])assert.equal(Number(linked[key]),1,key);
  assert(!/private-user|PRIVATE REVIEW|owner@example/.test(JSON.stringify(rows)));
  const first=await run(null,2);assert.deepEqual(first.map(r=>r.id),[id(2),id(3)]);assert(first.every(r=>r.has_more));
  const next=await run(first.at(-1).id,2);assert.deepEqual(next.map(r=>r.id),[id(4),id(5)]);assert.equal(Number(next[0].remaining_after_cursor),3);
  assert.deepEqual((await run(next.at(-1).id,2)).map(r=>r.id),[id(6)]);
  await db.exec('ROLLBACK');
  assert.deepEqual(await snapshot(),before);
  // The fixed bound applies even to an oversized operator request.
  for(let n=100;n<205;n++)await add(n,'Missing address '+n,null);
  await db.exec('BEGIN READ ONLY');
  const bounded=await run(null,1000);assert.equal(bounded.length,100);assert(bounded.every(r=>r.has_more));
  await db.exec('ROLLBACK');
 }finally{await db.close();}
});
