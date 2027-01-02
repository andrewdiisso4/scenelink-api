#!/usr/bin/env node
/**
 * Writes /env.js at Netlify build time from environment variables.
 * Values are READ from Netlify env (never committed).
 * Safe to ship to browser: Sentry frontend DSN and GA4 Measurement ID are
 * public identifiers by design (they live in the browser anyway).
 */
const fs = require('fs');
const path = require('path');

const appleClientId = (process.env.SL_APPLE_CLIENT_ID || process.env.APPLE_SERVICES_ID || '').trim();
const appleEnabled = /^(1|true|yes)$/i.test(process.env.SL_APPLE_ENABLED || '') && appleClientId.length > 0;

const env = {
  sentryDsn: process.env.VITE_SENTRY_DSN || '',
  env: process.env.VITE_ENV || 'production',
  gaId: process.env.VITE_GA_MEASUREMENT_ID || '',
  tracesSampleRate: parseFloat(process.env.VITE_SENTRY_TRACES_SAMPLE_RATE || '0.1'),
  release: process.env.COMMIT_REF || process.env.VITE_RELEASE || 'dev',
  buildTime: new Date().toISOString(),
  // Public, domain-restricted basemap key (e.g. CARTO Basemaps). Empty = key-less OpenStreetMap tiles.
  mapTilesKey: (process.env.SL_MAP_TILES_KEY || '').trim(),
  // Sign in with Apple. Off unless both the flag and a Services ID are set.
  appleClientId,
  appleEnabled,
};

const out = `/* Auto-generated at build time. Do not edit. */
window.__SL_ENV = ${JSON.stringify(env, null, 2)};
`;

const outPath = path.join(__dirname, '..', 'env.js');
fs.writeFileSync(outPath, out, 'utf8');

// Never log DSN values. Only log which keys are present.
const report = Object.keys(env).reduce((acc, k) => {
  const v = env[k];
  acc[k] = v ? (typeof v === 'string' && v.length > 10 ? `<set:${v.length}>` : v) : '<empty>';
  return acc;
}, {});
console.log('[generate-env] wrote', outPath);
console.log('[generate-env] keys:', report);
stampAppleAssociation();

function stampAppleAssociation() {
  const team = (process.env.SL_APPLE_TEAM_ID || process.env.APPLE_TEAM_ID || '').trim();
  const templatePath = path.join(__dirname, '..', 'well-known-public', 'apple-app-site-association.template');
  const outFile = path.join(__dirname, '..', 'well-known-public', 'apple-app-site-association');
  if (!fs.existsSync(templatePath)) {
    console.log('[generate-env] no association template; left the file unchanged');
    return;
  }
  const template = fs.readFileSync(templatePath, 'utf8');
  if (team && !/^[A-Z0-9]{10}$/.test(team)) {
    console.log('[generate-env] SL_APPLE_TEAM_ID is not 10 letters or digits; association file keeps TEAMID');
    fs.writeFileSync(outFile, template);
    return;
  }
  const stamped = team ? template.replaceAll('TEAMID', team) : template;
  fs.writeFileSync(outFile, stamped);
  console.log('[generate-env] apple association', team ? 'stamped with team id' : 'left on TEAMID placeholder');
}