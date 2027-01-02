const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const source=n=>fs.readFileSync(path.join(__dirname,'../frontend/js/',n),'utf8');
const tick=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function setup({sdk=true,core=false,publishedCSS=false}={}){
 const dom=new JSDOM('<body></body>',{url:'https://scenelink.app/',runScripts:'outside-only'}),w=dom.window;
 if(publishedCSS){const bundle=fs.readFileSync(path.join(__dirname,'../frontend/css/sl-bundle-7d.css'),'utf8');const match=bundle.match(/\/\* === css\/sl-auth-ui\.css === \*\/([\s\S]*?)(?=\/\* === css\/|$)/);assert(match);const style=w.document.createElement('style');style.textContent=match[1];w.document.head.append(style);}
 w.console.log=()=>{};w.SL_CONFIG={GOOGLE_CLIENT_ID:'test-client',APPLE_ENABLED:true,APPLE_CLIENT_ID:'test-apple'};
 const callbacks=[],apple=[],calls=[],init=[],timers=[];
 const native=w.setTimeout.bind(w);w.setTimeout=(fn,ms)=>{if(ms===60000||ms===10000){timers.push({fn,ms});return 100000+timers.length;}return native(fn,ms);};
 const google={initialize(o){callbacks.push(o);},renderButton(host,o){const b=w.document.createElement('button');b.textContent='Official Google';b.onclick=()=>o.click_listener();host.append(b);}};
 const install=()=>{w.google={accounts:{id:google}};w.AppleID={auth:{init(o){init.push(o);},signIn(){const d=deferred();apple.push(d);return d.promise;}}};};if(sdk)install();
 if(core){w.fetch=(url,options)=>{const d=deferred();calls.push({url,options,...d});return d.promise;};w.eval(source('sl-auth-core.js'));}
 else w.SLAuth={loginWithGoogle(token,options){const d=deferred();calls.push({provider:'google',token,options,...d});return d.promise;},loginWithApple(token,options){const d=deferred();calls.push({provider:'apple',token,options,...d});return d.promise;}};
 w.eval(source('sl-auth-ui.js'));
 const q=s=>w.document.querySelector(s),credential=(cb=callbacks.at(-1))=>'eyJhbGciOiJSUzI1NiJ9.'+Buffer.from(JSON.stringify({iss:'https://accounts.google.com',aud:'test-client',sub:'fictional-123',email:'test@example.invalid',email_verified:true,name:'Test Person',nonce:cb.nonce})).toString('base64url')+'.fictional-signature';
 return {w,q,callbacks,apple,calls,install,credential,init,timers,close:()=>w.close()};
}
const appleResult={authorization:{id_token:'fictional-apple-token'},user:{name:{firstName:'Test',lastName:'Person'},email:'test@example.invalid'}};
const respond=(call,token='session')=>call.resolve({ok:true,json:async()=>({token,user:{id:'fictional-oauth-user',display_name:'Test Person',username:'test'}})});
test('Google renders official visible control, no auto prompt, exchanges duplicate callback once',async()=>{const x=setup();try{x.w.SLAuthUI.open('signup');await tick();assert.equal(x.calls.length,0);assert.equal(x.q('[data-google-host]').textContent,'Official Google');assert.equal(x.q('[data-oauth="google-retry"]').hidden,true);x.q('[data-google-host] button').click();const cb=x.callbacks[0];cb.callback({credential:x.credential()});cb.callback({credential:x.credential()});await tick();assert.equal(x.calls.length,1);x.calls[0].resolve({display_name:'Test Person'});await tick();assert.match(x.q('[data-sl-success]').textContent,/Test Person/);}finally{x.close();}});
for(const action of ['close','tab','forgot'])test('stale Google popup rejected after '+action,async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();const old=x.callbacks[0],token=x.credential(old);if(action==='close'){x.w.SLAuthUI.close();x.w.SLAuthUI.open();}else if(action==='tab')x.q('[data-tab="signup"]').click();else x.q('[data-action="forgot"]').click();await tick();old.callback({credential:token});if(action!=='forgot')x.callbacks.at(-1).callback({credential:token});await tick();assert.equal(x.calls.length,0);if(action==='forgot')assert.equal(x.q('[data-sl-oauth-slot]').hidden,true);}finally{x.close();}});
test('SDK load deduplication and retry, never open Apple on loader click',async()=>{const x=setup({sdk:false});try{x.w.SLAuthUI.open();x.w.SLAuthUI.close();x.w.SLAuthUI.open();await tick();assert.equal(x.w.document.scripts.length,2);[...x.w.document.scripts].forEach(s=>s.onerror());await tick();assert.equal(x.w.document.scripts.length,0);x.q('[data-oauth="google-retry"]').click();x.q('[data-oauth="apple"]').click();assert.equal(x.w.document.scripts.length,2);assert.equal(x.apple.length,0);x.install();[...x.w.document.scripts].forEach(s=>s.onload());await tick();assert.equal(x.callbacks.length,1);assert.equal(x.q('[data-oauth="apple"]').disabled,false);}finally{x.close();}});
test('SDK initialization timeout allows retry and late load cannot alter closed modal',async()=>{const x=setup({sdk:false});try{x.w.SLAuthUI.open();[...x.w.document.scripts].forEach(s=>s.onload());x.timers.filter(t=>t.ms===10000).forEach(t=>t.fn());await tick();assert.equal(x.w.document.scripts.length,0);assert.equal(x.q('[data-oauth="google-retry"]').disabled,false);x.q('[data-oauth="google-retry"]').click();const load=x.w.document.scripts[0].onload;x.w.SLAuthUI.close();x.install();load();await tick();assert.equal(x.callbacks.length,0);}finally{x.close();}});
test('Apple preserves real click activation, forwards real name/token shapes, blocks duplicates',async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();assert.equal(x.init[0].redirectURI,'https://scenelink.app/');x.q('[data-oauth="apple"]').click();assert.equal(x.apple.length,1);x.q('[data-oauth="apple"]').click();assert.equal(x.apple.length,1);x.apple[0].resolve(appleResult);await tick();assert.equal(x.calls.length,1);assert.equal(x.calls[0].token.id_token,appleResult.authorization.id_token);assert.equal(x.calls[0].token.user.name.firstName,'Test');}finally{x.close();}});
for(const error of ['popup_closed_by_user','invalid_client','Popup blocked'])test('Apple recoverable error '+error,async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();if(error==='Popup blocked')x.w.AppleID.auth.signIn=()=>{throw new Error(error);};x.q('[data-oauth="apple"]').click();if(error!=='Popup blocked')x.apple[0].reject({error});await tick();assert.equal(x.q('[data-oauth="apple"]').disabled,false);if(error==='popup_closed_by_user')assert.equal(x.q('[data-sl-error]').classList.contains('show'),false);else assert.match(x.q('[data-sl-error]').textContent,error==='invalid_client'?/provider configuration/:/Popup blocked/);}finally{x.close();}});
for(const action of ['close','tab','cancel','timeout'])test('late Apple result ignored after '+action,async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();x.q('[data-oauth="apple"]').click();if(action==='close'){x.w.SLAuthUI.close();x.w.SLAuthUI.open();}else if(action==='tab')x.q('[data-tab="signup"]').click();else if(action==='cancel')x.q('[data-oauth-cancel]').click();else x.timers.find(t=>t.ms===60000).fn();await tick();x.apple[0].resolve(appleResult);await tick();assert.equal(x.calls.length,0);}finally{x.close();}});
test('disabled Apple configuration never loads SDK or shows an Apple button',async()=>{const x=setup({sdk:false});try{x.w.SL_CONFIG.APPLE_ENABLED=false;x.w.SLAuthUI.open();await tick();assert.equal(x.w.document.scripts.length,1);assert.equal(x.q('[data-oauth="apple"]'),null);assert.doesNotMatch(x.q('.sl-auth-overlay').textContent,/Apple/);assert.equal(x.apple.length,0);}finally{x.close();}});
test('Apple without a client ID shows no button, and the shipped config keeps Apple off until it is wired up',async()=>{const x=setup({sdk:false});try{x.w.SL_CONFIG.APPLE_CLIENT_ID='';x.w.SLAuthUI.open();await tick();assert.equal(x.q('[data-oauth="apple"]'),null);}finally{x.close();}
 assert.match(source('config.js'),/APPLE_ENABLED:\s*slAppleEnabled/);
 assert.match(source('config.js'),/appleEnabled === true/);});
test('inline account page: switch links, no close button, no focus trap, and Escape does not close',async()=>{const x=setup();try{const slot=x.w.document.createElement('div');x.w.document.body.append(slot);x.w.SLAuthUI.mountInline(slot,'signup');await tick();
 const overlay=x.q('.sl-auth-overlay');assert(slot.contains(overlay));assert(overlay.classList.contains('is-inline'));assert.equal(overlay.getAttribute('aria-modal'),null);assert.equal(overlay.getAttribute('role'),'region');
 assert.equal(x.q('[data-form="signup"]').hidden,false);const sw=x.q('[data-form="signup"] [data-switch="login"]');assert(sw&&!sw.closest('[hidden]'));sw.click();assert.equal(x.q('[data-form="login"]').hidden,false);
 overlay.dispatchEvent(new x.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert(overlay.classList.contains('open'));
 const email=x.q('#slLoginEmail');email.value='nope';email.dispatchEvent(new x.w.FocusEvent('focusout',{bubbles:true}));assert.equal(email.getAttribute('aria-invalid'),'true');
 assert.equal(x.w.SLAuthUI.isInline(),true);}finally{x.close();}});
test('modal keeps the switch links hidden (tabs already switch forms)',async()=>{const x=setup();try{x.w.SLAuthUI.open('login');await tick();x.w.document.querySelectorAll('.sl-auth-switch').forEach(el=>assert.equal(el.hidden,true));}finally{x.close();}});
test('Google exchange failure creates new callback; late success cannot alter reopened modal',async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();const cb=x.callbacks[0];cb.callback({credential:x.credential()});await tick();x.calls[0].reject(new Error('Network unavailable'));await tick();assert.equal(x.callbacks.length,2);assert.match(x.q('[data-sl-error]').textContent,/Network/);x.callbacks[1].callback({credential:x.credential()});await tick();assert.equal(x.calls[1].options.isCurrent(),true);x.w.SLAuthUI.close();x.w.SLAuthUI.open();await tick();assert.equal(x.calls[1].options.isCurrent(),false);x.calls[1].resolve({username:'old'});await tick();assert.equal(x.q('[data-sl-success]').classList.contains('show'),false);}finally{x.close();}});
for(const provider of ['Google','Apple'])test(provider+' core supports legacy calls and rejects cancelled completion',async()=>{const x=setup({core:true});try{const arg=provider==='Google'?'fictional-token':{id_token:'fictional-token',user:appleResult.user};let current=true;const old=x.w.SLAuth['loginWith'+provider](arg,{isCurrent:()=>current});current=false;respond(x.calls[0],'old');await assert.rejects(old,/superseded/);assert.equal(x.w.SLAuth.token(),'');const fresh=x.w.SLAuth['loginWith'+provider](arg);respond(x.calls[1]);assert.equal((await fresh).display_name,'Test Person');assert.equal(x.w.SLAuth.token(),'session');}finally{x.close();}});
test('popup result cannot replace newer pre-exchange session',async()=>{const x=setup();try{let token='';x.w.SLAuth.token=()=>token;x.w.SLAuthUI.open();await tick();x.q('[data-oauth="apple"]').click();token='new';x.apple[0].resolve(appleResult);await tick();assert.equal(x.calls.length,0);}finally{x.close();}});
test('provider iframe boundary is inert while pending; cancel remains keyboard accessible',async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();const slot=x.q('[data-sl-oauth-slot]'),cancel=x.q('[data-oauth-cancel]');x.q('[data-google-host] button').click();assert.equal(slot.inert,true);assert.equal(slot.hasAttribute('inert'),true);assert.equal(slot.getAttribute('aria-busy'),'true');assert.equal(slot.contains(cancel),false);cancel.focus();assert.equal(x.w.document.activeElement,cancel);cancel.click();await tick();assert.equal(slot.inert,false);assert.equal(slot.hasAttribute('aria-busy'),false);assert.equal(x.callbacks.length,2);}finally{x.close();}});
for(const formName of ['login','signup'])for(const valid of [false,true])test(formName+' '+(valid?'failed':'invalid')+' submission leaves Google usable',async()=>{const x=setup();try{x.w.SLAuth[formName]=()=>Promise.reject(new Error('Request failed'));x.w.SLAuthUI.open(formName);await tick();const form=x.q('[data-form="'+formName+'"]');for(const name of ['email','password','display_name','username'])if(form.elements.namedItem(name))Object.defineProperty(form,name,{value:form.elements.namedItem(name)});if(valid){form.email.value='test@example.invalid';form.password.value='fictional-password';if(formName==='signup'){form.display_name.value='Test Person';form.username.value='test_person';}}form.dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();assert.equal(x.callbacks.length,valid?2:1);x.callbacks.at(-1).callback({credential:x.credential()});await tick();assert.equal(x.calls.length,1);}finally{x.close();}});
test('core provider response cannot write session after modal close',async()=>{const x=setup({core:true});try{x.w.SLAuthUI.open();await tick();x.callbacks[0].callback({credential:x.credential()});await tick();assert.equal(x.calls.length,1);x.w.SLAuthUI.close();respond(x.calls[0]);await tick();assert.equal(x.w.SLAuth.token(),'');assert.equal(x.w.localStorage.getItem('sl_user_cache'),null);}finally{x.close();}});
test('Apple pending attempt rejects concurrent Google callback and Google timeout permits retry',async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();const cb=x.callbacks[0];x.q('[data-oauth="apple"]').click();cb.callback({credential:x.credential(cb)});await tick();assert.equal(x.calls.length,0);x.q('[data-oauth-cancel]').click();await tick();const old=x.callbacks.at(-1);x.q('[data-google-host] button').click();x.timers.filter(t=>t.ms===60000).at(-1).fn();await tick();old.callback({credential:x.credential(old)});await tick();assert.equal(x.calls.length,0);assert.match(x.q('[data-sl-error]').textContent,/took too long/);assert.equal(x.q('[data-sl-oauth-slot]').inert,false);}finally{x.close();}});
test('Apple supports subsequent-login response without name and rejects missing token',async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();x.q('[data-oauth="apple"]').click();x.apple[0].resolve({authorization:{}});await tick();assert.match(x.q('[data-sl-error]').textContent,/ID token/);assert.equal(x.calls.length,0);x.q('[data-oauth="apple"]').click();x.apple[1].resolve({authorization:{id_token:'later-login-token'}});await tick();assert.equal(x.calls[0].token.id_token,'later-login-token');assert.equal(x.calls[0].token.user,undefined);}finally{x.close();}});
test('Google malformed credential restores retry without calling backend',async()=>{const x=setup();try{x.w.SLAuthUI.open();await tick();x.callbacks[0].callback({credential:'not-a-jwt'});await tick();assert.equal(x.calls.length,0);assert.equal(x.callbacks.length,2);assert.match(x.q('[data-sl-error]').textContent,/invalid credential/);}finally{x.close();}});
function fillEmailForm(x,name){const f=x.q('[data-form="'+name+'"]');for(const key of ['email','password','display_name','username'])if(f.elements.namedItem(key))Object.defineProperty(f,key,{value:f.elements.namedItem(key)});f.email.value='test@example.invalid';f.password.value='fictional-password';if(name==='signup'){f.display_name.value='Test';f.username.value='test_person';}return f;}
for(const name of ['login','signup'])for(const outcome of ['resolve','reject'])test('interrupted '+name+' '+outcome+' cannot alter reopened provider UI',async()=>{const x=setup();try{const pending=deferred();let options;x.w.SLAuth[name]=(...args)=>{options=args.at(-1);return pending.promise;};x.w.SLAuthUI.open(name);await tick();const f=fillEmailForm(x,name);f.dispatchEvent(new x.w.Event('submit',{cancelable:true}));assert.equal(f.querySelector('.sl-auth-submit').disabled,true);x.w.SLAuthUI.close();x.w.SLAuthUI.open(name);await tick();assert.equal(options.isCurrent(),false);assert.equal(f.querySelector('.sl-auth-submit').disabled,false);x.q('[data-oauth="apple"]').click();if(outcome==='resolve')pending.resolve({username:'old'});else pending.reject(Object.assign(new Error('old failure'),{code:'AUTH_SUPERSEDED'}));await tick();assert.equal(x.q('[data-sl-error]').classList.contains('show'),false);assert.equal(x.q('[data-sl-success]').classList.contains('show'),false);assert.equal(x.q('[data-sl-oauth-slot]').inert,true);}finally{x.close();}});
for(const name of ['login','signup'])test(name+' delayed close cannot close newer modal',async()=>{const x=setup();try{const scheduled=[];const native=x.w.setTimeout.bind(x.w);x.w.setTimeout=(fn,ms)=>{if(ms===400||ms===500){scheduled.push(fn);return 777;}return native(fn,ms);};x.w.SLAuth[name]=()=>Promise.resolve({username:'test'});x.w.SLAuthUI.open(name);await tick();fillEmailForm(x,name).dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();assert.equal(scheduled.length,1);x.w.SLAuthUI.close();x.w.SLAuthUI.open();await tick();scheduled[0]();assert.equal(x.q('.sl-auth-overlay').classList.contains('open'),true);}finally{x.close();}});
for(const name of ['login','signup'])test(name+' core cannot commit after modal closes',async()=>{const x=setup({core:true});try{x.w.SLAuthUI.open(name);await tick();fillEmailForm(x,name).dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();assert.equal(x.calls.length,1);x.w.SLAuthUI.close();respond(x.calls[0]);await tick();assert.equal(x.w.SLAuth.token(),'');}finally{x.close();}});
test('successful email delayed close cannot interrupt Google in the same modal',async()=>{const x=setup();try{const scheduled=[];const native=x.w.setTimeout.bind(x.w);x.w.setTimeout=(fn,ms)=>{if(ms===400){scheduled.push(fn);return 778;}return native(fn,ms);};x.w.SLAuth.login=()=>Promise.resolve({username:'test'});x.w.SLAuthUI.open();await tick();fillEmailForm(x,'login').dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();x.q('[data-google-host] button').click();scheduled[0]();assert.equal(x.q('.sl-auth-overlay').classList.contains('open'),true);assert.equal(x.q('[data-sl-oauth-slot]').inert,true);}finally{x.close();}});

for(const mode of ['login','signup'])test('published auth CSS hides retry, shows it on failure, then hides it on recovery: '+mode,async()=>{
 const x=setup({publishedCSS:true});
 try{
  const retry=()=>x.q('[data-oauth="google-retry"]');
  const state=(hidden,disabled)=>{assert.equal(retry().hidden,hidden);assert.equal(retry().disabled,disabled);assert.equal(x.w.getComputedStyle(retry()).display,hidden?'none':'flex');};
  x.w.SLAuthUI.open(mode);await tick();state(true,false);
  assert.equal(x.w.getComputedStyle(x.q('[data-oauth-cancel]')).display,'none');
  const initialize=x.w.google.accounts.id.initialize;
  x.w.SLAuthUI.close();x.w.google.accounts.id.initialize=()=>{throw new Error('Local SDK fixture failure');};
  x.w.SLAuthUI.open(mode);await tick();state(false,false);
  x.w.google.accounts.id.initialize=initialize;retry().click();state(false,true);await tick();state(true,false);
  x.q('[data-action="forgot"]').click();await tick();assert.equal(x.w.getComputedStyle(x.q('[data-sl-oauth-slot]')).display,'none');
  x.w.SLAuthUI.open(mode);await tick();state(true,false);
  assert.equal(x.w.document.querySelectorAll('.sl-auth-overlay').length,1);assert.equal(x.calls.length,0);
 }finally{x.close();}
});

test('Google nonce mismatch explains the expired session and resets the button',async()=>{
 const x=setup();
 try{
  x.w.SLAuthUI.open('login');await tick();
  x.q('[data-google-host] button').click();
  const bad='eyJhbGciOiJSUzI1NiJ9.'+Buffer.from(JSON.stringify({nonce:'expired-session'})).toString('base64url')+'.sig';
  x.callbacks[0].callback({credential:bad});await tick();
  assert.equal(x.calls.length,0);
  assert.match(x.q('[data-sl-error]').textContent,/Sign-in session expired — please tap Continue with Google again/);
  assert.equal(x.q('[data-sl-oauth-slot]').inert,false);
  assert.equal(x.q('[data-form="login"] .sl-auth-submit').disabled,false);
  assert.equal(x.q('[data-oauth-cancel]').hidden,true);
 }finally{x.close();}
});

test('unverified signup stays open, asks for the inbox, and can resend',async()=>{
 const x=setup();
 const scheduled=[];
 const native=x.w.setTimeout.bind(x.w);
 x.w.setTimeout=(fn,ms)=>{if(ms===500||ms===400){scheduled.push(ms);return 1;}return native(fn,ms);};
 const calls=[];
 x.w.fetch=async url=>{calls.push(String(url));return {status:202};};
 x.w.SLAuth.signup=()=>Promise.resolve({username:'new_person',display_name:'New Person',email_verified:false,verification_delivery:'sent'});
 x.w.SLAuth.token=()=>'session-token';
 try{
  x.w.SLAuthUI.open('signup');await tick();
  fillEmailForm(x,'signup').dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();
  assert.equal(scheduled.length,0);
  assert.match(x.q('[data-sl-success]').textContent,/Check your inbox to confirm your email/);
  assert.equal(x.q('.sl-auth-overlay').classList.contains('open'),true);
  assert.equal(x.q('[data-resend-verification]').hidden,false);
  x.q('[data-resend-verification]').click();await tick();
  assert.equal(calls[0],'/api/auth/verification/request');
  assert.match(x.q('[data-resend-status]').textContent,/Check your inbox to confirm your email/);
 }finally{x.close();}
});

for(const [label,userAgent,visible] of [
 ['Instagram iOS webview', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 1.0', true],
 ['Gmail iOS webview', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', true],
 ['Android in-app webview', 'Mozilla/5.0 (Linux; Android 13; Pixel; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36', true],
 ['Safari', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', false],
]) test(label+' in-app sign-in prompt is '+(visible?'shown':'hidden'),async()=>{
 const x=setup();
 let copied='';
 Object.defineProperty(x.w.navigator,'userAgent',{value:userAgent,configurable:true});
 x.w.navigator.clipboard={writeText:async value=>{copied=value;}};
 try{
  x.w.SLAuthUI.open('login');await tick();
  const banner=x.q('[data-inapp-banner]');
  if(!visible){assert.equal(banner,null);return;}
  assert.equal(banner.hidden,false);
  assert.match(banner.textContent,/Using an in-app browser\? Open SceneLink in Safari for Google or Apple sign-in, or continue with email below/);
  x.q('[data-copy-link]').click();await tick();
  assert.equal(copied,'https://scenelink.app/');
 }finally{x.close();}
});
