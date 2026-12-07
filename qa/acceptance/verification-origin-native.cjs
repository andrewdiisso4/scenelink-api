'use strict';
// Native Chromium headers through the unchanged QA gate/bootstrap and shipped
// banner. The closed probe has no database, mailer, token issuer or provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const {installGate, validCookie, shell} = require('./gate.cjs');
const {script:browserScript} = require('./browser-bootstrap.cjs');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const {chromium} = require(moduleRoot ? path.join(moduleRoot,'playwright') : 'playwright');
const frontend = path.resolve(__dirname,'../../web/frontend');
const verificationPath = '/api/auth/verification/request';

test('native verification requests retain the QA origin without relaxing the gate', {timeout:30000}, async t => {
  const config = {environmentId:'local-verification-origin-probe',accessSecret:crypto.randomBytes(32).toString('hex')};
  const app = express(), observed = [];
  let admitted = 0, externalRequests = 0;
  app.use((req,res,next) => {
    if(req.path.startsWith('/api/')) {
      const record={method:req.method,path:req.originalUrl,
        origin:req.get('origin') || null,referer:req.get('referer') || null,
        mode:req.get('sec-fetch-mode') || null,
        gateCookie:validCookie(config,req.headers.cookie),bearer:req.get('authorization')==='Bearer synthetic-browser-account'};
      observed.push(record);
      const json=res.json;
      res.json=function(body){record.reply={status:this.statusCode,code:body?.code};return json.call(this,body);};
    }
    next();
  });
  installGate(app,config);
  app.get('/env.js',(req,res)=>res.type('application/javascript').send(browserScript(config.origin,'local-only')));
  for(const file of ['sl-fetch-guard.js','sl-verification-banner.js'])
    app.get('/js/'+file,(req,res)=>res.sendFile(path.join(frontend,'js',file)));
  app.get('/probe.html',(req,res)=>res.type('html').send(shell('Local verification probe',
    '<p>Synthetic browser account; mail is disabled.</p>'+
    '<script src="/env.js"></script><script src="/js/sl-fetch-guard.js"></script>'+
    '<script>window.SLAuth={user:function(){return {id:"synthetic",email_verified:false};},getToken:function(){return "synthetic-browser-account";}};</script>'+
    '<script src="/js/sl-verification-banner.js"></script>')));
  app.get('/opaque-origin.html',(req,res)=>res.set('Content-Security-Policy',
    "default-src 'none'; script-src 'unsafe-inline'; form-action "+config.origin+verificationPath+
    "; base-uri 'none'; sandbox allow-scripts allow-forms").type('html').send(
      '<!doctype html><title>Opaque origin control</title><form method="post" action="'+config.origin+verificationPath+'">'+
      '<input type="hidden" name="control" value="opaque-origin"><button id="opaqueSubmit">Submit local control</button></form>'));
  app.post(verificationPath,(req,res,next)=>{
    if(req.originalUrl!==verificationPath)return next();
    admitted++;
    res.status(503).json({code:'ACCEPTANCE_MAIL_DISABLED'});
  });
  app.use((req,res)=>res.sendStatus(404));
  const server = await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  config.origin = 'http://127.0.0.1:'+server.address().port;
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const browser = await chromium.launch({...(process.env.SCENELINK_CHROMIUM?{executablePath:process.env.SCENELINK_CHROMIUM}:{}),
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
  t.after(()=>browser.close());
  const context = await browser.newContext({serviceWorkers:'block'});
  // The real gate's same-origin CSP fences egress. Observe passively without
  // request interception or browser header overrides.
  context.on('request',request=>{
    const url=new URL(request.url());
    if(url.origin!==config.origin&&!['data:','blob:'].includes(url.protocol))externalRequests++;
  });
  await context.addInitScript(()=>{
    window.__qaOriginPolicyViolations=[];
    document.addEventListener('securitypolicyviolation',event=>window.__qaOriginPolicyViolations.push(event.effectiveDirective));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(config.origin+'/probe.html?local=only#synthetic-fragment');
  await page.locator('#access-secret').fill(config.accessSecret);
  await page.getByRole('button',{name:'Unlock test environment'}).click();
  await page.locator('#slVerificationBanner button').waitFor();

  await t.test('legacy no-referrer fetch: record native engine behavior behind the unchanged gate',async subtest=>{
    const before=admitted,start=observed.length;
    const status = await page.evaluate(async path=>{
      const response=await fetch(path,{method:'POST',mode:'same-origin',credentials:'omit',
        referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:'{}'});
      await response.json();
      return response.status;
    },verificationPath);
    assert.equal(observed.length,start+1,'one legacy-policy request');
    const request=observed.at(-1);
    assert.equal(request.referer,null);assert.equal(request.gateCookie,true);
    assert.equal(request.path,verificationPath);assert.equal(request.mode,'same-origin');assert.equal(request.bearer,false);
    assert([config.origin,'null'].includes(request.origin),'only the local or opaque origin is possible');
    assert.equal(status,request.origin==='null'?403:503);
    assert.equal(admitted,before+(request.origin==='null'?0:1));
    subtest.diagnostic('Chromium '+browser.version()+' legacy no-referrer Fetch Origin='+request.origin+'; status='+status);
  });

  await t.test('opaque-origin native form: the unchanged gate refuses null before the protected handler',async subtest=>{
    const opaquePage=await context.newPage();
    opaquePage.setDefaultTimeout(5000);
    await opaquePage.goto(config.origin+'/opaque-origin.html?private=control#private-fragment');
    assert.equal(await opaquePage.evaluate(()=>window.origin),'null','the source document has an opaque security origin');
    const before=admitted,start=observed.length;
    const pending=opaquePage.waitForResponse(response=>response.url()===config.origin+verificationPath&&response.request().method()==='POST');
    await opaquePage.locator('#opaqueSubmit').click();
    const response=await pending;
    assert.equal(observed.length,start+1,'one native form submission');
    assert.equal(observed.at(-1).origin,'null','the browser serializes the sandboxed document origin');
    assert.equal(observed.at(-1).path,verificationPath);assert.equal(observed.at(-1).mode,'navigate');
    assert.equal(observed.at(-1).referer,null);
    assert.equal(response.status(),403,'origin refusal occurs before the separate cookie check');
    assert.equal(observed.at(-1).reply.status,403);
    assert.equal(admitted,before,'the rejected form cannot enter the protected handler');
    // An opaque initiator may omit SameSite=Strict cookies; do not inject one
    // or pretend this form proves the valid-cookie path covered by the banner.
    subtest.diagnostic('Opaque form gate cookie present='+observed.at(-1).gateCookie+'; status='+response.status());
    assert.deepEqual(await opaquePage.evaluate(()=>window.__qaOriginPolicyViolations),[]);
    await opaquePage.close();
  });

  await t.test('the shipped banner reaches the closed mail probe with only an origin referrer',async()=>{
    const before=admitted;
    const pending=page.waitForResponse(response=>response.request().method()==='POST'&&response.url()===config.origin+verificationPath);
    await page.locator('#slVerificationBanner button').click();
    const response=await pending;
    assert.equal(response.status(),503,'The banner must pass the origin gate and reach mail-disabled handling');
    assert.deepEqual(observed.at(-1),{method:'POST',path:verificationPath,origin:config.origin,
      referer:config.origin+'/',mode:'same-origin',gateCookie:true,bearer:true,reply:{status:503,code:'ACCEPTANCE_MAIL_DISABLED'}});
    assert.equal(admitted,before+1);
    await page.waitForFunction(()=>document.querySelector('#slVerificationBanner [role=status]')?.textContent.includes('temporarily unavailable'));
    assert.equal(response.headers()['referrer-policy'],'no-referrer','The private document/response policy remains unchanged');
    assert.match(response.headers()['cache-control'],/private, no-store/);
  });

  await t.test('query, trailing slash and other methods cannot enter the exact closed probe',async()=>{
    const before=admitted;
    const results=await page.evaluate(async path=>{
      const results=[];
      for(const [address,method] of [[path+'?probe=1','POST'],[path+'/','POST'],[path,'GET'],[path,'PUT']]){
        const response=await fetch(address,{method,mode:'same-origin',referrerPolicy:'strict-origin',
          headers:{'Content-Type':'application/json'},...(method==='GET'?{}:{body:'{}'})});
        await response.text();results.push(response.status);
      }
      return results;
    },verificationPath);
    assert.deepEqual(results,[404,404,404,404]);
    assert.equal(admitted,before);
  });

  await t.test('external requests stay blocked and a valid origin cannot replace the access cookie',async()=>{
    const external=await page.evaluate(async()=>{
      try{await fetch('https://outside.example.invalid/api/auth/verification/request',{method:'POST',referrerPolicy:'strict-origin'});return 'allowed';}
      catch(error){return error.message;}
    });
    assert.match(external,/External requests are unavailable/);
    assert.equal(externalRequests,0,'The browser must make no off-origin requests');
    const before=admitted;
    await context.clearCookies();
    const status=await page.evaluate(async path=>{
      const response=await fetch(path,{method:'POST',mode:'same-origin',referrerPolicy:'strict-origin',
        headers:{'Content-Type':'application/json'},body:'{}'});
      await response.json();return response.status;
    },verificationPath);
    assert.equal(status,401);
    assert.equal(observed.at(-1).origin,config.origin);
    assert.equal(observed.at(-1).gateCookie,false);
    assert.equal(admitted,before);
  });
  assert.deepEqual(await page.evaluate(()=>window.__qaOriginPolicyViolations),[],'No unexpected page egress or CSP violation');
  assert.equal(externalRequests,0);
});
