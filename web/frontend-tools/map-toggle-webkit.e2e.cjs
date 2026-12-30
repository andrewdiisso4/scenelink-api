'use strict';
// WebKit (iPhone, touch) regression: /map list mode must always offer a working way back to the map.
// BASE=http://localhost:8971 PW=/path/to/node_modules/playwright node map-toggle-webkit.e2e.cjs
const {webkit,devices}=require(process.env.PW||'playwright');
const BASE=process.env.BASE||'http://localhost:8971';
(async()=>{
  const b=await webkit.launch();let ok=true;const out=[];
  for(const [name,dev] of [['iPhone SE 360',{...devices['iPhone 13'],viewport:{width:360,height:740}}],['iPhone 13 390',devices['iPhone 13']],['iPhone 14 Pro Max 430',devices['iPhone 14 Pro Max']]]){
    const ctx=await b.newContext({...dev,hasTouch:true});const p=await ctx.newPage();
    await p.goto(BASE+'/map?neighborhood=downtown&kind=venue',{waitUntil:'domcontentloaded'});
    await p.waitForSelector('#slmSheetToggle');await p.waitForTimeout(2500);
    const state=()=>p.evaluate(()=>{const t=document.getElementById('slmSheetToggle').getBoundingClientRect();const top=document.elementFromPoint(t.left+t.width/2,t.top+t.height/2);
      const c=document.getElementById('slmCanvas').getBoundingClientRect();const v=getComputedStyle(document.querySelector('.slm-mapwrap')).visibility;
      return {list:document.getElementById('slMapApp').classList.contains('slm-sheet-open'),toggleOnTop:!!(top&&top.closest('#slmSheetToggle')),mapH:v==='hidden'?0:Math.round(c.height),search:location.search};});
    const tapToggle=async()=>{const r=await p.locator('#slmSheetToggle').boundingBox();await p.touchscreen.tap(r.x+r.width/2,r.y+r.height/2);};
    const s0=await state();
    await tapToggle();await p.waitForTimeout(500);const s1=await state();
    await tapToggle();await p.waitForTimeout(500);const s2=await state();
    await tapToggle();await p.waitForTimeout(400);await p.goBack();await p.waitForTimeout(500);const s3=await state();
    const pass=!s0.list&&s0.toggleOnTop&&s0.mapH>250&&s1.list&&s1.toggleOnTop&&s1.mapH===0&&!s2.list&&s2.mapH>=s0.mapH-2&&s2.search===s0.search&&!s3.list&&s3.mapH>250&&/neighborhood=downtown/.test(s3.search);
    ok=ok&&pass;out.push((pass?'PASS ':'FAIL ')+name+' '+JSON.stringify({s0,s1,s2,s3}));await ctx.close();
  }
  console.log(out.join('\n'));await b.close();process.exit(ok?0:1);
})().catch(e=>{console.error(e);process.exit(2);});
