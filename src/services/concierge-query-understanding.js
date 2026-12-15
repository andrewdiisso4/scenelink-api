'use strict';

// Shared reading of a natural-language place request.
// Adjectives and vibes boost ranking. They are never required text filters.
// Food cuisines stay food. Drink words (cocktails, drinks) are type/vibe signals.

const { parseNeighborhoods } = require('./concierge-constraints');

const STOP = new Set(['a', 'an', 'the', 'in', 'on', 'at', 'of', 'and', 'or', 'to', 'for', 'with', 'me', 'my', 'our', 'near', 'nearby', 'around', 'closest', 'close', 'some', 'something', 'please', 'find', 'show', 'want', 'looking', 'get', 'good', 'great', 'nice', 'best', 'popular', 'really', 'very', 'just', 'boston', 'place', 'places', 'spot', 'spots']);

const ADJECTIVES = {
    trendy: { terms: ['lively', 'upscale', 'date-night', 'date night', 'late-night', 'late night'], quality: true },
    hip: { terms: ['lively', 'upscale', 'date-night', 'date night', 'late-night', 'late night'], quality: true },
    stylish: { terms: ['lively', 'upscale', 'date-night', 'date night'], quality: true },
    chic: { terms: ['upscale', 'date-night', 'date night', 'lively'], quality: true },
    buzzy: { terms: ['lively', 'late-night', 'late night', 'groups'], quality: true },
    cozy: { terms: ['low-key', 'low key', 'casual', 'intimate'] },
    intimate: { terms: ['low-key', 'low key', 'date-night', 'date night', 'casual'] },
    quiet: { terms: ['low-key', 'low key', 'casual'] },
    lively: { terms: ['lively', 'groups'] },
    rowdy: { terms: ['lively', 'groups'] },
    bustling: { terms: ['lively', 'groups'] },
    upscale: { terms: ['upscale'], quality: true },
    fancy: { terms: ['upscale'], quality: true },
    romantic: { terms: ['date-night', 'date night', 'intimate', 'romantic'] },
    chill: { terms: ['casual', 'low-key', 'low key'] },
    casual: { terms: ['casual', 'low-key', 'low key'] },
    relaxed: { terms: ['casual', 'low-key', 'low key'] }
};

const VIBE_KEY_TERMS = {
    romantic: ['date-night', 'date night', 'romantic', 'intimate'],
    rooftop: ['rooftop', 'roof deck', 'terrace', 'skyline'],
    cocktail: ['cocktail', 'speakeasy', 'mixology', 'martini'],
    nightclub: ['nightclub', 'club', 'dance'],
    livemusic: ['live music', 'jazz', 'music'],
    casual: ['casual', 'low-key', 'low key'],
    fine: ['upscale', 'fine dining'],
    brunch: ['brunch'],
    sports: ['sports'],
    lgbtq: ['lgbtq'],
    hiddengem: ['hidden gem'],
    trendy: ADJECTIVES.trendy.terms,
    cozy: ADJECTIVES.cozy.terms,
    lively: ADJECTIVES.lively.terms
};

const FOOD = [
    ['mexican', ['mexican', 'taco', 'tacos', 'taqueria', 'burrito', 'burritos']],
    ['italian', ['italian', 'pasta', 'pizza', 'trattoria', 'osteria']],
    ['japanese', ['japanese', 'sushi', 'ramen', 'izakaya']],
    ['chinese', ['chinese', 'dim sum', 'szechuan']],
    ['thai', ['thai']],
    ['indian', ['indian', 'curry', 'tandoor']],
    ['french', ['french', 'brasserie', 'bistro']],
    ['mediterranean', ['mediterranean']],
    ['greek', ['greek']],
    ['korean', ['korean']],
    ['vietnamese', ['vietnamese']],
    ['spanish', ['spanish', 'tapas']],
    ['seafood', ['seafood', 'oyster', 'oysters', 'lobster']],
    ['steakhouse', ['steak', 'steakhouse']],
    ['american', ['burger', 'diner']],
    ['bbq', ['bbq', 'barbecue']],
    ['vegan', ['vegan']],
    ['vegetarian', ['vegetarian']]
];

const DRINK_WORDS = new Set(['cocktail', 'cocktails', 'drink', 'drinks', 'mixology', 'martini', 'martinis', 'speakeasy', 'speakeasies', 'booze', 'bar', 'bars']);

const SOFT_FEATURES = [
    ['roof deck', ['roof deck', 'rooftop', 'terrace', 'skyline']],
    ['rooftop', ['rooftop', 'roof deck', 'terrace', 'skyline']],
    ['patio', ['patio', 'outdoor seating', 'outdoor']],
    ['oysters', ['oyster', 'oysters', 'raw bar']],
    ['oyster', ['oyster', 'oysters']],
    ['waterfront', ['waterfront', 'harbor']],
    ['fireplace', ['fireplace']],
    ['garden', ['garden']],
    ['live music', ['live music', 'jazz']]
];

const TYPE_RULES = [
    { re: /\b(cocktail(?:\s+|-)(?:bars?|lounges?)|speakeas(?:y|ies)|mixology|craft cocktails?|martinis?)\b/i, type: 'cocktail_bar' },
    { re: /\bwine\s+bars?\b/i, type: 'wine_bar' },
    { re: /\b(coffee\s+shops?|caf[eé]s?|espresso)\b/i, type: 'cafe' },
    { re: /\b(brewer(?:y|ies)|brewpubs?)\b/i, type: 'brewery' },
    { re: /\bpubs?\b/i, type: 'pub' },
    { re: /\blounges?\b/i, type: 'lounge' },
    { re: /\b(nightclubs?|dance\s+clubs?|nightlife)\b/i, type: 'nightlife' },
    { re: /\bclubs?\b/i, type: 'nightlife' },
    { re: /\bbars?\b/i, type: 'bar' },
    { re: /\b(restaurants?|dinner|dining)\b/i, type: 'restaurant' }
];

const NIGHTLIFE_AREAS = new Set(['seaport', 'south boston', 'southie', 'fenway', 'downtown', 'back bay', 'south end', 'cambridge', 'somerville', 'allston', 'brighton', 'leather district']);

function unique(list) {
    const out = [];
    for (const item of list) {
        const value = String(item || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (value && !out.includes(value)) out.push(value);
    }
    return out;
}

function words(text) {
    return String(text || '').toLowerCase().match(/[a-z0-9]+(?:'[a-z0-9]+)?/g) || [];
}

function whitespaceTokens(text) {
    return String(text || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
}

function understandMessage(message) {
    const text = String(message || '').slice(0, 500);
    const lower = text.toLowerCase();
    const foundTypes = [];
    for (const rule of TYPE_RULES) {
        if (rule.re.test(lower) && !foundTypes.includes(rule.type)) foundTypes.push(rule.type);
    }
    // "cocktail lounge" is a cocktail bar, not a generic lounge beside it.
    let venueTypes = foundTypes.slice();
    if (venueTypes.includes('wine_bar')) venueTypes = venueTypes.filter(type => type !== 'bar' && type !== 'pub');
    if (venueTypes[0] === 'cocktail_bar') venueTypes = venueTypes.filter(type => type !== 'lounge' && type !== 'bar');
    const venueType = venueTypes.length === 1 ? venueTypes[0] : null;
    const cuisines = [];
    for (const [cuisine, keys] of FOOD) {
        if (keys.some(key => new RegExp('\\b' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(lower))) cuisines.push(cuisine);
    }
    const rankTokens = [];
    let quality = false;
    for (const [word, spec] of Object.entries(ADJECTIVES)) {
        if (new RegExp('\\b' + word + '\\b', 'i').test(lower)) {
            rankTokens.push(...spec.terms, word);
            if (spec.quality) quality = true;
        }
    }
    if (/\bdate\s+night\b|\bromantic\b|\banniversary\b/.test(lower)) rankTokens.push('date-night', 'date night', 'romantic');
    if (/\blate[\s-]?night\b|\bopen late\b|\bafter midnight\b/.test(lower)) rankTokens.push('late-night', 'late night');
    const softTokens = [];
    for (const [feature, terms] of SOFT_FEATURES) {
        if (new RegExp('\\b' + feature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(lower)) {
            // A feature that already selected the venue type stays a boost, not a hard word.
            if (feature === 'live music' && venueType === 'nightlife') rankTokens.push(...terms);
            else softTokens.push(...terms);
        }
    }
    let open = null;
    if (/\blate[\s-]?night\b|\bopen late\b|\bafter midnight\b/.test(lower)) open = 'late';
    else if (/\btonight\b|\bthis evening\b/.test(lower)) open = 'tonight';
    else if (/\bopen now\b|\bright now\b/.test(lower)) open = 'now';
    let priceMax = null;
    if (/\b(?:cheap|cheaper|budget|affordable|inexpensive)\b/.test(lower)) priceMax = 2;
    const nearMe = /\b(?:near me|nearby|closest|around me|close to me)\b/.test(lower);
    const neighborhoods = parseNeighborhoods(text).filter(name => name !== 'Boston');
    const recognized = new Set([...Object.keys(ADJECTIVES), ...STOP, ...DRINK_WORDS, 'night', 'late', 'open', 'date', 'shop', 'coffee', 'cocktail', 'cocktails', 'bar', 'bars', 'pub', 'pubs', 'cafe', 'café', 'espresso']);
    for (const cuisine of cuisines) recognized.add(cuisine);
    for (const [, keys] of FOOD) keys.forEach(key => key.split(/\s+/).forEach(part => recognized.add(part)));
    const unknown = words(lower).filter(word => !recognized.has(word) && !neighborhoods.some(name => name.toLowerCase().includes(word)));
    const concrete = Boolean(venueType || cuisines.length || softTokens.length || neighborhoods.length);
    return {
        venueType,
        venueTypes,
        cuisines: unique(cuisines),
        softTokens: unique(softTokens),
        rankTokens: unique(rankTokens),
        open,
        priceMax,
        nearMe,
        quality,
        neighborhoods,
        unknown,
        concrete,
        nonsense: !concrete && !rankTokens.length
    };
}

function drinkCue(value) {
    const text = String(value || '').toLowerCase().trim();
    if (!text || !DRINK_WORDS.has(text)) return null;
    if (text === 'bar' || text === 'bars' || text === 'drink' || text === 'drinks' || text === 'booze') return 'bar';
    return 'cocktail_bar';
}

function termsForVibeKeys(keys) {
    const terms = [];
    for (const key of Array.isArray(keys) ? keys : []) {
        const known = VIBE_KEY_TERMS[String(key || '').toLowerCase()];
        if (known) terms.push(...known);
        else terms.push(String(key || ''));
    }
    return unique(terms);
}

function hardPriceCap(filters = {}) {
    const cap = Number.isInteger(filters.priceMax) ? filters.priceMax : Number.isInteger(filters.budget) ? filters.budget : null;
    if (!cap || cap < 1 || cap > 4) return null;
    const message = String(filters.original || '');
    // "Upscale" is a ranking hint. A cap inherited from an earlier turn, or set by
    // cheap / $ / budget, still limits the directory.
    if (message && /\b(?:upscale|fancy|fine dining)\b/i.test(message) && !/\b(?:cheap|cheaper|budget|affordable|inexpensive)\b|\$/.test(message)) return null;
    return cap;
}

// Tool args + free text → one retrieval plan. Explicit tool fields win when set.
function planRetrieval(args = {}) {
    const text = understandMessage(args.query_text || '');
    const vibeTerms = termsForVibeKeys(args.vibes);
    const cuisineArgs = [];
    let drinkType = null;
    for (const raw of Array.isArray(args.cuisines) ? args.cuisines : []) {
        const cue = drinkCue(raw);
        const food = understandMessage(raw);
        if (cue) drinkType = drinkType || cue;
        else if (food.cuisines.length) cuisineArgs.push(...food.cuisines);
        else if (ADJECTIVES[String(raw || '').toLowerCase()]) vibeTerms.push(...ADJECTIVES[String(raw).toLowerCase()].terms);
        else if (String(raw || '').trim()) text.softTokens.push(String(raw).toLowerCase().trim());
    }
    const explicitType = typeof args.venue_type === 'string' ? args.venue_type : null;
    const venueType = explicitType || text.venueType || drinkType;
    const foodCuisines = unique([...cuisineArgs, ...text.cuisines]);
    const softTokens = unique(text.softTokens).filter(token => {
        if (venueType === 'cocktail_bar' && /cocktail|speakeasy|mixology|martini/.test(token)) return false;
        if (venueType === 'cafe' && /coffee|cafe|espresso/.test(token)) return false;
        if (venueType === 'brewery' && /brew/.test(token)) return false;
        return true;
    });
    const rankTokens = unique([...text.rankTokens, ...vibeTerms, ...softTokens]);
    const hinted = new Set([venueType, text.venueType, drinkType].filter(Boolean));
    if (hinted.has('cocktail_bar')) rankTokens.push('cocktail', 'speakeasy', 'mixology', 'lounge');
    if (hinted.has('wine_bar')) rankTokens.push('wine');
    if (hinted.has('cafe')) rankTokens.push('coffee', 'cafe', 'espresso');
    if (hinted.has('brewery')) rankTokens.push('brewery', 'beer');
    if (hinted.has('pub')) rankTokens.push('pub');
    const focus = words(args.query_text || '').filter(word => !STOP.has(word) && !ADJECTIVES[word] && word.length > 2);
    const areas = [];
    for (const name of [...(Array.isArray(args.neighborhoods) ? args.neighborhoods : []), ...text.neighborhoods]) {
        const found = parseNeighborhoods(String(name));
        for (const area of found) if (area !== 'Boston' && !areas.includes(area)) areas.push(area);
    }
    const open = ['now', 'tonight', 'late'].includes(args.open) ? args.open : text.open;
    const explicitPrice = Number.isInteger(args.price_max) && args.price_max >= 1 && args.price_max <= 4 ? args.price_max : null;
    const priceMax = explicitPrice || text.priceMax;
    const quality = text.quality || vibeTerms.some(term => ['lively', 'upscale', 'date-night', 'date night', 'late-night', 'late night'].includes(term));
    const matchTerms = unique(whitespaceTokens(args.query_text || '').filter(token => {
        const bare = token.replace(/^[^a-z0-9%]+|[^a-z0-9%]+$/g, '');
        if (!bare || bare === '_' || STOP.has(bare) || ADJECTIVES[bare]) return false;
        return /[a-z0-9]/.test(bare);
    }));
    return {
        venueType,
        foodCuisines,
        softTokens,
        rankTokens: unique(rankTokens),
        matchTerms,
        areas: areas.slice(0, 6),
        open,
        priceMax,
        nearMe: args.near_me === true || text.nearMe,
        focus,
        quality,
        nonsense: text.nonsense && !explicitType && !cuisineArgs.length && !vibeTerms.length && !(Array.isArray(args.neighborhoods) && args.neighborhoods.length)
    };
}

function nightlifeArea(name) {
    return NIGHTLIFE_AREAS.has(String(name || '').toLowerCase().trim());
}

// Arguments for the model-free directory search. query_text is the user's words.
function directorySearchArgs({ message, filters = {}, hasLocation = false, page = null, nearRe = /\b(near me|nearby|closest|close to me|around me|walking distance|closer)\b/i } = {}) {
    const understood = understandMessage(message);
    const times = Array.isArray(filters.times) ? filters.times : [];
    const after = times.find(item => /^after:\d{2}:\d{2}$/.test(item));
    const typeMap = { restaurant: 'restaurant', bar: 'bar', pub: 'pub', lounge: 'lounge', cocktail_bar: 'cocktail_bar', cafe: 'cafe', club: 'nightlife', nightlife: 'nightlife', wine_bar: 'wine_bar', brewery: 'brewery' };
    const open = after ? null : times.includes('latenight') || understood.open === 'late' ? 'late' : times.includes('tonight') || understood.open === 'tonight' ? 'tonight' : understood.open === 'now' ? 'now' : null;
    return {
        query_text: message,
        neighborhoods: filters.neighborhoods || [],
        cuisines: filters.cuisines || [],
        vibes: termsForVibeKeys(filters.vibes || []),
        venue_type: typeMap[filters.venueType] || understood.venueType || null,
        price_max: hardPriceCap({ original: message, budget: filters.priceMax || filters.budget || null }),
        open,
        open_at: after ? after.slice(6) : null,
        near_me: nearRe.test(message),
        near_venue_id: page && page.type === 'venue' && nearRe.test(message) ? page.id : null,
        radius_miles: null,
        sort: hasLocation && nearRe.test(message) ? 'distance' : 'best',
        exclude_ids: [],
        limit: 6
    };
}

module.exports = {
    understandMessage, planRetrieval, termsForVibeKeys, hardPriceCap, nightlifeArea, directorySearchArgs,
    ADJECTIVES, VIBE_KEY_TERMS, DRINK_WORDS
};
