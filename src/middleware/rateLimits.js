// ============================================================================
// Shared rate limiters for sensitive endpoints
// ============================================================================
// Required dependency: never silently disable abuse controls.
const rateLimit = require('express-rate-limit');
const {clientIp, peerIp, edgeLimit} = require('./clientIp');

// Standard-headers enabled so browsers + reverse proxies can read limits.
const common = {
    standardHeaders: true,
    legacyHeaders: false,
    // Express derives the client IP using the configured trusted proxy hop.
    // Do not let arbitrary CF/XFF header values select a fresh rate bucket.
    keyGenerator: req => req.ip,
    skip: (req) => req.method === 'OPTIONS', // never rate-limit CORS preflight
};

// Auth limits key on the visitor behind Netlify, and also cap the shared edge
// so one proxy address cannot absorb unlimited attempts.
function withClientIpLimit(options) {
    const message = options.message;
    const client = rateLimit({
        ...common,
        ...options,
        keyGenerator: req => clientIp(req),
    });
    const edge = rateLimit({
        ...common,
        windowMs: options.windowMs,
        max: options.edgeMax || edgeLimit(),
        message,
        keyGenerator: req => 'edge:' + peerIp(req),
        skip: req => req.method === 'OPTIONS' || clientIp(req) === peerIp(req),
    });
    function wrapped(req, res, next) {
        edge(req, res, err => {
            if (err) return next(err);
            if (res.headersSent) return;
            return client(req, res, next);
        });
    }
    wrapped.resetKey = key => {
        client.resetKey(key);
        edge.resetKey('edge:' + key);
    };
    return wrapped;
}

// ── Login / Signup / Business-claim: 10 per 15 min per visitor ───────────────
exports.authLimiter = withClientIpLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many auth attempts. Please wait a few minutes and try again.' },
});

// ── Password reset (forgot): 5 per hour per visitor ──────────────────────────
exports.passwordResetLimiter = withClientIpLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: { error: 'Too many password reset requests. Please wait an hour.' },
});

exports.withClientIpLimit = withClientIpLimit;
exports.clientIp = clientIp;

// ── AI/Concierge: 20 per 10 min per visitor (not the shared Netlify edge) ──
exports.aiLimiter = withClientIpLimit({
    windowMs: 10 * 60 * 1000,
    max: 20,
    message: { error: 'Rate limit reached for AI requests. Please wait a few minutes.' },
});

// ── Concierge v2 chat: 30 per 10 min per visitor, plus 60 per hour per signed-in user ──
exports.conciergeChatLimiter = withClientIpLimit({
    windowMs: 10 * 60 * 1000,
    max: 30,
    message: { error: 'You’re sending messages quickly. Please wait a few minutes and try again.' },
});
exports.conciergeUserLimiter = rateLimit({
    ...common,
    windowMs: 60 * 60 * 1000,
    max: 60,
    keyGenerator: req => (req.user && req.user.id ? 'u:' + req.user.id : 'ip:' + clientIp(req)),
    message: { error: 'You’ve reached the hourly Concierge limit. Please try again a bit later.' },
});

// ── Public business venue search: 30 per 10 min per trusted client IP ────────
exports.businessSearchLimiter = withClientIpLimit({
    windowMs: 10 * 60 * 1000,
    max: 30,
    message: { error: 'Too many venue searches. Please wait a few minutes.' },
});

// ── Contact form / newsletter: 8 per 10 min per IP ───────────────────────────
exports.contactLimiter = rateLimit({
    ...common,
    windowMs: 10 * 60 * 1000,
    max: 8,
    message: { error: 'Too many submissions. Please wait a few minutes.' },
});

// ── Newsletter signup: 6 per 10 min per IP (separate from the contact form) ──
exports.newsletterLimiter = rateLimit({
    ...common,
    windowMs: 10 * 60 * 1000,
    max: 6,
    message: { error: 'Too many signup attempts. Please wait a few minutes and try again.' },
});

// ── Generic write endpoint limiter: 60 per 15 min per IP ─────────────────────
exports.writeLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { error: 'Too many write requests. Please slow down.' },
});
