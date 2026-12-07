'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID,randomBytes,createHash} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const bcrypt = require('bcryptjs');
const {PGlite} = require('@electric-sql/pglite');

test('reviewed business grants preserve explicit ownership and session boundaries', async t => {
  // Real HTTP, middleware, transactions and PostgreSQL SQL on fictional data.
  // PGlite has one backend; native competing row-lock scheduling is not proven here.
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE TABLE venues(id uuid PRIMARY KEY,slug text,name text,address text,city text,state text,
    type text,neighborhood text,image_url text,cover_image_url text,is_active boolean,business_status text,
    duplicate_of uuid,duplicate_review jsonb,needs_manual_review boolean,is_claimed boolean,rating numeric,
    review_count int,hours_display text,updated_at timestamptz);
    CREATE TABLE users(id uuid PRIMARY KEY,email text,role text,auth_version int NOT NULL DEFAULT 0,
      is_active boolean DEFAULT true,is_suspended boolean DEFAULT false,is_private boolean,allow_messages text,
      email_verified_at timestamptz,verified_email text);
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY,expires_at timestamptz);`);
  const venues = {};
  for (const key of ['main','annex','unrelated','legacy','closed','intake','alias','missingStreet']) {
    const id = venues[key] = randomUUID();
    await db.query(`INSERT INTO venues(id,slug,name,address,city,state,type,is_active,needs_manual_review)
      VALUES($1,$2,$3,$4,'Boston','MA','restaurant',true,false)`,[id,key,'Fictional '+key,key==='missingStreet'?null:'1 Fixture Street']);
  }
  await db.query("UPDATE venues SET business_status='temporarily_closed' WHERE id=$1",[venues.closed]);
  await db.query('UPDATE venues SET is_active=false,needs_manual_review=true WHERE id=$1',[venues.intake]);
  await db.query(`UPDATE venues a SET duplicate_of=c.id,duplicate_review=jsonb_build_object('status','reviewed_duplicate',
    'canonical_id',c.id::text,'alias_identity',jsonb_build_object('name',a.name,'address',a.address,'city',a.city),
    'canonical_identity',jsonb_build_object('name',c.name,'address',c.address,'city',c.city)) FROM venues c WHERE a.id=$1 AND c.id=$2`,[venues.alias,venues.main]);
  let failAudit = false, revokeAtAuth = null;
  const query = async (sql, values) => {
    if (failAudit && /INSERT INTO business_ownership_audit/.test(sql)) throw new Error('Fictional audit write failure');
    const result = await db.query(sql,values);
    if (revokeAtAuth && /FROM business_users u WHERE/.test(sql) && values[0] === revokeAtAuth) {
      const id = revokeAtAuth; revokeAtAuth = null;
      await db.query('UPDATE business_users SET auth_version=auth_version+1 WHERE id=$1',[id]);
    }
    return result;
  };
  function substitute(modulePath, exports) {
    const id = require.resolve(modulePath), old = require.cache[id];
    require.cache[id] = {id,filename:id,loaded:true,exports};
    t.after(() => { if (old) require.cache[id]=old; else delete require.cache[id]; });
  }
  substitute('../src/config/database',{query,connect:async()=>({query,release(){}})});
  substitute('../src/services/mailer',{});
  const oldEnv = {JWT_SECRET:process.env.JWT_SECRET,ADMIN_SECRET:process.env.ADMIN_SECRET};
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  process.env.ADMIN_SECRET = randomBytes(48).toString('hex');
  t.after(() => { for (const [name,value] of Object.entries(oldEnv)) { if(value===undefined)delete process.env[name];else process.env[name]=value; } });
  const business = require('../src/routes/business'); await business.initialize();
  await db.exec(`ALTER TABLE business_users ADD COLUMN auth_version int NOT NULL DEFAULT 0;
    CREATE TABLE business_auth_revocations(token_hash text PRIMARY KEY,business_user_id uuid,expires_at timestamptz)`);
  const migration = fs.readFileSync(path.join(__dirname,'../migrations/024_business_ownership_review.sql'),'utf8');
  await db.exec(migration); await db.exec(migration);
  const auth = require('../src/middleware/auth');
  const admin = {id:randomUUID(),email:'reviewer@example.invalid',role:'admin',auth_version:0};
  const member = {...admin,id:randomUUID(),email:'member@example.invalid',role:'user'};
  for (const user of [admin,member]) await db.query(`INSERT INTO users(id,email,role,email_verified_at,verified_email)
    VALUES($1,$2,$3,NOW(),$2)`,[user.id,user.email,user.role]);
  const adminToken = auth.generateToken(admin), memberToken = auth.generateToken(member);
  const app = express(); app.use(express.json());
  app.use('/api/admin',require('../src/routes/adminBusiness'));
  app.use('/api/business',business);
  const server = app.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://127.0.0.1:'+server.address().port;
  async function api(route,method='GET',body,token=adminToken) {
    const headers = {'Content-Type':'application/json'};
    if (token === 'secret') headers['x-admin-secret']=process.env.ADMIN_SECRET;
    else if (token) headers.Authorization='Bearer '+token;
    const response = await fetch(base+'/api'+route,{method,headers,body:body&&JSON.stringify(body)});
    return {status:response.status,data:await response.json(),cache:response.headers.get('cache-control')};
  }
  const password = 'Fictional reviewed owner password';
  const passwordHash = await bcrypt.hash(password,4);
  async function owner(status='pending',tier='enterprise') {
    const id = randomUUID(), email = id+'@example.invalid';
    await db.query(`INSERT INTO business_users(id,email,password_hash,venue_name,status,tier)
      VALUES($1,$2,$3,'Claimant intent',$4,$5)`,[id,email,passwordHash,status,tier]);
    return {id,email,token:auth.generateBusinessToken({id,auth_version:0})};
  }
  const route = account => '/admin/business-users/'+account.id;
  const selection = ids => ({venue_ids:ids,primary_venue_id:ids[0]});
  async function preview(account,ids,token=adminToken) {
    const result = await api(route(account)+'/ownership/preview','POST',selection(ids),token);
    assert.equal(result.status,200,JSON.stringify(result.data)); return result.data;
  }
  function approval(p) {
    return {preview_token:p.preview_token,reviewer_label:'Fictional Reviewer',reason:'Fictional exact-location ownership review',
      replace_assignments:true,ownership_confirmed:true,evidence:p.selection.venue_ids.map(venue_id => ({venue_id,
        method:'official_contact',reference:'FICTIONAL-REVIEW-CASE',notes:'PRIVATE_REVIEW_SENTINEL: fictional authorized operator confirmed exact location.',verified_at:'2026-01-01T00:00:00Z'}))};
  }
  const allState = async () => (await db.query(`SELECT jsonb_build_object(
    'accounts',(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM business_users b),
    'assignments',(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM business_venues b),
    'audit',(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM business_ownership_audit b),
    'venues',(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM venues v)) AS state`)).rows[0].state;
  async function freshLocation() {
    const id=randomUUID();
    await db.query(`INSERT INTO venues(id,name,address,city,state,is_active,needs_manual_review)
      VALUES($1,'Fictional additional review fixture','2 Fixture Street','Boston','MA',true,false)`,[id]);
    return id;
  }

  await t.test('anonymous, member and business credentials cannot review or grant access', async () => {
    const pending = await owner();
    for (const token of [null,memberToken,pending.token]) {
      for (const [suffix,method,body] of [['/ownership','GET'],['/ownership/preview','POST',selection([venues.main])],['/ownership/approve','POST',{}],['','PATCH',{status:'active'}]]) {
        const result = await api(route(pending)+suffix,method,body,token);
        assert([401,403].includes(result.status),JSON.stringify(result));
      }
    }
    const listing=await api('/admin/business');
    assert.equal(listing.status,200);assert.equal(listing.cache,'private, no-store');
    assert.equal(listing.data.business_users.find(row=>row.id===pending.id).assigned_count,0);
    assert(!JSON.stringify(listing.data).includes(passwordHash));
  });

  await t.test('preview is read-only, exact, signed and blocked for unavailable/conflicting locations', async () => {
    const pending = await owner();
    const before = await allState(), p = await preview(pending,[venues.main,venues.annex]);
    assert.equal(p.can_approve,true); assert.equal(p.state.business_user.status,'pending');
    assert.deepEqual(p.added_venue_ids,[venues.main,venues.annex].sort()); assert.deepEqual(p.removed_venue_ids,[]);
    assert.deepEqual(await allState(),before);
    for (const ids of [[venues.closed],[venues.intake],[venues.alias],[randomUUID()]]) {
      const rejected = await preview(pending,ids); assert.equal(rejected.can_approve,false); assert.equal(rejected.preview_token,null);
    }
    const starter = await owner('pending','starter'); assert.equal((await preview(starter,[venues.main,venues.annex])).can_approve,false);
    for (const [status,via] of [['active','primary'],['pending','join'],['disabled','primary']]) {
      const other = await owner(status);
      if (via==='primary') await db.query('UPDATE business_users SET venue_id=$2 WHERE id=$1',[other.id,venues.unrelated]);
      else await db.query('INSERT INTO business_venues(business_user_id,venue_id) VALUES($1,$2)',[other.id,venues.unrelated]);
      const blocked = await preview(pending,[venues.unrelated]);
      assert.equal(blocked.can_approve,false); assert(blocked.state.conflicts.some(c=>c.business_user_id===other.id));
    }
  });

  let reviewed, reviewedToken;
  await t.test('approval replaces only the explicitly reviewed set and records evidence without changing venues', async () => {
    reviewed = await owner('active');
    await db.query('UPDATE business_users SET venue_id=$2,reset_token=$3 WHERE id=$1',[reviewed.id,venues.legacy,'fixture-old-reset']);
    await db.query('INSERT INTO business_venues(business_user_id,venue_id,is_primary) VALUES($1,$2,true)',[reviewed.id,venues.legacy]);
    const venueRows = (await db.query('SELECT to_jsonb(v) AS record FROM venues v ORDER BY id')).rows;
    const p = await preview(reviewed,[venues.main,venues.annex]);
    assert.deepEqual(p.removed_venue_ids,[venues.legacy]);
    const result = await api(route(reviewed)+'/ownership/approve','POST',approval(p));
    assert.equal(result.status,200,JSON.stringify(result.data)); assert.equal(result.data.sessions_invalidated,true);
    assert.equal(result.data.business_user.auth_version,1); assert.equal(result.data.business_user.venue_id,venues.main);
    assert.deepEqual(result.data.assignments.filter(a=>a.is_primary).map(a=>a.venue_id),[venues.main]);
    assert.deepEqual(new Set(result.data.assignments.map(a=>a.venue_id)),new Set([venues.main,venues.annex]));
    const listing=await api('/admin/business');assert.equal(listing.status,200);
    assert.equal(listing.data.business_users.find(row=>row.id===reviewed.id).assigned_count,2);
    assert.deepEqual((await db.query('SELECT to_jsonb(v) AS record FROM venues v ORDER BY id')).rows,venueRows);
    assert.equal((await db.query('SELECT reset_token FROM business_users WHERE id=$1',[reviewed.id])).rows[0].reset_token,null);
    assert.equal((await api('/business/me','GET',undefined,reviewed.token)).status,401);
    const login = await api('/business/login','POST',{email:reviewed.email,password},null);
    assert.equal(login.status,200); reviewedToken=login.data.token;
    assert.equal(login.data.user.venue_id,venues.main); assert(!JSON.stringify(login.data).includes('PRIVATE_REVIEW_SENTINEL'));
    assert.equal((await api('/business/venue?venue_id='+venues.legacy,'PATCH',{hours_display:'Forbidden'},reviewedToken)).status,403);
    assert.equal((await api('/business/venues/switch','POST',{venue_id:venues.annex},reviewedToken)).status,200);
    const edit = await api('/business/venue','PATCH',{hours_display:'Fictional Thu 4–9',expected_active_venue_id:venues.annex},reviewedToken);
    assert.equal(edit.status,200); assert.equal((await api('/business/venue','GET',undefined,reviewedToken)).data.venue.hours_display,'Fictional Thu 4–9');
    const history = (await api(route(reviewed)+'/ownership')).data.history;
    assert.equal(history.length,1); assert.equal(history[0].actor.user_id,admin.id); assert.equal(history[0].actor.via,'jwt');
    assert.deepEqual(history[0].before_state.current_venue_ids,[venues.legacy]);
    assert.equal(history[0].evidence.length,2); assert.equal(history[0].after_state.business_user.auth_version,1);
    assert.equal((await api(route(reviewed)+'/ownership/approve','POST',approval(p))).status,409,'A used preview cannot grant twice');
  });

  await t.test('missing, mismatched, future and unconfirmed evidence never grant access', async () => {
    const pending = await owner(), p = await preview(pending,[venues.legacy]);
    const valid = approval(p), before = await allState();
    const cases = [{...valid,ownership_confirmed:false},{...valid,replace_assignments:false},{...valid,evidence:[]},
      {...valid,evidence:[{...valid.evidence[0],venue_id:venues.main}]},
      {...valid,evidence:[{...valid.evidence[0],verified_at:'9999-01-01T00:00:00Z'}]},
      {...valid,evidence:[{...valid.evidence[0],verified_at:'2026-02-30T00:00:00Z'}]},
      {...valid,evidence:[{...valid.evidence[0],reference:' '}]},{...valid,reviewer_label:''}];
    for (const body of cases) assert.equal((await api(route(pending)+'/ownership/approve','POST',body)).status,400);
    assert.deepEqual(await allState(),before);
  });

  await t.test('legacy primary-only and join-only claims cannot retain omitted access on approval', async () => {
    for (const via of ['primary','join']) {
      const pending=await owner(),old=await freshLocation(),next=await freshLocation();
      if(via==='primary')await db.query('UPDATE business_users SET venue_id=$2 WHERE id=$1',[pending.id,old]);
      else await db.query('INSERT INTO business_venues(business_user_id,venue_id,is_primary) VALUES($1,$2,true)',[pending.id,old]);
      const p=await preview(pending,[next]);
      assert.deepEqual(p.removed_venue_ids,[old]);
      const accepted=await api(route(pending)+'/ownership/approve','POST',approval(p));assert.equal(accepted.status,200);
      assert.equal(accepted.data.business_user.venue_id,next);
      assert.deepEqual(accepted.data.assignments.map(row=>row.venue_id),[next]);
      const login=await api('/business/login','POST',{email:pending.email,password},null);assert.equal(login.status,200);
      assert.equal((await api('/business/venue?venue_id='+old,'GET',undefined,login.data.token)).status,403);
    }
  });

  await t.test('status, session-reset and publication drift reject a previously eligible preview', async () => {
    for(const change of ['status','session','publication','manual_review']) {
      const pending=await owner(),location=await freshLocation(),p=await preview(pending,[location]);
      if(change==='status')await db.query("UPDATE business_users SET status='disabled' WHERE id=$1",[pending.id]);
      if(change==='session')await db.query('UPDATE business_users SET auth_version=auth_version+1 WHERE id=$1',[pending.id]);
      if(change==='publication')await db.query('UPDATE venues SET is_active=false WHERE id=$1',[location]);
      if(change==='manual_review')await db.query('UPDATE venues SET needs_manual_review=true WHERE id=$1',[location]);
      const before=await allState();
      assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(p))).status,409,change);
      assert.deepEqual(await allState(),before,change+' must not partially apply');
    }
  });

  await t.test('expired and cross-account signed previews cannot be used for an approval', async () => {
    const pending=await owner(),other=await owner(),location=await freshLocation();
    let time=Date.now();
    const review=require('../src/services/business-ownership-review').makeOwnershipReview({
      pool:{query,connect:async()=>({query,release(){}})},secret:process.env.JWT_SECRET,now:()=>time});
    const request={params:{id:pending.id},admin:{via:'secret'},headers:{'x-admin-secret':process.env.ADMIN_SECRET},body:selection([location])};
    const p=await review.preview(request);
    assert.equal((await api(route(other)+'/ownership/approve','POST',approval(p),'secret')).status,409);
    const before=await allState();time+=10*60*1000+1;
    await assert.rejects(review.approve({...request,body:approval(p)}),error=>error.status===409&&error.code==='BUSINESS_PREVIEW_INVALID');
    assert.deepEqual(await allState(),before);
  });

  await t.test('admin expiry during later approval or status lock waits cannot change access or write an audit', async () => {
    for (const operation of ['approve','status']) {
      const pending=await owner(),location=await freshLocation();
      const token=require('jsonwebtoken').sign({id:admin.id,role:'admin',v:0,jti:randomUUID()},process.env.JWT_SECRET,{expiresIn:2,algorithm:'HS256'});
      const claims=require('jsonwebtoken').decode(token);
      let time=claims.iat*1000,armed=false;
      const timedQuery=async(sql,values)=>{
        const result=await query(sql,values);
        const laterWait=operation==='approve'?/pg_advisory_xact_lock/.test(sql):/FROM business_users WHERE id=\$1 FOR UPDATE/.test(sql);
        if(armed&&laterWait){time=(claims.exp+1)*1000;armed=false;}
        return result;
      };
      const review=require('../src/services/business-ownership-review').makeOwnershipReview({
        pool:{query:timedQuery,connect:async()=>({query:timedQuery,release(){}})},secret:process.env.JWT_SECRET,now:()=>time});
      const request={params:{id:pending.id},admin:{via:'jwt',userId:admin.id},user:admin,headers:{authorization:'Bearer '+token},
        authTokenHash:createHash('sha256').update(token).digest('hex'),authExpires:claims.exp,body:selection([location])};
      const p=await review.preview(request),before=await allState();armed=true;
      const action=operation==='approve'?review.approve({...request,body:approval(p)}):review.setStatus({...request,
        body:{status:'disabled',expected_auth_version:0,reviewer_label:'Fictional Reviewer',reason:'Fictional expiry check'}});
      await assert.rejects(action,error=>error.status===401,operation);
      assert.equal(armed,false,'The session must first pass auth and then cross the later wait boundary.');
      assert.deepEqual(await allState(),before,operation+' must leave grants, account state and audit unchanged');
    }
  });

  await t.test('tampering, another credential and account/location drift reject the preview', async () => {
    const pending = await owner(), p = await preview(pending,[venues.legacy]);
    const otherAdminToken = auth.generateToken(admin);
    assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(p),otherAdminToken)).status,409);
    assert.equal((await api(route(pending)+'/ownership/approve','POST',{...approval(p),preview_token:p.preview_token+'x'})).status,409);
    await db.query("UPDATE venues SET address='Changed Fixture Address' WHERE id=$1",[venues.legacy]);
    assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(p))).status,409);
    const fresh = await preview(pending,[venues.legacy]);
    await db.query("UPDATE business_users SET tier='pro' WHERE id=$1",[pending.id]);
    assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(fresh))).status,409);
    const race = await preview(pending,[venues.legacy]), competitor = await owner('disabled');
    await db.query('INSERT INTO business_venues(business_user_id,venue_id) VALUES($1,$2)',[competitor.id,venues.legacy]);
    assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(race))).status,409);
  });

  await t.test('an audit failure rolls back link replacement, activation and session invalidation', async () => {
    const pending = await owner(), p = await preview(pending,[venues.missingStreet]);
    assert.equal(p.can_approve,true,'A missing street is displayed for review; catalog rules do not fabricate one');
    const before = await allState(); failAudit=true;
    try { assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(p))).status,500); }
    finally { failAudit=false; }
    assert.deepEqual(await allState(),before);
    const secretPreview = await preview(pending,[venues.missingStreet],'secret');
    assert.equal((await api(route(pending)+'/ownership/approve','POST',approval(secretPreview),'secret')).status,200);
    const receipt = (await api(route(pending)+'/ownership')).data.history[0];
    assert.equal(receipt.actor.via,'secret'); assert.equal(receipt.actor.label_attribution,'operator_entered');
    assert.equal(receipt.actor.user_id,undefined); assert(!JSON.stringify(receipt).includes(process.env.ADMIN_SECRET));
  });

  await t.test('status-only activation is blocked and disabling cannot revive earlier sessions', async () => {
    assert.equal((await api(route(reviewed),'PATCH',{status:'active'})).data.code,'BUSINESS_ACTIVATION_REQUIRES_REVIEW');
    const before = (await api(route(reviewed)+'/ownership')).data.business_user;
    const request = {status:'disabled',expected_auth_version:before.auth_version,reason:'Fictional access withdrawal',reviewer_label:'Fictional Reviewer'};
    const disabled = await api(route(reviewed),'PATCH',request);
    assert.equal(disabled.status,200); assert.equal(disabled.data.business_user.auth_version,before.auth_version+1);
    assert.equal((await api('/business/me','GET',undefined,reviewedToken)).status,401);
    assert.equal((await api(route(reviewed),'PATCH',{...request,status:'pending'})).status,409);
    const fresh = await preview(reviewed,[venues.main,venues.annex]);
    assert.equal((await api(route(reviewed)+'/ownership/approve','POST',approval(fresh))).status,200);
    assert.equal((await api('/business/me','GET',undefined,reviewedToken)).status,401,'Reactivation cannot restore pre-disable tokens');
    const history = (await api(route(reviewed)+'/ownership')).data.history;
    assert(history.some(row=>row.operation==='status'&&row.after_state.business_user.status==='disabled'));
  });

  await t.test('a request authenticated before revocation cannot commit an owner write', async () => {
    const login = await api('/business/login','POST',{email:reviewed.email,password},null);
    assert.equal(login.status,200);
    const original = (await db.query('SELECT hours_display FROM venues WHERE id=$1',[venues.main])).rows[0];
    revokeAtAuth=reviewed.id;
    const response = await api('/business/venue','PATCH',{hours_display:'Stale request must not write'},login.data.token);
    assert.equal(response.status,401);
    assert.deepEqual((await db.query('SELECT hours_display FROM venues WHERE id=$1',[venues.main])).rows[0],original);
  });
});
