'use strict';
// Local-only harness: embedded PostgreSQL (PGlite) with the real schema and startup
// migrations, the real API, QA fixtures, and a scripted Responses API mock.
// It refuses to run against anything but its own fresh in-process database.
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { scriptedModel, sseFrames } = require('./concierge-mock-model.cjs');
const { fixtures } = require('./concierge-fixture-tools.cjs');

const root = path.resolve(__dirname, '..', '..');

function bostonDate(offset) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + offset * 86400000));
}

async function startMockOpenAI() {
  const mock = { mode: 'ok', delayMs: 0, requests: [], keys: new Set() };
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; });
    req.on('end', async () => {
      mock.keys.add(req.headers.authorization || '');
      let parsed = {}; try { parsed = JSON.parse(body); } catch (_) {}
      mock.requests.push(parsed);
      if (mock.mode === 'hang') return;
      if (mock.mode === 'slow-turn') {
        const hasToolOutput = Array.isArray(parsed.input) && parsed.input.some(item => item && item.type === 'function_call_output');
        await new Promise(r => setTimeout(r, hasToolOutput ? 1500 : 2500));
      }
      if (mock.mode === 'fail') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'mock outage' } })); }
      if (mock.mode === 'unknown-model' && parsed.model !== 'gpt-6.1-terra') { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 'model_not_found' } })); }
      const response = scriptedModel(parsed);
      if (!parsed.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(response)); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const frame of sseFrames(response)) {
        if (res.destroyed) return;
        res.write(frame);
        if (mock.delayMs && /output_text\.delta/.test(frame)) await new Promise(r => setTimeout(r, mock.delayMs));
      }
      res.end();
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  mock.url = 'http://127.0.0.1:' + server.address().port + '/v1';
  mock.close = () => new Promise(r => server.close(r));
  return mock;
}

async function seed(pool) {
  for (const v of fixtures.venues) {
    const slug = String(v.neighborhood || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    await pool.query(`INSERT INTO venues (id, slug, name, type, category, cuisine, neighborhood, neighborhood_slug, city, address, lat, lng, price_level, tags, short_desc, hours_json, hours_display, image_url, is_active, source, field_provenance)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16::jsonb,$17,$18,true,'qa_fixture',$19::jsonb)`,
      [v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.neighborhood, slug, v.city, v.address, v.lat, v.lng, v.price_level, JSON.stringify(v.tags), v.short_desc,
        v.hours_json ? JSON.stringify(v.hours_json) : null, v.hours_display, v.image_url, JSON.stringify(v.field_provenance || {})]);
  }
  const byName = new Map(fixtures.venues.map(v => [v.name, v]));
  for (const e of fixtures.events) {
    const v = byName.get(e.venue);
    const slots = e.slots || [e.start_time];
    for (let i = 0; i < slots.length; i++) {
      const id = i === 0 ? e.id : crypto.randomUUID();
      await pool.query(`INSERT INTO events (id, title, category, venue_id, venue_name, date, start_time, is_active, source, source_review_status, source_reviewed_at, source_url, event_url, external_id, attraction_key, event_class)
        VALUES ($1,$2,$3,$4,$5,$6::date,$7,true,'ticketmaster','reviewed',NOW(),$8,$9,$10,$11,$12)`,
        [id, e.title, e.category, v.id, v.name, bostonDate(e.day_offset), slots[i], 'https://example.org/qa-source/' + e.id.slice(0, 8), 'https://example.org/qa-tickets/' + e.id.slice(0, 8) + '/' + i,
          'qa-' + id.slice(0, 8), e.attraction || null, e.attraction ? 'timed entry' : null]);
    }
  }
}

async function signup(base, name) {
  const r = await fetch(base + '/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: name + '@example.invalid', username: name + '_qa', display_name: name + ' QA', password: 'Local concierge password 123' }) });
  const j = await r.json();
  if (!r.ok) throw new Error('signup failed ' + r.status);
  return { id: j.user.id, token: j.token };
}

async function startHarness() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const { uuid_ossp } = await import('@electric-sql/pglite/contrib/uuid_ossp');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const { pgcrypto } = await import('@electric-sql/pglite/contrib/pgcrypto');
  const db = await PGlite.create({ extensions: { uuid_ossp, pg_trgm, pgcrypto } });
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 20 });
  await socket.start();
  const mock = await startMockOpenAI();
  process.chdir(root);
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'postgresql://postgres@' + socket.getServerConn() + '/postgres?sslmode=disable', JWT_SECRET: crypto.randomBytes(48).toString('hex'),
    ALLOW_DEMO_SEED: 'false', FORCE_RESEED: 'false', EMAIL_PROVIDER: 'disabled',
    CONCIERGE_LLM_ENABLED: 'true', OPENAI_API_KEY: 'test-only-not-a-key', OPENAI_BASE_URL: mock.url
  });
  for (const name of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'CLOUDINARY_URL', 'SENTRY_DSN', 'CONCIERGE_AI_PILOT_ENABLED', 'CONCIERGE_AI_PILOT_USER_IDS', 'ADMIN_SECRET', 'TICKETMASTER_API_KEY', 'SCENELINK_API_CONSUMER_KEY', 'CONCIERGE_MODEL', 'CONCIERGE_FAST_MODEL', 'CONCIERGE_FALLBACK_MODEL']) delete process.env[name];
  const pool = require(path.join(root, 'src/config/database'));
  const existing = await pool.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'");
  if (existing.rows[0].n !== 0) throw new Error('REFUSED: harness database must be empty');
  const app = require(path.join(root, 'src/server'));
  app.set('trust proxy', 1);
  await app.locals.initializeDatabase();
  // Reviewed-fact provenance (017) lets fixture prices count as checked prices.
  await pool.query(require('node:fs').readFileSync(path.join(root, 'migrations/017_venue_fact_reviews.sql'), 'utf8'));
  await seed(pool);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const users = {};
  for (const n of ['avery', 'blake', 'casey', 'drew']) users[n] = await signup(base, n);
  const byName = new Map(fixtures.venues.map(v => [v.name, v]));
  // Three public rankings make a community score; one private ranking must never count.
  const trattoria = byName.get('QA Trattoria Nord').id;
  for (const [u, score, aud] of [['avery', 9.2, 'public'], ['blake', 8.6, 'public'], ['casey', 8.9, 'public'], ['drew', 1.0, 'private']]) {
    await pool.query(`INSERT INTO venue_rankings (user_id, venue_id, tier, position, score, audience) VALUES ($1,$2,'loved',0,$3,$4)`, [users[u].id, trattoria, score, aud]);
  }
  await pool.query(`INSERT INTO venue_rankings (user_id, venue_id, tier, position, score, audience) VALUES ($1,$2,'loved',1,8.0,'public'),($1,$3,'loved',2,7.5,'private')`, [users.avery.id, byName.get('QA Newbury Sushi').id, byName.get('QA Downtown Steakhouse').id]);
  const list = await pool.query(`INSERT INTO lists (user_id, name) VALUES ($1,'Date night') RETURNING id`, [users.avery.id]);
  for (const n of ['QA Back Bay Bistro', 'QA Wine Cellar']) await pool.query('INSERT INTO list_venues (list_id, venue_id) VALUES ($1,$2)', [list.rows[0].id, byName.get(n).id]);
  async function close() { await new Promise(r => server.close(r)); await mock.close(); try { await pool.end(); } catch (_) {} await socket.stop(); await db.close(); }
  return { base, origin: base.replace(/\/api$/, ''), pool, users, mock, byName, fixtures, close };
}

// Parse an SSE response body into [{event, data}].
async function readSSE(res, onEvent) {
  const events = []; let buffer = '';
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
      let event = 'message', data = '';
      for (const line of raw.split('\n')) { if (line.startsWith('event:')) event = line.slice(6).trim(); else if (line.startsWith('data:')) data += line.slice(5).trim(); }
      if (!data) continue;
      const item = { event, data: JSON.parse(data) };
      events.push(item);
      if (onEvent && onEvent(item) === false) return events;
    }
  }
  return events;
}

module.exports = { startHarness, readSSE };
