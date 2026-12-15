'use strict';

// One directory search for the header, Explore, the map, events, and Concierge.
// Rules understand the query even when the model is off. Vibes boost ranking
// only. A response never adds a vibe, rating, or place that is not on the row.

const { understandMessage, ADJECTIVES, nightlifeArea } = require('./concierge-query-understanding');
const { expand, venuePredicateSQL, suggest, bySlug } = require('./neighborhoods');
const { fts, DISCOVERY_HAY, profileText } = require('./venue-search-sql');
const { aliasedTypeSQL } = require('./concierge-query-constraints');
const { reviewedPriceSQL } = require('./venue-facts');
const { availableVenueSQL, publicVenue } = require('./venue-helpers');
const { visibleDiscoveryHotSQL } = require('./venue-duplicate-discovery');
const { openNowStatus } = require('./opening-hours');
const { EVENT_TODAY_SQL } = require('./event-calendar');
const { groupEventSlots } = require('./event-grouping');

const FTS = fts('v');
const HAY = DISCOVERY_HAY;
const PROFILE = profileText('v');
const ADJECTIVE_WORDS = new Set(Object.keys(ADJECTIVES));
const STOP = new Set(['a', 'an', 'the', 'in', 'on', 'at', 'of', 'and', 'or', 'to', 'for', 'with', 'me', 'my', 'our', 'near', 'nearby', 'around', 'closest', 'close', 'some', 'something', 'please', 'find', 'show', 'want', 'looking', 'get', 'good', 'great', 'nice', 'best', 'popular', 'really', 'very', 'just', 'boston', 'place', 'places', 'spot', 'spots', 'only', 'that', 'this', 'from', 'into', 'over', 'under', 'than', 'too', 'not', 'no', 'any', 'your', 'you', 'is', 'are', 'it', 'its', 'be', 'have', 'has', 'was', 'were', 'but', 'so', 'if', 'as', 'by', 'out', 'up', 'down', 'there', 'here', 'what', 'where', 'when', 'who', 'how', 'can', 'could', 'would', 'should', 'i', 'im', 'lets', 'about', 'tonight', 'today', 'tomorrow', 'now', 'open', 'late', 'night', 'food', 'dinner', 'dining', 'lunch', 'brunch', 'breakfast', 'seating', 'view', 'views', 'rooftop', 'outdoor', 'patio', 'cheap', 'cheaper', 'budget', 'affordable', 'inexpensive', 'restaurant', 'restaurants', 'bar', 'bars', 'cocktail', 'cocktails', 'cafe', 'cafes', 'pub', 'pubs', 'lounge', 'lounges']);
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
  restaurant: ['restaurant']
};
const SEARCH_MODEL = 'gpt-6-luna';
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
// A bare multi-word name ("Harbor & Pine", "Fictional Staging Only Fixture")
// must match every word. Structured queries stay any-term.
function literalNameQuery(parsed) {
  return Boolean(parsed) && !parsed.neighborhoods.length && !parsed.cuisines.length && !parsed.venueType && !parsed.priceMax && !parsed.open
    && !(parsed.featureTerms || []).length && !(parsed.userVibes || []).length && (parsed.keywords || []).length > 1;
}

function parseQuery(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const lower = raw.toLowerCase();
  const understood = understandMessage(lower);
  const tokens = tokensOf(lower);
  const counted = tokens.filter(token => !STOP.has(token));
  const drop = new Set(STOP);
  const areaTokens = new Set();
  for (const name of understood.neighborhoods) name.toLowerCase().split(/[^a-z0-9]+/).forEach(part => { drop.add(part); areaTokens.add(part); });
  for (const token of tokens) {
    if (token.length > 2 && token.length < 40 && !token.includes('%')) {
      const expanded = expand([token]);
      if (expanded.recognized) { drop.add(token); areaTokens.add(token); }
    }
  }
  for (const cuisine of understood.cuisines) (CUISINE_WORDS[cuisine] || [cuisine]).forEach(word => word.split(/\s+/).forEach(part => drop.add(part)));
  if (understood.venueType) (TYPE_WORDS[understood.venueType] || []).forEach(word => drop.add(word));
  for (const word of ADJECTIVE_WORDS) drop.add(word);
  const keywords = [];
  const focusWords = [];
  for (const token of counted) {
    if (token.length < 2) continue;
    if (!drop.has(token)) { if (!keywords.includes(token)) keywords.push(token); }
    else if (!areaTokens.has(token) && !STOP.has(token) && !ADJECTIVE_WORDS.has(token) && !focusWords.includes(token)) focusWords.push(token);
  }
  const features = {
    rooftop: /\b(rooftops?|roof\s*decks?|skyline)\b/i.test(lower),
    outdoor: /\b(outdoor|patios?|terraces?|sidewalk|al fresco|alfresco|garden)\b/i.test(lower),
    view: /\b(views?|skyline|overlook)\b/i.test(lower),
    brunch: /\bbrunch\b/i.test(lower),
    live_music: /\blive\s+music\b|\bjazz\b/i.test(lower),
    food: /\bfood\b/i.test(lower) && !understood.cuisines.length
  };
  const featureTerms = [];
  if (features.rooftop) featureTerms.push('rooftop', 'roof deck', 'terrace');
  if (features.outdoor) featureTerms.push('outdoor', 'patio', 'terrace');
  if (features.view) featureTerms.push('view', 'skyline');
  if (features.brunch) featureTerms.push('brunch');
  if (features.live_music) featureTerms.push('live music', 'jazz');
  const userVibes = [];
  for (const word of ADJECTIVE_WORDS) if (new RegExp('\\b' + word + '\\b', 'i').test(lower)) userVibes.push(word);
  if (/\bdate\s+night\b|\banniversary\b/.test(lower) && !userVibes.includes('romantic')) userVibes.push('romantic');
  const boostTokens = unique(understood.rankTokens.filter(token => !ADJECTIVE_WORDS.has(token)));
  if (understood.open === 'late') boostTokens.push('late-night', 'late night');
  const natural = tokens.length >= 3 || /\b(with|near|looking|somewhere|tonight)\b/i.test(lower);
  const resolved = Boolean(understood.venueType || understood.cuisines.length || understood.neighborhoods.length || understood.priceMax || understood.open || featureTerms.length);
  return {
    raw, neighborhoods: understood.neighborhoods.slice(0, 4), cuisines: understood.cuisines.slice(),
    venueType: understood.venueType, userVibes: unique(userVibes), boostTokens: unique(boostTokens),
    features, featureTerms: unique(featureTerms), keywords: keywords.slice(0, 8), focusWords: focusWords.slice(0, 8),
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

function wordMatch(word, add, trgm) {
  const parts = [];
  if (safeWord(word)) parts.push(`${FTS} @@ plainto_tsquery('simple', ${add(word)})`);
  const needle = add('%' + escapeLike(word) + '%');
  parts.push(`${HAY} ILIKE ${needle}`);
  parts.push(`${PROFILE} ILIKE ${needle}`);
  if (trgm && /^[a-z0-9]{4,32}$/.test(word)) parts.push(`word_similarity(${add(word)}, lower(COALESCE(v.name,''))) > 0.45`);
  return '(' + parts.join(' OR ') + ')';
}
function fieldScore(word, add, trgm) {
  const needle = add('%' + escapeLike(word) + '%');
  let sql = `(CASE WHEN lower(COALESCE(v.name,'')) ILIKE ${needle} THEN 90 WHEN lower(COALESCE(v.type,'') || ' ' || COALESCE(v.category,'') || ' ' || COALESCE(v.cuisine,'')) ILIKE ${needle} THEN 52 WHEN lower(COALESCE(v.vibe_tags::text,'') || ' ' || COALESCE(v.tags::text,'') || ' ' || COALESCE(v.vibe,'') || ' ' || COALESCE(v.features::text,'')) ILIKE ${needle} THEN 30 WHEN lower(COALESCE(v.description,'') || ' ' || COALESCE(v.short_desc,'')) ILIKE ${needle} THEN 12 ELSE 0 END)`;
  if (trgm && /^[a-z0-9]{4,32}$/.test(word)) sql += ` + (CASE WHEN word_similarity(${add(word)}, lower(COALESCE(v.name,''))) > 0.45 THEN 48 ELSE 0 END)`;
  return sql;
}
function phraseScore(term, add, weight) {
  return `(CASE WHEN ${blobSQL()} LIKE ${add('%' + escapeLike(term) + '%')} THEN ${weight} ELSE 0 END)`;
}

// Filter placeholders stay a dense $1..$n prefix. Ranking placeholders are
// bound only after every filter, so a count query can pass the prefix alone.
// Postgres rejects a bound parameter the statement never references (42P18).
function textFilters(parsed, add, opts = {}) {
  const trgm = Boolean(opts && opts.trgm);
  const filters = [];
  const recall = [];
  if (!parsed) return { where: null, filters };
  const literalName = literalNameQuery(parsed);
  if (parsed.neighborhoods.length) {
    const expanded = expand(parsed.neighborhoods);
    if (expanded.recognized) {
      // A place name also matches the stored city or street. "Quincy" is both
      // a neighborhood and a city, and a South Boston row can still live there.
      const area = venuePredicateSQL('v', expanded, add);
      const patterns = expanded.names.map(name => '%' + escapeLike(String(name).toLowerCase()) + '%');
      const list = add(patterns);
      filters.push(`(${area} OR lower(COALESCE(v.city,'')) ILIKE ANY(${list}) OR lower(COALESCE(v.address,'')) ILIKE ANY(${list}))`);
    }
  }
  if (parsed.cuisines.length) {
    const patterns = [];
    for (const cuisine of parsed.cuisines) {
      patterns.push('%' + escapeLike(cuisine) + '%');
      for (const word of CUISINE_WORDS[cuisine] || []) if (!patterns.includes('%' + escapeLike(word) + '%')) patterns.push('%' + escapeLike(word) + '%');
    }
    const list = add(patterns);
    filters.push(`(lower(COALESCE(v.cuisine,'')) ILIKE ANY(${list}) OR lower(COALESCE(v.name,'')) ILIKE ANY(${list}) OR lower(COALESCE(v.tags::text,'')) ILIKE ANY(${list}) OR lower(COALESCE(v.category,'')) ILIKE ANY(${list}))`);
  }
  for (const word of parsed.keywords) {
    if (!parsed.neighborhoods.length && !literalName) recall.push(wordMatch(word, add, trgm));
  }
  if (parsed.venueType && !parsed.neighborhoods.length) {
    const sql = aliasedTypeSQL(parsed.venueType, 'v');
    if (sql) recall.push(sql);
    for (const word of TYPE_WORDS[parsed.venueType] || []) recall.push(wordMatch(word, add, trgm));
  }
  for (const term of parsed.featureTerms) {
    if (!parsed.neighborhoods.length) recall.push(wordMatch(term, add, false));
  }
  let where = null;
  // A bare multi-word name ("Harbor & Pine", "Closed QA") must match every
  // word. Structured queries stay any-term so "cheap" or "romantic" cannot
  // wipe out the neighborhood.
  if (literalName) where = parsed.keywords.map(word => wordMatch(word, add, trgm)).join(' AND ');
  else if (parsed.neighborhoods.length && parsed.keywords.length) where = '(' + parsed.keywords.map(word => wordMatch(word, add, trgm)).join(' OR ') + ')';
  else if (!parsed.neighborhoods.length && recall.length) where = '(' + [...new Set(recall)].join(' OR ') + ')';
  return { where, filters };
}

function textScore(parsed, add, opts = {}) {
  const trgm = Boolean(opts && opts.trgm);
  const score = ['0'];
  if (!parsed) return score;
  for (const word of parsed.keywords) score.push(fieldScore(word, add, trgm));
  for (const word of parsed.focusWords || []) score.push(fieldScore(word, add, trgm));
  if (parsed.venueType) {
    const sql = aliasedTypeSQL(parsed.venueType, 'v');
    if (sql) score.push(`(CASE WHEN ${sql} THEN 180 ELSE 0 END)`);
    const exactType = add(parsed.venueType.replace(/_/g, ' '));
    score.push(`(CASE WHEN regexp_replace(lower(COALESCE(v.type,'')), '[_-]+', ' ', 'g') = ${exactType} OR regexp_replace(lower(COALESCE(v.category,'')), '[_-]+', ' ', 'g') = ${exactType} THEN 70 ELSE 0 END)`);
    for (const word of TYPE_WORDS[parsed.venueType] || []) {
      if (parsed.raw.toLowerCase().includes(word)) score.push(fieldScore(word, add, trgm));
    }
  }
  for (const term of parsed.featureTerms) score.push(phraseScore(term, add, 70));
  for (const term of parsed.boostTokens) {
    if (!/^[a-z0-9][a-z0-9 -]{0,32}$/.test(term)) continue;
    score.push(phraseScore(term, add, 28));
  }
  if (parsed.features && parsed.features.food) score.push(`(CASE WHEN lower(COALESCE(v.type,'')) IN ('restaurant','dining') OR lower(COALESCE(v.category,'')) IN ('restaurant','dining') OR COALESCE(v.cuisine,'') <> '' THEN 36 ELSE 0 END)`);
  if (parsed.open === 'late') score.push(phraseScore('late', add, 46));
  if (parsed.priceMax) {
    const price = reviewedPriceSQL('v');
    const cap = add(parsed.priceMax);
    score.push(`(CASE WHEN ${price} IS NOT NULL AND ${price} <= ${cap} THEN 40 WHEN ${price} IS NOT NULL AND ${price} > ${cap} THEN -36 ELSE 0 END)`);
  }
  if (parsed.raw) {
    const exact = add(parsed.raw.toLowerCase());
    const prefix = add(escapeLike(parsed.raw) + '%');
    score.push(`(CASE WHEN lower(v.name) = ${exact} THEN 400 WHEN v.name ILIKE ${prefix} THEN 220 ELSE 0 END)`);
  }
  score.push(`(CASE WHEN v.has_real_photo IS TRUE OR COALESCE(v.cover_image_url, v.image_url) IS NOT NULL OR (jsonb_typeof(v.google_photo_names)='array' AND jsonb_array_length(v.google_photo_names)>0) THEN 24 ELSE 0 END)`);
  score.push(`(CASE WHEN COALESCE(v.rating, 0) > 0 THEN LEAST(COALESCE(v.rating, 0), 5) * 4 + LEAST(COALESCE(v.review_count, 0), 400) / 40.0 ELSE 0 END)`);
  score.push(`(CASE WHEN lower(COALESCE(v.name, '')) ~ '^bar in ' THEN -40 ELSE 0 END)`);
  return score;
}

function textClause(parsed, add, opts = {}) {
  const filters = textFilters(parsed, add, opts);
  return { ...filters, score: textScore(parsed, add, opts) };
}

function eventRecall(parsed, add) {
  const words = unique([...(parsed.keywords || []), ...(parsed.featureTerms || []), ...(parsed.cuisines || [])]);
  const blob = `lower(concat_ws(' ', e.title, COALESCE(e.description,''), COALESCE(e.category,''), CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END, CASE WHEN e.venue_id IS NOT NULL THEN v.neighborhood ELSE e.venue_neighborhood END))`;
  const likeWord = word => `${blob} LIKE ${add('%' + escapeLike(word) + '%')}`;
  if (literalNameQuery(parsed)) {
    return { sql: parsed.keywords.slice(0, 8).map(likeWord).join(' AND '), neighborhoodSql: null, tonight: false };
  }
  if (words.length) {
    return { sql: '(' + words.slice(0, 8).map(likeWord).join(' OR ') + ')', neighborhoodSql: null, tonight: parsed.open === 'tonight' || parsed.open === 'now' };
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

function llmConfigured() {
  if (String(process.env.AI_SEARCH_LLM || 'auto').toLowerCase() === 'off') return false;
  return process.env.CONCIERGE_LLM_ENABLED === 'true' && Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
}
function searchModel() {
  const named = String(process.env.AI_SEARCH_MODEL || process.env.CONCIERGE_MODEL || SEARCH_MODEL).trim();
  return /^[A-Za-z0-9._:-]{1,80}$/.test(named) ? named : SEARCH_MODEL;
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
  const response = await fetch(base + '/responses', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal
  });
  if (!response.ok) {
    const error = new Error('search model ' + response.status);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
async function understandQuery(text, { allowLlm = false, transport = defaultTransport, timeoutMs = 1500 } = {}) {
  const rules = parseQuery(text);
  if (!allowLlm || !llmConfigured() || rules.simpleKeyword || (rules.resolved && !rules.keywords.length) || !rules.natural) return rules;
  const key = rules.raw.toLowerCase();
  const cached = parseCache.get(key);
  if (cached && cached.exp > Date.now()) return cached.value;
  if (!llmAllowed()) return rules;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const payload = await transport({
      model: searchModel(),
      store: false,
      stream: false,
      max_output_tokens: 300,
      reasoning: { effort: 'none' },
      instructions: 'Parse a SceneLink venue search into JSON. Use only words from the user text. Do not invent neighborhoods, cuisines, or vibes. Vibes are words the user typed, not facts about a place. keywords are concrete leftover words such as a dish or a venue name.',
      input: [{ role: 'user', content: rules.raw }],
      text: { format: { type: 'json_schema', name: 'scene_search', strict: true, schema: PARSE_SCHEMA } }
    }, controller.signal);
    const merged = mergeLlm(rules, parseLlmText(payload), rules.raw);
    parseCache.set(key, { exp: Date.now() + 10 * 60 * 1000, value: merged });
    return merged;
  } catch (_) {
    parseCache.set(key, { exp: Date.now() + 60 * 1000, value: rules });
    return rules;
  } finally {
    clearTimeout(timer);
  }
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
  venue.open_now_status = openNowStatus(row.hours_json, row.hours_display, new Date());
  delete venue.hours_json;
  delete venue.hours_display;
  delete venue.rating;
  delete venue.review_count;
  return venue;
}

async function queryVenues(pool, parsed, { limit, trgm, schema }) {
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const text = textClause(parsed, add, { trgm });
  const where = [availableVenueSQL('v'), visibleDiscoveryHotSQL('v', schema || null)];
  if (text.where) where.push(text.where);
  for (const filter of text.filters) where.push(filter);
  const order = '(' + text.score.join(' + ') + ') DESC, lower(v.name) ASC, v.id ASC';
  const result = await pool.query(`SELECT ${VENUE_COLUMNS} FROM venues v WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${add(limit)}`, values);
  return result.rows.map(presentVenue);
}

async function queryEvents(pool, parsed, limit) {
  const { PUBLIC_EVENT, EVENT_COLUMNS, publicEvent } = require('../launch/events');
  const values = [];
  const add = value => { values.push(value); return '$' + values.length; };
  const recall = eventRecall(parsed, add);
  let extra = '';
  if (recall.sql) extra = ' AND ' + recall.sql;
  else if (recall.neighborhoodSql) extra = ' AND ' + recall.neighborhoodSql;
  else if (recall.tonight) extra = ` AND e.date = ${EVENT_TODAY_SQL}`;
  else if (parsed.raw) extra = ' AND FALSE';
  const result = await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE ${PUBLIC_EVENT()} AND e.date >= ${EVENT_TODAY_SQL}${extra} ORDER BY e.date, e.start_time NULLS LAST, e.id LIMIT 300`, values);
  return groupEventSlots(result.rows.map(publicEvent)).slice(0, limit).map(event => ({
    id: event.id, title: event.title, category: event.category, date: event.date, start_time: event.start_time,
    venue_name: event.venue_name, venue_neighborhood: event.venue_neighborhood, grouped: event.grouped, slot_count: event.slot_count,
    lat: event.lat == null ? null : Number(event.lat), lng: event.lng == null ? null : Number(event.lng),
    url: '/events#event=' + event.id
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
  try {
    const hinted = parsed.neighborhoods[0] ? await suggest(pool, parsed.neighborhoods[0], limit) : [];
    const typed = parsed.keywords[0] ? await suggest(pool, parsed.keywords[0], limit) : await suggest(pool, parsed.raw, limit);
    for (const item of [...hinted, ...typed]) push(item);
  } catch (_) {}
  return cards.slice(0, limit);
}

async function search(pool, opts = {}) {
  const q = String(opts.q || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const limit = clamp(opts.limit, 8, 1, 24);
  const parsed = opts.parsed || (opts.allowLlm ? await understandQuery(q, opts) : parseQuery(q));
  const trgm = opts.trgm != null ? Boolean(opts.trgm) : await trgmReady(pool);
  const bucket = resultCache.get(pool) || new Map();
  if (!resultCache.has(pool)) resultCache.set(pool, bucket);
  const key = JSON.stringify({ q: q.toLowerCase(), limit, trgm, source: parsed.source, neighborhoods: parsed.neighborhoods, keywords: parsed.keywords, venueType: parsed.venueType, cuisines: parsed.cuisines, priceMax: parsed.priceMax });
  const hit = bucket.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const [venues, events, neighborhoods] = await Promise.all([
    queryVenues(pool, parsed, { limit, trgm, schema: opts.schema || null }),
    queryEvents(pool, parsed, Math.min(limit, 6)).catch(() => []),
    queryNeighborhoods(pool, parsed, Math.min(limit, 6))
  ]);
  const value = { query: q, parsed: publicParsed(parsed), venues, events, neighborhoods };
  bucket.set(key, { exp: Date.now() + 15000, value });
  if (bucket.size > 200) bucket.delete(bucket.keys().next().value);
  return value;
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
  parseQuery, publicParsed, understandQuery, textFilters, textScore, textClause, eventRecall, search, trgmReady, scoreVenue,
  SEARCH_MODEL, llmConfigured
};
