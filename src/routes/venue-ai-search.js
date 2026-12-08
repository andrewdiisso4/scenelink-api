'use strict';
const rateLimit=require('express-rate-limit');
const H=require('../launch/shared');
const venueAI=require('../services/venue-ai-search');

function install({router,pool,auth,env=process.env,fetcher=globalThis.fetch,service=venueAI.create({pool,env,fetcher})}) {
  const path='/venues/ai-search';
  const unavailable=(req,res,status=503,code='VENUE_AI_UNAVAILABLE')=>res.status(status).json({ok:false,mode:'unavailable',code,
    message:status===429?'AI search is busy. Please wait before trying again.':'AI search is unavailable. You can continue with the venue directory.',
    directory:venueAI.directory(req.venueAI)});
  const settings={windowMs:600000,standardHeaders:true,legacyHeaders:false,
    handler:(req,res)=>unavailable(req,res,429,'VENUE_AI_RATE_LIMITED')};
  const ipLimit=rateLimit({...settings,max:12});
  const userLimit=rateLimit({...settings,max:20,skip:req=>!req.user,keyGenerator:req=>req.user.id});
  router.get(path+'/capabilities',auth.optionalAuth,H.noStore,async(req,res)=>{
    try {res.json(await service.capabilities());}
    catch (_) {res.status(503).json({enabled:false,source:null,requires_opt_in:true,public_venues_only:true,code:'VENUE_AI_UNAVAILABLE'});}
  });
  router.post(path,auth.optionalAuth,H.noStore,(req,res,next)=>{
    try {req.venueAI=venueAI.validate(req.body);next();}
    catch(error){res.status(400).json({ok:false,mode:'unavailable',code:error.code||'INVALID_AI_SEARCH',
      message:error.code==='AI_OPT_IN_REQUIRED'?'Choose AI search explicitly before sending this request.':'Use a query of at most 400 characters and valid catalog filters.'});}
  },ipLimit,userLimit,async(req,res)=>{
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),venueAI.LIMITS.requestMs);
    const close=()=>{if(!res.writableEnded)controller.abort();};res.once('close',close);
    let abort;
    const deadline=new Promise((_,reject)=>{abort=()=>reject(new Error('VENUE_AI_UNAVAILABLE'));controller.signal.addEventListener('abort',abort,{once:true});});
    try {
      // A waiting database connection may outlast the HTTP deadline. Its read-
      // only transaction still cleans itself up, while no late result is sent.
      const result=await Promise.race([service.search(req.venueAI,{signal:controller.signal}),deadline]);
      if (!res.destroyed && !controller.signal.aborted) res.json(result);
      else if(!res.destroyed) unavailable(req,res);
    } catch(error) {
      if (res.destroyed) return;
      if (error.status===400) return res.status(400).json({ok:false,mode:'unavailable',code:'INVALID_AI_SEARCH',
        message:'Choose filters present in the current public venue catalog.',directory:venueAI.directory(req.venueAI)});
      unavailable(req,res,error.status===429?429:503,error.status===429?'VENUE_AI_RATE_LIMITED':'VENUE_AI_UNAVAILABLE');
    } finally {clearTimeout(timer);controller.signal.removeEventListener('abort',abort);res.removeListener('close',close);}
  });
}
module.exports={install};
