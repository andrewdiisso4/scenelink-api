'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync(path.join(__dirname,'../frontend/admin.html'),'utf8');
const source = fs.readFileSync(path.join(__dirname,'../frontend/js/sl-admin-portal.js'),'utf8');
const upgradeSource = fs.readFileSync(path.join(__dirname,'../frontend/js/sl-admin-upgrade.js'),'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve,15));
const id = 'd9c35fb0-b02c-4f64-98cf-c4a66054ab5f';
const venue = {id,name:'Cafe <Boston> & Friends',neighborhood:'South End',type:'restaurant',website:'https://example.invalid/',is_featured:false,is_trending:true,is_active:false};
async function setup(t, opts={}) {
  const calls=[], logins=[];
  const d=new JSDOM(html,{url:'https://scenelink.test/admin.html',runScripts:'outside-only'});
  const w=d.window, $=sel=>w.document.querySelector(sel), click=sel=>$(sel).click();
  t.after(()=>w.close());
  let currentUser=opts.user===undefined?{role:'admin',username:'admin-fixture'}:opts.user;
  w.SLAuth={user:()=>currentUser,token:()=>currentUser?'fixture-token':'',async refresh(){return currentUser;}, async login(email,password){logins.push([email,password]);currentUser={role:'admin',username:'admin-fixture'};}};
  w.fetch=async (url, request={})=>{
    const u = new URL(url,w.location.origin), method=request.method||'GET', body=request.body?JSON.parse(request.body):null;
    const call={path:u.pathname,query:Object.fromEntries(u.searchParams),method,body}; calls.push(call);
    const route=opts.fetch && await opts.fetch(call);
    const status=route?.status||200;
    const data=route?.data ?? (()=>{
      if (u.pathname==='/api/admin/venues/summary') return {total:123,active:120,missing_image:8,missing_website:12,missing_neighborhood:1};
      if (u.pathname==='/api/admin/stats') return {users:{total:51,this_week:3,today:1}};
      if (u.pathname==='/api/admin/contacts') return {messages:[]};
      if (u.pathname==='/api/admin/venues/list') return {venues:[venue],total:1,limit:25,offset:0};
      return {};
    })();
    return {ok:status>=200&&status<300,status,async text(){return JSON.stringify(data);},async json(){if(route?.invalidJson)throw new SyntaxError('Invalid JSON');return data;}};
  };
  w.eval(source);
  if (opts.upgrade !== false) w.eval(upgradeSource);
  await tick();
  return {w,$,click,calls,logins};
}
test('private admin gate login works before first successful bootstrap; denied accounts perform no admin reads',async t=>{
 const h=await setup(t,{user:null});
 assert.equal(h.$('#sl-admin-gate').style.display,'flex');assert.equal(h.calls.length,0);
 h.$('#adminEmail').value='fictional@example.invalid';h.$('#adminPassword').value='fictional-password';h.click('#adminLoginBtn');await tick();
 assert.equal(h.logins.length,1);assert.equal(h.$('#sl-admin-app').style.display,'block');
 const denied=await setup(t,{user:{role:'member'}});assert.equal(denied.$('#sl-admin-deny').style.display,'flex');assert.equal(denied.calls.length,0);
});
test('first and last user pages use confirmed page metadata, and failed results never reuse old range',async t=>{
 const makeUsers=page=>Array.from({length:page===3?1:25},(_,i)=>({display_name:'Member '+((page-1)*25+i+1),favorite_count:0,checkin_count:null}));
 let fail=false;
 const h=await setup(t,{fetch:call=>{
  if(call.path!=='/api/admin/users')return;
  const page=Number(call.query.page);
  return fail ? {status:503,data:{error:'Unavailable'}} : {data:{users:makeUsers(page),total:51,page,limit:25,pages:3}};
 }});
 h.click('[data-section=users]');await tick();assert.match(h.$('#usersCount').textContent,/1–25 of 51 users/);
 assert.equal(h.$('#usersPrev').disabled,true);assert.equal(h.$('#usersNext').disabled,false);
 h.click('#usersNext');h.click('#usersNext');await tick();assert.match(h.$('#usersCount').textContent,/26–50 of 51 users/);assert.match(h.$('#usersTbody').textContent,/Member 26/);
 h.click('#usersNext');await tick();assert.match(h.$('#usersCount').textContent,/51–51 of 51 users/);assert.equal(h.$('#usersNext').disabled,true);
 fail=true;h.click('#usersPrev');await tick();
 assert.equal(h.$('#usersCount').textContent,'User list unavailable');assert.doesNotMatch(h.$('#usersTbody').textContent,/Member 51/);
 assert.equal(h.$('#usersPrev').disabled,true);assert.equal(h.$('#usersNext').disabled,true);
 assert.deepEqual(h.calls.filter(c=>c.path==='/api/admin/users').map(c=>c.query),[{page:'1',limit:'25'},{page:'2',limit:'25'},{page:'3',limit:'25'},{page:'2',limit:'25'}]);
});
const editorPayload = () => ({venue:{...venue,slug:'cafe-boston',address:'1 Fixture St',city:'Boston',featured:false,trending:true,image_url:null,cover_image_url:null,updated_at:'2026-12-15T12:00:00.000Z',field_provenance:{website:{status:'admin_edited',previous:null,at:'2026-12-14T15:00:00.000Z'}},duplicate_review:{}},current_photo:{url:null},photo_candidates:[],neighborhoods:['Back Bay','South End'],audit:[{action:'venue.edit',admin_name:'Admin Fixture',created_at:'2026-12-14T15:00:00.000Z',details:{}}],editable_fields:[]});
test('venue rows show status chips and an Edit button; Edit and a row click open the venue editor with a reviewed, guarded save',async t=>{
 const h=await setup(t,{fetch:call=>{
  if(call.path==='/api/admin/venues/'+id+'/editor')return {data:editorPayload()};
  if(call.method==='POST')return {data:{venue_id:id}};
 }});
 h.click('[data-section=venues]');await tick();
 const row=h.$('#venuesTbody tr[data-venue-index]');
 assert.match(row.textContent,/Cafe <Boston> & Friends/);assert.match(row.textContent,/Inactive/);assert.match(row.textContent,/Trending/);
 assert.equal(h.$('#venueModal'),null,'the flags-only modal is gone');
 h.click('[data-edit-index]');await tick();
 const ov=h.$('#venueEditor');assert.equal(ov.hidden,false);
 assert.equal(h.$('#venueEditor [role=dialog]').getAttribute('aria-modal'),'true');
 assert.match(h.$('#venueEditorTitle').textContent,/Cafe <Boston> & Friends/);
 for (const tab of ['Basics','Photos','Visibility','Duplicates','History']) assert(h.$('#venueEditor .ae-dtabs').textContent.includes(tab),tab);
 assert.deepEqual([...h.w.document.querySelectorAll('#venueEditor select[data-field=neighborhood] option')].map(o=>o.textContent),['— None —','Back Bay','South End']);
 assert.equal(h.$('#venueEditor [data-field=image_url]'),null);assert.equal(h.$('#venueEditor [data-field=cover_image_url]'),null);
 assert.equal(h.$('#venueEditor [data-review]').disabled,true);
 const name=h.$('#venueEditor [data-field=name]');name.value='Cafe Boston';name.dispatchEvent(new h.w.Event('input',{bubbles:true}));
 assert.match(h.$('#venueEditor .ae-dirty').textContent,/1 unsaved change/);
 h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}));
 const confirmBox=h.$('#venueEditor .ae-confirm');assert(confirmBox,'Ctrl+S opens the review step');
 assert.match(confirmBox.textContent,/Cafe <Boston> & Friends/);assert.match(confirmBox.textContent,/Cafe Boston/);
 assert.equal(h.calls.filter(c=>c.method==='POST').length,0,'nothing is saved before confirmation');
 h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.equal(h.$('#venueEditor .ae-confirm'),null);assert.equal(ov.hidden,false,'Escape first closes the review step');
 h.$('#venueEditor [data-review]').click();h.$('#venueEditor [data-confirm]').click();await tick();
 const save=h.calls.find(c=>c.method==='POST');
 assert.equal(save.path,'/api/admin/venues/'+id+'/edit');
 assert.deepEqual(save.body,{changes:{name:'Cafe Boston'},expected_updated_at:'2026-12-15T12:00:00.000Z'});
 h.$('#venueEditor [data-tab=visibility]').click();
 const feat=h.$('#venueEditor [data-field=featured]');feat.checked=true;feat.dispatchEvent(new h.w.Event('change',{bubbles:true}));
 h.$('#venueEditor [data-review]').click();h.$('#venueEditor [data-confirm]').click();await tick();
 assert.deepEqual(h.calls.filter(c=>c.method==='POST').at(-1),{path:'/api/admin/venues/'+id+'/visibility',query:{},method:'POST',body:{featured:true}});
 h.$('#venueEditor [data-tab=visibility]').click();h.$('#aeHideBtn').click();
 assert.equal(h.calls.filter(c=>c.path.endsWith('/visibility')).length,1,'hiding needs a reason');
 assert(h.calls.every(c=>!JSON.stringify(c.body||{}).includes('image_url')),'the editor never writes image fields');
 h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(ov.hidden,true);
 h.$('#venuesTbody tr[data-venue-index] td').click();await tick();assert.equal(ov.hidden,false,'a row click opens the editor');
});
test('no admin tab shows a dead unavailable screen: OSM is removed, CSV import and history work, and quality shows visible versus total',async t=>{
 const quality={total:130,visible:100,hidden:20,duplicates:4,inactive:10,no_photo_visible:7,no_photo_total:19,missing_image_url_visible:30,missing_image_url_total:45,missing_website_visible:12,missing_website_total:18,missing_neighborhood_visible:1,missing_neighborhood_total:3,photo_sources_visible:[{source:'wikimedia_commons',n:40},{source:'venue_website',n:53}]};
 const h=await setup(t,{fetch:call=>{
  if(call.path==='/api/admin/data-quality')return {data:quality};
  if(call.path==='/api/admin/imports')return {data:{imports:[],fields:['name','address','city','website'],max_rows:5000}};
  if(call.path==='/health')return {data:{status:'ok'}};
 }});
 assert.equal(h.$('[data-section=osm-import]'),null);assert.equal(h.$('#section-osm-import'),null);
 assert.equal(h.$('#recomputeQualityBtn'),null);
 assert.equal(h.$('#stat-visible').textContent,'100');assert.match(h.$('#stat-total').textContent,/130|123/);
 assert.equal(h.$('#stat-no-photo').textContent,'7');assert.match(h.$('#sourcesTbody').textContent,/Wikimedia Commons\s*40/);
 for (const key of ['overview','venues','csv-import','import-history','data-quality','analytics','moderation','claims','titles','notes','api-status']) {
   assert(h.$('[data-section='+key+']'),'nav has '+key);
   h.click('[data-section='+key+']');await tick();
   assert.doesNotMatch(h.$('#section-'+key).textContent,/unavailable in this admin build|not available in this admin build/i,key);
 }
 h.click('[data-section=csv-import]');await tick();
 assert(h.$('#csvFile'),'CSV import has a working file picker');
 assert.match(decodeURIComponent(h.$('#csvTemplateLink').getAttribute('href')),/^data:text\/csv;charset=utf-8,name,address,city,website/);
 h.click('[data-section=import-history]');await tick();
 assert.match(h.$('#importHistoryTbody').textContent,/No CSV imports yet/);
 h.click('[data-section=data-quality]');await tick();
 assert.equal(h.$('#dq-visible').textContent,'100');assert.equal(h.$('#dq-total').textContent,'130');assert.equal(h.$('#dq-no-photo').textContent,'7');assert.equal(h.$('#dq-no-photo-total').textContent,'19');
 h.click('[data-section=api-status]');await tick();await tick();await tick();
 assert.match(h.$('#apiVenueCard').textContent,/100[\s\S]*visible on site[\s\S]*130 in database/);
 assert(h.calls.every(c=>c.method==='GET'),'opening tabs never writes');
});
test('admin brand links home and a visible Back to SceneLink link sits in the sidebar and the mobile header',async t=>{
 const h=await setup(t);
 assert.doesNotMatch(html,/🎵|fa-music/,'no music note anywhere');
 const brand=h.$('#apBrand');assert.equal(brand.getAttribute('href'),'/');assert.match(brand.getAttribute('aria-label'),/SceneLink Admin Portal.*home/i);
 assert(brand.querySelector('svg.ap-mark use'),'inline vector mark');assert.match(brand.textContent,/Admin Portal/);
 assert.equal(brand.querySelector('img.ap-wordmark').getAttribute('src'),'/images/brand/scenelink-wordmark.svg');
 const side=h.$('#apViewSite');assert.equal(side.getAttribute('href'),'/');assert.match(side.textContent,/Back to SceneLink/);
 assert(side.closest('.sidebar-bottom').contains(h.$('#sbLogout')),'next to the user and sign-out controls');
 const mobile=h.$('#apViewSiteMobile');assert.equal(mobile.getAttribute('href'),'/');assert.match(mobile.textContent,/View site/);assert(mobile.closest('.admin-header'));
 assert.equal(h.$('.ap-brand--compact').getAttribute('href'),'/');
 assert.match(h.$('link[rel=icon]').getAttribute('href'),/admin-mark\.svg$/);
 const toggle=h.$('#apCollapse');toggle.click();assert(h.w.document.body.classList.contains('ap-collapsed'));assert.equal(toggle.getAttribute('aria-pressed'),'true');toggle.click();assert(!h.w.document.body.classList.contains('ap-collapsed'));
 const css=fs.readFileSync(path.join(__dirname,'../frontend/css/sl-admin-upgrade.css'),'utf8');
 assert.match(css,/@media \(max-width:900px\)\{\.ap-brand--compact\{display:flex\}\.ap-site-link--mobile\{display:inline-flex/,'mobile shows the compact mark and View site');
});
test('Users search stays disabled against old server and opts in only to explicit page-one capability',async t=>{
 const entries=[{display_name:'Private fictional Member'}];
 let enabled=false;
 const h=await setup(t,{fetch:call=>{
   if(call.path!=='/api/admin/users')return;
   return {data:{users:entries,total:1,page:1,limit:25,pages:1,...(enabled?{search_supported:true}:{})}};
 }});
 h.click('[data-section=users]');await tick();
 assert.equal(h.$('#usersSearch').disabled,true);assert.equal(h.$('#usersSearchBtn').disabled,true);
 h.$('#usersSearch').value='Ignored';h.click('#usersSearchBtn');await tick();
 assert.equal(h.calls.filter(c=>c.path==='/api/admin/users').length,1);
 enabled=true;h.click('#refreshBtn');await tick();
 assert.equal(h.$('#usersSearch').disabled,false);assert.equal(h.$('#usersSearchBtn').disabled,false);
 h.$('#usersSearch').value='  fictional Member  ';h.click('#usersSearchBtn');await tick();
 assert.deepEqual(h.calls.filter(c=>c.path==='/api/admin/users').at(-1).query,{page:'1',limit:'25',search:'fictional Member'});
});
test('user search after a backend rollback clearly falls back to the full list',async t=>{
 let old=false;
 const h=await setup(t,{fetch:call=>{
   if(call.path!=='/api/admin/users')return;
   if(call.query.search&&old)return {status:500,data:{error:'User search unavailable'}};
   return {data:{users:[{display_name:'All users fixture'}],total:1,page:1,limit:25,pages:1,...(!old?{search_supported:true}:{})}};
 }});
 h.click('[data-section=users]');await tick();assert.equal(h.$('#usersSearch').disabled,false);
 old=true;h.$('#usersSearch').value='Only one';h.click('#usersSearchBtn');await tick();
 assert.equal(h.$('#usersSearch').disabled,true);
 assert.match(h.$('#toastStack .warning').textContent,/Returning to the full list/);
 assert.match(h.$('#usersTbody').textContent,/All users fixture/);
 assert.equal(h.calls.filter(c=>c.path==='/api/admin/users').at(-1).query.search,undefined);
});

for (const scenario of [
 {name:'confirmed healthy response',health:{data:{status:'ok',database:'connected'}},expected:['ONLINE','CONNECTED'],colors:['var(--green)','var(--green)']},
 {name:'HTTP 500 and failed DB query',health:{status:500,data:{status:'error',database:'disconnected'}},summary:{status:503,data:{error:'Database unavailable'}},expected:['ERROR','ERROR'],colors:['var(--red)','var(--red)']},
 {name:'error payload returned with HTTP 200',health:{data:{status:'error',database:'disconnected'}},expected:['ERROR','ERROR'],colors:['var(--red)','var(--red)']},
 {name:'malformed JSON',health:{invalidJson:true},expected:['UNKNOWN','UNKNOWN'],colors:['var(--text2)','var(--text2)']},
 {name:'unexpected payload',health:{data:{message:'maintenance'}},expected:['UNKNOWN','UNKNOWN'],colors:['var(--text2)','var(--text2)']},
 {name:'network failure',networkError:true,expected:['UNKNOWN','UNKNOWN'],colors:['var(--text2)','var(--text2)']},
 {name:'summary unavailable with healthy public check',health:{data:{status:'ok',database:'connected'}},summary:{status:503,data:{error:'Summary unavailable'}},expected:['ONLINE','UNKNOWN'],colors:['var(--green)','var(--text2)']},
 {name:'unconfirmed summary data',health:{data:{status:'ok',database:'connected'}},summary:{data:{}},expected:['ONLINE','UNKNOWN'],colors:['var(--green)','var(--text2)']}
]) {
 test('API Status reports '+scenario.name+' accurately',async t=>{
  let checking=false;
  const h=await setup(t,{fetch:call=>{
   if(call.path==='/api/health'){
    if(scenario.networkError)throw new Error('Network unavailable');
    return scenario.health;
   }
   if(checking&&call.path==='/api/admin/venues/summary')return scenario.summary;
  }});
  checking=true;h.click('[data-section=api-status]');await tick();
  const values=[...h.w.document.querySelectorAll('#apiStatusBody .stat-value')];
  assert.deepEqual(values.slice(0,2).map(el=>el.textContent),scenario.expected);
  assert.deepEqual(values.slice(0,2).map(el=>el.style.color),scenario.colors);
  assert.equal(h.calls.filter(call=>call.path==='/api/health').length,1);
  assert.equal(h.calls.some(call=>call.path==='/health'),false,'Only the configured API health route should be probed');
  if(scenario.summary)assert.equal(values[2].textContent,'—');
 });
}
