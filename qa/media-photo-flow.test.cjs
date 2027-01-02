'use strict';
// End-to-end photo flow with fictional accounts and a simulated Cloudinary:
// capability -> server-side signed upload -> avatar attached / post photo attached to a post.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const {once}=require('node:events');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PGlite}=require('@electric-sql/pglite');
const {makeAuth}=require('../src/launch/session');
const media=require('../src/launch/media');
const posts=require('../src/launch/posts');

test('photo posts and avatars work end to end once Cloudinary env vars are set',{concurrency:false},async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, username text UNIQUE, display_name text, avatar_url text,
      is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'friends', is_active boolean DEFAULT true, is_suspended boolean DEFAULT false, role text DEFAULT 'user',
      auth_version int DEFAULT 0, email_verified_at timestamptz DEFAULT NOW(), verified_email text, profile_revision integer NOT NULL DEFAULT 1, updated_at timestamptz DEFAULT NOW(),
      saved_visibility text NOT NULL DEFAULT 'private', visits_visibility text NOT NULL DEFAULT 'public');
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid, blocked_id uuid);
    CREATE TABLE user_mutes (muter_id uuid, muted_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (muter_id, muted_id));
    CREATE TABLE friendships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_a_id uuid, user_b_id uuid, status text);
    CREATE TABLE venues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, slug text, neighborhood text, is_active boolean DEFAULT true, business_status text);
    CREATE TABLE posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, body text, venue_id uuid, image_url text, thumb_url text, audience text, is_public boolean,
      ref_type text, ref_id uuid, like_count int DEFAULT 0, comment_count int DEFAULT 0, created_at timestamptz DEFAULT NOW());
    CREATE TABLE post_likes (post_id uuid, user_id uuid); CREATE TABLE post_comments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid, user_id uuid, body text, parent_id uuid, revision integer NOT NULL DEFAULT 1, edited_at timestamptz, created_at timestamptz DEFAULT NOW());
    CREATE TABLE comment_likes (comment_id uuid, user_id uuid, created_at timestamptz DEFAULT NOW(), PRIMARY KEY (comment_id, user_id));
    CREATE TABLE favorites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, created_at timestamptz DEFAULT NOW());
    CREATE TABLE launch_rooms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid, name text, selected_venue_id uuid, state text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE launch_room_members (room_id uuid, user_id uuid, status text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE checkins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, note text, audience text, created_at timestamptz DEFAULT NOW());
    CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, venue_id uuid, content text, rating numeric, created_at timestamptz DEFAULT NOW());
    CREATE TABLE lists(id uuid PRIMARY KEY, user_id uuid, is_public boolean DEFAULT false); CREATE TABLE list_members(list_id uuid, user_id uuid, status text);
    CREATE TABLE plans(id uuid PRIMARY KEY, user_id uuid); CREATE TABLE plan_invites(plan_id uuid, invitee_id uuid, status text);
    CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()';
    CREATE TABLE launch_schema_versions(version text PRIMARY KEY, applied_at timestamptz DEFAULT now());`);
  await db.exec(fs.readFileSync(path.join(__dirname,'../migrations/006_phase9a_social_completion.sql'),'utf8').match(/CREATE TABLE IF NOT EXISTS media_assets[\s\S]*?\);/)[0]);
  await db.exec('CREATE TABLE media_blobs(asset_id uuid PRIMARY KEY REFERENCES media_assets(id) ON DELETE CASCADE, mime_type text NOT NULL, bytes bytea NOT NULL, created_at timestamptz DEFAULT now());');
  await db.exec(fs.readFileSync(path.join(__dirname,'../migrations/025_social_graph.sql'),'utf8'));
  const q=(s,v)=>db.query(s,v);
  const pool={query:q,connect:async()=>({query:q,release(){}})};
  const auth=makeAuth({jwt,pool,secret:randomBytes(48).toString('hex')});
  const env={CLOUDINARY_URL:'cloudinary://fixture-key:fixture-secret@fixturecloud',CLOUDINARY_UPLOAD_PRESET:'fixture-preset'};
  const providerRequests=[];let providerMode='ok';
  const app=express(),router=express.Router();app.use(express.json({limit:'10mb'}));
  const fetchImpl=async(url,options)=>{
    const body=options.body;providerRequests.push({url,auth:options.headers.Authorization,preset:body.get('upload_preset'),format:body.get('format'),publicId:body.get('public_id')});
    let publicId=body.get('public_id');
    if(providerMode==='folder-prefix')publicId='preset-folder/'+publicId;
    return{ok:true,json:async()=>({public_id:publicId,resource_type:'image',format:'webp',width:64,height:64,bytes:128,secure_url:'https://res.cloudinary.com/fixturecloud/image/upload/v1/'+publicId+'.webp'})};
  };
  media.install({router,pool,auth,write:(q,s,n)=>n(),env,fetchImpl});
  posts.install({router,pool,auth,write:(q,s,n)=>n()});
  app.use('/api',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const base='http://127.0.0.1:'+server.address().port+'/api';
  const image='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10,1,2,3,4]).toString('base64');
  async function call(account,method,route,body){
    const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(account?{Authorization:'Bearer '+account.token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return{status:r.status,data:await r.json()};
  }
  const id=randomUUID(),email=id+'@example.invalid';
  const user=(await db.query('INSERT INTO users(id,email,verified_email,username,display_name) VALUES($1,$2,$2,$3,$4) RETURNING *',[id,email,'fx_photo','Fictional photographer'])).rows[0];
  const me={...user,token:auth.generateToken(user)};

  await t.test('Cloudinary is used when both env vars are set; otherwise uploads stay on the database store',async()=>{
    for(const partial of [{},{CLOUDINARY_URL:'cloudinary://fixture-key:fixture-secret@fixturecloud'},{CLOUDINARY_UPLOAD_PRESET:'fixture-preset'}]){
      for(const k of ['CLOUDINARY_URL','CLOUDINARY_UPLOAD_PRESET'])delete env[k];Object.assign(env,partial);
      const cap=await call(null,'GET','/media/capability');assert.equal(cap.data.enabled,true);assert.equal(cap.data.provider,'database');assert.equal(cap.data.contract,'server-upload-v1');
    }
    assert.equal(providerRequests.length,0);
    env.CLOUDINARY_URL='cloudinary://fixture-key:fixture-secret@fixturecloud';env.CLOUDINARY_UPLOAD_PRESET='fixture-preset';
    const cap=await call(null,'GET','/media/capability');
    assert.deepEqual([cap.data.enabled,cap.data.provider,cap.data.max_bytes,cap.data.formats],[true,'cloudinary',4*1024*1024,['image/png','image/jpeg','image/webp']]);
  });

  await t.test('avatar upload is authenticated server-side and saved to the account',async()=>{
    const r=await call(me,'POST','/media/upload',{kind:'avatar',data:image,revision:1});
    assert.equal(r.status,201,JSON.stringify(r.data));assert.equal(r.data.asset.kind,'avatar');
    const sent=providerRequests.at(-1);
    assert.equal(sent.url,'https://api.cloudinary.com/v1_1/fixturecloud/image/upload');
    assert.equal(sent.auth,'Basic '+Buffer.from('fixture-key:fixture-secret').toString('base64'),'server signs with API key/secret');
    assert.equal(sent.preset,'fixture-preset');assert.equal(sent.format,'webp');
    assert.match(sent.publicId,new RegExp('^scenelink/'+me.id+'/avatar/[0-9a-f-]{36}$'));
    const saved=(await db.query('SELECT avatar_url FROM users WHERE id=$1',[me.id])).rows[0];
    assert.equal(saved.avatar_url,r.data.asset.url);assert.match(saved.avatar_url,/^https:\/\/res\.cloudinary\.com\/fixturecloud\//);
  });

  await t.test('post photo upload then post creation attaches the uploaded image',async()=>{
    const up=await call(me,'POST','/media/upload',{kind:'post',data:image});
    assert.equal(up.status,201);assert.equal(up.data.asset.kind,'post');
    const created=await call(me,'POST','/posts',{body:'Fictional photo post',image_url:up.data.asset.url,audience:'public'});
    assert.equal(created.status,201);assert.equal(created.data.post.image_url,up.data.asset.url);
    const feed=await call(me,'GET','/posts/feed');
    assert(feed.data.items.some(x=>x.kind==='post'&&x.image_url===up.data.asset.url),'photo post appears in the feed');
    const foreign=await call(me,'POST','/posts',{body:'x',image_url:'https://res.cloudinary.com/fixturecloud/image/upload/v1/not-mine.webp'});
    assert.equal(foreign.status,400,'only images uploaded to this account can be attached');
  });

  await t.test('database-store photo URLs attach to posts when Cloudinary is not configured',async()=>{
    delete env.CLOUDINARY_URL;delete env.CLOUDINARY_UPLOAD_PRESET;
    try{
      const up=await call(me,'POST','/media/upload',{kind:'post',data:image});
      assert.equal(up.status,201);assert.match(up.data.asset.url,/^\/api\/media\/file\/[0-9a-f-]{36}$/);
      const created=await call(me,'POST','/posts',{body:'Database photo post',image_url:up.data.asset.url,audience:'public'});
      assert.equal(created.status,201);assert.equal(created.data.post.image_url,up.data.asset.url);
    }finally{
      env.CLOUDINARY_URL='cloudinary://fixture-key:fixture-secret@fixturecloud';
      env.CLOUDINARY_UPLOAD_PRESET='fixture-preset';
    }
  });

  await t.test('a preset that prefixes the public ID (folder / public_id_prefix) is rejected, so nothing is attached',async()=>{
    providerMode='folder-prefix';
    try{
      const before=(await db.query('SELECT count(*)::int n FROM media_assets')).rows[0].n;
      const r=await call(me,'POST','/media/upload',{kind:'post',data:image});
      assert.equal(r.status,502);
      assert.equal((await db.query('SELECT count(*)::int n FROM media_assets')).rows[0].n,before);
    }finally{providerMode='ok';}
  });
});
