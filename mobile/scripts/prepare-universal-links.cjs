'use strict';
// Native submission helper. This script reads the AASA template and never publishes
// or edits it. Obtain the application-identifier from the signed app's entitlements.
const fs = require('node:fs');
const path = require('node:path');
const BUNDLE = 'app.scenelink.www';
const PLACEHOLDER = 'TEAMID.' + BUNDLE;
const SOURCE = path.resolve(__dirname, '../../web/frontend/well-known-public/apple-app-site-association');
const REQUIRED_PATHS = ['/venues/*','/events/*','/lists/*','/plan-with-friends*','/*'];

function signedApplicationId(value) {
  if (typeof value !== 'string' || !/^[A-Z0-9]{10}\.app\.scenelink\.www$/.test(value)) {
    throw new Error('Supply the exact signed application-identifier (10-character App ID prefix + app.scenelink.www). Do not guess.');
  }
  return value;
}
function appIdArrays(aasa) {
  if (!aasa || !Array.isArray(aasa.applinks?.details) || aasa.applinks.details.length !== 1 ||
      !Array.isArray(aasa.applinks?.apps) || aasa.applinks.apps.length !== 0 ||
      !Array.isArray(aasa.applinks.details[0]?.appIDs) ||
      !Array.isArray(aasa.webcredentials?.apps) || !Array.isArray(aasa.activitycontinuation?.apps)) {
    throw new Error('Unexpected SceneLink association shape; inspect it before changing identifiers.');
  }
  const components = aasa.applinks.details[0].components;
  if (!Array.isArray(components) || !REQUIRED_PATHS.every(p => components.some(c => c?.['/'] === p && c.exclude !== true))) {
    throw new Error('Missing required SceneLink universal link routes.');
  }
  const arrays=[aasa.applinks.details[0].appIDs,aasa.webcredentials.apps,aasa.activitycontinuation.apps];
  if(arrays.some(a => a.length !== 1 || typeof a[0] !== 'string')) throw new Error('Unexpected or ambiguous application identifier arrays.');
  return arrays;
}
function validateAssociation(text, applicationIdentifier) {
  const expected=signedApplicationId(applicationIdentifier);
  const aasa=JSON.parse(text);
  if(appIdArrays(aasa).some(a=>a[0]!==expected)) throw new Error('Association is not the exact signed application-identifier in all three services.');
  return aasa;
}
function prepareAssociation(text, applicationIdentifier) {
  const expected=signedApplicationId(applicationIdentifier);
  const aasa=JSON.parse(text);
  const arrays=appIdArrays(aasa);
  if(arrays.some(a=>a[0]!==PLACEHOLDER&&a[0]!==expected)) throw new Error('Association is already tied to a different App ID prefix; stop rather than overwrite.');
  for(const a of arrays) a[0]=expected;
  const proposed=JSON.stringify(aasa,null,2)+'\n';
  validateAssociation(proposed,expected);
  return proposed;
}
function main(args) {
  const [mode, applicationIdentifier, source=SOURCE]=args;
  if(args.length<2||args.length>3||!['--preview','--check'].includes(mode)) throw new Error('Usage: node mobile/scripts/prepare-universal-links.cjs --preview|--check <signed-application-identifier> [AASA-file]');
  const raw=fs.readFileSync(source,'utf8');
  if(mode==='--preview') process.stdout.write(prepareAssociation(raw,applicationIdentifier));
  else {
    validateAssociation(raw,applicationIdentifier);
    process.stdout.write('AASA source matches signed application-identifier. Device and HTTPS-origin tests remain required.\n');
  }
}
if(require.main===module) {
  try{main(process.argv.slice(2));}catch(e){console.error('[native-aasa] '+e.message);process.exitCode=1;}
}
module.exports={prepareAssociation,validateAssociation,signedApplicationId};
