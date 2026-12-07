const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const moduleRoot=process.env.SCENELINK_BROWSER_MODULE_ROOT;
const {chromium}=require(moduleRoot?path.join(moduleRoot,'playwright'):'playwright');
const root=path.resolve(__dirname,'../web/frontend');
const eventId='12abcdef-1234-5678-9012-123456789abc';
const aiCapabilities={enabled:false,source:null,requires_opt_in:true};
const types={'.js':'application/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname.startsWith('/api/')){
 const data=u.pathname==='/api/search/universal'?{venues:[{id:'qa-1',name:'Harbor Test Kitchen',slug:'harbor-qa',neighborhood:'South Boston',cuisine:'American'}],events:[{id:eventId,title:'Harbor Review Night',date:'2099-01-02',venue_name:'Harbor Test Kitchen'}]} :
  u.pathname==='/api/venues/ai-search/capabilities'?aiCapabilities :
  u.pathname==='/api/events/'+eventId?{event:{id:eventId,title:'Harbor Review Night',date:'2099-01-02',venue_name:'Harbor Test Kitchen',source_review_status:'reviewed',rsvp_is_reservation:false}} : [];
 res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(data));
 }
 let filename=u.pathname==='/'?'index.html':u.pathname.slice(1);
 if(!path.extname(filename))filename+='.html';
 const file=path.resolve(root,filename);
 if(!file.startsWith(root+'/')||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.statusCode=404;return res.end();}
 res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
 fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({...(process.env.SCENELINK_CHROMIUM?{executablePath:process.env.SCENELINK_CHROMIUM}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
 for(const width of [320,390,820,1024,1280,1440]){
  const ctx=await browser.newContext({viewport:{width,height:840},serviceWorkers:'block',reducedMotion:'reduce'});
  const posts=[];
  await ctx.route('**/*',r=>{const req=r.request();if(!req.url().startsWith(origin+'/'))return r.abort();if(req.method()==='POST')posts.push(req.url());return r.continue();});
  const page=await ctx.newPage();
  for(const route of (width===390||width===1440?['index','explore','events','nightlife','tonight','profile','messages','social-feed','my-lists','plan-with-friends','business','contact','about','press','careers','privacy','terms']:['index','explore','events'])){
   await page.goto(origin+'/'+route+'.html',{waitUntil:'domcontentloaded'});
   const prefix=width+' '+route;
   console.log('CHECK',prefix);
   const search=page.locator('.slus-input'), launcher=page.locator('.sl-concierge-launcher');
   const out=await page.evaluate(()=>({view:innerWidth,scroll:document.documentElement.scrollWidth, root:document.querySelector('.sl-universal-search')?.parentElement?.className}));
   await search.waitFor({state:'visible',timeout:6000}); await launcher.waitFor({state:'visible',timeout:6000});
   assert.equal(await launcher.count(),1,prefix);
   const searchBox=await search.boundingBox(), btn=await launcher.boundingBox();
   assert(searchBox.x>=0&&searchBox.x+searchBox.width<=width+1&&searchBox.width>=75,prefix+' search bounds '+JSON.stringify(searchBox));
   assert(btn.x>=0&&btn.x+btn.width<=width+1&&btn.height>=44,prefix+' launcher bounds '+JSON.stringify(btn));
   console.log('GEOMETRY',prefix,Math.round(searchBox.width),out.scroll,out.root);
   if(width===390||width===1440){
    assert.equal(await search.count(),1,prefix+' one unified search control');
    const wordmark=page.locator('img.sl-brand-wordmark').first();
    if(await wordmark.count()){
      assert.equal(await wordmark.getAttribute('src'),'/images/brand/scenelink-wordmark.png',prefix);
      await wordmark.evaluate(img=>img.decode());
      const home=await wordmark.evaluate(img=>img.closest('a')?.getAttribute('href'));
      assert.equal(home,'/',prefix+' wordmark points home');
    }
    const entry=page.locator('header .sl-auth-trigger:visible,.sl-explore-header .sl-auth-trigger:visible').first();
    await entry.waitFor({state:'visible',timeout:7000});
    await entry.click();
    await page.locator('.sl-auth-overlay.open #slLoginEmail').waitFor({state:'visible',timeout:6000});
    await page.locator('.sl-auth-close').click();
    await page.locator('.sl-auth-overlay.open').waitFor({state:'hidden',timeout:6000});
   }
   if(width===390&&route==='index'){
    await page.locator('[data-sl-open-search="live music"]').click();
    assert.equal(await search.inputValue(),'live music');
    await page.getByText('Harbor Review Night',{exact:true}).waitFor();
    await Promise.all([page.waitForURL(origin+'/events.html?event='+eventId),page.getByText('Harbor Review Night',{exact:true}).click()]);
    await page.locator('#eventsGrid').getByText('Harbor Review Night',{exact:true}).waitFor();
    await page.goto(origin+'/index.html',{waitUntil:'domcontentloaded'});
   }
   if(width===390&&['index','events','messages'].includes(route)){
    await search.fill('Harbor');
    await page.getByText('Harbor Test Kitchen',{exact:true}).waitFor({state:'visible',timeout:6000});
    await search.press('ArrowDown');
    assert.match(await page.locator('[aria-selected=true].slus-item').innerText(), /Harbor Test Kitchen/);
    const contrastRatios=await page.locator('[aria-selected=true].slus-item').evaluate(row=>{
      const luminance=color=>color.match(/[0-9.]+/g).slice(0,3).map(Number).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
      const b=luminance(getComputedStyle(row).backgroundColor);
      return [...row.querySelectorAll('.slus-name,.slus-meta')].map(e=>{const f=luminance(getComputedStyle(e).color);return (Math.max(f,b)+.05)/(Math.min(f,b)+.05);});
    });
    assert.equal(contrastRatios.length,2,prefix);
    assert(contrastRatios.every(ratio=>ratio>=4.5),prefix+' search contrast '+JSON.stringify(contrastRatios));
    await page.locator('.slus-clear').click();
    assert.equal(await search.inputValue(),'');
    await launcher.click();
    await page.locator('#slConciergePanel').waitFor({state:'visible',timeout:6000});
    assert.equal(await page.locator('.slc-input').inputValue(),'');
    await page.locator('.slc-close').click();
    await page.locator('#slConciergePanel').waitFor({state:'hidden',timeout:3000});
    assert.equal(await launcher.evaluate(el=>el===document.activeElement),true);
    await search.fill('Dinner in Back Bay');
    const draft=page.locator('[data-slus-ask-ai="Dinner in Back Bay"]');
    await draft.waitFor({state:'visible',timeout:6000});
    assert.match(await draft.innerText(),/Plan with Concierge/);
    await draft.click();
    await page.locator('#slConciergePanel').waitFor({state:'visible',timeout:6000});
    assert.equal(await page.locator('.slc-input').inputValue(),'Dinner in Back Bay');
    assert.equal(posts.filter(url=>url.includes('concierge')).length,0);
   }
   if(['index','explore','profile','social-feed','messages'].includes(route)&&[390,1440].includes(width)){
    const dir=path.join(__dirname,'../evidence/account-social/discovery');fs.mkdirSync(dir,{recursive:true});
    await page.screenshot({path:path.join(dir,width+'-'+route+'.png'),timeout:5000,animations:'disabled'});
   }
   if(width===390&&['index','events','messages'].includes(route)){
    // Preserve the explicit planning draft flow above, then exercise the
    // independent real-AI destination. This fixture never enables a provider.
    await page.locator('.slc-close').click();
    await page.locator('#slConciergePanel').waitFor({state:'hidden',timeout:3000});
    assert.equal(await search.evaluate(el=>el===document.activeElement),true,prefix+' planning draft restores search focus');
    const ai=page.locator('.slus-ai'),target=new URL(await ai.getAttribute('href'),origin);
    assert(/^\/explore(?:\.html)?$/.test(target.pathname),prefix+' AI points to Explore');
    assert.equal(target.searchParams.get('ai'),'1',prefix+' AI destination opens its disclosure');
    const navigation=page.waitForRequest(request=>{const url=new URL(request.url());return request.isNavigationRequest()&&url.origin===origin&&/^\/explore(?:\.html)?$/.test(url.pathname)&&url.searchParams.get('ai')==='1';});
    const capabilityResponse=page.waitForResponse(response=>{const url=new URL(response.url());return url.origin===origin&&url.pathname==='/api/venues/ai-search/capabilities'&&response.request().method()==='GET';});
    await ai.click({timeout:6000});await navigation;
    await page.waitForURL(url=>/^\/explore(?:\.html)?$/.test(url.pathname),{waitUntil:'domcontentloaded'});
    const dialog=page.locator('.sl-assistant-overlay .sl-assistant-dialog');await dialog.waitFor({state:'visible',timeout:6000});
    assert.equal(await dialog.getAttribute('role'),'dialog');assert.equal(await dialog.getAttribute('aria-modal'),'true');
    assert.match(await page.locator('#slAISearchDisclosure').innerText(),/sends this prompt.*selected filters.*OpenAI/);
    assert.equal(await page.locator('#slAssistantInput').inputValue(),'','a navigation entry does not copy the other-page draft');
    const capabilityReply=await capabilityResponse,capabilityBody=await capabilityReply.json();
    assert.equal(capabilityReply.status(),200,prefix+' capability fixture responds successfully');
    assert.deepEqual(capabilityBody,aiCapabilities,prefix+' capability fixture explicitly disables AI');
    const disabledStatus='AI search is not enabled on this service. You can still use the directory and manual filters.';
    const status=dialog.locator('.sl-assistant-status');
    try{
      await page.waitForFunction(expected=>document.querySelector('.sl-assistant-overlay .sl-assistant-status')?.textContent===expected,disabledStatus,{timeout:8000});
      assert.equal(await status.textContent(),disabledStatus,prefix+' disabled status remains exact');
      assert.equal(await status.isVisible(),true,prefix+' disabled status is visible');
      assert.equal(await page.locator('[data-assistant-form] [type=submit]').isDisabled(),true,prefix+' disabled capability prevents submission');
    }catch(error){
      const state=await page.evaluate(()=>({url:location.href,dialogs:document.querySelectorAll('.sl-assistant-overlay').length,statuses:[...document.querySelectorAll('.sl-assistant-status')].map(el=>el.textContent),submitDisabled:document.querySelector('[data-assistant-form] [type=submit]')?.disabled}));
      throw new Error(prefix+' AI capability/UI mismatch '+JSON.stringify({capability:{url:capabilityReply.url(),status:capabilityReply.status(),body:capabilityBody},state}),{cause:error});
    }
    assert.equal(new URL(page.url()).searchParams.has('ai'),false,'the entry flag is consumed without submitting');
    assert.equal(posts.filter(url=>url.includes('/api/concierge')||url.includes('/api/venues/ai-search')).length,0,prefix+' neither entry auto-submits');
    assert.equal(await page.locator('script[src*="ai-concierge-v5.js"]').count(),0,'real AI does not load the planning widget');
    const box=await dialog.boundingBox();assert(box.x>=0&&box.x+box.width<=width+1&&box.y>=0&&box.y+box.height<=840+1,prefix+' AI dialog bounds '+JSON.stringify(box));
    await page.locator('[data-assistant-close]').click();await dialog.waitFor({state:'hidden'});
    assert.equal(await page.locator('[data-open-ai-search]').first().evaluate(el=>el===document.activeElement),true,'closing deep-linked AI restores its page entry');
   }
  }
  await ctx.close();
 }
 await require('./explore-layout-checks.cjs')(browser);
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
