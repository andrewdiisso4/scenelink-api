require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const pool = require('./config/database');
const fs = require('fs');
const path = require('path');

// Initialize Sentry BEFORE the Express app and BEFORE any routes.
// Reads SENTRY_DSN, SENTRY_ENV, SENTRY_TRACES_SAMPLE_RATE from env.
// Fails safe — if DSN is missing or SDK unavailable, this is a no-op.
const sentry = require('./sentry');
sentry.init();

const app = express();
const PORT = process.env.PORT || 3001;

// Sentry request + tracing handlers MUST be the first middleware so they
// wrap every downstream handler.
sentry.attachRequestHandlers(app);

// Trust one proxy hop. Render terminates TLS and appends the connecting address
// to X-Forwarded-For. When that hop is Netlify, auth limiters read the visitor
// from X-Nf-Client-Connection-Ip instead of the shared edge address.
app.set('trust proxy', 1);

// ==================== MIDDLEWARE ====================

// CORS — allow frontend origins
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:8080,http://localhost:3000,https://scenelink.app,https://www.scenelink.app')
  .split(',')
  .map(s => s.trim());

app.use((req, res, next) => {
  if (!req.path.startsWith('/api/v1/public')) return next();
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key');
  res.setHeader('Access-Control-Expose-Headers', 'RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
const siteCors = cors({
  origin: function (origin, callback) {
    // Allow server-to-server / curl / mobile apps (no Origin header)
    if (!origin) return callback(null, true);
    // Approved list: env-configured origins + Netlify preview subdomains
    if (allowedOrigins.some(o => origin === o) || /^https:\/\/[a-z0-9-]+--scenelink\.netlify\.app$/i.test(origin)) {
      return callback(null, true);
    }
    console.warn('[cors] blocked origin:', origin);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Admin-Secret', 'X-Api-Key'],
});
app.use((req, res, next) => {
  if (req.path.startsWith('/api/v1/public')) return next();
  return siteCors(req, res, next);
});

// Helmet — sets HSTS, X-Content-Type-Options, X-Frame-Options, Referrer-Policy, etc.
// CSP is disabled here because we serve only JSON (no HTML); the frontend CSP
// is enforced by Netlify. Permissions-Policy is set explicitly below.
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
    hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));
app.use((req, res, next) => {
    // Explicit Permissions-Policy + tighter defaults
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), interest-cohort=()');
    next();
});
app.use(compression());
// Never log credential-bearing query strings or message bodies.
app.use(morgan((tokens, req, res) => [tokens.method(req,res), req.path, tokens.status(req,res), tokens['response-time'](req,res), 'ms'].join(' ')));
app.post('/api/business/stripe-webhook', express.raw({type: 'application/json', limit: '1mb'}), (req, res) => {
  require('./services/promotion-billing').webhook(req, res, pool);
});
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// ==================== HEALTH CHECK ====================
app.get('/api/health', async (req, res) => {
  try {
    const dbResult = await pool.query('SELECT NOW() as time, (SELECT COUNT(*) FROM venues) as venue_count');
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: 'connected',
      db_time: dbResult.rows[0].time,
      venue_count: parseInt(dbResult.rows[0].venue_count),
      environment: process.env.NODE_ENV || 'development',
    });
  } catch (err) {
    res.status(500).json({ status: 'error', database: 'disconnected', error: 'Database unavailable' });
  }
});

// ==================== API ROUTES ====================
app.use('/api/events/track', require('./routes/events-track')); // First-party product analytics (before the launch router's /events guard)
app.use('/api', require('./launch/router')); // Canonical permission-checked launch routes
// All legacy auth endpoints are implemented by launch/router. Do not mount
// older reset/logout implementations alongside the canonical handlers.
app.use('/api/auth', require('./routes/oauth')); // Google + Apple OAuth
app.use('/api/admin', require('./middleware/auth').adminGate, require('./launch/shared').noStore); // Admins, plus moderators on moderation routes only
app.use('/api/admin', require('./routes/admin')); // Admin dashboard API
app.use('/api/admin', require('./routes/admin-upgrade')); // Analytics, users, titles, notes, moderation, claims, venue editor, CSV import
app.use('/api/admin', require('./routes/demo'));  // Demo/reviewer account seed (admin-gated)
app.use('/api/venues', require('./routes/venues'));
app.use(require('./routes/venue-pages'));
app.use(require('./routes/event-pages'));
app.use(require('./routes/list-pages'));
// Legacy query-token SSE is intentionally not mounted; canonical /events/stream rejects it.
app.use('/api/events', require('./routes/events'));
app.use('/api/activity', require('./routes/activity'));
app.use('/api/favorites', require('./routes/favorites'));
app.use('/api/lists', require('./routes/lists'));
app.use('/api/share', require('./routes/share'));
app.use('/api/plans', require('./routes/plans'));
app.use('/api/reviews', require('./routes/reviews'));
app.use('/api/checkins', require('./routes/checkins'));
app.use('/api/loyalty', require('./routes/loyalty'));
app.use('/api/business', require('./routes/promotion-billing'));
app.use('/api/business', require('./routes/business-team'));
app.use('/api/business', require('./routes/business'));
app.use('/api/developer', require('./routes/developer-keys'));
app.use('/api/v1/public', require('./routes/public-api'));
app.use('/api/analytics', require('./routes/analytics'));
// Concierge v2 (POST /chat streaming, GET /usage admin) mounts first; the directory routes follow.
const conciergeRouter = require('./routes/concierge');
app.use('/api/concierge', require('./routes/concierge-chat').createChatRouter(conciergeRouter.pageContext));
app.use('/api/concierge', conciergeRouter);
app.use('/api/contact', require('./routes/contact'));
app.use('/api/newsletter', require('./routes/newsletter')); // Newsletter subscriptions
app.use('/api/support', require('./routes/support')); // Dedicated contact support AI (separate from /api/concierge)
app.use('/api/photo', require('./routes/photo_proxy'));
app.use('/api/street-photo', require('./routes/street_photo')); // Mapillary street-view thumbnails resolved from stored image ids // Google Places photo proxy (keeps API key server-side)
app.use('/api/map', require('./routes/map')); // Interactive map: all plottable venues + grouped upcoming events
app.use('/api/neighborhoods', require('./routes/neighborhoods'));
app.use('/api/search', require('./routes/search')); // Universal header search across venues, neighborhoods, users
app.use('/api/ai-search', require('./routes/ai-search')); // Shared natural-language search

// Phase 3: Social + messaging (route files present but previously not mounted).
// Tables already exist in prod: conversations, conversation_participants, messages,
// friendships, notifications, posts, post_likes, post_comments.
app.use('/api/conversations', require('./routes/messages'));   // DM conversations
app.use('/api/friends',       require('./routes/friends'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/posts',         require('./routes/posts'));
app.use('/api/reports',       require('./routes/reports'));    // Content moderation reports
app.use('/api/push',          require('./routes/push'));       // Push token registration
app.use('/api/social',        require('./routes/social'));     // Social summary/badges
app.use('/api/media',         require('./routes/media'));      // Phase 9A media upload (capability-gated)

// Admin: force reseed (requires secret header)
app.post('/api/admin/reseed', async (req, res) => {
  const secret = req.headers['x-admin-secret'];
  if (!process.env.ADMIN_SECRET || secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'forbidden' });
  }
  try {
    const { seedDatabase } = require('./seeds/seed');
    await seedDatabase(pool);
    const vc = await pool.query('SELECT COUNT(*) FROM venues');
    const ec = await pool.query('SELECT COUNT(*) FROM events');
    res.json({ ok: true, venue_count: parseInt(vc.rows[0].count), event_count: parseInt(ec.rows[0].count) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Catch-all for /api/users (profile endpoint alias)
app.get('/api/users/me', require('./middleware/auth').requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, email, display_name, username, avatar_url, bio, neighborhood, city, role, created_at FROM users WHERE id = $1',
      [req.user.id]
    );
    res.json({ user: result.rows[0] || null });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// /api/users/search + /api/users/:identifier — mounted AFTER the inline /api/users/me
// so the inline handler still wins for that specific path.
app.use('/api/users', require('./routes/users'));


// ==================== DATABASE MIGRATIONS ====================
async function runSqlMigrations() {
  const candidates = [
    path.join(__dirname, '..', 'migrations'),
    path.join(__dirname, 'migrations'),
  ];
  const seen = new Set();
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir)
      .filter(f => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      const key = path.join(dir, file);
      if (seen.has(key)) continue;
      seen.add(key);
      const sql = fs.readFileSync(key, 'utf8');
      if (!sql.trim()) continue;
      await pool.query(sql);
      console.log(`✅ Migration applied: ${file}`);
    }
  }
}


async function applySqlMigrations() {
  const dirs = [
    path.join(__dirname, '..', 'migrations'),
    path.join(__dirname, 'migrations')
  ];
  const files = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (file.endsWith('.sql')) files.push(path.join(dir, file));
    }
  }
  files.sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
  const runAll = process.env.RUN_ALL_SQL_MIGRATIONS === 'true';
  const legacy = /^(002_|003_|004_|005_|006_|007_|008_|009_|010_|011_|012_|013_|014_|016_|018_|019_|020_|021_|025_|026_|027_|029_|030_|031_|032_|033_|034_|035_|036_|037_|038_).*\.sql$/i;
  const selected = runAll ? files : files.filter((file) => {
    const base = path.basename(file);
    if (legacy.test(base)) return true;
    const number = /^(\d{3})_.*\.sql$/i.exec(base);
    return Boolean(number && Number(number[1]) >= 39);
  });
  for (const file of selected) {
    try {
      const sql = fs.readFileSync(file, 'utf8');
      if (!sql.trim()) continue;
      if (/\bCONCURRENTLY\b/i.test(sql)) {
        const statements = sql.replace(/--[^\n]*/g, '').split(';').map((part) => part.trim()).filter(Boolean);
        for (const statement of statements) await pool.query(statement);
      } else {
        await pool.query(sql);
      }
      console.log(`✅ Migration applied/verified: ${path.relative(path.join(__dirname, '..'), file)}`);
    } catch (err) {
      console.error(`❌ Migration failed: ${file}`, err.message || String(err));
      throw err;
    }
  }
}

// ==================== DATABASE INIT ====================
async function initDatabase() {
  try {
    const schemaPath = path.join(__dirname, 'config', 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8');
    await pool.query(schema);
    console.log('✅ Database schema initialized');
    await applySqlMigrations();
    const postHidden = await pool.query("SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'posts' AND column_name = 'hidden_at'");
    require('./launch/shared').setPostHiddenColumn(postHidden.rows.length > 0);
    const seeded = await require('./services/neighborhoods').seed(pool);
    console.log(`✅ Neighborhoods seeded: ${seeded.upserted}`);
    const areas = await require('./services/concierge-areas').refresh(pool);
    console.log(`✅ Concierge neighborhoods: ${areas.count} via ${areas.source}`);
    await require('./routes/business').initialize();

    // Check if we need to seed. Re-seed if the DB was seeded with the old small dataset
    // (fewer than 100 venues means we should refresh with the big dataset).
    const venueCount = await pool.query('SELECT COUNT(*) FROM venues');
    const n = parseInt(venueCount.rows[0].count);
    const RESEED_THRESHOLD = parseInt(process.env.SEED_MIN_VENUES || '100', 10);
    if (process.env.NODE_ENV !== 'production' && process.env.ALLOW_DEMO_SEED === 'true' && (n < RESEED_THRESHOLD || process.env.FORCE_RESEED === 'true')) {
      console.log(`📦 Database has ${n} venues (< ${RESEED_THRESHOLD}), running full seed...`);
      const { seedDatabase } = require('./seeds/seed');
      await seedDatabase(pool);
      console.log('✅ Database seeded successfully');
    } else {
      console.log(`✅ Database already has ${n} venues`);
    }
    await require('./routes/neighborhoods').warmDirectory();
  } catch (err) {
    // Preserve the error for startup failure; never continue with partial schema.
    throw err;
  }
}

// ==================== SENTRY QA TEST ROUTE (gated) ====================
// Triggers a controlled server-side exception so we can verify Sentry is wired.
// Gated by X-Admin-Secret header; safe to leave in production (requires secret).
app.get('/api/_sentry-test', (req, res, next) => {
  const secret = req.headers['x-admin-secret'];
  if (!process.env.ADMIN_SECRET || secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'forbidden' });
  }
  const err = new Error('Sentry backend QA test ' + new Date().toISOString());
  err.status = 500;
  return next(err);
});

// ==================== ERROR HANDLING ====================
// Friendly Business Portal paths. Netlify _redirects serves the same pages.
app.use(require('./routes/business-pages'));

// 404 handler for unknown API routes (after all routes are mounted)
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Endpoint not found', path: req.originalUrl });
});

// Sentry error handler MUST come BEFORE our own error handler so 5xx errors
// are reported before the response is formatted.
sentry.attachErrorHandler(app);

// Production-safe global error handler never leaks stack traces to clients
app.use((err, req, res, next) => {
  const isProd = process.env.NODE_ENV === 'production';
  // Log full detail server-side (Render logs), but NEVER in the response
  console.error('[unhandled error]', req.method, req.path, '|', err && err.message, isProd ? '' : (err && err.stack));
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({
    error: isProd ? 'Internal server error' : (err.message || 'Internal server error'),
  });
});

// ==================== START SERVER ====================
if (require.main === module) {
  require('./launch/bootstrap').start({app,pool,initialize:initDatabase,port:PORT})
    .then(() => require('./services/welcome').start())
    .then(() => {
      const search = require('./services/ai-search');
      const areas = require('./services/concierge-areas');
      const concierge = require('./services/concierge-agent');
      // After listen, so /api/health is already serving. The model call uses
      // the keep-alive OpenAI agent. Failures are logged and do not exit.
      search.warmParse();
      return Promise.allSettled([
        pool.query('SELECT 1'),
        pool.query('SELECT id FROM venues WHERE is_active IS TRUE LIMIT 1'),
        areas.refresh(pool),
        search.warmSearch(pool),
        concierge.warmModel()
      ]);
    })
    .then(() => require('./services/event-import-scheduler').start(pool))
    .then(() => require('./services/event-retention').start(pool))
    .then(() => require('./services/plan-reminders').start(pool))
    .catch(async () => { console.error('[launch] Startup failed; no application traffic accepted'); process.exitCode=1; await pool.end(); });
}

// Exercise the exact production initialization path in the guarded local integration gate.
app.locals.initializeDatabase = initDatabase;
module.exports = app;
