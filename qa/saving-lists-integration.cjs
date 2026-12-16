'use strict';
// Saving, lists and sharing acceptance (migration 053). Fictional fixtures only, loaded by the guarded localhost harness.
const assert=require('node:assert/strict');
module.exports=async function({api,pool,check,crypto,req,base}){
 const suffix=crypto.randomBytes(4).toString('hex');
 const make=async(role)=>{const user=(await pool.query("INSERT INTO users(email,username,display_name,email_verified_at,verified_email) VALUES($1::text,$2,$3,NOW(),$1::text) RETURNING id,auth_version",[role+'.save.'+suffix+'@example.invalid','save_'+role+'_'+suffix,'Save '+role+' fixture'])).rows[0];return{user,token:req('./src/middleware/auth').generateToken(user)};};
 const a=await make('owner'),b=await make('friend'),d=await make('stranger');
 await pool.query("INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),$1,'accepted') ON CONFLICT(user_a_id,user_b_id) DO UPDATE SET status='accepted'",[a.user.id,b.user.id]);
 const v1=crypto.randomUUID(),v2=crypto.randomUUID(),v3=crypto.randomUUID();
 await pool.query("INSERT INTO venues(id,name,slug,type,neighborhood,is_active) VALUES($1,'Save fictional bistro',$2,'restaurant','Back Bay',true),($3,'Save fictional bar',$4,'bar','Seaport',true),($5,'Save fictional cafe',$6,'cafe','Fenway',true)",[v1,'save-bistro-'+suffix,v2,'save-bar-'+suffix,v3,'save-cafe-'+suffix]);
 const origin=base.replace(/\/api$/,'');
 let friendsList,privateList;
 await check('migration 053 is recorded and favorites writes are idempotent',async()=>{
  assert.equal((await pool.query("SELECT count(*)::int n FROM launch_schema_versions WHERE version='saving-lists-sharing-2026-12-16'")).rows[0].n,1);
  for(let i=0;i<2;i++)assert.equal((await api('POST','/favorites/'+v1,{},a.token)).favorited,true);
  assert.equal((await pool.query('SELECT count(*)::int n FROM favorites WHERE user_id=$1 AND venue_id=$2',[a.user.id,v1])).rows[0].n,1);
  for(let i=0;i<2;i++)assert.equal((await api('DELETE','/favorites/'+v1,undefined,a.token)).favorited,false);
  assert.equal((await pool.query('SELECT count(*)::int n FROM favorites WHERE user_id=$1',[a.user.id])).rows[0].n,0);
 });
 await check('lists accept privacy and emoji; friends lists are visible to friends only',async()=>{
  friendsList=(await api('POST','/lists',{client_id:crypto.randomUUID(),name:'Friends dinner '+suffix,visibility:'friends',emoji:'🍝'},a.token,201)).list;
  assert.equal(friendsList.visibility,'friends');assert.equal(friendsList.is_public,false);assert.equal(friendsList.emoji,'🍝');
  privateList=(await api('POST','/lists',{client_id:crypto.randomUUID(),name:'Private '+suffix},a.token,201)).list;assert.equal(privateList.visibility,'private');
  await api('POST','/lists',{name:'bad',visibility:'everyone'},a.token,400);await api('POST','/lists',{name:'bad',emoji:'abc'},a.token,400);await api('POST','/lists',{name:'bad',emoji:'<b>'},a.token,400);
  assert.equal((await api('GET','/lists/'+friendsList.id,undefined,b.token)).list.name,friendsList.name);
  await api('GET','/lists/'+friendsList.id,undefined,d.token,404);await api('GET','/lists/'+friendsList.id,undefined,null,404);
  await api('GET','/lists/'+privateList.id,undefined,b.token,404);
 });
 await check('list order is a revisioned exact permutation and new places land on top',async()=>{
  for(const v of [v1,v2])await api('POST','/lists/'+friendsList.id+'/venues',{venue_id:v},a.token);
  let l=(await api('GET','/lists/'+friendsList.id,undefined,a.token)).list;
  const ids=l.venues.map(v=>v.venue_id||v.id),rev=l.revision;
  await api('PUT','/lists/'+friendsList.id+'/order',{venue_ids:[ids[0]],revision:rev},a.token,409);
  await api('PUT','/lists/'+friendsList.id+'/order',{venue_ids:[...ids].reverse(),revision:rev-1},a.token,409);
  await api('PUT','/lists/'+friendsList.id+'/order',{venue_ids:[...ids].reverse(),revision:rev},b.token,404);
  l=(await api('PUT','/lists/'+friendsList.id+'/order',{venue_ids:[...ids].reverse(),revision:rev},a.token)).list;
  assert.deepEqual(l.venues.map(v=>v.venue_id||v.id),[...ids].reverse());
  await api('POST','/lists/'+friendsList.id+'/venues',{venue_id:v3},a.token);
  l=(await api('GET','/lists/'+friendsList.id,undefined,a.token)).list;assert.equal(l.venues[0].venue_id||l.venues[0].id,v3);
  for(const v of l.venues)assert.equal(v.google_photo_names,undefined);
 });
 await check('venue share reaches only friends, carries the note, and replays without duplicates',async()=>{
  const body={kind:'venue',id:v1,user_ids:[b.user.id],note:'Try the pasta',client_id:crypto.randomUUID()};
  const sent=await api('POST','/share',body,a.token,201);assert.equal(sent.delivered.length,1);assert.match(sent.link,/\/venues\/save-bistro-/);
  const replay=await api('POST','/share',body,a.token,200);assert.equal(replay.delivered[0].replayed,true);assert.equal(replay.delivered[0].message_id,sent.delivered[0].message_id);
  const msgs=(await pool.query('SELECT body FROM messages WHERE id=$1',[sent.delivered[0].message_id])).rows;assert.equal(msgs.length,1);assert.match(msgs[0].body,/Try the pasta/);assert.match(msgs[0].body,/Save fictional bistro/);
  assert.equal((await pool.query('SELECT count(*)::int n FROM share_receipts WHERE sender_id=$1',[a.user.id])).rows[0].n,1);
  assert((await pool.query("SELECT count(*)::int n FROM notifications WHERE user_id=$1",[b.user.id])).rows[0].n>=1);
  await api('POST','/share',{...body,user_ids:[d.user.id],client_id:crypto.randomUUID()},a.token,403);
  await api('POST','/share',{...body,client_id:undefined},a.token,400);
  await api('POST','/share',{...body,note:'x'.repeat(281),client_id:crypto.randomUUID()},a.token,400);
 });
 await check('private lists cannot be shared; friends lists link into the app; only owners share friends lists',async()=>{
  const e=await api('POST','/share',{kind:'list',id:privateList.id,user_ids:[b.user.id],client_id:crypto.randomUUID()},a.token,403);assert.equal(e.code,'LIST_PRIVATE');
  const ok=await api('POST','/share',{kind:'list',id:friendsList.id,user_ids:[b.user.id],client_id:crypto.randomUUID()},a.token,201);assert.match(ok.link,/\/my-lists\?list=/);
  await api('POST','/share',{kind:'list',id:friendsList.id,user_ids:[a.user.id],client_id:crypto.randomUUID()},b.token,403);
 });
 await check('public list share page renders for guests with real list data; private stays unavailable',async()=>{
  let r=await fetch(origin+'/lists/'+friendsList.id);assert.equal(r.status,404);assert.match(await r.text(),/noindex/);
  const l=(await api('GET','/lists/'+friendsList.id,undefined,a.token)).list;
  const p=(await api('PATCH','/lists/'+friendsList.id,{visibility:'public',revision:l.revision},a.token)).list;assert.equal(p.visibility,'public');assert.equal(p.is_public,true);
  r=await fetch(origin+'/lists/'+friendsList.id);assert.equal(r.status,200);const html=await r.text();
  assert.match(html,/og:title/);assert.match(html,/Friends dinner/);assert.match(html,/Save fictional bistro/);assert.match(html,/application\/ld\+json/);assert(!/<script>alert/.test(html));
  r=await fetch(origin+'/lists/'+privateList.id);assert.equal(r.status,404);
  r=await fetch(origin+'/lists/not-a-uuid');assert.equal(r.status,404);
  const s=await api('POST','/share',{kind:'list',id:friendsList.id,user_ids:[a.user.id],client_id:crypto.randomUUID()},b.token,201);assert.match(s.link,/\/lists\//);
 });
};
