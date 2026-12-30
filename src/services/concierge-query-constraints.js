'use strict';

// Only fixed SQL fragments live here. All user values remain bound parameters.
// type/category/name are compared after lowercasing and turning _ and - into spaces,
// so literals must use the normalized form ('cocktail bar', never 'cocktail_bar').
function normExpr(column) {
    return `regexp_replace(lower(btrim(COALESCE(${column},''))), '[_-]+', ' ', 'g')`;
}

const TYPE_FAMILY = {
    cocktail_bar: ['cocktail_bar', 'bar', 'lounge', 'wine_bar', 'pub'],
    wine_bar: ['wine_bar', 'bar', 'lounge', 'cocktail_bar'],
    pub: ['pub', 'bar', 'brewery'],
    brewery: ['brewery', 'pub', 'bar'],
    lounge: ['lounge', 'cocktail_bar', 'bar', 'wine_bar'],
    bar: ['bar', 'cocktail_bar', 'pub', 'lounge', 'wine_bar', 'brewery'],
    cafe: ['cafe'],
    restaurant: ['restaurant'],
    nightlife: ['nightlife', 'bar', 'lounge'],
    club: ['nightlife', 'bar']
};

function venueTypeSQL(kind) {
    const type = normExpr('type');
    const category = normExpr('category');
    const name = normExpr('name');
    // Do not infer that a restaurant with a bar serves as the separate drinks stop.
    if (kind === 'dinner_stage') return `(${type} = 'restaurant' OR ${category} = 'restaurant')`;
    if (kind === 'drinks_stage') return `(${type} <> 'restaurant' AND ${category} <> 'restaurant' AND
        (${category} IN ('bar','bars','cocktail bar','cocktail lounge','cocktail','pub','lounge','speakeasy') OR
         (${category} = '' AND ${type} IN ('bar','bars','cocktail','cocktail bar','pub','lounge'))))`;
    if (kind === 'restaurant') return `(${type} = 'restaurant' OR ${category} = 'restaurant')`;
    // True cocktail bars, lounges, and speakeasies. A generic Bar row does not match.
    if (kind === 'cocktail_bar') return `(${category} ~ '(cocktail|speakeasy|mixology)' OR ${type} ~ '(cocktail|speakeasy|mixology)' OR ${name} ~ '(cocktail|speakeasy|mixology)' OR ${category} IN ('cocktail bar','cocktail lounge','cocktail','speakeasy','mixology') OR ${type} IN ('cocktail bar','cocktail lounge','cocktail','speakeasy','mixology'))`;
    if (kind === 'bar') return `(${type} IN ('bar','bars','cocktail','cocktail bar','pub','lounge','nightlife','wine bar','beer hall','dive bar','rooftop bar') OR ${category} ~ '(^|[ _-])(bar|bars|pub|lounge|speakeasy)($|[ _-])')`;
    if (kind === 'cafe') return `(${type} IN ('cafe','café','coffee') OR ${category} ~ '(cafe|café|coffee)' OR ${name} ~ '(coffee|cafe|espresso)')`;
    if (kind === 'nightlife' || kind === 'club') return `(${type} IN ('nightlife','club','nightclub') OR ${category} ~ '(nightclub|night club|nightlife|dance club)')`;
    if (kind === 'wine_bar') return `(${type} ~ '(wine)' OR ${category} ~ '(wine)' OR ${name} ~ '(wine bar|winebar)')`;
    const categories = {
        pub: ['pub'], brewery: ['brewery', 'breweries', 'brewpub'], winery: ['winery', 'wineries'],
        lounge: ['lounge'], music: ['music', 'music venue', 'live music']
    };
    if (categories[kind]) {
        const values = categories[kind].map(v => `'${v.replace(/[_-]/g, ' ')}'`).join(',');
        return `(${type} IN (${values}) OR ${category} IN (${values}))`;
    }
    return null;
}

function aliasedTypeSQL(kind, alias) {
    const sql = venueTypeSQL(kind);
    if (!sql || !alias) return sql;
    return sql.replace(/\b(name|type|category)\b(?=\s*,|\s*\))/g, alias + '.$1');
}

function venueTypeFamilySQL(kind, alias) {
    const kinds = TYPE_FAMILY[kind] || (kind ? [kind] : []);
    const parts = [];
    for (const item of kinds) {
        const sql = aliasedTypeSQL(item, alias);
        if (sql && !parts.includes(sql)) parts.push(sql);
    }
    return parts.length ? '(' + parts.join(' OR ') + ')' : null;
}

// Ranking expression. Tokens are lexicon words, never raw user text.
// Optional richness columns are marked so a pre-migration schema can fall back.
function directoryOrderSQL(hints = {}) {
    const tokens = (Array.isArray(hints.tokens) ? hints.tokens : [])
        .map(token => String(token || '').toLowerCase().trim())
        .filter(token => /^[a-z0-9][a-z0-9 -]{0,32}$/.test(token))
        .slice(0, 12);
    const blob = `lower(COALESCE(name,'') || ' ' || COALESCE(category,'') || ' ' || COALESCE(type,'') || ' ' || COALESCE(cuisine,'') || ' ' || COALESCE(short_desc,'') || ' ' || COALESCE(description,'') || ' ' || COALESCE(vibe,''))`;
    const parts = ['0'];
    for (const token of tokens) {
        parts.push(`(CASE WHEN ${blob} LIKE '%${token}%' THEN 48 ELSE 0 END)`);
    }
    parts.push(`(CASE WHEN COALESCE(cover_image_url, image_url) IS NOT NULL OR has_real_photo IS TRUE OR (google_photo_names IS NOT NULL AND google_photo_names::text NOT IN ('null','[]','{}','')) THEN 24 ELSE 0 END)`);
    parts.push(`(CASE WHEN COALESCE(rating, 0) > 0 THEN LEAST(COALESCE(rating, 0), 5) * 4 + LEAST(COALESCE(review_count, 0), 500) / 50.0 ELSE 0 END)`);
    parts.push(`(CASE WHEN hours_display IS NOT NULL OR hours_json IS NOT NULL THEN 8 ELSE 0 END)`);
    parts.push(`(CASE WHEN length(btrim(COALESCE(short_desc, description, ''))) > 40 AND lower(COALESCE(description, '')) !~ 'a popular .+ in ' THEN 6 ELSE 0 END)`);
    return '/*concierge-rank*/(' + parts.join(' + ') + ') DESC, lower(name), id';
}

function exclusionSQL(filters, startIndex) {
    const conditions = [], values = [];
    const bind = value => { values.push(value); return '$' + (startIndex + values.length - 1); };
    const cuisine = filters.excludedCuisines || [];
    if (cuisine.length) {
        const parts = cuisine.map(value => `cuisine ILIKE ${bind('%' + value.replace(/[\\%_]/g, '\\$&') + '%')}`);
        // Unknown cuisine cannot establish that an excluded cuisine is absent.
        conditions.push(`(NULLIF(btrim(cuisine),'') IS NOT NULL AND NOT (${parts.join(' OR ')}))`);
    }
    const areas = filters.excludedNeighborhoods || [];
    if (areas.length) {
        const expanded = require('./neighborhoods').expand(areas);
        if (expanded.recognized) {
            const slugs = bind(expanded.slugs);
            const names = bind(expanded.names);
            conditions.push(`((neighborhood_slug IS NOT NULL OR NULLIF(btrim(neighborhood),'') IS NOT NULL) AND NOT ((neighborhood_slug IS NOT NULL AND neighborhood_slug = ANY(${slugs}::text[])) OR lower(btrim(COALESCE(neighborhood,''))) IN (SELECT lower(item) FROM unnest(${names}::text[]) AS item)))`);
        }
    }
    const typeExclusions = filters.excludedVenueTypes || [];
    if (typeExclusions.length) conditions.push("(NULLIF(btrim(type),'') IS NOT NULL OR NULLIF(btrim(category),'') IS NOT NULL)");
    for (const type of typeExclusions) {
        const clause = venueTypeSQL(type);
        if (clause) conditions.push(`NOT ${clause}`);
    }
    if (filters.excludedVenueNames?.length) {
        conditions.push(`NOT (lower(name) = ANY(${bind(filters.excludedVenueNames.map(v => v.toLowerCase()))}::text[]))`);
    }
    return { conditions, values, nextIndex: startIndex + values.length };
}

module.exports = { venueTypeSQL, aliasedTypeSQL, venueTypeFamilySQL, directoryOrderSQL, exclusionSQL, TYPE_FAMILY };
