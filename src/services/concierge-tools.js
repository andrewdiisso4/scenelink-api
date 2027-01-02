'use strict';

// Concierge v2 tools: read-only, parameterized queries over SceneLink's real data.
// Every venue or event the assistant may mention comes from these functions.
// Nothing here writes. Saving to a list or starting a plan happens only after
// the user clicks a confirm button in the client, through the normal APIs.

const { publicVenue, availableVenueSQL, venueHasDisplayablePhoto, photoCreditSQL } = require('./venue-helpers');
const { visibleDiscoveryHotSQL, discoverySchema, directReadableVenueSQL } = require('./venue-duplicate-discovery');
const { reviewedPriceColumnSQL } = require('./venue-facts');
const { aliasedTypeSQL, venueTypeFamilySQL } = require('./concierge-query-constraints');
const { isOpenAt, bostonWallTime } = require('./opening-hours');
const { parseNeighborhoods } = require('./concierge-constraints');
const { queryConciergeEvents, EVENT_KINDS } = require('./concierge-event-search');
const { PUBLIC_EVENT } = require('../launch/events');
const { EVENT_TODAY_SQL } = require('./event-calendar');
const { expand, venuePredicateSQL, regionPeers, bySlug } = require('./neighborhoods');
const { groupEventSlots, collapseSameDayShowtimes } = require('./event-grouping');
const { fts, hay, profileText } = require('./venue-search-sql');
const { planRetrieval } = require('./concierge-query-understanding');
const { parseQuery, search: sharedSearch, scoreVenue, sportsBarSQL } = require('./ai-search');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENUE_TYPES = ['restaurant', 'bar', 'cocktail_bar', 'cafe', 'nightlife', 'wine_bar', 'brewery', 'pub', 'lounge'];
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
        neighborhood: neighborhoodLabel(row),
        address: v.address || null,
        price_level: v.price_level,
        price_label: v.price_label,
        listed_price_level: Number.isInteger(Number(row.price_level)) && Number(row.price_level) >= 1 && Number(row.price_level) <= 4 ? Number(row.price_level) : null,
        hours_display: v.hours_display || null,
        open_status: listedOpen === true ? 'open' : listedOpen === false ? 'closed' : 'unknown',
        image_url: photoOf(v),
        // Website, Commons and street-view photos render only with this credit.
        photo_credit: v.photo_credit || null,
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

const GARDEN = { lat: 42.366303, lng: -71.062228 };
function keepNearGarden(rows) {
    const local = row => /west end|north end/i.test(String(row && row.neighborhood || '')) || /^(?:west-end|north-end)$/i.test(String(row && row.neighborhood_slug || ''));
    const kept = [];
    for (const row of rows || []) {
        const lat = row && row.lat != null && row.lat !== '' ? Number(row.lat) : NaN;
        const lng = row && row.lng != null && row.lng !== '' ? Number(row.lng) : NaN;
        const dist = Number.isFinite(lat) && Number.isFinite(lng) ? miles(GARDEN, { lat, lng }) : null;
        if (dist != null && dist > 0.6) continue;
        if (dist == null && !local(row)) continue;
        if (dist != null) row.distance_mi = Math.round(dist * 10) / 10;
        kept.push(row);
    }
    kept.sort((a, b) => {
        const rank = row => local(row) ? 0 : 1;
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
        return (a.distance_mi == null ? 9 : Number(a.distance_mi)) - (b.distance_mi == null ? 9 : Number(b.distance_mi));
    });
    return kept;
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

function clockLabel(value) {
    const text = String(value || '').trim();
    const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return '';
    let hour = Number(match[1]);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return '';
    const minute = match[2];
    const suffix = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12 || 12;
    return hour + ':' + minute + ' ' + suffix;
}
function joinLabels(list) {
    if (list.length <= 1) return list[0] || '';
    if (list.length === 2) return list[0] + ' and ' + list[1];
    return list.slice(0, -1).join(', ') + ', and ' + list[list.length - 1];
}
function eventDayParts(value) {
    const date = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const [year, month, day] = date.split('-').map(Number);
    const stamp = new Date(Date.UTC(year, month - 1, day, 12));
    const fmt = options => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(stamp);
    return { weekday: fmt({ weekday: 'short' }), month: fmt({ month: 'short' }), day: fmt({ day: 'numeric' }) };
}
function formatEventWhen(event) {
    const parts = eventDayParts(event && event.date);
    const day = parts ? parts.weekday + ', ' + parts.month + ' ' + parts.day : '';
    const slots = Array.isArray(event && event.slots) ? event.slots : [];
    const source = slots.length ? slots.map(slot => slot && slot.start_time) : [event && event.start_time];
    const times = [];
    for (const raw of source) {
        const label = clockLabel(raw);
        if (label && !times.includes(label)) times.push(label);
    }
    const when = [day, joinLabels(times.slice(0, 4))].filter(Boolean).join(', ');
    const venue = String((event && (event.venue_name || event.venue)) || '').trim();
    if (when && venue) return when + ' at ' + venue;
    return when || venue;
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
        url: '/events/' + encodeURIComponent(String(e.id))
    };
}
function eventFacts(c) {
    const slots = c.slots && c.slots.length ? c.slots : [{ start_time: c.start_time }];
    const times = [];
    for (const slot of slots) {
        const label = clockLabel(slot && slot.start_time);
        if (label && !times.includes(label)) times.push(label);
    }
    return {
        id: c.id, title: c.title,
        when: formatEventWhen(c),
        date: c.date || null,
        start_times: times.slice(0, 12),
        venue: c.venue_name, neighborhood: c.neighborhood, category: c.category, price: c.price, has_tickets_link: Boolean(c.event_url)
    };
}

const guest = require('./concierge-guest-copy');
const SEARCH_FTS = fts('v');
const SEARCH_HAY = hay('v');
const SEARCH_PROFILE = profileText('v');
const SEARCH_EXTRAS = ', v.rating, v.review_count, v.has_real_photo, v.google_photo_names, v.vibe_tags, v.features, v.badges';

function scoreRow(row, plan) { return scoreVenue(row, plan); }
function applyOpenWindow(rows, when) {
    if (!when || !rows.length) return { rows, note: '' };
    const open = [], unknown = [], closed = [];
    for (const row of rows) {
        const state = isOpenAt(row.hours_json, row.hours_display, when);
        if (state === true) open.push(row);
        else if (state === false) closed.push(row);
        else unknown.push(row);
    }
    const kept = open.length || unknown.length ? [...open, ...unknown] : closed;
    let note = '';
    if (open.length) note = 'Open per listed hours; confirm with the venue.' + (unknown.length ? ' Places without listed hours are included after confirmed-open spots.' : '');
    else if (unknown.length) note = 'No matches have listed hours showing them open then. These are unverified candidates; confirm hours with each venue.';
    else note = 'Listed hours show these places closed then. Confirm with each venue.';
    return { rows: kept, note };
}
let provenanceExpr = 'v.field_provenance';
function neighborhoodLabel(row) {
    // Tool cards use the stored neighborhood text. The slug is only a fallback
    // when that column is empty. Grand Canal is stored as North End with a
    // west-end slug; /api/venues shows the stored value.
    const text = String(row && row.neighborhood || '').trim();
    if (text) return text;
    const slug = row && row.neighborhood_slug ? String(row.neighborhood_slug) : '';
    if (!slug) return null;
    const area = bySlug(slug);
    return area && area.name ? area.name : null;
}
function normAddress(value) {
    return String(value || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
        .replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\bboulevard\b/g, 'blvd').replace(/\s+/g, ' ').trim();
}
function addressCore(value) {
    const text = normAddress(value).replace(/\b(boston|cambridge|somerville|brookline|massachusetts|usa)\b/g, ' ').replace(/\bma\b/g, ' ').replace(/\s+/g, ' ').trim();
    const number = (text.match(/\d+/) || [])[0] || '';
    const street = text.replace(/\d+/g, ' ').replace(/\b(st|ave|blvd|rd|road|dr|drive|ln|lane|way|pl|place|ct|court)\b/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(word => word.length > 2)[0] || '';
    if (number && street) return number + ' ' + street;
    return text;
}
function venueDedupeKey(row) {
    const name = String(row && row.name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    const address = addressCore(row && row.address);
    if (!name) return '';
    return address ? name + '\n' + address : name + '\n' + String((row && (row.neighborhood_slug || row.neighborhood)) || '').toLowerCase();
}
function dedupeVenueRows(rows) {
    const seen = new Map();
    const out = [];
    for (const row of rows || []) {
        const key = venueDedupeKey(row);
        if (!key) { out.push(row); continue; }
        const prior = seen.get(key);
        if (prior == null) { seen.set(key, out.length); out.push(row); continue; }
        const current = Number(out[prior].review_count) || 0;
        const next = Number(row.review_count) || 0;
        if (next > current) out[prior] = row;
    }
    return out;
}
const VENUE_SELECT = (distance, schema = null) => `v.id, v.slug, v.name, v.type, v.cuisine, v.category, v.neighborhood, v.neighborhood_slug, v.city, v.address,
    v.source, ${provenanceExpr} AS field_provenance, v.price_level, v.short_desc, v.description,
    v.cover_image_url, v.image_url, v.image_urls, v.reservation_url, v.opentable_url, v.resy_url, v.website,
    v.lat, v.lng, v.hours_display, v.hours_json, v.vibe, v.tags, ${photoCreditSQL('v', schema)}, ${distance} AS distance_mi`;

const COMMUNITY_JOIN = `LEFT JOIN (
    SELECT r.venue_id, count(*)::int AS community_count, avg(r.score)::numeric(4,2) AS community_score
      FROM venue_rankings r JOIN users u ON u.id = r.user_id
     WHERE r.audience = 'public' AND u.is_private IS NOT TRUE AND r.score > 0
     GROUP BY r.venue_id) cr ON cr.venue_id = v.id`;

function createConciergeTools({ pool, user = null, location = null, page = null, now = () => new Date(), personalize = false, signal: turnSignal = null } = {}) {
    const origin = cleanLocation(location);
    let communityAvailable = true;
    let schemaPromise = null;
    function venueSchema() {
        if (!schemaPromise) schemaPromise = discoverySchema(pool).catch(() => ({ duplicate_of: false, duplicate_review: false, field_provenance: false }));
        return schemaPromise;
    }
    function aborted(signal) {
        return Boolean((signal && signal.aborted) || (turnSignal && turnSignal.aborted));
    }
    async function boundedQuery(text, values, signal) {
        if (aborted(signal)) throw Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
        if (typeof pool.connect !== 'function') return pool.query(text, values);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SET LOCAL statement_timeout = '2000ms'");
            const result = await client.query(text, values);
            await client.query('COMMIT');
            return result;
        } catch (err) {
            try { await client.query('ROLLBACK'); } catch (_) {}
            if (err && err.code === '57014') {
                console.info('[concierge-v2] fallback step=statement_timeout ms=2000');
                return { rows: [] };
            }
            throw err;
        } finally {
            client.release();
        }
    }

    async function attachCommunity(rows) {
        if (!communityAvailable || !rows.length) {
            for (const row of rows) { row.community_count = row.community_count || 0; row.community_score = row.community_score || null; }
            return rows;
        }
        try {
            const scores = await pool.query(`SELECT r.venue_id, count(*)::int AS community_count, avg(r.score)::numeric(4,2) AS community_score
                FROM venue_rankings r JOIN users u ON u.id = r.user_id
                WHERE r.venue_id = ANY($1::uuid[]) AND r.audience = 'public' AND u.is_private IS NOT TRUE AND r.score > 0
                GROUP BY r.venue_id`, [rows.map(row => row.id)]);
            const byId = new Map(scores.rows.map(row => [String(row.venue_id), row]));
            for (const row of rows) {
                const score = byId.get(String(row.id));
                row.community_count = score ? score.community_count : 0;
                row.community_score = score ? score.community_score : null;
            }
        } catch (err) {
            if (err && (err.code === '42P01' || err.code === '42703')) communityAvailable = false;
            else throw err;
            for (const row of rows) { row.community_count = 0; row.community_score = null; }
        }
        return rows;
    }

    async function runVenueQuery(where, values, order, limit, distanceSQL, extras = '', signal = null) {
        const creditSchema = await venueSchema();
        const base = () => `SELECT ${VENUE_SELECT(distanceSQL, creditSchema)}${extras}, NULL::int AS community_count, NULL::numeric AS community_score
            FROM venues v
            WHERE ${where.join(' AND ')}
            ORDER BY ${order(false)} LIMIT ${limit}`;
        const run = async () => {
            try { return (await boundedQuery(base(), values, signal)).rows; }
            catch (err) {
                if (err && (err.code === 'ABORT_ERR' || err.name === 'AbortError')) throw err;
                if (provenanceExpr !== 'NULL::jsonb' && err && err.code === '42703' && /field_provenance/.test(err.message || '')) {
                    provenanceExpr = 'NULL::jsonb';
                    return run();
                }
                if (extras && err && err.code === '42703') return runVenueQuery(where, values, order, limit, distanceSQL, '', signal);
                throw err;
            }
        };
        return attachCommunity(await run());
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

    async function pauseForTest(signal) {
        const ms = Number(process.env.CONCIERGE_TEST_SLOW_MS);
        if (!Number.isFinite(ms) || ms <= 0) return false;
        await new Promise(resolve => {
            const timer = setTimeout(resolve, ms);
            if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        return Boolean(signal && signal.aborted);
    }

    async function fastListedVenues({ neighborhoods, priceMax, wine, sports, signal } = {}) {
        if (await pauseForTest(signal)) return [];
        const expanded = expand(neighborhoods || []);
        const slugs = expanded.recognized ? expanded.slugs : [];
        const schema = await venueSchema();
        const query = async (withPrice) => {
            const values = [];
            const bind = value => { values.push(value); return '$' + values.length; };
            const where = ['v.is_active IS TRUE', visibleDiscoveryHotSQL('v', schema)];
            if (slugs.length) where.push(`v.neighborhood_slug = ANY(${bind(slugs)}::text[])`);
            if (withPrice && priceMax) where.push(`v.price_level BETWEEN 1 AND ${bind(priceMax)}`);
            if (wine) where.push(`(lower(COALESCE(v.category,'')) LIKE '%wine%' OR lower(COALESCE(v.type,'')) LIKE '%wine%' OR lower(COALESCE(v.name,'')) LIKE '%wine bar%')`);
            if (sports) where.push(sportsBarSQL());
            return boundedQuery(`SELECT v.id, v.slug, v.name, v.type, v.cuisine, v.category, v.neighborhood, v.neighborhood_slug, v.city, v.address, v.price_level, v.short_desc, v.lat, v.lng, v.hours_display, v.review_count
                FROM venues v WHERE ${where.join(' AND ')}
                ORDER BY v.price_level ASC NULLS LAST, COALESCE(v.review_count, 0) DESC, v.id
                LIMIT 8`, values, signal);
        };
        const read = async (withPrice) => {
            try { return (await query(withPrice)).rows; }
            catch (err) {
                if (err && (err.code === 'ABORT_ERR' || err.name === 'AbortError')) return [];
                throw err;
            }
        };
        const started = Date.now();
        let rows = [];
        try { rows = await read(true); } catch (_) { rows = []; }
        console.info('[concierge-v2] fallback step=priced_neighborhood ms=%d rows=%d', Date.now() - started, rows.length);
        if (!rows.length && priceMax && !(signal && signal.aborted)) {
            const again = Date.now();
            try { rows = await read(false); } catch (_) { rows = []; }
            console.info('[concierge-v2] fallback step=neighborhood_any_price ms=%d rows=%d', Date.now() - again, rows.length);
        }
        return rows;
    }

    let venueFlight = null;
    async function searchVenues(raw = {}, opts = {}) {
        if (venueFlight) {
            console.info('[concierge-v2] fallback step=shared_search');
            return venueFlight;
        }
        venueFlight = searchVenuesBody(raw, opts).finally(() => { venueFlight = null; });
        return venueFlight;
    }
    async function searchVenuesBody(raw = {}, { relaxable = true } = {}) {
        const args = raw && typeof raw === 'object' ? raw : {};
        if (await pauseForTest(args.signal)) return { cards: [], venues: [], relaxed: [], unrecognized: [], note: '', needs_location: false };
        const at = now();
        const plan = planRetrieval({ ...args, venue_type: VENUE_TYPES.includes(args.venue_type) ? args.venue_type : (args.venue_type || null) });
        const sharedParsed = parseQuery(typeof args.query_text === 'string' ? args.query_text : '');
        if (!plan.areas.length && sharedParsed.neighborhoods.length) plan.areas = sharedParsed.neighborhoods.slice(0, 6);
        if (!plan.foodCuisines.length && sharedParsed.cuisines.length) plan.foodCuisines = sharedParsed.cuisines.slice();
        if (sharedParsed.venueType === 'sports_bar') { plan.venueType = 'bar'; plan.sportsBar = true; }
        else if (sharedParsed.venueType === 'wine_bar') plan.venueType = 'wine_bar';
        if (!plan.venueType && sharedParsed.venueType && VENUE_TYPES.includes(sharedParsed.venueType)) plan.venueType = sharedParsed.venueType;
        if (!VENUE_TYPES.includes(plan.venueType)) plan.venueType = VENUE_TYPES.includes(args.venue_type) ? args.venue_type : plan.venueType;
        if (plan.venueType && !VENUE_TYPES.includes(plan.venueType)) plan.venueType = null;
        const { ignored } = areaList(args.neighborhoods);
        const exclude = ids(args.exclude_ids, 40);
        const limit = Math.min(MAX_RESULTS, Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 6);
        const sort = ['best', 'distance', 'community_score'].includes(args.sort) ? args.sort : 'best';
        const openAt = typeof args.open_at === 'string' ? args.open_at : null;
        const missingLocation = (args.near_me === true || plan.nearMe) && !origin && !(args.near_venue_id) && !(page && page.type === 'venue');
        const from = (!missingLocation && (args.near_me || plan.nearMe || args.near_venue_id || sort === 'distance')) ? await originFor({ ...args, near_me: args.near_me === true || plan.nearMe }) : null;
        const radius = Number.isFinite(args.radius_miles) && args.radius_miles > 0 ? Math.min(args.radius_miles, 10) : 1.5;
        let profileOk = true;
        const fetchLimit = 24;
        function stages(usePrice) {
            const typeName = plan.venueType;
            const list = [];
            if (plan.softTokens.length) list.push({ type: typeName ? 'strict' : 'none', areas: plan.areas, soft: true, price: usePrice, relax: [] });
            list.push({
                type: typeName ? 'strict' : 'none', areas: plan.areas, soft: false, price: usePrice,
                relax: plan.softTokens.length ? ['query_text', 'vibes'] : (plan.nonsense ? ['category'] : []),
                note: plan.nonsense ? 'I did not catch a specific place or cuisine, so these are well-listed Boston spots. Tell me a neighborhood, cuisine, or vibe to narrow it.' : ''
            });
            if (typeName && !args.strict_type) list.push({ type: 'family', areas: plan.areas, soft: false, price: usePrice, relax: ['venue_type'] });
            if (typeName && plan.areas.length && !plan.sportsBar && !args.strict_type) list.push({ type: 'none', areas: plan.areas, soft: false, price: usePrice, relax: ['venue_type'], note: 'Nothing matched that exact place type in ' + plan.areas.join(', ') + ', so these are other spots there.' });
            if (plan.areas.length) {
                const peers = regionPeers(plan.areas);
                const peerNames = peers.recognized ? peers.matches.map(item => item.name).filter(name => name && name !== 'Boston') : [];
                if (peerNames.length && !args.local_only) list.push({ type: typeName ? 'family' : 'none', areas: peerNames, soft: false, price: usePrice, relax: ['neighborhood'], note: 'Nothing in ' + plan.areas.join(', ') + ' matched, so I widened this to nearby areas.' });
                // The all-Boston price stages scan every active venue. A named neighborhood
                // already has a local pass; the citywide price pass is the 17s query on prod.
                if (!usePrice && !args.local_only) list.push({ type: typeName ? 'family' : 'none', areas: [], soft: false, price: usePrice, relax: ['neighborhood'], note: 'Nothing in ' + plan.areas.join(', ') + ' matched, so I widened this to Greater Boston.' });
            }
            if (!plan.foodCuisines.length && !(usePrice && plan.areas.length) && !args.local_only) {
                list.push({ type: 'none', areas: [], soft: false, price: usePrice, relax: ['category'], note: plan.nonsense ? 'I did not catch a specific place or cuisine, so these are well-listed Boston spots. Tell me a neighborhood, cuisine, or vibe to narrow it.' : '' });
            }
            return list;
        }
        async function fetchStage(spec) {
            const values = [];
            const bind = v => { values.push(v); return '$' + values.length; };
            const textMatch = (term) => {
                const parts = [`${SEARCH_FTS} @@ plainto_tsquery('simple', ${bind(term)})`, `${SEARCH_HAY} ILIKE ${bind(like(term))}`];
                return '(' + parts.join(' OR ') + ')';
            };
            const where = [availableVenueSQL('v'), visibleDiscoveryHotSQL('v', await venueSchema())];
            if (spec.areas && spec.areas.length) {
                const expanded = expand(spec.areas);
                if (expanded.recognized) where.push(venuePredicateSQL('v', expanded, bind));
            }
            if (plan.foodCuisines.length) {
                const c = bind(plan.foodCuisines.map(like));
                const food = [`lower(COALESCE(v.cuisine,'')) ILIKE ANY(${c})`, `lower(COALESCE(v.name,'')) ILIKE ANY(${c})`, `lower(COALESCE(v.category,'')) ILIKE ANY(${c})`, `lower(COALESCE(v.tags::text,'')) ILIKE ANY(${c})`];
                if (profileOk) food.push(`${SEARCH_PROFILE} ILIKE ANY(${c})`);
                where.push('(' + food.join(' OR ') + ')');
            }
            if (spec.soft && plan.softTokens.length) where.push('(' + plan.softTokens.map(textMatch).join(' OR ') + ')');
            const typeSQL = spec.type === 'strict' ? aliasedTypeSQL(plan.venueType, 'v') : spec.type === 'family' ? venueTypeFamilySQL(plan.venueType, 'v') : null;
            if (plan.sportsBar) where.push(sportsBarSQL());
            if (typeSQL) where.push(typeSQL);
            if (spec.price && plan.priceMax) where.push(`${reviewedPriceColumnSQL('v')} <= ${bind(plan.priceMax)}`);
            if (exclude.length) where.push(`NOT (v.id::text = ANY(${bind(exclude)}::text[]))`);
            let distanceSQL = 'NULL::numeric';
            if (from) {
                const la = bind(from.lat), ln = bind(from.lng);
                distanceSQL = `(3958.8 * 2 * asin(sqrt(power(sin(radians((v.lat::float8 - ${la}::float8) / 2)), 2) + cos(radians(${la}::float8)) * cos(radians(v.lat::float8)) * power(sin(radians((v.lng::float8 - ${ln}::float8) / 2)), 2))))`;
                where.push('v.lat IS NOT NULL AND v.lng IS NOT NULL');
                if (args.near_me || args.near_venue_id || plan.nearMe) where.push(`${distanceSQL} <= ${bind(radius)}::float8`);
            }
            const order = () => 'COALESCE(v.review_count, 0) DESC, v.id';
            const started = Date.now();
            try {
                const rows = await runVenueQuery(where, values, order, fetchLimit, distanceSQL, profileOk ? SEARCH_EXTRAS : '', args.signal);
                console.info('[concierge-v2] fallback step=venue_stage ms=%d rows=%d price=%s', Date.now() - started, rows.length, spec.price ? '1' : '0');
                return rows;
            } catch (err) {
                if (profileOk && err && err.code === '42703') {
                    profileOk = false;
                    return fetchStage(spec);
                }
                throw err;
            }
        }
        async function runStages(usePrice) {
            const relaxed = [];
            let note = '';
            let rows = [];
            for (const spec of stages(usePrice)) {
                if (aborted(args.signal)) break;
                rows = await fetchStage(spec);
                if (rows.length) {
                    for (const label of spec.relax || []) if (!relaxed.includes(label)) relaxed.push(label);
                    if (spec.note && (spec.relax || []).length) note = spec.note;
                    break;
                }
            }
            return { rows, relaxed, note };
        }
        let pricesReviewed = false;
        if (plan.priceMax) {
            const probeStarted = Date.now();
            try {
                const schema = await venueSchema();
                if (schema.field_provenance) {
                    const probe = await boundedQuery(`SELECT 1 AS ok FROM venues v WHERE v.price_level BETWEEN 1 AND 4 AND (v.field_provenance->'price_level'->>'status') = 'reviewed' LIMIT 1`, [], args.signal);
                    pricesReviewed = probe.rows.length > 0;
                }
            } catch (err) {
                if (err && (err.code === 'ABORT_ERR' || err.name === 'AbortError')) throw err;
                pricesReviewed = false;
            }
            console.info('[concierge-v2] fallback step=reviewed_probe ms=%d rows=%d', Date.now() - probeStarted, pricesReviewed ? 1 : 0);
        }
        let unverifiedPrice = false;
        let found;
        if (plan.priceMax && !pricesReviewed) {
            console.info('[concierge-v2] fallback step=skip_price reason=no_reviewed_price');
            found = await runStages(false);
            unverifiedPrice = true;
            if (args.price_required) {
                found.rows = found.rows.filter(row => {
                    const level = Number(row.price_level);
                    return Number.isInteger(level) && level >= 1 && level <= plan.priceMax;
                });
            }
            if (found.rows.length) found.note = guest.unverifiedPriceNote();
        } else {
            found = await runStages(Boolean(plan.priceMax));
            if (!found.rows.length && plan.priceMax && relaxable !== false && !aborted(args.signal)) {
                found = await runStages(false);
                if (found.rows.length) {
                    found.relaxed.push('price');
                    found.note = guest.relaxedPriceNote();
                }
            }
        }
        let rows = found.rows;
        const distanceSort = Boolean(from) && (sort === 'distance' || args.near_me || args.near_venue_id || plan.nearMe);
        const sortRows = list => list.sort((a, b) => {
            if (unverifiedPrice && plan.priceMax) {
                const priceOf = row => {
                    const level = Number(row.price_level);
                    return Number.isInteger(level) && level >= 1 && level <= 4 ? level : 9;
                };
                const priced = priceOf(a) - priceOf(b);
                if (priced) return priced;
            }
            if (distanceSort && a.distance_mi != null && b.distance_mi != null && a.distance_mi !== b.distance_mi) return Number(a.distance_mi) - Number(b.distance_mi);
            if (!distanceSort && sort === 'community_score') {
                const delta = (Number(b.community_score) || -1) - (Number(a.community_score) || -1);
                if (delta) return delta;
            }
            const delta = scoreRow(b, plan) - scoreRow(a, plan);
            if (delta) return delta;
            const name = String(a.name || '').localeCompare(String(b.name || ''));
            return name || String(a.id).localeCompare(String(b.id));
        });
        let note = found.note || '';
        const when = checkTime(plan.open, openAt, at);
        if (when) {
            const timed = applyOpenWindow(rows, when);
            const open = timed.rows.filter(row => isOpenAt(row.hours_json, row.hours_display, when) === true);
            const rest = timed.rows.filter(row => isOpenAt(row.hours_json, row.hours_display, when) !== true);
            rows = open.length ? [...sortRows(open), ...sortRows(rest)] : sortRows(timed.rows);
            note = [note, timed.note].filter(Boolean).join(' ');
        } else rows = sortRows(rows);
        if (!rows.length && typeof args.query_text === 'string' && args.query_text.trim()) {
            try {
                const recalled = await sharedSearch(pool, { q: plan.sportsBar ? ('sports bar ' + (plan.areas[0] || '')).trim() : args.query_text, limit, allowLlm: false });
                const wanted = (recalled.venues || []).map(venue => venue.id).filter(id => typeof id === 'string' && UUID.test(id) && !exclude.includes(id.toLowerCase()));
                if (wanted.length) {
                    rows = await runVenueQuery([availableVenueSQL('v'), visibleDiscoveryHotSQL('v', await venueSchema()), 'v.id::text = ANY($1::text[])'], [wanted], () => 'v.id', wanted.length, 'NULL::numeric', '', args.signal);
                    const order = new Map(wanted.map((id, index) => [id.toLowerCase(), index]));
                    rows.sort((a, b) => (order.get(String(a.id).toLowerCase()) ?? 99) - (order.get(String(b.id).toLowerCase()) ?? 99));
                    note = note || 'These are the closest SceneLink matches.';
                }
            } catch (_) {}
        }
        if (missingLocation) note = ['Share your location or name a neighborhood and I’ll sort these closer to you. Here are strong picks in the meantime.', note].filter(Boolean).join(' ');
        if (args.near_garden || /\btd\s+garden\b/i.test(String(args.query_text || ''))) rows = keepNearGarden(rows);
        rows = dedupeVenueRows(rows).slice(0, limit);
        const cards = rows.map(r => {
            const card = venueCard(r, { now: at, origin });
            if (unverifiedPrice) {
                const level = Number(r.price_level);
                if (card.price_level == null && Number.isInteger(level) && level >= 1 && level <= 4) {
                    card.price_level = level;
                    card.price_label = '$'.repeat(level);
                }
            }
            return card;
        });
        if (!cards.length && args.strict_type && args.broaden_if_empty && !args._broadened) {
            const broad = await searchVenuesBody({ ...args, strict_type: false, broaden_if_empty: false, _broadened: true }, { relaxable });
            if (broad.cards.length) {
                broad.note = args.broaden_note || broad.note;
                broad.relaxed = [...new Set([...(broad.relaxed || []), 'venue_type'])];
                return broad;
            }
        }
        return { cards, venues: cards.map(venueFacts), relaxed: found.relaxed, unrecognized: ignored, note, needs_location: missingLocation, origin: from ? from.from : null };
    }

    async function getVenueDetails(raw = {}) {
        const id = typeof raw.venue_id === 'string' && UUID.test(raw.venue_id) ? raw.venue_id : null;
        if (!id) return { found: false, cards: [] };
        const rows = await runVenueQuery([availableVenueSQL('v'), directReadableVenueSQL('v', await venueSchema()), 'v.id = $1'], [id], () => 'v.id', 1, 'NULL::numeric');
        if (!rows.length) return { found: false, cards: [] };
        const card = venueCard(rows[0], { now: now(), origin });
        let events = [];
        try {
            const r = await pool.query(`SELECT e.id FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE e.venue_id = $1 AND ${PUBLIC_EVENT()} AND ${require('./event-calendar').EVENT_STILL_LISTED_SQL} ORDER BY e.date, e.start_time NULLS LAST LIMIT 20`, [id]);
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
        const asked = (clip(args.user_message || '', 240) + ' ' + clip(args.query_text || '', 80)).toLowerCase();
        const w = args.window;
        const date = typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : null;
        if (/\bthis\s+week\b/.test(asked)) intent.eventWindow = { kind: 'week' };
        else if (w === 'today' || w === 'tonight') intent.eventWindow = { kind: 'today' };
        else if (w === 'weekend') intent.eventWindow = { kind: 'weekend' };
        else if (w === 'week') intent.eventWindow = { kind: 'week' };
        else if (w === 'date' && date) intent.eventWindow = { kind: 'date', date };
        intent.eventKinds = terms(args.kinds).filter(k => EVENT_KINDS.includes(k));
        const { areas, ignored } = areaList(args.neighborhoods);
        intent.neighborhoods = areas.map(a => a.toLowerCase());
        const venue = clip(args.venue_name || '', 120);
        if (venue) intent.venueName = venue;
        const text = clip(args.query_text || '', 80).toLowerCase();
        const stop = new Set(['this', 'week', 'playing', 'game', 'games', 'tonight', 'today', 'there', 'what', 'when', 'where', 'boston', 'celtics', 'bruins', 'patriots']);
        const words = text.split(/[^a-z0-9]+/).filter(word => word.length > 3 && !stop.has(word));
        const teams = ['celtics', 'bruins', 'patriots'].filter(name => new RegExp('\\b' + name + '\\b').test(asked));
        if (/\bred sox\b/.test(asked)) teams.push('red sox');
        if (teams.length) {
            intent.eventKinds = [];
            intent.neighborhoods = [];
        }
        intent.titleWords = [...new Set([...teams, ...words])].slice(0, 4);
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());
        let rows = collapseSameDayShowtimes(await queryConciergeEvents(pool, intent, intent.titleWords.length ? 24 : 50, { today }));
        if (intent.titleWords.length && !rows.length) {
            const broad = { ...intent, titleWords: [] };
            rows = collapseSameDayShowtimes(await queryConciergeEvents(pool, broad, 50, { today }));
        }
        if (intent.titleWords.length) {
            const hit = rows.filter(event => {
                const blob = [event.title, event.category, event.venue_name].join(' ').toLowerCase();
                return intent.titleWords.every(word => blob.includes(word));
            });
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
        // Personalization off: saved lists and plans are personal data and are never loaded for the AI.
        if (!personalize) return { available: false, lists: [], plans: [] };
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
        const rows = await runVenueQuery([availableVenueSQL('v'), visibleDiscoveryHotSQL('v', await venueSchema()), 'v.id::text = ANY($1::text[])'], [wanted], () => 'v.id', wanted.length, 'NULL::numeric');
        const order = new Map(wanted.map((id, index) => [id.toLowerCase(), index]));
        rows.sort((a, b) => (order.get(String(a.id).toLowerCase()) ?? 99) - (order.get(String(b.id).toLowerCase()) ?? 99));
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

    return { searchVenues, fastListedVenues, getVenueDetails, searchEvents, whatsOpenTonight, getMySaved, getMyTaste, venuesByIds, knownVenueNames, signedIn: Boolean(user), hasLocation: Boolean(origin) };
}

module.exports = { createConciergeTools, cleanLocation, venueCard, eventCard, venueFacts, eventFacts, formatEventWhen, COMMUNITY_MIN_RANKINGS, VENUE_TYPES, SEARCH_FTS, SEARCH_HAY, dedupeVenueRows, neighborhoodLabel, keepNearGarden };
