'use strict';

// Concierge v2 tools: read-only, parameterized queries over SceneLink's real data.
// Every venue or event the assistant may mention comes from these functions.
// Nothing here writes. Saving to a list or starting a plan happens only after
// the user clicks a confirm button in the client, through the normal APIs.

const { publicVenue, availableVenueSQL, venueHasDisplayablePhoto } = require('./venue-helpers');
const { visibleDiscoveryVenueSQL } = require('./venue-duplicate-discovery');
const { reviewedPriceSQL } = require('./venue-facts');
const { venueTypeSQL } = require('./concierge-query-constraints');
const { isOpenAt, bostonWallTime } = require('./opening-hours');
const { parseNeighborhoods } = require('./concierge-constraints');
const { queryConciergeEvents, EVENT_KINDS } = require('./concierge-event-search');
const { expand, venuePredicateSQL } = require('./neighborhoods');
const { groupEventSlots } = require('./event-grouping');
const { fts, hay } = require('./venue-search-sql');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENUE_TYPES = ['restaurant', 'bar', 'cocktail_bar', 'cafe', 'nightlife'];
const OPEN_WINDOWS = ['now', 'tonight', 'late'];
const COMMUNITY_MIN_RANKINGS = 3; // never show a score built from one or two people
const MAX_RESULTS = 8;

function clip(value, max) {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
function terms(value, max = 6) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
        const t = clip(item, 40).toLowerCase().replace(/[^\p{L}\p{N} '&-]/gu, '').trim();
        if (t && !out.includes(t)) out.push(t);
    }
    return out.slice(0, max);
}
function like(t) { return '%' + t.replace(/[\\%_]/g, '\\$&') + '%'; }
function ids(value, max = 12) {
    return Array.isArray(value) ? [...new Set(value.filter(v => typeof v === 'string' && UUID.test(v)).map(v => v.toLowerCase()))].slice(0, max) : [];
}
function areaList(value) {
    const known = [], ignored = [];
    for (const raw of Array.isArray(value) ? value.slice(0, 6) : []) {
        const text = clip(raw, 60);
        if (!text) continue;
        const found = parseNeighborhoods(text);
        if (found.length) known.push(...found); else ignored.push(text);
    }
    return { areas: [...new Set(known)].filter(a => a !== 'Boston').slice(0, 6), ignored };
}
function round(n, d = 2) { return Math.round(n * 10 ** d) / 10 ** d; }

// Coarse, request-scoped location. Never stored or logged.
function cleanLocation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lat = Number(raw.lat), lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < 41.0 || lat > 43.5 || lng < -72.5 || lng > -69.5) return null; // greater Boston only
    return { lat: round(lat, 3), lng: round(lng, 3) };
}

function checkTime(open, openAt, now) {
    if (openAt) {
        const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(openAt);
        if (m) return bostonWallTime(now, Number(m[1]), Number(m[2]));
    }
    if (open === 'now') return now;
    if (open === 'tonight') { const eight = bostonWallTime(now, 20, 0); return eight > now ? eight : now; }
    if (open === 'late') { const late = bostonWallTime(now, 23, 0); return late > now ? late : now; }
    return null;
}

function photoOf(v) {
    return v.cover_image_url || v.image_url || (Array.isArray(v.image_urls) && v.image_urls[0]) || null;
}

function venueCard(row, { now = new Date(), origin = null } = {}) {
    const hours = row.hours_json;
    const v = publicVenue({ ...row, hours_json: undefined });
    const listedOpen = isOpenAt(hours, row.hours_display, now);
    const n = Number(row.community_count) || 0;
    const card = {
        kind: 'venue',
        id: String(v.id),
        slug: v.slug || null,
        name: v.name || null,
        type: v.type || null,
        category: v.category || null,
        cuisine: v.cuisine || null,
        neighborhood: v.neighborhood || null,
        address: v.address || null,
        price_level: v.price_level,
        price_label: v.price_label,
        hours_display: v.hours_display || null,
        open_status: listedOpen === true ? 'open' : listedOpen === false ? 'closed' : 'unknown',
        image_url: photoOf(v),
        has_real_photo: venueHasDisplayablePhoto(v),
        image_urls: Array.isArray(v.image_urls) ? v.image_urls.slice(0, 6) : [],
        short_desc: clip(v.short_desc || '', 180) || null,
        vibe: clip(v.vibe || '', 120) || null,
        tags: Array.isArray(v.tags) ? v.tags.map(t => clip(String(t), 30)).filter(Boolean).slice(0, 6) : [],
        lat: v.lat != null ? Number(v.lat) : null,
        lng: v.lng != null ? Number(v.lng) : null,
        distance_mi: row.distance_mi != null ? round(Number(row.distance_mi), 1) : null,
        community: n >= COMMUNITY_MIN_RANKINGS ? { score: round(Number(row.community_score), 1), rankings: n } : null,
        booking: v.booking ? { url: v.booking.url, provider: v.booking.provider } : null,
        url: v.slug ? '/venues/' + encodeURIComponent(v.slug) : null,
        // Pass-through for the licensed-photo attribution renderer.
        field_provenance: v.field_provenance,
        source: v.source || null
    };
    if (origin && card.distance_mi == null && card.lat != null && card.lng != null) card.distance_mi = round(miles(origin, card), 1);
    return card;
}

function miles(a, b) {
    const R = 3958.8, rad = x => x * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
}

// What the model sees: compact facts only, clipped, null when missing.
function venueFacts(c) {
    return {
        id: c.id, name: c.name, neighborhood: c.neighborhood, cuisine: c.cuisine, category: c.category || c.type,
        price: c.price_label, hours: c.hours_display, open_status_listed_hours: c.open_status,
        distance_mi: c.distance_mi, community_score: c.community, tags: c.tags, vibe: c.vibe, description: c.short_desc,
        page: c.url, has_photo: c.has_real_photo === true, booking_provider: c.booking && c.booking.url ? c.booking.provider : null
    };
}

function eventCard(e) {
    const slots = Array.isArray(e.slots) ? e.slots : [];
    return {
        kind: 'event',
        id: String(e.id),
        title: e.title || null,
        date: e.date || null,
        start_time: e.start_time || null,
        slots: slots.slice(0, 16).map(s => ({ id: s.id ? String(s.id) : null, start_time: s.start_time || null, event_url: s.event_url || null })),
        venue_id: e.venue_id ? String(e.venue_id) : null,
        venue_name: e.venue_name || null,
        venue_slug: e.venue_slug || null,
        neighborhood: e.venue_neighborhood || null,
        category: e.category || null,
        price: e.price || null,
        image_url: e.image_url || null,
        event_url: e.event_url || null,
        lat: e.lat != null ? Number(e.lat) : null,
        lng: e.lng != null ? Number(e.lng) : null,
        url: '/events#event=' + encodeURIComponent(String(e.id))
    };
}
function eventFacts(c) {
    return {
        id: c.id, title: c.title, date: c.date, start_times: (c.slots.length ? c.slots.map(s => s.start_time) : [c.start_time]).filter(Boolean).slice(0, 12),
        venue: c.venue_name, neighborhood: c.neighborhood, category: c.category, price: c.price, has_tickets_link: Boolean(c.event_url)
    };
}

const SEARCH_FTS = fts('v');
const SEARCH_HAY = hay('v');
let provenanceExpr = 'v.field_provenance';
const VENUE_SELECT = (distance) => `v.id, v.slug, v.name, v.type, v.cuisine, v.category, v.neighborhood, v.city, v.address,
    v.source, ${provenanceExpr} AS field_provenance, v.price_level, v.short_desc, v.description,
    v.cover_image_url, v.image_url, v.image_urls, v.reservation_url, v.opentable_url, v.resy_url, v.website,
    v.lat, v.lng, v.hours_display, v.hours_json, v.vibe, v.tags, ${distance} AS distance_mi`;

const COMMUNITY_JOIN = `LEFT JOIN (
    SELECT r.venue_id, count(*)::int AS community_count, avg(r.score)::numeric(4,2) AS community_score
      FROM venue_rankings r JOIN users u ON u.id = r.user_id
     WHERE r.audience = 'public' AND u.is_private IS NOT TRUE AND r.score > 0
     GROUP BY r.venue_id) cr ON cr.venue_id = v.id`;

function createConciergeTools({ pool, user = null, location = null, page = null, now = () => new Date(), personalize = true } = {}) {
    const origin = cleanLocation(location);
    let communityAvailable = true;

    async function runVenueQuery(where, values, order, limit, distanceSQL) {
        const base = (community) => `SELECT ${VENUE_SELECT(distanceSQL)}${community ? ', cr.community_count, cr.community_score' : ', NULL::int AS community_count, NULL::numeric AS community_score'}
            FROM venues v ${community ? COMMUNITY_JOIN : ''}
            WHERE ${where.join(' AND ')}
            ORDER BY ${order(community)} LIMIT ${limit}`;
        const run = async (community) => {
            try { return (await pool.query(base(community), values)).rows; }
            catch (err) {
                if (provenanceExpr !== 'NULL::jsonb' && err && err.code === '42703' && /field_provenance/.test(err.message || '')) {
                    provenanceExpr = 'NULL::jsonb';
                    return run(community);
                }
                throw err;
            }
        };
        if (communityAvailable) {
            try { return await run(true); } catch (err) {
                if (err && (err.code === '42P01' || err.code === '42703')) communityAvailable = false; else throw err;
            }
        }
        return run(false);
    }

    async function originFor(args) {
        if (args.near_venue_id && UUID.test(args.near_venue_id)) {
            const r = await pool.query(`SELECT lat, lng FROM venues v WHERE v.id = $1 AND ${availableVenueSQL('v')} AND v.lat IS NOT NULL`, [args.near_venue_id]);
            if (r.rows[0]) return { lat: Number(r.rows[0].lat), lng: Number(r.rows[0].lng), from: 'venue' };
        }
        if (args.near_me && origin) return { ...origin, from: 'user' };
        if (args.near_me && !origin && page && page.type === 'venue' && page.id) return originFor({ near_venue_id: page.id });
        return null;
    }

    async function searchVenues(raw = {}, { relaxable = true } = {}) {
        const args = raw && typeof raw === 'object' ? raw : {};
        const at = now();
        const { areas, ignored } = areaList(args.neighborhoods);
        const cuisines = terms(args.cuisines);
        const vibes = terms(args.vibes);
        const text = clip(args.query_text || '', 60).toLowerCase();
        const type = VENUE_TYPES.includes(args.venue_type) ? args.venue_type : null;
        const priceMax = Number.isInteger(args.price_max) && args.price_max >= 1 && args.price_max <= 4 ? args.price_max : null;
        const open = OPEN_WINDOWS.includes(args.open) ? args.open : null;
        const openAt = typeof args.open_at === 'string' ? args.open_at : null;
        const exclude = ids(args.exclude_ids, 40);
        const limit = Math.min(MAX_RESULTS, Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 6);
        const sort = ['best', 'distance', 'community_score'].includes(args.sort) ? args.sort : 'best';
        if (args.near_me && !origin && !(args.near_venue_id) && !(page && page.type === 'venue')) {
            return { venues: [], cards: [], needs_location: true, note: 'The user has not shared a location. Ask them to tap "Use my location", or ask for a neighborhood.' };
        }
        const from = (args.near_me || args.near_venue_id || sort === 'distance') ? await originFor(args) : null;
        const radius = Number.isFinite(args.radius_miles) && args.radius_miles > 0 ? Math.min(args.radius_miles, 10) : 1.5;

        const typeSQL = type && venueTypeSQL(type);
        const fetchLimit = (open || openAt) ? 80 : limit;
        // Build with fresh bind parameters each time so a relaxed query has no unused parameters.
        function build(soft) {
            const values = [];
            const bind = v => { values.push(v); return '$' + values.length; };
            const textMatch = (term) => `(${SEARCH_FTS} @@ plainto_tsquery('simple', ${bind(term)}) OR ${SEARCH_HAY} ILIKE ${bind(like(term))})`;
            const where = [availableVenueSQL('v'), visibleDiscoveryVenueSQL('v')];
            if (areas.length) where.push(venuePredicateSQL('v', expand(areas), bind));
            if (cuisines.length) { const c = bind(cuisines.map(like)); where.push(`(lower(COALESCE(v.cuisine,'')) ILIKE ANY(${c}) OR lower(COALESCE(v.type,'')) ILIKE ANY(${c}) OR lower(COALESCE(v.category,'')) ILIKE ANY(${c}) OR lower(COALESCE(v.tags::text,'')) ILIKE ANY(${c}))`); }
            if (soft && vibes.length) where.push('(' + vibes.map(textMatch).join(' OR ') + ')');
            if (soft && text) where.push(textMatch(text));
            if (typeSQL) where.push(typeSQL.replace(/\b(type|category)\b(?=\s*,|\s*\))/g, 'v.$1'));
            if (priceMax) where.push(`${reviewedPriceSQL('v')} <= ${bind(priceMax)}`);
            if (exclude.length) where.push(`NOT (v.id::text = ANY(${bind(exclude)}::text[]))`);
            let distanceSQL = 'NULL::numeric';
            if (from) {
                const la = bind(from.lat), ln = bind(from.lng);
                distanceSQL = `(3958.8 * 2 * asin(sqrt(power(sin(radians((v.lat::float8 - ${la}::float8) / 2)), 2) + cos(radians(${la}::float8)) * cos(radians(v.lat::float8)) * power(sin(radians((v.lng::float8 - ${ln}::float8) / 2)), 2))))`;
                where.push('v.lat IS NOT NULL AND v.lng IS NOT NULL');
                if (args.near_me || args.near_venue_id) where.push(`${distanceSQL} <= ${bind(radius)}::float8`);
            }
            const order = community => {
                const photo = `(COALESCE(v.cover_image_url, v.image_url) IS NOT NULL)`;
                if (from && (sort === 'distance' || args.near_me || args.near_venue_id)) return `${distanceSQL} ASC, lower(v.name), v.id`;
                if (sort === 'community_score' && community) return `cr.community_score DESC NULLS LAST, ${photo} DESC, lower(v.name), v.id`;
                return `${community ? '(cr.community_count >= ' + COMMUNITY_MIN_RANKINGS + ') IS TRUE DESC, cr.community_score DESC NULLS LAST, ' : ''}${photo} DESC, (v.hours_display IS NOT NULL) DESC, lower(v.name), v.id`;
            };
            return runVenueQuery(where, values, order, fetchLimit, distanceSQL);
        }
        const relaxed = [];
        let rows = await build(true);
        // Relax soft filters (vibe, keyword) once, and say so, instead of returning nothing.
        if (!rows.length && relaxable && (vibes.length || text)) {
            if (vibes.length) relaxed.push('vibes');
            if (text) relaxed.push('query_text');
            rows = await build(false);
        }
        let note = '';
        const when = checkTime(open, openAt, at);
        if (when) {
            const openRows = rows.filter(r => isOpenAt(r.hours_json, r.hours_display, when) === true);
            const unknown = rows.filter(r => isOpenAt(r.hours_json, r.hours_display, when) === null).length;
            note = openRows.length ? 'Open per listed hours; confirm with the venue.' + (unknown ? ' ' + unknown + ' matching places without listed hours were left out.' : '')
                : 'No matches have listed hours showing them open then.' + (unknown ? ' ' + unknown + ' matches have no listed hours.' : '');
            rows = openRows;
        }
        const cards = rows.slice(0, limit).map(r => venueCard(r, { now: at, origin }));
        return { cards, venues: cards.map(venueFacts), relaxed, unrecognized: ignored, note, origin: from ? from.from : null };
    }

    async function getVenueDetails(raw = {}) {
        const id = typeof raw.venue_id === 'string' && UUID.test(raw.venue_id) ? raw.venue_id : null;
        if (!id) return { found: false, cards: [] };
        const rows = await runVenueQuery([availableVenueSQL('v'), visibleDiscoveryVenueSQL('v'), 'v.id = $1'], [id], () => 'v.id', 1, 'NULL::numeric');
        if (!rows.length) return { found: false, cards: [] };
        const card = venueCard(rows[0], { now: now(), origin });
        let events = [];
        try {
            const r = await pool.query(`SELECT e.id FROM events e WHERE e.venue_id = $1 AND e.is_active IS TRUE AND e.date >= CURRENT_DATE ORDER BY e.date, e.start_time NULLS LAST LIMIT 20`, [id]);
            if (r.rows.length) events = groupEventSlots((await queryConciergeEvents(pool, { venueName: rows[0].name }, 20)).filter(e => String(e.venue_id) === id)).slice(0, 3).map(eventCard);
        } catch (_) { events = []; }
        return {
            found: true, cards: [card], event_cards: events,
            venue: { ...venueFacts(card), address: card.address, description: clip(rows[0].description || '', 400) || card.short_desc, photos: card.image_urls.length || (card.image_url ? 1 : 0),
                website_listed: Boolean(rows[0].website), upcoming_events: events.map(eventFacts) }
        };
    }

    async function searchEvents(raw = {}) {
        const args = raw && typeof raw === 'object' ? raw : {};
        const intent = { eventKinds: [], neighborhoods: [] };
        const w = args.window;
        const date = typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : null;
        if (w === 'today' || w === 'tonight') intent.eventWindow = { kind: 'today' };
        else if (w === 'weekend') intent.eventWindow = { kind: 'weekend' };
        else if (w === 'date' && date) intent.eventWindow = { kind: 'date', date };
        intent.eventKinds = terms(args.kinds).filter(k => EVENT_KINDS.includes(k));
        const { areas, ignored } = areaList(args.neighborhoods);
        intent.neighborhoods = areas.map(a => a.toLowerCase());
        const venue = clip(args.venue_name || '', 120);
        if (venue) intent.venueName = venue;
        const text = clip(args.query_text || '', 60).toLowerCase();
        let rows = groupEventSlots(await queryConciergeEvents(pool, intent, 50));
        if (text) {
            const hit = rows.filter(e => [e.title, e.category, e.venue_name, e.description].some(f => typeof f === 'string' && f.toLowerCase().includes(text)));
            rows = hit.length ? hit : rows;
        }
        if (w === 'tonight') {
            const t = rows.filter(e => !e.start_time || String(e.start_time) >= '16:00');
            rows = t.length ? t : rows;
        }
        const cards = rows.slice(0, 6).map(eventCard);
        return { cards, events: cards.map(eventFacts), unrecognized: ignored, kinds_supported: EVENT_KINDS };
    }

    async function whatsOpenTonight(raw = {}) {
        const args = raw && typeof raw === 'object' ? raw : {};
        const venues = await searchVenues({ neighborhoods: args.neighborhoods, venue_type: args.venue_type, open: args.after_time ? null : 'tonight', open_at: args.after_time || null, limit: 6, near_me: args.near_me === true });
        let events = { cards: [], events: [] };
        try { events = await searchEvents({ window: 'tonight', neighborhoods: args.neighborhoods }); } catch (_) {}
        return { cards: venues.cards, event_cards: events.cards, venues: venues.venues, events: events.events.slice(0, 4), note: venues.note, needs_location: venues.needs_location || false };
    }

    async function getMySaved() {
        if (!user) return { signed_in: false, lists: [], plans: [] };
        const out = { signed_in: true, lists: [], plans: [] };
        try {
            const lists = await pool.query(`SELECT l.id, l.name, (SELECT count(*)::int FROM list_venues lv WHERE lv.list_id = l.id) AS count
                FROM lists l WHERE l.user_id = $1 ORDER BY l.created_at DESC NULLS LAST LIMIT 8`, [user.id]);
            const venueRows = lists.rows.length ? await pool.query(`SELECT lv.list_id, v.id, v.name, v.neighborhood, v.cuisine
                FROM list_venues lv JOIN venues v ON v.id = lv.venue_id
                WHERE lv.list_id = ANY($1::uuid[]) AND ${availableVenueSQL('v')} ORDER BY lv.list_id LIMIT 60`, [lists.rows.map(l => l.id)]) : { rows: [] };
            out.lists = lists.rows.map(l => ({ id: String(l.id), name: clip(l.name, 80), count: l.count,
                venues: venueRows.rows.filter(r => String(r.list_id) === String(l.id)).slice(0, 6).map(r => ({ id: String(r.id), name: r.name, neighborhood: r.neighborhood || null, cuisine: r.cuisine || null })) }));
        } catch (_) { out.lists_unavailable = true; }
        try {
            const plans = await pool.query(`SELECT p.id, p.name, to_jsonb(p)->>'date' AS date,
                (SELECT count(*)::int FROM plan_stops s WHERE s.plan_id = p.id) AS stops
                FROM plans p WHERE p.user_id = $1 ORDER BY p.created_at DESC NULLS LAST LIMIT 6`, [user.id]);
            out.plans = plans.rows.map(p => ({ id: String(p.id), name: clip(p.name, 80), date: p.date ? String(p.date).slice(0, 10) : null, stops: p.stops }));
        } catch (_) { out.plans_unavailable = true; }
        return out;
    }

    // The signed-in user's own taste signals. Private rankings are never used.
    async function getMyTaste() {
        if (!user || !personalize) return { available: false };
        try {
            const r = await pool.query(`SELECT r.tier, r.score, v.id, v.name, v.cuisine, v.neighborhood, v.category, v.type
                FROM venue_rankings r JOIN venues v ON v.id = r.venue_id
                WHERE r.user_id = $1 AND r.audience IN ('public','friends') AND ${availableVenueSQL('v')}
                ORDER BY CASE r.tier WHEN 'loved' THEN 0 WHEN 'fine' THEN 1 ELSE 2 END, r.position LIMIT 30`, [user.id]);
            const loved = r.rows.filter(x => x.tier === 'loved');
            const count = (key, rows) => Object.entries(rows.reduce((m, x) => { const k = clip(x[key] || '', 40); if (k) m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
            return {
                available: true, ranked: r.rows.length,
                loved: loved.slice(0, 8).map(x => ({ id: String(x.id), name: x.name, cuisine: x.cuisine || null, neighborhood: x.neighborhood || null })),
                disliked_cuisines: count('cuisine', r.rows.filter(x => x.tier === 'disliked')),
                favorite_cuisines: count('cuisine', loved), favorite_neighborhoods: count('neighborhood', loved)
            };
        } catch (_) { return { available: false }; }
    }

    // Re-read ids the client says it was shown, so follow-ups ("the second one") stay grounded.
    async function venuesByIds(list) {
        const wanted = ids(list, 12);
        if (!wanted.length) return [];
        const rows = await runVenueQuery([availableVenueSQL('v'), visibleDiscoveryVenueSQL('v'), 'v.id::text = ANY($1::text[])'], [wanted], () => 'lower(v.name), v.id', 12, 'NULL::numeric');
        return rows.map(r => venueCard(r, { now: now(), origin }));
    }

    // Names that exist in the directory, for the grounding check on free text.
    async function knownVenueNames(candidates) {
        const list = [...new Set((candidates || []).map(c => clip(c, 120).toLowerCase()).filter(Boolean))].slice(0, 30);
        if (!list.length) return new Set();
        try {
            const r = await pool.query('SELECT lower(name) AS n FROM venues WHERE lower(name) = ANY($1::text[]) LIMIT 60', [list]);
            return new Set(r.rows.map(x => x.n));
        } catch (_) { return new Set(); }
    }

    return { searchVenues, getVenueDetails, searchEvents, whatsOpenTonight, getMySaved, getMyTaste, venuesByIds, knownVenueNames, signedIn: Boolean(user), hasLocation: Boolean(origin) };
}

module.exports = { createConciergeTools, cleanLocation, venueCard, eventCard, venueFacts, eventFacts, COMMUNITY_MIN_RANKINGS, VENUE_TYPES, SEARCH_FTS, SEARCH_HAY };
