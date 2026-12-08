/**
 * SceneLink Backend — Sentry initialization
 *
 * Initialized as early as possible before any routes/middleware.
 * Reads configuration from environment variables only.
 * Fails safe: if SENTRY_DSN is missing or the SDK fails to init, the app
 * still starts normally and exports no-op middleware.
 *
 * PRIVACY:
 *  - Strips Authorization, Cookie, X-Admin-Secret headers.
 *  - Strips request bodies that look like auth payloads.
 *  - Never forwards database credentials, JWTs, OAuth tokens, or message content.
 */

let Sentry = null;
let initialized = false;

function tryInit() {
  if (initialized) return;
  initialized = true;

  const DSN = process.env.SENTRY_DSN || '';
  if (!DSN) {
    console.info('[sentry] SENTRY_DSN not set — Sentry disabled.');
    return;
  }

  try {
    Sentry = require('@sentry/node');
  } catch (e) {
    console.warn('[sentry] @sentry/node not installed — Sentry disabled.');
    Sentry = null;
    return;
  }

  const ENV = process.env.SENTRY_ENV || process.env.NODE_ENV || 'production';
  const TRACES = parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE || '0.1');
  const RELEASE = process.env.RENDER_GIT_COMMIT || process.env.SENTRY_RELEASE || 'scenelink-api@dev';

  try {
    Sentry.init({
      dsn: DSN,
      environment: ENV,
      release: RELEASE,
      tracesSampleRate: isFinite(TRACES) ? TRACES : 0.1,
      // Scrub sensitive request data before it leaves the server
      beforeSend: require('./services/telemetry-privacy').scrubEvent,
      beforeSendTransaction: require('./services/telemetry-privacy').scrubEvent,
      integrations: [
        new Sentry.Integrations.Http({ tracing: true }),
        new Sentry.Integrations.Express({ /* app attached below */ }),
      ],
    });

    console.info(`[sentry] Initialized. env=${ENV} traces=${TRACES}`);
  } catch (e) {
    console.warn('[sentry] init failed.');
    Sentry = null;
  }
}

/**
 * Attach Sentry request + tracing middleware to an Express app.
 * Must be called BEFORE any routes.
 */
function attachRequestHandlers(app) {
  tryInit();
  if (!Sentry) return;
  try {
    app.use(Sentry.Handlers.requestHandler({
      // Minimal request capture — no body, no ip, no user
      request: ['method', 'url', 'headers'],
      ip: false,
    }));
    app.use(Sentry.Handlers.tracingHandler());
  } catch (e) {
    console.warn('[sentry] failed to attach request handlers.');
  }
}

/**
 * Attach Sentry error handler. Must be called AFTER routes, BEFORE
 * the app's own error handler.
 */
function attachErrorHandler(app) {
  if (!Sentry) return;
  try {
    app.use(Sentry.Handlers.errorHandler({
      shouldHandleError(err) {
        // Report 500s and uncaught exceptions; skip 4xx client errors
        const status = err && (err.status || err.statusCode);
        if (!status) return true;
        return status >= 500;
      },
    }));
  } catch (e) {
    console.warn('[sentry] failed to attach error handler.');
  }
}

/** Manually capture a message/exception if Sentry is initialized. No-op otherwise. */
function capture(err, ctx) {
  try {
    if (!Sentry) return;
    if (ctx) {
      Sentry.withScope((scope) => {
        Object.keys(ctx).forEach((k) => scope.setTag(k, String(ctx[k]).slice(0, 120)));
        Sentry.captureException(err);
      });
    } else {
      Sentry.captureException(err);
    }
  } catch (_) {}
}

function isEnabled() { return !!Sentry; }

module.exports = {
  init: tryInit,
  attachRequestHandlers,
  attachErrorHandler,
  capture,
  isEnabled,
};