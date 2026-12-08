'use strict';
const assert = require('node:assert/strict');

// Invoked only by the guarded, empty, literal-loopback database API harness.
module.exports = async function ({pool,check,crypto,req,base}) {
  if (process.env.SCENELINK_TEST_ENGINE === 'pglite') {
    console.log('SKIP business ownership lock ordering: native PostgreSQL connections required');
    return;
  }
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(new URL(base).hostname,'127.0.0.1');
  const auth = req('./src/middleware/auth');
  const suffix = crypto.randomBytes(5).toString('hex');
  async function admin(label) {
    const id = crypto.randomUUID(), email = 'ownership-admin-'+label+'-'+suffix+'@example.invalid';
    await pool.query(`INSERT INTO users(id,email,username,role,email_verified_at,verified_email)
      VALUES($1,$2::text,$3,'admin',NOW(),$2::text)`,[id,email,'ownership_admin_'+label+'_'+suffix]);
    return {id,token:auth.generateToken({id,role:'admin',auth_version:0})};
  }
  async function venue(label) {
    const id = crypto.randomUUID();
    await pool.query(`INSERT INTO venues(id,slug,name,type,address,city,is_active,needs_manual_review)
      VALUES($1,$2,$3,'restaurant','1 Fictional Street','Boston',true,false)`,[id,'ownership-'+id,'Fictional ownership '+label]);
    return id;
  }
  async function owner(location) {
    const id = crypto.randomUUID();
    await pool.query(`INSERT INTO business_users(id,email,password_hash,venue_name,status,tier,venue_id)
      VALUES($1,$2,'unused-fixture-hash','Fictional review claimant',$3,'enterprise',$4)`,
      [id,id+'@example.invalid',location?'active':'pending',location||null]);
    return {id,token:auth.generateBusinessToken({id,auth_version:0})};
  }
  async function request(method,path,body,token) {
    const response = await fetch(base+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  async function preview(account,location,reviewer) {
    const response = await request('POST','/admin/business-users/'+account.id+'/ownership/preview',
      {venue_ids:[location],primary_venue_id:location},reviewer.token);
    assert.equal(response.status,200); assert.equal(response.data.can_approve,true);
    return {preview_token:response.data.preview_token,reviewer_label:'Fictional native reviewer',reason:'Fictional native concurrency test',
      ownership_confirmed:true,replace_assignments:true,evidence:[{venue_id:location,method:'business_record',
        reference:'FICTIONAL-NATIVE-'+suffix,notes:'Fictional exact-location authority attestation.',verified_at:'2026-01-01T00:00:00Z'}]};
  }
  const approve = (account,body,reviewer) => request('POST','/admin/business-users/'+account.id+'/ownership/approve',body,reviewer.token);
  const observe = promise => promise.then(value=>({value}),error=>({error}));
  const outcome = async promise => { const result=await promise; if(result.error)throw result.error; return result.value; };
  async function waitForLocks(pattern,count) {
    const deadline = Date.now()+5000;
    let found=0;
    while (Date.now()<deadline) {
      found=(await pool.query(`SELECT COUNT(*)::int AS n FROM pg_stat_activity
        WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE $1`,[pattern])).rows[0].n;
      if(found===count)return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.equal(found,count,'Independent HTTP transactions must reach the expected lock boundary: '+pattern);
  }
  async function cleanup(blocker,pending) {
    try { await blocker.query('ROLLBACK'); } finally { blocker.release(); }
    await Promise.all(pending);
  }
  const [firstAdmin,secondAdmin] = await Promise.all([admin('one'),admin('two')]);

  await check('native competing ownership approvals grant one initially unassigned venue exactly once',async()=>{
    const location=await venue('competing approvals'),first=await owner(),second=await owner();
    const firstBody=await preview(first,location,firstAdmin),secondBody=await preview(second,location,secondAdmin);
    const blocker=await pool.connect(), pending=[];
    let responses;
    try {
      await blocker.query('BEGIN');
      await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended('scenelink:business-ownership-review',0))");
      pending.push(observe(approve(first,firstBody,firstAdmin)),observe(approve(second,secondBody,secondAdmin)));
      await waitForLocks("SELECT pg_advisory_xact_lock(hashtextextended('scenelink:business-ownership-review',0))%",2);
      assert.equal((await pool.query('SELECT COUNT(*)::int n FROM business_ownership_audit WHERE business_user_id=ANY($1::uuid[])',[[first.id,second.id]])).rows[0].n,0);
      await blocker.query('COMMIT');
      responses=await Promise.all(pending.map(outcome));
    } finally { await cleanup(blocker,pending); }
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    const assignments=(await pool.query('SELECT business_user_id FROM business_venues WHERE venue_id=$1',[location])).rows;
    assert.equal(assignments.length,1);
    const accounts=(await pool.query('SELECT id,status,auth_version,venue_id FROM business_users WHERE id=ANY($1::uuid[]) ORDER BY id',[[first.id,second.id]])).rows;
    assert.equal(accounts.filter(row=>row.status==='active'&&row.auth_version===1&&row.venue_id===location).length,1);
    assert.equal(accounts.filter(row=>row.status==='pending'&&row.auth_version===0&&row.venue_id===null).length,1);
    assert.equal((await pool.query('SELECT COUNT(*)::int n FROM business_ownership_audit WHERE business_user_id=ANY($1::uuid[])',[[first.id,second.id]])).rows[0].n,1);
  });

  await check('native owner edit waiting behind approved assignment cannot retarget or retain stale access',async()=>{
    const oldLocation=await venue('old owner location'),newLocation=await venue('reviewed replacement'),account=await owner(oldLocation);
    const body=await preview(account,newLocation,firstAdmin),blocker=await pool.connect(),pending=[];
    let approval,write;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM venues WHERE id=$1 FOR NO KEY UPDATE',[newLocation]);
      const grant=observe(approve(account,body,firstAdmin)); pending.push(grant);
      await waitForLocks('SELECT id FROM venues WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE%',1);
      const edit=observe(request('PATCH','/business/venue',{hours_display:'Stale edit must never move to the new location'},account.token));pending.push(edit);
      await waitForLocks('SELECT venue_id, venue_name, tier, status, auth_version FROM business_users WHERE id=$1 FOR UPDATE%',1);
      await blocker.query('COMMIT');
      [approval,write]=await Promise.all([outcome(grant),outcome(edit)]);
    } finally { await cleanup(blocker,pending); }
    assert.equal(approval.status,200);assert.equal(write.status,401);
    const facts=(await pool.query('SELECT hours_display FROM venues WHERE id=ANY($1::uuid[])',[[oldLocation,newLocation]])).rows;
    assert(facts.every(row=>row.hours_display===null));
    assert.equal((await pool.query('SELECT venue_id,auth_version FROM business_users WHERE id=$1',[account.id])).rows[0].venue_id,newLocation);
  });

  await check('native owner write waits for audited disable and is denied after that decision commits',async()=>{
    const location=await venue('disabled owner'),account=await owner(location),blocker=await pool.connect(),pending=[];
    let decision,write;
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE business_ownership_audit IN SHARE MODE');
      const disable=observe(request('PATCH','/admin/business-users/'+account.id,{status:'disabled',expected_auth_version:0,
        reviewer_label:'Fictional native reviewer',reason:'Fictional access withdrawal'},firstAdmin.token));pending.push(disable);
      await waitForLocks('INSERT INTO business_ownership_audit%',1);
      const edit=observe(request('PATCH','/business/venue',{hours_display:'Must not save after disable'},account.token));pending.push(edit);
      await waitForLocks('SELECT venue_id, venue_name, tier, status, auth_version FROM business_users WHERE id=$1 FOR UPDATE%',1);
      await blocker.query('COMMIT');
      [decision,write]=await Promise.all([outcome(disable),outcome(edit)]);
    } finally { await cleanup(blocker,pending); }
    assert.equal(decision.status,200);assert.equal(write.status,403);
    assert.equal((await pool.query('SELECT hours_display FROM venues WHERE id=$1',[location])).rows[0].hours_display,null);
    assert.equal((await pool.query('SELECT auth_version FROM business_users WHERE id=$1',[account.id])).rows[0].auth_version,1);
  });

  for (const kind of ['version','token']) await check('native ownership approval rechecks admin '+kind+' revocation after its lock wait',async()=>{
    const reviewer=await admin('revoke_'+kind),location=await venue('revoked admin '+kind),account=await owner();
    const body=await preview(account,location,reviewer),blocker=await pool.connect(),pending=[];
    let result;
    try {
      await blocker.query('BEGIN');await blocker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[reviewer.id]);
      const grant=observe(approve(account,body,reviewer));pending.push(grant);
      await waitForLocks('SELECT id,role,auth_version,is_active,is_suspended FROM users WHERE id=$1 FOR UPDATE%',1);
      if(kind==='version')await blocker.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[reviewer.id]);
      else await blocker.query("INSERT INTO auth_revocations(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 day')",
        [crypto.createHash('sha256').update(reviewer.token).digest('hex'),reviewer.id]);
      await blocker.query('COMMIT'); result=await outcome(grant);
    } finally { await cleanup(blocker,pending); }
    assert.equal(result.status,401);
    const saved=(await pool.query('SELECT status,venue_id,auth_version FROM business_users WHERE id=$1',[account.id])).rows[0];
    assert.deepEqual(saved,{status:'pending',venue_id:null,auth_version:0});
    assert.equal((await pool.query('SELECT COUNT(*)::int n FROM business_ownership_audit WHERE business_user_id=$1',[account.id])).rows[0].n,0);
  });
};
