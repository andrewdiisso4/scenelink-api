'use strict';
/* Social graph: one-way follows (private accounts approve requests), Beli-style
   personal venue rankings with taste match, 24-hour "out tonight" statuses and
   the profile summary that ties them together. Every read is permission-filtered
   with the same SQL privacy policy as posts, check-ins and profiles. */
const H=require('./shared');
const Ranks=require('./ranks');
const TIERS={loved:[10,6.7],fine:[6.6,3.4],disliked:[3.3,0]};
const TIER_ORDER=`CASE r.tier WHEN 'loved' THEN 0 WHEN 'fine' THEN 1 ELSE 2 END`;
const MIN_COMMON=3;
const VENUE_OK=`v.is_active IS TRUE`;
function tierScore(tier,index,count){
  const [hi,lo]=TIERS[tier];if(count<=1)return hi;
  return Math.round((hi-(hi-lo)*(index/(count-1)))*10)/10;
}
// Beli-style match: identical scores on shared places => 100, 5 points apart on
// average => 0, opposite ends => -100. Needs MIN_COMMON shared places.
function tasteMatch(pairs){
  if(!Array.isArray(pairs)||pairs.length<MIN_COMMON)return null;
  const mean=pairs.reduce((s,[a,b])=>s+Math.abs(Number(a)-Number(b)),0)/pairs.length;
  return Math.max(-100,Math.min(100,Math.round(100*(1-mean/5))));
}
function tier(value){if(!Object.prototype.hasOwnProperty.call(TIERS,value))throw new H.HttpError(400,'Choose loved, fine or disliked');return value;}
const USER=`u.id,u.username,u.display_name,u.avatar_url`;
const VENUE=`v.id AS venue_id,v.name AS venue_name,v.slug AS venue_slug,v.neighborhood AS venue_neighborhood,COALESCE(v.category,v.type) AS venue_category,v.cuisine AS venue_cuisine`;
async function target(db,me,identifier){
  let value=H.text(identifier,'user',80,{required:true});
  if(value==='me'){if(!me)throw new H.HttpError(401,'Sign in to view your profile');value=me;}
  const r=await db.query(`SELECT ${USER},u.is_private,${H.profileSQL('u','$1')} AS can_view FROM users u
    WHERE ${H.UUID.test(value)?'u.id=$2':'lower(u.username)=lower($2)'} AND ${H.actorSQL('u','$1')} LIMIT 1`,[me,value]);
  if(!r.rows.length)throw new H.HttpError(404,'User unavailable');return r.rows[0];
}
async function venueExists(db,vid){
  const v=await db.query("SELECT id FROM venues WHERE id=$1 AND is_active IS TRUE AND COALESCE(business_status,'') NOT ILIKE 'CLOSED%' AND lower(COALESCE(business_status,'')) NOT IN ('temporarily_closed','permanently_closed')",[vid]);
  if(!v.rows.length)throw new H.HttpError(404,'Venue unavailable');
}
async function renormalize(db,me,t){
  const [hi,lo]=TIERS[t];
  await db.query(`WITH o AS (SELECT venue_id,(row_number() OVER (ORDER BY position,updated_at DESC,venue_id))-1 AS i,count(*) OVER () AS n
      FROM venue_rankings WHERE user_id=$1 AND tier=$2)
    UPDATE venue_rankings r SET position=o.i,score=CASE WHEN o.n<=1 THEN $3::numeric ELSE round(($3::numeric-($3::numeric-$4::numeric)*o.i::numeric/(o.n-1))::numeric,1) END
    FROM o WHERE r.user_id=$1 AND r.venue_id=o.venue_id`,[me,t,hi,lo]);
}
const visibleRanking=(r='r')=>`(${H.audienceSQL(r+'.user_id',r+'.audience')})`;
async function matchFor(db,me,other){
  if(!me||me===other)return null;
  const r=await db.query(`SELECT a.score AS mine,r.score AS theirs FROM venue_rankings a JOIN venue_rankings r ON r.venue_id=a.venue_id AND r.user_id=$2
    JOIN venues v ON v.id=a.venue_id AND ${VENUE_OK} WHERE a.user_id=$1 AND ${visibleRanking('r')}`,[me,other]);
  const pairs=r.rows.map(x=>[x.mine,x.theirs]);
  return{score:tasteMatch(pairs),common:pairs.length,needed:MIN_COMMON};
}
function install({router,pool,auth,write}){
  const secured=[auth.requireAuth,H.noStore],open=[auth.optionalAuth,H.noStore];
  // ── Follow graph ──────────────────────────────────────────────────────
  router.get('/follows/requests',...secured,H.wrap(async(req,res)=>{
    const r=await pool.query(`SELECT ${USER},f.created_at FROM user_follows f JOIN users u ON u.id=f.follower_id
      WHERE f.followee_id=$1 AND f.status='pending' AND ${H.actorSQL()} ORDER BY f.created_at DESC,u.id LIMIT 200`,[req.user.id]);
    res.json({requests:r.rows});
  }));
  router.get('/follows/suggestions',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,limit=H.integer(req.query.limit,10,1,30);
    const edge=(x,y)=>`(EXISTS(SELECT 1 FROM user_follows e WHERE e.follower_id=${x} AND e.followee_id=${y} AND e.status='accepted')
      OR EXISTS(SELECT 1 FROM friendships f WHERE f.status='accepted' AND f.user_a_id=LEAST(${x},${y}) AND f.user_b_id=GREATEST(${x},${y})))`;
    const r=await pool.query(`WITH mine AS (
        SELECT followee_id AS id FROM user_follows WHERE follower_id=$1 AND status='accepted'
        UNION SELECT CASE WHEN f.user_a_id=$1 THEN f.user_b_id ELSE f.user_a_id END FROM friendships f WHERE f.status='accepted' AND (f.user_a_id=$1 OR f.user_b_id=$1)
      ), cand AS (
        SELECT ${USER},u.created_at FROM users u WHERE u.id<>$1 AND ${H.actorSQL()} AND u.discoverable IS TRUE AND u.is_private IS FALSE
          AND u.email NOT LIKE 'seed_reviewer_%@scenelink.app' AND u.id NOT IN (SELECT id FROM mine)
          AND NOT EXISTS(SELECT 1 FROM user_follows x WHERE x.follower_id=$1 AND x.followee_id=u.id)
          AND NOT EXISTS(SELECT 1 FROM friendships p WHERE p.user_a_id=LEAST(u.id,$1::uuid) AND p.user_b_id=GREATEST(u.id,$1::uuid) AND p.status='pending')
      ) SELECT c.*,
        (SELECT count(*)::int FROM mine m JOIN users mu ON mu.id=m.id WHERE ${H.actorSQL('mu')} AND ${edge('m.id','c.id')}) AS mutual_count,
        (SELECT mu.display_name FROM mine m JOIN users mu ON mu.id=m.id WHERE ${H.actorSQL('mu')} AND ${edge('m.id','c.id')} ORDER BY lower(mu.display_name),mu.id LIMIT 1) AS mutual_name,
        (SELECT count(*)::int FROM venue_rankings a JOIN venue_rankings b ON b.venue_id=a.venue_id AND b.user_id=c.id AND b.audience='public' WHERE a.user_id=$1) AS shared_rankings,
        (SELECT count(*)::int FROM venue_rankings z WHERE z.user_id=c.id AND z.audience='public') AS public_rankings,
        (SELECT count(*)::int FROM user_follows g WHERE g.followee_id=c.id AND g.status='accepted') AS follower_count
      FROM cand c ORDER BY mutual_count DESC,shared_rankings DESC,public_rankings DESC,follower_count DESC,c.created_at DESC,c.id LIMIT $2`,[me,limit]);
    res.json({suggestions:r.rows.map(x=>({...x,reason:x.mutual_count>0?('Followed by '+(x.mutual_name||'someone you know')+(x.mutual_count>1?' + '+(x.mutual_count-1)+' more':'')):
      x.shared_rankings>0?('You both ranked '+x.shared_rankings+' place'+(x.shared_rankings===1?'':'s')):
      x.public_rankings>0?(x.public_rankings+' ranked place'+(x.public_rankings===1?'':'s')):'New on SceneLink'}))});
  }));
  router.get('/follows/:identifier/:list(followers|following)',...open,H.wrap(async(req,res)=>{
    const me=req.user?.id||null,t=await target(pool,me,req.params.identifier),limit=H.integer(req.query.limit,30,1,100),offset=H.integer(req.query.offset,0,0,10000,'offset');
    if(!t.can_view)throw new H.HttpError(403,'This account is private. Follow to see who they follow.','PRIVATE_ACCOUNT');
    const followers=req.params.list==='followers';
    const r=await pool.query(`SELECT ${USER},f.created_at AS followed_at,
      (SELECT status FROM user_follows mf WHERE mf.follower_id=$1::uuid AND mf.followee_id=u.id) AS my_follow_status
      FROM user_follows f JOIN users u ON u.id=${followers?'f.follower_id':'f.followee_id'}
      WHERE ${followers?'f.followee_id':'f.follower_id'}=$2 AND f.status='accepted' AND ${H.actorSQL('u','$1')}
      ORDER BY f.created_at DESC,u.id LIMIT $3 OFFSET $4`,[me,t.id,limit+1,offset]);
    res.json({users:r.rows.slice(0,limit),has_more:r.rows.length>limit,offset});
  }));
  router.post('/follows/requests/:identifier/:action(accept|decline)',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,other=H.id(req.params.identifier,'user'),accept=req.params.action==='accept';
    const out=await H.transaction(pool,async db=>{
      await H.relation(db,me,other,{lock:true});
      const r=await db.query("SELECT status FROM user_follows WHERE follower_id=$1 AND followee_id=$2 FOR UPDATE",[other,me]);
      if(!r.rows.length)throw new H.HttpError(404,'Follow request unavailable');
      await db.query("DELETE FROM notifications WHERE user_id=$1 AND actor_id=$2 AND type='follow_request'",[me,other]);
      if(r.rows[0].status==='accepted')return{status:'accepted',already:true};
      if(!accept){await db.query('DELETE FROM user_follows WHERE follower_id=$1 AND followee_id=$2',[other,me]);return{status:null};}
      await db.query("UPDATE user_follows SET status='accepted',accepted_at=NOW() WHERE follower_id=$1 AND followee_id=$2",[other,me]);
      await H.notify(db,other,me,'follow_accepted','user',me);
      return{status:'accepted'};
    });res.json(out);
  }));
  router.delete('/follows/followers/:identifier',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,other=H.id(req.params.identifier,'user');
    await H.transaction(pool,async db=>{await H.lockPair(db,me,other);
      const r=await db.query('DELETE FROM user_follows WHERE follower_id=$1 AND followee_id=$2 RETURNING status',[other,me]);
      if(!r.rows.length)throw new H.HttpError(404,'Follower unavailable');});
    res.json({removed:true,user_id:other});
  }));
  router.post('/follows/:identifier',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,other=H.id(req.params.identifier,'user');if(me===other)throw new H.HttpError(400,'You cannot follow yourself');
    const out=await H.transaction(pool,async db=>{
      const u=await H.relation(db,me,other,{lock:true});
      const old=(await db.query('SELECT status FROM user_follows WHERE follower_id=$1 AND followee_id=$2 FOR UPDATE',[me,other])).rows[0];
      const status=u.is_private&&!u.is_friend?'pending':'accepted';
      if(old&&(old.status==='accepted'||old.status===status))return{status:old.status,already:true};
      if(old)await db.query("UPDATE user_follows SET status='accepted',accepted_at=NOW() WHERE follower_id=$1 AND followee_id=$2",[me,other]);
      else await db.query("INSERT INTO user_follows(follower_id,followee_id,status,accepted_at) VALUES($1,$2,$3,CASE WHEN $3='accepted' THEN NOW() END)",[me,other,status]);
      // One live follow notification per pair, even if someone toggles follow repeatedly.
      await db.query("DELETE FROM notifications WHERE user_id=$1 AND actor_id=$2 AND type IN ('follow','follow_request')",[other,me]);
      await H.notify(db,other,me,status==='accepted'?'follow':'follow_request','user',me);
      return{status};
    });res.status(out.already?200:201).json({...out,user_id:other});
  }));
  router.delete('/follows/:identifier',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,other=H.id(req.params.identifier,'user');
    await H.transaction(pool,async db=>{await H.lockPair(db,me,other);
      await db.query('DELETE FROM user_follows WHERE follower_id=$1 AND followee_id=$2',[me,other]);
      await db.query("DELETE FROM notifications WHERE user_id=$1 AND actor_id=$2 AND type IN ('follow','follow_request')",[other,me]);});
    res.json({status:null,user_id:other});
  }));
  // ── Rankings ──────────────────────────────────────────────────────────
  router.get('/rankings/mine/:tier',...secured,H.wrap(async(req,res)=>{
    const t=tier(req.params.tier),exclude=req.query.exclude?H.id(req.query.exclude,'venue'):null;
    const r=await pool.query(`SELECT r.tier,r.position,r.score,r.note,r.audience,${VENUE} FROM venue_rankings r JOIN venues v ON v.id=r.venue_id
      WHERE r.user_id=$1 AND r.tier=$2 AND ($3::uuid IS NULL OR r.venue_id<>$3) ORDER BY r.position,r.venue_id`,[req.user.id,t,exclude]);
    // Hidden (inactive) venues still occupy a slot, so the insertion index is computed over all rows.
    const all=await pool.query('SELECT venue_id FROM venue_rankings WHERE user_id=$1 AND tier=$2 AND ($3::uuid IS NULL OR venue_id<>$3) ORDER BY position,venue_id',[req.user.id,t,exclude]);
    res.json({tier:t,rankings:r.rows,count:all.rows.length,slots:all.rows.map(x=>x.venue_id)});
  }));
  router.get('/rankings/venue/:venueId/mine',...secured,H.wrap(async(req,res)=>{
    const vid=H.id(req.params.venueId,'venue');
    const r=await pool.query('SELECT tier,position,score,note,audience,updated_at FROM venue_rankings WHERE user_id=$1 AND venue_id=$2',[req.user.id,vid]);
    res.json({ranking:r.rows[0]||null});
  }));
  router.put('/rankings',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,b=req.body||{},vid=H.id(b.venue_id,'venue'),t=tier(b.tier),note=H.text(b.note,'note',500)||null;
    const requestedAudience=b.audience===undefined?undefined:H.audience(b.audience,'public');
    const wanted=H.integer(b.position,0,0,100000,'position'),expected=b.expected_count===undefined?null:H.integer(b.expected_count,0,0,100000,'expected_count');
    const out=await H.transaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scenelink:rankings:'+me]);
      await venueExists(db,vid);
      const old=(await db.query('SELECT tier,created_at,audience FROM venue_rankings WHERE user_id=$1 AND venue_id=$2',[me,vid])).rows[0];
      // New rankings are public unless the user picks otherwise; re-ranking without an
      // explicit audience keeps the audience the user already chose.
      const aud=requestedAudience!==undefined?requestedAudience:(old?.audience||'public');
      if(old){await db.query('DELETE FROM venue_rankings WHERE user_id=$1 AND venue_id=$2',[me,vid]);await renormalize(db,me,old.tier);}
      const count=Number((await db.query('SELECT count(*)::int AS n FROM venue_rankings WHERE user_id=$1 AND tier=$2',[me,t])).rows[0].n);
      if(expected!==null&&expected!==count)throw new H.HttpError(409,'Your rankings changed on another device. Compare again.','STALE_RANKINGS');
      const pos=Math.min(wanted,count);
      await db.query('UPDATE venue_rankings SET position=position+1 WHERE user_id=$1 AND tier=$2 AND position>=$3',[me,t,pos]);
      await db.query(`INSERT INTO venue_rankings(user_id,venue_id,tier,position,score,note,audience,created_at,updated_at) VALUES($1,$2,$3,$4,0,$5,$6,COALESCE($7::timestamptz,NOW()),NOW())`,[me,vid,t,pos,note,aud,old?.created_at||null]);
      await renormalize(db,me,t);
      // A logged visit for this place uses the ranking audience, including visits logged earlier.
      await db.query('UPDATE checkins SET audience=$3 WHERE user_id=$1 AND venue_id=$2 AND audience IS DISTINCT FROM $3',[me,vid,aud]);
      const row=(await db.query(`WITH o AS (SELECT r.venue_id,row_number() OVER (ORDER BY ${TIER_ORDER},r.position) AS overall FROM venue_rankings r WHERE r.user_id=$1)
        SELECT r.tier,r.position,r.score,r.note,r.audience,r.updated_at,o.overall::int AS overall_rank,(SELECT count(*)::int FROM venue_rankings WHERE user_id=$1) AS total,${VENUE}
        FROM venue_rankings r JOIN o ON o.venue_id=r.venue_id JOIN venues v ON v.id=r.venue_id WHERE r.user_id=$1 AND r.venue_id=$2`,[me,vid])).rows[0];
      return{ranking:row,reranked:!!old};
    });res.status(out.reranked?200:201).json(out);
  }));
  router.delete('/rankings/:venueId',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,vid=H.id(req.params.venueId,'venue');
    await H.transaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scenelink:rankings:'+me]);
      const r=await db.query('DELETE FROM venue_rankings WHERE user_id=$1 AND venue_id=$2 RETURNING tier',[me,vid]);
      if(!r.rows.length)throw new H.HttpError(404,'Ranking unavailable');await renormalize(db,me,r.rows[0].tier);
    });res.json({removed:true,venue_id:vid});
  }));
  router.get('/rankings/user/:identifier',...open,H.wrap(async(req,res)=>{
    const me=req.user?.id||null,t=await target(pool,me,req.params.identifier),limit=H.integer(req.query.limit,50,1,200),offset=H.integer(req.query.offset,0,0,10000,'offset');
    if(!t.can_view)return res.json({private:true,rankings:[],has_more:false,offset});
    const r=await pool.query(`SELECT r.tier,r.score,r.note,r.audience,r.updated_at,${VENUE} FROM venue_rankings r JOIN users u ON u.id=r.user_id JOIN venues v ON v.id=r.venue_id AND ${VENUE_OK}
      WHERE r.user_id=$2 AND ${visibleRanking('r')} ORDER BY ${TIER_ORDER},r.position,r.venue_id LIMIT $3 OFFSET $4`,[me,t.id,limit+1,offset]);
    const rankRows=r.rows.slice(0,limit);try{await require('./posts').attachVenuePhotos(pool,rankRows);}catch(_){}
    res.json({private:false,rankings:rankRows.map((x,i)=>({...x,rank:offset+i+1})),has_more:r.rows.length>limit,offset});
  }));
  router.get('/rankings/match/:identifier',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,t=await target(pool,me,req.params.identifier);
    if(t.id===me)throw new H.HttpError(400,'Choose another member');
    res.json({match:t.can_view?await matchFor(pool,me,t.id):{score:null,common:0,needed:MIN_COMMON}});
  }));
  // ── Out tonight (24-hour statuses) ───────────────────────────────────
  const STATUS_SELECT=`SELECT s.id,s.user_id,s.venue_id,s.note,s.audience,s.created_at,s.expires_at,(s.user_id=$1) AS is_mine,${USER},
    v.name AS venue_name,v.slug AS venue_slug,v.neighborhood AS venue_neighborhood
    FROM tonight_statuses s JOIN users u ON u.id=s.user_id LEFT JOIN venues v ON v.id=s.venue_id AND ${VENUE_OK}`;
  router.get('/statuses',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id;
    const r=await pool.query(`${STATUS_SELECT} WHERE s.expires_at>NOW() AND ${H.actorSQL()} AND (s.user_id=$1 OR ${H.friendSQL('s.user_id')} OR (s.audience='public' AND ${H.followSQL('s.user_id')}))
      ORDER BY (s.user_id=$1) DESC,s.created_at DESC LIMIT 60`,[me]);
    res.json({statuses:r.rows,mine:r.rows.find(x=>x.is_mine)||null});
  }));
  router.post('/statuses',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,b=req.body||{},vid=b.venue_id?H.id(b.venue_id,'venue'):null,note=H.text(b.note,'status',140)||null,aud=b.audience===undefined?'friends':b.audience;
    if(!['friends','public'].includes(aud))throw new H.HttpError(400,'Audience must be friends or public');
    if(!vid&&!note)throw new H.HttpError(400,'Pick a venue or write a status');
    const row=await H.transaction(pool,async db=>{
      if(vid)await venueExists(db,vid);
      // One live status per person: a new one replaces the old. Long-expired rows are pruned.
      await db.query("DELETE FROM tonight_statuses WHERE user_id=$1 OR expires_at<NOW()-INTERVAL '7 days'",[me]);
      const ins=await db.query('INSERT INTO tonight_statuses(user_id,venue_id,note,audience) VALUES($1,$2,$3,$4) RETURNING id',[me,vid,note,aud]);
      return(await db.query(`${STATUS_SELECT} WHERE s.id=$2`,[me,ins.rows[0].id])).rows[0];
    });res.status(201).json({status:row});
  }));
  router.delete('/statuses/mine',...secured,write,H.wrap(async(req,res)=>{
    const r=await pool.query('DELETE FROM tonight_statuses WHERE user_id=$1 RETURNING id',[req.user.id]);res.json({removed:r.rows.length>0});
  }));
  // ── Profile summary ───────────────────────────────────────────────────
  router.get('/profiles/:identifier/summary',...open,H.wrap(async(req,res)=>{
    const me=req.user?.id||null,t=await target(pool,me,req.params.identifier),isMe=me===t.id;
    const c=(await pool.query(`SELECT
      (SELECT count(*)::int FROM user_follows f JOIN users u ON u.id=f.follower_id WHERE f.followee_id=$2 AND f.status='accepted' AND ${H.actorSQL('u','$1')}) AS follower_count,
      (SELECT count(*)::int FROM user_follows f JOIN users u ON u.id=f.followee_id WHERE f.follower_id=$2 AND f.status='accepted' AND ${H.actorSQL('u','$1')}) AS following_count,
      (SELECT status FROM user_follows WHERE follower_id=$1::uuid AND followee_id=$2) AS follow_status,
      EXISTS(SELECT 1 FROM user_follows WHERE follower_id=$2 AND followee_id=$1::uuid AND status='accepted') AS follows_me,
      CASE WHEN $1::uuid=$2 THEN (SELECT count(*)::int FROM user_follows f JOIN users u ON u.id=f.follower_id WHERE f.followee_id=$2 AND f.status='pending' AND ${H.actorSQL('u','$1')}) END AS pending_requests`,[me,t.id])).rows[0];
    if(!t.can_view){c.follower_count=null;c.following_count=null;}
    const out={user:{id:t.id,username:t.username,display_name:t.display_name,avatar_url:t.avatar_url,is_private:t.is_private},is_me:isMe,can_view:t.can_view,...c};
    const rankFlag=await pool.query(`SELECT COALESCE((to_jsonb(u)->>'show_ranks')::boolean, true) AS show_ranks FROM users u WHERE id=$1`,[t.id]);
    if(isMe||t.can_view&&rankFlag.rows[0].show_ranks!==false)out.ranks=await Ranks.forUser(pool,t.id);
    if(isMe||t.can_view)out.title=await require('../services/user-titles').forUser(pool,t.id).catch(()=>null);
    if(t.can_view){
      const counts=(await pool.query(`SELECT
        (SELECT count(*)::int FROM venue_rankings r JOIN venues v ON v.id=r.venue_id AND ${VENUE_OK} WHERE r.user_id=$2 AND ${visibleRanking('r')}) AS ranking_count,
        (SELECT count(*)::int FROM checkins c JOIN venues v ON v.id=c.venue_id AND ${VENUE_OK} JOIN users owner ON owner.id=c.user_id WHERE c.user_id=$2 AND ${H.audienceSQL('c.user_id','c.audience')} AND ${H.audienceCeilingSQL('owner','visits_visibility')} AND ${H.notMutedSQL('owner')}) AS visit_count,
        (SELECT count(DISTINCT c.venue_id)::int FROM checkins c JOIN venues v ON v.id=c.venue_id AND ${VENUE_OK} JOIN users owner ON owner.id=c.user_id WHERE c.user_id=$2 AND ${H.audienceSQL('c.user_id','c.audience')} AND ${H.audienceCeilingSQL('owner','visits_visibility')} AND ${H.notMutedSQL('owner')}) AS place_count,
        (SELECT count(*)::int FROM posts p JOIN users u ON u.id=p.user_id WHERE p.user_id=$2 AND ${H.postSQL('p','u','$1')}) AS post_count`,[me,t.id])).rows[0];
      const top=await pool.query(`SELECT r.tier,r.score,r.note,${VENUE} FROM venue_rankings r JOIN venues v ON v.id=r.venue_id AND ${VENUE_OK}
        WHERE r.user_id=$2 AND ${visibleRanking('r')} ORDER BY ${TIER_ORDER},r.position LIMIT 5`,[me,t.id]);
      const visits=await pool.query(`SELECT c.id,c.note,c.audience,c.created_at,${VENUE} FROM checkins c JOIN venues v ON v.id=c.venue_id AND ${VENUE_OK} JOIN users owner ON owner.id=c.user_id
        WHERE c.user_id=$2 AND ${H.audienceSQL('c.user_id','c.audience')} AND ${H.audienceCeilingSQL('owner','visits_visibility')} AND ${H.notMutedSQL('owner')} ORDER BY c.created_at DESC,c.id DESC LIMIT 8`,[me,t.id]);
      const grid=await pool.query(`SELECT p.id,p.body,p.image_url,p.thumb_url,p.created_at,p.like_count,p.comment_count,p.venue_id,v.name AS venue_name,v.slug AS venue_slug
        FROM posts p JOIN users u ON u.id=p.user_id LEFT JOIN venues v ON v.id=p.venue_id WHERE p.user_id=$2 AND ${H.postSQL('p','u','$1')}
        ORDER BY p.created_at DESC,p.id DESC LIMIT 12`,[me,t.id]);
      const flags=(await pool.query('SELECT saved_visibility,visits_visibility FROM users WHERE id=$1',[t.id])).rows[0]||{};
      const friend=!!me&&!isMe&&(await pool.query(`SELECT ${H.friendSQL('$2','$1')} AS ok`,[me,t.id])).rows[0].ok;
      const share=level=>isMe||level==='public'||(level==='friends'&&friend);
      let saved_venues=null;
      if(share(flags.saved_visibility||'private')){
        const saved=await pool.query(`SELECT f.venue_id,v.name AS venue_name,v.slug AS venue_slug,v.neighborhood AS venue_neighborhood FROM favorites f JOIN venues v ON v.id=f.venue_id AND ${VENUE_OK} WHERE f.user_id=$1 ORDER BY f.venue_id LIMIT 12`,[t.id]);
        saved_venues=saved.rows;
      }
      // Lists the viewer may open: all of your own; someone else's public lists, plus friends-only lists for friends.
      try{
      const listRows=(await pool.query(`SELECT l.id,l.name,to_jsonb(l)->>'emoji' AS emoji,
        COALESCE(NULLIF(to_jsonb(l)->>'visibility',''),CASE WHEN (to_jsonb(l)->>'is_public')::boolean THEN 'public' ELSE 'private' END) AS visibility,
        (SELECT count(*)::int FROM list_venues lv JOIN venues v ON v.id=lv.venue_id AND ${VENUE_OK} WHERE lv.list_id=l.id) AS venue_count
        FROM lists l WHERE l.user_id=$1 ORDER BY to_jsonb(l)->>'updated_at' DESC NULLS LAST,l.id LIMIT 30`,[t.id])).rows
        .filter(l=>isMe||l.visibility==='public'||(l.visibility==='friends'&&friend)).slice(0,12);
      if(listRows.length){
        const {publicPhoto}=require('../services/venue-helpers');
        const photos=await pool.query(`SELECT x.list_id,x.vj FROM (SELECT lv.list_id,to_jsonb(v) AS vj,
            row_number() OVER (PARTITION BY lv.list_id ORDER BY (to_jsonb(lv)->>'position')::int ASC NULLS FIRST,to_jsonb(lv)->>'added_at' DESC NULLS LAST,v.id) AS n
          FROM list_venues lv JOIN venues v ON v.id=lv.venue_id AND ${VENUE_OK} WHERE lv.list_id=ANY($1::uuid[])) x WHERE x.n<=4`,[listRows.map(l=>l.id)]);
        const covers=new Map();
        for(const row of photos.rows){const url=publicPhoto(row.vj).url;if(url&&!covers.has(row.list_id))covers.set(row.list_id,url);}
        for(const l of listRows)l.cover_url=covers.get(l.id)||null;
      }
      out.lists=listRows;
      }catch(_){out.lists=[];} // older schemas without lists stay usable
      try{await require('./posts').attachVenuePhotos(pool,[...top.rows,...visits.rows,...grid.rows]);}catch(_){}
      Object.assign(out,counts,{top_rankings:top.rows,recent_visits:visits.rows,saved_venues,posts:grid.rows,taste_match:isMe?null:await matchFor(pool,me,t.id)});
    }
    res.json(out);
  }));
}
module.exports={install,tierScore,tasteMatch,TIERS,MIN_COMMON};
