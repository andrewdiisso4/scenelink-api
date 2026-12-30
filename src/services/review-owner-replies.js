'use strict';
const H=require('../launch/shared');
async function available(db) {
  const r=await db.query("SELECT to_regclass('review_owner_replies') IS NOT NULL AS available");
  return r.rows[0]?.available===true;
}
// The current linked, active and claimed venue owner is required on every read and write.
// A former owner cannot retain a visible reply after access is revoked.
const currentOwner=(b='b',v='v')=>`(${b}.status='active' AND ${v}.is_claimed IS TRUE AND ${v}.is_active IS TRUE
  AND (to_jsonb(${v})->>'hidden_at') IS NULL AND (${b}.venue_id=${v}.id OR EXISTS
  (SELECT 1 FROM business_venues bv WHERE bv.business_user_id=${b}.id AND bv.venue_id=${v}.id)))`;
const publicReview=(r='r',u='u')=>`${H.reviewAudienceSQL(u,'NULL')} AND ${H.reviewModerationSQL(r)} AND ${H.reviewReportSQL(r)}`;
const replyVisible=(q='q')=>`${q}.deleted_at IS NULL AND ${q}.moderation_status='visible'
  AND NOT EXISTS (SELECT 1 FROM content_reports cr WHERE cr.target_type='review_reply' AND cr.target_id=${q}.id AND cr.status='actioned')`;
function fields(){return 'q.id,q.review_id,q.content,q.revision,q.created_at,q.edited_at';}
async function publicReplies(db,reviews,viewer) {
  if(!reviews.length || !await available(db))return reviews;
  const ids=reviews.map(r=>r.id);
  const found=await db.query(`SELECT ${fields()},v.name AS venue_name
    FROM review_owner_replies q JOIN reviews r ON r.id=q.review_id AND r.created_at=q.review_created_at
    JOIN users u ON u.id=r.user_id JOIN venues v ON v.id=r.venue_id
    JOIN business_users b ON b.id=q.business_user_id WHERE r.id=ANY($1::uuid[])
    AND ${publicReview()} AND ${currentOwner()} AND ${replyVisible()}
    AND NOT EXISTS(SELECT 1 FROM content_reports cr WHERE cr.target_type='review_reply' AND cr.target_id=q.id AND cr.reporter_id=$2 AND cr.status IN ('open','reviewing'))`,[ids,viewer]);
  const byId=new Map(found.rows.map(q=>[q.review_id,q]));
  return reviews.map(r=>({...r,owner_reply:byId.get(r.id)||null}));
}
async function dashboardReplies(db,reviews,business,venue) {
  if(!reviews.length || !await available(db))return reviews;
  const gate=await db.query(`SELECT 1 FROM business_users b JOIN venues v ON v.id=$2 WHERE b.id=$1 AND ${currentOwner()}`,[business,venue]);
  if(!gate.rows.length)return reviews;
  const found=await db.query(`SELECT ${fields()},q.deleted_at,q.business_user_id=$2 AS own,
    NOT (${replyVisible()} AND ${currentOwner()}) AS moderated
    FROM review_owner_replies q JOIN reviews r ON r.id=q.review_id AND r.created_at=q.review_created_at
    JOIN business_users b ON b.id=q.business_user_id JOIN venues v ON v.id=r.venue_id
    WHERE r.venue_id=$3 AND r.id=ANY($1::uuid[])`,[reviews.map(r=>r.id),business,venue]);
  const byId=new Map(found.rows.map(q=>[q.review_id,q]));
  // Co-owners must not see hidden or removed text authored by another operator.
  return reviews.map(r=>{const q=byId.get(r.id);return {...r,owner_reply:q?(q.own || !q.moderated ?q:{id:q.id,own:false,moderated:true}):null};});
}
async function reportable(db,id,viewer) {
  if(!await available(db))return false;
  const found=await db.query(`SELECT q.id FROM review_owner_replies q
    JOIN reviews r ON r.id=q.review_id AND r.created_at=q.review_created_at
    JOIN users u ON u.id=r.user_id JOIN venues v ON v.id=r.venue_id
    JOIN business_users b ON b.id=q.business_user_id WHERE q.id=$2
    AND ${publicReview()} AND ${H.reviewAudienceSQL()} AND ${H.notMutedSQL()}
    AND ${currentOwner()} AND ${replyVisible()}`,[viewer,id]);
  return found.rows.length>0;
}
async function mutate(db,{business,venue,review,expected,content,action}) {
  if(!await available(db))throw new H.HttpError(503,'Owner replies unavailable');
  // Serialize all operations on the review; the review author cannot remove/recreate
  // the review mid-write, and two owners cannot create competing replies.
  const access=await db.query(`SELECT r.id,r.created_at::text AS generation FROM reviews r JOIN users u ON u.id=r.user_id
    JOIN venues v ON v.id=r.venue_id JOIN business_users b ON b.id=$1
    WHERE r.id=$2 AND v.id=$3 AND ${currentOwner()} AND ${action==='delete'?"EXISTS(SELECT 1 FROM review_owner_replies prior WHERE prior.review_id=r.id AND prior.review_created_at=r.created_at AND prior.business_user_id=b.id)":publicReview()} FOR UPDATE OF r,b,v`,[business,review,venue]);
  if(!access.rows.length)throw new H.HttpError(404,'Review unavailable for this venue');
  const generation=access.rows[0].generation;
  const existing=await db.query(`SELECT ${fields()},q.business_user_id,q.deleted_at,q.moderation_status,
    NOT (${replyVisible()}) AS moderated FROM review_owner_replies q
    WHERE q.review_id=$1 AND q.review_created_at=$2 FOR UPDATE OF q`,[review,generation]);
  const q=existing.rows[0];
  if(q && q.business_user_id!==business)throw new H.HttpError(409,'Another authorized operator authored this reply. They must manage it.');
  if(action==='create'){
    if(q){
      if(!q.moderated&&q.content===content)return {reply:q,replayed:true};
      throw new H.HttpError(409,'A reply already exists. Edit it, or contact support if removed.');
    }
    const inserted=await db.query(`INSERT INTO review_owner_replies(review_id,review_created_at,business_user_id,content)
      VALUES($1,$2,$3,$4) RETURNING id,review_id,content,revision,created_at,edited_at`,[review,generation,business,content]);
    return {reply:inserted.rows[0],replayed:false};
  }
  if(!q)throw new H.HttpError(404,'Reply unavailable');
  if(action==='delete'&&q.deleted_at)return {deleted:true,replayed:true};
  if(q.revision!==expected)throw new H.HttpError(409,'Reply changed. Reload before retrying.');
  if(action==='edit'&&q.moderated)throw new H.HttpError(409,'Moderated or removed replies cannot be edited.');
  if(action==='edit'){
    const updated=await db.query(`UPDATE review_owner_replies SET content=$1,revision=revision+1,edited_at=NOW()
      WHERE id=$2 RETURNING id,review_id,content,revision,created_at,edited_at`,[content,q.id]);
    return {reply:updated.rows[0],replayed:false};
  }
  await db.query("UPDATE review_owner_replies SET content='',deleted_at=NOW(),revision=revision+1 WHERE id=$1",[q.id]);
  return {deleted:true,replayed:false};
}
module.exports={available,publicReplies,dashboardReplies,reportable,mutate};
