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

// Apple Services ID comes from the Netlify build (window.__SL_ENV).
// The button stays hidden until SL_APPLE_ENABLED=true and SL_APPLE_CLIENT_ID
// is the Services ID (for example app.scenelink.web), not the bundle id.
// One app id covers every city. Boston is the first city, not a separate app.
var slAppleEnv = (typeof window !== 'undefined' && window.__SL_ENV) || {};
var slAppleClientId = String(slAppleEnv.appleClientId || '').trim();
var slAppleEnabled = slAppleEnv.appleEnabled === true && slAppleClientId.length > 0;

window.SL_CONFIG = {
    API_BASE_URL: '/api',
    GOOGLE_CLIENT_ID: CONFIG.GOOGLE_CLIENT_ID,
    APPLE_CLIENT_ID: slAppleClientId,
    APPLE_ENABLED: slAppleEnabled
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