'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {build}=require('../src/launch/discovery');
test('feature filters are bounded, parameterized, deduplicated and use explicit catalog attributes',()=>{
  const q=build({features:' Live Music, outdoor seating, LIVE MUSIC '});
  assert.deepEqual(q.countValues,['live music','outdoor seating']);
  assert.equal((q.where.match(/jsonb_array_elements_text/g)||[]).length,2);
  const attack="'); DROP TABLE venues; --";
  const literal=build({features:attack});assert(!literal.where.includes(attack));assert.deepEqual(literal.countValues,[attack.toLowerCase()]);
  assert.throws(()=>build({features:['Live Music']}));assert.throws(()=>build({features:'a,b,c,d,e,f,g'}));assert.throws(()=>build({features:'a'.repeat(61)}));
});
test('all requested features match across the catalog, exclude unknown/malformed values, and do not infer from descriptions',async()=>{
  const {PGlite}=await import('@electric-sql/pglite');const db=new PGlite();
  try{
    await db.exec("CREATE TABLE venues(id integer PRIMARY KEY,name text,address text,city text,is_active boolean,business_status text,features jsonb)");
    for(let id=1;id<=105;id++)await db.query('INSERT INTO venues VALUES($1,$2,$3,$4,true,null,$5)',[id,id===105?'Last actual match':'Live Music venue '+id,'1 Test Street','Test City',JSON.stringify(id===105?['LIVE MUSIC','Outdoor Seating']:id===104?['Live Music']:[])]);
    await db.exec("INSERT INTO venues VALUES(106,'Missing','2 Test Street','Test City',true,null,null),(107,'Object','3 Test Street','Test City',true,null,'{\"Live Music\":true}'),(108,'Closed','4 Test Street','Test City',false,null,'[\"Live Music\",\"Outdoor Seating\"]')");
    const q=build({features:'live music,Outdoor Seating'});
    const rows=await db.query('SELECT v.id FROM venues v WHERE '+q.where+' ORDER BY v.id LIMIT 100',q.countValues);
    assert.deepEqual(rows.rows,[{id:105}]);
    const single=build({features:'Live Music'});const second=await db.query('SELECT v.id FROM venues v WHERE '+single.where+' ORDER BY v.id',single.countValues);
    assert.deepEqual(second.rows,[{id:104},{id:105}]);
  }finally{await db.close();}
});
