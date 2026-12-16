'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../frontend/js');
for(const file of ['sl-onboarding.js','sl-bundle-7d-ui.js'])test('welcome copy is bounded and truthful in '+file,()=>{
 const source=fs.readFileSync(path.join(root,file),'utf8');
 assert(source.includes('Restaurants, bars and nightlife by neighborhood.'));
 assert(source.includes('Details come from public listings. Confirm with each venue before you go.'));
 assert.equal(source.split('Details come from public listings.').length-1,1,'disclaimer appears once');
 assert(source.includes('Ask the Concierge'));
 assert(!/powered by real-time data and AI|ask anything, get real answers/i.test(source));
});
