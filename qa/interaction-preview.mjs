#!/usr/bin/env node
// LOCAL INTERFACE PREVIEW ONLY. Creates a new, disposable in-memory database.
// Start exclusively through the managed sites-preview daemon; never a hosted release entrypoint.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {uuid_ossp} from '@electric-sql/pglite/contrib/uuid_ossp';
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm';
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FRONTEND = path.join(ROOT, 'web/frontend');
const {disableExternalServices, fenceOutboundHttp} = require('./acceptance/guard.cjs');
const {seedFixtures, USERS, VENUES} = require('./acceptance/fixtures.cjs');
const {browserBootstrap} = require('./acceptance/browser-bootstrap.cjs');
const {CSP, escape, shell} = require('./acceptance/gate.cjs');
const FIXTURE_PASSWORD = 'SceneLink-preview-only-2026!'; // Deliberately public, disposable fixture credential.
const SOURCE = 'local-interactions-preview';
const member = USERS.find(user => user.role === 'user').id;
const buddy = 'b532045e-1a5f-4d78-950a-4daa0c801003';
const listIds = [1, 2, 3].map(n => 'b532045e-1a5f-4d78-950a-4daa0c80600' + n);
const options = {port: Number(process.env.PORT || 3000), host: '0.0.0.0', check: false};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--') continue;
  if (arg === '--strictPort') continue; // The managed daemon owns the port; listen already fails on conflicts.
  if (arg === '--check') options.check = true;
  else if (arg === '--port') options.port = Number(process.argv[++i]);
  else if (arg.startsWith('--port=')) options.port = Number(arg.slice(7));
  else if (arg === '--host') options.host = process.argv[++i];
  else if (arg.startsWith('--host=')) options.host = arg.slice(7);
  else throw new Error('Unknown local preview option: ' + arg);
}
if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535 || !['0.0.0.0', '127.0.0.1'].includes(options.host)) throw new Error('Invalid preview host or port.');
if (fs.existsSync(path.join(ROOT, '.env')) || fs.existsSync(path.join(process.cwd(), '.env'))) throw new Error('Local preview refuses .env files.');
if (!options.check && process.env.SITES_MANAGED_LINUX_CONTAINER !== '1') throw new Error('Run this preview through the managed sites-preview environment.');

// The caller cannot select a database. Its inherited URL is overwritten below
// with a loopback socket owned by this freshly created in-memory PGlite instance.
const db = await PGlite.create({extensions: {uuid_ossp, pg_trgm, pgcrypto}});
const socket = new PGLiteSocketServer({db, host: '127.0.0.1', port: 0, maxConnections: 5});
let pool, server, closed = false;
async function close() {
  if (closed) return; closed = true;
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (pool) await pool.end();
  await socket.stop(); await db.close();
}

async function seedPreview() {
  await pool.query(`CREATE TABLE public.scenelink_acceptance_environment(
    singleton boolean PRIMARY KEY CHECK(singleton), environment_id text NOT NULL,
    target_binding text NOT NULL, fixtures_seeded boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(), source_commit text);
    INSERT INTO public.scenelink_acceptance_environment(singleton,environment_id,target_binding,source_commit)
    VALUES(true,'local-interactions-preview','disposable-in-memory-only','local-interactions-preview')`);
  await seedFixtures(pool, FIXTURE_PASSWORD, SOURCE);
  await pool.query(fs.readFileSync(path.join(ROOT, 'migrations/017_venue_fact_reviews.sql'), 'utf8'));
  await pool.query(`INSERT INTO users(id,email,username,display_name,password_hash,role,email_verified_at,verified_email)
    SELECT $1,'qa.friend@example.invalid','qa_friend','QA Friend',password_hash,'user',NOW(),'qa.friend@example.invalid'
    FROM users WHERE id=$2`, [buddy, member]);
  await pool.query(`INSERT INTO friendships(user_a_id,user_b_id,requester_id,status) VALUES($1,$2,$1,'accepted')`, [member, buddy]);
  const additions = [
    ['QA Lantern Jazz', 'music', null, 'Cambridge', 'chill', ['live music', 'wheelchair accessible'], 2],
    ['QA Skyline Lounge', 'rooftop_bar', null, 'Back Bay', 'upscale', ['outdoor seating', 'rooftop'], 3],
    ['QA Garden Brunch', 'restaurant', 'American', 'South End', 'casual', ['outdoor seating', 'brunch'], 2],
    ['QA Ember Club', 'nightclub', null, 'Downtown', 'energetic', ['dancing', 'DJ'], 3],
    ['QA Sakura Table', 'restaurant', 'Japanese', 'Cambridge', 'romantic', ['vegetarian options'], 3],
    ['QA Union Taproom', 'brewery', null, 'South Boston', 'lively', ['outdoor seating', 'craft beer'], 2]
  ];
  const ids = VENUES.slice(0, 3).map(venue => venue.id);
  for (let i = 0; i < additions.length; i++) {
    const [name, type, cuisine, neighborhood, vibe, features, price] = additions[i], id = 'b532045e-1a5f-4d78-950a-4daa0c80210' + (i + 1);
    ids.push(id);
    await pool.query(`INSERT INTO venues(id,name,slug,type,category,cuisine,neighborhood,city,state,address,description,is_active,source,lat,lng,vibe,features,price_level,rating,review_count,is_open_now)
      VALUES($1,$2,$3,$4,$4,$5,$6,'Boston','MA',$7,'Fictional venue for the local interface preview. Not a real business.',true,'acceptance_fixture',$8,$9,$10,$11::jsonb,$12,NULL,NULL,NULL)`,
      [id, name, name.toLowerCase().replaceAll(' ', '-'), type, cuisine, neighborhood, (i + 10) + ' Fictional Preview Way', 42.345 + i * 0.004, -71.065 - i * 0.004, vibe, JSON.stringify(features), price]);
  }
  for (let i = 0; i < VENUES.length - 1; i++) {
    await pool.query(`UPDATE venues SET address=$2,vibe=$3,features=$4::jsonb,price_level=$5 WHERE id=$1`,
      [VENUES[i].id, (i + 1) + ' Fictional Preview Way', ['romantic', 'lively', 'chill'][i], JSON.stringify([['outdoor seating', 'vegetarian options'], ['live music'], ['wheelchair accessible']][i]), i === 0 ? 3 : 2]);
  }
  // Provenance below is expressly synthetic. It only exercises price UI on
  // disposable QA rows; it is never source review of a real venue.
  await pool.query(`UPDATE venues SET field_provenance=jsonb_build_object('price_level',jsonb_build_object(
    'status','reviewed','value',price_level,'source_url','https://example.com/scenelink-fictional-preview',
    'observed_at',to_char(CURRENT_DATE,'YYYY-MM-DD'))) WHERE is_active`);
  const events = [
    ['QA Jazz After Dark', 'Live Music', ids[3], 0, '19:30:00', 'A fictional jazz set for testing the event calendar.'],
    ['QA Comedy at Nightcap', 'Comedy', ids[1], 1, '20:00:00', 'Fictional comedy programming for interface acceptance.'],
    ['QA Kitchen Stories', 'Food & Drink', ids[0], 2, '18:00:00', 'A fictional tasting evening; no tickets are sold.'],
    ['QA Skyline Sessions', 'Nightlife', ids[4], 4, '21:00:00', 'A fictional rooftop gathering for calendar filtering.'],
    ['QA Sunday Brunch', 'Brunch', ids[5], 6, '11:30:00', 'A fictional brunch event for the local preview.'],
    ['QA Late Dance Session', 'Nightlife', ids[6], 10, '22:00:00', 'Fictional late-night programming.'],
    ['QA Neighborhood Art', 'Arts & Culture', ids[2], 15, '18:30:00', 'A fictional neighborhood event for future-date browsing.'],
    ['QA Winter Jazz', 'Live Music', ids[3], 35, '19:00:00', 'A fictional event in the following month.']
  ];
  for (let i = 0; i < events.length; i++) {
    const [title, category, venue, days, time, description] = events[i], id = 'b532045e-1a5f-4d78-950a-4daa0c80500' + (i + 1);
    await pool.query(`INSERT INTO events(id,title,description,category,venue_id,date,start_time,price,source,source_url,source_review_status,source_reviewed_at,is_active)
      VALUES($1,$2,$3,$4,$5,((CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date+$6::int),$7,'Preview only — no purchase','organizer',$8,'reviewed',NOW(),true)`,
      [id, title, description, category, venue, days, time, 'https://example.com/scenelink-fictional-events/' + (i + 1)]);
  }
  await pool.query(`INSERT INTO lists(id,user_id,name,description,is_public) VALUES
    ($1,$4,'Date Night','Fictional preview collection: dinner and a quieter next stop.',false),
    ($2,$4,'Group Night Out','Fictional shared collection for trying collaboration controls.',false),
    ($3,$5,'QA Friend’s Weekend','Fictional collection shared with the preview member.',false)`, [...listIds, member, buddy]);
  await pool.query('INSERT INTO list_id_reservations(id) SELECT id FROM lists ON CONFLICT DO NOTHING');
  for (const [index, venueIds] of [[0, [ids[0], ids[7]]], [1, [ids[1], ids[3], ids[6]]], [2, [ids[4], ids[8]]]]) {
    for (const venue of venueIds) await pool.query('INSERT INTO list_venues(list_id,venue_id) VALUES($1,$2)', [listIds[index], venue]);
  }
  await pool.query(`INSERT INTO list_members(list_id,user_id,status,invited_by,responded_at) VALUES($1,$2,'accepted',$3,NOW()),($4,$3,'accepted',$2,NOW())`, [listIds[1], buddy, member, listIds[2]]);
  for (const venue of [ids[0], ids[1], ids[3]]) await pool.query('INSERT INTO favorites(user_id,venue_id) VALUES($1,$2)', [member, venue]);
  await pool.query(`INSERT INTO event_rsvps(event_id,user_id,status,audience) VALUES('b532045e-1a5f-4d78-950a-4daa0c805002',$1,'interested','private')`, [member]);
}
function previewBootstrap() {
  const install = () => {
    const style = document.createElement('style');
    style.textContent = '#slPreviewBanner{position:fixed;bottom:0;left:0;right:0;z-index:2147483646;background:#f1d376;color:#17150f;min-height:32px;padding:5px 12px;box-sizing:border-box;text-align:center;font:600 13px/1.6 system-ui}#slPreviewBanner a{color:inherit;text-decoration:underline}body{padding-bottom:38px!important}#slBottomTabs{bottom:32px!important}';
    document.head.appendChild(style);
    const banner = document.createElement('aside'); banner.id = 'slPreviewBanner'; banner.setAttribute('aria-label', 'Test preview notice');
    banner.innerHTML = 'TEST PREVIEW · Fictional venues and accounts · Providers and mail disabled · <a href="/__preview/">Fixture login / details</a>';
    document.body.appendChild(banner);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, {once: true}); else install();
  if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then(rows => rows.forEach(row => row.unregister())).catch(() => {});
  if ('caches' in window) caches.keys().then(keys => Promise.all(keys.map(key => caches.delete(key)))).catch(() => {});
  document.addEventListener('click', event => {
    const anchor = event.target.closest('a[href]'); if (!anchor) return;
    let url; try { url = new URL(anchor.href, location.href); } catch { return; }
    if (url.origin !== location.origin) {
      event.preventDefault(); event.stopImmediatePropagation();
      const banner = document.getElementById('slPreviewBanner'); if (banner) banner.textContent = 'TEST PREVIEW · External destinations are disabled. No booking or provider request was made.';
    }
  }, true);
}

try {
  await socket.start();
  const address = socket.getServerConn();
  Object.assign(process.env, {NODE_ENV: 'test', SCENELINK_TEST_ENGINE: 'pglite', DATABASE_URL: 'postgresql://postgres@' + address + '/scenelink_interaction_preview',
    JWT_SECRET: randomBytes(48).toString('hex'), ACCEPTANCE_MODE: 'isolated-synthetic', MEDIA_UPLOADS_ENABLED: 'false', MEDIA_CLEANUP_ENABLED: 'false',
    APPLE_TOKEN_LIFECYCLE_ENABLED: 'false', APPLE_REVOCATION_WORKER_ENABLED: 'false', GOOGLE_PLACE_RATINGS_ENABLED: 'false'});
  disableExternalServices(process.env, {origin: 'http://127.0.0.1:' + options.port});
  fenceOutboundHttp();
  pool = require('../src/config/database');
  const api = require('../src/server');
  await api.locals.initializeDatabase();
  await seedPreview();
  const summary = (await pool.query(`SELECT (SELECT count(*)::int FROM venues WHERE is_active) AS venues,
    (SELECT count(*)::int FROM events) AS events,(SELECT count(*)::int FROM lists) AS lists,
    (SELECT count(*)::int FROM users) AS users`)).rows[0];
  if (summary.venues !== 9 || summary.events !== 8 || summary.lists !== 3 || summary.users !== 3) throw new Error('Preview fixture verification failed.');
  if (options.check) {
    const bcrypt = require('bcryptjs'), row = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [member])).rows[0];
    if (!await bcrypt.compare(FIXTURE_PASSWORD, row.password_hash)) throw new Error('Preview password verification failed.');
    console.log('[interaction-preview] Offline initialization checked: ' + JSON.stringify({...summary, database: 'disposable-in-memory', providers: 'disabled', mail: 'disabled', httpListenerStarted: false}));
    await close();
  } else {
    const express = require('express'), app = express();
    app.disable('x-powered-by'); app.set('trust proxy', 1);
    app.use((req, res, next) => {
      res.set({'Content-Security-Policy': CSP, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow, noarchive', 'X-SceneLink-Preview': 'fictional-disposable-only'});
      const origin = req.get('origin');
      if (origin) {
        let host; try { host = new URL(origin).host; } catch { return res.status(403).end(); }
        const allowed = [req.get('host'), req.get('x-forwarded-host')].filter(Boolean);
        if (!allowed.includes(host) || req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({error: 'Same-origin local preview only'});
        // The daemon's public hostname is assigned after startup. This wrapper
        // checks that origin against the incoming host before the real API's
        // production CORS allowlist sees the isolated proxy request.
        delete req.headers.origin;
      }
      next();
    });
    app.get('/__preview/', (req, res) => res.type('html').send(shell('TEST PREVIEW — SceneLink',
      '<p class="note">Every account, venue, event, collection and relationship here is fictional. This disposable local database resets when the preview stops. Provider calls, Google ratings, OAuth, mail, uploads, imports and service-worker caching are disabled. This does not establish hosted or physical-device acceptance.</p>' +
      '<p>Use the normal SceneLink login dialog with <code>qa.member@example.invalid</code> and the deliberately public fixture password <code>' + escape(FIXTURE_PASSWORD) + '</code>.</p>' +
      '<p>The second fictional collaborator is <code>qa.friend@example.invalid</code> with the same fixture password. These credentials exist only in this disposable preview.</p>' +
      '<p><a href="/explore?view=list">Explore</a> · <a href="/events">Events</a> · <a href="/nightlife?view=list">Nightlife</a> · <a href="/tonight">Tonight’s Picks</a> · <a href="/my-lists">My Lists</a></p>')));
    app.get('/__preview/status', (req, res) => res.json({mode: SOURCE, ...summary, database: 'disposable-in-memory', providers: 'disabled', mail: 'disabled'}));
    app.get('/env.js', (req, res) => res.type('application/javascript').send('(' + browserBootstrap.toString() + ')(window.location.origin,' + JSON.stringify(SOURCE) + ');(' + previewBootstrap.toString() + ')();'));
    app.get('/sw.js', (req, res) => res.type('application/javascript').send("self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',event=>event.waitUntil(self.registration.unregister()));"));
    app.use('/api', (req, res, next) => {
      if (/\/(?:forgot-password|verification\/request)$/.test(req.path) || /^\/(?:auth\/(?:google|apple)|photo(?:\/|$)|media\/(?:upload|sign)|admin\/(?:reseed|seed-demo|.*import|.*source-review))/.test(req.path)) return res.status(503).json({error: 'This capability is disabled in the local test preview', code: 'PREVIEW_CAPABILITY_DISABLED'});
      next();
    });
    app.use((req, res, next) => req.path === '/api' || req.path.startsWith('/api/') ? api(req, res, next) : next());
    app.use((req, res, next) => {
      let decoded; try { decoded = decodeURIComponent(req.path); } catch { return res.status(400).end(); }
      if (/(?:^|\/)(?:\.[^/]+|_redirects|_headers|netlify\.toml|render\.ya?ml)(?:\/|$)/i.test(decoded)) return res.status(404).end();
      next();
    });
    app.use(express.static(FRONTEND, {extensions: ['html'], index: 'index.html', dotfiles: 'deny', etag: false, lastModified: false, maxAge: 0}));
    app.use((req, res) => res.status(404).type('html').send(shell('Preview page unavailable', '<a href="/__preview/">Preview guide</a>')));
    server = await new Promise((resolve, reject) => { const listener = app.listen(options.port, options.host, () => resolve(listener)); listener.once('error', reject); });
    console.log('[interaction-preview] Ready: ' + JSON.stringify({...summary, port: options.port, database: 'disposable-in-memory', providers: 'disabled', mail: 'disabled'}));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => close().then(() => process.exit(0)));
  }
} catch (error) {
  console.error('[interaction-preview] Startup failed; no production target was used. ' + (typeof error?.message === 'string' ? error.message.slice(0, 500) : 'Unknown error'));
  await close(); process.exitCode = 1;
}
