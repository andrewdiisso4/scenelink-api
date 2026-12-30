'use strict';
const crypto=require('node:crypto');
const H=require('./shared');
const {providerSubjectHash}=require('./session');
const SELF='id,email,username,display_name,avatar_url,bio,neighborhood,city,role,created_at,is_private,allow_messages,profile_revision,social_links,discoverable,show_achievements,share_read_receipts,saved_visibility,visits_visibility,(email_verified_at IS NOT NULL AND verified_email=lower(email)) AS email_verified';
function password(value){if(typeof value!=='string'||value.length<8||Buffer.byteLength(value,'utf8')>72||value.includes('\u0000'))throw new H.HttpError(400,'Use a password of at least 8 characters and at most 72 UTF-8 bytes');return value;}
function email(value){const s=H.text(value,'email',254,{required:true}).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))throw new H.HttpError(400,'Enter a valid email');return s;}
function username(value){const s=H.text(value,'username',24,{required:true}).toLowerCase();if(!/^[a-z0-9_]{3,24}$/.test(s))throw new H.HttpError(400,'Username must be 3–24 letters, numbers or underscores');return s;}
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const DELETION_SIGN_IN_SECONDS=300;
function deletionConfirmation(user,session,now=Math.floor(Date.now()/1000)){
  const provider=['google','apple'].includes(user.oauth_provider)&&typeof user.oauth_id==='string'&&user.oauth_id?user.oauth_provider:null;
  const method=user.password_hash?'password':provider?'recent_provider_sign_in':'unavailable';
  const proof=session?.providerProof,iat=session?.issuedAt;
  const recent=!!(provider&&proof&&Number.isInteger(iat)&&Number.isInteger(proof.at)&&proof.at===iat&&iat<=now&&now-iat<=DELETION_SIGN_IN_SECONDS&&
    proof.provider===provider&&proof.subject_hash===providerSubjectHash(provider,user.oauth_id));
  return{method,provider,recent_sign_in_required:method==='recent_provider_sign_in'&&!recent,recent_sign_in_window_seconds:DELETION_SIGN_IN_SECONDS,can_delete:method==='password'||(method==='recent_provider_sign_in'&&recent)};
}
function install({router,pool,auth,write,authLimit,resetLimit,bcrypt,mailer,env=process.env,welcome=require('../services/welcome'),verification=require('./verification')}){
  const secured=[auth.requireAuth,H.noStore];
  router.get('/auth/username-available',H.noStore,H.wrap(async(req,res)=>{const name=username(req.query.u||req.query.username);const r=await pool.query('SELECT id FROM users WHERE lower(username)=$1',[name]);res.json({available:!r.rows.length,valid:true,username:name});}));
  router.post('/auth/signup',H.noStore,authLimit,H.wrap(async(req,res)=>{
    const b=req.body||{},em=email(b.email),pw=password(b.password),name=username(b.username),display=H.text(b.display_name||name,'display name',80,{required:true});
    const hash=await bcrypt.hash(pw,12);
    let user;
    try{
      user=await H.transaction(pool,async db=>{
        const r=await db.query(`INSERT INTO users(email,password_hash,username,display_name,avatar_url,bio,neighborhood) VALUES($1,$2,$3,$4,NULL,'','') RETURNING ${SELF},auth_version`,[em,hash,name,display]);
        await H.flagTestSignup(db,r.rows[0].id,em);
        await welcome.enqueue(db,r.rows[0]);return r.rows[0];
      });
    }catch(err){
      if(err&&err.code==='23505'){
        const existing=await pool.query('SELECT lower(email)=lower($1) AS email_taken,lower(username)=lower($2) AS username_taken FROM users WHERE lower(email)=lower($1) OR lower(username)=lower($2) LIMIT 2',[em,name]);
        if(existing.rows.some(r=>r.email_taken))throw new H.HttpError(409,'An account with that email already exists. Try signing in instead.','EMAIL_TAKEN');
        if(existing.rows.some(r=>r.username_taken))throw new H.HttpError(409,'That username is already taken. Try another one.','USERNAME_TAKEN');
        throw new H.HttpError(409,'That email or username is already taken.','ACCOUNT_CONFLICT');
      }
      throw err;
    }
    const token=auth.generateToken(user);delete user.auth_version;
    // Welcome stays queued. The confirmation email is attempted now and cannot fail signup.
    welcome.kick();
    let verification_delivery='unavailable';
    if(mailer?.isReady()){
      try{
        const sent=await verification.deliverVerification({pool,mailer,env,userId:user.id});
        verification_delivery=sent?.sent?'sent':'not_needed';
      }catch(err){
        verification_delivery=err&&err.code==='VERIFICATION_RATE_LIMITED'?'rate_limited':'failed';
      }
    }
    res.status(201).json({user,token,verification_required:!user.email_verified,verification_delivery});
  }));
  router.post('/auth/login',H.noStore,authLimit,H.wrap(async(req,res)=>{
    const em=email(req.body?.email),pw=req.body?.password;
    // Login verifies existing credentials; new-password policy belongs to signup/reset.
    if(typeof pw!=='string'||!pw.length||Buffer.byteLength(pw,'utf8')>72||pw.includes('\u0000'))throw new H.HttpError(401,'Invalid email or password');
    const r=await pool.query(`SELECT ${SELF},password_hash,auth_version,is_active,is_suspended FROM users WHERE lower(email)=$1`,[em]);const user=r.rows[0];
    if(!user||!user.is_active||user.is_suspended||!user.password_hash||!await bcrypt.compare(pw,user.password_hash))throw new H.HttpError(401,'Invalid email or password');
    const token=auth.generateToken(user);for(const k of ['password_hash','auth_version','is_active','is_suspended'])delete user[k];res.json({user,token});
  }));
  router.get('/auth/me',...secured,H.wrap(async(req,res)=>{const r=await pool.query(`SELECT ${SELF},oauth_provider FROM users WHERE id=$1`,[req.user.id]);if(!r.rows.length)throw new H.HttpError(401,'Account unavailable');res.json({user:r.rows[0]});}));
  router.post('/auth/forgot-password',H.noStore,resetLimit,H.wrap(async(req,res)=>{
    const em=email(req.body?.email);
    if(!mailer?.isReady())throw new H.HttpError(503,'Password recovery email is not configured');
    const generic={ok:true,message:'If this account is eligible, a password reset email has been requested. Check your inbox and spam folder.'};
    const token=crypto.randomBytes(32).toString('hex');
    const r=await pool.query(`UPDATE users SET reset_token=$2,reset_token_expires=NOW()+INTERVAL '1 hour' WHERE lower(email)=$1 AND is_active IS TRUE AND COALESCE(is_suspended,false)=false RETURNING id,email,display_name`,[em,digest(token)]);
    if(r.rows.length){const user=r.rows[0];const base=new URL(env.APP_BASE_URL||'https://scenelink.app');if(base.protocol!=='https:'&&env.NODE_ENV==='production')throw new H.HttpError(503,'Password recovery origin is misconfigured');
      const reset=new URL('/reset-password.html',base);reset.hash='token='+token; // fragment avoids HTTP/referrer/query logs
      try{const mail=await mailer.sendMail({to:user.email,...mailer.passwordResetEmail({name:user.display_name,resetUrl:reset.href})});if(!mail.ok)console.error('[identity] reset-mail-not-delivered');}catch(_){console.error('[identity] reset-mail-failed');}}
    res.status(202).json(generic);
  }));
  router.post('/auth/reset-password',H.noStore,resetLimit,H.wrap(async(req,res)=>{
    const token=H.text(req.body?.token,'reset token',64,{required:true});if(!/^[0-9a-f]{64}$/.test(token))throw new H.HttpError(400,'Invalid or expired reset link');const pw=password(req.body?.password),hash=await bcrypt.hash(pw,12);
    // Token consumption and session version increment happen in ONE guarded UPDATE.
    const r=await pool.query(`UPDATE users SET password_hash=$1,reset_token=NULL,reset_token_expires=NULL,auth_version=auth_version+1,updated_at=NOW()
      WHERE reset_token=$2 AND reset_token_expires>NOW() AND is_active IS TRUE AND COALESCE(is_suspended,false)=false RETURNING id`,[hash,digest(token)]);
    if(!r.rows.length)throw new H.HttpError(400,'Invalid or expired reset link');res.json({ok:true,message:'Password updated. All prior sessions are revoked. Sign in again.'});
  }));
  // Download your data: the member's own records only, as JSON. Read-only; never includes password or token hashes.
  router.get('/auth/account/export',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,out={exported_at:new Date().toISOString(),format:'scenelink-account-export-v1'};
    const acct=await pool.query('SELECT '+SELF+',oauth_provider FROM users WHERE id=$1',[me]);if(!acct.rows.length)throw new H.HttpError(401,'Account unavailable');out.account=acct.rows[0];
    const parts={posts:'SELECT id,body,venue_id,image_url,audience,created_at FROM posts WHERE user_id=$1 ORDER BY created_at',
      comments:'SELECT id,post_id,parent_id,body,created_at,edited_at FROM post_comments WHERE user_id=$1 ORDER BY created_at',
      saved_venues:'SELECT f.venue_id,v.name AS venue_name,f.created_at FROM favorites f LEFT JOIN venues v ON v.id=f.venue_id WHERE f.user_id=$1 ORDER BY f.created_at',
      lists:"SELECT l.id,l.name,to_jsonb(l)->>'visibility' AS visibility,l.created_at,(SELECT json_agg(lv.venue_id) FROM list_venues lv WHERE lv.list_id=l.id) AS venue_ids FROM lists l WHERE l.user_id=$1 ORDER BY l.created_at",
      visits:'SELECT c.id,c.venue_id,v.name AS venue_name,c.note,c.audience,c.created_at FROM checkins c LEFT JOIN venues v ON v.id=c.venue_id WHERE c.user_id=$1 ORDER BY c.created_at',
      rankings:'SELECT r.venue_id,v.name AS venue_name,r.tier,r.score,r.note,r.audience,r.updated_at FROM venue_rankings r LEFT JOIN venues v ON v.id=r.venue_id WHERE r.user_id=$1',
      reviews:'SELECT id,venue_id,rating,content,created_at FROM reviews WHERE user_id=$1 ORDER BY created_at',
      friends:"SELECT CASE WHEN f.user_a_id=$1 THEN f.user_b_id ELSE f.user_a_id END AS friend_id,f.status,f.created_at FROM friendships f WHERE f.user_a_id=$1 OR f.user_b_id=$1",
      following:"SELECT followee_id,status,created_at FROM user_follows WHERE follower_id=$1",
      blocked:'SELECT blocked_id,created_at FROM user_blocks WHERE blocker_id=$1'};
    for(const [key,sql] of Object.entries(parts)){try{out[key]=(await pool.query(sql,[me])).rows;}catch(_){out[key]=null;}}
    res.setHeader('Content-Disposition','attachment; filename="scenelink-data-export.json"');res.json(out);
  }));
  router.get('/auth/account/deletion',...secured,H.wrap(async(req,res)=>{
    const r=await pool.query('SELECT password_hash,oauth_provider,oauth_id FROM users WHERE id=$1',[req.user.id]);
    if(!r.rows.length)throw new H.HttpError(401,'Account unavailable');
    res.json({confirmation:deletionConfirmation(r.rows[0],req.authSession)});
  }));
  router.delete('/auth/account',...secured,write,H.wrap(async(req,res)=>{
    H.text(req.body?.reason,'reason',500); // Older clients may send a reason; do not retain personal free text.
    const pw=req.body?.password;
    const completion=await H.transaction(pool,async db=>{
      const r=await db.query('SELECT id,password_hash,oauth_provider,oauth_id,auth_version,is_active,is_suspended FROM users WHERE id=$1 FOR UPDATE',[req.user.id]);const u=r.rows[0];
      if(!u||u.is_active!==true||u.is_suspended||Number(u.auth_version)!==Number(req.user.auth_version)||!Number.isInteger(req.authExpires)||req.authExpires<=Math.floor(Date.now()/1000))throw new H.HttpError(401,'Session expired or revoked');
      const revoked=await db.query('SELECT 1 FROM auth_revocations WHERE token_hash=$1 AND expires_at>NOW()',[req.authTokenHash]);
      if(revoked.rows.length)throw new H.HttpError(401,'Session expired or revoked');
      const confirmation=deletionConfirmation(u,req.authSession);
      if(confirmation.method==='password'){
        if(typeof pw!=='string'||!pw.length||Buffer.byteLength(pw)>72||pw.includes('\u0000')||!await bcrypt.compare(pw,u.password_hash))throw new H.HttpError(400,'Password confirmation is incorrect');
      }else{
        if(!confirmation.can_delete)throw new H.HttpError(409,'Sign in again with your account provider before deleting this account.','ACCOUNT_REAUTHENTICATION_REQUIRED');
        if(req.body?.confirmation!=='DELETE')throw new H.HttpError(400,'Type DELETE to confirm permanent account deletion');
      }
      // The receipt schema requires the former account ID. Do not also retain
      // an email hash, IP address, or potentially identifying free-text reason.
      await db.query('INSERT INTO user_deletions(user_id) VALUES($1)',[u.id]);
      await db.query('DELETE FROM notifications WHERE actor_id=$1',[u.id]);
      // Analytics is installed by an optional router and has no user foreign key.
      const analytics=await db.query("SELECT to_regclass('public.analytics_events') AS relation");
      if(analytics.rows[0]?.relation)await db.query('DELETE FROM analytics_events WHERE user_id=$1::text',[u.id]);
      await db.query('DELETE FROM users WHERE id=$1',[u.id]);
      // Legacy Apple accounts have no stored revocable token. Fulfil deletion
      // and expose the remaining manual step; do not claim automatic revocation.
      return{apple_revocation_required:u.oauth_provider==='apple'};
    });res.json({ok:true,deleted:true,...completion});
  }));
}
module.exports={install,password,email,username,digest,SELF};
