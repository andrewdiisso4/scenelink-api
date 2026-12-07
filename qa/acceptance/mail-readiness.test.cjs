'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');
const {installGate,issueCookie,COOKIE,TTL} = require('./gate.cjs');
const {MAIL_READINESS_PATH,readMailReadiness,installMailReadiness} = require('./mail-readiness.cjs');

const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const secrets = ['private-fixture-password-hash','private-token-hash','private-recipient@example.invalid',
  'e'.repeat(32),'f'.repeat(32),'c'.repeat(64),'re_private_fixture_key',id(1)];

async function fixture(t) {
  const db = await PGlite.create();
  t.after(() => db.close());
  const config = {databaseName:(await db.query('SELECT current_database() AS name')).rows[0].name,
    environmentId:'scenelink-release-qa-20261123',binding:'c'.repeat(64),
    accessSecret:'synthetic-gate-secret-for-private-readiness-tests'};
  await db.exec(`CREATE TABLE scenelink_acceptance_environment(
    singleton boolean,environment_id text,target_binding text,fixtures_seeded boolean);
    CREATE TABLE scenelink_acceptance_mail_attempt(run_id text PRIMARY KEY,claimed_at timestamptz NOT NULL);
    CREATE TABLE users(id uuid PRIMARY KEY,email text,is_active boolean,is_suspended boolean,
      email_verified_at timestamptz,verified_email text,password_hash text);
    CREATE TABLE email_verification_tokens(token_hash text PRIMARY KEY,user_id uuid,email text,
      created_at timestamptz,expires_at timestamptz,consumed_at timestamptz);`);
  await db.query('INSERT INTO scenelink_acceptance_environment VALUES(true,$1,$2,true)',[config.environmentId,config.binding]);
  await db.query("INSERT INTO users VALUES($1,'info@scenelink.app',true,false,NULL,NULL,$3),($2,$4,true,false,NULL,NULL,$3)",
    [id(1),id(2),secrets[0],secrets[2]]);
  await db.query("INSERT INTO scenelink_acceptance_mail_attempt VALUES($1,'2026-01-01T12:00:00Z'),($2,'2026-01-02T12:00:00Z')",[secrets[3],secrets[4]]);
  await db.query(`INSERT INTO email_verification_tokens VALUES
    ('private-token-hash-a',$1,'info@scenelink.app',NOW()-INTERVAL '10 seconds',NOW()+INTERVAL '1 hour',NULL),
    ('private-token-hash-b',$1,'info@scenelink.app',NOW()-INTERVAL '2 minutes',NOW()+INTERVAL '1 hour',NOW()),
    ('private-token-hash-c',$1,'info@scenelink.app',NOW()-INTERVAL '2 hours',NOW()-INTERVAL '1 hour',NULL),
    ('private-token-hash-d',$2,$3,NOW(),NOW()+INTERVAL '1 hour',NULL)`,[id(1),id(2),secrets[2]]);
  const state = {connections:0,releases:0,queries:[],readOnlyChecks:0};
  const pool = {async connect() {
    state.connections++;
    return {async query(query) {
      state.queries.push(query.text);
      assert.equal(query.query_timeout,4000);
      assert.doesNotMatch(query.text,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COPY|CALL|EXECUTE)\b/i);
      if (query.text.startsWith('SELECT current_database()')) {
        assert.equal((await db.query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on');
        assert.equal((await db.query('SHOW transaction_isolation')).rows[0].transaction_isolation,'repeatable read');
        state.readOnlyChecks++;
      }
      const result = await db.query(query.text,query.values);
      // Extra driver/result fields must never be serialized by the diagnostic.
      for (const item of result.rows) Object.assign(item,{email:secrets[2],password_hash:secrets[0],
        token_hash:secrets[1],run_id:secrets[3],provider_key:secrets[6],private_id:id(1)});
      return result;
    },release() { state.releases++; }};
  }};
  const snapshot = async () => {
    const names=(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r=>r.tablename);
    return Promise.all(names.map(async name=>[name,(await db.query('SELECT * FROM '+name+' ORDER BY 1')).rows]));
  };
  return {db,config,state,pool,snapshot};
}

async function serve(t, config, pool) {
  const app=express();
  installGate(app,config);
  installMailReadiness(app,config,pool);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  config.origin='http://127.0.0.1:'+server.address().port;
  return (suffix='',options={})=>fetch(config.origin+MAIL_READINESS_PATH+suffix,{...options,redirect:'manual'});
}

function assertPrivate(result) {
  const serialized=JSON.stringify(result);
  for (const secret of [...secrets,'info@scenelink.app']) assert(!serialized.includes(secret), 'No private fixture value in response');
  assert.deepEqual(Object.keys(result).sort(),['database','ledger','recipient','verificationTokens']);
  assert.deepEqual(Object.keys(result.database).sort(),['fixturesSeeded','markerMatches','markerPresent','matchesExpected']);
  assert.deepEqual(Object.keys(result.ledger).sort(),['firstClaimAt','latestClaimAt','present','priorClaims']);
  assert.deepEqual(Object.keys(result.recipient).sort(),['activeNonsuspendedAccounts','eligiblePasswordAccounts','matchingAccounts','tablePresent','verifiedAccounts']);
  assert.deepEqual(Object.keys(result.verificationTokens).sort(),['issuedLast60Seconds','issuedLastHour','latestIssuedAt','tablePresent','unconsumedUnexpired']);
}

test('real SQL returns only fixed-recipient aggregates in a read-only snapshot without changing any table',async t=>{
  const f=await fixture(t), before=await f.snapshot();
  const result=await readMailReadiness(f.pool,f.config);
  assert.deepEqual(result.database,{matchesExpected:true,markerPresent:true,markerMatches:true,fixturesSeeded:true});
  assert.deepEqual(result.ledger,{present:true,priorClaims:2,firstClaimAt:'2026-01-01T12:00:00.000Z',latestClaimAt:'2026-01-02T12:00:00.000Z'});
  assert.deepEqual(result.recipient,{tablePresent:true,matchingAccounts:1,activeNonsuspendedAccounts:1,verifiedAccounts:0,eligiblePasswordAccounts:1});
  assert.equal(result.verificationTokens.issuedLastHour,2);
  assert.equal(result.verificationTokens.issuedLast60Seconds,1);
  assert.equal(result.verificationTokens.unconsumedUnexpired,1);
  assert.match(result.verificationTokens.latestIssuedAt,/^\d{4}-\d\d-\d\dT/);
  assertPrivate(result);
  assert.deepEqual(await f.snapshot(),before);
  assert.equal(f.state.readOnlyChecks,1);assert.equal(f.state.connections,1);assert.equal(f.state.releases,1);
});

test('existing HTTP gate rejects unauthenticated, expired, tampered and cross-site probes before database access',async t=>{
  const f=await fixture(t), request=await serve(t,f.config,f.pool);
  const cookie=COOKIE+'='+issueCookie(f.config);
  const cases=[
    [{},401],
    [{Cookie:COOKIE+'='+issueCookie(f.config,Date.now()-(TTL+1)*1000)},401],
    [{Cookie:cookie+'x'},401],
    [{Cookie:cookie,Origin:'https://foreign.example.invalid'},403],
    [{Cookie:cookie,'Sec-Fetch-Site':'cross-site'},403]
  ];
  for (const [headers,status] of cases) assert.equal((await request('',{headers})).status,status);
  assert.equal(f.state.connections,0);assert.deepEqual(f.state.queries,[]);
  for (const [suffix,options] of [['?email='+encodeURIComponent(secrets[2]),{}],['/',{}],['',{method:'HEAD'}]]) {
    assert.equal((await request(suffix,{...options,headers:{Cookie:cookie}})).status,404);
  }
  assert.equal(f.state.connections,0,'No request input may select diagnostic scope');
  const response=await request('',{headers:{Cookie:cookie,Origin:f.config.origin}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.equal(response.headers.get('x-scenelink-acceptance'),'synthetic-only');
  assertPrivate(await response.json());
});

test('missing ledger and application tables stay absent with unknown counts and no DDL',async t=>{
  const f=await fixture(t);
  await f.db.exec('DROP TABLE scenelink_acceptance_mail_attempt');
  let before=await f.snapshot(), result=await readMailReadiness(f.pool,f.config);
  assert.deepEqual(result.ledger,{present:false,priorClaims:null,firstClaimAt:null,latestClaimAt:null});
  assert.equal(result.recipient.matchingAccounts,1);
  assert(!f.state.queries.some(q=>q.includes('FROM public.scenelink_acceptance_mail_attempt')));
  assert.deepEqual(await f.snapshot(),before);
  await f.db.exec('DROP TABLE email_verification_tokens; DROP TABLE users');
  before=await f.snapshot();f.state.queries.length=0;
  result=await readMailReadiness(f.pool,f.config);
  assert.equal(result.recipient.tablePresent,false);assert.equal(result.recipient.matchingAccounts,null);
  assert.equal(result.verificationTokens.tablePresent,false);assert.equal(result.verificationTokens.issuedLastHour,null);
  assert(!f.state.queries.some(q=>q.includes('FROM public.users')||q.includes('FROM public.email_verification_tokens')));
  assert.deepEqual(await f.snapshot(),before);assertPrivate(result);
});

test('wrong database, marker binding, incomplete fixtures and absent marker block all account and ledger reads',async t=>{
  const f=await fixture(t);
  const blocked=async config=>{
    const before=await f.snapshot();f.state.queries.length=0;
    const result=await readMailReadiness(f.pool,config);
    assert.equal(result.ledger.priorClaims,null);assert.equal(result.recipient.matchingAccounts,null);
    assert(!f.state.queries.some(q=>/FROM public\.(users|email_verification_tokens|scenelink_acceptance_mail_attempt)/.test(q)));
    assert.deepEqual(await f.snapshot(),before);assertPrivate(result);return result;
  };
  assert.equal((await blocked({...f.config,databaseName:'unrelated_database'})).database.matchesExpected,false);
  assert.equal((await blocked({...f.config,binding:'wrong-private-binding'})).database.markerMatches,false);
  await f.db.exec('UPDATE scenelink_acceptance_environment SET fixtures_seeded=false');
  assert.equal((await blocked(f.config)).database.fixturesSeeded,false);
  await f.db.exec('DROP TABLE scenelink_acceptance_environment');
  assert.equal((await blocked(f.config)).database.markerPresent,false);
  const request=await serve(t,f.config,f.pool);
  assert.equal((await request('',{headers:{Cookie:COOKIE+'='+issueCookie(f.config)}})).status,503);
});

test('recipient counts distinguish absence, duplicate case variants, verified, suspended, inactive and passwordless accounts',async t=>{
  const f=await fixture(t);
  await f.db.exec('DELETE FROM email_verification_tokens; DELETE FROM users');
  let result=await readMailReadiness(f.pool,f.config);
  assert.equal(result.recipient.matchingAccounts,0);assert.equal(result.recipient.eligiblePasswordAccounts,0);
  await f.db.query(`INSERT INTO users VALUES
    ($1,'info@scenelink.app',true,false,NULL,NULL,$6),
    ($2,'INFO@scenelink.app',true,false,NOW(),'info@scenelink.app',$6),
    ($3,'info@scenelink.app',false,false,NULL,NULL,$6),
    ($4,'info@scenelink.app',true,true,NULL,NULL,$6),
    ($5,'info@scenelink.app',true,false,NULL,NULL,NULL)`,[id(1),id(2),id(3),id(4),id(5),secrets[0]]);
  result=await readMailReadiness(f.pool,f.config);
  assert.deepEqual(result.recipient,{tablePresent:true,matchingAccounts:5,activeNonsuspendedAccounts:3,verifiedAccounts:1,eligiblePasswordAccounts:1});
  assert.equal(Object.hasOwn(result,'ready'),false,'Counts must not present duplicate eligibility as overall readiness');
  assertPrivate(result);
});

test('database errors are redacted, transactions roll back and clients release without leaking partial aggregates',async t=>{
  const queries=[],state={releases:0};
  const config={environmentId:'scenelink-release-qa-20261123',accessSecret:'synthetic-private-gate-secret-for-failure-test'};
  const pool={async connect(){return {async query({text}){
    queries.push(text);
    if(text.startsWith('SELECT'))throw Error('private SQL with '+secrets.join(' '));
    return {rows:[]};
  },release(discard){assert.equal(discard,false);state.releases++;}};}};
  const request=await serve(t,config,pool);
  const response=await request('',{headers:{Cookie:COOKIE+'='+issueCookie(config)}});
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:'Mail readiness check unavailable',code:'ACCEPTANCE_MAIL_READINESS_UNAVAILABLE'});
  assert.equal(queries.at(-1),'ROLLBACK');assert.equal(state.releases,1);
});

test('an ambiguous BEGIN failure discards the client instead of returning uncertain transaction state to the pool',async()=>{
  const queries=[],released=[];
  const pool={async connect(){return {async query({text}){
    queries.push(text);throw Error('synthetic BEGIN timeout');
  },release(discard){released.push(discard);}};}};
  await assert.rejects(readMailReadiness(pool,{}),/synthetic BEGIN timeout/);
  assert.deepEqual(queries,['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY']);
  assert.deepEqual(released,[true]);
});
