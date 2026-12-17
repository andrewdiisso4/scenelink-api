'use strict';
// WebKit (iPhone, touch) regression for the Dec 17 2026 iPhone Safari session loss.
// Run against a LOCAL copy only:  BASE=http://localhost:8971 PW=/path/to/node_modules/playwright node session-webkit.e2e.cjs
// Signs up a fictional local user, signs in through /login, taps the "North End Italian" Home chip while
// /auth/me is still loading (the iOS abort that used to wipe the token), then checks the header on
// /explore, /tonight, /map and /my-lists.
const {webkit,devices}=require(process.env.PW||'playwright');
const BASE=process.env.BASE||'http://localhost:8971';
(async()=>{
  const b=await webkit.launch();
  const ctx=await b.newContext({...devices['iPhone 13'],viewport:{width:390,height:844}});
  // Slow /auth/me so navigation aborts it, like a phone on a cold API.
  await ctx.route('**/api/auth/me',async r=>{await new Promise(x=>setTimeout(x,1500));try{await r.continue();}catch(_){}});
  const p=await ctx.newPage();
  const id='qa'+Date.now().toString(36),email=id+'@example.test',pw='Testpass123!';
  const su=await p.request.post(BASE+'/api/auth/signup',{data:{email,password:pw,display_name:'QA '+id,username:id}});
  if(!su.ok())throw new Error('local signup '+su.status());
  await p.goto(BASE+'/login',{waitUntil:'domcontentloaded'});
  const f=p.locator('#slLoginForm');await f.waitFor();
  await f.locator('input[type=email]').fill(email);await f.locator('input[type=password]').fill(pw);
  await f.locator('button[type=submit]').first().tap();
  await p.waitForFunction(()=>!!localStorage.getItem('sl_jwt_token'),null,{timeout:15000});
  await p.goto(BASE+'/',{waitUntil:'domcontentloaded'});
  const chip=p.locator('a:has-text("North End Italian"), button:has-text("North End Italian")').first();
  await chip.waitFor({timeout:10000});
  await p.waitForTimeout(200);
  await chip.tap();
  const results=[];let ok=true;
  const check=async(label)=>{
    await p.waitForLoadState('domcontentloaded');await p.waitForTimeout(2500);
    const st=await p.evaluate(()=>({auth:(document.querySelector('[data-slh-auth]')||{}).getAttribute?.('data-slh-auth'),
      signinVisible:[...document.querySelectorAll('[data-slh-signin]')].some(e=>!e.hidden&&e.offsetParent!==null),token:!!localStorage.getItem('sl_jwt_token')}));
    const pass=st.auth==='in'&&!st.signinVisible&&st.token;ok=ok&&pass;results.push((pass?'PASS ':'FAIL ')+label+' '+JSON.stringify(st));
  };
  await p.waitForURL(/explore/,{timeout:10000}).catch(()=>{});
  await check(new URL(p.url()).pathname+new URL(p.url()).search);
  for(const path of ['/tonight','/map','/my-lists']){await p.goto(BASE+path,{waitUntil:'domcontentloaded'});await check(path);}
  console.log(results.join('\n'));await b.close();process.exit(ok?0:1);
})().catch(e=>{console.error(e);process.exit(2);});
