'use strict';
// One place to resolve the Ticketmaster Discovery API key. TICKETMASTER_API_KEY wins; otherwise the
// consumer key Andrew saved on Render as SCENELINK_API_CONSUMER_KEY is used. Only the env *name* is
// ever reported; values are never logged.
const TICKETMASTER_KEY_NAMES = ['TICKETMASTER_API_KEY', 'SCENELINK_API_CONSUMER_KEY'];

function ticketmasterKey(env = process.env) {
  for (const name of TICKETMASTER_KEY_NAMES) {
    const value = env[name];
    if (typeof value === 'string' && value.trim()) return { key: value.trim(), name };
  }
  return null;
}

module.exports = { ticketmasterKey, TICKETMASTER_KEY_NAMES };
