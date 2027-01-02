'use strict';

const SEG='[^/]{1,80}';
function privateOnly(body){
  const b=body&&typeof body==='object'?body:{};
  if(b.is_public===true)return false;
  return b.visibility===undefined||b.visibility==='private';
}
/** Writes an unverified account may make: its own saves and private lists. */
function unverifiedPrivateSave(method,path,body){
  if(new RegExp('^/api/favorites/(toggle|'+SEG+')$').test(path)&&!/^\/api\/favorites\/share$/.test(path))return method==='POST'||method==='DELETE';
  if(path==='/api/lists')return method==='POST'&&privateOnly(body);
  if(new RegExp('^/api/lists/'+SEG+'/venues$').test(path))return method==='POST';
  if(new RegExp('^/api/lists/'+SEG+'/venues/'+SEG+'$').test(path))return method==='DELETE';
  if(new RegExp('^/api/lists/'+SEG+'/order$').test(path))return method==='PUT';
  if(new RegExp('^/api/lists/'+SEG+'$').test(path))return method==='DELETE'||(method==='PATCH'&&privateOnly(body));
  return false;
}

const crypto=require('node:crypto');
const {UUID}=require('./shared');
const providerSubjectHash=(provider,subject)=>crypto.createHash('sha256').update(provider+'\u0000'+subject).digest('hex');
function makeAuth({jwt,pool,secret,adminSecret}) {
  if(typeof secret!=='string'||Buffer.byteLength(secret.trim())<32||/change[-_ ]?me|replace[-_ ]?me|your[-_ ]?(?:jwt[-_ ]?)?secret/i.test(secret))throw new Error('JWT_SECRET must be a non-placeholder secret of at least 32 bytes');
  const hash=token=>crypto.createHash('sha256').update(token).digest('hex');
  const generateToken=(user,providerIdentity)=>{
    const iat=Math.floor(Date.now()/1000),payload={id:user.id,role:user.role,v:Number(user.auth_version||0),jti:crypto.randomUUID(),iat};
    // Only verified OAuth handlers supply this proof. A new generic JWT must not
    // turn an old/password session into provider reauthentication for deletion.
    if(providerIdentity&&['google','apple'].includes(providerIdentity.provider)&&typeof providerIdentity.subject==='string'&&providerIdentity.subject.length){
      payload.provider_auth={provider:providerIdentity.provider,subject_hash:providerSubjectHash(providerIdentity.provider,providerIdentity.subject),at:iat};
    }
    return jwt.sign(payload,secret,{expiresIn:'7d',algorithm:'HS256'});
  };
  const generateBusinessToken=user=>jwt.sign({id:user.id,role:'business',kind:'business',v:Number(user.auth_version||0),jti:crypto.randomUUID()},secret,{expiresIn:'7d',algorithm:'HS256'});
  async function check(req,res,next,optional,business=false) {
    res.setHeader('Cache-Control','private, no-store');
    const header=req.headers.authorization;
    if(!header){if(optional)return next();return res.status(401).json({error:'Authentication required'});}
    let decoded,token;
    try{
      if(typeof header!=='string'||header.length>8192||!/^Bearer [^\s]+$/.test(header))throw Error();token=header.slice(7);
      decoded=jwt.verify(token,secret,{algorithms:['HS256']});
      if(!UUID.test(decoded.id)||!Number.isInteger(decoded.exp)||!Number.isInteger(decoded.v??0))throw Error();
      if(business ? decoded.kind!=='business' : decoded.kind==='business')throw Error();
    }catch(_){return res.status(401).json({error:'Invalid or expired session'});}
    const tokenHash=hash(token);let user;
    try{
      const r=business ? await pool.query(`SELECT u.id,u.email,'business' AS role,u.auth_version
        FROM business_users u WHERE u.id=$1 AND u.status='active' AND u.auth_version=$2
        AND NOT EXISTS(SELECT 1 FROM business_auth_revocations r WHERE r.token_hash=$3 AND r.expires_at>NOW())`,[decoded.id,decoded.v??0,tokenHash]) : await pool.query(`SELECT u.id,u.email,u.role,u.auth_version,u.is_private,u.allow_messages,u.email_verified_at,u.verified_email
        FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND COALESCE(u.is_suspended,false)=false
        AND u.auth_version=$2 AND NOT EXISTS(SELECT 1 FROM auth_revocations r WHERE r.token_hash=$3 AND r.expires_at>NOW())`,[decoded.id,decoded.v??0,tokenHash]);user=r.rows[0];
    }catch(_){return res.status(503).json({error:'Session verification unavailable. Please retry.'});}
    if(!user)return res.status(401).json({error:'Session expired or revoked'});
    // Concierge chat is read-only (it proposes saves; the user confirms through the normal write APIs).
    if(!business && !['GET','HEAD','OPTIONS'].includes(req.method) && !require('./verification').verified(user)) {
      const path=(req.originalUrl||req.url||'').split('?')[0].replace(/\/+$/,'').toLowerCase();
      const withdrawingOwnRsvp=req.method==='DELETE'&&/^\/api\/events\/[0-9a-f-]{36}\/rsvp$/.test(path);
      const deletingOwnMessage=req.method==='DELETE'&&/^\/api\/conversations\/[0-9a-f-]{36}\/messages\/[0-9a-f-]{36}$/.test(path);
      const withdrawingListMembership=req.method==='DELETE'&&/^\/api\/lists\/[0-9a-f-]{36}\/members\/[0-9a-f-]{36}$/.test(path);
      const decliningList=req.method==='PUT'&&/^\/api\/lists\/[0-9a-f-]{36}\/invitation$/.test(path)&&req.body?.response==='declined';
      // Private saving is allowed before verification (Andrew, Dec 17 2026): saving venues and making
      // private lists. Anything other people can see (public/friends lists, invitations, list messages,
      // shares, posts, connections, messages) still waits for a verified email.
      let privateSave=unverifiedPrivateSave(req.method,path,req.body);
      // Editing a list before verification only covers the account's own private list. A list shared
      // with other members, or one owned by someone else, is participation and stays gated.
      const listEdit=privateSave&&path.match(/^\/api\/lists\/([0-9a-f-]{36})(?:\/|$)/);
      if(listEdit){
        try{
          const own=await pool.query("SELECT 1 FROM lists l WHERE l.id=$1 AND l.user_id=$2 AND COALESCE(l.visibility,CASE WHEN l.is_public THEN 'public' ELSE 'private' END)='private' AND NOT EXISTS (SELECT 1 FROM list_members m WHERE m.list_id=l.id AND m.status='accepted')",[listEdit[1],user.id]);
          privateSave=own.rows.length>0;
        }catch(_){privateSave=false;}
      }
      if(!privateSave && !withdrawingListMembership && !decliningList && !deletingOwnMessage && !withdrawingOwnRsvp && !['/api/auth/verification/request','/api/auth/verification/change-email','/api/auth/logout','/api/auth/logout-all','/api/auth/account','/api/users/me/settings','/api/reports','/api/analytics/event','/api/events/track','/api/concierge/chat'].includes(path) && !/^\/api\/users\/[0-9a-f-]{36}\/block$/i.test(path))return res.status(403).json({error:'Verify your email to post, RSVP, plan, or message. Saving places and private lists still works.',code:'EMAIL_VERIFICATION_REQUIRED'});
    }
    req.user=user;req.authTokenHash=tokenHash;req.authExpires=decoded.exp;
    req.authSession={issuedAt:decoded.iat,providerProof:decoded.provider_auth};
    res.setHeader('Cache-Control','private, no-store');return next();
  }
  const requireAuth=(req,res,next)=>check(req,res,next,false),optionalAuth=(req,res,next)=>check(req,res,next,true);
  const requireBusinessAuth=(req,res,next)=>check(req,res,next,false,true);
  function requireBusinessOrUserAuth(req,res,next){
    const header=req.headers.authorization;
    if(!header)return res.status(401).json({error:'Authentication required'});
    let decoded;
    try{
      if(typeof header!=='string'||header.length>8192||!/^Bearer [^\s]+$/.test(header))throw Error();
      decoded=jwt.verify(header.slice(7),secret,{algorithms:['HS256']});
    }catch(_){return res.status(401).json({error:'Invalid or expired session'});}
    if(decoded&&decoded.kind==='business')return requireBusinessAuth(req,res,next);
    return requireAuth(req,res,next);
  }
  function requireAdmin(req,res,next){
    const got=req.headers['x-admin-secret'];
    if(typeof got==='string'&&adminSecret){const a=Buffer.from(got),b=Buffer.from(adminSecret);if(a.length===b.length&&crypto.timingSafeEqual(a,b)){req.admin={via:'secret'};return next();}}
    return requireAuth(req,res,()=>{if(req.user.role!=='admin'){
      // Moderators pass only on routes the /api/admin gate (adminGate) allow-listed for them.
      if(req.user.role==='moderator'&&req.moderatorAllowed===true&&req.staffRole==='moderator')return next();
      return res.status(403).json({error:'Admin access required'});}
    req.admin={via:'jwt',userId:req.user.id};return next();});
  }
  // Staff = admins and moderators. Moderators reach only the moderation routes, which opt in with
  // requireStaff; everything else keeps requireAdmin, so a moderator is refused admin-only routes.
  function requireStaff(req,res,next){
    const got=req.headers['x-admin-secret'];
    if(typeof got==='string'&&adminSecret){const a=Buffer.from(got),b=Buffer.from(adminSecret);if(a.length===b.length&&crypto.timingSafeEqual(a,b)){req.admin={via:'secret'};req.staffRole='admin';return next();}}
    return requireAuth(req,res,()=>{if(req.user.role!=='admin'&&req.user.role!=='moderator')return res.status(403).json({error:'Admin access required'});req.admin={via:'jwt',userId:req.user.id};req.staffRole=req.user.role;return next();});
  }
  // Mounted ahead of /api/admin: admins pass through; moderators pass only allow-listed moderation
  // routes; everyone else falls through to the existing requireAdmin gate unchanged.
  const MODERATOR_ROUTES=[
    ['GET',/^\/users\/?$/],['GET',/^\/stats\/?$/],['GET',/^\/users\/directory\/?$/],
    ['GET',/^\/users\/[0-9a-f-]{36}\/detail\/?$/i],['POST',/^\/users\/[0-9a-f-]{36}\/(suspend|unsuspend)\/?$/i],
    ['GET',/^\/moderation\/?$/],['POST',/^\/moderation\/(post|review|comment)\/[0-9a-f-]{36}\/?$/i],
    ['GET',/^\/reports\/?$/],['PATCH',/^\/reports\/[0-9a-f-]{36}\/?$/i],['PATCH',/^\/reviews\/[0-9a-f-]{36}\/?$/i],
    ['GET',/^\/titles\/?$/],
  ];
  function adminGate(req,res,next){
    const header=req.headers.authorization;
    if(!header||req.headers['x-admin-secret']!==undefined)return requireAdmin(req,res,next);
    return requireAuth(req,res,()=>{
      if(req.user.role==='admin'){req.admin={via:'jwt',userId:req.user.id};req.staffRole='admin';return next();}
      if(req.user.role==='moderator'){
        const path=(req.path||'').replace(/\/+$/,'')||'/';
        if(MODERATOR_ROUTES.some(([m,re])=>m===req.method&&re.test(path))){req.admin={via:'jwt',userId:req.user.id};req.staffRole='moderator';req.moderatorAllowed=true;return next();}
        return res.status(403).json({error:'Moderators can only use moderation tools',code:'MODERATOR_SCOPE'});
      }
      return res.status(403).json({error:'Admin access required'});
    });
  }
  return{generateToken,generateBusinessToken,requireAuth,requireBusinessAuth,requireBusinessOrUserAuth,optionalAuth,requireAdmin,requireStaff,adminGate,JWT_SECRET:secret};
}
module.exports={makeAuth,providerSubjectHash,unverifiedPrivateSave};
