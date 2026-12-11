'use strict';
// Postgres rejects regex repetition counts above 255 with SQLSTATE 2201B
// ("invalid repetition count(s)"). Such a pattern inside a SQL string only fails
// when the executor reaches it, so it can pass small queries and 500 deep pages.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const SKIP=new Set(['node_modules','.git','dist','coverage']);
function walk(dir,out=[]){
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
    if(SKIP.has(e.name)) continue;
    const p=path.join(dir,e.name);
    if(e.isDirectory()) walk(p,out);
    else if(/\.(js|cjs|mjs|sql)$/.test(p)) out.push(p);
  }
  return out;
}
test('no SQL regex operand uses a repetition count above 255',()=>{
  const bad=[];
  const root=path.join(__dirname,'..');
  for(const file of walk(root)){
    fs.readFileSync(file,'utf8').split('\n').forEach((line,i)=>{
      // SQL regex operator (~ ~* !~ !~*) followed by a quoted pattern with {n} / {n,m}.
      for(const m of line.matchAll(/(?:!?~\*?)\s*'([^']*)'/g)){
        for(const r of m[1].matchAll(/\{(\d*)(?:,(\d*))?\}/g)){
          if(Math.max(Number(r[1]||0),Number(r[2]||0))>255) bad.push(`${path.relative(root,file)}:${i+1} ${m[1]}`);
        }
      }
    });
  }
  assert.deepEqual(bad,[]);
});
