const express = require('express');
const pool = require('../config/database');
const { requireAuth } = require('../middleware/auth');
const H = require('../launch/shared');
const Messages = require('../launch/messages');
const {savedVenue,availableVenueSQL} = require('../services/venue-helpers');
const router = express.Router();
// Same photo inputs the venue cards use; publicVenue keeps only displayable, credited or proxied real photos.
const PHOTO_FIELDS=`to_jsonb(v)->>'thumbnail_url' AS thumbnail_url,to_jsonb(v)->'google_photo_names' AS google_photo_names,
    to_jsonb(v)->>'google_place_id' AS google_place_id,to_jsonb(v)->>'photo_source' AS photo_source,to_jsonb(v)->'photo_credit' AS photo_credit,
    to_jsonb(v)->'admin_photo' AS admin_photo,v.cuisine`;
function favoriteRow(row){
  const out=savedVenue(row);
  delete out.google_photo_names;delete out.google_place_id;
  // Keep the stored favorite id. If that row is a reviewed alias, also name the
  // canonical listing so the saved place still appears on the page users see.
  if(row.canonical_id){out.canonical_id=row.canonical_id;out.canonical_slug=row.canonical_slug||null;}
  return out;
}
const CANONICAL_FIELDS=`, CASE WHEN (to_jsonb(v)->'duplicate_review'->>'status')='reviewed_duplicate' THEN canon.id END AS canonical_id,
    CASE WHEN (to_jsonb(v)->'duplicate_review'->>'status')='reviewed_duplicate' THEN canon.slug END AS canonical_slug`;
const CANONICAL_JOIN=`LEFT JOIN venues canon ON canon.id::text = COALESCE(to_jsonb(v)->>'duplicate_of','')`;
router.use(H.noStore);

async function lockFavorite(db,userId,venueId) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scenelink:favorite:'+userId+':'+venueId]);
}
async function availableVenue(db,venueId) {
  const row=await db.query(`SELECT id FROM venues WHERE id=$1 AND ${availableVenueSQL('')} FOR SHARE`,[venueId]);
  if(!row.rows.length)throw new H.HttpError(404,'Venue unavailable');
}
router.get('/',requireAuth,H.wrap(async(req,res)=>{
  const result=await pool.query(`SELECT f.id,f.venue_id,f.created_at,
    v.name AS venue_name,v.slug AS venue_slug,v.type AS venue_type,v.image_url AS venue_image,
    NULL::numeric AS venue_rating,v.neighborhood AS venue_neighborhood,v.price_label AS venue_price,
    v.source,v.reservation_url,v.opentable_url,v.resy_url,v.website,(${availableVenueSQL('v')}) AS venue_available,${PHOTO_FIELDS}${CANONICAL_FIELDS}
    FROM favorites f JOIN venues v ON f.venue_id=v.id ${CANONICAL_JOIN} WHERE f.user_id=$1 ORDER BY f.created_at DESC,f.id`,[req.user.id]);
  res.json({favorites:result.rows.map(favoriteRow)});
}));
// Legacy toggle remains supported, but all writes for a user/venue serialize.
// Prefer the explicit POST/DELETE endpoints for replay-safe network retries.
router.get('/of/:userId',requireAuth,H.wrap(async(req,res)=>{
  const me=req.user.id,owner=H.id(req.params.userId,'user');
  const allowed=await pool.query(`SELECT u.id FROM users u WHERE u.id=$2 AND ${H.actorSQL('u')} AND ${H.audienceCeilingSQL('u','saved_visibility','$1','private')}`,[me,owner]);
  if(!allowed.rows.length)throw new H.HttpError(404,'Saved places are private');
  const result=await pool.query(`SELECT f.id,f.venue_id,f.created_at,
    v.name AS venue_name,v.slug AS venue_slug,v.type AS venue_type,v.image_url AS venue_image,
    NULL::numeric AS venue_rating,v.neighborhood AS venue_neighborhood,v.price_label AS venue_price,
    v.source,v.reservation_url,v.opentable_url,v.resy_url,v.website,(${availableVenueSQL('v')}) AS venue_available,${PHOTO_FIELDS}${CANONICAL_FIELDS}
    FROM favorites f JOIN venues v ON f.venue_id=v.id ${CANONICAL_JOIN} WHERE f.user_id=$1 ORDER BY f.created_at DESC,f.id`,[owner]);
  res.json({user_id:owner,favorites:result.rows.map(favoriteRow)});
}));
router.post('/share',requireAuth,H.wrap(async(req,res)=>{
  const me=req.user.id,target=H.id(req.body?.user_id,'friend');
  if(target===me)throw new H.HttpError(400,'Choose another person');
  const result=await H.transaction(pool,async db=>{
    const allowed=await db.query(`SELECT u.id FROM users u WHERE u.id=$1 AND ${H.actorSQL('u','$2')} AND ${H.audienceCeilingSQL('u','saved_visibility','$2','private')}`,[me,target]);
    if(!allowed.rows.length)throw new H.HttpError(403,'Your saved places are not visible to this person');
    const link='/my-lists?saved='+me;
    const sent=await Messages.deliverDirect(db,me,target,'Saved places on SceneLink\n'+link+'\nThe list follows the owner’s privacy setting.');
    return{ok:true,link,conversation_id:sent.conversation_id,message_id:sent.message.id};
  });
  res.status(201).json(result);
}));
router.post('/toggle',requireAuth,H.wrap(async(req,res)=>{
  const venueId=H.id(req.body?.venue_id,'venue'),me=req.user.id;
  const favorited=await H.transaction(pool,async db=>{
    await lockFavorite(db,me,venueId);
    const old=await db.query('SELECT id FROM favorites WHERE user_id=$1 AND venue_id=$2',[me,venueId]);
    if(old.rows.length){await db.query('DELETE FROM favorites WHERE user_id=$1 AND venue_id=$2',[me,venueId]);return false;}
    await availableVenue(db,venueId);
    await db.query('INSERT INTO favorites(user_id,venue_id) VALUES($1,$2) ON CONFLICT(user_id,venue_id) DO NOTHING',[me,venueId]);return true;
  });
  if(favorited){try{await require('../loyalty/service').afterSave(pool,me);}catch(err){console.error('[loyalty] save',err&&err.message);}}
  res.json({favorited,venue_id:venueId});
}));
router.post('/:venueId',requireAuth,H.wrap(async(req,res)=>{
  const venueId=H.id(req.params.venueId,'venue'),me=req.user.id;
  await H.transaction(pool,async db=>{
    await lockFavorite(db,me,venueId);await availableVenue(db,venueId);
    await db.query('INSERT INTO favorites(user_id,venue_id) VALUES($1,$2) ON CONFLICT(user_id,venue_id) DO NOTHING',[me,venueId]);
  });
  try{await require('../loyalty/service').afterSave(pool,me);}catch(err){console.error('[loyalty] save',err&&err.message);}
  res.json({ok:true,favorited:true,venue_id:venueId});
}));
router.delete('/:venueId',requireAuth,H.wrap(async(req,res)=>{
  const venueId=H.id(req.params.venueId,'venue'),me=req.user.id;
  await H.transaction(pool,async db=>{await lockFavorite(db,me,venueId);await db.query('DELETE FROM favorites WHERE user_id=$1 AND venue_id=$2',[me,venueId]);});
  res.json({ok:true,favorited:false,venue_id:venueId});
}));
module.exports=router;
