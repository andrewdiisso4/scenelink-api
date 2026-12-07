'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, randomBytes} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');

test('business claims keep ownership separate from registration and public lookup', async t => {
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(`CREATE TABLE venues(
        id uuid PRIMARY KEY, slug text, name text, type text, neighborhood text, address text, city text,
        is_active boolean, business_status text, duplicate_of uuid, duplicate_review jsonb,
        image_url text, cover_image_url text, is_claimed boolean, needs_manual_review boolean,
        rating numeric, review_count integer, updated_at timestamptz
    )`);
    const locations = {};
    for (const [key,name,active,status] of [
        ['primary','Fixture Main',true,null], ['secondary','Fixture Annex',true,null],
        ['pendingOwner','Fixture Pending Owner',true,null], ['disabledOwner','Fixture Disabled Owner',true,null],
        ['unowned','Fixture Unowned',true,null], ['sameNameA','Fixture Same Name',true,null],
        ['sameNameB','Fixture Same Name',true,null], ['hidden','Fixture Private Intake',false,null],
        ['closed','Fixture Closed',true,'CLOSED_PERMANENTLY'],
        ['temporary','Fixture Temporary',true,'temporarily_closed'],
        ['permanent','Fixture Permanent',true,'permanently_closed'],
        ['alias','Fixture Main Alias',true,null],
        ['percent','100% Table',true,null], ['underscore','Under_score Pub',true,null]
    ]) {
        const id = locations[key] = randomUUID();
        await db.query(`INSERT INTO venues(id,slug,name,type,neighborhood,address,city,is_active,business_status)
            VALUES($1,$2,$3,'restaurant','Fiction District','1 Fiction Street','Boston',$4,$5)`,[id,key,name,active,status]);
    }
    await db.query(`UPDATE venues a SET duplicate_of=c.id, duplicate_review=jsonb_build_object(
        'status','reviewed_duplicate','canonical_id',c.id::text,
        'alias_identity',jsonb_build_object('name',a.name,'address',a.address,'city',a.city),
        'canonical_identity',jsonb_build_object('name',c.name,'address',c.address,'city',c.city))
        FROM venues c WHERE a.id=$1 AND c.id=$2`,[locations.alias,locations.primary]);
    const venuesBefore = (await db.query('SELECT to_jsonb(v) AS record FROM venues v ORDER BY id')).rows;
    let venueReads = 0;
    const query = (sql, values) => {
        if (/FROM venues/i.test(sql)) venueReads++;
        return db.query(sql,values);
    };
    function substitute(modulePath, exports) {
        const id = require.resolve(modulePath), prior = require.cache[id];
        require.cache[id] = {id,filename:id,loaded:true,exports};
        t.after(() => { if(prior) require.cache[id]=prior; else delete require.cache[id]; });
    }
    substitute('../src/config/database',{query,connect:async()=>({query,release(){}})});
    substitute('../src/services/mailer',{});
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET=randomBytes(48).toString('hex');
    t.after(()=>{if(priorSecret===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=priorSecret;});
    const router = require('../src/routes/business');
    await router.initialize();
    await db.exec(`ALTER TABLE business_users ADD COLUMN auth_version int NOT NULL DEFAULT 0;
        CREATE TABLE business_auth_revocations(token_hash text PRIMARY KEY,business_user_id uuid,expires_at timestamptz)`);
    const app=express();app.use(express.json());app.use('/api/business',router);
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
    const base='http://127.0.0.1:'+server.address().port+'/api/business';
    let token;
    async function api(path,method='GET',body) {
        const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',
            ...(token?{Authorization:'Bearer '+token}:{})},body:body&&JSON.stringify(body)});
        return {status:response.status,data:await response.json()};
    }
    const password='A fictional claim password';
    let claimant;
    await t.test('exact names, duplicates, wildcard names and submitted IDs never become ownership links',async()=>{
        for(const [index,venue_name] of ['Fixture Main',' Fixture Same Name ','%','_','Fixture Private Intake'].entries()) {
            const email='claim'+index+'@example.invalid';
            const response=await api('/claim','POST',{venue_name,email,password,
                venue_id:locations.primary,existing_venue_id:locations.secondary,status:'active'});
            assert.equal(response.status,202);assert.equal(response.data.pending_review,true);
            assert.equal(response.data.token,undefined);assert.equal(response.data.user.status,'pending');
            assert.equal(response.data.user.venue_id,null);assert.equal(response.data.user.matched_venue,null);
            assert.equal(response.data.user.venue_name,venue_name.trim());
            const stored=(await db.query('SELECT status,venue_id FROM business_users WHERE id=$1',[response.data.user.id])).rows[0];
            assert.deepEqual(stored,{status:'pending',venue_id:null});
            if(index===0)claimant={id:response.data.user.id,email};
        }
        assert.equal(venueReads,0,'Claims must not guess or expose a matched database venue');
        assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM business_venues')).rows[0].n,0);
        assert.deepEqual((await db.query('SELECT to_jsonb(v) AS record FROM venues v ORDER BY id')).rows,venuesBefore);
        assert.equal((await api('/claim','POST',{venue_name:'  ',email:'blank@example.invalid',password})).status,400);
    });
    await t.test('pending login is denied and status activation alone grants no existing location access',async()=>{
        assert.equal((await api('/login','POST',{email:claimant.email,password})).status,403);
        // This synthetic account-status transition deliberately is not an ownership decision.
        await db.query("UPDATE business_users SET status='active' WHERE id=$1",[claimant.id]);
        const login=await api('/login','POST',{email:claimant.email,password});
        assert.equal(login.status,200);token=login.data.token;
        assert.equal(login.data.user.venue_id,null);assert.equal(login.data.user.venue,null);
        const owned=await api('/venues');assert.equal(owned.status,200);assert.deepEqual(owned.data.venues,[]);
        assert.equal((await api('/venue')).status,404);
        assert.equal((await api('/venue?venue_id='+locations.primary)).status,403);
        assert.equal((await api('/venue?venue_id='+locations.primary,'PATCH',{name:'Unreviewed edit'})).status,403);
        assert.equal((await api('/venues/add','POST',{existing_venue_id:locations.primary})).status,403);
        assert.equal((await api('/venues/switch','POST',{venue_id:locations.primary})).status,403);
        assert.deepEqual((await db.query('SELECT to_jsonb(v) AS record FROM venues v ORDER BY id')).rows,venuesBefore);
        token=undefined;
    });
    await t.test('public claim lookup follows catalog visibility and all active ownership assignments',async()=>{
        for(const [status,key] of [['active','primary'],['pending','pendingOwner'],['disabled','disabledOwner']]) {
            const id=randomUUID();
            await db.query(`INSERT INTO business_users(id,email,password_hash,venue_name,venue_id,status)
                VALUES($1,$2,'unused-fixture-hash','Fictional owner',$3,$4)`,[id,id+'@example.invalid',locations[key],status]);
            if(status==='active')await db.query('INSERT INTO business_venues(business_user_id,venue_id) VALUES($1,$2)',[id,locations.secondary]);
        }
        const result=await api('/venues/search?q=Fixture');assert.equal(result.status,200);
        const found=new Map(result.data.venues.map(v=>[v.id,v]));
        assert.deepEqual(new Set(found.keys()),new Set(['primary','secondary','pendingOwner','disabledOwner','unowned','sameNameA','sameNameB'].map(k=>locations[k])));
        for(const key of ['primary','secondary'])assert.equal(found.get(locations[key]).claimed,true,key);
        for(const key of ['pendingOwner','disabledOwner','unowned','sameNameA','sameNameB'])assert.equal(found.get(locations[key]).claimed,false,key);
        for(const venue of found.values()) {
            assert.equal(venue.duplicate_of,undefined);assert.equal(venue.duplicate_review,undefined);
            assert.equal(venue.business_user_id,undefined);
        }
    });
    await t.test('claim searches treat wildcard characters literally and reject oversized input',async()=>{
        assert.deepEqual((await api('/venues/search?q='+encodeURIComponent('100%'))).data.venues.map(v=>v.id),[locations.percent]);
        assert.deepEqual((await api('/venues/search?q='+encodeURIComponent('Under_'))).data.venues.map(v=>v.id),[locations.underscore]);
        assert.deepEqual((await api('/venues/search?q='+encodeURIComponent('%%'))).data.venues,[]);
        assert.equal((await api('/venues/search?q='+'a'.repeat(161))).status,400);
        assert.equal((await api('/venues/search?q%5B%5D=Fixture')).status,400);
    });
});
