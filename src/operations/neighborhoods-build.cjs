#!/usr/bin/env node
'use strict';
/**
 * Curated SceneLink neighborhoods.
 *
 *   node src/operations/neighborhoods-build.cjs write
 *     Rebuild data/neighborhoods/boundaries.geojson from the committed sources.
 *   node src/operations/neighborhoods-build.cjs seed
 *     Upsert that layer into DATABASE_URL (local unless explicitly approved).
 *   node src/operations/neighborhoods-build.cjs backfill --dry-run [--venues-file venues.json]
 *     Before/after label diff. Does not write. Contested areas are called out.
 *   node src/operations/neighborhoods-build.cjs backfill --apply
 *     Write neighborhood + neighborhood_slug on a local database only.
 *
 * Sources (no live download): City of Boston BPDA polygons already simplified in
 * data/venue-expansion/greater-boston-areas.json, City of Cambridge CDD neighborhoods,
 * and U.S. Census TIGER town boundaries in the same areas file.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const AREAS = path.join(ROOT, 'data', 'venue-expansion', 'greater-boston-areas.json');
const CAMBRIDGE = path.join(ROOT, 'data', 'neighborhoods', 'source', 'cambridge-cdd.geojson');
const OUT = path.join(ROOT, 'data', 'neighborhoods', 'boundaries.geojson');

const BOSTON_SOURCE = 'City of Boston BPDA Neighborhood Boundaries, Analyze Boston';
const BOSTON_URL = 'https://data.boston.gov/dataset/boston-neighborhoods';
const BOSTON_LICENSE = 'ODC-PDDL-1.0';
const CAMBRIDGE_SOURCE = 'City of Cambridge CDD Neighborhoods';
const CAMBRIDGE_URL = 'https://github.com/cambridgegis/cambridgegis_data';
const CAMBRIDGE_LICENSE = 'City of Cambridge open data';
const TOWN_SOURCE = 'U.S. Census Bureau TIGERweb county subdivisions';
const TOWN_URL = 'https://tigerweb.geo.census.gov/';
const TOWN_LICENSE = 'public-domain';

function round(n) { return Math.round(n * 1e5) / 1e5; }
function roundRing(ring) {
  const out = [];
  for (const pair of ring || []) {
    const p = [round(pair[0]), round(pair[1])];
    const prev = out[out.length - 1];
    if (prev && prev[0] === p[0] && prev[1] === p[1]) continue;
    out.push(p);
  }
  if (out.length >= 2) {
    const a = out[0], b = out[out.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) out.push([a[0], a[1]]);
  }
  return out.length >= 4 ? out : null;
}
function cleanPolygons(polygons) {
  return (polygons || []).map(poly => {
    const rings = (poly || []).map(roundRing).filter(Boolean);
    return rings.length ? rings : null;
  }).filter(Boolean);
}
function fromAreas(polygons) { return cleanPolygons(polygons); }
function fromGeometry(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return cleanPolygons([geom.coordinates]);
  if (geom.type === 'MultiPolygon') return cleanPolygons(geom.coordinates);
  return [];
}
function toGeometry(polygons) {
  if (polygons.length === 1) return {type: 'Polygon', coordinates: polygons[0]};
  return {type: 'MultiPolygon', coordinates: polygons};
}
function bboxOf(polygons) {
  let swLat = 90, swLng = 180, neLat = -90, neLng = -180;
  for (const poly of polygons) for (const ring of poly) for (const [lng, lat] of ring) {
    swLat = Math.min(swLat, lat); neLat = Math.max(neLat, lat);
    swLng = Math.min(swLng, lng); neLng = Math.max(neLng, lng);
  }
  return {sw_lat: round(swLat), sw_lng: round(swLng), ne_lat: round(neLat), ne_lng: round(neLng)};
}
function slugify(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const BLURB = {
  seaport: 'Waterfront dining, hotels, and nightlife on the South Boston Waterfront.',
  'back-bay': 'Newbury and Boylston streets, brownstones, and Back Bay dining.',
  'beacon-hill': 'Brick sidewalks, Charles Street shops, and Beacon Hill restaurants.',
  downtown: 'Downtown Crossing, the Financial District, and the Theater District.',
  'north-end': 'Hanover Street, the waterfront, and the North End.',
  'south-end': 'Brownstones, restaurants, and cafés across the South End and Bay Village.',
  fenway: 'Fenway, Kenmore, and the Longwood edge.',
  chinatown: 'Chinatown and the Leather District.',
  'west-end': 'The West End, between Beacon Hill and North Station.',
  'south-boston': 'South Boston, from Broadway to the beaches.',
  'east-boston': 'East Boston, including the harbor neighborhoods.',
  charlestown: 'Charlestown, between the Navy Yard and Bunker Hill.',
  cambridge: 'Cambridge, from the squares out to the residential neighborhoods.',
  'kendall-square': 'Kendall Square and East Cambridge, including the MIT edge.',
  'central-square': 'Central Square, The Port, and Cambridgeport.',
  'harvard-square': 'Harvard Square, including Mid-Cambridge, Riverside, and Neighborhood Nine.',
  'inman-square': 'Inman Square and Wellington-Harrington.',
  'mid-cambridge': 'Mid-Cambridge, between the main squares.',
  'north-cambridge': 'North Cambridge, including the Porter Square edge.',
  'west-cambridge': 'West Cambridge, toward Fresh Pond and Huron Village.',
  'cambridge-highlands': 'Cambridge Highlands, at the west edge of the city.',
  'strawberry-hill': 'Strawberry Hill, in western Cambridge.',
  baldwin: 'Baldwin, along the Belmont line.',
  allston: 'Allston, including the Harvard Avenue stretch.',
  brighton: 'Brighton, west of Allston.',
  brookline: 'Brookline, including Coolidge Corner and Washington Square.',
  somerville: 'Somerville, from Union and Davis squares outward.',
  'jamaica-plain': 'Jamaica Plain, along Centre and South streets.',
  dorchester: 'Dorchester, Boston’s largest neighborhood by area.',
  roxbury: 'Roxbury, including Dudley and Nubian Square.',
  watertown: 'Watertown, west of Brighton.',
  medford: 'Medford, north of Somerville.',
  'mission-hill': 'Mission Hill, between Roxbury and the Fenway.',
  'hyde-park': 'Hyde Park, at Boston’s southern edge.',
  mattapan: 'Mattapan, in southern Boston.',
  roslindale: 'Roslindale Village and the streets around it.',
  'west-roxbury': 'West Roxbury, in southwestern Boston.',
};

function feature(row) {
  const bbox = bboxOf(row.polygons);
  return {
    type: 'Feature',
    properties: {
      slug: row.slug,
      name: row.name,
      city: row.city,
      parent_slug: row.parent_slug || null,
      kind: row.kind,
      blurb: row.blurb || BLURB[row.slug] || `${row.name}, ${row.city}.`,
      aliases: row.aliases || [],
      center: {lat: round((bbox.sw_lat + bbox.ne_lat) / 2), lng: round((bbox.sw_lng + bbox.ne_lng) / 2)},
      bbox,
      sort_order: row.sort_order,
      is_featured: Boolean(row.is_featured),
      has_page: Boolean(row.has_page),
      source: row.source,
      source_url: row.source_url,
      license: row.license,
    },
    geometry: toGeometry(row.polygons),
  };
}

function buildCollection() {
  const areas = JSON.parse(fs.readFileSync(AREAS, 'utf8'));
  const cdd = JSON.parse(fs.readFileSync(CAMBRIDGE, 'utf8'));
  const byBoston = new Map(areas.boston_neighborhoods.map(n => [n.name, fromAreas(n.polygons)]));
  const consumed = new Set();
  const rows = [];
  const order = [];
  function add(row) { row.sort_order = order.length; order.push(row.slug); rows.push(row); }

  const merges = [
    {slug: 'seaport', name: 'Seaport', sources: ['Seaport', 'South Boston Waterfront'], aliases: ['South Boston Waterfront', 'Seaport District', 'Fort Point'], featured: true, page: true},
    {slug: 'back-bay', name: 'Back Bay', sources: ['Back Bay'], aliases: ['Backbay'], featured: true, page: true},
    {slug: 'beacon-hill', name: 'Beacon Hill', sources: ['Beacon Hill'], aliases: [], featured: true, page: true},
    {slug: 'downtown', name: 'Downtown', sources: ['Downtown'], aliases: ['Financial District', 'Downtown Crossing', 'Theater District', 'Theatre District'], featured: true, page: true},
    {slug: 'north-end', name: 'North End', sources: ['North End'], aliases: ['Northend'], featured: true, page: true},
    {slug: 'south-end', name: 'South End', sources: ['South End', 'Bay Village'], aliases: ['Bay Village'], featured: true, page: true},
    {slug: 'fenway', name: 'Fenway', sources: ['Fenway', 'Longwood'], aliases: ['Kenmore', 'Fenway/Kenmore', 'Longwood', 'Fenway Kenmore'], featured: true, page: true},
    {slug: 'chinatown', name: 'Chinatown', sources: ['Chinatown', 'Leather District'], aliases: ['Leather District'], featured: true, page: false},
    {slug: 'west-end', name: 'West End', sources: ['West End'], aliases: [], featured: false, page: false},
    {slug: 'south-boston', name: 'South Boston', sources: ['South Boston'], aliases: ['Southie'], featured: true, page: false},
    {slug: 'east-boston', name: 'East Boston', sources: ['East Boston'], aliases: ['Eastie'], featured: true, page: false},
    {slug: 'charlestown', name: 'Charlestown', sources: ['Charlestown'], aliases: [], featured: true, page: false},
    {slug: 'allston', name: 'Allston', sources: ['Allston'], aliases: [], featured: true, page: false},
    {slug: 'brighton', name: 'Brighton', sources: ['Brighton'], aliases: [], featured: true, page: false},
    {slug: 'jamaica-plain', name: 'Jamaica Plain', sources: ['Jamaica Plain'], aliases: ['JP', 'J.P.'], featured: true, page: false},
    {slug: 'dorchester', name: 'Dorchester', sources: ['Dorchester'], aliases: [], featured: true, page: false},
    {slug: 'roxbury', name: 'Roxbury', sources: ['Roxbury'], aliases: ['Nubian Square'], featured: true, page: false},
    {slug: 'mission-hill', name: 'Mission Hill', sources: ['Mission Hill'], aliases: [], featured: false, page: false},
    {slug: 'hyde-park', name: 'Hyde Park', sources: ['Hyde Park'], aliases: [], featured: false, page: false},
    {slug: 'mattapan', name: 'Mattapan', sources: ['Mattapan'], aliases: [], featured: false, page: false},
    {slug: 'roslindale', name: 'Roslindale', sources: ['Roslindale'], aliases: [], featured: false, page: false},
    {slug: 'west-roxbury', name: 'West Roxbury', sources: ['West Roxbury'], aliases: [], featured: false, page: false},
  ];
  for (const spec of merges) {
    const polygons = [];
    for (const name of spec.sources) {
      const part = byBoston.get(name);
      if (!part) continue;
      consumed.add(name);
      polygons.push(...part);
    }
    if (!polygons.length) throw new Error('Missing Boston polygons for ' + spec.slug);
    add({
      slug: spec.slug, name: spec.name, city: 'Boston', parent_slug: null, kind: 'neighborhood',
      aliases: spec.aliases, polygons, is_featured: spec.featured, has_page: spec.page,
      source: spec.sources.some(s => s !== spec.name) ? `${BOSTON_SOURCE}; curated merge of ${spec.sources.join(' + ')}` : BOSTON_SOURCE,
      source_url: BOSTON_URL, license: BOSTON_LICENSE,
    });
  }
  for (const name of [...byBoston.keys()].sort()) {
    if (consumed.has(name)) continue;
    add({
      slug: slugify(name), name, city: 'Boston', parent_slug: null, kind: 'neighborhood',
      aliases: [], polygons: byBoston.get(name), is_featured: false, has_page: false,
      source: BOSTON_SOURCE, source_url: BOSTON_URL, license: BOSTON_LICENSE,
    });
  }

  const cambridgeTown = areas.towns.find(t => t.name === 'Cambridge');
  if (!cambridgeTown) throw new Error('Cambridge town polygon missing');
  add({
    slug: 'cambridge', name: 'Cambridge', city: 'Cambridge', parent_slug: null, kind: 'town',
    aliases: [], polygons: fromAreas(cambridgeTown.polygons), is_featured: true, has_page: true,
    source: TOWN_SOURCE, source_url: TOWN_URL, license: TOWN_LICENSE,
    blurb: BLURB.cambridge,
  });
  const cddByName = new Map(cdd.features.map(f => [f.properties.NAME, fromGeometry(f.geometry)]));
  const children = [
    {slug: 'kendall-square', name: 'Kendall Square', sources: ['East Cambridge', 'Area 2/MIT'], aliases: ['Kendall', 'Kendall Sq', 'East Cambridge', 'MIT', 'Area 2'], featured: true},
    {slug: 'central-square', name: 'Central Square', sources: ['The Port', 'Cambridgeport'], aliases: ['Central', 'Central Sq', 'The Port', 'Cambridgeport', 'Area 4'], featured: true},
    {slug: 'harvard-square', name: 'Harvard Square', sources: ['Mid-Cambridge', 'Neighborhood Nine', 'Riverside'], aliases: ['Harvard', 'Harvard Sq', 'Mid-Cambridge', 'Mid Cambridge', 'Neighborhood Nine', 'Riverside'], featured: true},
    {slug: 'inman-square', name: 'Inman Square', sources: ['Wellington-Harrington'], aliases: ['Inman', 'Inman Sq', 'Wellington-Harrington'], featured: true},
    {slug: 'north-cambridge', name: 'North Cambridge', sources: ['North Cambridge'], aliases: ['Porter Square', 'Porter', 'Porter Sq'], featured: true},
    {slug: 'west-cambridge', name: 'West Cambridge', sources: ['West Cambridge'], aliases: ['Huron Village'], featured: false},
    {slug: 'cambridge-highlands', name: 'Cambridge Highlands', sources: ['Cambridge Highlands'], aliases: [], featured: false},
    {slug: 'strawberry-hill', name: 'Strawberry Hill', sources: ['Strawberry Hill'], aliases: [], featured: false},
    {slug: 'baldwin', name: 'Baldwin', sources: ['Baldwin'], aliases: [], featured: false},
  ];
  const usedCdd = new Set();
  for (const spec of children) {
    const polygons = [];
    for (const name of spec.sources) {
      const part = cddByName.get(name);
      if (!part) throw new Error('Missing Cambridge polygon ' + name);
      usedCdd.add(name);
      polygons.push(...part);
    }
    add({
      slug: spec.slug, name: spec.name, city: 'Cambridge', parent_slug: 'cambridge', kind: 'subarea',
      aliases: spec.aliases, polygons, is_featured: spec.featured, has_page: false,
      source: `${CAMBRIDGE_SOURCE}; ${spec.sources.join(' + ')}`,
      source_url: CAMBRIDGE_URL, license: CAMBRIDGE_LICENSE,
    });
  }
  for (const name of cddByName.keys()) if (!usedCdd.has(name)) throw new Error('Unmapped Cambridge neighborhood ' + name);

  const featuredTowns = new Set(['Somerville', 'Brookline', 'Watertown', 'Medford']);
  const townAliases = {
    Somerville: ['Davis Square', 'Union Square'],
    Brookline: ['Coolidge Corner', 'Washington Square'],
  };
  for (const town of areas.towns) {
    if (town.name === 'Boston' || town.name === 'Cambridge') continue;
    add({
      slug: slugify(town.name), name: town.name, city: town.name, parent_slug: null, kind: 'town',
      aliases: townAliases[town.name] || [], polygons: fromAreas(town.polygons),
      is_featured: featuredTowns.has(town.name), has_page: false,
      source: TOWN_SOURCE, source_url: TOWN_URL, license: TOWN_LICENSE,
      blurb: BLURB[slugify(town.name)] || `${town.name}, just outside Boston.`,
    });
  }
  if (rows.some(r => r.slug === 'boston' || r.name === 'Boston')) throw new Error('Generic Boston must not be a neighborhood');
  return {
    type: 'FeatureCollection',
    scenelink: {
      version: 1,
      note: 'SceneLink curated names assembled from official boundaries. Generic Boston is a city, not a neighborhood. Seaport is the City of Boston South Boston Waterfront.',
    },
    features: rows.map(feature),
  };
}

function writeCollection() {
  const collection = buildCollection();
  fs.mkdirSync(path.dirname(OUT), {recursive: true});
  fs.writeFileSync(OUT, JSON.stringify(collection));
  return collection;
}

function isLocalDatabase(url) {
  try {
    const u = new URL(url);
    const host = decodeURIComponent(u.hostname || '').replace(/^\[|\]$/g, '');
    const socket = u.searchParams.get('host');
    if (!host && socket && socket.startsWith('/')) return true;
    return ['localhost', '127.0.0.1', '::1'].includes(host);
  } catch { return false; }
}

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

async function seedDatabase(db) {
  const {seed} = require('../services/neighborhoods');
  return seed(db);
}

function loadVenues(args) {
  if (args['venues-file']) return JSON.parse(fs.readFileSync(args['venues-file'], 'utf8'));
  return null;
}

async function backfill(args, env = process.env) {
  const {labelDiff} = require('../services/neighborhoods');
  const dry = Boolean(args['dry-run']) || !args.apply;
  if (args.apply && args['dry-run']) throw new Error('Choose either --dry-run or --apply');
  let venues = loadVenues(args);
  let db = null;
  if (!venues) {
    if (!env.DATABASE_URL) throw new Error('backfill needs --venues-file or DATABASE_URL');
    if (!isLocalDatabase(env.DATABASE_URL) || env.RENDER || env.NODE_ENV === 'production') {
      throw new Error('backfill reads and writes only a local database; it does not touch production');
    }
    const {Pool} = require('pg');
    db = new Pool({connectionString: env.DATABASE_URL, max: 1});
    venues = (await db.query(`SELECT id, name, neighborhood, lat, lng, neighborhood_slug FROM venues WHERE lat IS NOT NULL AND lng IS NOT NULL`)).rows;
  }
  const report = labelDiff(venues);
  report.mode = dry ? 'dry_run' : 'apply';
  report.production_writes = false;
  if (!dry) {
    if (!db) throw new Error('--apply needs DATABASE_URL for a local database');
    await seedDatabase(db);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      for (const row of report.assignments) {
        if (!row.id) continue;
        await client.query(`UPDATE venues SET neighborhood = $2, neighborhood_slug = $3, updated_at = NOW() WHERE id = $1`, [row.id, row.after_name, row.slug]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally { client.release(); }
    report.applied = report.assignments.length;
  }
  if (db) await db.end();
  if (args.report) fs.writeFileSync(args.report, JSON.stringify(report, null, 2));
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'write';
  if (command === 'write') {
    const collection = writeCollection();
    console.log(JSON.stringify({wrote: path.relative(ROOT, OUT), features: collection.features.length}));
    return;
  }
  if (command === 'seed') {
    if (!process.env.DATABASE_URL) throw new Error('seed needs DATABASE_URL');
    if (!isLocalDatabase(process.env.DATABASE_URL) && process.env.NEIGHBORHOOD_SEED_APPROVED !== 'yes') {
      throw new Error('seed refuses a non-local database without NEIGHBORHOOD_SEED_APPROVED=yes');
    }
    const {Pool} = require('pg');
    const db = new Pool({connectionString: process.env.DATABASE_URL, max: 1});
    try { console.log(JSON.stringify(await seedDatabase(db))); }
    finally { await db.end(); }
    return;
  }
  if (command === 'backfill') {
    const report = await backfill(args);
    const {changes, assignments, ...summary} = report;
    summary.contested_counts = Object.fromEntries(Object.entries(report.contested).map(([k, rows]) => [k, rows.length]));
    summary.change_preview = (changes || []).slice(0, 40);
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  throw new Error('Unknown command ' + command);
}

if (require.main === module) {
  main().catch(err => { console.error('[neighborhoods]', err.message); process.exit(1); });
}

module.exports = {buildCollection, writeCollection, OUT, parseArgs, isLocalDatabase, backfill};
