'use strict';

// POST /api/concierge/chat — Concierge v2 (streaming, tool-using, grounded).
// Accept: text/event-stream  -> SSE events: status, delta, reset, done, error
// otherwise                  -> one JSON body equal to the "done" payload.
// Read-only: no route here writes venues, lists or plans. Logs never include message text.

const express = require('express');
const pool = require('../config/database');
const analyticsWrites = require('../services/analytics-writes');
const { optionalAuth, requireAdmin } = require('../middleware/auth');
const { conciergeChatLimiter, conciergeUserLimiter, clientIp } = require('../middleware/rateLimits');
const areas = require('../services/concierge-areas');
const { classifyIntent } = require('../services/concierge-intent');
const { directorySearchArgs } = require('../services/concierge-query-understanding');
const { parseQuery } = require('../services/ai-search');
const { resolveConversation, searchContextFor, isOffTopic, mentionedOrdinal } = require('../services/concierge-conversation');
const { createConciergeTools, cleanLocation, dedupeVenueRows, venueCard } = require('../services/concierge-tools');
const agent = require('../services/concierge-agent');
const guest = require('../services/concierge-guest-copy');

const STATUS_LABELS = {
    search_venues: 'Searching Boston spots…',
    get_venue_details: 'Checking the details…',
    search_events: 'Looking at events…',
    whats_open_tonight: 'Checking what’s open tonight…',
    get_my_saved: 'Looking at your lists…',
    get_my_taste: 'Using your rankings…'
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shownIds(state) {
    const list = state && typeof state === 'object' && Array.isArray(state.shown) ? state.shown : [];
    return [...new Set(list.filter(id => typeof id === 'string' && UUID.test(id)))].slice(0, 12);
}

// Deterministic, model-free path: used when the model is off, over budget, or failing.
function teamNames(message) {
    const text = String(message || '').toLowerCase();
    const names = ['celtics', 'bruins', 'patriots'].filter(name => new RegExp('\\b' + name + '\\b').test(text));
    if (/\bred sox\b/.test(text)) names.push('red sox');
    return names;
}
function intentTimeoutReply(message) {
    const text = String(message || '');
    if (/\btd\s+garden\b/i.test(text) || /\bwatch the game\b/i.test(text)) return 'I didn’t finish the search near TD Garden in time. Ask again and I’ll pull sports bars within about 0.6 miles.';
    if (teamNames(text).length) return 'I didn’t finish the schedule search in time. Ask again and I’ll check this week’s games.';
    const parsed = parseQuery(text);
    if (parsed.neighborhoods && parsed.neighborhoods[0]) return 'I didn’t finish that search in time. Ask again and I’ll look in ' + parsed.neighborhoods[0] + '.';
    if (parsed.venueType) return 'I didn’t finish that ' + String(parsed.venueType).replace(/_/g, ' ') + ' search in time. Ask again and I’ll run it.';
    return '';
}
function cheaperAsk(message) {
    return /\b(?:cheaper|less expensive|more affordable|a bit cheaper|something a bit cheaper)\b/i.test(String(message || ''));
}
function carryState(previous, search, ids) {
    const prior = shownIds(previous);
    const history = (Array.isArray(previous && previous.shown_history) ? previous.shown_history : [])
        .filter(list => Array.isArray(list) && list.length >= 2)
        .slice(-5);
    if (prior.length >= 2) history.push(prior);
    return { search: search || null, shown: ids, shown_history: history.slice(-5) };
}
function pickOrdinal(message, state) {
    const n = mentionedOrdinal(message);
    if (!n) return null;
    const current = shownIds(state);
    if (current.length >= n) return { id: current[n - 1] };
    const history = Array.isArray(state && state.shown_history) ? state.shown_history : [];
    if (current.length === 1 && n > 1) {
        for (let i = history.length - 1; i >= 0; i--) {
            const list = Array.isArray(history[i]) ? history[i].filter(id => typeof id === 'string') : [];
            if (list.length >= 2 && list.length >= n) return { ask: true, n, lastId: current[0], earlierId: list[n - 1] };
        }
        return { ask: true, n, lastId: current[0] };
    }
    for (let i = history.length - 1; i >= 0; i--) {
        const list = Array.isArray(history[i]) ? history[i].filter(id => typeof id === 'string') : [];
        if (list.length >= 2 && list.length >= n) return { id: list[n - 1] };
    }
    return { ask: true, n };
}
function cleanIntent(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const list = (value, max = 4) => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim() && item.length <= 40).map(item => item.trim()).slice(0, max) : [];
    const price = Number.isInteger(raw.price_max) && raw.price_max >= 1 && raw.price_max <= 4 ? raw.price_max : null;
    const open = ['now', 'tonight', 'late'].includes(raw.open) ? raw.open : null;
    const venueType = typeof raw.venue_type === 'string' && raw.venue_type.length <= 40 ? raw.venue_type : null;
    const intent = { neighborhoods: list(raw.neighborhoods), cuisines: list(raw.cuisines), vibes: list(raw.vibes), features: list(raw.features), price_max: price, open, venue_type: venueType };
    return Object.values(intent).some(value => (Array.isArray(value) ? value.length : value)) ? intent : null;
}
async function deterministicTurn({ message, history, state, page, tools, applyPageContext, hasLocation, hint = null, signal = null }) {
    if (isOffTopic(message)) {
        return { reply: 'I can help with Boston places, events, and plans. What kind of night are you thinking about?', venues: [], events: [], suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation }), search: null };
    }
    const shown = shownIds(state);
    const ordinal = mentionedOrdinal(message);
    if (ordinal && tools && typeof tools.getVenueDetails === 'function' && shown[ordinal - 1]) {
        const details = await tools.getVenueDetails({ venue_id: shown[ordinal - 1] });
        if (details && details.found) {
            return { reply: agent.safeReply(details.cards, details.event_cards || [], {}), venues: details.cards, events: details.event_cards || [], suggestions: ['Cheaper options', 'Show on map'], search: state && state.search || null };
        }
    }
    if (tools && typeof tools.venuesByIds === 'function' && shown.length) {
        const previous = await tools.venuesByIds(shown);
        const named = previous.find(venue => venue && venue.name && message.toLowerCase().includes(String(venue.name).toLowerCase()));
        if (named && typeof tools.getVenueDetails === 'function') {
            const details = await tools.getVenueDetails({ venue_id: named.id });
            if (details && details.found) {
                return { reply: agent.safeReply(details.cards, details.event_cards || [], {}), venues: details.cards, events: details.event_cards || [], suggestions: ['Show on map'], search: state && state.search || null };
            }
        }
    }
    const context = state && state.search && typeof state.search === 'object' ? { search: state.search } : {};
    const resolveStarted = Date.now();
    const request = await resolveConversation({ pool, message, history: Array.isArray(history) ? history.slice(-6) : [], context, parse: classifyIntent });
    console.info('[concierge-v2] fallback step=resolve ms=%d', Date.now() - resolveStarted);
    if (signal && signal.aborted) return null;
    if (request.clarification) {
        return { reply: request.clarification, venues: [], events: [], suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation }), search: null };
    }
    const f = request.filters;
    if (hint && !request.filters.isEvent) {
        if (!f.neighborhoods.length && hint.neighborhoods.length) f.neighborhoods = hint.neighborhoods;
        if (!f.cuisines.length && hint.cuisines.length) f.cuisines = hint.cuisines;
        if (!f.vibes.length && hint.vibes.length) f.vibes = hint.vibes;
        if (!f.venueType && hint.venue_type) f.venueType = hint.venue_type;
        if (!f.priceMax && hint.price_max) f.priceMax = hint.price_max;
    }
    if (applyPageContext) applyPageContext(f, page, message);
    if (f.is_greeting || f.is_help) {
        return { reply: 'Hi! Tell me what you’re in the mood for — a cuisine, a neighborhood, a vibe or a night out — and I’ll pull real SceneLink picks.', venues: [], events: [], suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation }), search: null };
    }
    const parsed = parseQuery(message);
    const teams = teamNames(message);
    if (teams.length || f.primary === 'event' || f.is_event) {
        const week = /\bthis\s+week\b/i.test(message);
        const w = week ? { kind: 'week' } : (f.eventWindow || null);
        const r = await tools.searchEvents({ window: w ? w.kind : null, date: w && w.date || null, kinds: teams.length ? [] : (f.eventKinds || []), neighborhoods: teams.length ? [] : (f.neighborhoods || []), venue_name: null, query_text: teams.length ? teams.join(' ') : message, user_message: message });
        console.info('[concierge-v2] fallback step=events ms=%d rows=%d team=%s', 0, r.cards.length, teams.join(',') || '-');
        return { reply: agent.safeReply([], r.cards), venues: [], events: r.cards, suggestions: agent.defaultSuggestions({ venues: [], events: r.cards, hasLocation }), search: searchContextFor(f, r.cards.map(e => ({ name: e.venue_name, neighborhood: e.neighborhood }))) };
    }
    if (parsed.venueType === 'sports_bar' || /\b(?:watch the game|sports bars?)\b/i.test(message)) f.sports = true;
    if (parsed.venueType && parsed.venueType !== 'sports_bar' && !f.venueType) f.venueType = parsed.venueType;
    if (parsed.neighborhoods.length && (/\btd\s+garden\b/i.test(message) || !f.neighborhoods.length)) f.neighborhoods = parsed.neighborhoods.slice(0, 4);
    let priceRequired = false;
    if (cheaperAsk(message) && shown.length && typeof tools.venuesByIds === 'function') {
        const previous = await tools.venuesByIds(shown);
        const levels = previous.map(card => Number(card.listed_price_level != null ? card.listed_price_level : card.price_level)).filter(level => level >= 1 && level <= 4);
        if (levels.length) {
            const floor = Math.min(...levels);
            f.priceMax = Math.max(1, floor - 1);
            priceRequired = true;
        }
    }
    const args = directorySearchArgs({ message, filters: f, hasLocation, page });
    if (f.sports) args.venue_type = 'bar';
    if (parsed.neighborhoods.length && /\btd\s+garden\b/i.test(message)) args.neighborhoods = parsed.neighborhoods.slice(0, 4);
    if (f.venueType) args.venue_type = f.venueType === 'sports_bar' ? 'bar' : f.venueType;
    args.strict_type = Boolean(f.venueType || f.sports || parsed.venueType);
    args.local_only = Boolean((args.neighborhoods || []).length);
    args.price_required = priceRequired;
    args.near_garden = /\btd\s+garden\b/i.test(message);
    if (cheaperAsk(message) && args.strict_type) {
        args.broaden_if_empty = true;
        const typeLabel = String(f.venueType || parsed.venueType || 'place').replace(/_/g, ' ');
        const area = (f.neighborhoods && f.neighborhoods[0]) || '';
        args.broaden_note = guest.cheaperBroadenNote({ typeLabel, area });
    }
    if (cheaperAsk(message) || /\b(?:something else|somewhere else|another one|different place|other options?)\b/i.test(message)) args.exclude_ids = shown;
    const r = await tools.searchVenues({ ...args, signal, fallback: true });
    if (signal && signal.aborted) return null;
    r.cards = dedupeVenueRows(r.cards).filter(card => !shown.includes(String(card.id)) || !cheaperAsk(message));
    if (cheaperAsk(message) && !r.cards.length) {
        const typeLabel = String(f.venueType || parsed.venueType || 'place').replace(/_/g, ' ');
        const area = (f.neighborhoods && f.neighborhoods[0]) || '';
        return { reply: guest.cheaperMissReply({ typeLabel, area }), venues: [], events: [], keep_empty: true, suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation }), search: searchContextFor(f, []) };
    }
    const broadened = /couldn.t find a cheaper/i.test(r.note || '');
    const genericPrice = /listed price|confirmed/i.test(r.note || '');
    const note = [r.note && !(cheaperAsk(message) && !broadened && genericPrice) ? r.note : '', cheaperAsk(message) && !broadened ? guest.cheaperFoundNote() : ''].filter(Boolean).join(' ');
    return { reply: agent.safeReply(r.cards, [], { note, relaxed: r.relaxed }), venues: r.cards, events: [], needs_location: Boolean(r.needs_location),
        suggestions: agent.defaultSuggestions({ venues: r.cards, events: [], hasLocation }), search: searchContextFor(f, r.cards) };
}

function createChatRouter({ resolvePage = async () => null, applyPageContext = null } = {}) {
    const router = express.Router();

    router.post('/chat', conciergeChatLimiter, optionalAuth, conciergeUserLimiter, async (req, res) => {
        const started = Date.now();
        res.setHeader('Cache-Control', 'private, no-store');
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (typeof body.message !== 'string') return res.status(400).json({ error: 'message must be text' });
        const message = body.message.trim();
        if (isOffTopic(message)) {
            return res.json({ ok: true, source: 'directory', grounded: true, reply: 'I can help with Boston places, events, and plans. What kind of night are you thinking about?', venues: [], events: [], suggestions: ['Date night in the South End', 'Live music tonight'], needs_location: false, show_on_map: false, action: null, notes: [], fallback_active: false, state: { search: null, shown: [] }, session_id: typeof body.session_id === 'string' ? body.session_id : null });
        }
        if (!message) return res.status(400).json({ error: 'message required' });
        if (message.length > agent.MAX_MESSAGE) return res.status(400).json({ error: 'message too long' });
        const history = Array.isArray(body.history) ? body.history : [];
        const sessionId = typeof body.session_id === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(body.session_id) ? body.session_id : 'sess_' + Date.now().toString(36);
        const stream = /text\/event-stream/i.test(req.get('accept') || '');
        const controller = new AbortController();
        let closed = false, heartbeat = null;
        res.on('close', () => { if (!res.writableEnded) { closed = true; controller.abort(); } });
        const send = (event, data) => {
            if (!stream || closed || res.writableEnded) return;
            res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
            if (typeof res.flush === 'function') res.flush();
        };
        if (stream) {
            res.status(200);
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            res.setHeader('X-Accel-Buffering', 'no');
            res.setHeader('Connection', 'keep-alive');
            if (typeof res.flushHeaders === 'function') res.flushHeaders();
            res.write(': concierge\n\n');
            heartbeat = setInterval(() => { if (!closed && !res.writableEnded) { res.write(': ping\n\n'); if (typeof res.flush === 'function') res.flush(); } }, 15000);
        }
        const finish = payload => {
            for (const card of (payload && payload.venues) || []) delete card.listed_price_level;
            clearInterval(heartbeat);
            if (closed || res.writableEnded) return;
            if (stream) { send('done', payload); res.end(); } else res.json(payload);
        };
        agent.usage.requests++;
        let hardStop = null;
        let leadTimer = null;
        let stopTurn = () => {};
        try {
            await areas.refresh(pool);
            const userTurns = history.filter(t => t && t.role === 'user').length;
            if (userTurns >= agent.MAX_SESSION_TURNS) {
                return finish({ ok: true, source: 'limit', reply: 'This chat is getting long. Start a new chat and I’ll pick up fresh.', venues: [], events: [], suggestions: ['New chat'], needs_location: false, show_on_map: false, action: null, notes: [], state: null, session_id: sessionId });
            }
            const page = await resolvePage(body.page);
            const location = cleanLocation(body.location);
            const user = req.user && req.user.id ? { id: req.user.id } : null;
            // Personalization is opt-in: only an explicit personalize:true lets the AI use rankings, saved lists or plans.
            const personalize = body.personalize === true;
            // Same per-request OpenAI data-sharing consent as POST /api/concierge: without ai:true the
            // message is answered from the SceneLink directory and never sent to OpenAI.
            const aiConsent = body.ai === true;
            const turnClock = new AbortController();
            const tools = createConciergeTools({ pool, user, location, page, personalize, signal: turnClock.signal });
            const runSearch = tools.searchVenues.bind(tools);
            let sharedSearch = null;
            tools.searchVenues = (args, opts) => {
                const fromFallback = Boolean(args && args.fallback);
                if (!fromFallback && sharedSearch) {
                    console.info('[concierge-v2] fallback step=shared_search');
                    return sharedSearch;
                }
                const caller = args && args.signal;
                const signal = fromFallback ? (caller || fallbackAbort.signal) : (caller ? AbortSignal.any([turnClock.signal, caller]) : turnClock.signal);
                const promise = runSearch({ ...(args || {}), signal }, opts);
                if (!fromFallback) {
                    sharedSearch = promise;
                    promise.then(() => { if (sharedSearch === promise) sharedSearch = null; }, () => { if (sharedSearch === promise) sharedSearch = null; });
                }
                return promise;
            };
            const cfg = agent.modelConfig();
            const key = user ? 'u:' + user.id : 'ip:' + clientIp(req);
            const turns = agent.takeTurn(key);
            const hint = cleanIntent(body.intent);
            const overBudget = agent.overBudget(await agent.tokensToday(pool), cfg.dailyTokenBudget);
            const ordinalPick = pickOrdinal(message, body.state);
            if (ordinalPick && ordinalPick.ask) {
                let reply = 'I only have one place on screen from the last answer. Which earlier pick did you mean?';
                if (ordinalPick.lastId && typeof tools.venuesByIds === 'function') {
                    const named = await tools.venuesByIds([ordinalPick.lastId, ordinalPick.earlierId].filter(Boolean));
                    const byId = new Map(named.map(card => [String(card.id), card.name]));
                    const lastName = byId.get(String(ordinalPick.lastId));
                    const earlierName = ordinalPick.earlierId ? byId.get(String(ordinalPick.earlierId)) : '';
                    if (lastName && earlierName) reply = 'I only showed ' + lastName + ' last; did you mean #' + ordinalPick.n + ' from the earlier list, ' + earlierName + '?';
                    else if (lastName) reply = 'I only showed ' + lastName + ' last. Which earlier pick did you mean?';
                }
                const payload = { ok: true, source: 'directory', grounded: true, reply, venues: [], events: [],
                    suggestions: ['Show the list again'], needs_location: false, show_on_map: false, action: null, notes: [],
                    retrieval_mode: 'directory', fallback_active: false, fallback_reason: null,
                    state: carryState(body.state, body.state && body.state.search, shownIds(body.state)), session_id: sessionId };
                console.log('[concierge-v2] source=directory model=- rounds=0 tools=ordinal venues=0 events=0 grounded=true fallback=- ms=%d tokens_in=0 tokens_out=0', Date.now() - started);
                return finish(payload);
            }
            if (ordinalPick && ordinalPick.id) {
                const details = await tools.getVenueDetails({ venue_id: ordinalPick.id });
                if (details && details.found) {
                    const cards = details.cards || [];
                    const payload = { ok: true, source: 'directory', grounded: true, reply: agent.safeReply(cards, details.event_cards || [], {}), venues: cards, events: details.event_cards || [],
                        suggestions: ['Cheaper options', 'Show on map'], needs_location: false, show_on_map: false, action: null, notes: [],
                        retrieval_mode: 'directory', fallback_active: false, fallback_reason: null,
                        state: carryState(body.state, body.state && body.state.search, cards.map(v => v.id)), session_id: sessionId };
                    console.log('[concierge-v2] source=directory model=- rounds=0 tools=ordinal venues=%d events=%d grounded=true fallback=- ms=%d tokens_in=0 tokens_out=0', payload.venues.length, payload.events.length, Date.now() - started);
                    return finish(payload);
                }
            }
            let result = null, fallbackReason = null;
            const shownCards = await tools.venuesByIds(shownIds(body.state));
            stopTurn = () => turnClock.abort();
            if (controller.signal.aborted) stopTurn(); else controller.signal.addEventListener('abort', stopTurn, { once: true });
            hardStop = setTimeout(stopTurn, 8200);
            const fallbackAbort = new AbortController();
            let directoryPromise = null;
            const ensureDirectory = () => {
                if (!directoryPromise) directoryPromise = deterministicTurn({ message, history, state: body.state, page, tools, applyPageContext, hasLocation: Boolean(location), hint, signal: fallbackAbort.signal }).then(value => value, () => null);
                return directoryPromise;
            };
            let modelSpoke = false;
            let leadSent = false;
            if (stream) send('status', { tool: 'search_venues', label: 'Looking through SceneLink…' });
            leadTimer = setTimeout(() => {
                if (modelSpoke || closed) return;
                ensureDirectory().then(value => {
                    if (!stream || !value || modelSpoke || closed || !value.reply) return;
                    send('delta', { text: value.reply });
                    leadSent = true;
                }).catch(() => {});
            }, 1200);
            if (!aiConsent) fallbackReason = 'consent_required';
            else if (!agent.llmEnabled()) fallbackReason = 'llm_off';
            else if (turns > cfg.perKeyDailyTurns) fallbackReason = 'daily_turns';
            else if (overBudget) fallbackReason = 'budget';
            else {
                try {
                    const shown = shownCards;
                    result = await agent.runConciergeAgent({
                        message, history, page, tools, shown, signedIn: Boolean(user), personalize, hasLocation: Boolean(location), searchIntent: hint,
                        signal: turnClock.signal, safetyKey: agent.safetyIdentifier(key),
                        onDelta: text => {
                            modelSpoke = true;
                            clearTimeout(leadTimer);
                            if (leadSent) { send('reset', {}); leadSent = false; }
                            send('delta', { text });
                        },
                        onStatus: tool => send('status', { tool, label: STATUS_LABELS[tool] || 'Working…' }),
                        onReset: () => send('reset', {})
                    });
                    agent.recordUsage(result.model, result.usage);
                    agent.usage.llm_turns++; agent.usage.rounds += result.rounds; agent.usage.tool_calls += result.tools_used.length;
                } catch (err) {
                    if (closed) { clearInterval(heartbeat); clearTimeout(hardStop); return; }
                    const status = Number.isInteger(err && err.status) ? err.status : null;
                    const code = err && typeof err.code === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(err.code) ? err.code : null;
                    const aborted = Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR' || /abort/i.test(String(err.message || ''))));
                    fallbackReason = aborted ? 'timeout' : (status === 404 || code === 'model_not_found') ? 'model_not_found' : status ? 'provider_' + status : (code || 'model_error');
                    agent.usage.errors++;
                    console.warn('[concierge-v2] model unavailable reason=%s status=%s code=%s', fallbackReason, status == null ? '-' : String(status), code || '-');
                    send('reset', {});
                    result = null;
                }
            }
            let payload;
            if (result) {
                fallbackAbort.abort();
                agent.noteSuccess();
                result.venues = dedupeVenueRows(result.venues);
                payload = { ok: true, source: 'openai', grounded: result.grounded, reply: result.reply, venues: result.venues, events: result.events,
                    suggestions: result.suggestions, needs_location: result.needs_location, show_on_map: result.show_on_map, action: result.action, notes: result.notes,
                    retrieval_mode: 'llm', fallback_active: false, fallback_reason: null,
                    ai_consent: aiConsent,
                    state: carryState(body.state, null, result.venues.map(v => v.id)), session_id: sessionId };
            } else {
                send('status', { tool: 'directory', label: 'Searching the SceneLink directory…' });
                const remain = Math.max(200, 9500 - (Date.now() - started));
                let budgetTimer = null;
                const raced = await Promise.race([
                    ensureDirectory().then(value => ({ value })),
                    new Promise(resolve => { budgetTimer = setTimeout(() => resolve({ expired: true }), remain); })
                ]);
                clearTimeout(budgetTimer);
                if (raced.expired) fallbackAbort.abort();
                const pricedShown = [...shownCards].sort((a, b) => (Number(a.listed_price_level != null ? a.listed_price_level : a.price_level) || 9) - (Number(b.listed_price_level != null ? b.listed_price_level : b.price_level) || 9) || String(a.name || '').localeCompare(String(b.name || '')));
                for (const card of pricedShown) {
                    const level = Number(card.listed_price_level);
                    if (card.price_level == null && Number.isInteger(level) && level >= 1 && level <= 4) {
                        card.price_level = level;
                        card.price_label = '$'.repeat(level);
                    }
                }
                let d = raced.expired || !raced.value ? null : raced.value;
                const pricedFollowUp = cheaperAsk(message);
                if (pricedFollowUp && (!d || (!d.venues.length && !d.events.length)) && !(d && d.keep_empty)) {
                    console.info('[concierge-v2] fallback step=shown_price ms=%d rows=%d', Date.now() - started, pricedShown.length);
                    d = { reply: pricedShown.length ? agent.safeReply(pricedShown, [], { note: guest.shownPriceNote() }) : 'Tell me a neighborhood or a cuisine and I’ll pull SceneLink picks.', venues: pricedShown, events: [], suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation: Boolean(location) }), search: body.state && body.state.search || null };
                } else if (!d || (!d.venues.length && !d.events.length)) {
                    const honest = intentTimeoutReply(message);
                    if (honest) d = { reply: honest, venues: [], events: [], suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation: Boolean(location) }), search: body.state && body.state.search || null };
                    else if (!d) d = { reply: 'Tell me a neighborhood or a cuisine and I’ll pull SceneLink picks.', venues: [], events: [], suggestions: agent.defaultSuggestions({ venues: [], events: [], hasLocation: Boolean(location) }), search: null };
                }
                d.venues = dedupeVenueRows(d.venues || []);
                agent.usage.fallback_turns++;
                if (typeof agent.noteFallback === 'function') agent.noteFallback(fallbackReason);
                const showMap = /\bmap\b/i.test(message);
                payload = { ok: true, source: 'directory', grounded: true, reply: d.reply, venues: d.venues, events: d.events, suggestions: d.suggestions,
                    needs_location: Boolean(d.needs_location) && !location, show_on_map: showMap, action: null, notes: [],
                    retrieval_mode: 'directory', fallback_active: true, fallback_reason: fallbackReason || 'directory',
                    notice: fallbackReason && fallbackReason !== 'llm_off' && fallbackReason !== 'consent_required' ? 'The AI assistant is busy right now, so these are straight SceneLink directory results.' : null,
                    ai_consent: aiConsent,
                    state: carryState(body.state, d.search || null, d.venues.map(v => v.id)), session_id: sessionId };
            }
            const ms = Date.now() - started;
            console.log('[concierge-v2] source=%s model=%s rounds=%d tools=%s venues=%d events=%d grounded=%s fallback=%s ms=%d tokens_in=%d tokens_out=%d',
                payload.source, result ? result.model : '-', result ? result.rounds : 0, result ? result.tools_used.join('+') || '-' : '-', payload.venues.length, payload.events.length,
                payload.grounded, fallbackReason || '-', ms, result ? result.usage.input_tokens : 0, result ? result.usage.output_tokens : 0);
            analyticsWrites.insert(pool, `INSERT INTO analytics_events (event, user_id, anon, session_id, properties) VALUES ($1, $2, $3, $4, $5)`,
                ['concierge_chat', user ? user.id : null, !user, sessionId, JSON.stringify({
                    message_length: message.length, source: payload.source, model: result ? result.model : null, rounds: result ? result.rounds : 0,
                    tools_used: result ? result.tools_used : [], matches: payload.venues.length, events: payload.events.length, grounded: payload.grounded,
                    fallback: fallbackReason, input_tokens: result ? result.usage.input_tokens : 0, output_tokens: result ? result.usage.output_tokens : 0,
                    est_cost_usd: result ? result.usage.est_cost_usd : 0, ms, streamed: stream
                })], user ? user.id : null).catch(() => {});
            if (payload.state && !payload.state.search && Date.now() - started < 9000) {
                try {
                    const conv = await resolveConversation({ pool, message, history, context: { search: body.state && body.state.search }, parse: classifyIntent });
                    payload.state.search = searchContextFor(conv.filters, payload.venues) || null;
                } catch (_) {}
            }
            for (const card of payload.venues || []) delete card.listed_price_level;
            clearTimeout(hardStop);
            clearTimeout(leadTimer);
            controller.signal.removeEventListener('abort', stopTurn);
            return finish(payload);
        } catch (err) {
            clearTimeout(hardStop);
            clearTimeout(leadTimer);
            agent.usage.errors++;
            console.error('[concierge-v2] request failed code=%s', err && (err.code || err.name) || 'unknown');
            clearInterval(heartbeat);
            if (closed || res.writableEnded) return;
            const failure = { ok: false, error: 'Concierge is having trouble right now. Try again in a moment, or browse Explore.' };
            if (stream) { send('error', failure); return res.end(); }
            return res.status(500).json(failure);
        }
    });

    // Non-secret readiness. Model names, booleans and counts only — never the API key or message text.
    let healthCache = { at: 0, value: null };
    router.get('/health', async (req, res) => {
        res.setHeader('Cache-Control', 'private, no-store');
        const cfg = agent.modelConfig();
        const snap = agent.usageSnapshot();
        const provider = agent.diagnosticsSnapshot();
        if (Date.now() - healthCache.at > 15000) {
            healthCache = { at: Date.now(), value: await agent.readPersistedFallback(pool) };
        }
        const fallback = agent.fallbackStatus(snap, healthCache.value);
        res.json({
            ok: true,
            llm_enabled: agent.llmEnabled(),
            key_configured: Boolean(process.env.OPENAI_API_KEY && String(process.env.OPENAI_API_KEY).trim()),
            model: cfg.model,
            fast_model: cfg.fastModel,
            fallback_model: cfg.fallbackModel,
            neighborhoods: areas.status(),
            provider: {
                at: provider.at,
                last_status: provider.last_status,
                last_code: provider.last_code,
                last_model: provider.last_model,
                recovered_with: provider.recovered_with,
                model_not_found: provider.model_not_found
            },
            requests: snap.requests,
            llm_turns: snap.llm_turns,
            fallback_turns: snap.fallback_turns,
            fallback_active: fallback.fallback_active,
            last_fallback_reason: fallback.last_fallback_reason,
            last_fallback_at: fallback.last_fallback_at,
            last_llm_success_at: fallback.last_llm_success_at || snap.last_llm_success_at || null,
            errors: snap.errors
        });
    });

    // Aggregate counters only (no message content). Admin session required.
    router.get('/usage', requireAdmin, (req, res) => {
        res.setHeader('Cache-Control', 'private, no-store');
        const cfg = agent.modelConfig();
        res.json({ model: cfg.model, fast_model: cfg.fastModel, fallback_model: cfg.fallbackModel, llm_enabled: agent.llmEnabled(), usage: agent.usageSnapshot(), provider: agent.diagnosticsSnapshot() });
    });

    return router;
}

module.exports = { createChatRouter, deterministicTurn, STATUS_LABELS };
