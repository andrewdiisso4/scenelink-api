'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../frontend/js/sl-phase8-completion.js'),'utf8');
const boston=(id,name,extra)=>Object.assign({id,name,city:'Boston',neighborhood:'Back Bay',address:id+' Boylston St',has_real_photo:true,thumbnail_url:'https://fixture.invalid/'+id+'.jpg'},extra||{});
async function setup(venues){
 const dom=new JSDOM('<div id="phase8TonightGrid"></div>',{url:'https://scenelink.test/',runScripts:'outside-only'});
 dom.window.SLVenueData={list:async()=>({venues})};
 dom.window.eval(fs.readFileSync(path.join(__dirname,'../frontend/js/sl-boston.js'),'utf8'));dom.window.eval(source);
 await new Promise(r=>setTimeout(r,15));
 return dom;
}
test('a featured card whose photo fails is replaced by a reserved Boston venue, never a placeholder',async()=>{
 const list=Array.from({length:10},(_,i)=>boston(String(i+1),'Venue '+(i+1)));
 const dom=await setup(list);
 try{
  const w=dom.window,grid=w.document.querySelector('#phase8TonightGrid');
  assert.equal(grid.querySelectorAll('article').length,8);
  const first=grid.querySelector('img');
  first.dispatchEvent(new w.Event('error'));
  assert.equal(grid.querySelectorAll('article').length,8);
  assert(!grid.textContent.includes('Venue 1'+'\u00a0'));
  assert(![...grid.querySelectorAll('article')].some(a=>a.dataset.slVenueId==='1'));
  assert(![...grid.querySelectorAll('img')].some(i=>/placeholder/.test(i.getAttribute('src'))));
 }finally{dom.window.close();}
});
test('cards are removed when photos fail and no reserve remains; the rail never shows an empty photo box',async()=>{
 const dom=await setup([boston('1','Only One')]);
 try{
  const w=dom.window,grid=w.document.querySelector('#phase8TonightGrid');
  assert.equal(grid.querySelectorAll('article').length,1);
  grid.querySelector('img').dispatchEvent(new w.Event('error'));
  assert.equal(grid.querySelectorAll('article').length,0);
  assert.match(grid.textContent,/Browse all Boston venues/);
 }finally{dom.window.close();}
});
test('photo failures are scoped to venue images',async()=>{
 const dom=await setup([boston('1','A'),boston('2','B')]);
 try{
  const w=dom.window,grid=w.document.querySelector('#phase8TonightGrid');
  const other=w.document.createElement('img');other.src='/avatar.png';grid.appendChild(other);
  other.dispatchEvent(new w.Event('error'));
  assert.equal(other.getAttribute('src'),'/avatar.png');
  assert.equal(grid.querySelectorAll('article').length,2);
 }finally{dom.window.close();}
});
