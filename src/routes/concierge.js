/**
 * SceneLink AI Concierge Backend
 * 
 * Intent classifier + real database queries + structured response.
 * Endpoint: POST /api/concierge
 * Request: { message, session_id, context }
 * Response: { response, venues, events, actions, intent, confidence }
 * 
 * This is a deterministic rule-based classifier (no external AI API required).
 * Can be upgraded later to call OpenAI/Claude/etc. by swapping generateResponse().
 */

const express = require('express');
const pool = require('../config/database');
const analyticsWrites = require('../services/analytics-writes');
const { classifyIntent } = require('../services/concierge-intent');
const { resolveConversation, searchContextFor } = require('../services/concierge-conversation');
const { venueTypeSQL, exclusionSQL, directoryOrderSQL, venueTypeFamilySQL } = require('../services/concierge-query-constraints');
const {publicVenue,availableVenueSQL} = require('../services/venue-helpers');
const {visibleDiscoveryVenueSQL, discoverySchema, directReadableVenueSQL} = require('../services/venue-duplicate-discovery');
const {reviewedPriceSQL} = require('../services/venue-facts');
const {selectByListedHours, partitionListedHours} = require('../services/opening-hours');
const {understandMessage} = require('../services/concierge-query-understanding');
const { queryConciergeEvents } = require('../services/concierge-event-search');
const { optionalAuth } = require('../middleware/auth');
const { runAIConcierge, isEnabled: aiEnabled } = require('./conciergeAI');
const { modeFor } = require('../services/concierge-typed-plan');
const { publicLlmEnabled, runToolConcierge } = require('../services/concierge-llm');
const { groupEventSlots } = require('../services/event-grouping');
const { PUBLIC_EVENT, EVENT_COLUMNS, publicEvent } = require('../launch/events');
const { parseNeighborhoods } = require('../services/concierge-constraints');
const { expand, venuePredicateSQL, regionPeers } = require('../services/neighborhoods');
const areas = require('../services/concierge-areas');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,200}$/;
const NEARBY_RE = /\b(near(by)?|around( here)?|close( by)?|this (area|place|neighborhood|spot)|walking distance|walk(able)?|before|after|here|same area)\b/i;

// Page context is a pointer only (type + id/slug/name). Every fact used is
// re-read from the database, so a client cannot inject venue or event details.
async function resolvePage(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    try {
        if (raw.type === 'venue' && (UUID_RE.test(String(raw.id || '')) || SLUG_RE.test(String(raw.slug || '')))) {
            const r = await pool.query(`SELECT v.id, v.slug, v.name, v.neighborhood FROM venues v
                WHERE (v.id::text = $1 OR v.slug = $2) AND ${availableVenueSQL('v')} AND ${directReadableVenueSQL('v', await discoverySchema(pool).catch(() => null))} LIMIT 1`,
                [UUID_RE.test(String(raw.id || '')) ? String(raw.id) : '', SLUG_RE.test(String(raw.slug || '')) ? String(raw.slug) : '']);
            const v = r.rows[0];
            return v ? { type: 'venue', id: v.id, slug: v.slug, name: v.name, neighborhood: v.neighborhood || null } : null;
        }
        if (raw.type === 'event' && UUID_RE.test(String(raw.id || ''))) {
            const r = await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE e.id=$1 AND ${PUBLIC_EVENT()}`, [String(raw.id)]);
            const e = r.rows[0] && publicEvent(r.rows[0]);
            return e ? { type: 'event', id: e.id, title: e.title, venue_name: e.venue_name || null, neighborhood: e.venue_neighborhood || null, date: e.date } : null;
        }
        if (raw.type === 'neighborhood' && typeof raw.name === 'string' && raw.name.trim() && raw.name.length <= 80) {
            const found = parseNeighborhoods(raw.name.trim());
            return found.length === 1 ? { type: 'neighborhood', name: found[0], neighborhood: found[0] } : null;
        }
    } catch (err) {
        console.warn('[concierge] page context unavailable');
    }
    return null;
}

function applyPageContext(intent, page, message) {
    if (!page || !intent || !Array.isArray(intent.neighborhoods) || intent.neighborhoods.length) return false;
    const area = page.neighborhood && parseNeighborhoods(String(page.neighborhood));
    if (!area || area.length !== 1 || area[0] === 'Boston') return false;
    if (page.type !== 'neighborhood' && !NEARBY_RE.test(message)) return false;
    intent.neighborhoods = [area[0]];
    if (intent.primary === 'help' || intent.primary === 'unknown') intent.primary = 'recommend';
    intent.is_help = false;
    return true;
}

const router = express.Router();
const { aiLimiter } = require('../middleware/rateLimits');

// ═════════════════════════════════════════════════════════════
// INTENT CLASSIFIER
// ═════════════════════════════════════════════════════════════
// ═════════════════════════════════════════════════════════════
// VENUE QUERY BUILDER
// ═════════════════════════════════════════════════════════════
async function queryVenues(intent, limit) {
    limit = limit || 5;
    const understood = typeof understandMessage === 'function' && intent && intent.original ? understandMessage(intent.original) : null;
    const rankTokens = understood ? understood.rankTokens : [];
    const placeType = intent.venueName == null ? (intent.venueType || (understood && understood.venueType) || null) : null;
    const baseAreas = (intent.neighborhoods || []).filter(name => String(name).trim().toLowerCase() !== 'boston');
    async function once(opts) {
        const conditions = [availableVenueSQL(''), visibleDiscoveryVenueSQL('venues')];
        const values = [];
        let i = 1;
        if (intent.venueName != null) {
            conditions.push(`lower(name) = lower($${i++})`);
            values.push(intent.venueName);
        }
        if (intent.cuisines.length) {
            const cs = intent.cuisines.map(function(c){ return '%' + c + '%'; });
            conditions.push(`(LOWER(cuisine) ILIKE ANY($${i}) OR LOWER(type) ILIKE ANY($${i}) OR LOWER(name) ILIKE ANY($${i}))`);
            values.push(cs);
            i++;
        }
        const placeConstraint = opts.family && placeType && typeof venueTypeFamilySQL === 'function'
            ? venueTypeFamilySQL(placeType) : venueTypeSQL(placeType);
        if (placeConstraint) conditions.push(placeConstraint);
        const areas = opts.areas || [];
        if (areas.length) {
            const expanded = expand(areas);
            if (!expanded.recognized) conditions.push('FALSE');
            else conditions.push(venuePredicateSQL('', expanded, value => { values.push(value); return '$' + i++; }));
        }
        const message = String(intent.original || '');
        const budget = intent.budget;
        const cap = Number.isInteger(budget) && budget >= 1 && budget <= 4
            && !(message && /\b(?:upscale|fancy|fine dining)\b/i.test(message) && !/\b(?:cheap|cheaper|budget|affordable|inexpensive)\b|\$/.test(message))
            ? budget : null;
        if (cap) {
            conditions.push(`${reviewedPriceSQL('venues')} <= $${i}`);
            values.push(cap);
            i++;
        }
        const excluded = exclusionSQL(intent, i);
        conditions.push(...excluded.conditions);
        values.push(...excluded.values);
        i = excluded.nextIndex;
        const whereClause = conditions.length ? ('WHERE ' + conditions.join(' AND ')) : '';
        const ranked = typeof directoryOrderSQL === 'function' ? directoryOrderSQL({tokens: rankTokens}) : 'lower(name), id';
        const sql = (mode, orderBy) => `
        SELECT id, slug, name, type, cuisine, category, neighborhood, city, address,
               source, ${mode === 'fast' ? 'field_provenance' : "to_jsonb(venues)->'field_provenance'"} AS field_provenance, NULL::numeric AS rating, price_level, NULL::numeric AS buzz_score, NULL::text AS why_hot, pair_with, short_desc, description,
               cover_image_url, image_url, reservation_url, opentable_url, resy_url, yelp_url,
               google_maps_url, lat, lng, NULL::boolean AS is_open_now, hours_display,
               ${mode === 'fast' ? 'hours_json' : "to_jsonb(venues)->'hours_json' AS hours_json"},
               NULL::boolean AS trending, NULL::boolean AS featured, NULL::integer AS going_count,
               ${mode === 'fast' ? 'vibe' : "to_jsonb(venues)->>'vibe' AS vibe"}, ${mode === 'fast' ? 'tags' : "to_jsonb(venues)->'tags' AS tags"}
        FROM venues
        ${whereClause}
        ORDER BY ${orderBy}
        LIMIT $${i}
    `;
        values.push(limit);
        async function run(mode, orderBy) {
            try { return await pool.query(sql(mode, orderBy), values); }
            catch (err) {
                if (!err || err.code !== '42703') throw err;
                if (orderBy !== 'lower(name), id') return run(mode, 'lower(name), id');
                if (mode !== 'compat') { queryVenues.listMode = 'compat'; return run('compat', 'lower(name), id'); }
                throw err;
            }
        }
        return run(queryVenues.listMode === 'compat' ? 'compat' : 'fast', ranked);
    }
    let broadenNote = '';
    let result = await once({areas: baseAreas, family: false});
    if (!result.rows.length && intent.venueName == null && placeType && typeof venueTypeFamilySQL === 'function') {
        const broader = await once({areas: baseAreas, family: true});
        if (broader.rows.length) { result = broader; broadenNote = 'I included closely related place types.'; }
    }
    if (!result.rows.length && intent.venueName == null && baseAreas.length) {
        const peers = typeof regionPeers === 'function' ? regionPeers(baseAreas) : null;
        if (peers && peers.recognized) {
            const near = await once({areas: peers.matches.map(item => item.name), family: true});
            if (near.rows.length) { result = near; broadenNote = 'Nothing in ' + baseAreas.join(', ') + ' matched, so I widened this to nearby areas.'; }
        }
        if (!result.rows.length) {
            const anywhere = await once({areas: [], family: true});
            if (anywhere.rows.length) { result = anywhere; broadenNote = 'Nothing in ' + baseAreas.join(', ') + ' matched, so I widened this to Greater Boston.'; }
        }
    }
    const timer = typeof partitionListedHours === 'function' ? partitionListedHours : (typeof selectByListedHours === 'function' ? selectByListedHours : null);
    const timed = timer ? timer(result.rows, intent && intent.times, new Date()) : {rows: result.rows, note: ''};
    if (intent && typeof intent === 'object') intent.hoursNote = [timed.note, broadenNote].filter(Boolean).join(' ');
    return timed.rows.map(row => {
        const copy = {...row};
        delete copy.hours_json;
        const venue = publicVenue(copy);
        if (venue && venue.slug) venue.url = '/venues/' + encodeURIComponent(venue.slug);
        return venue;
    });
}

// ═════════════════════════════════════════════════════════════
// EVENT QUERY
// ═════════════════════════════════════════════════════════════
async function queryEvents(intent, limit) {
    return queryConciergeEvents(pool, intent, limit || 5);
}

// ═════════════════════════════════════════════════════════════
// RESPONSE GENERATION
// ═════════════════════════════════════════════════════════════
function generateResponse(intent, venues, events) {
    if (intent.is_greeting) {
        return "Hi! I can help you explore Boston venues by neighborhood, cuisine and budget. Hours and table availability need confirmation with the venue.";
    }
    if (intent.is_help) {
        return "I can help you find the perfect Boston venue for any occasion. I can search stored venue information by cuisine and neighborhood, help you **plan a night with friends**, or **save venues** to your lists. Booking links open an external site; availability and reservations must be confirmed there. What are you in the mood for?";
    }

    // Build descriptive intro based on detected intent
    const parts = [];
    if (intent.cuisines.length) parts.push(intent.cuisines.map(cap).join('/'));
    const location = intent.neighborhoods.length
        ? 'in ' + intent.neighborhoods.map(capWords).join('/')
        : 'in Boston';
    const timing = intent.times.length
        ? (intent.times[0] === 'tonight' ? 'tonight' : intent.times[0] === 'weekend' ? 'this weekend' : intent.times[0])
        : '';

    if (intent.primary === 'event') {
        const when = intent.eventWindow?.kind === 'date' ? 'on ' + intent.eventWindow.date
            : intent.eventWindow?.kind === 'today' ? 'today'
            : intent.eventWindow?.kind === 'weekend' ? 'this weekend' : 'in the next seven days';
        if (!events.length) return `I don't see any reviewed events ${when} that match those filters. Try another date, area or event type.`;
        const s = events.length === 1 ? 'event' : 'events';
        return `${events.length} matching ${s} ${location} ${when}. Check the event's source for tickets and current details.`;
    }

    if (!venues.length) {
        return `I couldn't find exact matches for that. Try a different cuisine, neighborhood, or vibe — Availability and opening hours need confirmation with the venue.`;
    }

    const descParts = parts.length ? parts.join(' · ') + ' ' : '';
    let leadIn;
    if (intent.is_booking) {
        leadIn = `Here are ${descParts}spots ${location} to explore booking options${timing ? ' ' + timing : ''}:`;
    } else if (intent.primary === 'recommend') {
        leadIn = `${venues.length} matching ${descParts}spots ${location}${timing ? ' ' + timing : ''}:`;
    } else {
        leadIn = `Here's what I found:`;
    }
    if (intent.venueName == null && intent.venueType === 'cocktail_bar') {
        return `${venues.length} bar ${venues.length === 1 ? 'match' : 'matches'} ${location}. Cocktail menus aren't verified; check with the venue.`;
    }
    return timing || intent.group_size ? leadIn + ' Opening hours and space for your group need confirmation with the venue.' : leadIn;
}

// ═════════════════════════════════════════════════════════════
// SUGGESTED ACTIONS
// ═════════════════════════════════════════════════════════════
function generateActions(intent, venues) {
    const actions = [];
    if (intent.is_event) return [{ label: 'Browse events', type: 'link', href: 'events.html' }];
    if (!venues.length) {
        actions.push({ label: 'Browse all venues', type: 'link', href: 'explore.html' });
        actions.push({ label: "Tonight's Picks", type: 'link', href: 'tonight.html' });
        return actions;
    }
    if (intent.is_booking && venues[0] && (venues[0].reservation_url || venues[0].opentable_url || venues[0].resy_url)) {
        actions.push({ label: 'Check booking options for ' + venues[0].name, type: 'book', venue_id: venues[0].id, href:venues[0].booking.url, reservation_confirmed:false });
    }
    actions.push({ label: 'Save all to a list', type: 'save_all' });
    actions.push({ label: 'Plan this with friends', type: 'plan' });
    if (intent.cuisines.length === 0 && intent.vibes.length === 0) {
        actions.push({ label: 'Refine by cuisine', type: 'refine_cuisine' });
    }
    return actions;
}

// ═════════════════════════════════════════════════════════════
// MAIN ROUTE: POST /api/concierge
// ═════════════════════════════════════════════════════════════
router.post('/', aiLimiter, optionalAuth, async (req, res) => {
        const startedAt = Date.now();
    try {
        await areas.refresh(pool);
        if(typeof req.body?.message!=='string')return res.status(400).json({error:'message must be text'});
        const message = req.body.message.trim();
        res.setHeader('Cache-Control','private, no-store');
        const context = req.body.context && typeof req.body.context === 'object' && !Array.isArray(req.body.context) ? req.body.context : {};
        const history = Array.isArray(req.body.history) ? req.body.history : [];
        const session_id = req.body.session_id || ('sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2,6));

        if (!message) return res.status(400).json({ error: 'message required' });
        if (message.length > 500) return res.status(400).json({ error: 'message too long' });

        const planMode = modeFor(message);
        const revising = planMode === 'swap' || planMode === 'unsupported';
        const request = await resolveConversation({ pool, message,
            history: revising ? [] : history, context: revising ? {} : context, parse: classifyIntent });
        const intent = request.filters;
        let llmNotice = '';
        const page = await resolvePage(req.body.page);
        const usedPage = !revising && applyPageContext(intent, page, message);
        if (request.clarification) {
            return res.json({ ok: true, source: 'rule-based', response: request.clarification,
                venues: [], events: [], itinerary: null, actions: [], tools_used: [],
                intent: { primary: 'clarify' }, search_context: null, session_id });
        }

        // Opt-in is per request; caller-supplied context cannot establish identity.
        const access = { userId: req.user?.id, optedIn: req.body.ai === true };
        if (aiEnabled(access) && !intent.is_event && !intent.is_help && !intent.is_greeting && !request.reset) {
            try {
                const result = await runAIConcierge({ message, history, context, resolvedRequest: request, access });
                const byId = new Map(result.candidates.map(v => [String(v.id),v]));
                const stops = result.recommendedPlan?.stops || [];
                const ids = [...new Set([...result.recommendedVenues.map(v=>String(v.venueId)), ...stops.map(v=>String(v.venueId))])];
                const ai = {
                    source: result.source, response: result.reply,
                    venues: ids.map(id=>byId.get(id)).filter(Boolean).map(v=>({...v,is_open_now:null})), events: [],
                    itinerary: result.recommendedPlan ? {...result.recommendedPlan,stops:stops.map(stop=>{
                        const v=byId.get(String(stop.venueId));
                        return {...stop,name:v.name,neighborhood:v.neighborhood,category:v.category||v.type,
                            priceLevel:v.price_level?'$'.repeat(v.price_level):null,bestTime:null,vibeTags:[]};
                    })} : null,
                    actions: [], tools_used: ['venue_database']
                };
                analyticsWrites.insert(pool,
                    `INSERT INTO analytics_events (event, user_id, anon, session_id, properties)
                     VALUES ($1, $2, $3, $4, $5)`,
                    ['concierge_query', req.user ? req.user.id : null, !req.user, session_id,
                     JSON.stringify({
                         message_length: message.length,
                         source: ai.source,
                         tools_used: ai.tools_used,
                         matches: ai.venues.length,
                         events: ai.events.length,
                         ms: Date.now() - startedAt
                     })], req.user?.id || null
                ).catch(()=>{});
                return res.json({
                    ok: true,
                    source: ai.source,
                    response: ai.response,
                    venues: ai.venues,
                    events: ai.events,
                    itinerary: ai.itinerary || null,
                    typed_plan: result.typedPlan || null,
                    actions: ai.actions,
                    intent: {
                        primary: intent.primary,
                        cuisines: intent.cuisines,
                        vibes: intent.vibes,
                        neighborhoods: intent.neighborhoods,
                        times: intent.times,
                        is_booking: intent.is_booking,
                        is_event: intent.is_event
                    },
                    tools_used: ai.tools_used,
                    search_context: searchContextFor(intent, ai.venues),
                    session_id
                });
            } catch (aiErr) {
                console.warn('[concierge] AI unavailable; using database fallback');
                llmNotice = 'The assistant could not answer, so these are SceneLink directory results.';
                // fall through to rule-based
            }
        }

        if (!llmNotice && publicLlmEnabled() && req.body.ai === true && !revising && !intent.is_event && !intent.is_help && !intent.is_greeting && !intent.venueName && !request.reset) {
            try {
                const result = await runToolConcierge({
                    message, history, filters: intent, page,
                    searchEvents: async eventIntent => groupEventSlots(await queryConciergeEvents(pool, eventIntent, 40)).slice(0, 6),
                    search: async toolFilters => {
                        const query = { ...intent, ...toolFilters, budget: toolFilters.priceMax, original: message };
                        const venues = await queryVenues(query, 6);
                        return { venues, hoursNote: query.hoursNote || '' };
                    }
                });
                analyticsWrites.insert(pool,
                    `INSERT INTO analytics_events (event, user_id, anon, session_id, properties)
                     VALUES ($1, $2, $3, $4, $5)`,
                    ['concierge_query', req.user ? req.user.id : null, !req.user, session_id,
                     JSON.stringify({
                         message_length: message.length,
                         source: 'openai',
                         tools_used: result.tools_used,
                         matches: result.venues.length,
                         events: (result.events || []).length,
                         ms: Date.now() - startedAt
                     })], req.user?.id || null
                ).catch(()=>{});
                return res.json({
                    ok: true,
                    source: 'openai',
                    response: result.reply,
                    venues: result.venues.map(venue => ({ ...venue, is_open_now: null })),
                    events: Array.isArray(result.events) ? result.events : [],
                    page_context: page ? { type: page.type, applied: usedPage } : null,
                    itinerary: null,
                    actions: generateActions(intent, result.venues),
                    intent: {
                        primary: intent.primary,
                        cuisines: intent.cuisines,
                        vibes: intent.vibes,
                        neighborhoods: intent.neighborhoods,
                        times: intent.times,
                        is_booking: intent.is_booking,
                        is_event: intent.is_event
                    },
                    tools_used: result.tools_used,
                    search_context: searchContextFor(intent, result.venues),
                    session_id
                });
            } catch (llmErr) {
                console.warn('[concierge] LLM unavailable; using database fallback');
                llmNotice = 'The assistant could not answer, so these are SceneLink directory results.';
            }
        }

        // ─── Fallback: rule-based classifier ───────────────────────
        const limit = Math.max(1, Math.min(parseInt(req.body.limit) || 5, 10));

        let venues = [];
        let events = [];
        let hoursNote = '';
        if (revising) {
            // Never reuse arbitrary client filters or show irrelevant candidates on failed edits.
        } else if (intent.primary === 'event') {
            events = groupEventSlots(await queryEvents(intent, 40)).slice(0, limit);
        } else if (intent.primary === 'recommend' || intent.primary === 'search' || intent.primary === 'book') {
            venues = await queryVenues(intent, limit);
            hoursNote = intent.hoursNote || '';
        }

        const directoryResponse = generateResponse(intent, venues, events) + (hoursNote ? ' ' + hoursNote : '');
        const response = !planMode ? directoryResponse : planMode === 'swap' || planMode === 'unsupported'
            ? 'I couldn’t revise the plan. To start fresh, ask for dinner then drinks again.'
            : 'I couldn’t verify both stops for this plan. Here are the directory results instead. ' + directoryResponse;
        const actions = generateActions(intent, venues);

        analyticsWrites.insert(pool,
            `INSERT INTO analytics_events (event, user_id, anon, session_id, properties)
             VALUES ($1, $2, $3, $4, $5)`,
            ['concierge_query', req.user ? req.user.id : null, !req.user, session_id,
             JSON.stringify({ message_length: message.length, source: 'rule-based', intent: intent.primary, matches: venues.length, events: events.length, ms: Date.now() - startedAt })], req.user?.id || null
        ).catch(()=>{});

        res.json({
            ok: true,
            source: 'rule-based',
            response,
            notice: llmNotice || null,
            fallback_active: Boolean(llmNotice),
            fallback_reason: llmNotice ? 'llm_unavailable' : null,
            retrieval_mode: llmNotice ? 'directory_fallback' : 'directory',
            venues,
            events,
            page_context: page ? { type: page.type, applied: usedPage } : null,
            itinerary: null,
            actions,
            intent: {
                primary: intent.primary,
                cuisines: intent.cuisines,
                vibes: intent.vibes,
                neighborhoods: intent.neighborhoods,
                times: intent.times,
                is_booking: intent.is_booking,
                is_event: intent.is_event
            },
            search_context: revising ? null : searchContextFor(intent, intent.is_event
                ? events.map(event => ({ name: event.venue_name, neighborhood: event.venue_neighborhood })) : venues),
            session_id
        });
    } catch (err) {
        console.error('[concierge]', err);
        res.status(500).json({
            ok: false,
            error: 'Concierge service error',
            response: "Sorry, I had trouble with that. Try browsing Explore or Tonight for picks!"
        });
    }
});

// UI discovery only; POST independently verifies auth, allowlist and request consent.
router.get('/capabilities', optionalAuth, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.vary('Authorization');
    const body = { ai_pilot: aiEnabled({ userId: req.user?.id, optedIn: true }) };
    if (publicLlmEnabled()) { body.llm = true; body.chat = 'v2'; body.stream = true; }
    res.json(body);
});

// ═════════════════════════════════════════════════════════════
// GET /api/concierge/suggestions — dynamic quick-action chips
// ═════════════════════════════════════════════════════════════
router.get('/suggestions', async (req, res) => {
    try {
        const dow = new Date().getDay(); // 0 Sun – 6 Sat
        const hour = new Date().getHours();

        // Time-aware suggestions
        let suggestions;
        if (hour >= 5 && hour < 11) {
            suggestions = [
                'Best brunch spots in Boston',
                'Coffee shops to work from',
                'Breakfast near me'
            ];
        } else if (hour >= 11 && hour < 15) {
            suggestions = [
                'Lunch spots downtown',
                'Quick bites in the Seaport',
                'Best sandwiches in Boston'
            ];
        } else if (hour >= 15 && hour < 18) {
            suggestions = [
                'Rooftop bars open now',
                'Happy hour deals',
                'Cafes open late'
            ];
        } else if (hour >= 18 && hour < 22) {
            // Prime dinner time
            if (dow === 5 || dow === 6) {
                suggestions = [
                    'Romantic Italian for date night',
                    'Trendy cocktail bars tonight',
                    'Live music this weekend',
                    'Rooftop with a view'
                ];
            } else {
                suggestions = [
                    'Dinner spots tonight',
                    'Best sushi in Back Bay',
                    'Cozy restaurants for tonight'
                ];
            }
        } else {
            // Late night
            suggestions = [
                'Nightclubs open late',
                'Bars open past midnight',
                'Late night food near me'
            ];
        }

        res.json({ suggestions });
    } catch (err) {
        res.json({
            suggestions: [
                'Romantic Italian in the North End',
                'Rooftop bars with a view',
                'Best sushi in Back Bay',
                'Where is everyone going tonight?'
            ]
        });
    }
});

// Helpers
function cap(s){ return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function capWords(s){ return s.split(' ').map(cap).join(' '); }

// Concierge v2 (POST /chat, GET /usage) lives in ./concierge-chat.js and is mounted in server.js before this router.

module.exports = router;
module.exports.pageContext = { resolvePage, applyPageContext };
