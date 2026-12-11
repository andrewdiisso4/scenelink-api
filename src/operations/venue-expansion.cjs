#!/usr/bin/env node
'use strict';
/**
 * Greater Boston venue expansion operator. See docs/VENUE_EXPANSION.md.
 *
 *   plan   (default) -> --dry-run: writes ONLY to a local database (localhost / unix socket).
 *   apply            -> production write; needs explicit approval flags (see below).
 *
 * Inputs are open-data files (or --fetch-osm / --fetch-boston to download them):
 *   --osm-file overpass.json  --overture-file overture.ndjson  --boston-file licences.csv|json
 *   --existing-file venues.json  (public /api/venues export; plan mode without a DB)
 * Google (optional): --google-match [--google-verify] [--google-discover] with
 *   GOOGLE_PLACES_API_KEY in env (never printed). Every call is charged against
 *   --max-requests / --max-usd BEFORE it is made; the run stops cleanly at the cap.
 * Resumable: --resume <run-id> continues from the last committed batch.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const X = require('../services/venue-expansion');

const APPLY_CONFIRMATION = 'venue-expansion-029';

function parseArgs(argv) {
  const out = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const [k, inline] = a.slice(2).split('=');
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}

function isLocalDatabase(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (!/^postgres(ql)?:$/.test(u.protocol)) return false;
    const host = decodeURIComponent(u.hostname || '').replace(/^\[|\]$/g, '');
    const socket = u.searchParams.get('host');
    if (!host && socket && socket.startsWith('/')) return true;
    return ['localhost', '127.0.0.1', '::1'].includes(host);
  } catch { return false; }
}

function assertMode(args, env) {
  const mode = args._[0] || 'plan';
  if (!['plan', 'apply'].includes(mode)) throw new Error(`Unknown command ${mode}`);
  const maxRequests = args['max-requests'] === undefined ? 0 : Number(args['max-requests']);
  const maxUsd = args['max-usd'] === undefined ? 0 : Number(args['max-usd']);
  if (!Number.isInteger(maxRequests) || maxRequests < 0 || !(maxUsd >= 0)) throw new Error('--max-requests must be an integer >= 0 and --max-usd >= 0');
  if (mode === 'plan') {
    if (args.apply) throw new Error('plan never applies; use the apply command');
    if (env.DATABASE_URL && args['dry-run'] && !isLocalDatabase(env.DATABASE_URL)) throw new Error('--dry-run writes only to a local database (localhost or unix socket)');
    if (args['dry-run'] && (env.RENDER || env.NODE_ENV === 'production')) throw new Error('--dry-run refuses to run on a production host');
    if (args['dry-run'] && !env.DATABASE_URL) throw new Error('--dry-run needs DATABASE_URL pointing at a local database');
  } else {
    if (args['confirm-production'] !== APPLY_CONFIRMATION) throw new Error(`apply requires --confirm-production ${APPLY_CONFIRMATION}`);
    if (env.VENUE_EXPANSION_APPROVED !== 'yes') throw new Error('apply requires VENUE_EXPANSION_APPROVED=yes (owner approval)');
    if (!env.DATABASE_URL) throw new Error('apply requires DATABASE_URL');
    if (!args['max-new'] || !(Number(args['max-new']) > 0)) throw new Error('apply requires --max-new <n> (upper bound on inserted venues)');
    if ((args['google-match'] || args['google-discover']) && (args['max-requests'] === undefined || args['max-usd'] === undefined)) throw new Error('Google calls require --max-requests and --max-usd');
  }
  return {mode, maxRequests, maxUsd};
}

// ------------------------------------------------------------- inputs
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.length > 1);
  return (body || []).map(r => Object.fromEntries(head.map((h, i) => [h.trim(), r[i]])));
}
function readJsonLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}
function httpPost(url, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({hostname: u.hostname, path: u.pathname + u.search, method: body ? 'POST' : 'GET', timeout: 320000,
      headers: {'User-Agent': 'SceneLink-venue-expansion (info@scenelink.app)', ...(body ? {'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body)} : {}), ...headers}},
    res => { let d = ''; res.on('data', c => d += c); res.on('end', () => res.statusCode === 200 ? resolve(d) : reject(new Error(`HTTP ${res.statusCode} from ${u.hostname}`))); });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout')));
    if (body) req.write(body); req.end();
  });
}
const OSM_TOWNS = 'Boston|Cambridge|Somerville|Brookline|Newton|Quincy|Medford|Everett|Chelsea|Waltham|Watertown|Malden|Arlington|Belmont|Revere|Winthrop|Milton|Dedham|Needham|Lexington|Melrose|Braintree';
function overpassQuery() {
  return `[out:json][timeout:300];
area["boundary"="administrative"]["admin_level"="8"]["name"~"^(${OSM_TOWNS})$"]->.towns;
(
 nwr["amenity"~"^(restaurant|bar|pub|cafe|nightclub|fast_food|ice_cream|biergarten|music_venue|food_court)$"]["name"](area.towns);
 nwr["shop"~"^(bakery|pastry|confectionery|chocolate)$"]["name"](area.towns);
 nwr["craft"~"^(brewery|winery|distillery)$"]["name"](area.towns);
);
out center tags;`;
}
async function fetchOsm() {
  const endpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  let last;
  for (let attempt = 0; attempt < 6; attempt++) {
    try { return JSON.parse(await httpPost(endpoints[attempt % endpoints.length], 'data=' + encodeURIComponent(overpassQuery()))); }
    catch (e) { last = e; await new Promise(r => setTimeout(r, 5000 * 2 ** attempt)); }
  }
  throw last;
}
async function fetchBoston() {
  const out = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const j = JSON.parse(await httpPost(`https://data.boston.gov/api/3/action/datastore_search?resource_id=f1e13724-284d-478c-b8bc-ef042aa5b70b&limit=1000&offset=${offset}`));
    out.push(...j.result.records);
    if (j.result.records.length < 1000) break;
  }
  return out;
}

async function loadInputs(args, log) {
  const raw = {osm: [], overture: [], boston: []};
  if (args['osm-file']) raw.osm = JSON.parse(fs.readFileSync(args['osm-file'], 'utf8')).elements || [];
  else if (args['fetch-osm']) { log('fetching OpenStreetMap (Overpass)…'); raw.osm = (await fetchOsm()).elements || []; }
  if (args['overture-file']) raw.overture = readJsonLines(args['overture-file']);
  if (args['boston-file']) {
    const t = fs.readFileSync(args['boston-file'], 'utf8');
    raw.boston = args['boston-file'].endsWith('.json') ? JSON.parse(t) : parseCsv(t);
  } else if (args['fetch-boston']) { log('fetching City of Boston active food licences…'); raw.boston = await fetchBoston(); }
  const sha = crypto.createHash('sha256');
  for (const k of ['osm', 'overture', 'boston']) sha.update(k + ':' + raw[k].length + ':' + crypto.createHash('sha256').update(JSON.stringify(raw[k])).digest('hex'));
  return {raw, sha256: sha.digest('hex')};
}

// ------------------------------------------------------------- planning
function tally(map, key, n = 1) { map[key] = (map[key] || 0) + n; }

function buildPlan(raw, existingVenues, opts = {}) {
  const counters = {input: {osm: raw.osm.length, overture: raw.overture.length, boston_licences: raw.boston.length}, normalized: {}, decisions: {}};
  const recs = [];
  for (const el of raw.osm) { const r = X.normalizeOsm(el); if (r) recs.push(r); }
  counters.normalized.openstreetmap = recs.length;
  let n = 0; for (const row of raw.overture) { const r = X.normalizeOverture(row); if (r) { recs.push(r); n++; } }
  counters.normalized.overture = n;
  n = 0; for (const row of raw.boston) { const r = X.normalizeBostonLicense(row); if (r && r.active) { recs.push(r); n++; } }
  counters.normalized.boston_licences_active = n;
  const inArea = recs.filter(r => { r.area = X.assignArea(r.lat, r.lng); return r.area || r.corroboration_only; });
  counters.in_coverage = inArea.filter(r => !r.corroboration_only).length;
  const merged = X.clusterCandidates(inArea);
  counters.clusters = merged.length;

  const existingIndex = new X.GeoIndex();
  for (const e of existingVenues) {
    const lat = Number(e.lat), lng = Number(e.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) existingIndex.add({...e, lat, lng, links: new Set(e.links || [])});
  }
  const items = [], newByType = {}, newByCity = {}, newByNeighborhood = {}, newBySlug = {}, reviewByType = {}, existingClosedSignals = [];
  const matchedExisting = new Set();
  for (const v of merged) {
    v.area = X.assignArea(v.lat, v.lng);
    const decision = X.qualityDecision(v, opts);
    const existing = X.matchExisting(v, existingIndex);
    if (existing) {
      matchedExisting.add(existing.id);
      if (v.closed) existingClosedSignals.push({id: existing.id, name: existing.name, signal: v.sources.map(s => s.source).join('+')});
      if (decision === 'publish' || decision === 'review' || decision === 'reject:chain') items.push({v, decision: 'link_existing', existing, fill: decision === 'publish'});
      tally(counters.decisions, 'matched_existing');
      continue;
    }
    tally(counters.decisions, decision);
    if (decision === 'publish') { items.push({v, decision}); tally(newByType, v.type); tally(newByCity, v.area.city); tally(newBySlug, v.area.neighborhood_slug || '(unassigned)'); if (v.area.city === 'Boston') tally(newByNeighborhood, v.area.neighborhood || '(unassigned)'); }
    else if (decision === 'review') { tally(reviewByType, v.type); if (opts.includeReview) items.push({v, decision}); }
  }
  items.sort((a, b) => a.v.key.localeCompare(b.v.key));
  const unconfirmedExisting = existingVenues.filter(e => !matchedExisting.has(e.id)).length;
  return {items, counters, newByType, newByCity, newByNeighborhood, newBySlug, reviewByType, existingClosedSignals, matchedExisting: matchedExisting.size, unconfirmedExisting};
}

// ------------------------------------------------------------- execution
async function existingFromDb(db) {
  const r = await db.query(`SELECT v.id, v.name, v.lat, v.lng, v.phone, v.website, v.address, v.zip_code, v.hours_display, v.cuisine, v.google_place_id,
      COALESCE((SELECT array_agg(l.source || ':' || l.source_id) FROM venue_source_links l WHERE l.venue_id = v.id), ARRAY[]::text[]) AS links
    FROM venues v`);
  return r.rows;
}

async function run(args, env = process.env, log = (...m) => console.error('[venue-expansion]', ...m)) {
  const {mode, maxRequests, maxUsd} = assertMode(args, env);
  const opts = {includeChains: Boolean(args['include-chains']), includeReview: Boolean(args['include-review']), minOvertureConfidence: Number(args['min-confidence'] || 0.8)};
  const {raw, sha256} = await loadInputs(args, log);
  const writes = mode === 'apply' || Boolean(args['dry-run']);
  let db = null;
  if (writes) { const {Pool} = require('pg'); db = new Pool({connectionString: env.DATABASE_URL, max: 2}); }
  try {
    let existing = [];
    if (db) {
      await require('../services/neighborhoods').seed(db);
      existing = await existingFromDb(db);
    }
    else if (args['existing-file']) existing = JSON.parse(fs.readFileSync(args['existing-file'], 'utf8'));
    const plan = buildPlan(raw, existing, opts);
    const newCount = plan.items.filter(i => i.decision === 'publish').length;
    if (mode === 'apply' && newCount > Number(args['max-new'])) throw new Error(`plan would insert ${newCount} venues, above --max-new ${args['max-new']}`);

    let runRow = null, cursor = 0, prior = null;
    if (db && args.resume) {
      runRow = (await db.query('SELECT * FROM venue_expansion_runs WHERE id = $1', [args.resume])).rows[0];
      if (!runRow) throw new Error('unknown run id');
      if (runRow.input_sha256 !== sha256) throw new Error('inputs differ from the run being resumed');
      cursor = runRow.cursor; prior = runRow.budget && runRow.budget.requests !== undefined ? runRow.budget : null;
    }
    const budget = new X.Budget({maxRequests, maxUsd, initial: prior});
    const google = new X.GooglePlacesClient({apiKey: args['google-match'] || args['google-discover'] ? env.GOOGLE_PLACES_API_KEY : null, budget, limiter: X.rateLimiter(Number(args.qps || 5))});
    const outcomes = runRow ? {...(runRow.counters.outcomes || {})} : {};
    const google_stats = runRow ? {...(runRow.counters.google || {})} : {};
    if (db && !runRow) {
      runRow = (await db.query(`INSERT INTO venue_expansion_runs (id, mode, input_sha256, options) VALUES ($1, $2, $3, $4) RETURNING *`,
        [crypto.randomUUID(), mode === 'apply' ? 'apply' : 'dry_run', sha256, JSON.stringify({...opts, maxRequests, maxUsd, google_match: !!args['google-match'], google_verify: !!args['google-verify']})])).rows[0];
    }
    let status = 'completed';
    const BATCH = 100;
    if (db) {
      for (let i = cursor; i < plan.items.length; i += BATCH) {
        const batch = plan.items.slice(i, i + BATCH);
        const batchOutcomes = {};
        const client = await db.connect();
        try {
          await client.query('BEGIN');
          for (const item of batch) {
            const v = item.v;
            if (args['google-match'] && !v.google_place_id && !(item.existing && item.existing.google_place_id)) {
              try {
                const q = [v.name, v.address, v.area.city, 'MA'].filter(Boolean).join(', ');
                const {ids} = await google.textSearchIds({textQuery: q, lat: v.lat, lng: v.lng, radius: 150});
                tally(google_stats, ids.length ? 'candidate' : (google.live ? 'no_result' : 'stubbed'));
                if (ids[0] && args['google-verify']) {
                  const check = await google.verifyMatch(ids[0], v);
                  tally(google_stats, 'verify_' + check.reason);
                  if (check.ok) v.google_place_id = ids[0];
                }
              } catch (e) {
                if (e instanceof X.BudgetExceededError) throw e;
                tally(google_stats, 'error_' + (e.status || 'network'));
              }
            }
            const res = await X.upsertVenue(client, v, {runId: runRow.id, existing: item.existing || null, active: item.decision !== 'review', fill: item.fill !== false});
            tally(batchOutcomes, res.outcome);
          }
          for (const [k, n] of Object.entries(batchOutcomes)) tally(outcomes, k, n);
          await client.query(`UPDATE venue_expansion_runs SET cursor = $2, counters = $3, budget = $4, updated_at = NOW() WHERE id = $1`,
            [runRow.id, i + batch.length, JSON.stringify({outcomes, google: google_stats}), JSON.stringify(budget.toJSON())]);
          await client.query('COMMIT');
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          if (e instanceof X.BudgetExceededError) { status = 'budget_stopped'; log('budget cap reached; batch rolled back; resume with --resume', runRow.id); break; }
          await db.query(`UPDATE venue_expansion_runs SET status = 'failed', updated_at = NOW() WHERE id = $1`, [runRow.id]).catch(() => {});
          throw e;
        } finally { client.release(); }
      }
      await db.query(`UPDATE venue_expansion_runs SET status = $2, finished_at = NOW(), budget = $3, updated_at = NOW() WHERE id = $1`, [runRow.id, status, JSON.stringify(budget.toJSON())]);
    }

    // Optional Google grid discovery: place IDs only, stored for later corroboration.
    let discovery = null;
    if (args['google-discover'] && status === 'completed') {
      const tiles = X.discoveryTiles(Number(args['tile-m'] || 600));
      const types = String(args['discover-types'] || 'restaurant,bar,cafe,bakery,night_club').split(',');
      discovery = {tiles: tiles.length, types, ids: 0};
      try {
        for (const t of tiles) for (const type of types) {
          let token = null, pages = 0;
          do {
            const {ids, nextPageToken} = await google.textSearchIds({textQuery: type.replace('_', ' '), lat: t.lat, lng: t.lng, radius: t.radius, pageSize: 20, includedType: type, pageToken: token});
            discovery.ids += ids.length;
            if (db) for (const id of ids) await db.query(`INSERT INTO venue_google_candidates (place_id, run_id, query_type) VALUES ($1, $2, $3) ON CONFLICT (place_id) DO NOTHING`, [id, runRow.id, type]);
            token = nextPageToken; pages++;
          } while (token && pages < 3);
        }
      } catch (e) { if (!(e instanceof X.BudgetExceededError)) throw e; status = 'budget_stopped'; discovery.stopped = 'budget'; }
    }

    const est = X.estimate({
      newVenues: newCount, existingToMatch: existing.filter(e => !e.google_place_id).length,
      tiles: args['estimate-discovery'] ? X.discoveryTiles(Number(args['tile-m'] || 600)).length : 0,
      discoveryQueriesPerTile: args['estimate-discovery'] ? 5 : 0, pagesPerQuery: 1.6, verify: true,
      monthlyPhotoViews: Number(args['photo-views'] || 0), monthlyNewVenues: Number(args['monthly-new'] || 150), qps: Number(args.qps || 5)});
    const report = {
      mode: args['dry-run'] ? 'dry_run' : mode, status, run_id: runRow && runRow.id, input_sha256: sha256, options: opts,
      counters: plan.counters, new_venues: newCount, new_by_type: plan.newByType, new_by_city: plan.newByCity, new_by_boston_neighborhood: plan.newByNeighborhood, new_by_neighborhood_slug: plan.newBySlug,
      review_queue_by_type: plan.reviewByType, existing_matched_to_open_data: plan.matchedExisting, existing_unconfirmed_by_open_data: plan.unconfirmedExisting,
      existing_closed_signals: plan.existingClosedSignals.length, existing_closed_examples: plan.existingClosedSignals.slice(0, 25),
      db_outcomes: outcomes, google: {live: google.live, stubbed_calls: google.stubbed, stats: google_stats, budget: budget.toJSON(), discovery},
      estimate: est,
    };
    if (args.report) fs.writeFileSync(args.report, JSON.stringify(report, null, 2));
    return report;
  } finally { if (db) await db.end(); }
}

if (require.main === module) {
  run(parseArgs(process.argv.slice(2))).then(r => {
    const {existing_closed_examples, ...summary} = r;
    console.log(JSON.stringify(summary, null, 2));
  }).catch(e => { console.error('[venue-expansion] error:', e.message); process.exit(1); });
}
module.exports = {run, parseArgs, assertMode, isLocalDatabase, buildPlan, parseCsv, APPLY_CONFIRMATION};
