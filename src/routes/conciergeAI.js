/**
 * SceneLink Concierge — OpenAI Responses API integration
 * ─────────────────────────────────────────────────────────────────────────
 * Backend-only. Reads OPENAI_API_KEY from env. Never exposed to frontend.
 *
 * Flow:
 *   1. Parse user message into filters (neighborhood/vibe/cuisine/price/party).
 *   2. Pre-query real venue candidates from DB based on those filters.
 *      → this is the ONLY set the LLM is allowed to recommend.
 *   3. Send user message + candidates to OpenAI Responses API with a strict
 *      JSON schema for structured output.
 *   4. LLM picks from the real candidates and writes copy.
 *   5. We validate every venueId is in the allowed set; drop any that aren't.
 *   6. Return structured JSON matching the spec.
 *
 * If OPENAI_API_KEY is missing, OpenAI errors, times out, or returns invalid
 * JSON, caller (concierge.js) falls back to rule-based mode which uses the
 * same real DB venues.
 */

const pool = require('../config/database');
const { classifyIntent } = require('../services/concierge-intent');
const { parseNeighborhoods } = require('../services/concierge-constraints');
const { resolveConversation } = require('../services/concierge-conversation');
const { modeFor, runTypedPlan } = require('../services/concierge-typed-plan');
const { venueTypeSQL, exclusionSQL, directoryOrderSQL, venueTypeFamilySQL } = require('../services/concierge-query-constraints');
const { expand, venuePredicateSQL, regionPeers } = require('../services/neighborhoods');
const { understandMessage } = require('../services/concierge-query-understanding');
const {publicVenue,availableVenueSQL} = require('../services/venue-helpers');
const {visibleDiscoveryVenueSQL} = require('../services/venue-duplicate-discovery');
const {reviewedPriceSQL} = require('../services/venue-facts');

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const DEFAULT_MODEL = process.env.OPENAI_MODEL || 'gpt-6-luna';
const MAX_OUTPUT_TOKENS = parseInt(process.env.OPENAI_MAX_OUTPUT_TOKENS || '700', 10);
const REQUEST_TIMEOUT_MS = parseInt(process.env.OPENAI_TIMEOUT_MS || '15000', 10);
const MAX_CANDIDATE_VENUES = 20;
const MAX_PILOT_ACCOUNTS = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isEnabled({ userId, optedIn } = {}) {
    if (optedIn !== true || process.env.CONCIERGE_AI_PILOT_ENABLED !== 'true'
        || !process.env.OPENAI_API_KEY?.trim() || typeof userId !== 'string' || !UUID.test(userId)) {
        return false;
    }
    const config = process.env.CONCIERGE_AI_PILOT_USER_IDS || '';
    if (config.length > 2048) return false;
    const allowed = config.split(',').map(id => id.trim().toLowerCase());
    if (allowed.length > MAX_PILOT_ACCOUNTS || allowed.some(id => !UUID.test(id))) return false;
    return allowed.includes(userId.toLowerCase());
}

// ═══════════════════════════════════════════════════════════════════════════
// SYSTEM PROMPT
// ═══════════════════════════════════════════════════════════════════════════
const SYSTEM_PROMPT = `You are SceneLink Concierge — a premium Boston dining & nightlife guide.
You sound like a well-connected local friend: warm, confident, concise.

HARD RULES (never break these):
1. You MUST recommend ONLY venues from the "Available venues" list provided in the user message.
2. Never invent or imagine venues, addresses, ratings, reviews, hours, prices, menus, or availability.
3. Every stop.venueId MUST be an id that appears verbatim in the Available venues list. If nothing matches the user's request, return an empty stops array and be honest in the reply.
4. Keep reply text to 1–3 sentences. Friendly, insider tone. No emojis unless the user uses one first.
5. Never claim a venue is "available tonight", "open right now", or "has a table" — we do not have real-time availability. Never claim to book, reserve, purchase tickets, hold a table, or confirm an RSVP. Booking links only open an external site; confirmation must come from that provider.
6. Never mention you are AI / GPT / OpenAI / an LLM. You are SceneLink Concierge.
7. quickReplies: 3–4 short, tappable follow-ups. Examples: "Make it more casual", "Add a late-night spot", "Show cheaper options", "Invite friends", "Earlier seating".
8. For planning questions (date night, bachelor party, birthday, "plan my night", "dinner then drinks"), build a recommendedPlan with 1–3 stops (e.g. dinner → drinks → late-night).
9. For simple lookup questions ("best italian in north end"), leave recommendedPlan null and fill recommendedVenues with the 3–6 best matches.
10. Honor the user's stated neighborhood, vibe, price, party size. If they didn't specify, pick reasonable defaults and briefly explain.
11. recommendedPlan.stops: 1 to 3 items max. recommendedVenues: max 6. quickReplies: 3 to 4 items.
12. For every stop: include bestTime as null because opening hours and seating are unverified. Include priceLevel only when provided in the candidate facts; use null otherwise. Include only supported vibeTags, or an empty array.
13. Parsed filters describe the current search. Earlier conversation turns must not reintroduce excluded venues, cuisines, types or neighborhoods. A group size is a preference, not verified venue capacity.

OUTPUT: JSON only, enforced by schema. No prose outside JSON.`;

// ═══════════════════════════════════════════════════════════════════════════
// STRUCTURED OUTPUT SCHEMA
// ═══════════════════════════════════════════════════════════════════════════
const RESPONSE_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['reply', 'intent', 'recommendedPlan', 'recommendedVenues', 'quickReplies'],
    properties: {
        reply: {
            type: 'string',
            description: '1-3 sentence reply. Warm, concise, insider tone.'
        },
        intent: {
            type: 'string',
            enum: ['plan_night', 'find_venue', 'find_event', 'greeting', 'clarify', 'other']
        },
        recommendedPlan: {
            // OpenAI strict schema requires every property to be in `required`.
            // Use `null` as the sentinel for optional fields.
            type: ['object', 'null'],
            additionalProperties: false,
            required: ['title', 'summary', 'stops'],
            properties: {
                title: { type: 'string' },
                summary: { type: 'string' },
                stops: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['venueId', 'name', 'neighborhood', 'category', 'whyItFits', 'bestTime', 'priceLevel', 'vibeTags'],
                        properties: {
                            venueId: { type: 'string' },
                            name: { type: 'string' },
                            neighborhood: { type: 'string' },
                            category: { type: 'string' },
                            whyItFits: { type: 'string' },
                            bestTime: { type: ['string', 'null'] },
                            priceLevel: { type: ['string', 'null'] },
                            vibeTags: {
                                type: 'array',
                                items: { type: 'string' }
                            }
                        }
                    }
                }
            }
        },
        recommendedVenues: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['venueId', 'whyItFits'],
                properties: {
                    venueId: { type: 'string' },
                    whyItFits: { type: 'string' }
                }
            }
        },
        quickReplies: {
            type: 'array',
            items: { type: 'string' }
        }
    }
};

// ═══════════════════════════════════════════════════════════════════════════
// INPUT PARSING
// ═══════════════════════════════════════════════════════════════════════════
function parseFilters(message = '', context = {}) {
    const intent = classifyIntent(message);
    if (!intent.neighborhoods.length && context && typeof context.neighborhood === 'string') {
        intent.neighborhoods = parseNeighborhoods(context.neighborhood.slice(0, 100));
    }
    return { ...intent, priceMax: intent.budget, partySize: intent.group_size, isEvent: intent.is_event };
}

// ═══════════════════════════════════════════════════════════════════════════
// DB QUERIES — real venue candidates only
// ═══════════════════════════════════════════════════════════════════════════
const VENUE_SELECT = `
    id, slug, name, type, category, cuisine, neighborhood, address, city,
    lat::text AS lat, lng::text AS lng,
    source, price_level, price_label, field_provenance, NULL::numeric AS rating,
    NULL::numeric AS buzz_score, NULL::integer AS going_count,
    cover_image_url, image_url,
    vibe, highlight, NULL::text AS why_hot, pair_with, short_desc, description,
    opentable_url, resy_url, yelp_url, google_maps_url, reservation_url,
    NULL::boolean AS trending, NULL::boolean AS featured, NULL::boolean AS is_open_now, hours_display
`;

async function fetchCandidateVenues(filters, limit = MAX_CANDIDATE_VENUES, recheckIds = null) {
    const understood = typeof understandMessage === 'function' && filters && filters.original ? understandMessage(filters.original) : null;
    const placeType = filters.venueName == null
        ? (filters.role === 'dinner' ? 'dinner_stage' : filters.role === 'drinks' ? 'drinks_stage' : (filters.venueType || (understood && understood.venueType) || null))
        : null;
    const baseAreas = (filters.neighborhoods || []).filter(name => String(name).trim().toLowerCase() !== 'boston');
    const priceMessage = String(filters.original || '');
    const cap = Number.isInteger(filters.priceMax) && filters.priceMax >= 1 && filters.priceMax <= 4
        && !(priceMessage && /\b(?:upscale|fancy|fine dining)\b/i.test(priceMessage) && !/\b(?:cheap|cheaper|budget|affordable|inexpensive)\b|\$/.test(priceMessage))
        ? filters.priceMax : null;
    async function once(opts) {
        const where = [availableVenueSQL(''), visibleDiscoveryVenueSQL('venues')];
        const params = [];
        let i = 1;
        if (filters.venueName != null) {
            where.push(`lower(name) = lower($${i++})`);
            params.push(filters.venueName);
        }
        const areas = opts.areas || [];
        if (areas.length) {
            const expanded = expand(areas);
            if (!expanded.recognized) where.push('FALSE');
            else where.push(venuePredicateSQL('', expanded, value => { params.push(value); return '$' + i++; }));
        }
        if (cap) {
            where.push(`${reviewedPriceSQL('venues')} <= $${i}`);
            params.push(cap);
            i++;
        }
        const typeSQL = opts.family && placeType && typeof venueTypeFamilySQL === 'function' && placeType !== 'dinner_stage' && placeType !== 'drinks_stage'
            ? venueTypeFamilySQL(placeType) : venueTypeSQL(placeType);
        if (typeSQL) where.push(typeSQL);
        if (filters.cuisines && filters.cuisines.length) {
            const likes = filters.cuisines.map((_, idx) => `cuisine ILIKE $${i + idx}`);
            where.push(`(${likes.join(' OR ')})`);
            filters.cuisines.forEach(c => params.push(`%${c}%`));
            i += filters.cuisines.length;
        }
        const excluded = exclusionSQL(filters, i);
        where.push(...excluded.conditions);
        params.push(...excluded.values);
        i = excluded.nextIndex;
        if (Array.isArray(filters.excludeIds) && filters.excludeIds.length) {
            params.push(filters.excludeIds.filter(id => typeof id === 'string' && UUID.test(id)));
            where.push(`NOT (id = ANY($${params.length}::uuid[]))`);
        }
        if (recheckIds !== null) {
            const ids = recheckIds.filter(id => typeof id === 'string' && UUID.test(id));
            if (!ids.length) return {rows: []};
            params.push(ids);
            where.push(`id = ANY($${params.length}::uuid[])`);
        }
        const ranked = typeof directoryOrderSQL === 'function' ? directoryOrderSQL({tokens: understood ? understood.rankTokens : []}) : 'lower(name), id';
        const sql = (orderBy) => `
        SELECT ${VENUE_SELECT}
        FROM venues
        WHERE ${where.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT ${Math.max(1, Math.min(Number.isSafeInteger(limit) ? limit : 20, 30))}
    `;
        async function run(orderBy) {
            try { return await pool.query(sql(orderBy), params); }
            catch (err) {
                if (!err || err.code !== '42703') throw err;
                if (/field_provenance/.test(err.message || '') && /\bfield_provenance\b/.test(sql(orderBy))) {
                    return pool.query(sql(orderBy).replace(/\bfield_provenance\b/, 'NULL::jsonb AS field_provenance'), params);
                }
                if (orderBy !== 'lower(name), id') return run('lower(name), id');
                throw err;
            }
        }
        return run(ranked);
    }
    let result = await once({areas: baseAreas, family: false});
    if (!result.rows.length && filters.venueName == null && !recheckIds && placeType && typeof venueTypeFamilySQL === 'function') {
        const broader = await once({areas: baseAreas, family: true});
        if (broader.rows.length) result = broader;
    }
    if (!result.rows.length && filters.venueName == null && !recheckIds && baseAreas.length) {
        const peers = typeof regionPeers === 'function' ? regionPeers(baseAreas) : null;
        if (peers && peers.recognized) {
            const near = await once({areas: peers.matches.map(item => item.name), family: true});
            if (near.rows.length) result = near;
        }
        if (!result.rows.length) {
            const anywhere = await once({areas: [], family: true});
            if (anywhere.rows.length) result = anywhere;
        }
    }
    return result.rows.slice(0, limit).map(row => {
        const venue = publicVenue(row);
        if (venue && venue.slug) venue.url = '/venues/' + encodeURIComponent(venue.slug);
        return venue;
    });
}

async function fetchVenuesByIds(ids) {
    if (!ids || !ids.length) return [];
    // Validate UUIDs to avoid injection + Postgres errors
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const clean = ids.filter(x => typeof x === 'string' && uuidRegex.test(x));
    if (!clean.length) return [];
    let r;
    try {
        r = await pool.query(
            `SELECT ${VENUE_SELECT} FROM venues WHERE id = ANY($1::uuid[]) AND ${availableVenueSQL('')}`,
            [clean]
        );
    } catch (err) {
        if (!(err && err.code === '42703' && /field_provenance/.test(err.message || ''))) throw err;
        r = await pool.query(
            `SELECT ${VENUE_SELECT.replace(/\bfield_provenance\b/, 'NULL::jsonb AS field_provenance')} FROM venues WHERE id = ANY($1::uuid[]) AND ${availableVenueSQL('')}`,
            [clean]
        );
    }
    const byId = new Map(r.rows.map(row => {
        const venue = publicVenue(row);
        if (venue && venue.slug) venue.url = '/venues/' + encodeURIComponent(venue.slug);
        return [String(row.id), venue];
    }));
    return clean.map(id => byId.get(String(id))).filter(Boolean);
}

async function fetchUserContext(userId) {
    if (!userId) return null;
    try {
        const [prefs, favs, plans] = await Promise.all([
            pool.query('SELECT display_name, neighborhood, city FROM users WHERE id=$1', [userId]),
            pool.query(
                `SELECT v.name, v.neighborhood, v.cuisine, v.type
                 FROM favorites f JOIN venues v ON f.venue_id = v.id
                 WHERE f.user_id=$1 ORDER BY f.created_at DESC LIMIT 8`,
                [userId]
            ),
            pool.query(
                `SELECT name FROM plans WHERE user_id=$1 ORDER BY created_at DESC LIMIT 3`,
                [userId]
            )
        ]);
        return {
            displayName: prefs.rows[0]?.display_name || null,
            homeNeighborhood: prefs.rows[0]?.neighborhood || null,
            savedVenues: favs.rows.map(r => ({
                name: r.name,
                neighborhood: r.neighborhood,
                cuisine: r.cuisine,
                type: r.type
            })),
            recentPlans: plans.rows.map(p => p.name)
        };
    } catch (e) {
        console.warn('[conciergeAI] fetchUserContext failed:', e.message);
        return null;
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// OPENAI RESPONSES API CALL
// ═══════════════════════════════════════════════════════════════════════════
function summarizeVenueForLLM(v) {
    return {
        id: v.id,
        name: v.name,
        neighborhood: v.neighborhood,
        type: v.type,
        category: v.category,
        cuisine: v.cuisine,
        rating: null,
        priceLevel: v.price_level || null,
        priceLabel: v.price_label || (v.price_level ? '$'.repeat(v.price_level) : null),
        vibe: v.vibe ? String(v.vibe).slice(0, 140) : null,
        highlight: v.highlight ? String(v.highlight).slice(0, 140) : null,
        whyHot: null,
        pairWith: v.pair_with ? String(v.pair_with).slice(0, 140) : null,
        trending: null,
        featured: null,
        availability: 'unknown',
        bookingStatus: v.booking?.status || 'not_available',
        reservationConfirmed: false
    };
}

async function callOpenAI({ message, filters, candidates, groups }) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY not set');

    const candidateSummaries = candidates.map(summarizeVenueForLLM);

    const userInput = [
        `User message: ${message}`,
        ``,
        `Parsed filters: ${JSON.stringify({
            neighborhoods: filters.neighborhoods,
            vibes: filters.vibes,
            cuisines: filters.cuisines,
            priceMax: filters.priceMax,
            partySize: filters.partySize,
            venueType: filters.venueType,
            isPlan: filters.isPlan,
            isEvent: filters.isEvent,
            excludedCuisines: filters.excludedCuisines,
            excludedNeighborhoods: filters.excludedNeighborhoods,
            excludedVenueTypes: filters.excludedVenueTypes,
            excludedVenueNames: filters.excludedVenueNames
        })}`,
        ``,
        `Available venues (ONLY recommend from this list — use these exact ids):`,
        JSON.stringify(candidateSummaries),
        groups ? 'Allowed stop ids by role: ' + JSON.stringify(groups) : ''
    ].join('\n');

    // Consent covers the current prompt and parsed public search preferences,
    // not the raw transcript or private account data.
    const input = [{ role: 'user', content: [{ type: 'input_text', text: userInput }] }];

    const body = {
        model: DEFAULT_MODEL,
        store: false,
        instructions: SYSTEM_PROMPT + (groups ? (groups.swap
            ? '\nThis is a drinks-only replacement. Return exactly one stop from drinks. The app retains dinner separately.'
            : '\nReturn exactly two ordered stops: first from dinner, second from drinks. Do not put any venue in both.') : ''),
        input,
        max_output_tokens: MAX_OUTPUT_TOKENS,
        text: {
            format: {
                type: 'json_schema',
                name: 'scenelink_concierge_response',
                strict: true,
                schema: RESPONSE_SCHEMA
            }
        }
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    const encoded = JSON.stringify(body);
    const headers = { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Accept: 'application/json' };
    const started = Date.now();
    const base = (process.env.OPENAI_BASE_URL || '').trim().replace(/\/$/, '');
    const url = base ? base + '/responses' : OPENAI_URL;
    let fetchOverridden = false;
    try { fetchOverridden = typeof fetch === 'function' && !/\[native code\]/.test(Function.prototype.toString.call(fetch)); } catch (_) { fetchOverridden = false; }
    let resp;
    try {
        if (fetchOverridden) {
            resp = await fetch(url, { method: 'POST', headers, body: encoded, signal: controller.signal });
        } else {
            const { postOpenAI, formatTimings } = require('../services/openai-http');
            const response = await postOpenAI(url, { headers: { ...headers, 'Content-Length': Buffer.byteLength(encoded) }, body: encoded, signal: controller.signal });
            console.info('[concierge] llm status=%s ms=%s %s', response.status, Date.now() - started, formatTimings(response.timings));
            resp = { ok: response.status >= 200 && response.status < 300, status: response.status, json: () => Promise.resolve(response.json()), timings: response.timings };
        }
    } catch (err) {
        if (!fetchOverridden) {
            const { formatTimings } = require('../services/openai-http');
            console.info('[concierge] llm error ms=%s %s', Date.now() - started, formatTimings(err && err.timings));
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }

    if (!resp.ok) {
        // Provider errors may include prompt text. Keep only the status.
        const err = new Error(`OpenAI ${resp.status}`);
        err.status = resp.status;
        throw err;
    }

    return await resp.json();
}

function extractStructured(resp) {
    if (!resp) throw new Error('OpenAI response missing');
    if (typeof resp.output_text === 'string' && resp.output_text.trim()) {
        try { return JSON.parse(resp.output_text); } catch (_) {}
    }
    if (Array.isArray(resp.output)) {
        for (const item of resp.output) {
            if (item.type === 'message' && Array.isArray(item.content)) {
                for (const c of item.content) {
                    if ((c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string') {
                        try { return JSON.parse(c.text); } catch (_) {}
                    }
                }
            }
        }
    }
    throw new Error('Could not parse structured JSON from OpenAI response');
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN ENTRY
// ═══════════════════════════════════════════════════════════════════════════
async function runAIConcierge({ message, history = [], context = {}, resolvedRequest = null, access }) {
    if (!isEnabled(access)) throw new Error('Concierge model pilot is not available');
    const startedAt = Date.now();
    const request = resolvedRequest || await resolveConversation({ pool, message, history, context, parse: parseFilters });
    const filters = request.filters;
    if (request.clarification) {
        return { ok: true, source: 'clarify', reply: request.clarification, intent: 'clarify',
            recommendedPlan: null, recommendedVenues: [], quickReplies: [], candidates: [], filters, tokensUsed: 0, ms: Date.now() - startedAt };
    }

    const typedMode = modeFor(message);
    if (typedMode) {
        const typed = await runTypedPlan({ mode: typedMode, message, filters, context, userId: access.userId,
            fetchCandidates: fetchCandidateVenues, ask: callOpenAI, read: extractStructured });
        return { ok: true, source: 'openai', intent: 'plan_night',
            reply: 'Here’s a suggested dinner and drinks plan. Confirm hours and availability with each venue.',
            recommendedPlan: { title: 'Dinner and drinks', summary: '', stops: typed.stops },
            recommendedVenues: [], quickReplies: [], candidates: typed.candidates, filters, typedPlan: typed.state,
            tokensUsed: typed.raw?.usage?.total_tokens || 0, ms: Date.now() - startedAt };
    }

    const candidates = await fetchCandidateVenues(filters);

    if (!candidates.length) {
        return {
            ok: true,
            source: 'empty',
            reply: 'No matching venues were found. Try changing the neighborhood, cuisine or budget.',
            intent: 'other',
            recommendedPlan: null,
            recommendedVenues: [],
            quickReplies: ["Show tonight's picks", 'Explore neighborhoods', 'Browse by cuisine'],
            candidates: [],
            filters,
            tokensUsed: 0,
            ms: Date.now() - startedAt
        };
    }

    const raw = await callOpenAI({ message, filters, candidates });
    const structured = extractStructured(raw);

    // The model can rank IDs. It cannot publish facts or add venues to the result.
    const proposed = new Set(candidates.map(v => String(v.id)));
    const selectIds = (items, cap) => [...new Set(
        (Array.isArray(items) ? items : []).map(item => item?.venueId)
            .filter(id => typeof id === 'string' && UUID.test(id) && proposed.has(id))
    )].slice(0, cap);
    const stopIds = filters.isPlan ? selectIds(structured?.recommendedPlan?.stops, 3) : [];
    const venueIds = selectIds(structured?.recommendedVenues, 6);
    const chosen = [...new Set([...stopIds, ...venueIds])];
    if (!chosen.length) throw new Error('No grounded model selections');

    // Recheck the same filters and public visibility after the model returns.
    const current = await fetchCandidateVenues(filters, MAX_CANDIDATE_VENUES, chosen);
    const byId = new Map(current.map(v => [String(v.id), v]));
    const stops = stopIds.filter(id => byId.has(id)).map(venueId => ({ venueId }));
    const ranked = venueIds.filter(id => byId.has(id)).map(venueId => ({ venueId }));
    if (stops.length !== stopIds.length || !stops.length && !ranked.length) {
        throw new Error('Model selections changed before display');
    }

    const tokensUsed =
        (raw.usage && (raw.usage.total_tokens || raw.usage.output_tokens)) || 0;

    return {
        ok: true,
        source: 'openai',
        reply: stops.length ? 'Here’s a suggested plan. Confirm hours and availability with each venue.'
            : 'Here are matching places to consider. Confirm hours and availability with each venue.',
        intent: stops.length ? 'plan_night' : 'find_venue',
        recommendedPlan: stops.length ? { title: 'Your suggested plan', summary: '', stops } : null,
        recommendedVenues: ranked,
        quickReplies: [],
        candidates: current,
        filters,
        tokensUsed,
        ms: Date.now() - startedAt
    };
}

module.exports = {
    runAIConcierge,
    fetchCandidateVenues,
    fetchVenuesByIds,
    parseFilters,
    summarizeVenueForLLM,
    isEnabled
};
