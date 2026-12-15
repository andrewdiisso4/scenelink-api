// Credited photos and the reversible hide flag on the public /api/venues endpoints,
// served by src/launch/discovery.js. Real HTTP on embedded PostgreSQL (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {uuid_ossp} from '@electric-sql/pglite/contrib/uuid_ossp';
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm';
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const req = createRequire(path.join(root, 'package.json'));

test('public venue list, search and detail carry photo_credit; hidden venues answer 404 on detail', async () => {
  const db = await PGlite.create({extensions: {uuid_ossp, pg_trgm, pgcrypto}});
  const socket = new PGLiteSocketServer({db, host: '127.0.0.1', port: 0, maxConnections: 20});
  let server;
  const previous = {DATABASE_URL: process.env.DATABASE_URL, NODE_ENV: process.env.NODE_ENV, MAPILLARY_CLIENT_TOKEN: process.env.MAPILLARY_CLIENT_TOKEN};
  try {
    await socket.start();
    process.chdir(root);
    process.env.NODE_ENV = 'test';
    process.env.ALLOW_DEMO_SEED = 'false';
    process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
    process.env.MAPILLARY_CLIENT_TOKEN = 'test-token';
    process.env.DATABASE_URL = 'postgresql://postgres@' + socket.getServerConn() + '/scenelink_test_photo_api';
    const pool = req('./src/config/database');
    const app = req('./src/server');
    await app.locals.initializeDatabase();
    for (const file of ['044_venue_photo_credit_hide.sql', '045_free_venue_photos_20261215.sql', '046_hide_unverifiable_venues_20261215.sql']) {
      await pool.query(fs.readFileSync(path.join(root, 'migrations', file), 'utf8'));
    }
    const ids = {web: crypto.randomUUID(), street: crypto.randomUUID(), hidden: crypto.randomUUID(), plain: crypto.randomUUID()};
    const insert = (id, name, slug) => pool.query(
      "INSERT INTO venues(id,name,slug,type,neighborhood,city,is_active,lat,lng,website) VALUES($1,$2,$3,'restaurant','South Boston','Boston',true,42.34,-71.04,'https://example-venue.com/')",
      [id, name, slug]);
    await insert(ids.web, 'Creditqa Website Bistro', 'creditqa-website-bistro');
    await insert(ids.street, 'Creditqa Street Cafe', 'creditqa-street-cafe');
    await insert(ids.hidden, 'Creditqa Hidden Diner', 'creditqa-hidden-diner');
    await insert(ids.plain, 'Creditqa Plain Grill', 'creditqa-plain-grill');
    await pool.query("UPDATE venues SET photo_source='venue_website', has_real_photo=true, photo_credit=$2::jsonb WHERE id=$1",
      [ids.web, JSON.stringify({kind: 'venue_website', url: 'https://example-venue.com/hero.jpg', source_url: 'https://example-venue.com/', observed_at: '2026-12-15'})]);
    await pool.query("UPDATE venues SET photo_source='mapillary', photo_credit=$2::jsonb WHERE id=$1",
      [ids.street, JSON.stringify({kind: 'mapillary', image_id: '1234567890123', source_url: 'https://www.mapillary.com/app/?pKey=1234567890123', author: 'mapper1', license: 'CC BY-SA 4.0'})]);
    await pool.query('UPDATE venues SET hidden_at=now(), hidden_reason=$2::jsonb WHERE id=$1', [ids.hidden, '{"rule":"test"}']);

    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const get = async route => { const r = await fetch(base + route); return {status: r.status, body: await r.json().catch(() => null)}; };

    const list = await get('/api/venues?search=Creditqa&limit=20');
    assert.equal(list.status, 200);
    const bySlug = Object.fromEntries(list.body.venues.map(v => [v.slug, v]));
    assert.equal(bySlug['creditqa-hidden-diner'], undefined, 'hidden venue stays out of the list');
    const web = bySlug['creditqa-website-bistro'];
    assert.equal(web.photo_credit.kind, 'venue_website');
    assert.equal(web.photo_credit.url, 'https://example-venue.com/hero.jpg');
    assert.equal(web.photo_credit.credit_text, 'Photo via venue website');
    assert.equal(web.photo_credit.report_url, '/contact.html?subject=photo&venue=creditqa-website-bistro');
    assert.equal(web.photo_source, 'venue_website');
    const street = bySlug['creditqa-street-cafe'];
    assert.equal(street.photo_credit.url, '/api/street-photo/1234567890123');
    assert.equal(street.photo_credit.credit_text, 'Street view © Mapillary contributors, CC BY-SA 4.0');
    assert.equal(street.has_real_photo, false, 'street view is not counted as a photo of the venue');
    assert.equal(bySlug['creditqa-plain-grill'].photo_credit, null);

    const detailList = await get('/api/venues?search=Creditqa&limit=20&view=detail');
    assert.equal(detailList.body.venues.find(v => v.slug === 'creditqa-website-bistro').photo_credit.kind, 'venue_website');

    const universal = await get('/api/search/universal?q=Creditqa');
    assert.equal(universal.status, 200);
    assert.equal(universal.body.venues.find(v => v.slug === 'creditqa-street-cafe').photo_credit.kind, 'mapillary');
    assert.equal(universal.body.venues.some(v => v.slug === 'creditqa-hidden-diner'), false);

    for (const route of ['/api/venues/creditqa-website-bistro', '/api/venues/slug/creditqa-website-bistro', '/api/venues/' + ids.web]) {
      const d = await get(route);
      assert.equal(d.status, 200, route);
      assert.equal(d.body.photo_credit.credit_text, 'Photo via venue website', route);
    }
    for (const route of ['/api/venues/creditqa-hidden-diner', '/api/venues/slug/creditqa-hidden-diner', '/api/venues/' + ids.hidden]) {
      assert.equal((await get(route)).status, 404, route);
    }
    assert.equal((await get('/api/venues/creditqa-plain-grill')).status, 200);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await socket.stop();
    await db.close();
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
