'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom'),{PGlite}=require('@electric-sql/pglite');
const {build}=require('../../src/launch/discovery');
const root=path.join(__dirname,'../frontend');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
function chips(dom){
 return new Map([...dom.window.document.querySelectorAll('.sl-phase8-chip-row a')].map(a=>[a.textContent.trim(),a]));
}
const expected={
 'North End Italian':{cuisine:'Italian',neighborhood:'North End'}
};
test('Home popular venue chips navigate with only their known directory facets',()=>{
 const dom=new JSDOM(html,{url:'https://candidate.example/index.html'});
 try{
  const a=chips(dom);
  for(const [name,params] of Object.entries(expected)){
   const chip=a.get(name),url=new URL(chip.href);
   assert.equal(url.pathname,'/explore.html');assert.deepEqual(Object.fromEntries(url.searchParams),params);
   assert.equal(chip.hasAttribute('data-sl-open-search'),false);
  }
  for(const [name,href,q] of [['Date night','/explore.html?q=date%20night','date night'],['Live music','/events.html','live music'],['Rooftops','/explore.html?q=rooftop%20bars%20Seaport','rooftop bars Seaport'],['Cocktails','/explore.html?q=cocktail%20bars%20Back%20Bay','cocktail bars Back Bay']]){
   assert.equal(a.get(name).getAttribute('href'),href);
   assert.equal(a.get(name).getAttribute('data-sl-open-search'),q);
  }
  assert.equal(dom.window.document.querySelector('.sl-phase8-search-row a[data-sl-open-search]').getAttribute('href'),'/explore.html');
 }finally{dom.window.close();}
});
test('Home chip URL parameters combine in actual canonical directory SQL; wrong facet, inactive, or closed records are excluded',async()=>{
 const dom=new JSDOM(html,{url:'https://candidate.example/index.html'}), db=await PGlite.create();
 try{
  await db.exec(`CREATE TABLE venues(id int PRIMARY KEY,name text,type text,cuisine text,category text,neighborhood text,city text,
    address text,is_active bool,business_status text);
    INSERT INTO venues VALUES
    (1,'Fixture Roof','rooftop_bar',NULL,'bar','Seaport','Boston','1 Test St',true,NULL),
    (2,'Fixture Wrong Neighborhood','rooftop_bar',NULL,'bar','Back Bay','Boston','2 Test St',true,NULL),
    (3,'Fixture Wrong Type','bar',NULL,'rooftop_bar','Seaport','Boston','3 Test St',true,NULL),
    (4,'Fixture Italian','restaurant','Italian','restaurant','North End','Boston','4 Test St',true,NULL),
    (5,'Fixture Non-Italian','restaurant','American','restaurant','North End','Boston','5 Test St',true,NULL),
    (6,'Fixture Cocktail','cocktail_bar',NULL,'bar','Back Bay','Boston','6 Test St',true,NULL),
    (7,'Fixture Closed','cocktail_bar',NULL,'bar','Back Bay','Boston','7 Test St',true,'CLOSED_PERMANENTLY'),
    (8,'Fixture Inactive','rooftop_bar',NULL,'bar','Seaport','Boston','8 Test St',false,NULL),
    (9,'Fixture Wrong Part of Town','restaurant','Italian','restaurant','Seaport','Boston','9 Test St',true,NULL);`);
  const a=chips(dom);
  for(const [name,id] of [['North End Italian',4]]){
   const filters=Object.fromEntries(new URL(a.get(name).href).searchParams),q=build(filters);
   const {rows}=await db.query('SELECT v.id FROM venues v WHERE '+q.where+' ORDER BY '+q.order,q.values);
   assert.deepEqual(rows.map(x=>x.id),[id],name);
  }
 }finally{await db.close();dom.window.close();}
});
