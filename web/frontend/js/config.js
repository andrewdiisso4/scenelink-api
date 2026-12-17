// SceneLink Configuration — PRODUCTION
// Google Maps API Configuration

const CONFIG = {
    // GOOGLE_MAPS_API_KEY removed — SceneLink uses Leaflet/OSM for all live maps.
    // If Google Maps JS is ever needed again, inject via env.js as window.__SL_GMAPS_KEY
    // (scoped to HTTPS referrer scenelink.app in the GCP console).
    GOOGLE_CLIENT_ID: '859842891755-stnppfgindfeomkur2ouvru6bff4tuvd.apps.googleusercontent.com',
    MAP_SETTINGS: {
        defaultCenter: { lat: 42.3601, lng: -71.0589 },
        defaultZoom: 13,
        minZoom: 10,
        maxZoom: 18
    },
    // API proxied to Render via Netlify (/api/* → scenelink-api-prod.onrender.com/api/*)
    API_BASE_URL: '/api',
    FEATURES: {
        socialFeed: true,
        groupPlanning: true,
        aiSearch: true,
        realTimeUpdates: true,
        notifications: true
    }
};

// Also set on window for modules that use the new pattern
window.SL_CONFIG = {
    API_BASE_URL: '/api',
    GOOGLE_CLIENT_ID: CONFIG.GOOGLE_CLIENT_ID,
    // Apple Services ID. The Apple button shows only when APPLE_ENABLED is true.
    APPLE_CLIENT_ID: 'app.scenelink.www',
    // Off until Sign in with Apple is confirmed end to end (backend APPLE_CLIENT_ID on Render and
    // the Apple Developer return URL). Set to true to show "Continue with Apple" again.
    // Backend verifies the Apple id_token against Apple JWKS
    // (https://appleid.apple.com/auth/keys) using only APPLE_CLIENT_ID.
    // No TEAM_ID / KEY_ID / PRIVATE_KEY are required on the server for
    // the web id_token flow — those are only required for the native
    // authorization-code exchange flow, which we do not use.
    APPLE_ENABLED: false
};
// Legacy compat
window.SLConfig = window.SLConfig || {};
window.SLConfig.GOOGLE_CLIENT_ID = CONFIG.GOOGLE_CLIENT_ID;
window.SLConfig.API_URL = CONFIG.API_BASE_URL;
window.SLConfig.API_BASE_URL = CONFIG.API_BASE_URL;
window.GOOGLE_CLIENT_ID = CONFIG.GOOGLE_CLIENT_ID;

if (typeof module !== 'undefined' && module.exports) {
    module.exports = CONFIG;
}