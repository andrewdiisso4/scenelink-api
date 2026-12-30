'use strict';
// In-app sharing of a venue or a list with accepted friends. Each share is a direct message
// (the recipient gets the usual message notification) carrying a canonical SceneLink link and an
// optional note. Replays with the same client_id never send a second message.
const express=require('express'),rateLimit=require('express-rate-limit');
const pool=require('../config/database'),H=require('../launch/shared'),L=require('../services/list-membership'),Messages=require('../launch/messages');
const {availableVenueSQL}=require('../services/venue-helpers');
const {requireAuth}=require('../middleware/auth');
const ORIGIN='https://scenelink.app';
const router=express.Router();
router.use(H.noStore);
const limit=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false,keyGenerator:req=>req.user.id,message:{error:'Too many shares. Wait a minute and try again.'}});
function body(req){const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b))throw new H.HttpError(400,'Expected an object');if(Object.keys(b).some(k=>!['kind','id','user_ids','note','client_id'].includes(k)))throw new H.HttpError(400,'Unsupported share field');return b;}
function oneLine(value){return String(value||'').replace(/\s+/g,' ').trim();}
router.post('/',requireAuth,limit,H.wrap(async(req,res)=>{
 const b=body(req),me=req.user.id;
 if(!['venue','list'].includes(b.kind))throw new H.HttpError(400,'Share a venue or a list');
 const ref=H.id(b.id,b.kind),clientId=H.id(b.client_id,'client_id');
 if(!Array.isArray(b.user_ids)||!b.user_ids.length)throw new H.HttpError(400,'Choose at least one friend');
 if(b.user_ids.length>10)throw new H.HttpError(400,'Share with up to 10 friends at a time');
 const targets=[...new Set(b.user_ids.map(x=>H.id(x,'friend')))];
 if(targets.includes(me))throw new H.HttpError(400,'Choose another person');
 const note=b.note===undefined||b.note===null?'':H.text(b.note,'note',280)||'';
 // Canonical pair order, the same order list mutations use, so concurrent shares cannot deadlock.
 targets.sort((x,y)=>[me,x].sort().join(':').localeCompare([me,y].sort().join(':')));
 const result=await H.transaction(pool,async db=>{
  let text,link,title;
  if(b.kind==='venue'){
   const v=(await db.query(`SELECT id,name,slug,neighborhood,type FROM venues WHERE id=$1 AND ${availableVenueSQL('')}`,[ref])).rows[0];
   if(!v||!v.slug)throw new H.HttpError(404,'Venue unavailable');
   title=v.name;link=ORIGIN+'/venues/'+encodeURIComponent(v.slug);
   text='📍 '+oneLine(v.name)+(v.neighborhood?' · '+oneLine(v.neighborhood):'');
  }else{
   await L.serialize(db,ref);
   const head=await L.head(db,me,ref);
   if(head.visibility==='private')throw new H.HttpError(403,'Private lists can’t be shared. Change it to Friends or Public first, or invite friends to collaborate.','LIST_PRIVATE');
   if(head.visibility==='friends'&&!head.is_owner)throw new H.HttpError(403,'Only the owner can share a friends-only list.','LIST_FRIENDS_ONLY');
   const count=(await db.query('SELECT count(*)::int AS n FROM list_venues WHERE list_id=$1',[ref])).rows[0].n;
   title=head.name;link=head.visibility==='public'?ORIGIN+'/lists/'+ref:ORIGIN+'/my-lists?list='+ref;
   text=(head.emoji?head.emoji+' ':'🗂️ ')+oneLine(head.name)+' · '+count+(count===1?' place':' places')+(head.is_owner?'':' · by '+oneLine(head.owner_name||head.owner_username||'a member'));
  }
  const message=text+(note?'\n“'+note+'”':'')+'\n'+link;
  const delivered=[];
  for(const target of targets){
   await H.lockPair(db,me,target);
   const rel=await H.relation(db,me,target);
   if(!rel.is_friend)throw new H.HttpError(403,'You can only share with accepted friends');
   if(b.kind==='list'){
    // A friends-only list is shared only with the owner's friends; a public list with anyone the sharer can message.
    const head=await L.head(db,target,ref).catch(()=>null);
    if(!head)throw new H.HttpError(403,(rel.display_name||rel.username||'This friend')+' can’t open this list.','LIST_NOT_VISIBLE');
   }
   const old=(await db.query('SELECT kind,ref_id,conversation_id,message_id FROM share_receipts WHERE sender_id=$1 AND client_id=$2 AND recipient_id=$3',[me,clientId,target])).rows[0];
   if(old){if(old.kind!==b.kind||old.ref_id!==ref)throw new H.HttpError(409,'Conflicting share submission');delivered.push({user_id:target,conversation_id:old.conversation_id,message_id:old.message_id,replayed:true});continue;}
   const sent=await Messages.deliverDirect(db,me,target,message);
   await db.query('INSERT INTO share_receipts(sender_id,client_id,recipient_id,kind,ref_id,conversation_id,message_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[me,clientId,target,b.kind,ref,sent.conversation_id,sent.message.id]);
   delivered.push({user_id:target,conversation_id:sent.conversation_id,message_id:sent.message.id,replayed:false});
  }
  return{ok:true,kind:b.kind,id:ref,title,link,delivered};
 });
 res.status(result.delivered.every(d=>d.replayed)?200:201).json(result);
}));
module.exports=router;
