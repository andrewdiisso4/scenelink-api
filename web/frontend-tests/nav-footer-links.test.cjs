'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../frontend'),read=f=>fs.readFileSync(path.join(root,f),'utf8');
const rules=read('_redirects').split('\n').map(l=>l.trim().split(/\s+/)).filter(([p,q])=>p.startsWith('/')&&q);
const catchall=rules.findIndex(([p])=>p==='/*');
const known=new Map(rules.slice(0,catchall).map(([p,q,status])=>[p,{q,status}]));
function target(pathname){
 const rule=known.get(pathname);
 if(rule){assert.match(rule.status,/^(200|301)$/);return rule.q;}
 return pathname;
}
function assertInternal(pathname,detail){
 const file=target(pathname);
 assert(file.startsWith('/')&&fs.statSync(path.join(root,file),{throwIfNoEntry:false})?.isFile(),detail+': '+pathname);
}
test('company footer and mail calls to action resolve before any fallback',()=>{
 for(const page of ['careers','press'])assert.deepEqual(known.get('/'+page),{q:'/'+page+'.html',status:'200'});
 for(const pathname of ['/explore.html','/profile','/contact.html','/privacy.html','/terms.html','/verify-email.html','/reset-password.html','/business-reset-password.html']){
  assertInternal(pathname,'first-party email destination');
 }
});
test('published page headers and footers resolve internal anchor destinations without implicit pretty URLs',()=>{
 let count=0, pages=0;
 for(const f of fs.readdirSync(root).filter(f=>f.endsWith('.html'))){
  const pageUrl='https://scenelink.app/'+f,dom=new JSDOM(read(f),{url:pageUrl});
  try{
   const local=Array.from(dom.window.document.querySelectorAll('header a[href], footer a[href]'),a=>new URL(a.href,pageUrl))
      .filter(u=>u.origin==='https://scenelink.app' && u.protocol==='https:');
   if(local.length)pages++;
   for(const u of local){assertInternal(u.pathname,f);count++;}
  }finally{dom.window.close();}
 }
 assert(pages>=10);assert(count>=100);
});

test('active navigation and footers expose real AI and business entry with the requested company links',()=>{
 const pages=['index','explore','nightlife','events','tonight','my-lists','profile','messages','social-feed','plan-with-friends','business','about','contact','careers','press','privacy','terms'];
 for(const page of pages){
  const dom=new JSDOM(read(page+'.html'),{url:'https://scenelink.app/'+page});
  try{
   const d=dom.window.document,header=d.querySelector('header,.sl-explore-header');assert(header,page+' header');
   const business=header.querySelector('a[data-sl-business-login]');assert(business,page+' business login');
   assert.equal(business.getAttribute('href'),'/business#business-access');assert.equal(business.textContent.trim(),'Business login');
   const ai=header.querySelector('a[data-sl-real-ai-link]');assert(ai,page+' AI entry');assert.equal(ai.getAttribute('href'),'/explore?ai=1');assert.equal(ai.textContent.trim(),'Ask SceneLink AI');
   assert.equal(ai.hasAttribute('data-sl-concierge'),false);assert.equal(ai.hasAttribute('data-ai-concierge-nav'),false);assert.equal(ai.hasAttribute('onclick'),false);
   for(const footer of d.querySelectorAll('footer')){
    const links=Array.from(footer.querySelectorAll('a[href]'));
    assert(!links.some(a=>/^(careers|press(?:\s*&\s*media)?)$/i.test(a.textContent.trim())),page+' removed company links');
    assert(!/Plan Builder\s*[—-]\s*Beta/i.test(footer.textContent),page+' Plan Builder label');
    const plan=links.find(a=>a.textContent.trim()==='Plan Builder');assert(plan,page+' Plan Builder');assert.equal(plan.getAttribute('href'),'/plan-with-friends');
    const entry=links.find(a=>a.textContent.trim()==='Business login');assert(entry,page+' footer business login');assert.equal(entry.getAttribute('href'),'/business#business-access');
    for(const li of footer.querySelectorAll('li'))assert(['UL','OL'].includes(li.parentElement.tagName),page+' footer list structure');
    const ask=links.find(a=>a.textContent.trim()==='Ask SceneLink AI');assert(ask,page+' footer AI');assert.equal(ask.getAttribute('href'),'/explore?ai=1');
   }
  }finally{dom.window.close();}
 }
});

for(const page of ['index','profile','explore','nightlife'])test('navigation fallback restores one Business login on '+page,async t=>{
 const dom=new JSDOM(read(page+'.html'),{url:'https://scenelink.app/'+page,runScripts:'outside-only',pretendToBeVisual:true});t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,header=d.querySelector('header,.sl-explore-header');
 header.querySelectorAll('[data-sl-business-login]').forEach(el=>el.remove());
 w.eval(read('js/sl-nav-controller.js'));d.dispatchEvent(new w.Event('DOMContentLoaded'));w.eval(read('js/sl-nav-controller.js'));
 const entries=header.querySelectorAll('[data-sl-business-login]');assert.equal(entries.length,1);assert.equal(entries[0].getAttribute('href'),'/business#business-access');
 assert.equal(entries[0].tagName,'A');
});
