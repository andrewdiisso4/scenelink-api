'use strict';
// Real Chromium -> canonical UI -> actual API -> disposable native PostgreSQL.
// Run only through the isolated acceptance launcher against an empty loopback DB.
// External mail, OAuth, uploads, models and maps remain disabled and unaccepted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const {spawn, execFileSync} = require('node:child_process');
const {Pool} = require('pg');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const {chromium} = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence/account-social');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const steps = [], errors = [], requests = [], mobileSaveTargets = [];
let currentStage = 'setup', app, browser, pool, origin, page;
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd:ROOT, encoding:'utf8'}).trim();
const accessSecret = crypto.randomBytes(32).toString('hex');
const password = crypto.randomBytes(24).toString('base64url');
const memberID = 'b532045e-1a5f-4d78-950a-4daa0c801002';
const adminID = 'b532045e-1a5f-4d78-950a-4daa0c801001';
function note(name) { currentStage=name; console.log('[account-browser] '+name); }
async function freePort() { const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port; }
async function stage(name, action) { note(name); await action();steps.push({name,result:'passed'}); }
async function context(viewport={width:1440,height:1100}) {
  const ctx = await browser.newContext({viewport, serviceWorkers:'block', reducedMotion:'reduce'});
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if(url.origin===origin || ['data:','blob:'].includes(url.protocol))return route.continue();
    return route.abort('blockedbyclient');
  });
  const p=await ctx.newPage(); p.setDefaultTimeout(10000);
  p.on('pageerror',e=>errors.push({stage:currentStage,message:e.message}));
  p.on('response',r=>{const u=new URL(r.url());if(u.origin===origin&&u.pathname.startsWith('/api/'))requests.push({method:r.request().method(),path:u.pathname,status:r.status()});});
  await p.goto(origin+'/profile.html');
  await p.locator('#access-secret').fill(accessSecret);
  await p.getByRole('button',{name:'Unlock test environment'}).click();
  await p.waitForFunction(()=>!!window.SLAuthUI);
  return {ctx,p};
}
async function openAuth(p,mode='login') {
  // Opening the shipped dialog through its public UI controller; all form entry
  // and submission below uses real rendered controls, with no session injection.
  await p.evaluate(mode=>window.SLAuthUI.open(mode),mode);
  await p.locator('.sl-auth-overlay.open').waitFor();
}
async function login(p,email) {
  await openAuth(p);await p.locator('#slLoginEmail').fill(email);await p.locator('#slLoginPassword').fill(password);
  await p.locator('#slLoginForm .sl-auth-submit').click();
  await p.waitForFunction(()=>window.SLAuth?.isAuthed()===true);
  await p.locator('.sl-auth-overlay.open').waitFor({state:'hidden'});
  await p.locator('#slSocialProfile .slsp-hero h1').waitFor();
}
async function shot(p,name,fullPage=false) {
  await p.screenshot({path:path.join(OUT,name+'.png'),fullPage,animations:'disabled'});
  const dimensions=await p.evaluate(()=>({width:innerWidth,body:document.documentElement.scrollWidth}));
  assert(dimensions.body<=dimensions.width+1,'No horizontal overflow: '+name+' '+JSON.stringify(dimensions));
}
async function assertSaveTapTarget(p,control,label) {
  await control.scrollIntoViewIfNeeded();
  await p.evaluate(()=>new Promise(requestAnimationFrame));
  const result=await control.evaluate(el=>{
    const r=el.getBoundingClientRect();
    const points=[[.2,.2],[.5,.2],[.8,.2],[.2,.5],[.5,.5],[.8,.5],[.2,.8],[.5,.8],[.8,.8],[.05,.5],[.95,.5],[.5,.05],[.5,.95]];
    const hits=points.map(([x,y])=>{
      const at={x:r.left+r.width*x,y:r.top+r.height*y},hit=document.elementFromPoint(at.x,at.y);
      return {...at,clear:!!hit&&(hit===el||el.contains(hit)),interceptor:hit&&!el.contains(hit)?{tag:hit.tagName,id:hit.id,class:hit.className}:null};
    });
    const launch=document.querySelector('.sl-concierge-launcher'),l=launch?.getBoundingClientRect();
    const launcherVisible=!!l&&l.width>0&&l.height>0&&getComputedStyle(launch).visibility!=='hidden';
    return {viewport:{width:innerWidth,height:innerHeight},target:{x:r.x,y:r.y,width:r.width,height:r.height},hits,
      launcherVisible,launcherOverlap:launcherVisible&&r.left<l.right&&r.right>l.left&&r.top<l.bottom&&r.bottom>l.top};
  });
  mobileSaveTargets.push({label,...result});
  assert(result.target.width>=44&&result.target.height>=44,label+' has a 44px touch target');
  assert.equal(result.launcherOverlap,false,label+' is clear of the floating Concierge');
  assert(result.hits.every(hit=>hit.clear),label+' interior and edge hit points reach Save: '+JSON.stringify(result));
}
async function assertRoomWelcomeDeferred(p) {
  await p.waitForFunction(()=>!!window.SLOnboarding);
  assert.equal(await p.evaluate(()=>localStorage.getItem('sl_onboarded')),null,'Fresh browser has no completed or dismissed welcome preference');
  // Exercise the automatic scroll trigger without dismissing an overlay or
  // pre-seeding a preference to hide the first-visit navigation regression.
  await p.evaluate(()=>window.dispatchEvent(new Event('scroll')));
  assert.equal(await p.locator('#sl-ob-overlay').count(),0,'A private-room link takes precedence over automatic welcome');
  assert.equal(await p.evaluate(()=>localStorage.getItem('sl_onboarded')),null,'Deferring welcome does not change its durable preference');
}
async function verifyBannerClearance(p) {
  await p.locator('#slVerificationBanner').waitFor();
  await p.evaluate(()=>new Promise(requestAnimationFrame));
  const bounds=await p.evaluate(()=>({header:document.getElementById('mainHeader').getBoundingClientRect().bottom,banner:document.getElementById('slVerificationBanner').getBoundingClientRect().top}));
  assert(bounds.banner>=bounds.header-1,'Verification prompt clears the shared header: '+JSON.stringify(bounds));
}
async function search(p,query) {
  await p.locator('#slspTabFriends').click();await p.locator('#slspSearchInput').fill(query);
  await p.locator('#slspSearchForm [type=submit]').click();
  await p.locator('#slspSearchResults .slsp-person').waitFor();
}
async function db(sql,values=[]) {return (await pool.query(sql,values)).rows;}
async function waitUntil(fn,label,timeoutMs=5000) {for(let i=0;i<Math.ceil(timeoutMs/50);i++){if(await fn())return;await delay(50);}throw Error('Timed out: '+label);}
(async()=>{
  const database=new URL(process.env.TEST_DATABASE_URL||'');
  assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SCENELINK_TEST_ALLOW_SCHEMA_INIT,'yes');
  assert(['postgres:','postgresql:'].includes(database.protocol));assert.equal(database.search,'');assert.equal(database.hash,'');
  assert(!/[?#]/.test(process.env.TEST_DATABASE_URL),'Database URL overrides are forbidden');
  assert(!fs.existsSync(path.join(ROOT,'.env'))&&!fs.existsSync(path.join(process.cwd(),'.env')),'Prepared checkout without .env required');
  assert.equal(database.hostname,'127.0.0.1');
  assert.equal(database.pathname,'/scenelink_release_qa_20261123_browser');assert(database.port);
  pool=new Pool({connectionString:database.href});
  assert.equal((await db("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'"))[0].n,0);
  const nativeVersion=(await db('SHOW server_version'))[0].server_version;
  const port=await freePort();origin='http://127.0.0.1:'+port;
  const env={...process.env,NODE_ENV:'test',DATABASE_URL:database.href,PORT:String(port),
    ACCEPTANCE_MODE:'isolated-synthetic',ACCEPTANCE_ENVIRONMENT_ID:'scenelink-release-qa-20261123',
    ACCEPTANCE_DB_NAME:database.pathname.slice(1),ACCEPTANCE_DB_HOST:'127.0.0.1',ACCEPTANCE_PUBLIC_ORIGIN:origin,
    ACCEPTANCE_ACCESS_SECRET:accessSecret,ACCEPTANCE_FIXTURE_PASSWORD:password,JWT_SECRET:crypto.randomBytes(48).toString('hex'),RENDER_GIT_COMMIT:sourceCommit};
  for(const key of Object.keys(env))if(/^(SMTP_|OPENAI_|GOOGLE_|APPLE_|APNS_|FCM_|CLOUDINARY_|SENTRY_|TICKETMASTER_|RESEND_|SENDGRID_|MAILGUN_)/.test(key)||['ADMIN_SECRET','RUN_ALL_SQL_MIGRATIONS'].includes(key))delete env[key];
  app=spawn(process.execPath,['qa/acceptance/start.cjs'],{cwd:ROOT,env,stdio:['ignore','pipe','pipe']});
  let appLog='';for(const stream of [app.stdout,app.stderr])stream.on('data',b=>{appLog=(appLog+b.toString()).slice(-6000);});
  await waitUntil(async()=>{if(app.exitCode!==null)throw Error('Isolated app exited: '+appLog);try{return (await fetch(origin+'/__acceptance/health')).ok;}catch{return false;}},'isolated health',30000);
  fs.mkdirSync(OUT,{recursive:true});
  // This directory contains generated QA evidence. A failed rerun must never
  // upload a previous successful receipt or screenshots it did not recapture.
  for(const name of fs.readdirSync(OUT)){
    const file=path.join(OUT,name);if(/\.(png|json)$/.test(name)&&fs.lstatSync(file).isFile())fs.unlinkSync(file);
  }
  browser=await chromium.launch({...(process.env.SCENELINK_CHROMIUM?{executablePath:process.env.SCENELINK_CHROMIUM}:{}),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const member=await context();page=member.p;
  await stage('Desktop and mobile login, signup, recovery visuals',async()=>{
    await openAuth(page);await page.locator('.sl-auth-official-logo').evaluate(img=>img.decode());await shot(page,'login-desktop');
    await page.setViewportSize({width:390,height:844});await shot(page,'login-mobile');
    const closeSize=await page.locator('.sl-auth-close').boundingBox();assert(closeSize.width>=44&&closeSize.height>=44,'Auth close target is at least 44px in both dimensions');
    assert((await page.locator('#slLoginEmail').evaluate(el=>parseFloat(getComputedStyle(el).fontSize)))>=16,'Mobile auth inputs retain readable 16px text');
    await page.locator('[data-tab=signup]').click();await shot(page,'signup-mobile');
    await page.locator('#slSignupForm .sl-auth-submit').scrollIntoViewIfNeeded();await shot(page,'signup-mobile-submit');
    await page.locator('[data-tab=login]').click();await page.locator('[data-action=forgot]').click();await shot(page,'recovery-mobile');
    await page.locator('#slRecoveryEmail').fill('qa.member@example.invalid');await page.locator('#slRecoveryForm .sl-auth-submit').click();
    await page.locator('[data-sl-error].show').waitFor();assert.match(await page.locator('[data-sl-error]').textContent(),/could not confirm/);
    assert.equal(await page.locator('[data-sl-success].show').count(),0);
    const contrast=await page.locator('[data-sl-error]').evaluate(el=>{
      const css=getComputedStyle(el),lum=value=>{const rgb=value.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
      const fg=lum(css.color),bg=lum(css.backgroundColor);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
    });
    assert(contrast>=4.5,'Auth error text retains at least 4.5:1 contrast');await shot(page,'recovery-error-mobile');
    await page.locator('.sl-auth-close').click();await page.setViewportSize({width:1440,height:1100});
  });
  await stage('Business entry preserves the QA origin, pending ownership review and disabled recovery',async()=>{
    const owner=await context({width:390,height:844}), p=owner.p;
    try {
      // Header evidence must use Chromium without Fetch interception. The real
      // QA CSP still blocks external assets and connections on this context.
      await owner.ctx.unrouteAll({behavior:'wait'});
      const externalBusinessRequests=[];
      owner.ctx.on('request',request=>{
        if(['fetch','xhr'].includes(request.resourceType())&&new URL(request.url()).origin!==origin)externalBusinessRequests.push(request.resourceType());
      });
      await p.addInitScript(()=>{
        window.__qaBusinessConnectionViolations=[];
        document.addEventListener('securitypolicyviolation',event=>{
          if(['connect-src','form-action'].includes(event.effectiveDirective))window.__qaBusinessConnectionViolations.push(event.effectiveDirective);
        });
      });
      const businessPage=await p.goto(origin+'/business.html#business-access');
      assert.equal(businessPage.headers()['referrer-policy'],'no-referrer','The private business document keeps the strict QA default');
      await p.locator('#bizLoginOverlay.active').waitFor();
      async function submit(path,selector){
        const pending=p.waitForResponse(r=>r.request().method()==='POST'&&r.url()===origin+'/api/business/'+path);
        await p.locator(selector).click();
        const response=await pending, headers=await response.request().allHeaders();
        assert.equal(headers.origin,origin,path+' preserves the actual browser origin');
        assert.equal(headers.referer,origin+'/',path+' sends no page path, query or fragment in Referer');
        return response;
      }
      await p.locator('#bzForgotLink').click();
      await p.locator('#bzForgotEmail').fill('qa.owner@example.invalid');
      const recovery=await submit('forgot-password','#bzForgotSubmit');
      assert.equal(recovery.status(),503);
      assert.equal((await recovery.json()).code,'ACCEPTANCE_MAIL_DISABLED');
      await p.waitForFunction(()=>document.getElementById('bzForgotError').textContent.includes('disabled'));
      assert.equal(await p.locator('#bzForgotSuccess').isVisible(),false);
      assert.equal((await db("SELECT reset_token IS NULL AND reset_token_expires IS NULL AS reset_absent FROM business_users WHERE email='qa.owner@example.invalid'"))[0].reset_absent,true);

      await p.locator('#bzFormForgot [data-form-switch=login]').click();
      await p.locator('#bizLoginOverlay [data-form=claim]').click();
      await p.locator('#bzClaimName').fill('QA Browser Claim');
      await p.locator('#bzClaimEmail').fill('qa.browser.claim@example.invalid');
      await p.locator('#bzClaimPass').fill(password);
      const claim=await submit('claim','#bzClaimSubmit');
      assert.equal(claim.status(),202);
      const claimed=await claim.json();
      assert.equal(claimed.pending_review,true);assert.equal(claimed.user.status,'pending');assert.equal(claimed.user.venue_id,null);
      await p.waitForFunction(()=>document.getElementById('bizAccessStatus').textContent.includes('awaiting ownership review'));
      assert.equal(await p.locator('#bizDashboard.active').count(),0);
      assert.equal((await db("SELECT count(*)::int AS n FROM business_venues WHERE business_user_id IN (SELECT id FROM business_users WHERE email='qa.browser.claim@example.invalid')"))[0].n,0);

      await p.locator('#bizLoginBtn').click();
      await p.locator('#bzEmail').fill('qa.browser.claim@example.invalid');
      await p.locator('#bzPass').fill(password);
      const pendingOwner=await submit('login','#bzLoginSubmit');
      assert.equal(pendingOwner.status(),403);
      assert.match((await pendingOwner.json()).error,/approved, active account/,'The business approval check, not the outer Origin gate, denies pending owners');
      await p.waitForFunction(()=>document.getElementById('bzLoginError').textContent.includes('approved'));
      assert.equal(await p.locator('#bizDashboard.active').count(),0);

      await p.locator('#bzEmail').fill('qa.owner@example.invalid');
      await p.locator('#bzPass').fill(password);
      const approvedOwner=await submit('login','#bzLoginSubmit');
      assert.equal(approvedOwner.status(),200);
      assert.equal((await approvedOwner.json()).user.status,'active');
      await p.locator('#bizDashboard.active').waitFor();
      assert.equal(await p.locator('#bdVName').innerText(),'QA Harbor Table');
      assert.deepEqual(await p.evaluate(()=>window.__qaBusinessConnectionViolations),[]);
      await p.reload();await p.locator('#bizDashboard.active').waitFor();
      assert.equal(await p.locator('#bdVName').innerText(),'QA Harbor Table');
      assert.equal(await p.evaluate(()=>localStorage.getItem('sl_jwt_token')),null,'Business access remains separate from a consumer session');
      assert.deepEqual(await p.evaluate(()=>window.__qaBusinessConnectionViolations),[]);
      assert.deepEqual(externalBusinessRequests,[]);
      assert.equal((await db("SELECT to_regclass('public.scenelink_acceptance_mail_attempt') AS ledger"))[0].ledger,null);
    } finally { await owner.ctx.close(); }
  });
  await stage('Real password sign-in and profile customization persist through reload',async()=>{
    await login(page,'qa.member@example.invalid');
    await page.locator('[data-action=edit]').click();
    await page.locator('#slspEditForm [name=display_name]').fill('Casey · QA member');
    await page.locator('#slspEditForm [name=bio]').fill('Fictional account for SceneLink release testing. Coffee, live music, and plans with friends.');
    await page.locator('#slspEditForm [name=neighborhood]').fill('South End');
    await page.locator('#slspEditForm [name=city]').fill('Boston');
    await page.locator('#slspEditForm [name=social_instagram]').fill('https://www.instagram.com/scenelink_qa_fixture/');
    await page.locator('#slspEditForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#slspActionStatus')?.textContent.includes('Profile saved and read back'));
    const saved=(await db('SELECT display_name,bio,city,social_links,profile_revision FROM users WHERE id=$1',[memberID]))[0];
    assert.equal(saved.display_name,'Casey · QA member');assert.equal(saved.city,'Boston');assert.equal(saved.social_links[0].provider,'instagram');assert(saved.profile_revision>0);
    await page.reload();await page.locator('#slSocialProfile .slsp-hero h1').waitFor();assert.equal(await page.locator('#slSocialProfile .slsp-hero h1').textContent(),saved.display_name);
    await shot(page,'profile-desktop');await page.setViewportSize({width:390,height:844});await shot(page,'profile-mobile');
    await page.locator('[data-action=edit]').click();
    await page.locator('#slspEdit').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await shot(page,'profile-editor-mobile');
    await page.locator('[data-action=cancel-edit]').click();await page.setViewportSize({width:1440,height:1100});
  });
  await stage('Explore saves require an account and persist through the real favorites API',async()=>{
    const guest=await context({width:390,height:844});
    try {
      await guest.p.goto(origin+'/explore.html',{waitUntil:'domcontentloaded'});
      await guest.p.locator('.sl-view-btn[data-view="list"]').click();
      const guestSave=guest.p.locator('.sl-list-card-save').first();
      await guestSave.waitFor({state:'visible'});
      // The legacy duplicate-save injector ran after initial rendering. Exercise
      // the complete shipped page after that delay, not just the first paint.
      await delay(1700);
      for(const width of [320,390,430]){
        await guest.p.setViewportSize({width,height:844});
        await guest.p.locator('.sl-concierge-launcher').waitFor({state:'hidden'});
        await guest.p.locator('.sl-explore-header .slus-ai').waitFor({state:'visible'});
        await assertSaveTapTarget(guest.p,guestSave,'guest Explore list '+width);
      }
      await guest.p.setViewportSize({width:390,height:844});
      const entryRequests=requests.length;
      const aiEntry=guest.p.locator('.sl-explore-header .slus-ai');
      const aiTarget=new URL(await aiEntry.getAttribute('href'),origin);
      assert(/^\/explore(?:\.html)?$/.test(aiTarget.pathname)&&aiTarget.searchParams.get('ai')==='1','Header AI entry targets the real Explore search');
      await aiEntry.click();
      await guest.p.locator('.sl-assistant-overlay .sl-assistant-dialog[role="dialog"]').waitFor({state:'visible'});
      assert.match(await guest.p.locator('#slAISearchDisclosure').innerText(),/sends this prompt.*selected filters.*OpenAI/);
      assert.equal(await guest.p.locator('#slAssistantInput').inputValue(),'','Opening real AI does not invent or submit a prompt');
      assert.equal(await guest.p.locator('#slConciergePanel').count(),0,'Real AI does not load the separate planning widget');
      await guest.p.keyboard.press('Escape');
      await guest.p.locator('.sl-assistant-overlay').waitFor({state:'hidden'});
      assert.equal(await aiEntry.evaluate(el=>el===document.activeElement),true,'Closing real AI restores its header entry');
      await guest.p.locator('.sl-view-btn[data-view="map"]').click();
      const floatingAsk=guest.p.locator('.sl-concierge-launcher');
      await floatingAsk.waitFor({state:'visible'});
      assert.equal(await floatingAsk.getAttribute('aria-label'),'Plan with Concierge');
      await floatingAsk.click();
      await guest.p.locator('#slConciergePanel').waitFor({state:'visible'});
      assert.equal(await guest.p.locator('.slc-input').inputValue(),'','Planning opens an empty editable draft');
      await guest.p.keyboard.press('Escape');
      await guest.p.locator('#slConciergePanel').waitFor({state:'hidden'});
      assert.equal(await floatingAsk.evaluate(el=>el===document.activeElement),true,'Closing planning restores its launcher');
      assert(!requests.slice(entryRequests).some(r=>r.method==='POST'&&(r.path.includes('concierge')||r.path==='/api/venues/ai-search')),'Opening real AI or planning never submits a prompt');
      await guest.p.locator('.sl-view-btn[data-view="list"]').click();
      await floatingAsk.waitFor({state:'hidden'});
      await assertSaveTapTarget(guest.p,guestSave,'guest Explore list after map return');
      const guestRequests=requests.length;
      await guestSave.click();
      await guest.p.locator('.sl-auth-overlay.open').waitFor({state:'visible'});
      assert.equal(await guest.p.locator('.sl-list-card .sl-save-btn').count(),0,'No delayed duplicate Save control');
      assert(!requests.slice(guestRequests).some(r=>r.method!=='GET'&&r.path.startsWith('/api/favorites')),'A guest click cannot write favorites');
      assert.equal(await guestSave.getAttribute('aria-pressed'),'false');
    } catch (error) {
      // Keep the failing guest page, not the unrelated signed-in page, as
      // evidence of mobile clipping or an element intercepting a real tap.
      await guest.p.screenshot({path:path.join(OUT,'explore-guest-failure.png'),fullPage:true}).catch(()=>{});
      const hitTest=await guest.p.evaluate(()=>{
        const describe=el=>{
          if(!el)return null;
          const r=el.getBoundingClientRect(),s=getComputedStyle(el);
          return {tag:el.tagName,id:el.id,class:el.className,rect:{x:r.x,y:r.y,width:r.width,height:r.height},position:s.position,zIndex:s.zIndex,overflowX:s.overflowX,overflowY:s.overflowY,pointerEvents:s.pointerEvents,flexShrink:s.flexShrink};
        };
        const button=document.querySelector('.sl-list-card-save'),r=button?.getBoundingClientRect();
        return {viewport:{width:innerWidth,height:innerHeight},elements:['.sl-list-card-save','.sl-list-card-imgwrap','.sl-list-card','#slListCards','.sl-list-header','.sl-nearby-controls'].map(selector=>({selector,...describe(document.querySelector(selector))})),atCenter:r?document.elementsFromPoint(r.x+r.width/2,r.y+r.height/2).slice(0,12).map(describe):[]};
      }).catch(()=>null);
      fs.writeFileSync(path.join(OUT,'explore-guest-failure.json'),JSON.stringify({tested_commit:sourceCommit,hitTest},null,2)+'\n');
      throw error;
    } finally { await guest.ctx.close(); }
    await page.goto(origin+'/explore.html',{waitUntil:'domcontentloaded'});
    await page.locator('.sl-view-btn[data-view="list"]').click();
    const save=page.locator('.sl-list-card-save').first();
    await save.waitFor({state:'visible'});
    const venueID=await save.getAttribute('data-sl-venue-id');
    assert.match(venueID,/^[0-9a-f-]{36}$/i);
    const count=async()=>(await db('SELECT count(*)::int AS n FROM favorites WHERE user_id=$1 AND venue_id=$2',[memberID,venueID]))[0].n;
    assert.equal(await count(),0,'The fictional account starts without this favorite');
    const saveRequests=requests.length;
    await save.click();
    await waitUntil(async()=>await count()===1,'Real saved favorite row');
    await waitUntil(async()=>(await save.getAttribute('aria-pressed'))==='true','Saved state after API readback');
    assert(requests.slice(saveRequests).some(r=>r.method==='POST'&&r.path==='/api/favorites/'+venueID&&r.status===200));
    await page.reload();
    await page.locator('.sl-view-btn[data-view="list"]').click();
    const restored=page.locator('.sl-list-card-save[data-sl-venue-id="'+venueID+'"]');
    await restored.waitFor({state:'visible'});
    await waitUntil(async()=>(await restored.getAttribute('aria-pressed'))==='true','Saved favorite survives full page reload');
    assert.equal(await count(),1);
    await page.setViewportSize({width:390,height:844});
    await assertSaveTapTarget(page,restored,'signed-in saved Explore list 390');
    await shot(page,'explore-real-saved-mobile');
    await restored.click();
    await waitUntil(async()=>await count()===0,'Real favorite removal');
    await waitUntil(async()=>(await restored.getAttribute('aria-pressed'))==='false','Removed state after API readback');
    const writes=requests.slice(saveRequests).filter(r=>r.path==='/api/favorites/'+venueID&&['POST','DELETE'].includes(r.method));
    assert.deepEqual(writes.map(r=>r.method),['POST','DELETE'],'One explicit save and one removal, no duplicate writes');
    await page.setViewportSize({width:1440,height:1100});
    await page.goto(origin+'/profile.html');
    await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
  });
  await stage('Full venue page posts one keyboard-accessible community review and reads it back after reload',async()=>{
    const venueID='b532045e-1a5f-4d78-950a-4daa0c802001',content='Native browser acceptance review for this fictional QA venue only.';
    await page.goto(origin+'/venue?venue='+venueID,{waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'QA Harbor Table',exact:true}).waitFor();
    await page.waitForFunction(id=>window.SLAuth?.user()?.id===id,memberID);
    assert.equal(await page.locator('#slVenuePage [role="dialog"]').count(),0,'A venue has a full page, not an automatic dialog');
    assert.equal(await page.locator('#slMapCanvas').count(),0,'Attributed provider photos are not placed over a non-Google map');
    assert.equal(await page.locator('header a[href="/business#business-access"]').count(),1,'Business access remains reachable from the header');
    assert.equal(await page.locator('footer a[href="/business#business-access"]').count(),1,'Business access remains reachable from the footer');
    assert.equal(await page.locator('a[href="/explore?ai=1"]').count(),2,'Both venue navigation entries use real AI search');
    const before=requests.length;
    await page.locator('[data-review-venue]').click();
    const stars=page.locator('#slRatingStars input[name="sl-review-rating"]');
    await stars.first().focus();await stars.first().press('End');
    await stars.last().press('ArrowLeft');
    assert.equal(await page.locator('#slRatingStars input:checked').inputValue(),'4');
    await page.locator('#slReviewText').fill(content);
    const posted=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/reviews');
    await page.locator('#slReviewSubmit').click();
    const response=await posted;assert.equal(response.status(),201);const receipt=await response.json();
    assert.match(receipt.review.id,/^[0-9a-f-]{36}$/i);assert.equal(receipt.review.venue_id,venueID);assert.equal(receipt.review.user_id,memberID);assert.equal(receipt.review.rating,4);assert.equal(receipt.review.content,content);assert.equal(receipt.replayed,false);
    await page.locator('[data-venue-reviews]').getByText(content,{exact:true}).waitFor();
    assert.equal((await db('SELECT count(*)::int AS n FROM reviews WHERE id=$1 AND user_id=$2 AND venue_id=$3 AND rating=4 AND content=$4',[receipt.review.id,memberID,venueID,content]))[0].n,1);
    assert.equal(requests.slice(before).filter(r=>r.method==='POST'&&r.path==='/api/reviews').length,1,'One submission creates one review');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('[data-venue-reviews]').getByText(content,{exact:true}).waitFor();
    for(const width of [320,390,820]){
      await page.setViewportSize({width,height:900});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'The full venue page fits width '+width);
      const target=await page.locator('[data-review-venue]').boundingBox();assert(target.width>=44&&target.height>=44,'Review entry remains touch sized');
      await shot(page,'venue-page-'+width,true);
    }
    await page.setViewportSize({width:1440,height:1100});
  });
  await stage('A single real consumer session carries across discovery, social, RSVP and business header',async()=>{
    for(const route of ['/explore.html','/events.html','/messages.html','/social-feed.html','/my-lists.html','/plan-with-friends.html','/business.html','/contact.html']){
      const verifiedSession=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/auth/me'&&r.status()===200);
      await page.goto(origin+route,{waitUntil:'domcontentloaded'});
      assert.equal((await (await verifiedSession).json()).user.id,memberID,route+' real session');
      await page.waitForFunction(id=>window.SLAuth?.user()?.id===id,memberID);
      assert.equal(await page.evaluate(()=>!!window.SLAuth.token()),true,route);
      await page.locator('.slus-input').waitFor({state:'visible'});
      assert.equal(await page.locator('.slus-input').count(),1,route);
      assert.equal(await page.locator('.sl-auth-overlay.open').count(),0,route);
    }
    await page.goto(origin+'/profile.html',{waitUntil:'domcontentloaded'});
    await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
    assert.equal(await page.locator('#slSocialProfile .slsp-hero h1').textContent(),'Casey · QA member');
  });
  const friend=await context();
  await stage('Search, request, recipient acceptance and shared friendship state',async()=>{
    await login(friend.p,'qa.admin@example.invalid');await search(page,'qa_admin');
    await page.locator('#slspSearchResults [data-action=request]').click();
    await waitUntil(async()=>!!(await db("SELECT 1 FROM friendships WHERE requester_id=$1 AND user_a_id=LEAST($1::uuid,$2::uuid) AND user_b_id=GREATEST($1::uuid,$2::uuid) AND status='pending'",[memberID,adminID])).length,'pending request');
    await friend.p.locator('#slspTabFriends').click();await friend.p.locator('#slspRequests [data-action=accept]').waitFor();
    await friend.p.locator('#slspRequests [data-action=accept]').click();
    await waitUntil(async()=>!!(await db("SELECT 1 FROM friendships WHERE requester_id=$1 AND user_a_id=LEAST($1::uuid,$2::uuid) AND user_b_id=GREATEST($1::uuid,$2::uuid) AND status='accepted'",[memberID,adminID])).length,'accepted request');
    await page.locator('#slspPanelFriends button[data-action=friends]').click();await page.locator('#slspFriends .slsp-person').waitFor();
    assert.equal(await page.locator('#slspFriends a[href*="/messages?to="]').count(),1);
    await waitUntil(async()=>(await page.locator('#slspSearchResults [data-action=remove]').textContent())==='Remove friend','search reflects accepted friendship');
    assert.equal(await page.locator('#slspActionStatus').textContent(),'');
    await page.setViewportSize({width:390,height:844});
    await page.locator('#slspPanelFriends').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await shot(page,'friends-mobile');
    await page.setViewportSize({width:1440,height:1100});
  });
  await stage('Directory shortlist carries into a private plan, explicit invitation, member vote and group choice',async()=>{
    const beforeRequests=requests.length;
    const beforeRooms=(await db('SELECT count(*)::int AS n FROM launch_rooms WHERE owner_id=$1',[memberID]))[0].n;
    const beforeLegacy=(await db('SELECT count(*)::int AS n FROM plans WHERE user_id=$1',[memberID]))[0].n;
    // Use the shipped launcher: the controller and its panel are lazy-loaded.
    await page.goto(origin+'/explore.html',{waitUntil:'domcontentloaded'});
    await page.locator('.sl-concierge-launcher').click();
    await page.locator('#slConciergePanel').waitFor({state:'visible'});
    await page.locator('.slc-input').fill('Dinner then drinks');
    await page.locator('.slc-input').press('Enter');
    const start=page.locator('[data-action="invite-friends"]').last();
    await start.waitFor({state:'visible'});
    const selectedIDs=[...new Set(await page.locator('.slc-venue-card[data-venue-id]').evaluateAll(cards=>cards.map(card=>card.dataset.venueId)))].sort();
    const availableFixtures=['b532045e-1a5f-4d78-950a-4daa0c802001','b532045e-1a5f-4d78-950a-4daa0c802002','b532045e-1a5f-4d78-950a-4daa0c802003'];
    assert(selectedIDs.length>0,'The real directory returned at least one usable venue');
    assert(selectedIDs.every(id=>availableFixtures.includes(id)),'Only active fictional directory venues are proposed');
    await start.click();
    const review=page.locator('.slc-shortlist-review').last();
    const form=review.locator('.slc-shortlist-form');
    await form.waitFor({state:'visible'});
    await waitUntil(async()=>(await review.getAttribute('data-shortlist-state'))==='ready','Current venue preview');
    await form.locator('[name="name"]').fill('QA group shortlist');
    await form.locator('[name="event_date"]').fill('2026-12-12');
    await form.locator('[name="description"]').fill('Dinner choices for our group.');
    assert.equal((await db('SELECT count(*)::int AS n FROM launch_rooms WHERE owner_id=$1',[memberID]))[0].n,beforeRooms,'Review alone does not create a plan');
    await page.setViewportSize({width:390,height:844});
    await form.locator('[data-action="create-shortlist"]').scrollIntoViewIfNeeded();
    await shot(page,'private-shortlist-review-mobile');
    await form.locator('[data-action="create-shortlist"]').click();
    const open=review.locator('a[data-action="open-shortlist"]');
    await open.waitFor({state:'visible'});
    await waitUntil(async()=>(await review.getAttribute('data-shortlist-state'))==='complete','All shortlist venues confirmed by final readback');
    assert.match(await review.locator('[data-shortlist-status]').textContent(),new RegExp('^'+selectedIDs.length+' of '+selectedIDs.length+' venues are in your private plan\\.'));
    const href=await open.getAttribute('href');
    const roomID=new URL(href,origin).searchParams.get('room_id');
    assert.match(roomID,/^[0-9a-f-]{36}$/i);
    const saved=(await db("SELECT owner_id,name,description,to_char(event_date,'YYYY-MM-DD') AS event_date,state FROM launch_rooms WHERE id=$1",[roomID]))[0];
    assert.deepEqual(saved,{owner_id:memberID,name:'QA group shortlist',description:'Dinner choices for our group.',event_date:'2026-12-12',state:'planning'});
    assert.deepEqual((await db('SELECT venue_id FROM launch_room_options WHERE room_id=$1 ORDER BY venue_id',[roomID])).map(row=>row.venue_id),selectedIDs,'All reviewed choices persist through the real room API');
    assert.equal((await db('SELECT count(*)::int AS n FROM launch_rooms WHERE owner_id=$1',[memberID]))[0].n,beforeRooms+1);
    assert.equal((await db('SELECT 1 FROM launch_room_members WHERE room_id=$1',[roomID])).length,0,'Creating a shortlist does not add or invite friends');
    assert.equal((await db('SELECT count(*)::int AS n FROM plans WHERE user_id=$1',[memberID]))[0].n,beforeLegacy,'Legacy itineraries are not changed');
    const handoffRequests=requests.slice(beforeRequests);
    assert(handoffRequests.some(r=>r.method==='POST'&&r.path==='/api/concierge'&&r.status===200),'The shipped directory flow is exercised without a model fixture');
    assert(!handoffRequests.some(r=>r.method!=='GET'&&/^\/api\/plans(?:\/|$)/.test(r.path)),'No legacy-plan write during handoff');
    assert(!handoffRequests.some(r=>r.method==='POST'&&r.path.endsWith('/invitations')),'No automatic invitation');
    await Promise.all([page.waitForURL(url=>url.searchParams.get('room_id')===roomID),open.click()]);
    await page.locator('#slRoomDetail [data-act="venue-detail"]').first().waitFor();
    assert.equal(await page.locator('#slRoomDetail [data-act="venue-detail"]').count(),selectedIDs.length);
    await assertRoomWelcomeDeferred(page);
    await page.reload();
    await page.locator('#slRoomDetail [data-act="venue-detail"]').first().waitFor();
    assert.equal(await page.locator('#slRoomDetail h2').textContent(),'QA group shortlist');
    assert.equal(await page.locator('#slRoomDetail [data-act="venue-detail"]').count(),selectedIDs.length);
    await page.waitForFunction(()=>{
      const room=document.getElementById('slRoomDetail'),title=room?.querySelector('h2')?.getBoundingClientRect();
      return document.activeElement===room&&title&&title.top>=0&&title.bottom<=innerHeight;
    });
    await assertRoomWelcomeDeferred(page);
    await shot(page,'private-shortlist-persisted-mobile');
    await page.setViewportSize({width:1440,height:1100});
    await page.locator('#slRoomFriend').selectOption(adminID);
    await page.locator('#slInviteFriend [type="submit"]').click();
    await waitUntil(async()=>(await db('SELECT status FROM launch_room_members WHERE room_id=$1 AND user_id=$2',[roomID,adminID]))[0]?.status==='pending','Explicit in-app invitation');
    await friend.p.goto(origin+'/plan-with-friends.html?room_id='+roomID);
    await friend.p.locator('#slRoomDetail [data-act="accept-invite"]').waitFor();
    await friend.p.waitForFunction(()=>document.activeElement===document.getElementById('slRoomDetail'));
    assert.equal(await friend.p.locator('#slRoomDetail [data-act="vote"]').count(),0,'Pending invite does not grant plan access');
    await friend.p.locator('#slRoomDetail [data-act="accept-invite"]').click();
    const chosenID=selectedIDs[0];
    const friendVote=friend.p.locator('#slRoomDetail [data-act="vote"][data-choice="yes"][data-venue="'+chosenID+'"]');
    await friendVote.waitFor();
    await friendVote.click();
    await waitUntil(async()=>(await db('SELECT choice FROM launch_room_votes WHERE room_id=$1 AND venue_id=$2 AND user_id=$3',[roomID,chosenID,adminID]))[0]?.choice==='yes','Accepted member vote');
    await page.locator('#slRoomDetail [data-act="refresh-room"]').click();
    const option=page.locator('#slRoomDetail .sl-item').filter({has:page.locator('[data-act="decide"][data-venue="'+chosenID+'"]')});
    await option.getByText('1 yes · 0 maybe · 0 no — votes from members',{exact:true}).waitFor();
    await option.locator('[data-act="decide"]').click();
    await waitUntil(async()=>(await db('SELECT state FROM launch_rooms WHERE id=$1',[roomID]))[0]?.state==='confirmed','Owner group choice');
    await page.locator('#slRoomDetail').getByText('Not a venue booking.',{exact:true}).waitFor();
    assert.equal((await db('SELECT selected_venue_id FROM launch_rooms WHERE id=$1',[roomID]))[0].selected_venue_id,chosenID);
    await page.setViewportSize({width:390,height:844});
    await page.locator('#slRoomDetail').scrollIntoViewIfNeeded();
    await shot(page,'private-shortlist-confirmed-mobile');
    await page.setViewportSize({width:1440,height:1100});
    await page.goto(origin+'/profile.html');
    await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
    await page.locator('#slspTabFriends').click();
    await page.locator('#slspFriends .slsp-person').waitFor();
    await friend.p.goto(origin+'/profile.html');
    await friend.p.locator('#slSocialProfile .slsp-hero h1').waitFor();
  });
  await stage('Saved itinerary preview, private copy, reopening and accepted invitation use the real room API',async()=>{
    // Persist only fictional historical source rows in this already guarded,
    // disposable database. Every preview/copy/reopen action below uses the
    // shipped rendered controls and real API; no endpoint response is mocked.
    const itineraryID=crypto.randomUUID(),name='QA saved itinerary browser fixture';
    const venueIDs=['b532045e-1a5f-4d78-950a-4daa0c802001','b532045e-1a5f-4d78-950a-4daa0c802002'];
    const unavailableID='b532045e-1a5f-4d78-950a-4daa0c802004';
    await db("INSERT INTO plans(id,user_id,name,description,date) VALUES($1,$2,$3,'PRIVATE_SOURCE_NOTES',(CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date+14)",[itineraryID,memberID,name]);
    await db("INSERT INTO plan_members(plan_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member')",[itineraryID,memberID,adminID]);
    for(const [order,id] of [venueIDs[0],venueIDs[1],venueIDs[0],unavailableID].entries()){
      await db("INSERT INTO plan_stops(plan_id,venue_id,sort_order,notes,arrival_time) VALUES($1,$2,$3,'PRIVATE_STOP_NOTES','7:15 PM')",[itineraryID,id,order]);
    }
    const sourceSnapshot=async()=>({
      plan:(await db('SELECT to_jsonb(p) AS row FROM plans p WHERE id=$1',[itineraryID]))[0].row,
      stops:(await db('SELECT to_jsonb(s) AS row FROM plan_stops s WHERE plan_id=$1 ORDER BY sort_order,id',[itineraryID])).map(x=>x.row),
      members:(await db('SELECT to_jsonb(m) AS row FROM plan_members m WHERE plan_id=$1 ORDER BY user_id',[itineraryID])).map(x=>x.row)
    });
    const sourceBefore=await sourceSnapshot();
    const roomCount=async()=>(await db('SELECT count(*)::int AS n FROM launch_rooms WHERE owner_id=$1',[memberID]))[0].n;
    const beforeRooms=await roomCount(),beforeRequests=requests.length;
    const previousRoom=(await db('SELECT id FROM launch_rooms WHERE owner_id=$1 ORDER BY created_at,id LIMIT 1',[memberID]))[0].id;
    const endpoint='/api/rooms/from-itinerary/'+itineraryID;
    // Enter through the existing private plan link. Its canonical first-visit
    // handling remains active; do not preseed or dismiss welcome preferences.
    await page.goto(origin+'/plan-with-friends.html?room_id='+previousRoom);
    await page.locator('#slRoomDetail h2').waitFor();
    await page.locator('[data-act="legacy"]').click();
    await page.locator('#slLegacyPlans summary').filter({hasText:name}).click();
    const previewButton=page.locator('[data-act="preview-copy"][data-itinerary="'+itineraryID+'"]');
    await previewButton.click();
    const preview=page.locator('#slLegacyPlans [data-itinerary-preview]');
    const confirm=preview.locator('[data-act="confirm-copy"]');
    await confirm.waitFor({state:'visible'});
    assert.equal(await preview.locator('li').count(),2,'Repeated stops become two available voting choices');
    assert.match(await preview.textContent(),/1 unavailable venue/);
    assert.doesNotMatch(await preview.textContent(),/PRIVATE_|7:15|QA Pending Cafe/,'Private notes, time and unavailable venue identity do not enter the copy preview');
    assert.equal(await roomCount(),beforeRooms,'Preview alone creates no room');
    assert.equal((await db('SELECT 1 FROM saved_itinerary_room_copies WHERE plan_id=$1',[itineraryID])).length,0);
    assert(!requests.slice(beforeRequests).some(r=>r.method==='POST'&&r.path===endpoint),'Preview is read-only');
    await page.setViewportSize({width:390,height:844});
    await confirm.scrollIntoViewIfNeeded();await shot(page,'saved-itinerary-preview-mobile');
    const createdResponse=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===endpoint);
    await confirm.click();
    const response=await createdResponse;assert.equal(response.status(),201);
    const created=await response.json();assert.match(created.room_id,/^[0-9a-f-]{36}$/i);assert.equal(created.replayed,false);
    const roomID=created.room_id;
    await page.waitForFunction(name=>document.querySelector('#slRoomDetail h2')?.textContent===name,name);
    await page.waitForFunction(()=>document.querySelector('#slPlanStatus')?.textContent.includes('Private group plan created. No invitations or bookings were sent.'));
    assert.deepEqual(await db('SELECT room_id FROM saved_itinerary_room_copies WHERE plan_id=$1',[itineraryID]),[{room_id:roomID}]);
    assert.equal(await roomCount(),beforeRooms+1);
    const copied=(await db('SELECT owner_id,name,description,state,selected_venue_id FROM launch_rooms WHERE id=$1',[roomID]))[0];
    assert.deepEqual(copied,{owner_id:memberID,name,description:'',state:'planning',selected_venue_id:null});
    assert.deepEqual((await db('SELECT venue_id FROM launch_room_options WHERE room_id=$1 ORDER BY venue_id',[roomID])).map(x=>x.venue_id),venueIDs);
    assert.equal((await db('SELECT 1 FROM launch_room_members WHERE room_id=$1',[roomID])).length,0,'Historical members are not invited or copied');
    assert.equal((await db('SELECT 1 FROM launch_room_votes WHERE room_id=$1',[roomID])).length,0);
    assert.equal((await db('SELECT 1 FROM notifications WHERE ref_id=$1',[roomID])).length,0);
    assert.deepEqual(await sourceSnapshot(),sourceBefore,'The original plan, stops and historical membership are unchanged');
    await page.locator('#slRoomDetail').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    await shot(page,'saved-itinerary-copy-mobile');

    // A full reload followed by the same visible flow opens the original copy;
    // it must never issue another create request or leave a second room behind.
    await page.reload();await page.locator('#slRoomDetail h2').waitFor();
    await page.locator('[data-act="legacy"]').click();
    await page.locator('#slLegacyPlans summary').filter({hasText:name}).click();
    await page.locator('[data-act="preview-copy"][data-itinerary="'+itineraryID+'"]').click();
    const reopen=page.locator('[data-act="open-copied-room"][data-room="'+roomID+'"]');
    await reopen.waitFor({state:'visible'});
    assert.equal(await page.locator('#slLegacyPlans [data-act="confirm-copy"]').count(),0);
    await reopen.click();
    await page.waitForFunction(name=>document.querySelector('#slRoomDetail h2')?.textContent===name,name);
    assert.equal(await page.locator('#slRoomDetail [data-act="venue-detail"]').count(),2);
    assert.equal(await roomCount(),beforeRooms+1);
    assert.deepEqual(await db('SELECT room_id FROM saved_itinerary_room_copies WHERE plan_id=$1',[itineraryID]),[{room_id:roomID}]);
    assert.deepEqual(requests.slice(beforeRequests).filter(r=>r.method==='POST'&&r.path===endpoint).map(r=>r.status),[201],'One explicit UI create; reopening never duplicates it');
    assert(!requests.slice(beforeRequests).some(r=>r.method==='POST'&&r.path.endsWith('/invitations')),'Copying sends no invitation');

    // The existing second browser can read its historical itinerary, but gets
    // neither the owner-only copy control nor access to the new private room.
    await friend.p.goto(origin+'/plan-with-friends.html?room_id='+previousRoom);
    await friend.p.locator('#slRoomDetail h2').waitFor();
    await friend.p.locator('[data-act="legacy"]').click();
    await friend.p.locator('#slLegacyPlans summary').filter({hasText:name}).click();
    assert.equal(await friend.p.locator('[data-act="preview-copy"][data-itinerary="'+itineraryID+'"]').count(),0);
    const denied=await friend.p.evaluate(async paths=>{
      const statuses=[];
      for(const path of paths){const r=await fetch(path,{headers:{Authorization:'Bearer '+window.SLAuth.token()}});statuses.push(r.status);await r.text();}
      return statuses;
    },[endpoint,'/api/rooms/'+roomID]);
    assert.deepEqual(denied,[404,404],'The server denies both copy preview and copied-room access to a historical member');
    assert.deepEqual(await sourceSnapshot(),sourceBefore);

    // Historical membership conveys no room access. Only this new explicit
    // invitation and the recipient's acceptance can enable voting in the copy.
    const venueID=venueIDs[0],roomURL=origin+'/plan-with-friends.html?room_id='+roomID;
    await page.goto(roomURL);
    await page.locator('#slRoomDetail [data-act="venue-detail"]').first().waitFor();
    await page.locator('#slRoomFriend').selectOption(adminID);
    await page.locator('#slInviteFriend [type="submit"]').click();
    await waitUntil(async()=>(await db('SELECT status FROM launch_room_members WHERE room_id=$1 AND user_id=$2',[roomID,adminID]))[0]?.status==='pending','Saved copy explicit invitation');
    await friend.p.goto(roomURL);
    await friend.p.locator('#slRoomDetail [data-act="accept-invite"]').waitFor();
    assert.equal(await friend.p.locator('#slRoomDetail [data-act="vote"]').count(),0);
    await friend.p.locator('#slRoomDetail [data-act="accept-invite"]').click();
    await friend.p.locator('#slRoomDetail [data-act="vote"][data-choice="yes"][data-venue="'+venueID+'"]').click();
    await waitUntil(async()=>(await db('SELECT choice FROM launch_room_votes WHERE room_id=$1 AND venue_id=$2 AND user_id=$3',[roomID,venueID,adminID]))[0]?.choice==='yes','Saved copy member vote');
    assert.equal((await db('SELECT status FROM launch_room_members WHERE room_id=$1 AND user_id=$2',[roomID,adminID]))[0]?.status,'accepted');
    assert.deepEqual(await sourceSnapshot(),sourceBefore,'Inviting and voting in the copy preserve the historical source');
    await page.setViewportSize({width:1440,height:1100});
    await page.goto(origin+'/profile.html');await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
    await page.locator('#slspTabFriends').click();await page.locator('#slspFriends .slsp-person').waitFor();
    await friend.p.goto(origin+'/profile.html');await friend.p.locator('#slSocialProfile .slsp-hero h1').waitFor();
  });
  await stage('Privacy settings remove messaging and blocks remove friendship',async()=>{
    await friend.p.locator('#slspTabSettings').click();await friend.p.locator('#slspSettingsForm [name=allow_messages]').selectOption('none');
    await friend.p.locator('#slspSettingsForm [name=is_private]').check();await friend.p.locator('#slspSettingsForm [type=submit]').click();
    await friend.p.waitForFunction(()=>document.querySelector('#slspActionStatus')?.textContent.includes('Privacy settings saved and read back'));
    await page.locator('#slspTabFriends').click();
    await page.locator('#slspPanelFriends').waitFor({state:'visible'});
    await page.locator('#slspPanelFriends button[data-action=friends]').click();await waitUntil(async()=>(await page.locator('#slspFriends a[href*="/messages?to="]').count())===0,'message control removed');
    await page.goto(origin+'/profile?u='+adminID);await page.locator('#slSocialProfile [data-action=block]').waitFor();
    page.on('dialog',dialog=>dialog.accept());await page.locator('#slSocialProfile [data-action=block]').click();
    await waitUntil(async()=>!!(await db('SELECT 1 FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2',[memberID,adminID])).length,'block persisted');
    assert.equal((await db("SELECT 1 FROM friendships WHERE user_a_id=LEAST($1::uuid,$2::uuid) AND user_b_id=GREATEST($1::uuid,$2::uuid) AND status IN ('accepted','pending')",[memberID,adminID])).length,0);
    await page.goto(origin+'/profile#settings');await page.locator('#slspBlocked [data-action=unblock]').waitFor();await page.locator('#slspBlocked [data-action=unblock]').click();
    await waitUntil(async()=>(await db('SELECT 1 FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2',[memberID,adminID])).length===0,'unblock persisted');
    assert.equal((await db("SELECT 1 FROM friendships WHERE (user_a_id=$1 OR user_b_id=$1) AND status IN ('accepted','pending')",[memberID])).length,0);
  });
  await stage('Sign out everywhere revokes separate browser sessions and permits fresh sign-in',async()=>{
    const other=await context({width:390,height:844});
    try {
      await login(other.p,'qa.member@example.invalid');
      await other.p.locator('#slspTabSettings').click();await other.p.locator('#slAcctLogoutAll').waitFor({state:'visible'});
      // Both credentials come from real password sign-ins in independent browser
      // contexts. Keep them in fixture memory only; never log or persist them.
      const oldTokens=await Promise.all([page.evaluate(()=>window.SLAuth.token()),other.p.evaluate(()=>window.SLAuth.token())]);
      assert(oldTokens.every(token=>typeof token==='string'&&token.length>0)&&oldTokens[0]!==oldTokens[1],'Independent logins issue distinct real sessions');
      const beforeVersions=await db('SELECT id,auth_version FROM users WHERE id=ANY($1::uuid[])',[[memberID,adminID]]);
      assert.equal(beforeVersions.length,2);
      await page.locator('#slspTabSettings').click();await page.setViewportSize({width:390,height:844});
      const everywhere=page.getByRole('button',{name:'Sign out everywhere',exact:true});
      await everywhere.scrollIntoViewIfNeeded();
      const size=await everywhere.boundingBox();assert(size&&size.width>=44&&size.height>=44,'Sign out everywhere has a mobile 44px touch target');
      await shot(page,'sign-out-everywhere-mobile');
      // Observe real 401 revalidation even if the second browser notices the
      // revocation before the explicit reload below. No session state is injected.
      const otherDenied=other.p.waitForResponse(r=>r.status()===401&&new URL(r.url()).pathname.startsWith('/api/')&&r.request().headers().authorization==='Bearer '+oldTokens[1])
        .then(response=>response.json());
      otherDenied.catch(()=>{}); // The awaited assertion below still fails; keep earlier failures reportable.
      // Observe the exact backend response before passing its unchanged bytes
      // to Chromium. The app immediately navigates on success, which can retire
      // a normal CDP response handle before even an eager body read completes.
      // This is a real request with its real credentials and gate cookie, not a
      // mocked reply. DB version/count assertions below also prove one write.
      let capture, captureFailure;
      const revocation=new Promise((resolve,reject)=>{capture=resolve;captureFailure=reject;});
      const observeRevocation=async route=>{
        try {
          const response=await route.fetch();
          const receipt={status:response.status(),body:await response.json()};
          await route.fulfill({response});capture(receipt);
        } catch(error) {captureFailure(error);await route.abort();}
      };
      await page.route(origin+'/api/auth/logout-all',observeRevocation);
      const confirmed=page.waitForEvent('dialog');
      const beforeRequests=requests.length;
      const [dialog,response]=await Promise.all([confirmed,revocation,everywhere.click()]);
      await page.unroute(origin+'/api/auth/logout-all',observeRevocation);
      assert.match(dialog.message(),/every SceneLink session, including this browser/);
      assert.equal(response.status,200);assert.deepEqual(response.body,{ok:true,revoked_all:true});
      await page.waitForURL(origin+'/');await page.waitForFunction(()=>window.SLAuth&&!window.SLAuth.token());
      assert.equal(await page.locator('#slAcctSettings').count(),0);
      const afterVersions=await db('SELECT id,auth_version FROM users WHERE id=ANY($1::uuid[])',[[memberID,adminID]]);
      assert.equal(afterVersions.find(row=>row.id===memberID).auth_version,beforeVersions.find(row=>row.id===memberID).auth_version+1,'The real account version advances once');
      assert.equal(afterVersions.find(row=>row.id===adminID).auth_version,beforeVersions.find(row=>row.id===adminID).auth_version,'Another account is unchanged');
      assert.equal(requests.slice(beforeRequests).filter(r=>r.method==='POST'&&r.path==='/api/auth/logout-all').length,1,'One explicit all-session revocation');
      for(const oldToken of oldTokens){
        const denied=await page.evaluate(async token=>{
          const result=await fetch('/api/auth/me',{headers:{Authorization:'Bearer '+token},cache:'no-store'}),body=await result.json();
          return {status:result.status,code:body.code,cacheControl:result.headers.get('cache-control')};
        },oldToken);
        assert.equal(denied.status,401);assert.equal(denied.code,'AUTH_SESSION_INVALID');assert.match(denied.cacheControl,/no-store/);
      }
      // Revalidate through the real auth client and finish the matching 401
      // body before reloading. A polling response can otherwise lose its CDP
      // body when this explicit navigation retires the current document.
      await other.p.evaluate(()=>window.SLAuth.refresh());
      assert.equal((await otherDenied).code,'AUTH_SESSION_INVALID');
      await other.p.reload();
      await other.p.waitForFunction(()=>window.SLAuth&&!window.SLAuth.token());
      await other.p.locator('#slSocialProfile .slsp-hero h1').waitFor({state:'hidden'});
      await other.p.locator('#slAcctSettings').waitFor({state:'hidden'});
      await other.p.locator('#slSocialProfile .sl-auth-trigger').waitFor({state:'visible'});
      await shot(other.p,'sign-out-everywhere-other-session-mobile');

      await page.goto(origin+'/profile.html');await login(page,'qa.member@example.invalid');
      assert(await page.evaluate(tokens=>!tokens.includes(window.SLAuth.token()),oldTokens),'Fresh sign-in issues a new session');
      const fresh=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/auth/me');
      await page.reload();const refreshed=await fresh;assert.equal(refreshed.status(),200);assert.equal((await refreshed.json()).user.id,memberID);
      await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
      assert.equal(await page.locator('#slSocialProfile .slsp-hero h1').textContent(),'Casey · QA member');
      const unaffected=friend.p.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/auth/me');
      await friend.p.reload();const friendSession=await unaffected;assert.equal(friendSession.status(),200);assert.equal((await friendSession.json()).user.id,adminID);
      await friend.p.locator('#slSocialProfile .slsp-hero h1').waitFor();
      await page.setViewportSize({width:1440,height:1100});
    } finally { await other.ctx.close(); }
  });
  await stage('Cross-tab logout clears private state and revokes the session',async()=>{
    const second=await member.ctx.newPage();await second.goto(origin+'/profile');await second.locator('#slSocialProfile .slsp-hero h1').waitFor();
    const before=await page.evaluate(()=>window.SLAuth.token()); // Never recorded in logs/artifacts.
    await page.locator('#slspTabSettings').click();
    await page.locator('#slAcctLogout').click();await second.waitForFunction(()=>!window.SLAuth?.token());
    await second.waitForFunction(()=>!document.querySelector('#slAcctSettings'));
    const hash=crypto.createHash('sha256').update(before).digest('hex');
    await waitUntil(async()=>!!(await db('SELECT 1 FROM auth_revocations WHERE token_hash=$1',[hash])).length,'canonical token revocation');
    await page.waitForURL(origin+'/');await second.close();await page.goto(origin+'/profile');await page.waitForFunction(()=>!!window.SLAuthUI);
  });
  let newUser;
  await stage('Real signup queues one welcome email without a delivery claim',async()=>{
    await openAuth(page,'signup');
    await page.locator('#slSignupForm [name=display_name]').fill('Morgan · QA signup');await page.locator('#slSignupForm [name=username]').fill('qa_new_member');
    await page.locator('#slSignupForm [name=email]').fill('qa.signup@example.invalid');await page.locator('#slSignupForm [name=password]').fill(password);
    assert.equal(await page.locator('#slSignupForm [name=display_name]').inputValue(),'Morgan · QA signup','Signup focus preserves the display name');
    assert.equal(await page.locator('#slSignupForm [name=username]').inputValue(),'qa_new_member','Signup focus preserves the username');
    await page.locator('#slSignupForm .sl-auth-submit').click();await page.waitForFunction(()=>window.SLAuth?.isAuthed()===true);
    await page.locator('.sl-auth-overlay.open').waitFor({state:'hidden'});await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
    await verifyBannerClearance(page);await shot(page,'new-account-desktop');await page.setViewportSize({width:390,height:844});await verifyBannerClearance(page);await shot(page,'new-account-mobile');
    await page.locator('#slspTabSettings').click();await page.locator('#slAcctDeleteBtn').waitFor();
    await page.locator('#slAcctSettings').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await shot(page,'account-settings-mobile');
    newUser=(await db("SELECT id FROM users WHERE email='qa.signup@example.invalid'"))[0];assert(newUser);
    const queued=await db('SELECT status FROM signup_welcome_emails WHERE user_id=$1',[newUser.id]);assert.deepEqual(queued,[{status:'pending'}]);
  });
  await stage('Verification banner reaches the real mail-disabled guard without issuing a token',async()=>{
    const requestStart=requests.length;
    // Observe a clone without changing the canonical request or consuming the
    // response used by the banner. The body read is bounded and records no token.
    await page.evaluate(()=>{
      const request=window.fetch.bind(window);
      window.__qaVerificationReply=null;
      window.fetch=function(input,options){
        const pending=request(input,options);
        if(input!=='/api/auth/verification/request'||options?.method!=='POST')return pending;
        window.fetch=request;
        return pending.then(response=>{
          const timer=setTimeout(()=>{if(window.__qaVerificationReply===null)window.__qaVerificationReply={error:'response-body-timeout'};},3000);
          let bodyRead;
          try{bodyRead=response.clone().json();}
          catch(_){clearTimeout(timer);window.__qaVerificationReply={error:'response-body-unavailable'};return response;}
          bodyRead.then(body=>{
            if(window.__qaVerificationReply===null)window.__qaVerificationReply={status:response.status,code:body?.code};
          },()=>{if(window.__qaVerificationReply===null)window.__qaVerificationReply={error:'response-body-unavailable'};}).finally(()=>clearTimeout(timer));
          return response;
        });
      };
    });
    const pending=page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===origin+'/api/auth/verification/request');
    await page.locator('#slVerificationBanner button').click();
    const response=await pending;
    assert.equal(response.status(),503);
    await page.waitForFunction(()=>window.__qaVerificationReply!==null);
    assert.deepEqual(await page.evaluate(()=>window.__qaVerificationReply),{status:503,code:'ACCEPTANCE_MAIL_DISABLED'});
    assert.equal(requests.slice(requestStart).filter(r=>r.method==='POST'&&r.path==='/api/auth/verification/request').length,1);
    const headers=await response.request().allHeaders();
    assert.equal(headers.origin,origin);
    assert.equal(headers.referer,origin+'/');
    await page.waitForFunction(()=>document.querySelector('#slVerificationBanner [role=status]')?.textContent.includes('temporarily unavailable'));
    const refusals=await page.evaluate(async()=>{
      const results=[];
      for(const [path,method] of [['/api/auth/verification/request?probe=1','POST'],['/api/auth/verification/request/','POST'],['/api/auth/verification/request','GET'],['/api/auth/verification/request','PUT']]){
        const response=await fetch(path,{method,mode:'same-origin',referrerPolicy:'strict-origin',
          headers:{'Content-Type':'application/json'},...(method==='GET'?{}:{body:'{}'})});
        results.push({status:response.status,code:(await response.json()).code});
      }
      return results;
    });
    assert(refusals.every(r=>r.status===503&&r.code==='ACCEPTANCE_MAIL_DISABLED'));
    assert.equal((await db('SELECT count(*)::int AS n FROM email_verification_tokens WHERE user_id=$1',[newUser.id]))[0].n,0);
    assert.equal((await db("SELECT to_regclass('public.scenelink_acceptance_mail_attempt') AS ledger"))[0].ledger,null);
    assert.deepEqual(await db('SELECT status FROM signup_welcome_emails WHERE user_id=$1',[newUser.id]),[{status:'pending'}]);
  });
  await stage('Newly signed-up member can sign out and sign back in with the same credentials',async()=>{
    const logoutResponse=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/auth/logout');
    await page.locator('#slAcctLogout').click();
    assert.equal((await logoutResponse).status(),200);
    await page.waitForURL(origin+'/');
    await page.waitForFunction(()=>window.SLAuth && !window.SLAuth.token());
    await page.goto(origin+'/profile.html',{waitUntil:'domcontentloaded'});
    const entry=page.locator('header .sl-auth-trigger:visible').first();
    await entry.click();
    const signInResponse=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/auth/login');
    await page.locator('#slLoginEmail').fill('qa.signup@example.invalid');
    await page.locator('#slLoginPassword').fill(password);
    await page.locator('#slLoginForm .sl-auth-submit').click();
    const loggedIn=await signInResponse;
    assert.equal(loggedIn.status(),200);
    const account=(await loggedIn.json()).user;
    assert.equal(account.id,newUser.id);
    assert.equal(account.email_verified,false);
    await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
    assert.equal(await page.locator('#slSocialProfile .slsp-hero h1').textContent(),'Morgan · QA signup');
    await page.reload();
    await page.locator('#slSocialProfile .slsp-hero h1').waitFor();
    await page.waitForFunction(id=>window.SLAuth?.user()?.id===id,newUser.id);
    await page.locator('#slspTabSettings').click();
    await page.locator('#slAcctDeleteBtn').waitFor();
  });
  await stage('In-app permanent deletion clears the account, queue and current session',async()=>{
    await page.locator('#slAcctDeleteBtn').click();await page.locator('#slAcctPw').waitFor();
    await page.setViewportSize({width:390,height:844});await shot(page,'delete-mobile');
    await page.locator('#slAcctConfirm').fill('DELETE');await page.locator('#slAcctPw').fill(password);await page.locator('#slAcctConfirmBtn').click();
    await page.waitForFunction(()=>document.body.textContent.includes('Account deleted'));
    assert.equal((await db('SELECT 1 FROM users WHERE id=$1',[newUser.id])).length,0);
    assert.equal((await db('SELECT 1 FROM signup_welcome_emails WHERE user_id=$1',[newUser.id])).length,0);
    const receipt=(await db('SELECT user_id,email_hash,ip_address,deletion_reason FROM user_deletions WHERE user_id=$1',[newUser.id]))[0];
    assert(receipt);assert.equal(receipt.email_hash,null);assert.equal(receipt.ip_address,null);assert.equal(receipt.deletion_reason,null);
    assert.equal(await page.evaluate(()=>window.SLAuth.token()),'');
    assert.equal((await db('SELECT 1 FROM users WHERE id=ANY($1::uuid[])',[[memberID,adminID]])).length,2);
  });
  await stage('Isolated recovery screens and branded welcome email render at mobile and desktop widths',async()=>{
    await page.goto(origin+'/reset-password.html#token='+'a'.repeat(64));
    await page.locator('#newPassword:enabled').waitFor();assert(!page.url().includes('token'));
    await shot(page,'reset-mobile');
    await page.goto(origin+'/verify-email.html#token='+'b'.repeat(64));await page.locator('.sl-account-card').waitFor();assert(!page.url().includes('token'));
    await shot(page,'verify-mobile');
    const emailCtx=await browser.newContext({viewport:{width:900,height:1150},reducedMotion:'reduce'});const emailPage=await emailCtx.newPage();
    await emailCtx.route('**/*',route=>{
      const url=route.request().url();
      if(url==='https://scenelink.app/images/brand/welcome-scenelink-logo.png')return route.fulfill({contentType:'image/png',body:fs.readFileSync(path.join(ROOT,'web/frontend/images/brand/welcome-scenelink-logo.png'))});
      if(url.startsWith(origin+'/__welcome-preview/')){const variant=url.endsWith('/verified')?'verified':'unverified';return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(ROOT,'evidence/welcome-email',variant+'.html'))});}
      return route.abort('blockedbyclient');
    });
    for(const variant of ['unverified','verified']){
      await emailPage.goto(origin+'/__welcome-preview/'+variant);await emailPage.locator('img').first().waitFor();await emailPage.waitForFunction(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>0));
      await emailPage.setViewportSize({width:900,height:1150});await shot(emailPage,'welcome-'+variant+'-desktop',true);
      await emailPage.setViewportSize({width:390,height:1100});await shot(emailPage,'welcome-'+variant+'-mobile',true);
      await emailPage.route('**/welcome-scenelink-logo.png', route=>route.abort('blockedbyclient'));
      await emailPage.reload();
      await emailPage.getByText('Eat. Drink. Discover.',{exact:true}).waitFor({state:'visible'});
      await emailPage.getByRole('heading',{name:'Welcome to SceneLink',exact:true}).waitFor({state:'visible'});
      assert.equal(await emailPage.getByRole('link',{name:'Explore Boston',exact:true}).getAttribute('href'),'https://scenelink.app/explore.html');
      assert.equal(await emailPage.getByRole('link',{name:variant==='verified'?'Set up your profile':'Open your profile',exact:true}).getAttribute('href'),'https://scenelink.app/profile.html');
      assert(await emailPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'welcome must fit without its remote image');
      await shot(emailPage,'welcome-'+variant+'-images-blocked',true);
      await emailPage.unroute('**/welcome-scenelink-logo.png');
    }
    const newsletter=require('../src/services/mailer').newsletterConfirmEmail('T'.repeat(43));
    for(const width of [320,390,900]){
      await emailPage.setViewportSize({width,height:800});
      await emailPage.setContent(newsletter.html);
      const cancel=emailPage.getByRole('link',{name:'cancel this signup or unsubscribe',exact:true});
      assert.equal(await cancel.evaluate(link=>getComputedStyle(link).color),'rgb(247, 215, 134)');
      assert(await emailPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'newsletter must fit without horizontal scrolling');
      await shot(emailPage,'newsletter-'+width,true);
    }
    await emailCtx.close();
  });
  assert.deepEqual(errors,[],'No uncaught JavaScript errors in tested real pages');
  const sourceFiles=['src/launch/identity.js','src/launch/people.js','src/launch/media.js','src/launch/messages.js','src/launch/session.js','src/routes/oauth.js','src/services/mailer.js','web/frontend/js/sl-auth-core.js','web/frontend/js/sl-auth-ui.js','web/frontend/js/sl-bundle-7d.js','web/frontend/js/sl-social-profile.js','web/frontend/js/sl-social-messages.js','web/frontend/js/sl-account-settings.js','web/frontend/js/sl-reset-password.js','web/frontend/js/sl-email-verification.js','web/frontend/js/sl-verification-banner.js','web/frontend/css/sl-social-profile.css','web/frontend/css/sl-auth-ui.css','web/frontend/css/sl-account-entry.css','web/frontend/css/sl-bundle-7d.css','web/frontend/css/sl-design-system.css'];
  sourceFiles.push('web/frontend/js/ai-concierge-v5.js','web/frontend/js/sl-connected-plans.js','web/frontend/js/sl-onboarding.js','web/frontend/js/sl-bundle-7d-ui.js','src/launch/rooms.js','qa/account-browser-native.cjs');
  sourceFiles.push('web/frontend/js/explore-premium.js','web/frontend/js/product-evolution.js','web/frontend/js/production-pass.js','web/frontend/js/sl-connected-actions.js');
  sourceFiles.push('web/frontend/css/sl-recovery-layout.css','web/frontend/css/explore-premium.css','migrations/020_saved_itinerary_rooms.sql','src/launch/itinerary-copies.js','src/routes/plans.js','src/routes/business.js','web/frontend/js/sl-business-app.js','web/frontend/business.html');
  sourceFiles.push('src/launch/profile.js','src/launch/account-sessions.js','src/services/media-lifecycle.js','src/services/cloudinary-media.js','src/operations/media-cleanup.cjs','migrations/022_durable_media_cleanup.sql','qa/media-cleanup-native.cjs');
  sourceFiles.push('web/frontend/js/sl-social-core.js','web/frontend/js/sl-connected-api.js','web/frontend/js/sl-api.js','web/frontend/js/sl-report-modal.js','web/frontend/css/sl-social-messages.css');
  sourceFiles.push('web/frontend/venue.html','web/frontend/css/sl-venue-page.css','web/frontend/js/sl-venue-detail.js','web/frontend/js/sl-review-modal.js','web/frontend/js/sl-venue-events.js','web/frontend/js/sl-venue-photos.js','src/routes/reviews.js','src/services/google-place-photos.js','src/services/venue-ai-search.js');
  const receipt={scope:'isolated fictional browser acceptance; no real-provider or iOS certification',native_postgres:nativeVersion,browser:await browser.version(),tested_commit:sourceCommit,workflow_run_id:process.env.GITHUB_RUN_ID||null,
    source_sha256:Object.fromEntries(sourceFiles.map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,file))).digest('hex')])),steps,mobile_save_targets:mobileSaveTargets,api_responses:requests,uncaught_errors:errors,
    limitations:['SMTP inbox delivery not tested','Real Apple/Google OAuth not tested','Cloudinary upload and external cleanup not tested','Physical iOS, native accessibility and signed App Store build not tested','Recovery token validation uses separate route/DOM tests; these screenshots do not certify email delivery']};
  fs.writeFileSync(path.join(OUT,'browser-receipt.json'),JSON.stringify(receipt,null,2)+'\n');
  console.log('[account-browser] '+steps.length+' stages passed; artifacts: evidence/account-social');
})().catch(async error=>{
  if(page){try{
    fs.mkdirSync(OUT,{recursive:true});
    await page.screenshot({path:path.join(OUT,'failure.png'),fullPage:true});
    const visibleErrors=await page.locator('.sl-auth-error.show, .slsp-status[data-kind=error]').allTextContents();
    fs.writeFileSync(path.join(OUT,'failure-receipt.json'),JSON.stringify({stage:currentStage,tested_commit:sourceCommit,completed_steps:steps,api_responses:requests,uncaught_errors:errors,visible_error_copy:visibleErrors},null,2)+'\n');
  }catch{}}
  console.error('[account-browser] FAILED at '+currentStage+': '+error.stack);process.exitCode=1;
}).finally(async()=>{
  if(browser)await browser.close();
  if(app&&app.exitCode===null){app.kill('SIGTERM');await Promise.race([new Promise(resolve=>app.once('exit',resolve)),delay(5000)]);if(app.exitCode===null)app.kill('SIGKILL');}
  if(pool)await pool.end();
});
