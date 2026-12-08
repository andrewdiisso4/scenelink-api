'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
for(const args of [['run'],['status'],['run','101'],['delete','caller-asset-id']])test('operator refuses implicit targets or invalid command '+args.join(' '),()=>{
 const result=spawnSync(process.execPath,['src/operations/media-cleanup.cjs',...args],{cwd:root,env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,DATABASE_URL:'postgresql://fictional:never-connect@invalid.example:5432/ignored'},encoding:'utf8',timeout:3000});
 assert.equal(result.status,1);assert.match(result.stderr,/Media cleanup operation failed/);assert.equal(result.stdout,'');assert.doesNotMatch(result.stderr,/never-connect|invalid\.example/);
});
test('operator refuses URL overrides before any database connection',()=>{
 const result=spawnSync(process.execPath,['src/operations/media-cleanup.cjs','status'],{cwd:root,env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,MEDIA_CLEANUP_DATABASE_URL:'postgresql://fictional:never-connect@127.0.0.1:1/fixture?host=invalid.example'},encoding:'utf8',timeout:3000});
 assert.equal(result.status,1);assert.doesNotMatch(result.stderr,/never-connect|invalid\.example|ECONNREFUSED/);
});
