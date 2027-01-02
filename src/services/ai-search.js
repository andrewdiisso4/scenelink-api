'use strict';

// One directory search for the header, Explore, the map, events, and Concierge.
// Rules understand the query even when the model is off. Vibes boost ranking
// only. A response never adds a vibe, rating, or place that is not on the row.

const { understandMessage, ADJECTIVES, nightlifeArea } = require('./concierge-query-understanding');
const { expand, regionPeers, venuePredicateSQL, suggest, bySlug } = require('./neighborhoods');
const { DISCOVERY_HAY, searchVector, eventSearchVector } = require('./venue-search-sql');
const { aliasedTypeSQL } = require('./concierge-query-constraints');
const { reviewedPriceSQL } = require('./venue-facts');
const { availableVenueSQL, publicVenue } = require('./venue-helpers');
const { visibleDiscoveryHotSQL } = require('./venue-duplicate-discovery');
const { openNowStatus } = require('./opening-hours');
const { EVENT_TODAY_SQL, EVENT_WEEKEND_SQL } = require('./event-calendar');
const { groupEventSlots, collapseRecurring } = require('./event-grouping');
const { postOpenAI, formatTimings } = require('./openai-http');

const HAY = DISCOVERY_HAY;
const SEARCH = searchVector('v');
const EVENT_SEARCH = eventSearchVector('e');
const ADJECTIVE_WORDS = new Set(Object.keys(ADJECTIVES));
const STOP = new Set(['a', 'an', 'the', 'in', 'on', 'at', 'of', 'and', 'or', 'to', 'for', 'with', 'me', 'my', 'our', 'near', 'nearby', 'around', 'closest', 'close', 'some', 'something', 'anything', 'please', 'find', 'show', 'want', 'looking', 'get', 'good', 'great', 'nice', 'best', 'popular', 'really', 'very', 'just', 'boston', 'place', 'places', 'spot', 'spots', 'only', 'that', 'this', 'from', 'into', 'over', 'under', 'than', 'too', 'not', 'no', 'any', 'your', 'you', 'is', 'are', 'it', 'its', 'be', 'have', 'has', 'was', 'were', 'but', 'so', 'if', 'as', 'by', 'out', 'up', 'down', 'there', 'here', 'what', 'where', 'when', 'who', 'how', 'can', 'could', 'would', 'should', 'i', 'im', 'lets', 'about', 'tonight', 'today', 'tomorrow', 'now', 'open', 'late', 'night', 'food', 'dinner', 'dining', 'lunch', 'brunch', 'breakfast', 'seating', 'view', 'views', 'rooftop', 'outdoor', 'patio', 'cheap', 'cheaper', 'budget', 'affordable', 'inexpensive', 'restaurant', 'restaurants', 'bar', 'bars', 'cocktail', 'cocktails', 'cafe', 'cafes', 'pub', 'pubs', 'lounge', 'lounges', 'things', 'stuff', 'activities', 'activity', 'ideas', 'idea', 'fun', 'do', 'doing', 'going', 'weekend']);
const CUISINE_WORDS = {
  mexican: ['mexican', 'taco', 'tacos', 'taqueria', 'burrito', 'burritos'],
  italian: ['italian', 'pasta', 'pizza', 'trattoria', 'osteria'],
  japanese: ['japanese', 'sushi', 'ramen', 'izakaya'],
  chinese: ['chinese', 'dim', 'sum', 'szechuan'],
  thai: ['thai'],
  indian: ['indian', 'curry', 'tandoor'],
  french: ['french', 'brasserie', 'bistro'],
  mediterranean: ['mediterranean'],
  greek: ['greek'],
  korean: ['korean'],
  vietnamese: ['vietnamese'],
  spanish: ['spanish', 'tapas'],
  seafood: ['seafood', 'oyster', 'oysters', 'lobster'],
  steakhouse: ['steak', 'steakhouse'],
  american: ['burger', 'diner'],
  bbq: ['bbq', 'barbecue'],
  vegan: ['vegan'],
  vegetarian: ['vegetarian']
};
const TYPE_WORDS = {
  cocktail_bar: ['cocktail', 'speakeasy', 'mixology'],
  wine_bar: ['wine'],
  brewery: ['brewery', 'brew'],
  cafe: ['coffee', 'cafe', 'espresso'],
  pub: ['pub'],
  lounge: ['lounge'],
  nightlife: ['nightclub', 'club'],
  restaurant: ['restaurant'],
  bar: ['bar', 'pub', 'lounge', 'cocktail'],
  sports_bar: ['sports bar']
};
const VOCAB = uniqueVocab();
const SEARCH_MODEL = 'gpt-6-luna';
// Measured on the same parse payload: gpt-6-luna finishes in about 0.7s and
// gpt-6.1-terra takes about 1.7s, past the wait. AI_SEARCH_MODEL overrides this.
const PARSE_MODEL = 'gpt-6-luna';
const PARSE_WAIT_MS = 1100;
const PARSE_HARD_MS = 6000;
const PARSE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['neighborhoods', 'cuisines', 'venue_type', 'vibes', 'features', 'price_max', 'open', 'keywords'],
  properties: {
    neighborhoods: { type: 'array', items: { type: 'string' } },
    cuisines: { type: 'array', items: { type: 'string' } },
    venue_type: { type: ['string', 'null'], enum: ['restaurant', 'bar', 'cocktail_bar', 'cafe', 'nightlife', 'wine_bar', 'brewery', 'pub', 'lounge', null] },
    vibes: { type: 'array', items: { type: 'string' } },
    features: { type: 'array', items: { type: 'string', enum: ['rooftop', 'outdoor', 'view', 'brunch', 'live_music', 'food'] } },
    price_max: { type: ['integer', 'null'] },
    open: { type: ['string', 'null'], enum: ['now', 'tonight', 'late', null] },
    keywords: { type: 'array', items: { type: 'string' } }
  }
};

const trgmByPool = new WeakMap();
const resultCache = new WeakMap();
const parseCache = new Map();

function unique(list) {
  const out = [];
  for (const item of list) {
    const value = String(item || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}
function clamp(value, fallback, min, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function tokensOf(text) {
  return String(text || '').toLowerCase().split(/\s+/).map(token => token.replace(/^[^a-z0-9%]+|[^a-z0-9%]+$/g, '')).filter(token => token && token !== '_');
}
function blobSQL() {
  return `lower(COALESCE(v.name,'') || ' ' || COALESCE(v.type,'') || ' ' || COALESCE(v.category,'') || ' ' || COALESCE(v.cuisine,'') || ' ' || COALESCE(v.description,'') || ' ' || COALESCE(v.short_desc,'') || ' ' || COALESCE(v.vibe,'') || ' ' || COALESCE(v.vibe_tags::text,'') || ' ' || COALESCE(v.tags::text,'') || ' ' || COALESCE(v.features::text,'') || ' ' || COALESCE(v.neighborhood,''))`;
}
function safeWord(word) {
  return /^[a-z0-9][a-z0-9 -]{0,40}$/.test(word);
}
function uniqueVocab() {
  const words = new Set();
  const add = value => String(value || '').toLowerCase().split(/[^a-z0-9]+/).forEach(part => { if (part.length >= 4 && part.length <= 16) words.add(part); });
  Object.keys(CUISINE_WORDS).forEach(add);
  Object.values(CUISINE_WORDS).forEach(list => list.forEach(add));
  Object.values(TYPE_WORDS).forEach(list => list.forEach(add));
  ['rooftop', 'patio', 'terrace', 'brunch', 'jazz', 'speakeasy', 'mixology', 'cocktail', 'music', 'sushi', 'ramen', 'tacos', 'oyster', 'oysters', 'skyline', 'outdoor', 'view'].forEach(add);
  return [...words];
}
function trigramSimilarity(a, b) {
  const grams = value => {
    const text = '  ' + value + ' ';
    const out = [];
    for (let i = 0; i < text.length - 2; i++) out.push(text.slice(i, i + 3));
    return out;
  };
  const left = grams(a);
  const right = grams(b);
  const bag = new Map();
  for (const gram of left) bag.set(gram, (bag.get(gram) || 0) + 1);
  let shared = 0;
  for (const gram of right) {
    const count = bag.get(gram) || 0;
    if (!count) continue;
    shared += 1;
    bag.set(gram, count - 1);
  }
  return shared / (left.length + right.length - shared);
}
// "coctail" becomes "cocktail" before SQL. Only the type, cuisine, and tag
// vocabulary is eligible, and only a close trigram match is rewritten.
function correctTypos(text) {
  return String(text || '').replace(/\b[a-z]{4,16}\b/g, word => {
    if (VOCAB.includes(word) || STOP.has(word)) return word;
    let best = word;
    let score = 0.5;
    for (const term of VOCAB) {
      if (Math.abs(term.length - word.length) > 2) continue;
      const next = trigramSimilarity(word, term);
      if (next > score) { score = next; best = term; }
    }
    return best;
  });
}
function wantsEvents(parsed) {
  if (!parsed || !parsed.raw) return false;
  if (parsed.when === 'weekend' || parsed.when === 'upcoming' || parsed.browse) return true;
  const raw = parsed.raw.toLowerCase();
  if (parsed.open === 'tonight' || parsed.open === 'now') return true;
  if (parsed.features && parsed.features.live_music) return true;
  if ((parsed.keywords || []).length && !(parsed.cuisines || []).length && !parsed.venueType && !(parsed.features && parsed.features.date_night)) return true;
  return /\b(tonight|today|tomorrow|weekend|concerts?|shows?|events?|tickets?|festivals?|comedy|theater|theatre|jazz|djs?|tours?|gigs?|performances?|live music)\b/.test(raw);
}
function eventWindowSQL(parsed) {
  if (!parsed) return null;
  if (parsed.when === 'weekend') return EVENT_WEEKEND_SQL;
  if (parsed.open === 'tonight' || parsed.open === 'now') return `e.date = ${EVENT_TODAY_SQL}`;
  if (parsed.when === 'upcoming') return `e.date BETWEEN ${EVENT_TODAY_SQL} AND (${EVENT_TODAY_SQL} + 6)`;
  return null;
}
// A bare multi-word name ("Harbor & Pine", "Fictional Staging Only Fixture")
// must match every word. Structured queries stay any-term.
function literalNameQuery(parsed) {
  return Boolean(parsed) && !parsed.neighborhoods.length && !parsed.cuisines.length && !parsed.venueType && !parsed.priceMax && !parsed.open
    && !(parsed.featureTerms || []).length && !(parsed.userVibes || []).length && (parsed.keywords || []).length > 1;
}

function applyLandmarks(text) {
  // TD Garden sits in the West End at North Station. The word "garden" is the
  // arena, not an outdoor-seating request and not a beer garden.
  const areas = [];
  let next = String(text || '');
  if (/\btd\s+garden\b/i.test(next)) { areas.push('West End', 'North End'); next = next.replace(/\btd\s+garden\b/ig, ' '); }
  if (/\bnorth\s+station\b/i.test(next)) { areas.push('West End'); next = next.replace(/\bnorth\s+station\b/ig, ' '); }
  return { text: next.replace(/\s+/g, ' ').trim(), areas };
}
function filterToken(token) {
  if (STOP.has(token) || ADJECTIVE_WORDS.has(token)) return true;
  for (const words of Object.values(CUISINE_WORDS)) if (words.includes(token)) return true;
  for (const words of Object.values(TYPE_WORDS)) if (words.includes(token)) return true;
  return false;
}
// "Quincy Market" starts with a town and continues as a place name. "Quincy
// restaurants" and "near Fenway" stay town or place filters.
function leadingLandmarkTokens(lower) {
  const text = String(lower || '').replace(/\s+/g, ' ').trim();
  if (!text || /^(?:near|around|nearby|in|at)\b/.test(text)) return [];
  const tokens = tokensOf(text);
  if (tokens.length < 2) return [];
  let placeLen = 0;
  const max = Math.min(tokens.length - 1, 4);
  for (let n = max; n >= 1; n--) {
    if (expand([tokens.slice(0, n).join(' ')]).recognized) { placeLen = n; break; }
  }
  if (!placeLen) return [];
  const rest = tokens.slice(placeLen).filter(token => !STOP.has(token));
  if (!rest.length || rest.every(filterToken)) return [];
  return tokens.slice(0, placeLen);
}
function sportsBarSQL() {
  const text = `lower(replace(replace(COALESCE(v.type,'') || ' ' || COALESCE(v.category,'') || ' ' || COALESCE(v.name,'') || ' ' || COALESCE(v.tags::text,''), '_', ' '), '-', ' '))`;
  // A sports bar is a bar whose name, category, or tags say sports. "Garden" is not sports.
  return `(${text} ~ '\\msports\\s+bars?\\M' OR (${text} ~ '\\m(bar|pub)\\M' AND ${text} ~ '\\msports\\M'))`;
}
function parseQuery(text) {
  const original = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const corrected = correctTypos(original.toLowerCase());
  const landmarked = applyLandmarks(corrected);
  const raw = corrected;
  const lower = landmarked.text;
  const understood = understandMessage(lower);
  const tokens = tokensOf(lower);
  const counted = tokens.filter(token => !STOP.has(token) || VOCAB.includes(token));
  const drop = new Set(STOP);
  const areaTokens = new Set();
  const keepName = new Set(leadingLandmarkTokens(lower));
  for (const name of understood.neighborhoods) {
    const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (parts.length && parts.every(part => keepName.has(part))) continue;
    parts.forEach(part => { drop.add(part); areaTokens.add(part); });
  }
  for (const token of tokens) {
    if (keepName.has(token)) continue;
    if (token.length > 2 && token.length < 40 && !token.includes('%')) {
      const expanded = expand([token]);
      if (expanded.recognized) { drop.add(token); areaTokens.add(token); }
    }
  }
  for (const cuisine of understood.cuisines) (CUISINE_WORDS[cuisine] || [cuisine]).forEach(word => word.split(/\s+/).forEach(part => { if (!tokens.includes(part)) drop.add(part); }));
  if (understood.venueType) (TYPE_WORDS[understood.venueType] || []).forEach(word => drop.add(word));
  for (const word of ADJECTIVE_WORDS) drop.add(word);
  const keywords = [];
  const focusWords = [];
  for (const token of counted) {
    if (token.length < 2) continue;
    const typed = VOCAB.includes(token) && !areaTokens.has(token);
    if (!drop.has(token) || typed) { if (!keywords.includes(token)) keywords.push(token); }
    else if (!areaTokens.has(token) && !STOP.has(token) && !ADJECTIVE_WORDS.has(token) && !focusWords.includes(token)) focusWords.push(token);
  }
  const features = {
    rooftop: /\b(rooftops?|roof\s*decks?|skyline)\b/i.test(lower),
    outdoor: /\b(outdoor|patios?|terraces?|sidewalk|al fresco|alfresco)\b/i.test(lower),
    view: /\b(views?|skyline|overlook)\b/i.test(lower),
    brunch: /\bbrunch\b/i.test(lower),
    live_music: /\blive\s+music\b|\bjazz\b/i.test(lower),
    food: /\bfood\b/i.test(lower) && !understood.cuisines.length
  };
  const featureGroups = [];
  if (features.rooftop) featureGroups.push(['rooftop', 'roof deck', 'terrace']);
  if (features.outdoor) featureGroups.push(['outdoor', 'patio', 'terrace']);
  if (features.view) featureGroups.push(['view', 'skyline']);
  if (features.brunch) featureGroups.push(['brunch']);
  if (features.live_music) featureGroups.push(['live music', 'concert', 'concerts', 'band', 'bands', 'jazz', 'gig', 'gigs', 'performance', 'performances']);
  const dateNight = /\b(?:date\s+night|first\s+date|anniversary|romantic)\b/.test(lower);
  const intentGroups = [];
  if (dateNight) {
    features.date_night = true;
    // A filter, not a rank term: "date" was matching theatres. Date night means
    // cocktail bars, wine bars, and upscale or romantic restaurants.
    intentGroups.push(['cocktail', 'speakeasy', 'mixology', 'wine', 'romantic', 'upscale', 'date night', 'date-night', 'fine dining']);
    for (let i = keywords.length - 1; i >= 0; i--) {
      if (['date', 'night', 'first', 'anniversary', 'romantic'].includes(keywords[i])) keywords.splice(i, 1);
    }
  }
  const featureTerms = featureGroups.flat();
  if (/\blive\s+music\b/.test(lower)) {
    for (let i = keywords.length - 1; i >= 0; i--) if (keywords[i] === 'live' || keywords[i] === 'music') keywords.splice(i, 1);
  }
  const userVibes = [];
  for (const word of ADJECTIVE_WORDS) if (new RegExp('\\b' + word + '\\b', 'i').test(lower)) userVibes.push(word);
  if (dateNight && !userVibes.includes('romantic')) userVibes.push('romantic');
  const boostTokens = unique(understood.rankTokens.filter(token => !ADJECTIVE_WORDS.has(token)));
  if (/\bfirst\s+date\b/.test(lower)) {
    for (const term of ['date-night', 'date night']) if (!boostTokens.includes(term)) boostTokens.push(term);
  }
  if (understood.open === 'late') boostTokens.push('late-night', 'late night');
  if (/\bsports?\s+bars?\b/i.test(lower) || /\bwatch(?:ing)?\s+(?:the\s+|a\s+)?game\b/i.test(lower)) {
    for (let i = keywords.length - 1; i >= 0; i--) {
      if (['sport', 'sports', 'bar', 'bars', 'watch', 'watching', 'game', 'games'].includes(keywords[i])) keywords.splice(i, 1);
    }
  }
  const natural = tokens.length >= 3 || /\b(with|near|looking|somewhere|tonight)\b/i.test(lower);
  const when = /\b(this\s+weekend|weekend)\b/.test(lower) ? 'weekend' : (/\bthings to do\b|\bwhat to do\b|\bsomething to do\b/.test(lower) ? 'upcoming' : null);
  const structured = Boolean(understood.venueType || understood.cuisines.length || understood.neighborhoods.length || understood.priceMax || understood.open || featureTerms.length || intentGroups.length);
  const browse = !structured && keywords.length === 0 && Boolean(when);
  const resolved = structured || browse;
  let neighborhoods = unique([...understood.neighborhoods, ...landmarked.areas]);
  if (keepName.size) neighborhoods = neighborhoods.filter(name => {
    const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return !(parts.length && parts.every(part => keepName.has(part)));
  });
  return {
    raw, neighborhoods: neighborhoods.slice(0, 4), cuisines: understood.cuisines.slice(),
    venueType: (/\bsports?\s+bars?\b/i.test(lower) || /\bwatch(?:ing)?\s+(?:the\s+|a\s+)?game\b/i.test(lower)) ? 'sports_bar' : understood.venueType, userVibes: unique(userVibes), boostTokens: unique(boostTokens),
    features, featureTerms: unique(featureTerms), featureGroups, intentGroups, keywords: keywords.slice(0, 8), focusWords: focusWords.slice(0, 8),
    corrected: corrected !== original.toLowerCase(), original, when, browse,
    priceMax: understood.priceMax, open: understood.open, nearMe: understood.nearMe,
    tokenCount: counted.length, natural, simpleKeyword: tokens.length > 0 && tokens.length <= 2 && !natural && !resolved,
    resolved, source: 'rules'
  };
}

function publicParsed(parsed) {
  if (!parsed) return null;
  return {
    neighborhoods: parsed.neighborhoods || [],
    cuisines: parsed.cuisines || [],
    venue_type: parsed.venueType || null,
    vibes: parsed.userVibes || [],
    features: Object.keys(parsed.features || {}).filter(key => parsed.features[key]),
    price_max: parsed.priceMax || null,
    open: parsed.open || null,
    keywords: parsed.keywords || [],
    source: parsed.source || 'rules'
  };
}

function tokenMatch(vector, word, add) {
  const term = String(word || '').toLowerCase().trim();
  if (!term) return 'FALSE';
  if (safeWord(term)) {
    const query = term.includes(' ') ? 'phraseto_tsquery' : 'plainto_tsquery';
    return `(${vector} @@ ${query}('simple', ${add(term)}))`;
  }
  return `(${HAY} ILIKE ${add('%' + escapeLike(term) + '%')})`;
}
// One tsquery keeps a single GIN lookup. Separate @@ calls on the same
// document make the planner rebuild the vector and scan every row.
function matchAny(words, add, vector = SEARCH) {
  const terms = [];
  const parts = [];
  for (const word of words || []) {
    const term = String(word || '').toLowerCase().trim();
    if (!term) continue;
    if (safeWord(term) && !term.includes(' ')) { if (!terms.includes(term)) terms.push(term); }
    else parts.push(tokenMatch(vector, term, add));
  }
  if (terms.length) parts.unshift(`(${vector} @@ to_tsquery('simple', ${add(terms.join(' | '))}))`);
  return parts.length ? '(' + parts.join(' OR ') + ')' : 'FALSE';
}
function matchAll(words, add, vector = SEARCH) {
  const terms = (words || []).map(word => String(word || '').toLowerCase().trim());
  if (terms.length && terms.every(term => safeWord(term) && !term.includes(' '))) {
    return `(${vector} @@ to_tsquery('simple', ${add(terms.join(' & '))}))`;
  }
  return terms.map(term => tokenMatch(vector, term, add)).join(' AND ');
}
function wordMatch(word, add) {
  return tokenMatch(SEARCH, word, add);
}
function fieldScore(word, add) {
  const term = String(word || '').toLowerCase();
  const stem = term.replace(/ies$/, 'y').replace(/(es|s)$/, '');
  const nameNeedle = add('%' + escapeLike(stem.length >= 4 ? stem : term) + '%');
  const boundary = add('\\m' + term.replace(/[^a-z0-9]+/g, ' ') + '\\M');
  return `(CASE WHEN lower(COALESCE(v.name,'')) ILIKE ${nameNeedle} THEN 90 WHEN lower(COALESCE(v.type,'') || ' ' || COALESCE(v.category,'') || ' ' || COALESCE(v.cuisine,'')) ~ ${boundary} THEN 52 WHEN lower(COALESCE(v.description,'') || ' ' || COALESCE(v.short_desc,'')) ~ ${boundary} THEN 28 WHEN lower(COALESCE(v.tags::text,'') || ' ' || COALESCE(v.vibe_tags::text,'')) ~ ${boundary} THEN 24 ELSE 0 END)`;
}
function phraseScore(term, add, weight) {
  return `(CASE WHEN ${blobSQL()} LIKE ${add('%' + escapeLike(term) + '%')} THEN ${weight} ELSE 0 END)`;
}

// Filter placeholders stay a dense $1..$n prefix. Ranking placeholders are
// bound only after every filter, so a count query can pass the prefix alone.
// Postgres rejects a bound parameter the statement never references (42P18).
function textFilters(parsed, add, opts = {}) {
  const trgm = Boolean(opts && opts.trgm);
  const vector = opts && opts.vector || SEARCH;
  const filters = [];
  if (!parsed) return { where: null, filters };
  const literalName = literalNameQuery(parsed);
  if (parsed.neighborhoods.length && !opts.skipArea) {
    const expanded = expand(parsed.neighborhoods);
    if (expanded.recognized) {
      // Exact city equality stays indexable. "Quincy" still matches a row
      // whose neighborhood is South Boston and whose city is Quincy.
      const area = venuePredicateSQL('v', expanded, add);
      const names = add(expanded.names.map(name => String(name).toLowerCase()));
      let areaSql = `(${area} OR lower(btrim(COALESCE(v.city,''))) = ANY(${names}::text[]))`;
      const token = townWord(parsed);
      if (token) areaSql = `(${areaSql} OR lower(v.name) ~ ${add('\\m' + token + '\\M')})`;
      filters.push(areaSql);
    }
  }
  if (parsed.features && parsed.features.date_night) {
    filters.push(`lower(COALESCE(v.type,'') || ' ' || COALESCE(v.category,'')) !~ '\\m(theat(?:er|re)|performing arts|cinema|movie)\\M'`);
  }
  if (parsed.cuisines.length) {
    const words = [];
    for (const cuisine of parsed.cuisines) {
      if (!words.includes(cuisine)) words.push(cuisine);
      for (const word of CUISINE_WORDS[cuisine] || []) if (!words.includes(word)) words.push(word);
    }
    filters.push(matchAny(words, add, vector));
  }
  const clauses = [];
  const cuisineTokens = new Set();
  for (const cuisine of parsed.cuisines) {
    cuisineTokens.add(cuisine);
    for (const word of CUISINE_WORDS[cuisine] || []) word.split(/\s+/).forEach(part => cuisineTokens.add(part));
  }
  const featureTokens = new Set((parsed.featureTerms || []).flatMap(term => String(term).toLowerCase().split(/\s+/)));
  const freeKeywords = literalName ? parsed.keywords : parsed.keywords.filter(word => !cuisineTokens.has(word) && !featureTokens.has(word));
  if (literalName) clauses.push(matchAll(parsed.keywords, add, vector));
  else if (freeKeywords.length) clauses.push(matchAny(freeKeywords, add, vector));
  const groups = [...(parsed.featureGroups || []), ...(parsed.intentGroups || [])];
  if (!literalName) {
    for (const group of groups) {
      if (group && group.length) clauses.push(matchAny(group, add, vector));
    }
    if (parsed.venueType === 'sports_bar') clauses.push(sportsBarSQL());
    else if (parsed.venueType) {
      const words = TYPE_WORDS[parsed.venueType] || [];
      if (words.length) clauses.push(matchAny(words, add, vector));
    }
  }
  void trgm;
  const where = clauses.length ? clauses.join(' AND ') : null;
  // A name can contain a town ("Rooftop at Revere"). A full-name hit still
  // matches when the town filter would hide it. "near Fenway" stays a place filter.
  const namePhrase = opts.skipArea ? '' : venueNamePhrase(parsed);
  if (namePhrase) {
    const nameClause = 'lower(v.name) ILIKE ' + add('%' + escapeLike(namePhrase.toLowerCase()) + '%');
    const rest = [where, ...filters].filter(Boolean);
    if (!rest.length) return { where: nameClause, filters: [] };
    return { where: '(' + nameClause + ' OR (' + rest.join(' AND ') + '))', filters: [] };
  }
  return { where, filters };
}
function townWord(parsed) {
  const phrase = String((parsed && (parsed.original || parsed.raw)) || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!phrase || /\s/.test(phrase) || !/^[a-z0-9]+$/.test(phrase)) return '';
  if (!(parsed.neighborhoods || []).length) return '';
  if (parsed.venueType || parsed.priceMax || parsed.open || (parsed.cuisines || []).length || (parsed.featureTerms || []).length || (parsed.userVibes || []).length) return '';
  return phrase;
}
function landmarkPhrase(parsed) {
  const phrase = String((parsed && (parsed.original || parsed.raw)) || '').replace(/\s+/g, ' ').trim();
  if (!phrase || phrase.split(/\s+/).length < 2) return '';
  if ((parsed.neighborhoods || []).length || parsed.venueType || parsed.priceMax || parsed.open || (parsed.cuisines || []).length) return '';
  if (!leadingLandmarkTokens(String(parsed.raw || phrase).toLowerCase()).length) return '';
  return phrase;
}
function venueNamePhrase(parsed) {
  const phrase = String((parsed && (parsed.original || parsed.raw)) || '').replace(/\s+/g, ' ').trim();
  if (!phrase || !/\s/.test(phrase) || !(parsed.neighborhoods || []).length) return '';
  if (parsed.priceMax || parsed.open || (parsed.cuisines || []).length || parsed.venueType) return '';
  if (/\b(?:near|around|nearby|in)\b/i.test(phrase)) return '';
  return phrase;
}

function textScore(parsed, add, opts = {}) {
  const trgm = Boolean(opts && opts.trgm);
  const score = ['0'];
  if (!parsed) return score;
  if (opts.phrases !== false) {
    for (const word of parsed.keywords) score.push(fieldScore(word, add, trgm));
    for (const word of parsed.focusWords || []) score.push(fieldScore(word, add, trgm));
    const phrase = venueNamePhrase(parsed);
    if (phrase) score.push('(CASE WHEN lower(v.name) ILIKE ' + add('%' + escapeLike(phrase.toLowerCase()) + '%') + ' THEN 500 ELSE 0 END)');
    const landmark = landmarkPhrase(parsed);
    if (landmark) score.push('(CASE WHEN lower(v.name) ILIKE ' + add('%' + escapeLike(landmark.toLowerCase()) + '%') + ' THEN 1000 ELSE 0 END)');
    const town = townWord(parsed);
    if (town) score.push('(CASE WHEN lower(v.name) ~ ' + add('\\m' + town + '\\M') + ' THEN 900 ELSE 0 END)');
  }
  if (parsed.venueType) {
    const sql = aliasedTypeSQL(parsed.venueType, 'v');
    if (sql) score.push(`(CASE WHEN ${sql} THEN 180 ELSE 0 END)`);
    const exactType = add(parsed.venueType.replace(/_/g, ' '));
    score.push(`(CASE WHEN regexp_replace(lower(COALESCE(v.type,'')), '[_-]+', ' ', 'g') = ${exactType} OR regexp_replace(lower(COALESCE(v.category,'')), '[_-]+', ' ', 'g') = ${exactType} THEN 70 ELSE 0 END)`);
    if (opts.phrases !== false) {
      for (const word of TYPE_WORDS[parsed.venueType] || []) {
        if (parsed.raw.toLowerCase().includes(word)) score.push(fieldScore(word, add, trgm));
      }
    }
  }
  if (opts.phrases !== false) {
    for (const term of parsed.featureTerms) score.push(phraseScore(term, add, 70));
    for (const term of parsed.boostTokens) {
      if (!/^[a-z0-9][a-z0-9 -]{0,32}$/.test(term)) continue;
      score.push(phraseScore(term, add, 28));
    }
  }
  if (parsed.neighborhoods && parsed.neighborhoods.length) {
    const expanded = expand(parsed.neighborhoods);
    if (expanded.recognized && expanded.slugs.length) {
      const slugs = add(expanded.slugs);
      score.push(`(CASE WHEN v.neighborhood_slug = ANY(${slugs}::text[]) THEN 800 ELSE 0 END)`);
    }
  }
  if (parsed.features && parsed.features.date_night) {
    score.push(`(CASE WHEN lower(COALESCE(v.type,'') || ' ' || COALESCE(v.category,'')) ~ '\\m(theat(?:er|re)|performing arts|cinema|movie)\\M' THEN -400 ELSE 0 END)`);
  }
  if (parsed.features && parsed.features.food) score.push(`(CASE WHEN lower(COALESCE(v.type,'')) IN ('restaurant','dining') OR lower(COALESCE(v.category,'')) IN ('restaurant','dining') OR COALESCE(v.cuisine,'') <> '' THEN 36 ELSE 0 END)`);
  if (parsed.open === 'late' && opts.phrases !== false) score.push(phraseScore('late', add, 46));
  if (parsed.priceMax) {
    const cap = add(parsed.priceMax);
    if (opts.phrases === false) {
      const reviewed = `(v.field_provenance->'price_level')`;
      score.push(`(CASE WHEN v.price_level >= 1 AND v.price_level <= ${cap} AND ${reviewed}->>'status' = 'reviewed' AND ${reviewed}->'value' = to_jsonb(v.price_level) THEN 40 WHEN v.price_level > ${cap} AND ${reviewed}->>'status' = 'reviewed' THEN -36 ELSE 0 END)`);
    } else {
      const price = reviewedPriceSQL('v');
      score.push(`(CASE WHEN ${price} IS NOT NULL AND ${price} <= ${cap} THEN 40 WHEN ${price} IS NOT NULL AND ${price} > ${cap} THEN -36 ELSE 0 END)`);
    }
  }
  if (parsed.raw) {
    const exact = add(parsed.raw.toLowerCase());
    const prefix = add(escapeLike(parsed.raw) + '%');
    score.push(`(CASE WHEN lower(v.name) = ${exact} THEN 400 WHEN v.name ILIKE ${prefix} THEN 220 ELSE 0 END)`);
  }
  score.push(`(CASE WHEN v.has_real_photo IS TRUE OR COALESCE(v.cover_image_url, v.image_url) IS NOT NULL THEN 24 ELSE 0 END)`);
  score.push(`(CASE WHEN COALESCE(v.rating, 0) > 0 THEN LEAST(COALESCE(v.rating, 0), 5) * 4 + LEAST(COALESCE(v.review_count, 0), 400) / 40.0 ELSE 0 END)`);
  score.push(`(CASE WHEN lower(COALESCE(v.name, '')) ~ '^bar in ' THEN -40 ELSE 0 END)`);
  score.push(`(CASE WHEN lower(COALESCE(v.name, '')) ~ '\\m(dining hall|cafeteria|food court)\\M' THEN -160 ELSE 0 END)`);
  return score;
}

function textClause(parsed, add, opts = {}) {
  const filters = textFilters(parsed, add, opts);
  return { ...filters, score: textScore(parsed, add, opts) };
}
const indexedByPool = new WeakMap();
async function searchIndexed(pool) {
  if (!pool || typeof pool.query !== 'function') return { venue: null, event: null };
  if (indexedByPool.has(pool)) return indexedByPool.get(pool);
  const value = { venue: null, event: null };
  try {
    const found = await pool.query(`SELECT table_name FROM information_schema.columns
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND column_name = 'search_tsv' AND table_name IN ('venues', 'events')`);
    for (const row of found.rows || []) {
      if (row.table_name === 'venues') value.venue = 'v.search_tsv';
      if (row.table_name === 'events') value.event = 'e.search_tsv';
    }
  } catch (_) {}
  indexedByPool.set(pool, value);
  return value;
}

function eventRecall(parsed, add, opts = {}) {
  const vector = opts && opts.vector || EVENT_SEARCH;
  const words = unique([...(parsed.keywords || []), ...(parsed.featureTerms || []), ...(parsed.cuisines || [])]);
  if (literalNameQuery(parsed)) {
    return { sql: matchAll(parsed.keywords.slice(0, 8), add, vector), neighborhoodSql: null, tonight: false };
  }
  if (parsed.features && parsed.features.live_music && !(parsed.neighborhoods || []).length && !(parsed.keywords || []).some(word => !['live', 'music', 'jazz'].includes(word))) {
    return { sql: `e.date <= (${EVENT_TODAY_SQL} + 21) AND lower(COALESCE(e.category,'')) ~ '\\m(concert|music|jazz|dj)\\M' AND NOT (lower(COALESCE(e.category,'')) ~ '\\m(sport|sports|basketball|hockey|baseball|football|soccer|comedy|theater|theatre|lecture|talk|food)\\M')`, neighborhoodSql: null, tonight: false };
  }
  if (words.length) {
    return { sql: matchAny(words.slice(0, 16), add, vector), neighborhoodSql: null, tonight: parsed.open === 'tonight' || parsed.open === 'now' };
  }
  if (parsed.neighborhoods.length) {
    const expanded = expand(parsed.neighborhoods);
    if (expanded.recognized) {
      const names = add(expanded.names.map(name => String(name).toLowerCase()));
      return { sql: null, neighborhoodSql: `lower(COALESCE(CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END,'')) = ANY(${names}::text[])`, tonight: false };
    }
  }
  return { sql: null, neighborhoodSql: null, tonight: parsed.open === 'tonight' || parsed.open === 'now' };
}

function rulesAreEnough(parsed) {
  // A browse or a fully read request has nothing left for the model to decide.
  return Boolean(parsed) && (parsed.simpleKeyword || parsed.browse || !parsed.natural || (parsed.resolved && !(parsed.keywords || []).length));
}
function llmConfigured() {
  if (String(process.env.AI_SEARCH_LLM || 'auto').toLowerCase() === 'off') return false;
  return process.env.CONCIERGE_LLM_ENABLED === 'true' && Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
}
function searchModel() {
  const named = String(process.env.AI_SEARCH_MODEL || PARSE_MODEL).trim();
  return /^[A-Za-z0-9._:-]{1,80}$/.test(named) ? named : PARSE_MODEL;
}
function eventMusicSQL(parsed) {
  if (!parsed || !parsed.features || !parsed.features.live_music) return null;
  // "jazz" and "band" are music words. A team-vs-team title or a sports category is not a concert.
  return `NOT (lower(COALESCE(e.category,'')) ~ '\\m(sport|sports|basketball|hockey|baseball|football|soccer|nba|nhl|mlb|nfl|comedy|theater|theatre|lecture)\\M' OR lower(COALESCE(e.title,'')) ~ '\\m(vs\\.?|versus)\\M')`;
}
function logParse(outcome, model, started, status, timings) {
  const ms = Date.now() - started;
  const code = status == null ? '' : ' status=' + String(status).slice(0, 8);
  console.info('[ai-search] parse ' + outcome + ' model=' + model + ' ms=' + ms + code + ' ' + formatTimings(timings));
}
function parseLlmText(payload) {
  const text = payload && (payload.output_text || '');
  const raw = text || ((payload && payload.output) || []).flatMap(item => (item && item.content) || []).map(part => part && part.text || '').join('\n');
  const start = String(raw).indexOf('{');
  const end = String(raw).lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch (_) { return null; }
}
function mergeLlm(rules, llm, text) {
  if (!llm || typeof llm !== 'object') return rules;
  const words = new Set(tokensOf(text).map(token => token.replace(/%/g, '')));
  const next = { ...rules, neighborhoods: rules.neighborhoods.slice(), cuisines: rules.cuisines.slice(), userVibes: rules.userVibes.slice(), keywords: rules.keywords.slice() };
  let changed = false;
  for (const name of Array.isArray(llm.neighborhoods) ? llm.neighborhoods.slice(0, 4) : []) {
    if (typeof name !== 'string') continue;
    const expanded = expand([name.slice(0, 60)]);
    if (!expanded.recognized) continue;
    const match = expanded.matches[0];
    const bits = [match.name, ...(match.aliases || [])].join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(bit => bit.length > 2);
    if (!bits.some(bit => words.has(bit)) || next.neighborhoods.includes(match.name)) continue;
    next.neighborhoods.push(match.name);
    changed = true;
  }
  for (const cuisine of Array.isArray(llm.cuisines) ? llm.cuisines.slice(0, 4) : []) {
    const key = String(cuisine || '').toLowerCase().trim();
    if (!CUISINE_WORDS[key] || next.cuisines.includes(key)) continue;
    if (!CUISINE_WORDS[key].some(word => word.split(/\s+/).every(part => words.has(part)))) continue;
    next.cuisines.push(key);
    changed = true;
  }
  for (const vibe of Array.isArray(llm.vibes) ? llm.vibes.slice(0, 6) : []) {
    const word = String(vibe || '').toLowerCase().trim();
    if (!ADJECTIVE_WORDS.has(word) || !words.has(word) || next.userVibes.includes(word)) continue;
    next.userVibes.push(word);
    changed = true;
  }
  if (llm.price_max === 1 || llm.price_max === 2) {
    if (words.has('cheap') || words.has('cheaper') || words.has('budget') || words.has('affordable')) {
      next.priceMax = llm.price_max;
      changed = true;
    }
  }
  next.source = changed ? 'llm' : 'rules';
  return next;
}

const llmBudget = { day: '', count: 0 };
function llmAllowed() {
  const day = new Date().toISOString().slice(0, 10);
  if (llmBudget.day !== day) { llmBudget.day = day; llmBudget.count = 0; }
  if (llmBudget.count >= 400) return false;
  llmBudget.count += 1;
  return true;
}
async function defaultTransport(body, signal) {
  const key = process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim();
  if (!key) throw Object.assign(new Error('search model unavailable'), { code: 'no_key' });
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/$/, '');
  const encoded = JSON.stringify(body);
  const response = await postOpenAI(base + '/responses', {
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json', 'Content-Length': Buffer.byteLength(encoded) },
    body: encoded,
    signal
  });
  if (response.status < 200 || response.status >= 300) {
    const error = new Error('search model ' + response.status);
    error.status = response.status;
    error.timings = response.timings;
    if (error.timings) error.timings.error = 'http_' + response.status;
    throw error;
  }
  const payload = response.json();
  payload.timings = response.timings;
  return payload;
}
function cacheKey(rules) {
  return String(rules && rules.raw || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function parseFailureReason(err) {
  if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) return 'timeout';
  const status = err && err.status;
  if (status === 404) return 'model_not_found';
  if (Number.isInteger(status)) return 'provider_' + status;
  return 'model_error';
}
const inflightParses = new Map();
async function understandQuery(text, { allowLlm = false, transport = defaultTransport, timeoutMs = 1500 } = {}) {
  const rules = parseQuery(text);
  // A persisted concierge fallback does not skip this call.
  if (!allowLlm || !llmConfigured() || rulesAreEnough(rules)) return rules;
  const key = cacheKey(rules);
  const cached = parseCache.get(key);
  if (cached && cached.exp > Date.now()) return cached.value;
  const waitMs = Math.min(timeoutMs, PARSE_WAIT_MS);
  if (inflightParses.has(key)) {
    const pending = inflightParses.get(key);
    const raced = await Promise.race([
      pending.then(value => ({ ok: true, value })),
      new Promise(resolve => setTimeout(() => resolve({ ok: false }), waitMs))
    ]);
    return raced.ok ? raced.value : rules;
  }
  if (!llmAllowed()) return rules;
  const model = searchModel();
  const started = Date.now();
  const hardMs = timeoutMs < PARSE_WAIT_MS ? timeoutMs : PARSE_HARD_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), hardMs);
  const job = (async () => {
    try {
      const payload = await transport({
        model,
        store: false,
        stream: false,
        max_output_tokens: 120,
        reasoning: { effort: 'none' },
        instructions: 'Parse a SceneLink venue search into JSON. Use only words from the user text. Do not invent neighborhoods, cuisines, or vibes. Vibes are words the user typed, not facts about a place. keywords are concrete leftover words such as a dish or a venue name.',
        input: [{ role: 'user', content: rules.raw }],
        text: { format: { type: 'json_schema', name: 'scene_search', strict: true, schema: PARSE_SCHEMA } }
      }, controller.signal);
      const merged = mergeLlm(rules, parseLlmText(payload), rules.raw);
      merged.llmParseUsed = true;
      merged.source = 'llm';
      logParse('ok', model, started, null, payload && payload.timings);
      parseCache.set(key, { exp: Date.now() + 10 * 60 * 1000, value: merged });
      return merged;
    } catch (err) {
      const reason = parseFailureReason(err);
      logParse(reason === 'timeout' ? 'timeout' : 'error', model, started, err && err.status, err && err.timings);
      const failed = { ...rules, llmOutcome: reason };
      parseCache.set(key, { exp: Date.now() + 60 * 1000, value: failed });
      return failed;
    } finally {
      clearTimeout(timer);
      inflightParses.delete(key);
    }
  })();
  inflightParses.set(key, job);
  const raced = await Promise.race([
    job.then(value => ({ ok: true, value })),
    new Promise(resolve => setTimeout(() => resolve({ ok: false }), waitMs))
  ]);
  if (raced.ok) return raced.value;
  logParse('deferred', model, started);
  return rules;
}
function warmParse() {
  if (!llmConfigured()) return Promise.resolve(false);
  return understandQuery('cocktail bar tonight', { allowLlm: true, timeoutMs: 2000 }).then(() => true).catch(() => false);
}

async function trgmReady(pool) {
  if (!pool || typeof pool.query !== 'function') return false;
  if (trgmByPool.has(pool)) return trgmByPool.get(pool);
  let on = false;
  try {
    const found = await pool.query("SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'");
    on = found.rows.some(row => row.extname === 'pg_trgm');
  } catch (_) { on = false; }
  trgmByPool.set(pool, on);
  return on;
}

const VENUE_COLUMNS = `v.id, v.slug, v.name, v.type, v.category, v.cuisine, v.neighborhood, v.neighborhood_slug, v.city, v.address, v.description, v.short_desc, v.vibe, v.vibe_tags, v.tags, v.features, v.price_level, v.field_provenance, v.source, v.hours_json, v.hours_display, v.has_real_photo, v.image_url, v.cover_image_url, v.google_photo_names, v.lat, v.lng, v.rating, v.review_count`;

function presentVenue(row) {
  const venue = publicVenue(row);
  if (row.neighborhood_slug) {
    const area = bySlug(row.neighborhood_slug);
    if (area && area.name) venue.neighborhood = area.name;
  }
  venue.open_now_status = openNowStatus(row.hours_json, row.hours_display, new Date());
  delete venue.hours_json;
  delete venue.hours_display;
  delete venue.rating;
  delete venue.review_count;
  return venue;
}

function venueNameKey(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function collapseVenueRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const name = venueNameKey(row && row.name);
    const address = String(row && row.address || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\s+/g, ' ').trim();
    const area = address || String(row && (row.neighborhood_slug || row.neighborhood) || '').toLowerCase();
    if (!name) { out.push(row); continue; }
    const key = name + '\n' + area;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function peerSlugSQL(parsed, add) {
  const exact = expand(parsed.neighborhoods || []);
  const peers = regionPeers(parsed.neighborhoods || []);
  if (!peers.recognized) return null;
  const only = peers.slugs.filter(slug => !exact.slugs.includes(slug));
  if (!only.length) return null;
  return `v.neighborhood_slug = ANY(${add(only)}::text[])`;
}
async function selectVenues(pool, parsed, { limit, trgm, schema, vector, peers }) {
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const text = textFilters(parsed, add, { trgm, vector, skipArea: Boolean(peers) });
  // Phrase and whole-row price scoring are fine on a text match. On a
  // neighborhood-only scan they read every description and were the cold cost.
  const textBound = Boolean(text.where) || (text.filters || []).some(sql => sql.includes('@@') || sql.includes('ILIKE') || sql.includes('lower(v.name) ~'));
  const phrases = !peers && textBound;
  const score = phrases ? textScore(parsed, add, { trgm, phrases: true }) : null;
  const where = [availableVenueSQL('v'), visibleDiscoveryHotSQL('v', schema || null)];
  if (peers) {
    const peerSql = peerSlugSQL(parsed, add);
    if (!peerSql) return { rows: [], phrases: false };
    where.push(peerSql);
  }
  if (text.where) where.push(text.where);
  for (const filter of text.filters) where.push(filter);
  const order = score
    ? '(' + score.join(' + ') + ') DESC, COALESCE(v.review_count, 0) DESC, lower(v.name) ASC, v.id ASC'
    : 'COALESCE(v.review_count, 0) DESC, lower(v.name) ASC, v.id ASC';
  const result = await pool.query(`SELECT ${VENUE_COLUMNS} FROM venues v WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${add(limit)}`, values);
  return { rows: result.rows, phrases };
}
const SOFT_KEYWORDS = new Set(['after', 'midnight', 'dive', 'fun', 'quiet', 'cozy', 'view', 'views', 'nice', 'chill', 'late', 'night', 'open', 'around', 'little', 'really', 'very']);

function boundaryTest(text, term) {
  const word = String(term || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!word) return false;
  return new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(String(text || ''));
}
function fieldPoints(row, word) {
  const term = String(word || '').toLowerCase();
  const stem = term.replace(/ies$/, 'y').replace(/(es|s)$/, '');
  const name = String(row.name || '').toLowerCase();
  if (name.includes(stem.length >= 4 ? stem : term)) return 90;
  const typed = [row.type, row.category, row.cuisine].join(' ');
  if (boundaryTest(typed, term)) return 52;
  if (boundaryTest([row.description, row.short_desc].join(' '), term)) return 28;
  if (boundaryTest([listText(row.tags), listText(row.vibe_tags)].join(' '), term)) return 24;
  return 0;
}
function rowText(row) {
  return [row.name, row.type, row.category, row.cuisine, row.description, row.short_desc, row.vibe, row.neighborhood, listText(row.tags), listText(row.vibe_tags), listText(row.features)].join(' ').toLowerCase();
}
function reviewedLevel(row) {
  const evidence = row.field_provenance && row.field_provenance.price_level;
  const level = Number(row.price_level);
  if (!evidence || evidence.status !== 'reviewed' || Number(evidence.value) !== level) return null;
  if (level >= 1 && level <= 4) return level;
  return null;
}
function detailScore(row, parsed) {
  const blob = rowText(row);
  const raw = String(parsed.raw || '').toLowerCase();
  const name = String(row.name || '').toLowerCase();
  let score = 0;
  if (raw && name === raw) score += 400;
  else if (raw && name.startsWith(raw)) score += 220;
  const landmark = landmarkPhrase(parsed).toLowerCase();
  if (landmark && name.includes(landmark)) score += 1000;
  const town = townWord(parsed);
  if (town && new RegExp('\\b' + town + '\\b', 'i').test(name)) score += 900;
  for (const word of parsed.keywords || []) score += fieldPoints(row, word);
  for (const word of parsed.focusWords || []) score += fieldPoints(row, word);
  let cuisinePoints = 0;
  for (const cuisine of parsed.cuisines || []) {
    cuisinePoints = Math.max(cuisinePoints, fieldPoints(row, cuisine));
    for (const word of CUISINE_WORDS[cuisine] || []) cuisinePoints = Math.max(cuisinePoints, fieldPoints(row, word));
  }
  score += cuisinePoints;
  if (parsed.venueType && typeHits(row, parsed.venueType)) score += 180;
  if (parsed.venueType) {
    const exact = String(parsed.venueType).replace(/_/g, ' ');
    const type = String(row.type || '').toLowerCase().replace(/[_-]+/g, ' ');
    const category = String(row.category || '').toLowerCase().replace(/[_-]+/g, ' ');
    if (type === exact || category === exact) score += 70;
    for (const word of TYPE_WORDS[parsed.venueType] || []) if (raw.includes(word)) score += fieldPoints(row, word);
  }
  if (parsed.neighborhoods && parsed.neighborhoods.length) {
    const expanded = expand(parsed.neighborhoods);
    if (expanded.recognized && expanded.slugs.includes(row.neighborhood_slug)) score += 800;
  }
  for (const term of parsed.featureTerms || []) if (blob.includes(String(term).toLowerCase())) score += 70;
  for (const term of parsed.boostTokens || []) if (blob.includes(String(term).toLowerCase())) score += 28;
  if (parsed.features && parsed.features.date_night && /\b(theat(?:er|re)|performing arts|cinema|movie)\b/.test(String(row.type || '') + ' ' + String(row.category || ''))) score -= 400;
  if (parsed.features && parsed.features.food) {
    const type = String(row.type || '').toLowerCase();
    const category = String(row.category || '').toLowerCase();
    if (type === 'restaurant' || type === 'dining' || category === 'restaurant' || category === 'dining' || row.cuisine) score += 36;
  }
  if (parsed.open === 'late' && blob.includes('late')) score += 46;
  const price = reviewedLevel(row);
  if (parsed.priceMax && price != null && price <= parsed.priceMax) score += 40;
  else if (parsed.priceMax && price != null && price > parsed.priceMax) score -= 36;
  if (row.has_real_photo === true || row.cover_image_url || row.image_url) score += 24;
  const rating = Number(row.rating) || 0;
  if (rating > 0) score += Math.min(rating, 5) * 4 + Math.min(Number(row.review_count) || 0, 400) / 40;
  if (/^bar in /.test(name)) score -= 40;
  if (/\b(dining hall|cafeteria|food court)\b/.test(name)) score -= 160;
  return score;
}
function rankRows(rows, parsed) {
  return rows.slice().sort((a, b) => {
    const delta = detailScore(b, parsed) - detailScore(a, parsed);
    if (delta) return delta;
    const photo = (row) => (row.has_real_photo === true || row.cover_image_url || row.image_url) ? 1 : 0;
    const photos = photo(b) - photo(a);
    if (photos) return photos;
    const reviews = (Number(b.review_count) || 0) - (Number(a.review_count) || 0);
    if (reviews) return reviews;
    return String(a.name || '').localeCompare(String(b.name || '')) || String(a.id || '').localeCompare(String(b.id || ''));
  });
}
function planKey(parsed) {
  return JSON.stringify({
    n: parsed.neighborhoods, c: parsed.cuisines, t: parsed.venueType, k: parsed.keywords,
    f: parsed.featureTerms, i: parsed.intentGroups, p: parsed.priceMax, o: parsed.open,
    w: parsed.when, b: parsed.browse, boost: parsed.boostTokens
  });
}
function relaxations(parsed) {
  const steps = [];
  let current = parsed;
  const keywords = (current.keywords || []).filter(word => !SOFT_KEYWORDS.has(word));
  if (keywords.length !== (current.keywords || []).length) {
    current = { ...current, keywords };
    steps.push(current);
  }
  if ((current.featureGroups || []).length) {
    current = { ...current, featureGroups: [], featureTerms: [] };
    steps.push(current);
  }
  if ((current.intentGroups || []).length) {
    current = { ...current, intentGroups: [] };
    steps.push(current);
  }
  if (current.venueType && ((current.cuisines || []).length || (current.neighborhoods || []).length)) {
    current = { ...current, venueType: null };
    steps.push(current);
  }
  if ((current.cuisines || []).length && (current.neighborhoods || []).length) {
    current = { ...current, cuisines: [] };
    steps.push(current);
  }
  return steps;
}

async function queryVenues(pool, parsed, { limit, trgm, schema, vector }) {
  // One row per place, same rule as the venue lists: drop thinner duplicates.
  const { duplicateLoserIds } = require('./venue-discovery-dedupe');
  let losers = new Set();
  try { losers = new Set(await duplicateLoserIds(pool, schema && typeof schema.then === 'function' ? await schema : schema || null)); }
  catch (error) { console.error('[discovery-dedupe] ai-search skipped:', error.message); }
  const dropDuplicates = rows => losers.size ? rows.filter(row => !losers.has(String(row && row.id))) : rows;
  const fetchLimit = Math.min(Math.max(limit * 8, 48), 80);
  if (parsed && parsed.browse) {
    const values = [];
    const add = value => { values.push(value); return '$' + values.length; };
    const where = [availableVenueSQL('v'), visibleDiscoveryHotSQL('v', schema || null)];
    const result = await pool.query(`SELECT ${VENUE_COLUMNS} FROM venues v WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(v.review_count, 0) DESC, v.id ASC
      LIMIT ${add(Math.max(limit, 12))}`, values);
    const ranked = rankRows(result.rows.filter(row => !/\b(dining hall|cafeteria|food court)\b/i.test(String(row.name || ''))), parsed);
    return { rows: dropDuplicates(collapseVenueRows(ranked.map(presentVenue))).slice(0, limit), relaxed: false };
  }
  const gather = async parsedNow => {
    const primaryResult = await selectVenues(pool, parsedNow, { limit: fetchLimit, trgm, schema, vector, peers: false });
    const primary = primaryResult.phrases ? primaryResult.rows : rankRows(primaryResult.rows, parsedNow);
    const present = (row, nearby) => {
      const venue = presentVenue(row);
      if (parsedNow.neighborhoods && parsedNow.neighborhoods.length) venue.proximity = nearby ? 'nearby' : 'neighborhood';
      return venue;
    };
    let rows = collapseVenueRows(primary.map(row => present(row, false)));
    if (parsedNow.neighborhoods && parsedNow.neighborhoods.length && rows.length < limit) {
      const extraResult = await selectVenues(pool, parsedNow, { limit: limit - rows.length, trgm, schema, vector, peers: true });
      const extra = rankRows(extraResult.rows, parsedNow);
      rows = collapseVenueRows(rows.concat(extra.map(row => present(row, true))));
    }
    return dropDuplicates(rows).slice(0, limit);
  };
  let rows = await gather(parsed);
  if (rows.length) return { rows, relaxed: false };
  for (const step of relaxations(parsed)) {
    rows = await gather(step);
    if (rows.length) return { rows, relaxed: true };
  }
  return { rows: [], relaxed: false };
}

async function queryEvents(pool, parsed, limit, eventVector) {
  if (!wantsEvents(parsed)) return [];
  const { PUBLIC_EVENT, publicEvent } = require('../launch/events');
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const recall = eventRecall(parsed, add, { vector: eventVector });
  const windowSql = eventWindowSQL(parsed);
  let extra = '';
  if (recall.sql) extra = ' AND ' + recall.sql;
  else if (recall.neighborhoodSql) extra = ' AND ' + recall.neighborhoodSql;
  else if (!windowSql && parsed.raw) extra = ' AND FALSE';
  if (windowSql) extra += ' AND ' + windowSql;
  const musicSql = eventMusicSQL(parsed);
  if (musicSql) extra += ' AND ' + musicSql;
  // attending_count is a per-row RSVP subquery. Search only needs the card, so
  // the weekend list does not count RSVPs for every public event.
  const columns = `e.id, e.title, e.category, to_char(e.date,'YYYY-MM-DD') AS date, e.start_time, e.end_time,
    CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END AS venue_name,
    CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END AS venue_neighborhood,
    e.venue_id, COALESCE(v.lat, e.lat) AS lat, COALESCE(v.lng, e.lng) AS lng, e.attraction_key, e.event_class`;
  const result = await pool.query(`SELECT ${columns} FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE ${PUBLIC_EVENT()} AND ${require('./event-calendar').EVENT_STILL_LISTED_SQL}${extra} ORDER BY e.date, e.start_time NULLS LAST, e.id LIMIT 80`, values);
  return collapseRecurring(groupEventSlots(result.rows.map(publicEvent))).slice(0, limit).map(event => ({
    id: event.id, title: event.title, category: event.category, date: event.date, start_time: event.start_time,
    venue_name: event.venue_name, venue_neighborhood: event.venue_neighborhood, grouped: event.grouped, slot_count: event.slot_count,
    lat: event.lat == null ? null : Number(event.lat), lng: event.lng == null ? null : Number(event.lng),
    url: '/events/' + event.id
  }));
}

async function queryNeighborhoods(pool, parsed, limit) {
  const cards = [];
  const push = item => { if (item && item.slug && !cards.some(card => card.slug === item.slug)) cards.push(item); };
  for (const name of parsed.neighborhoods) {
    const expanded = expand([name]);
    for (const match of expanded.matches || []) {
      const area = bySlug(match.slug) || match;
      push({ slug: area.slug, name: area.name, has_page: Boolean(area.has_page), url: area.has_page ? '/neighborhoods/' + area.slug : '/map?neighborhood=' + encodeURIComponent(area.slug) });
    }
  }
  const known = (parsed.neighborhoods || []).length > 0 && !(parsed.keywords || []).length;
  const concept = parsed.features && parsed.features.live_music && !(parsed.neighborhoods || []).length;
  if (!parsed.browse && !known && !concept) {
    try {
      const hinted = parsed.neighborhoods[0] ? await suggest(pool, parsed.neighborhoods[0], limit) : [];
      const typed = parsed.keywords[0] ? await suggest(pool, parsed.keywords[0], limit) : await suggest(pool, parsed.raw, limit);
      for (const item of [...hinted, ...typed]) push(item);
    } catch (_) {}
  }
  return cards.slice(0, limit);
}

async function collect(pool, parsed, limit, trgm, schema, vector, eventVector) {
  const [venueResult, events, neighborhoods] = await Promise.all([
    queryVenues(pool, parsed, { limit, trgm, schema, vector }),
    queryEvents(pool, parsed, Math.min(limit, 6), eventVector).catch(() => []),
    queryNeighborhoods(pool, parsed, Math.min(limit, 6))
  ]);
  return { venues: venueResult.rows, relaxed: venueResult.relaxed === true, events, neighborhoods };
}
async function search(pool, opts = {}) {
  const q = String(opts.q || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const limit = clamp(opts.limit, 8, 1, 24);
  const rules = opts.parsed || parseQuery(q);
  const llmPromise = !opts.parsed && opts.allowLlm && !rulesAreEnough(rules) ? understandQuery(q, opts) : null;
  const schemaPromise = opts.schema && typeof opts.schema.then === 'function' ? opts.schema : Promise.resolve(opts.schema || null);
  const prep = Promise.all([
    opts.trgm != null ? Promise.resolve(Boolean(opts.trgm)) : trgmReady(pool),
    opts.indexed ? Promise.resolve(opts.indexed) : searchIndexed(pool),
    schemaPromise
  ]);
  // The model call and the rules query share the wait. A changed parse re-queries.
  const rulesRun = prep.then(([trgm, indexed, schema]) => collect(pool, rules, limit, trgm, schema, indexed && indexed.venue || opts.vector, indexed && indexed.event));
  const parsed = llmPromise ? await llmPromise : rules;
  const prepared = await prep;
  const bucket = resultCache.get(pool) || new Map();
  if (!resultCache.has(pool)) resultCache.set(pool, bucket);
  const key = JSON.stringify({ q: q.toLowerCase(), limit, trgm: prepared[0], source: parsed.source, llm: Boolean(parsed.llmParseUsed), neighborhoods: parsed.neighborhoods, keywords: parsed.keywords, venueType: parsed.venueType, cuisines: parsed.cuisines, priceMax: parsed.priceMax });
  const hit = bucket.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const found = llmPromise && planKey(parsed) !== planKey(rules)
    ? await collect(pool, parsed, limit, prepared[0], prepared[2], prepared[1] && prepared[1].venue || opts.vector, prepared[1] && prepared[1].event)
    : await rulesRun;
  const value = { query: q, parsed: publicParsed(parsed), llm_parse_used: parsed.llmParseUsed === true, llm_outcome: parsed.llmOutcome || null, relaxed: found.relaxed, venues: found.venues, events: found.events, neighborhoods: found.neighborhoods };
  bucket.set(key, { exp: Date.now() + 15000, value });
  if (bucket.size > 200) bucket.delete(bucket.keys().next().value);
  return value;
}
function warmSearch(pool) {
  if (!pool || typeof pool.query !== 'function') return Promise.resolve(false);
  const { discoverySchema } = require('./venue-duplicate-discovery');
  return discoverySchema(pool)
    .then(schema => search(pool, { q: 'cheap late night food near fenway', allowLlm: false, limit: 8, schema }))
    .then(() => true)
    .catch(() => false);
}

function listText(value) {
  if (Array.isArray(value)) return value.join(' ');
  if (value == null) return '';
  return String(value);
}
function rowBlob(row) {
  return [row.name, row.cuisine, row.category, row.type, row.short_desc, row.description, row.vibe, row.neighborhood, listText(row.tags), listText(row.vibe_tags), listText(row.features), listText(row.badges)].join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
}
function normLabel(value) {
  return String(value || '').toLowerCase().trim().replace(/[_-]+/g, ' ');
}
function typeHits(row, kind) {
  if (!kind) return false;
  const type = normLabel(row.type), category = normLabel(row.category), name = normLabel(row.name);
  const blob = type + ' ' + category + ' ' + name;
  if (kind === 'cocktail_bar') return /cocktail|speakeasy|mixology/.test(blob);
  if (kind === 'wine_bar') return /wine/.test(blob);
  if (kind === 'brewery') return /brew/.test(blob);
  if (kind === 'pub') return /\bpub\b/.test(blob);
  if (kind === 'lounge') return /\blounge\b/.test(blob);
  if (kind === 'cafe') return /cafe|coffee|espresso/.test(blob);
  if (kind === 'restaurant') return type === 'restaurant' || category === 'restaurant';
  if (kind === 'nightlife' || kind === 'club') return /nightclub|nightlife|\bclub\b/.test(blob);
  if (kind === 'sports_bar') return /\bsports?\s+bars?\b/.test(blob.replace(/[_-]+/g, ' '));
  if (kind === 'bar') return /\b(bar|bars|pub|lounge|nightlife|speakeasy|cocktail|wine bar)\b/.test(blob);
  return false;
}
function familyHits(row, kind) {
  const kinds = { cocktail_bar: ['cocktail_bar', 'bar', 'lounge', 'wine_bar', 'pub'], wine_bar: ['wine_bar', 'bar', 'lounge'], pub: ['pub', 'bar'], brewery: ['brewery', 'bar', 'pub'], lounge: ['lounge', 'bar', 'cocktail_bar'], bar: ['bar', 'cocktail_bar', 'pub', 'lounge', 'wine_bar'], cafe: ['cafe'], restaurant: ['restaurant'], nightlife: ['nightlife', 'bar'] };
  return (kinds[kind] || [kind]).some(item => typeHits(row, item));
}
function rowHasPhoto(row) {
  if (row.has_real_photo === true || row.cover_image_url || row.image_url) return true;
  const names = row.google_photo_names;
  if (Array.isArray(names) && names.length) return true;
  return typeof names === 'string' && names && !['null', '[]', '{}', ''].includes(names.trim());
}
function scoreVenue(row, plan) {
  const blob = ' ' + rowBlob(row) + ' ';
  let score = 0;
  if (plan.venueType && typeHits(row, plan.venueType)) score += 220;
  else if (plan.venueType && familyHits(row, plan.venueType)) score += 60;
  for (const cuisine of plan.foodCuisines || []) if (blob.includes(' ' + cuisine + ' ') || blob.includes(cuisine)) score += 140;
  for (const token of plan.rankTokens || []) {
    const needle = token.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (needle && blob.includes(needle)) score += 36;
  }
  const name = normLabel(row.name);
  for (const word of plan.focus || []) {
    if (name.includes(word)) score += 90;
    else if (blob.includes(word)) score += 12;
  }
  if (rowHasPhoto(row)) score += 28;
  const rating = Number(row.rating) || 0;
  const reviews = Number(row.review_count) || 0;
  if (rating > 0) score += Math.min(rating, 5) * 4 + Math.min(reviews, 500) / 40;
  if (row.hours_json || row.hours_display) score += 8;
  const desc = String(row.short_desc || row.description || '');
  if (desc.trim().length > 40 && !/a popular .+ in /i.test(desc)) score += 8;
  if (/^bar in\b/i.test(String(row.name || '')) || /^bar in\b/i.test(desc)) score -= 36;
  if (plan.venueType === 'cocktail_bar' && !/cocktail|speakeasy|mixology/.test(blob)) score -= 40;
  const rankings = Number(row.community_count) || 0;
  if (rankings >= 3 && row.community_score != null) score += Number(row.community_score) * 8;
  if (plan.quality && nightlifeArea(row.neighborhood)) score += 8;
  const price = Number(row.price_level);
  if (price >= 1 && price <= 4) score += 2;
  if (plan.quality && price >= 3) score += 8;
  if (plan.priceMax && price >= 1 && price <= plan.priceMax) score += 12;
  return score;
}

module.exports = {
  parseQuery, publicParsed, understandQuery, warmParse, warmSearch, textFilters, textScore, textClause, eventRecall, eventWindowSQL, eventMusicSQL, search, trgmReady, searchIndexed, scoreVenue, wantsEvents, correctTypos, searchModel, rulesAreEnough, sportsBarSQL, PARSE_MODEL,
  SEARCH_MODEL, llmConfigured
};
