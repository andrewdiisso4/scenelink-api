'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  signedApplicationId, validateAssociation, prepareAssociation
} = require('../mobile/scripts/prepare-universal-links.cjs');
const actual=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../web/frontend/well-known-public/apple-app-site-association'),'utf8'));
// The production source may already contain the real ID later; all generated IDs
// below are synthetic fixtures and never published or used for a real archive.
const ID='ABCDE12345.app.scenelink.www';
const OTHER='ZZZZZ12345.app.scenelink.www';
const placeholder='TEAMID.app.scenelink.www';
const template=JSON.parse(JSON.stringify(actual));
template.applinks.details[0].appIDs=[placeholder];
template.webcredentials.apps=[placeholder];
template.activitycontinuation.apps=[placeholder];
const raw=JSON.stringify(template);
const out=prepareAssociation(raw,ID);

test('placeholder source fails validation',()=>assert.throws(()=>validateAssociation(raw,ID),/exact signed/));
test('signed identifier format is accepted',()=>assert.equal(signedApplicationId(ID),ID));
test('all service arrays have the signed ID after preview',()=>{
  const a=validateAssociation(out,ID);
  assert.deepEqual(a.applinks.details[0].appIDs,[ID]);
  assert.deepEqual(a.webcredentials.apps,[ID]);
  assert.deepEqual(a.activitycontinuation.apps,[ID]);
});
test('deep link components unchanged',()=>assert.deepEqual(JSON.parse(out).applinks.details[0].components,template.applinks.details[0].components));
test('same ID preview is idempotent',()=>assert.equal(prepareAssociation(out,ID),out));
test('different already-associated ID is rejected',()=>assert.throws(()=>prepareAssociation(out,OTHER),/different App ID/));
test('wrong bundle rejected',()=>assert.throws(()=>prepareAssociation(raw,'ABCDE12345.other.bundle'),/exact signed/));
test('literal TEAMID placeholder rejected as expected ID',()=>assert.throws(()=>prepareAssociation(raw,placeholder),/exact signed/));
test('mixed placeholder and conflicting ID rejected',()=>assert.throws(()=>prepareAssociation(raw.replace(placeholder,OTHER),ID),/different App ID/));
test('required route missing fails closed',()=>assert.throws(()=>prepareAssociation(raw.replace('"/plan-with-friends*"','"/broken"'),ID),/Missing required/));
test('unexpected app ID arrays rejected',()=>assert.throws(()=>prepareAssociation(raw.replace('"'+placeholder+'"','"'+placeholder+'","OTHER.app"'),ID),/ambiguous/));
test('malformed JSON rejected',()=>assert.throws(()=>validateAssociation('invalid JSON',ID),SyntaxError));
