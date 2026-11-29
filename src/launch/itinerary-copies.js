'use strict';

const { createHash, randomUUID } = require('node:crypto');
const H = require('./shared');
const { availableVenueSQL } = require('../services/venue-helpers');

function install({router,pool,secured,write,room,serialize,maxOptions}) {
  const endpoint = '/rooms/from-itinerary/:planId';
  async function source(db,me,id,lock=false) {
    const result = await db.query(`SELECT p.name,to_char(p.date,'YYYY-MM-DD') AS saved_date,
      CASE WHEN p.date >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date
            AND p.date < DATE '2101-01-01' THEN to_char(p.date,'YYYY-MM-DD') END AS event_date
      FROM plans p JOIN users u ON u.id=p.user_id
      WHERE p.id=$2 AND p.user_id=$1 AND ${H.actorSQL('u')}${lock?' FOR UPDATE OF p':''}`,[me,id]);
    if (!result.rows.length) throw new H.HttpError(404,'Itinerary unavailable');
    return result.rows[0];
  }
  async function existing(db,me,id,lock=false) {
    const result = await db.query('SELECT room_id FROM saved_itinerary_room_copies WHERE plan_id=$1',[id]);
    if (!result.rows.length) return null;
    const rid = result.rows[0].room_id;
    if (!rid) return {state:'deleted'};
    if (lock) await serialize(db,rid);
    try {
      await room(db,me,rid,{ownerOnly:true});
      return {state:'exists',room_id:rid};
    } catch (error) {
      if (!(error instanceof H.HttpError) || error.status!==404) throw error;
      // Could be deleted concurrently or restricted by canonical room policy.
      // Do not reveal roster, options, votes, or the restricted room identifier.
      return {state:'unavailable'};
    }
  }
  async function preview(db,me,id,head,lock=false) {
    const {rows} = await db.query(`WITH candidates AS (
      SELECT venue_id,0 AS origin,sort_order,created_at FROM plan_stops WHERE plan_id=$1
      UNION ALL SELECT venue_id,1 AS origin,0 AS sort_order,NULL::timestamptz FROM plan_venues WHERE plan_id=$1
    ), unique_venues AS (
      SELECT DISTINCT ON (venue_id) venue_id,origin,sort_order,created_at
      FROM candidates ORDER BY venue_id,origin,sort_order,created_at
    )
    SELECT v.id,v.name,u.origin,u.sort_order,u.created_at,(${availableVenueSQL('v')}) AS available
    FROM unique_venues u JOIN venues v ON v.id=u.venue_id
    ORDER BY v.id${lock?' FOR SHARE OF v':''}`,[id]);
    // Lock venue rows in UUID order, but preview the first occurrence of each
    // available venue in itinerary order. Room voting keeps its own sort order.
    rows.sort((a,b)=>a.origin-b.origin || a.sort_order-b.sort_order ||
      (a.origin? a.name.localeCompare(b.name,'en-US') : Number(a.created_at)-Number(b.created_at)) ||
      a.id.localeCompare(b.id));
    const available = rows.filter(row=>row.available);
    const options = available.slice(0,maxOptions).map(({id,name})=>({id,name}));
    let name = head.name.trim() || 'Saved itinerary';
    const name_shortened = name.length>100;
    if (name_shortened) name=[...name.slice(0,100)].filter(c=>!/^[\uD800-\uDFFF]$/.test(c)).join('').trimEnd();
    const value={name,name_shortened,event_date:head.event_date,date_omitted:!!head.saved_date&&!head.event_date,
      options,unavailable_count:rows.length-available.length,over_limit_count:available.length-options.length};
    // A preview is not an authorization token; ownership and current eligibility
    // are checked again under locks. Bind confirmation to exactly what is shown.
    const confirmation=createHash('sha256').update(JSON.stringify([me,id,value])).digest('hex');
    return {state:'preview',...value,confirmation};
  }
  router.get(endpoint,...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,id=H.id(req.params.planId,'itinerary');
    const head=await source(pool,me,id);
    res.json(await existing(pool,me,id) || await preview(pool,me,id,head));
  }));
  router.post(endpoint,...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,id=H.id(req.params.planId,'itinerary'),confirmation=req.body?.confirmation;
    if(typeof confirmation!=='string'||!/^[0-9a-f]{64}$/.test(confirmation))
      throw new H.HttpError(428,'Review this itinerary before copying.','ITINERARY_PREVIEW_REQUIRED');
    const result=await H.transaction(pool,async db=>{
      const head=await source(db,me,id,true);
      const prior=await existing(db,me,id,true);
      if(prior) {
        if(prior.state!=='exists') throw new H.HttpError(409,'This itinerary already had a copy; it cannot be reopened from here.','ITINERARY_COPY_UNAVAILABLE');
        return {room_id:prior.room_id,replayed:true};
      }
      const intended=await preview(db,me,id,head,true);
      if(intended.confirmation!==confirmation)
        throw new H.HttpError(409,'The itinerary or venue availability changed. Review the new preview.','ITINERARY_CHANGED');
      if(!intended.options.length)
        throw new H.HttpError(409,'No venues are currently available to copy.','ITINERARY_EMPTY');
      const rid=randomUUID();
      await db.query('INSERT INTO launch_rooms(id,owner_id,name,event_date) VALUES($1,$2,$3,$4)',
        [rid,me,intended.name,intended.event_date]);
      await db.query('INSERT INTO launch_room_options(room_id,venue_id,proposed_by) SELECT $1,unnest($2::uuid[]),$3',
        [rid,intended.options.map(v=>v.id),me]);
      await db.query('INSERT INTO saved_itinerary_room_copies(plan_id,room_id) VALUES($1,$2)',[id,rid]);
      return {room_id:rid,replayed:false};
    });
    res.status(result.replayed?200:201).json(result);
  }));
}
module.exports={install};
