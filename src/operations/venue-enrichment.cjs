#!/usr/bin/env node
'use strict';

// Reviewable venue enrichment. Default mode never contacts a network and never
// updates the public venues table. Live provider calls require --live plus keys.
const fs = require('fs');
const crypto = require('crypto');
const {
  googleRecord, yelpRecord, foursquareRecord, buildDiff, assertStagingTarget, stagingStatements,
} = require('../services/venue-enrichment');

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1] || '';
}
function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function providerFetch(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  if (!response.ok) throw new Error(`Provider request failed (${response.status})`);
  return JSON.parse(text);
}

async function liveRecords(venues, env) {
  const verifiedAt = new Date().toISOString();
  const records = [];
  for (const venue of venues) {
    const query = [venue.name, venue.address, venue.neighborhood, 'Boston'].filter(Boolean).join(' ');
    if (env.GOOGLE_PLACES_API_KEY) {
      const payload = await providerFetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY,
          'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours,places.priceLevel,places.businessStatus,places.photos,places.types,places.primaryType,places.googleMapsUri',
        },
        body: JSON.stringify({textQuery: query, pageSize: 1}),
      });
      records.push(googleRecord(venue, payload.places && payload.places[0], verifiedAt));
    }
    if (env.YELP_API_KEY) {
      const url = new URL('https://api.yelp.com/v3/businesses/search');
      url.searchParams.set('term', venue.name);
      url.searchParams.set('location', venue.address || `${venue.neighborhood || 'Boston'}, MA`);
      url.searchParams.set('limit', '1');
      const payload = await providerFetch(url, {headers: {Authorization: `Bearer ${env.YELP_API_KEY}`}});
      records.push(yelpRecord(venue, payload.businesses && payload.businesses[0], verifiedAt));
    }
    if (env.FOURSQUARE_API_KEY) {
      const url = new URL('https://api.foursquare.com/v3/places/search');
      url.searchParams.set('query', venue.name);
      url.searchParams.set('near', 'Boston,MA');
      url.searchParams.set('limit', '1');
      const payload = await providerFetch(url, {headers: {Authorization: env.FOURSQUARE_API_KEY, Accept: 'application/json'}});
      records.push(foursquareRecord(venue, payload.results && payload.results[0], verifiedAt));
    }
  }
  return records.filter(Boolean);
}

function fixtureRecords(venues, fixtures, verifiedAt) {
  const byId = new Map(venues.map(venue => [String(venue.id || venue.slug), venue]));
  const records = [];
  for (const item of fixtures.google || []) records.push(googleRecord(byId.get(String(item.venue_id)) || {name: item.venue_name}, item.place, verifiedAt));
  for (const item of fixtures.yelp || []) records.push(yelpRecord(byId.get(String(item.venue_id)) || {name: item.venue_name}, item.business, verifiedAt));
  for (const item of fixtures.foursquare || []) records.push(foursquareRecord(byId.get(String(item.venue_id)) || {name: item.venue_name}, item.place, verifiedAt));
  return records.filter(Boolean);
}

async function writeStaging(diff) {
  assertStagingTarget(process.env.STAGING_DATABASE_URL);
  const {Client} = require('pg');
  const client = new Client({connectionString: process.env.STAGING_DATABASE_URL});
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const [sql, params] of stagingStatements(diff)) await client.query(sql, params);
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* already failed */ }
    throw err;
  } finally {
    await client.end();
  }
}

async function main() {
  const command = process.argv[2];
  if (!['report', 'stage', 'write-staging'].includes(command)) {
    fail('Usage: venue-enrichment.cjs report|stage|write-staging --input venues.json --out result.json');
    return;
  }
  if (command === 'write-staging') {
    const diff = readJson(arg('--diff'));
    await writeStaging(diff);
    console.log(JSON.stringify({wrote_staging: true, batch_id: diff.batch_id, production_venues_updated: false}));
    return;
  }
  const input = arg('--input');
  if (!input) { fail('Pass --input venues.json. This command does not read the production database.'); return; }
  const venues = readJson(input);
  if (!Array.isArray(venues)) { fail('Input must be a JSON array of venue records'); return; }
  let records = [];
  const fixtures = arg('--fixtures');
  if (fixtures) records = fixtureRecords(venues, readJson(fixtures), new Date().toISOString());
  else if (process.argv.includes('--live')) records = await liveRecords(venues, process.env);
  const diff = buildDiff(venues, records);
  if (command === 'stage') diff.batch_id = crypto.randomUUID();
  const out = arg('--out');
  const text = JSON.stringify(diff, null, 2) + '\n';
  if (out) fs.writeFileSync(out, text);
  else process.stdout.write(text);
}

main().catch(err => fail(err.message || String(err)));
