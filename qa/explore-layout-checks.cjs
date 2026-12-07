'use strict';
// Render the complete shipped Explore page and real local Leaflet. Only the
// directory responses are fixtures; all external requests, including tiles,
// are blocked. This checks recovery/layout, never provider availability.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const frontend = path.resolve(__dirname, '../web/frontend');
const fixture = {id:'b532045e-1a5f-4d78-950a-4daa0c802001', name:'Layout Test Kitchen', type:'restaurant', lat:42.35, lng:-71.06, neighborhood:'Back Bay'};
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2'};

async function reachable(page, selector, label) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const result = await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    return {box:{x:r.x,y:r.y,width:r.width,height:r.height}, width:innerWidth, height:innerHeight,
      hits:[[.2,.2],[.5,.5],[.8,.8]].map(([x,y]) => {
        const hit = document.elementFromPoint(r.x+r.width*x, r.y+r.height*y);
        return {clear:!!hit&&(el===hit||el.contains(hit)), interceptor:hit?.id||hit?.className};
      })};
  });
  assert(result.box.width > 0 && result.box.height > 0, label+' has a rendered target');
  assert(result.box.x >= -1 && result.box.x+result.box.width <= result.width+1, label+' fits horizontally: '+JSON.stringify(result));
  assert(result.hits.every(hit => hit.clear), label+' is reachable without an overlapping layer: '+JSON.stringify(result));
}

async function separated(page, label) {
  const boxes = await page.evaluate(() => {
    const box = selector => {const r=document.querySelector(selector).getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
    return {toolbar:box('.sl-map-toolbar'), notice:box('.sl-map-status'), canvas:box('#slMapCanvas'), shell:box('.sl-explore-app'),
      tabs:document.getElementById('slBottomTabs')?box('#slBottomTabs'):null, width:innerWidth, scroll:document.documentElement.scrollWidth};
  });
  assert(boxes.toolbar.bottom <= boxes.notice.top+1, label+' recovery begins after all toolbar rows: '+JSON.stringify(boxes));
  assert(boxes.notice.bottom <= boxes.canvas.top+1, label+' recovery actions do not cover the map: '+JSON.stringify(boxes));
  assert(boxes.canvas.width > 0 && boxes.canvas.height >= 200, label+' retains a usable map viewport: '+JSON.stringify(boxes));
  assert(boxes.scroll <= boxes.width+1, label+' has no page-wide horizontal overflow');
  if(boxes.tabs?.height) assert(boxes.shell.bottom <= boxes.tabs.top+1, label+' app scrollport ends above visible bottom navigation: '+JSON.stringify(boxes));
}

async function runExploreLayoutChecks(browser) {
  let failMapSource = true;
  const failures=[];
  const server = http.createServer((req,res) => {
    const url = new URL(req.url,'http://localhost');
    if(url.pathname.startsWith('/api/')) {
      res.setHeader('Content-Type','application/json');
      if(url.pathname==='/api/venues/map' && failMapSource) {res.statusCode=503;return res.end('{"error":"Layout fixture source failure"}');}
      const data = ['/api/venues','/api/venues/map'].includes(url.pathname) ? {venues:[fixture],total:1,has_more:false,offset:0} :
        url.pathname==='/api/venues/ai-search/capabilities' ? {enabled:false,requires_opt_in:true} : [];
      return res.end(JSON.stringify(data));
    }
    let name = url.pathname.slice(1) || 'index.html';
    if(!path.extname(name)) name += '.html';
    const file = path.resolve(frontend,name);
    if(!file.startsWith(frontend+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {res.statusCode=404;return res.end();}
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:'+server.address().port;
  try {
    for(const [width,height] of [[1363,936],[1363,600],[1024,500],[844,390],[390,640],[320,568]]) {
      const label = 'Explore '+width+'x'+height;
      console.log('CHECK',label,'layout and recovery targets');
      failMapSource = true;
      const context = await browser.newContext({viewport:{width,height},serviceWorkers:'block',reducedMotion:'reduce'});
      let page;
      const pageErrors = [];
      try {
        await context.route('**/*',route => route.request().url().startsWith(origin+'/') ? route.continue() : route.abort('blockedbyclient'));
        page = await context.newPage();
        page.on('pageerror',error => pageErrors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(origin+'/explore.html',{waitUntil:'domcontentloaded'});
        await page.waitForFunction(() => {
          const status = window.__slExploreData?.getStatus();
          return status && !status.loading && !status.error && status.total===1 && document.querySelector('#slListCards .sl-list-card');
        });
        await page.waitForFunction(() => document.querySelector('.sl-map-status')?.dataset.mapState==='error' && document.querySelector('.sl-map-status')?.dataset.sourceState==='error');
        await separated(page,label+' with independent tile and venue failures');
        for(const selector of ['#slSearchInput','#slSearchBtn','#slFilterBtn','[data-area-search]','[data-map-retry]','[data-map-source-retry]','[data-map-list]','#slZoomIn','#slZoomOut','#slFitAll']) {
          await reachable(page,selector,label+' '+selector);
        }
        await reachable(page,'.sl-map-viewport > .sl-concierge-launcher',label+' contained Concierge entry');
        const floating=await page.evaluate(() => {
          const box=selector => {const r=document.querySelector(selector).getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};};
          return {launcher:box('.sl-map-viewport > .sl-concierge-launcher'),viewport:box('.sl-map-viewport'),controls:box('.sl-map-ctrls'),count:box('.sl-crowd-index')};
        });
        assert(floating.launcher.top>=floating.viewport.top && floating.launcher.bottom<=floating.viewport.bottom && floating.launcher.left>=floating.viewport.left && floating.launcher.right<=floating.viewport.right,label+' Concierge remains inside the map viewport');
        assert(floating.launcher.top>=floating.controls.bottom,label+' Concierge is clear of all four map controls');
        assert(floating.count.right<=floating.launcher.left || floating.count.left>=floating.launcher.right || floating.count.bottom<=floating.launcher.top || floating.count.top>=floating.launcher.bottom,label+' count badge and Concierge have separate space');
        await page.locator('#slFilterBtn').click();
        await page.locator('#slFilterCuisine').fill('Italian');
        await page.locator('#slFilterVibe').fill('A relaxed night with friends');
        await page.locator('#slFilterFeatures').fill('Live Music, Outdoor Seating, Private Room');
        await page.locator('#slFilterPrice').selectOption('2');
        await reachable(page,'#slFilterApply',label+' filter submit');
        await page.locator('#slFilterApply').click();
        await page.waitForFunction(() => {
          const status = window.__slExploreData?.getStatus();
          return status && !status.loading && !status.error && status.total===1 && document.querySelector('#slListCards .sl-list-card');
        });
        await page.waitForFunction(() => document.querySelector('.sl-map-status')?.dataset.sourceState==='error');
        await separated(page,label+' after applied filters grow');
        await reachable(page,'[data-map-retry]',label+' tile retry after filters');
        await page.locator('[data-map-retry]').click();
        await page.waitForFunction(() => document.querySelector('.sl-map-status')?.dataset.mapState==='error');
        await reachable(page,'[data-map-source-retry]',label+' independent source retry');
        failMapSource = false;
        await page.locator('[data-map-source-retry]').click();
        await page.waitForFunction(() => document.querySelector('.sl-map-status')?.dataset.sourceState==='ready' && document.querySelectorAll('.sl-discovery-marker').length===1);
        await separated(page,label+' after venue recovery retains tile error');
        // Observe the native pointer sequence without replacing or dispatching
        // it. A failed selection must distinguish lost clicks from hidden UI.
        await page.evaluate(() => {
          window.__slLayoutPointerEvents = [];
          for(const type of ['pointerdown','mousedown','focusin','pointerup','mouseup','click']) document.addEventListener(type,event => {
            if(!event.target.closest?.('#slMapCanvas')) return;
            const marker = document.querySelector('.sl-discovery-marker'), r=marker?.getBoundingClientRect();
            const record = {type,target:event.target.id||event.target.className,x:event.clientX,y:event.clientY,
              marker:r?{x:r.x,y:r.y,width:r.width,height:r.height}:null};
            window.__slLayoutPointerEvents.push(record);
            window.__slLayoutPointerEvents.splice(0,Math.max(0,window.__slLayoutPointerEvents.length-20));
            queueMicrotask(() => {record.selected=window.__slExploreData?.getActiveId();record.previewClass=document.querySelector('#slVenueWrap')?.className;});
          },true);
        });
        await page.locator('.sl-discovery-marker').click();
        await page.locator('#slVenueWrap.visible').waitFor({state:'visible'});
        await reachable(page,'#slCardSaveBtn',label+' selected venue save');
        await reachable(page,'#slCardDetailBtn',label+' selected venue details');
        await reachable(page,'#slCardClose',label+' selected venue close');
        await page.locator('[data-map-list]').click();
        await page.locator('#slListView.active .sl-list-card').waitFor({state:'visible'});
        assert.equal(await page.locator('.sl-map-status').isVisible(),false,label+' List hides map recovery');
        assert.equal(await page.locator('#slMapCanvas').isVisible(),false,label+' List hides the map');
        assert.equal(await page.locator('#slVenueWrap').isVisible(),false,label+' List hides the retained preview');
        await reachable(page,'.sl-list-card-actions a',label+' list details');
        await reachable(page,'.sl-list-card-save',label+' list save');
        await page.locator('[data-view="map"]').click();
        await page.locator('#slMapCanvas').waitFor({state:'visible'});
        await separated(page,label+' return to Map');
        await reachable(page,'#slCardClose',label+' retained preview close after return to Map');
        await page.locator('#slCardClose').click();
        assert.equal(await page.locator('#slVenueWrap').isVisible(),false,label+' closing the preview removes its hit targets');
        await page.locator('#slMapCanvas').focus();
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('.sl-discovery-marker').evaluate(el => el===document.activeElement),true,label+' Tab reaches the venue marker');
        assert.equal(await page.evaluate(() => window.__slExploreData.getActiveId()),null,label+' keyboard focus alone does not select');
        await reachable(page,'.sl-discovery-marker',label+' keyboard-focused marker');
        await page.keyboard.press('Enter');
        await page.locator('#slVenueWrap.visible').waitFor({state:'visible'});
        assert.equal(await page.locator('.sl-discovery-marker').getAttribute('aria-pressed'),'true',label+' Enter selects the focused venue');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#slVenueWrap').isVisible(),false,label+' Escape closes the keyboard-selected preview');
        await reachable(page,'[data-map-list]',label+' recovery after view change');
        console.log('PASS',label,'toolbar, recovery, map controls, filters and list targets');
      } catch(error) {
        if(page) {
          const state = await page.evaluate(() => {
            const describe = selector => {
              const el=document.querySelector(selector);if(!el)return null;
              const r=el.getBoundingClientRect(),style=getComputedStyle(el);
              return {class:el.className,display:style.display,visibility:style.visibility,opacity:style.opacity,
                box:{x:r.x,y:r.y,width:r.width,height:r.height},scrollTop:el.scrollTop,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight};
            };
            return {active:window.__slExploreData?.getActiveId(),directory:window.__slExploreData?.getStatus(),
              focus:document.activeElement?.id||document.activeElement?.className,
              marker:describe('.sl-discovery-marker'),preview:describe('#slVenueWrap'),viewport:describe('.sl-map-viewport'),
              canvas:describe('#slMapCanvas'),scroller:describe('.sl-map-area'),list:describe('#slListView'),
              pointerEvents:window.__slLayoutPointerEvents||[]};
          }).catch(snapshotError => ({snapshotError:snapshotError.message}));
          console.error('EXPLORE_LAYOUT_FAILURE',JSON.stringify({label,pageErrors,state}));
          const directory=path.resolve(__dirname,'../evidence/account-social/discovery');fs.mkdirSync(directory,{recursive:true});
          await page.screenshot({path:path.join(directory,'explore-layout-'+width+'x'+height+'-failure.png'),animations:'disabled'}).catch(() => {});
        }
        failures.push(new Error(label+': '+error.message,{cause:error}));
      } finally {await context.close();}
    }
    if(failures.length)throw new AggregateError(failures,'Explore layout failed at '+failures.length+' viewport(s)');
  } finally {await new Promise(resolve => server.close(resolve));}
}

module.exports = runExploreLayoutChecks;
if(require.main===module) {
  const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
  const {chromium} = require(moduleRoot ? path.join(moduleRoot,'playwright') : 'playwright');
  (async() => {
    const browser = await chromium.launch({...(process.env.SCENELINK_CHROMIUM?{executablePath:process.env.SCENELINK_CHROMIUM}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
    try {await runExploreLayoutChecks(browser);} finally {await browser.close();}
  })().catch(error => {console.error(error);process.exitCode=1;});
}
