#!/usr/bin/env node
'use strict';
/**
 * Fill neighborhood_slug from coordinates already stored on active venues.
 *
 *   node scripts/backfill-venue-neighborhoods.cjs
 *     Dry-run (the default). Prints counts by neighborhood and the unmatched count.
 *     Does not write.
 *   node scripts/backfill-venue-neighborhoods.cjs --apply
 *     Sets neighborhood_slug only where it is NULL or blank, in batches.
 *     Refuses NODE_ENV=production, Render, and any non-local DATABASE_URL.
 *
 * Match order: exact point-in-polygon on the curated Greater Boston catalog,
 * then the nearest curated neighborhood within NEAREST_RADIUS_M. Venues outside
 * that radius stay NULL. Coordinates and venue rows are never invented.
 */
const NEAREST_RADIUS_M = 1000;
const TIE_M = 25;
const BATCH = 200;
const METERS_PER_DEG = 111320;

function parseArgs(argv) {
  const out = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) out[body.slice(0, eq)] = body.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[body] = argv[++i];
    else out[body] = true;
  }
  return out;
}

function resolveMode(argv) {
  const args = parseArgs(argv);
  const apply = args.apply === true || args.apply === 'true';
  const dry = args['dry-run'] === true || args['dry-run'] === 'true';
  if (apply && dry) throw new Error('Choose either --dry-run or --apply');
  return {apply: apply && !dry, dry: !apply};
}

function isProduction(env) {
  return env.NODE_ENV === 'production' || Boolean(env.RENDER);
}

function isLocalDatabase(url) {
  try {
    const parsed = new URL(url);
    const host = decodeURIComponent(parsed.hostname || '').replace(/^\[|\]$/g, '');
    const socket = parsed.searchParams.get('host');
    if (!host && socket && socket.startsWith('/')) return true;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch (_) {
    return false;
  }
}

function project(lat, lng, lat0) {
  const cos = Math.cos(lat0 * Math.PI / 180);
  return [lng * METERS_PER_DEG * cos, lat * METERS_PER_DEG];
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distanceToNeighborhood(lat, lng, neighborhood) {
  const [px, py] = project(lat, lng, lat);
  let best = Infinity;
  for (const rings of neighborhood.polygons || []) {
    for (const ring of rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [ax, ay] = project(ring[i][1], ring[i][0], lat);
        const [bx, by] = project(ring[i + 1][1], ring[i + 1][0], lat);
        const distance = segmentDistance(px, py, ax, ay, bx, by);
        if (distance < best) best = distance;
      }
    }
  }
  return best;
}

function nearer(candidate, best) {
  if (!best) return true;
  if (candidate.distance_m < best.distance_m - TIE_M) return true;
  if (best.distance_m < candidate.distance_m - TIE_M) return false;
  const rank = {subarea: 0, neighborhood: 1, town: 2};
  const left = rank[candidate.kind] ?? 9;
  const right = rank[best.kind] ?? 9;
  if (left !== right) return left < right;
  if (candidate.area !== best.area) return candidate.area < best.area;
  return candidate.slug < best.slug;
}

function matchCoordinate(lat, lng, neighborhoods = require('../src/services/neighborhoods')) {
  const y = Number(lat);
  const x = Number(lng);
  if (!Number.isFinite(y) || !Number.isFinite(x)) return null;
  const exact = neighborhoods.assignNeighborhood(y, x);
  if (exact) return {...exact, method: 'polygon', distance_m: 0};
  const padLat = NEAREST_RADIUS_M / METERS_PER_DEG;
  const padLng = NEAREST_RADIUS_M / (METERS_PER_DEG * Math.max(0.2, Math.cos(y * Math.PI / 180)));
  let best = null;
  for (const neighborhood of neighborhoods.list()) {
    const box = neighborhood.bbox;
    if (!box || y < box.sw_lat - padLat || y > box.ne_lat + padLat || x < box.sw_lng - padLng || x > box.ne_lng + padLng) continue;
    const distance = distanceToNeighborhood(y, x, neighborhood);
    if (distance > NEAREST_RADIUS_M) continue;
    const candidate = {
      slug: neighborhood.slug,
      name: neighborhood.name,
      city: neighborhood.city,
      kind: neighborhood.kind,
      parent_slug: neighborhood.parent_slug,
      area: neighborhood.area,
      method: 'nearest',
      distance_m: distance,
    };
    if (nearer(candidate, best)) best = candidate;
  }
  if (!best) return null;
  return {
    slug: best.slug,
    name: best.name,
    city: best.city,
    kind: best.kind,
    parent_slug: best.parent_slug,
    method: 'nearest',
    distance_m: best.distance_m,
  };
}

const CANDIDATES_SQL = `SELECT id, lat, lng
  FROM venues
  WHERE is_active IS TRUE
    AND lat IS NOT NULL
    AND lng IS NOT NULL
    AND (neighborhood_slug IS NULL OR btrim(neighborhood_slug) = '')
  ORDER BY id`;

function planAssignments(rows) {
  const matched = [];
  let unmatched = 0;
  const byNeighborhood = {};
  const byMethod = {polygon: 0, nearest: 0};
  for (const row of rows) {
    const hit = matchCoordinate(row.lat, row.lng);
    if (!hit) { unmatched++; continue; }
    matched.push({id: row.id, slug: hit.slug, method: hit.method, distance_m: hit.distance_m});
    byNeighborhood[hit.slug] = (byNeighborhood[hit.slug] || 0) + 1;
    byMethod[hit.method] = (byMethod[hit.method] || 0) + 1;
  }
  const ordered = Object.fromEntries(Object.entries(byNeighborhood).sort(([a], [b]) => a.localeCompare(b)));
  return {matched, unmatched, byNeighborhood: ordered, byMethod};
}

function summaryOf(plan, mode, applied) {
  return {
    mode,
    candidates: plan.matched.length + plan.unmatched,
    matched: plan.matched.length,
    unmatched: plan.unmatched,
    by_neighborhood: plan.byNeighborhood,
    by_method: plan.byMethod,
    radius_m: NEAREST_RADIUS_M,
    applied,
    production_writes: false,
  };
}

async function inTransaction(db, fn) {
  if (typeof db.transaction === 'function') return db.transaction(tx => fn(tx));
  if (typeof db.connect === 'function') {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { /* already aborted */ }
      throw err;
    } finally {
      client.release();
    }
  }
  await db.query('BEGIN');
  try {
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    try { await db.query('ROLLBACK'); } catch (_) { /* already aborted */ }
    throw err;
  }
}

async function applyAssignments(db, matched) {
  let applied = 0;
  for (let i = 0; i < matched.length; i += BATCH) {
    const batch = matched.slice(i, i + BATCH);
    applied += await inTransaction(db, async client => {
      const result = await client.query(
        `UPDATE venues AS v
           SET neighborhood_slug = src.slug
          FROM (SELECT * FROM unnest($1::uuid[], $2::text[]) AS pair(id, slug)) AS src
         WHERE v.id = src.id
           AND v.is_active IS TRUE
           AND v.lat IS NOT NULL
           AND v.lng IS NOT NULL
           AND (v.neighborhood_slug IS NULL OR btrim(v.neighborhood_slug) = '')`,
        [batch.map(row => row.id), batch.map(row => row.slug)]
      );
      return result.rowCount ?? result.affectedRows ?? 0;
    });
  }
  return applied;
}

async function run({db = null, apply = false, env = process.env} = {}) {
  if (apply && isProduction(env)) {
    throw new Error('backfill --apply refuses production; it does not write a production database');
  }
  let owned = null;
  if (!db) {
    if (!env.DATABASE_URL || !isLocalDatabase(env.DATABASE_URL) || isProduction(env)) {
      throw new Error('backfill reads and writes only a local database; it does not touch production');
    }
    const {Pool} = require('pg');
    owned = new Pool({connectionString: env.DATABASE_URL, max: 1});
    db = owned;
  }
  try {
    const found = await db.query(CANDIDATES_SQL);
    const plan = planAssignments(found.rows || []);
    const applied = apply ? await applyAssignments(db, plan.matched) : 0;
    return summaryOf(plan, apply ? 'apply' : 'dry_run', applied);
  } finally {
    if (owned) await owned.end();
  }
}

async function main() {
  const mode = resolveMode(process.argv.slice(2));
  const summary = await run({apply: mode.apply, env: process.env});
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
  main().catch(err => {
    console.error('[backfill-venue-neighborhoods]', err.message);
    process.exit(1);
  });
}

module.exports = {
  NEAREST_RADIUS_M,
  parseArgs,
  resolveMode,
  isLocalDatabase,
  isProduction,
  matchCoordinate,
  planAssignments,
  run,
};
