'use strict';
const sensitive=/^(?:authorization|cookie|setcookie|xadminsecret|xapikey|password|newpassword|currentpassword|passwordconfirmation|token|idtoken|refreshtoken|accesstoken|secret|apikey|jwt|credential|authorizationcode|clientsecret|code|privatekey|browserverifier|tokenenvelope|ciphertext|appletokenkeysjson|appleprivatekey|httprequestbody|requestbody|body)$/i;
function key(value){return String(value).replace(/[^a-z0-9]/gi,'');}
function url(value){
 if(typeof value!=='string')return value;
 // Query strings can be standalone; match encoded field names before comparison.
 return value.replace(/([?&#]|^)([^=?&#]+)=([^&#]*)/g,(all,prefix,name)=>{let decoded;try{decoded=decodeURIComponent(name);}catch{return prefix+'[scrubbed]';}return sensitive.test(key(decoded))?prefix+name+'=[scrubbed]':all;});
}
function scrubEvent(event){
 try{
  const seen=new WeakSet();
  function visit(value,depth=0){
   if(!value||typeof value!=='object')return;
   seen.add(value);
   for(const name of Object.keys(value)){
    if(sensitive.test(key(name))){value[name]='[scrubbed]';continue;}
    if(['url','query_string','queryString'].includes(name))value[name]=url(value[name]);
    if(value[name]&&typeof value[name]==='object'){
     if(depth>=12||seen.has(value[name]))value[name]='[scrubbed]';else visit(value[name],depth+1);
    }
   }
  }
  visit(event);
  if(event.request){
   if(event.request.data!==undefined)event.request.data='[scrubbed]';
   if(event.request.cookies!==undefined)event.request.cookies='[scrubbed]';
  }
  if(event.user){delete event.user.email;delete event.user.username;delete event.user.ip_address;}
  if(event.contexts?.runtime)delete event.contexts.runtime.env;
  // Provider exceptions and breadcrumb messages may interpolate raw request forms.
  for(const item of event.exception?.values||[])if(item.value!==undefined)item.value='[scrubbed]';
  for(const item of event.breadcrumbs||[])if(item.message!==undefined)item.message='[scrubbed]';
  for(const item of event.spans||[])if(item.description!==undefined)item.description='[scrubbed]';
  if(event.message!==undefined)event.message='[scrubbed]';
  return event;
 }catch{return{level:'error',message:'Telemetry details could not be sanitized.'};}
}
module.exports={scrubEvent,url};
