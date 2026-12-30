'use strict';

// Public concierge model path. The model may only call search_venues.
// Venue ids that were not returned by that tool are dropped, and the
// user-visible facts are copied from those rows.

const { parseNeighborhoods } = require('./concierge-constraints');

const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CUISINES = ['italian','japanese','mexican','chinese','thai','indian','french','mediterranean','greek','lebanese','korean','vietnamese','spanish','bbq','southern','vegan','vegetarian','seafood','steakhouse','american'];
const VIBES = ['romantic','rooftop','cocktail','nightclub','livemusic','casual','fine','brunch','sports','lgbtq','hiddengem'];
const TYPES = new Set(['restaurant','bar','cocktail_bar','cafe','nightlife']);
const COMMON = new Set(['i','a','an','the','here','these','this','that','try','open','hours','price','boston','sunday','monday','tuesday','wednesday','thursday','friday','saturday','north','end','back','bay','seaport','south','beacon','hill','cambridge','fenway','downtown','scenelink','italian','japanese','mexican','chinese','thai','indian','french','korean','spanish','american','seafood','vegan','brunch','rooftop','cocktail','tonight','directory']);

const TOOL = {
    type: 'function',
    name: 'search_venues',
    description: 'Search the SceneLink venue directory. This is the only source of venues you may recommend. Results are real rows. Missing fields are null.',
    strict: true,
    parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['neighborhoods','cuisines','vibes','venue_type','price_max','open_at','party_size','clear_neighborhoods'],
        properties: {
            neighborhoods: { type: 'array', items: { type: 'string' } },
            cuisines: { type: 'array', items: { type: 'string' } },
            vibes: { type: 'array', items: { type: 'string' } },
            venue_type: { type: ['string', 'null'] },
            price_max: { type: ['integer', 'null'] },
            open_at: { type: ['string', 'null'] },
            party_size: { type: ['integer', 'null'] },
            clear_neighborhoods: { type: 'boolean' }
        }
    }
};

// Grounded event search over the public events table (Ticketmaster and reviewed
// sources). Time slots of one listing come back as one card with its slots.
const EVENT_TOOL = {
    type: 'function',
    name: 'search_events',
    description: 'Search upcoming SceneLink events (concerts, games, shows, tours). This is the only source of events you may mention. Results are real rows; repeated time slots of one listing are grouped with their times.',
    strict: true,
    parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['window', 'date', 'kinds', 'neighborhoods', 'venue_name'],
        properties: {
            window: { type: ['string', 'null'], enum: ['today', 'weekend', 'date', 'week', null] },
            date: { type: ['string', 'null'] },
            kinds: { type: 'array', items: { type: 'string' } },
            neighborhoods: { type: 'array', items: { type: 'string' } },
            venue_name: { type: ['string', 'null'] }
        }
    }
};
const EVENT_KIND_NAMES = ['concert', 'comedy', 'theater', 'dj', 'festival', 'lecture'];

function resolveEventArgs(args) {
    const intent = { eventWindow: null, eventKinds: [], neighborhoods: [] };
    const window = args && typeof args.window === 'string' ? args.window : null;
    const date = args && typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : null;
    if (window === 'today' || window === 'weekend') intent.eventWindow = { kind: window };
    else if (window === 'date' && date) intent.eventWindow = { kind: 'date', date };
    intent.eventKinds = listed(args && args.kinds, EVENT_KIND_NAMES);
    intent.neighborhoods = Array.isArray(args && args.neighborhoods)
        ? args.neighborhoods.map(n => clip(n, 60)).filter(Boolean).slice(0, 4).map(n => n.toLowerCase()) : [];
    const venue = clip(args && args.venue_name, 120);
    if (venue) intent.venueName = venue;
    return intent;
}

function summarizeEvent(event) {
    const slots = Array.isArray(event.slots) ? event.slots : [];
    return {
        id: String(event.id),
        title: event.title || null,
        venue: event.venue_name || null,
        neighborhood: event.venue_neighborhood || null,
        category: event.category || null,
        date: event.date || null,
        start_times: (slots.length ? slots.map(s => s.start_time) : [event.start_time]).filter(Boolean).slice(0, 12),
        price: event.price || null
    };
}

function eventLine(event) {
    const slots = Array.isArray(event.slots) && event.slots.length > 1 ? event.slots : null;
    const times = slots ? slots.length + ' times from ' + String(slots[0].start_time || '').slice(0, 5) : (event.start_time ? String(event.start_time).slice(0, 5) : 'time not listed');
    return [event.title, event.venue_name || 'venue not listed', event.date || 'date not listed', times].join(' · ');
}

function publicLlmEnabled() {
    return process.env.CONCIERGE_LLM_ENABLED === 'true' && Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
}

function clip(value, max) {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function boundedHistory(history) {
    if (!Array.isArray(history)) return [];
    return history.slice(-6).filter(turn => turn && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.content === 'string')
        .map(turn => ({ role: turn.role, content: clip(turn.content, 500) }))
        .filter(turn => turn.content);
}

function listed(value, allowed) {
    if (!Array.isArray(value)) return [];
    const found = [];
    for (const item of value) {
        const key = clip(item, 40).toLowerCase();
        if (allowed.includes(key) && !found.includes(key)) found.push(key);
    }
    return found.slice(0, 6);
}

function openToken(value) {
    const text = clip(value, 20).toLowerCase();
    if (['tonight','lunch','latenight','brunch'].includes(text)) return text;
    const clock = text.match(/^(?:after:)?([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!clock) return null;
    return 'after:' + clock[1].padStart(2, '0') + ':' + clock[2];
}

function resolveToolFilters(args, conversation) {
    const input = args && typeof args === 'object' ? args : {};
    const requestedAreas = Array.isArray(input.neighborhoods) ? input.neighborhoods.slice(0, 8) : [];
    const areas = [];
    const ignored = [];
    for (const raw of requestedAreas) {
        const text = clip(raw, 80);
        if (!text) continue;
        const known = parseNeighborhoods(text);
        if (known.length) areas.push(...known);
        else ignored.push(text);
    }
    const uniqueAreas = [...new Set(areas)].slice(0, 6);
    const inheritAreas = !input.clear_neighborhoods && !requestedAreas.length;
    const neighborhoods = inheritAreas ? (conversation.neighborhoods || []).slice(0, 6) : uniqueAreas;
    const cuisines = listed(input.cuisines, CUISINES);
    const vibes = listed(input.vibes, VIBES);
    const venueType = TYPES.has(input.venue_type) ? input.venue_type : null;
    const price = Number.isInteger(input.price_max) && input.price_max >= 1 && input.price_max <= 4 ? input.price_max : null;
    const openAt = openToken(input.open_at);
    const party = Number.isInteger(input.party_size) && input.party_size >= 1 && input.party_size <= 100 ? input.party_size : null;
    const times = [...(conversation.times || [])];
    if (openAt && !times.includes(openAt)) times.push(openAt);
    return {
        filters: {
            cuisines: cuisines.length ? cuisines : (conversation.cuisines || []),
            vibes: vibes.length ? vibes : (conversation.vibes || []),
            neighborhoods,
            times,
            priceMax: price != null ? price : (conversation.budget || conversation.priceMax || null),
            venueType: venueType || conversation.venueType || null,
            venueName: null,
            group_size: party || conversation.group_size || null,
            excludedCuisines: conversation.excludedCuisines || [],
            excludedNeighborhoods: conversation.excludedNeighborhoods || [],
            excludedVenueTypes: conversation.excludedVenueTypes || [],
            excludedVenueNames: conversation.excludedVenueNames || []
        },
        ignored,
        partySize: party || conversation.group_size || null
    };
}

function summarize(venue) {
    const tags = Array.isArray(venue.tags) ? venue.tags.map(tag => clip(String(tag), 40)).filter(Boolean).slice(0, 8) : [];
    return {
        id: String(venue.id),
        name: venue.name || null,
        slug: venue.slug || null,
        neighborhood: venue.neighborhood || null,
        category: venue.category || venue.type || null,
        cuisine: venue.cuisine || null,
        price: venue.price_label || (Number.isInteger(venue.price_level) ? '$'.repeat(venue.price_level) : null),
        hours: venue.hours_display || null,
        vibe: venue.vibe ? clip(venue.vibe, 140) : null,
        tags
    };
}

function allowedText(venues) {
    return venues.flatMap(venue => [venue.name, venue.title, venue.venue_name, venue.venue_neighborhood, venue.neighborhood, venue.cuisine, venue.category, venue.type, venue.city, venue.vibe]
        .filter(value => typeof value === 'string' && value.trim())
        .map(value => value.toLowerCase()));
}

function replyIsGrounded(reply, venues) {
    const text = String(reply || '');
    if (/guaranteed|reservation is|table is held|i booked|available tonight|open right now/i.test(text)) return false;
    const known = allowedText(venues);
    const phrases = text.match(/\b[A-Z][A-Za-z'’]+(?:\s+[A-Z][A-Za-z'’]+){0,4}/g) || [];
    return phrases.every(phrase => {
        const value = phrase.toLowerCase();
        if (COMMON.has(value)) return true;
        return known.some(item => item.includes(value));
    });
}

function directoryReply(venues, { hoursNote, ignored, partySize }) {
    if (!venues.length) {
        const unknown = ignored.length ? ' These are not directory neighborhoods or categories: ' + ignored.join(', ') + '.' : '';
        return 'No SceneLink venues match that search.' + unknown + ' Try another neighborhood, cuisine, or price.';
    }
    const lines = venues.map(venue => {
        const tags = Array.isArray(venue.tags) && venue.tags.length ? venue.tags.join(', ') : '';
        return [
            venue.name,
            venue.neighborhood || 'neighborhood not listed',
            venue.category || venue.type || 'category not listed',
            venue.price_label || (Number.isInteger(venue.price_level) ? '$'.repeat(venue.price_level) : 'price not listed'),
            venue.hours_display ? 'hours: ' + venue.hours_display : 'hours not listed',
            venue.vibe || tags ? 'vibe: ' + (venue.vibe || tags) : 'vibe not listed'
        ].join(' · ');
    });
    let text = venues.length + (venues.length === 1 ? ' SceneLink venue. ' : ' SceneLink venues. ') + lines.join(' ');
    if (hoursNote) text += ' ' + hoursNote;
    if (partySize) text += ' The directory does not list how many people a venue can seat, so a group of ' + partySize + ' needs confirmation with the venue.';
    if (ignored.length) text += ' Not used from the request: ' + ignored.join(', ') + '.';
    return text;
}

function composeReply(modelReply, venues, notes, events = []) {
    let facts = venues.length || !events.length ? directoryReply(venues, notes) : '';
    if (events.length) facts = (facts ? facts + ' ' : '') + events.length + (events.length === 1 ? ' SceneLink event. ' : ' SceneLink events. ') + events.map(eventLine).join(' ');
    const lead = clip(modelReply, 500);
    if (!lead || !replyIsGrounded(lead, [...venues, ...events])) return facts;
    return lead + ' ' + facts;
}

function pageLine(page) {
    if (!page || typeof page !== 'object') return '';
    if (page.type === 'venue' && page.name) return 'The user is viewing the SceneLink venue page for ' + clip(page.name, 120) + (page.neighborhood ? ' in ' + clip(page.neighborhood, 60) : '') + '. "Here", "nearby" or "this place" refer to it.';
    if (page.type === 'event' && page.title) return 'The user is viewing the SceneLink event ' + clip(page.title, 160) + (page.venue_name ? ' at ' + clip(page.venue_name, 120) : '') + (page.date ? ' on ' + page.date : '') + '. "Before the show" or "nearby" refer to it.';
    if (page.type === 'neighborhood' && page.name) return 'The user is browsing the ' + clip(page.name, 60) + ' neighborhood page.';
    return '';
}

function userPrompt(message, history, filters, { events = false, page = null } = {}) {
    const prior = boundedHistory(history);
    const preference = {
        neighborhoods: filters.neighborhoods || [],
        cuisines: filters.cuisines || [],
        vibes: filters.vibes || [],
        venue_type: filters.venueType || null,
        price_max: filters.budget || filters.priceMax || null,
        times: filters.times || [],
        party_size: filters.group_size || null
    };
    const context = pageLine(page);
    if (events) {
        return [
            prior.length ? 'Earlier turns:\n' + prior.map(turn => turn.role + ': ' + turn.content).join('\n') : 'Earlier turns: none',
            context || 'Page context: none',
            'Current message: ' + clip(message, 500),
            'Preferences already understood from this chat (keep a field by omitting it; pass a new value to change it): ' + JSON.stringify(preference),
            'Call search_venues for places and search_events for concerts, games, shows or anything happening on a date. Then reply with JSON only: {"reply":"one or two sentences","venue_ids":["id"],"event_ids":["id"]}.',
            'venue_ids and event_ids must be ids returned by the tools. Do not invent venues, events, times, hours, prices, vibes, tickets or availability. If a field in the tool result is null, say it is not listed.'
        ].join('\n\n');
    }
    return [
        prior.length ? 'Earlier turns:\n' + prior.map(turn => turn.role + ': ' + turn.content).join('\n') : 'Earlier turns: none',
        'Current message: ' + clip(message, 500),
        'Preferences already understood from this chat (keep a field by omitting it; pass a new value to change it): ' + JSON.stringify(preference),
        'Call search_venues before you recommend anything. Then reply with JSON only: {"reply":"one or two sentences","venue_ids":["id"]}.',
        'venue_ids must be ids returned by search_venues. Do not invent venues, hours, prices, vibes, or availability. If a field in the tool result is null, say it is not listed.'
    ].join('\n\n');
}

function functionCalls(resp) {
    const output = Array.isArray(resp && resp.output) ? resp.output : [];
    return output.filter(item => item && item.type === 'function_call' && (item.name === 'search_venues' || item.name === 'search_events') && typeof item.call_id === 'string');
}

function outputText(resp) {
    if (resp && typeof resp.output_text === 'string' && resp.output_text.trim()) return resp.output_text;
    const chunks = [];
    for (const item of (resp && resp.output) || []) {
        if (item && item.type === 'message' && Array.isArray(item.content)) {
            for (const part of item.content) {
                if (part && typeof part.text === 'string') chunks.push(part.text);
            }
        }
    }
    return chunks.join('\n');
}

function parseFinal(text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return { reply: '', venueIds: null };
    try {
        const value = JSON.parse(text.slice(start, end + 1));
        return {
            reply: typeof value.reply === 'string' ? value.reply : '',
            venueIds: Array.isArray(value.venue_ids) ? value.venue_ids : null,
            eventIds: Array.isArray(value.event_ids) ? value.event_ids : null
        };
    } catch (_) {
        return { reply: '', venueIds: null };
    }
}

async function defaultTransport(body, signal) {
    const { postOpenAI, formatTimings, fetchWasReplaced } = require('./openai-http');
    const base = (process.env.OPENAI_BASE_URL || '').trim().replace(/\/$/, '');
    const url = base ? base + '/responses' : RESPONSES_URL;
    const encoded = JSON.stringify(body);
    const headers = { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY.trim(), 'Content-Type': 'application/json', Accept: 'application/json' };
    if (fetchWasReplaced()) {
        const response = await fetch(url, { method: 'POST', headers, body: encoded, signal });
        if (!response.ok) {
            const error = new Error('OpenAI ' + response.status);
            error.status = response.status;
            try { const j = await response.json(); error.code = j && j.error && (j.error.code || j.error.type) || null; } catch (_) {}
            throw error;
        }
        return response.json();
    }
    const started = Date.now();
    let response;
    try {
        response = await postOpenAI(url, { headers: { ...headers, 'Content-Length': Buffer.byteLength(encoded) }, body: encoded, signal });
    } catch (err) {
        console.info('[concierge] llm error ms=%s %s', Date.now() - started, formatTimings(err && err.timings));
        throw err;
    }
    console.info('[concierge] llm status=%s ms=%s %s', response.status, Date.now() - started, formatTimings(response.timings));
    if (response.status < 200 || response.status >= 300) {
        const error = new Error('OpenAI ' + response.status);
        error.status = response.status;
        error.timings = response.timings;
        if (error.timings) error.timings.error = 'http_' + response.status;
        try { const j = JSON.parse(response.text); error.code = j && j.error && (j.error.code || j.error.type) || null; } catch (_) {}
        throw error;
    }
    return response.json();
}

async function runToolConcierge({ message, history = [], filters = {}, search, searchEvents = null, page = null, transport = defaultTransport, timeoutMs } = {}) {
    if (!publicLlmEnabled()) throw new Error('Concierge model is not configured');
    if (typeof search !== 'function') throw new Error('Venue search is unavailable');
    const started = Date.now();
    const limit = Number.isFinite(timeoutMs) ? timeoutMs : parseInt(process.env.OPENAI_TIMEOUT_MS || '12000', 10);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limit);
    const found = new Map();
    const foundEvents = new Map();
    const withEvents = typeof searchEvents === 'function';
    const used = new Set();
    const notes = [];
    const ignored = [];
    let partySize = filters.group_size || null;
    let input = [{ role: 'user', content: [{ type: 'input_text', text: userPrompt(message, history, filters, { events: withEvents, page }) }] }];
    const agent = require('./concierge-agent');
    const cfg = agent.modelConfig();
    let modelName = (process.env.OPENAI_MODEL || '').trim() || cfg.model;
    async function complete(body) {
        body.model = modelName;
        try { return await transport(body, controller.signal); }
        catch (err) {
            const missing = err && (err.status === 404 || err.code === 'model_not_found' || err.code === 'model_not_available');
            if (missing && cfg.fallbackModel && modelName !== cfg.fallbackModel && !controller.signal.aborted) {
                agent.noteProvider(err, modelName, cfg.fallbackModel);
                modelName = cfg.fallbackModel;
                body.model = modelName;
                return transport(body, controller.signal);
            }
            throw err;
        }
    }
    try {
        for (let round = 0; round < 3; round++) {
            const body = {
                model: modelName,
                store: false,
                instructions: withEvents
                    ? 'You are SceneLink Concierge for Boston venues and events. Recommend only venues returned by search_venues and events returned by search_events. Never invent a venue, event or a fact that is null in the tool result. Do not claim a table, ticket, or current availability. Reply in JSON after the tools return.'
                    : 'You are SceneLink Concierge for Boston venues. Recommend only venues returned by search_venues. Never invent a venue or a fact that is null in the tool result. Do not claim a table, ticket, or current availability. Reply in JSON after the tool returns.',
                input,
                tools: withEvents ? [TOOL, EVENT_TOOL] : [TOOL],
                tool_choice: 'auto',
                max_output_tokens: parseInt(process.env.OPENAI_MAX_OUTPUT_TOKENS || '700', 10)
            };
            if (/^(gpt-5|gpt-6|o\d)/.test(modelName)) body.reasoning = { effort: cfg.effort || 'low' };
            const raw = await complete(body);
            const calls = functionCalls(raw);
            if (!calls.length) {
                if (!found.size && !foundEvents.size) throw new Error('Model skipped venue search');
                const final = parseFinal(outputText(raw));
                const picked = found.size ? selectVenues(final.venueIds, found) : [];
                const pickedEvents = foundEvents.size ? selectVenues(final.eventIds, foundEvents) : [];
                const result = {
                    source: 'openai',
                    reply: composeReply(final.reply, picked, { hoursNote: notes.filter(Boolean).join(' '), ignored: [...new Set(ignored)], partySize }, pickedEvents),
                    venues: picked,
                    tools_used: withEvents ? [...used] : ['search_venues'],
                    ms: Date.now() - started
                };
                if (withEvents) result.events = pickedEvents;
                return result;
            }
            for (const call of calls) {
                used.add(call.name);
                if (call.name === 'search_events') {
                    input.push({ type: 'function_call', call_id: call.call_id, name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {}) });
                    let eventArgs = {};
                    try { eventArgs = JSON.parse(call.arguments || '{}'); } catch (_) { eventArgs = {}; }
                    const events = withEvents ? (await searchEvents(resolveEventArgs(eventArgs)) || []).slice(0, 6) : [];
                    for (const event of events) if (event && UUID.test(String(event.id))) foundEvents.set(String(event.id), event);
                    input.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify({ events: events.map(summarizeEvent), available: withEvents }) });
                    continue;
                }
                input.push({ type: 'function_call', call_id: call.call_id, name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {}) });
                let args = {};
                try { args = JSON.parse(call.arguments || '{}'); } catch (_) { args = {}; }
                const resolved = resolveToolFilters(args, filters);
                partySize = resolved.partySize || partySize;
                ignored.push(...resolved.ignored);
                const result = await search(resolved.filters);
                const venues = Array.isArray(result && result.venues) ? result.venues.slice(0, 6) : [];
                if (result && result.hoursNote) notes.push(result.hoursNote);
                for (const venue of venues) {
                    if (venue && UUID.test(String(venue.id))) found.set(String(venue.id), venue);
                }
                input.push({
                    type: 'function_call_output',
                    call_id: call.call_id,
                    output: JSON.stringify({
                        venues: venues.map(summarize),
                        hours_note: result && result.hoursNote || '',
                        unrecognized: resolved.ignored,
                        party_size_is_unverified: resolved.partySize != null
                    })
                });
            }
        }
        const picked = [...found.values()].slice(0, 6);
        const pickedEvents = [...foundEvents.values()].slice(0, 6);
        const result = {
            source: 'openai',
            reply: withEvents ? composeReply('', picked, { hoursNote: notes.filter(Boolean).join(' '), ignored: [...new Set(ignored)], partySize }, pickedEvents)
                : directoryReply(picked, { hoursNote: notes.filter(Boolean).join(' '), ignored: [...new Set(ignored)], partySize }),
            venues: picked,
            tools_used: withEvents ? [...used] : ['search_venues'],
            ms: Date.now() - started
        };
        if (withEvents) result.events = pickedEvents;
        return result;
    } finally {
        clearTimeout(timer);
    }
}

function selectVenues(ids, found) {
    if (!Array.isArray(ids)) return [...found.values()].slice(0, 6);
    const chosen = [];
    for (const id of ids) {
        const key = typeof id === 'string' ? id : '';
        if (UUID.test(key) && found.has(key) && !chosen.some(venue => String(venue.id) === key)) chosen.push(found.get(key));
    }
    return chosen.slice(0, 6);
}

module.exports = {
    EVENT_TOOL,
    resolveEventArgs,
    publicLlmEnabled,
    runToolConcierge,
    resolveToolFilters,
    replyIsGrounded,
    directoryReply
};
