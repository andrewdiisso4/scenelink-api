'use strict';
// Explicit, offline-reviewed BSO pilot. Not a route, scheduler, migration or startup hook.
const {createHash,randomUUID}=require('node:crypto');
const sha=s=>createHash('sha256').update(s).digest('hex');
const pin='597fa4835ea0a769de07e14615a6333ae8dd1fe92bf86970590b7592cf195123';
const freeze=x=>{if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);} return x;};
const allowed=new WeakSet();
const must=(p,msg)=>{if(!p) throw Error(msg);};
function loadPacket(bytes) {
  must((typeof bytes==='string'||Buffer.isBuffer(bytes))&&sha(bytes)===pin,'Unreviewed event packet bytes');
  const {records}=JSON.parse(bytes);
  const out=freeze(records.map(r=>({title:r.title,category:r.category,venue_name:r.venue_name,date:r.date,
    start_time:r.start_time,source:r.source,external_id:r.external_id,source_url:r.source_url,event_url:r.event_url})));
  allowed.add(out); return out;
}
async function tx(pool,readonly,fn){
  const db=await pool.connect();
  try{
    await db.query(readonly?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
    await db.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'; SET LOCAL idle_in_transaction_session_timeout='15s'; SET LOCAL search_path=pg_catalog,public");
    const value=await fn(db); await db.query('COMMIT'); return value;
  }catch(e){try{await db.query('ROLLBACK');}catch{} throw e;}finally{db.release();}
}
async function inspect(db,rows,serverPin){
  must(allowed.has(rows),'Load the exact reviewed event packet');
  must(typeof serverPin==='string'&&/^[a-f0-9]{64}$/.test(serverPin),'Explicit target fingerprint required');
  const {rows:[target]}=await db.query(`SELECT current_database() db,current_user AS role,
    current_setting('server_version_num') AS version,
    to_char((CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date,'YYYY-MM-DD') AS today`);
  const {rows:venues}=await db.query(`SELECT id::text FROM public.venues WHERE
    lower(regexp_replace(name,'[^a-zA-Z0-9]','','g')) IN ('symphonyhall','bostonsymphonyhall')
    OR address ~* '^301[[:space:]]+massachusetts([[:space:]]|$)'`);
  must(venues.length===0,'Canonical venue may now exist; reassess linking before this unlinked publication');
  const results=[];
  for(const r of rows) {
    const {rows:matches}=await db.query(`SELECT id::text,title,category,venue_name,to_char(date,'YYYY-MM-DD') AS date,
      start_time,source,external_id,source_url,event_url,is_active,source_review_status,
      source_reviewed_at IS NOT NULL AS has_review,raw_json,venue_id::text,
      description,price,image_url,end_time,end_date,venue_slug,venue_neighborhood
      FROM public.events
      WHERE (source=$1 AND external_id=$2) OR source_url=$3 OR event_url=$3 OR (
      date=$4::date AND (lower(regexp_replace(coalesce(title,''),'[^a-zA-Z0-9]','','g')) LIKE '%holidaypops%')
      AND (start_time IS NULL OR coalesce(start_time,'') !~ '^[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?$' OR
           lpad(split_part(start_time,':',1),2,'0') || ':' || split_part(start_time,':',2)=left($5,5)))
      ORDER BY id`,[r.source,r.external_id,r.source_url,r.date,r.start_time]);
    if(!matches.length){must(r.date>=target.today,'Reviewed occurrence is past');results.push({action:'create',record:r});continue;}
    must(matches.length===1,'Ambiguous or duplicate organizer occurrence');
    const existing=matches[0];
    for(const [k,v] of Object.entries(r)) must(existing[k]===v,'Existing event differs from reviewed occurrence');
    for(const k of ['venue_id','venue_slug','venue_neighborhood','description','price','image_url','end_time','end_date']) must(existing[k]===null,'Existing occurrence has unreviewed fields');
    must(existing.is_active===true&&existing.has_review&&existing.source_review_status==='reviewed'&&existing.raw_json?.scenelink_org_packet===pin,'Existing occurrence was not created by this reviewed packet');
    const audit=await db.query(`SELECT count(*)::int AS n FROM public.event_source_reviews
      WHERE event_id=$1 AND source=$2 AND external_id=$3 AND source_url=$4 AND status='reviewed'`,
      [existing.id,r.source,r.external_id,r.source_url]);
    must(audit.rows[0].n===1,'Existing occurrence review audit differs');
    results.push({action:'already_applied',eventId:existing.id,record:r,originalPlan:existing.raw_json.scenelink_org_plan});
  }
  must(new Set(results.map(x=>x.action)).size===1,'Partial prior batch requires independent reconciliation');
  const targetId=sha(JSON.stringify({serverPin,db:target.db,role:target.role,version:target.version}));
  const plan={packetSha:pin,targetId,occurrences:results};
  return {...plan,planSha:sha(JSON.stringify(plan))};
}
function preview(pool,rows,serverPin){return tx(pool,true,db=>inspect(db,rows,serverPin));}
function apply(pool,rows,serverPin,planSha,operator){
  must(typeof planSha==='string'&&/^[a-f0-9]{64}$/.test(planSha),'Explicit reviewed plan digest required');
  must(typeof operator==='string'&&operator.trim()===operator&&operator.length>0&&operator.length<=100&&!/[\x00-\x1f\x7f]/.test(operator),'Operator identity required');
  return tx(pool,false,async db=>{
    await db.query('LOCK TABLE public.venues IN SHARE MODE');
    await db.query('LOCK TABLE public.events,public.event_source_reviews IN SHARE ROW EXCLUSIVE MODE');
    const plan=await inspect(db,rows,serverPin);
    if(plan.occurrences[0].action==='already_applied'){
      must(plan.occurrences.every(x=>x.originalPlan===planSha),'Replay requires original apply digest');
      return {planSha,newlyPublished:0,eventIds:plan.occurrences.map(x=>x.eventId)};
    }
    must(plan.planSha===planSha,'Publication plan differs from reviewed preview');
    const eventIds=[];
    for(const {record:r} of plan.occurrences){
      const id=randomUUID();
      await db.query(`INSERT INTO public.events(id,title,category,venue_name,date,start_time,source,
        external_id,source_url,event_url,is_active,source_review_status,raw_json)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,'unreviewed',$11::jsonb)`,
        [id,r.title,r.category,r.venue_name,r.date,r.start_time,r.source,r.external_id,r.source_url,r.event_url,
         JSON.stringify({scenelink_org_packet:pin,scenelink_org_plan:planSha,operator})]);
      await db.query(`INSERT INTO public.event_source_reviews(id,event_id,source,source_url,external_id,status)
        VALUES($1,$2,$3,$4,$5,'reviewed')`,[randomUUID(),id,r.source,r.source_url,r.external_id]);
      const result=await db.query(`UPDATE public.events SET is_active=true,source_review_status='reviewed',
          source_reviewed_at=clock_timestamp(),updated_at=clock_timestamp()
          WHERE id=$1 AND is_active=false AND source_review_status='unreviewed' RETURNING id::text`,[id]);
      must(result.rows.length===1&&result.rows[0].id===id,'Event verification failed');
      eventIds.push(id);
    }
    const after=await inspect(db,rows,serverPin);
    must(after.occurrences.every((x,i)=>x.action==='already_applied'&&x.eventId===eventIds[i]&&x.originalPlan===planSha),'Publication readback differs');
    return {planSha,newlyPublished:eventIds.length,eventIds};
  });
}
module.exports={loadPacket,preview,apply};
