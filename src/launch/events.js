'use strict';
// SceneLink attendance intent only. No payment, ticket inventory, capacity promise,
// provider request, or provider confirmation is created by these endpoints.
const H=require('./shared');
const {parseQuery, eventRecall, eventWindowSQL, eventMusicSQL, searchIndexed}=require('../services/ai-search');
const {EVENT_TODAY_SQL,EVENT_STILL_LISTED_SQL}=require('../services/event-calendar');
const {groupEventSlots, collapseRecurring}=require('../services/event-grouping');
const {safePublicHttps,availableVenueSQL}=require('../services/venue-helpers');
const {applyReviewedEventCoords}=require('../services/event-venue-coords');
const {eventVenuePhoto,publicEventPhoto,eventTileKind}=require('../services/event-photo');
const {publicProviderPhoto}=require('../services/event-image');
const Retention=require('../services/event-retention');
const {hiddenListingSQL}=require('../services/event-listing-filter');
const {buildEventIcs,nearbyBox}=require('../services/event-actions');
const {visibleDiscoveryHotSQL,discoverySchema}=require('../services/venue-duplicate-discovery');
const SOURCES=new Set(['official_venue','organizer','ticketmaster','eventbrite']);
const STATUSES=new Set(['going','interested','not_going']);
function PUBLIC_EVENT(e='e',v='v') {
  return `${e}.is_active IS TRUE AND ${e}.source_review_status='reviewed' AND ${e}.source_reviewed_at IS NOT NULL
    AND ${e}.source IN ('official_venue','organizer','ticketmaster','eventbrite')
    AND ${e}.source_url ~ '^https://[^[:space:]]+$' AND ${e}.date IS NOT NULL
    AND (${e}.venue_id IS NULL OR (${availableVenueSQL(v)}))
    AND ${hiddenListingSQL(e)}`;
}
// Counts deliberately exclude private RSVPs, private accounts, suspended/deleted users,
// seeded attendance metrics and individual identities. This is not venue attendance.
const EVENT_COLUMNS=`e.id,e.title,e.description,e.category,e.venue_id,
  CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END AS venue_name,
  CASE WHEN e.venue_id IS NOT NULL THEN v.slug ELSE e.venue_slug END AS venue_slug,
  CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END AS venue_neighborhood,
  e.image_url,to_char(e.date,'YYYY-MM-DD') AS date,e.start_time,e.end_time,e.price,
  e.is_featured,false AS is_live,NULL::numeric AS rating,e.created_at,e.updated_at,e.event_url,
  e.source,e.external_id,e.source_url,e.source_review_status,e.source_reviewed_at,
  v.lat AS venue_lat,v.lng AS venue_lng,e.attraction_key,to_jsonb(e)->>'attraction_name' AS attraction_name,e.event_class,
  COALESCE(v.lat,e.lat) AS lat,COALESCE(v.lng,e.lng) AS lng,
  CASE WHEN v.lat IS NOT NULL THEN 'venue' WHEN e.lat IS NOT NULL THEN 'provider_venue' ELSE NULL END AS location_source,
  (SELECT count(*)::int FROM event_rsvps er JOIN users attendee ON attendee.id=er.user_id
    WHERE er.event_id=e.id AND er.status='going' AND er.audience='public'
      AND attendee.is_active IS TRUE AND COALESCE(attendee.is_suspended,false)=false
      AND COALESCE((to_jsonb(attendee)->>'is_test_account')::boolean, false) IS NOT TRUE
      AND COALESCE(attendee.is_private,false)=false) AS attending_count,
  CASE WHEN v.id IS NOT NULL THEN to_jsonb(v) ELSE NULL END AS venue_photo_row`;
function safeURL(value) {
  return safePublicHttps(value);
}
function publicEvent(input) {
  const {venue_photo_row:venueRow,...rest}=input||{};
  const row=applyReviewedEventCoords(rest);
  // Prefer a Ticketmaster image when the provider supplied one on an allowed host.
  // Otherwise use the linked venue photo, then the branded tile.
  const providerPhoto=publicProviderPhoto(row.image_url,row.source);
  const venuePhoto=publicEventPhoto(eventVenuePhoto(venueRow));
  const event={...row,image_url:providerPhoto?providerPhoto.url:null,provider_photo:providerPhoto,venue_photo:venuePhoto,
    hero_photo:providerPhoto||venuePhoto,tile_kind:eventTileKind(row),
    url:'/events/'+row.id,event_url:safeURL(row.event_url),source_url:safeURL(row.source_url),
    my_rsvp:row.my_rsvp??null,my_rsvp_audience:row.my_rsvp_audience??null,my_rsvp_revision:row.my_rsvp_revision??null,
    attending_count_source:'public_scenelink_rsvps',rsvp_is_reservation:false,booking_status:'not_booked',
    booking:{status:safeURL(row.event_url)?'external_link':'not_available',url:safeURL(row.event_url),reservation_confirmed:false,requires_external_confirmation:true}};
  return event;
}
function calendarDate(value,name='date') {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new H.HttpError(400,'Invalid '+name);
  const d=new Date(value+'T12:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)throw new H.HttpError(400,'Invalid '+name);
  return value;
}
async function serialize(db,eventId,userId) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scenelink:event-rsvp:'+eventId+':'+userId]);
}
async function event(db,eventId,{lock=false,upcoming=false}={}) {
  const r=await db.query(`SELECT e.id,e.date FROM events e LEFT JOIN venues v ON v.id=e.venue_id
    WHERE e.id=$1 AND ${PUBLIC_EVENT()} ${upcoming?`AND ${EVENT_STILL_LISTED_SQL}`:''} ${lock?'FOR UPDATE OF e':''}`,[eventId]);
  if(!r.rows.length)throw new H.HttpError(404,'Event unavailable');
  return r.rows[0];
}
function install({router,pool,auth,write}) {
  const secured=[auth.requireAuth,H.noStore];
  const personal=`mine.status AS my_rsvp,mine.audience AS my_rsvp_audience,mine.revision AS my_rsvp_revision`;
  router.get('/events',auth.optionalAuth,H.noStore,H.wrap(async(req,res)=>{
    const values=[req.user?.id||null],conditions=[PUBLIC_EVENT()];
    const add=x=>{values.push(x);return '$'+values.length;};
    // Public lists never include ended listings, even if a client asks for them.
    conditions.push(EVENT_STILL_LISTED_SQL);
    if(req.query.date)conditions.push('e.date='+add(calendarDate(req.query.date))+'::date');
    if(req.query.venue_id)conditions.push('e.venue_id='+add(H.id(req.query.venue_id,'venue'))+'::uuid');
    if(req.query.category&&req.query.category!=='all')conditions.push('e.category ILIKE '+add('%'+H.like(H.text(req.query.category,'category',100))+'%'));
    if(req.query.is_featured==='true')conditions.push('e.is_featured IS TRUE');
    if(req.query.q){
      const parsed=parseQuery(H.text(req.query.q,'search',160));
      const indexed=await searchIndexed(pool);
      const recall=eventRecall(parsed, add, { vector: indexed.event });
      const windowSql=eventWindowSQL(parsed);
      if(recall.sql) conditions.push(recall.sql);
      else if(recall.neighborhoodSql) conditions.push(recall.neighborhoodSql);
      else if(!windowSql) conditions.push('FALSE');
      if(windowSql) conditions.push(windowSql);
      const musicSql=eventMusicSQL(parsed);
      if(musicSql) conditions.push(musicSql);
    }
    const limit=H.integer(req.query.limit,24,1,100),offset=H.integer(req.query.offset,0,0,100000,'offset');
    const join='FROM events e LEFT JOIN venues v ON v.id=e.venue_id LEFT JOIN event_rsvps mine ON mine.event_id=e.id AND mine.user_id=$1';
    if(req.query.group==='slots'){
      // Display grouping only: one card per attraction/venue/day with every slot's own link.
      const all=await pool.query(`SELECT ${EVENT_COLUMNS},${personal} ${join} WHERE ${conditions.join(' AND ')}
        ORDER BY e.date,e.start_time NULLS LAST,e.id LIMIT 3000`,values);
      const cards=collapseRecurring(groupEventSlots(all.rows.map(publicEvent)));
      const page=cards.slice(offset,offset+limit);
      return res.json({events:page,total:cards.length,total_listings:all.rows.length,grouped:'slots',limit,offset,has_more:offset+page.length<cards.length});
    }
    const venueKey=`COALESCE(e.venue_id::text, lower(btrim(COALESCE(CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END,''))))`;
    // The next DATE of each title at each venue is kept, and every performance on
    // that date is listed (e.g. Holiday Pops at 3:00 PM and 7:30 PM). Later dates of
    // a recurring listing stay folded; an exact repeat of the same start time counts once.
    const series = `lower(btrim(COALESCE(e.title,''))) AS series_title, ${venueKey} AS series_venue`;
    const matched = `SELECT ${EVENT_COLUMNS},${personal}, ${series} ${join} WHERE ${conditions.join(' AND ')}`;
    const nextDate = `SELECT m.*, min(m.date) OVER (PARTITION BY m.series_title, m.series_venue) AS series_first_date FROM (${matched}) m`;
    const performances = `SELECT DISTINCT ON (n.series_title, n.series_venue, n.start_time) * FROM (${nextDate}) n
      WHERE n.date = n.series_first_date
      ORDER BY n.series_title, n.series_venue, n.start_time NULLS LAST, n.id`;
    const count=await pool.query(`SELECT count(*)::int total FROM (${performances}) performances`,values);
    const r=await pool.query(`SELECT * FROM (${performances}) performances
      ORDER BY date, start_time NULLS LAST, id LIMIT ${add(limit)} OFFSET ${add(offset)}`,values);
    const stripSeries = ({series_title, series_venue, series_first_date, ...row}) => row;
    res.json({events:r.rows.map(row => publicEvent(stripSeries(row))),total:count.rows[0].total,limit,offset,has_more:offset+r.rows.length<count.rows[0].total});
  }));
  router.get('/events/rsvps/mine',...secured,H.wrap(async(req,res)=>{
    const limit=H.integer(req.query.limit,30,1,100),offset=H.integer(req.query.offset,0,0,100000,'offset');
    // A revoked/unreviewed event remains removable from one's own RSVP list without
    // disclosing the event's now-unpublished descriptive content.
    const r=await pool.query(`SELECT er.event_id,er.status,er.audience,er.revision,er.created_at,er.updated_at,
      COALESCE((${PUBLIC_EVENT()}),false) AS event_available,
      CASE WHEN ${PUBLIC_EVENT()} THEN e.title ELSE NULL END AS title,
      CASE WHEN ${PUBLIC_EVENT()} THEN to_char(e.date,'YYYY-MM-DD') ELSE NULL END AS date,
      CASE WHEN ${PUBLIC_EVENT()} THEN e.start_time ELSE NULL END AS start_time,
      CASE WHEN ${PUBLIC_EVENT()} THEN e.venue_id ELSE NULL END AS venue_id,
      CASE WHEN ${PUBLIC_EVENT()} THEN COALESCE(v.name,e.venue_name) ELSE NULL END AS venue_name,
      CASE WHEN ${PUBLIC_EVENT()} THEN v.neighborhood ELSE NULL END AS neighborhood,
      CASE WHEN ${PUBLIC_EVENT()} THEN e.category ELSE NULL END AS category
      FROM event_rsvps er JOIN events e ON e.id=er.event_id LEFT JOIN venues v ON v.id=e.venue_id
      WHERE er.user_id=$1 ORDER BY er.updated_at DESC,er.event_id LIMIT $2 OFFSET $3`,[req.user.id,limit+1,offset]);
    res.json({rsvps:r.rows.slice(0,limit).map(row=>({...row,rsvp_is_reservation:false,booking_status:'not_booked'})),has_more:r.rows.length>limit,offset});
  }));
  router.get('/events/follows/mine',...secured,H.wrap(async(req,res)=>{
    res.json({follows:await Retention.listFollows(pool,req.user.id)});
  }));
  router.put('/events/follows',...secured,write,H.wrap(async(req,res)=>{
    const b=req.body||{},kind=b.kind,target=H.text(b.target_key,'follow target',120,{required:true});
    if(!['venue','attraction'].includes(kind))throw new H.HttpError(400,'Follow a venue or an artist');
    if(kind==='venue')H.id(target,'venue');
    const follow=await Retention.followTarget(pool,req.user.id,kind,target,H.text(b.label,'follow label',200));
    res.json({follow,following:true});
  }));
  router.delete('/events/follows/:kind/:target',...secured,write,H.wrap(async(req,res)=>{
    const kind=req.params.kind,target=H.text(req.params.target,'follow target',120,{required:true});
    if(!['venue','attraction'].includes(kind))throw new H.HttpError(400,'Follow a venue or an artist');
    res.json({removed:await Retention.unfollowTarget(pool,req.user.id,kind,target),following:false});
  }));
  router.get('/events/:eventId/calendar.ics',auth.optionalAuth,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event');
    const r=await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE e.id=$1 AND ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL}`,[eventId]);
    if(!r.rows.length)throw new H.HttpError(404,'Event unavailable');
    const ics=buildEventIcs(publicEvent(r.rows[0]));
    if(!ics)throw new H.HttpError(404,'Event unavailable');
    res.setHeader('Content-Type','text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition','attachment; filename="scenelink-event.ics"');
    res.send(ics);
  }));
  router.get('/events/:eventId/nearby',auth.optionalAuth,H.noStore,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event');
    const r=await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE e.id=$1 AND ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL}`,[eventId]);
    if(!r.rows.length)throw new H.HttpError(404,'Event unavailable');
    const event=publicEvent(r.rows[0]);
    const box=nearbyBox(event);
    if(!box)return res.json({venues:[],event_id:eventId,located:false});
    const schema=await discoverySchema(pool).catch(()=>null);
    const venues=await pool.query(`SELECT v.id,v.slug,v.name,v.type,v.neighborhood,v.lat,v.lng
      FROM venues v WHERE ${availableVenueSQL('v')} AND ${visibleDiscoveryHotSQL('v', schema)}
        AND v.lat BETWEEN $1 AND $3 AND v.lng BETWEEN $2 AND $4
        AND lower(COALESCE(NULLIF(v.type,''), v.category, '')) = ANY($5::text[])
      ORDER BY ((v.lat-$6)*(v.lat-$6) + (v.lng-$7)*(v.lng-$7)), v.name, v.id LIMIT 8`,
      [box[0],box[1],box[2],box[3],['restaurant','dining','bar','pub','cafe','coffee','lounge','cocktail_bar'], Number(event.lat), Number(event.lng)]);
    res.json({event_id:eventId,located:true,venues:venues.rows.map(row=>({
      id:row.id,slug:row.slug,name:row.name,type:row.type||null,neighborhood:row.neighborhood||null,
      url:row.slug?'/venues/'+encodeURIComponent(row.slug):null
    }))});
  }));
  router.get('/events/:eventId',auth.optionalAuth,H.noStore,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event');
    const r=await pool.query(`SELECT ${EVENT_COLUMNS},${personal} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      LEFT JOIN event_rsvps mine ON mine.event_id=e.id AND mine.user_id=$1 WHERE e.id=$2 AND ${PUBLIC_EVENT()}`,[req.user?.id||null,eventId]);
    if(!r.rows.length)throw new H.HttpError(404,'Event unavailable');
    const one=publicEvent(r.rows[0]);
    const today=(await pool.query(`SELECT to_char(${EVENT_TODAY_SQL},'YYYY-MM-DD') AS day`)).rows[0].day;
    const still=(await pool.query(`SELECT ${EVENT_STILL_LISTED_SQL} AS listed FROM events e WHERE e.id=$1`,[eventId])).rows[0];
    one.ended=String(one.date||'')<today || !(still && still.listed);
    one.friends_going=[];
    if(req.user?.id){
      const friends=await pool.query(`SELECT u.id,u.username,u.display_name,u.avatar_url
        FROM event_rsvps er JOIN users u ON u.id=er.user_id
        WHERE er.event_id=$2 AND er.status='going' AND er.audience='public'
          AND u.id<>$1 AND ${H.actorSQL('u','$1')} AND ${H.friendSQL('u.id','$1')}
        ORDER BY lower(u.display_name),u.id LIMIT 12`,[req.user.id,eventId]);
      one.friends_going=friends.rows;
      Object.assign(one,await Retention.membership(pool,req.user.id,one).catch(()=>({following_venue:false,following_attraction:false,reminder_enabled:false})));
    }
    if(req.query.with_slots!=='1')return res.json({event:one});
    // Sibling time slots of the same listing on the same day (same grouping rule as the list).
    const sib=await pool.query(`SELECT ${EVENT_COLUMNS},${personal} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      LEFT JOIN event_rsvps mine ON mine.event_id=e.id AND mine.user_id=$1
      WHERE ${PUBLIC_EVENT()} AND e.date=$2::date AND lower(e.title)=lower($3)
      ORDER BY e.start_time NULLS LAST,e.id LIMIT 60`,[req.user?.id||null,one.date,one.title]);
    const card=groupEventSlots(sib.rows.map(publicEvent)).find(c=>c.slots.some(slot=>slot.id===one.id));
    res.json({event:card&&card.grouped?{...one,grouped:true,slot_count:card.slot_count,slots:card.slots}:{...one,grouped:false,slot_count:1,slots:card?card.slots:[]}});
  }));
  router.put('/events/:eventId/rsvp',...secured,write,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event'),me=req.user.id,b=req.body||{};
    if(!STATUSES.has(b.status))throw new H.HttpError(400,'Choose going, interested, or not_going');
    if(b.audience!==undefined&&!['private','public'].includes(b.audience))throw new H.HttpError(400,'RSVP audience must be private or public');
    const expectedRevision=b.revision===undefined?undefined:H.integer(b.revision,undefined,0,2147483647,'revision');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,eventId,me);await event(db,eventId,{lock:true,upcoming:true});
      const old=(await db.query('SELECT * FROM event_rsvps WHERE event_id=$1 AND user_id=$2 FOR UPDATE',[eventId,me])).rows[0];
      const audience=b.audience??old?.audience??'private';
      // Identical retries do not advance revisions or inflate counts.
      if(old?.status===b.status&&old.audience===audience)return {rsvp:old,replayed:true};
      if(expectedRevision!==undefined&&expectedRevision!==(old?.revision??0))throw new H.HttpError(409,'Your RSVP changed. Refresh before trying again.','STALE_RSVP');
      const r=await db.query(`INSERT INTO event_rsvps(event_id,user_id,status,audience) VALUES($1,$2,$3,$4)
        ON CONFLICT(event_id,user_id) DO UPDATE SET status=EXCLUDED.status,audience=EXCLUDED.audience,revision=event_rsvps.revision+1,updated_at=clock_timestamp()
        RETURNING event_id,status,audience,revision,created_at,updated_at`,[eventId,me,b.status,audience]);
      return {rsvp:r.rows[0],replayed:false};
    });
    if(!result.replayed&&(result.rsvp.status==='going'||result.rsvp.status==='interested'))await Retention.enableReminder(pool,me,eventId).catch(()=>{});
    delete result.rsvp.user_id;
    res.json({...result,my_rsvp:result.rsvp.status,my_rsvp_audience:result.rsvp.audience,my_rsvp_revision:result.rsvp.revision,rsvp_is_reservation:false,booking_status:'not_booked'});
  }));
  router.put('/events/:eventId/reminder',...secured,write,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event'),enabled=req.body?.enabled!==false;
    await event(pool,eventId,{upcoming:true});
    await Retention.setReminder(pool,req.user.id,eventId,enabled);
    res.json({event_id:eventId,reminder_enabled:enabled});
  }));
  router.delete('/events/:eventId/rsvp',...secured,write,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event');
    const removed=await H.transaction(pool,async db=>{
      await serialize(db,eventId,req.user.id);
      const r=await db.query('DELETE FROM event_rsvps WHERE event_id=$1 AND user_id=$2 RETURNING event_id',[eventId,req.user.id]);return r.rows.length>0;
    });
    res.json({removed,my_rsvp:null,my_rsvp_audience:null,my_rsvp_revision:null,rsvp_is_reservation:false,booking_status:'not_booked'});
  }));
  // Source review is an explicit operator action, never inferred from a link or seed.
  // Store an append-only review trail and leave all legacy events unreviewed by default.
  router.put('/admin/events/:eventId/source-review',auth.requireAdmin,H.noStore,H.wrap(async(req,res)=>{
    const eventId=H.id(req.params.eventId,'event'),b=req.body||{};
    if(!SOURCES.has(b.source)||!['reviewed','rejected','unreviewed'].includes(b.status))throw new H.HttpError(400,'Choose a supported source and review status');
    const url=safeURL(b.source_url);if(!url)throw new H.HttpError(400,'Provide the official source URL');
    const externalId=H.text(b.external_id,'source identifier',300)||null;
    await H.transaction(pool,async db=>{
      const old=await db.query('SELECT id FROM events WHERE id=$1 FOR UPDATE',[eventId]);if(!old.rows.length)throw new H.HttpError(404,'Event unavailable');
      await db.query(`INSERT INTO event_source_reviews(event_id,reviewer_id,source,source_url,external_id,status) VALUES($1,$2,$3,$4,$5,$6)`,[eventId,req.user?.id||null,b.source,url,externalId,b.status]);
      await db.query(`UPDATE events SET source=$2,source_url=$3,external_id=$4,source_review_status=$5,source_reviewed_at=clock_timestamp(),source_reviewed_by=$6,updated_at=clock_timestamp() WHERE id=$1`,[eventId,b.source,url,externalId,b.status,req.user?.id||null]);
    });
    res.json({ok:true,event_id:eventId,source_review_status:b.status,provider_verified:false,reservation_confirmed:false});
  }));
}
module.exports={install,PUBLIC_EVENT,EVENT_COLUMNS,publicEvent,safeURL,calendarDate,SOURCES,STATUSES};
