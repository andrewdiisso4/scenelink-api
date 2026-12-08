'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../frontend'),live=path.resolve(__dirname,'fixtures/original-config');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('all named runtime bundle modules match their edited standalone source',()=>{for(const name of ['sl-bundle-7d.js','sl-bundle-7d-ui.js']){const s=read('js/'+name),matches=[...s.matchAll(/\/\* === (js\/[^ ]+) === \*\//g)];assert(matches.length>5);matches.forEach((m,i)=>{const embedded=s.slice(m.index+m[0].length,matches[i+1]?.index||s.length).trim();assert.equal(embedded,read(m[1]).trim(),m[1]);});}});
test('all original deployment files and rules remain; sensitive routes precede catchall',()=>{const manifest=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../frontend-evidence/baseline-manifest.json')));for(const name of Object.keys(manifest))assert(fs.existsSync(path.join(root,name)),name);const redirects=read('_redirects').split('\n').filter(x=>x.trim()&&!x.trim().startsWith('#'));assert.equal(redirects.length,48);for(const route of ['/venue ','/venue-photos '])assert(redirects.findIndex(x=>x.startsWith(route))>=0&&redirects.findIndex(x=>x.startsWith(route))<redirects.findIndex(x=>x.startsWith('/* ')),route);assert(redirects.findIndex(x=>x.startsWith('/reset-password '))<redirects.findIndex(x=>x.startsWith('/* ')));assert(redirects.findIndex(x=>x.startsWith('/verify-email '))<redirects.findIndex(x=>x.startsWith('/* ')));if(fs.existsSync(live)){assert.equal(read('netlify.toml'),fs.readFileSync(path.join(live,'netlify.toml'),'utf8'));assert(read('_headers').startsWith(fs.readFileSync(path.join(live,'_headers'),'utf8')));const original=fs.readFileSync(path.join(live,'_redirects'),'utf8').split('\n').filter(x=>x.trim()&&!x.trim().startsWith('#'));let last=-1;for(const line of original){const found=redirects.indexOf(line);assert(found>last,'lost/reordered redirect: '+line);last=found;}}});
test('every local HTML execution asset exists and has current cache marker',()=>{
 const release='connected-20261207-launch-checks',metadata=JSON.parse(read('version.json'));
 const bannerHash=require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(root,'js/sl-verification-banner.js'))).digest('hex').slice(0,12);
 const bannerKey=release+'-verification-'+bannerHash;
 assert.equal(metadata.verification_banner_cache_key,bannerKey);
 const assetKeys={
  'js/sl-business-app.js':metadata.business_controller_cache_key,
  'js/sl-business-access.js':metadata.business_access_cache_key,
  'js/sl-perf-loader.js':metadata.map_loader_cache_key,
  'js/sl-verification-banner.js':bannerKey,
  'js/sl-email-verification.js':metadata.email_verification_controller_cache_key,
  'js/sl-reset-password.js':metadata.password_reset_controller_cache_key
 };
 let pages=0;
 for(const name of fs.readdirSync(root).filter(x=>x.endsWith('.html'))){
  pages++;const s=read(name);
  for(const m of s.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)){
   const url=m[1];if(/^(https?:|\/\/)/.test(url))continue;
   const p=url.split('?')[0].replace(/^\//,'');assert(fs.existsSync(path.join(root,p)),name+': '+url);
   if(/^(\/?)(js|css)\//.test(url)){
    const expected=Object.hasOwn(assetKeys,p)?assetKeys[p]:release;
    assert(url.endsWith('?v='+expected),name+': '+url);
   }
  }
 }
 assert(pages>=22);assert(read('sw.js').includes("const VERSION = 'sl-"+release+"'"));assert.equal(metadata.status,'versioned_build');
});
test('connected planner does not load old simulated plan scripts or modal-page auth trap',()=>{const html=read('plan-with-friends.html');for(const name of ['plan-with-friends.js','sl-plan-integration.js','sl-plan-voting.js','sl-plan-fix.js'])assert(!new RegExp('src=["\'][^"\']*'+name.replace('.','\\.')).test(html),name);assert(html.includes('id="slConnectedPlans"'));assert(!/<body[^>]*data-sl-(requires-auth|page="requires-auth")/.test(html));const js=read('js/sl-connected-plans.js');assert(!js.includes('localStorage'));assert(js.includes('/rooms/'));assert(js.includes('No reservation has been made'));assert(!js.includes('Invites sent to all friends'));});
test('booking slot generator and no-op feed tabs are not active; Friends uses real server scope',()=>{assert(!read('js/booking-system.js').includes('timeSlots'));assert(!read('js/booking-system.js').includes('Math.random'));for(const value of ['nearby','trending'])assert(!read('social-feed.html').includes('data-tab="'+value+'"'));assert(read('social-feed.html').includes('data-tab="friends"'));assert(read('js/sl-social-core.js').includes('scope=friends'));assert(!read('js/sl-onboarding.js').includes('1,700+'));assert(read('js/sl-venue-corrections.js').includes('never wrap fetch'));assert(!read('js/sl-venue-detail.js').includes('applyVenueCorrections'));});
test('all first-party discovery surfaces use the same venue contract',()=>{for(const name of ['explore-premium','nightlife-explore-match','tonight-v2','sl-phase8-completion'])assert(read('js/'+name+'.js').includes('window.SLVenueData.list('),name);assert(read('js/sl-venue-detail.js').includes('window.SLVenueData.detail(id)'));assert(read('js/sl-api.js').includes('window.SLVenueData.detail(id)'));});
test('all active booking entry points stay onsite and distinguish unavailable capability',()=>{const detail=read('js/sl-venue-detail.js'),events=read('js/sl-events.js'),popup=read('js/sl-map-popup-premium.js'),ai=read('js/ai-concierge-v5.js'),panel=read('js/sl-right-panel.js');assert(detail.includes('In-site reservations are unavailable'));assert(!detail.includes('Continue at '));assert(events.includes('In-site tickets and reservations are unavailable'));assert(!events.includes('Continue at event provider'));assert(popup.includes('function pickReserveButton(){ return null; }'));assert(!popup.includes('Continue at provider'));assert(!ai.includes('data-book-url'));assert(ai.includes("window.SLVenueDetail.open(venueId)"));assert(ai.includes("window.location.href = '/events'"));assert(!panel.includes("window.open(rUrl"));assert(!read('js/sl-connected-plans.js').includes('complete any booking with the venue or provider'));});
test('new profile and messages own their routes without legacy renderers or auth trap',()=>{const profile=read('profile.html'),messages=read('messages.html');assert(profile.includes('data-sl-social-profile'));assert(messages.includes('data-sl-social-messages'));for(const name of ['profile-social.js','sl-profile-9a.js','sl-profile-real-data.js','sl-profile-auth-bridge.js'])assert(!new RegExp('<script[^>]+src=["\'][^"\']*/'+name.replace('.','\\.')).test(profile),name);assert(!messages.includes('var CURRENT_CONV = null;'));assert(!/<body[^>]*data-sl-page="requires-auth"/.test(profile+messages));for(const file of ['sl-profile-page.js','sl-profile-hydrate.js'])assert(read('js/'+file).includes('data-sl-social-profile'));});
