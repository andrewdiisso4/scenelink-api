'use strict';
const H = require('./shared');
const {publicVenue,availableVenueSQL,photoCreditSQL,licensedPhotoIds} = require('../services/venue-helpers');
const {visibleDiscoveryVenueSQL, visibleDiscoveryHotSQL, discoverySchema, directReadableVenueSQL} = require('../services/venue-duplicate-discovery');
const {uniqueDiscoveryVenueSQL} = require('../services/venue-discovery-dedupe');
const {reviewedPriceSQL} = require('../services/venue-facts');
const {isOpenAt, openNowStatus} = require('../services/opening-hours');
const {expand, venuePredicateSQL, suggest} = require('../services/neighborhoods');
const {parseQuery, textFilters, textScore, eventRecall, eventWindowSQL, eventMusicSQL, trgmReady, wantsEvents, searchIndexed} = require('../services/ai-search');
const {searchVector} = require('../services/venue-search-sql');
// Prefix matching for typeahead: a partial word ("ital", "nept") matches tokens that start with it.
// Words are reduced to [a-z0-9] before they reach to_tsquery, and every value is bound as a parameter.
function prefixWords(q) {
  return String(q || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(w => w.length >= 2).slice(0, 8);
}
function prefixMatchSQL(words, add, vector) {
  if (!words.length) return null;
  const vec = vector || searchVector('v');
  const tsq = words.map(w => w + ':*').join(' & ');
  return `(${vec} @@ to_tsquery('simple', ${add(tsq)}) OR lower(v.name) LIKE ${add(words.join(' ') + '%')})`;
}
function prefixScoreSQL(words, add) {
  if (!words.length) return null;
  const phrase = words.join(' ');
  return `(CASE WHEN lower(v.name) LIKE ${add(phrase + '%')} THEN 400 WHEN lower(COALESCE(v.cuisine,'')) LIKE ${add(phrase + '%')} OR lower(COALESCE(v.type,'')) LIKE ${add(phrase + '%')} OR lower(COALESCE(v.category,'')) LIKE ${add(phrase + '%')} THEN 120 ELSE 0 END)`;
}
const NIGHTLIFE = ['bar','nightclub','lounge','cocktail_bar','brewery','beer_hall','dive_bar','rooftop_bar','pub','wine_bar','club','music'];
const PROVENANCE_SQL = "to_jsonb(v)->'field_provenance'";
const CARD = `v.id,v.slug,v.name,v.type,v.category,v.cuisine,v.neighborhood,v.neighborhood_slug,v.city,v.state,v.address,v.price_level,v.price_label,${PROVENANCE_SQL} AS field_provenance,
  NULL::numeric AS rating,NULL::integer AS review_count,'unverified'::text AS metrics_status,v.source,v.enriched_at,v.last_enriched_at,v.needs_manual_review,v.lat,v.lng,v.website,v.has_real_photo,v.reservation_url,v.opentable_url,v.resy_url,v.reservation_live,v.reservation_provider,
  v.trending,v.featured,v.spotlight,NULL::boolean AS is_open_now,
  CASE WHEN CASE WHEN jsonb_typeof(v.google_photo_names)='array' THEN jsonb_array_length(v.google_photo_names)>0 ELSE false END
    THEN '/api/photo?name=' || (v.google_photo_names->>0) || '&w=600'
    WHEN v.photo_source = 'google_live' AND v.google_place_id ~ '^[A-Za-z0-9_-]{10,255}$' THEN '/api/photo?name=places/' || v.google_place_id || '/photos/latest&w=600'
    WHEN v.image_url IS NOT NULL AND v.image_url NOT ILIKE '%unsplash.com%' AND v.image_url NOT ILIKE '%pexels.com%' THEN v.image_url
    ELSE NULL END AS thumbnail_url`;
const DETAIL = CARD + `,v.zip_code,v.phone,v.description,v.short_desc,v.hours_json,v.hours_display,
  v.image_url,v.image_urls,v.cover_image_url,v.tags,v.features,v.vibe,v.vibe_tags,v.cover_charge,v.dress_code,
  v.google_maps_url,v.updated_at,v.is_claimed,v.data_attribution AS data_attribution`;
// Detail reads stay on to_jsonb so one venue still resolves if 017 has not landed.
// List/map selects use the real column once discoverySchema sees it, so a page of
// cards does not serialize every wide venue row.
const DETAIL_EXTRA = DETAIL.slice(CARD.length);
const LIST = `${CARD}, v.hours_json, v.hours_display`;
function listSQL(detail, schema) {
  const provenance = schema && schema.field_provenance ? 'v.field_provenance' : PROVENANCE_SQL;
  const card = CARD.split(PROVENANCE_SQL).join(provenance);
  // Credited photos (venue website, Wikimedia Commons, Mapillary) travel with their credit.
  const credit = `, ${photoCreditSQL('v', schema)}, v.photo_source, ${schema && schema.admin_photo ? 'v.admin_photo' : 'NULL::jsonb'} AS admin_photo`;
  return (detail ? card + DETAIL_EXTRA : `${card}, v.hours_json, v.hours_display`) + credit;
}
function present(row, detail, at) {
  const venue = publicVenue(row);
  venue.open_now_status = openNowStatus(row.hours_json, row.hours_display, at);
  venue.is_open_now = null;
  if (!detail) {
    delete venue.hours_json;
    delete venue.hours_display;
  }
  return venue;
}
function openInstant(query) {
  if (!query.at) return new Date();
  const at = new Date(query.at);
  if (!Number.isFinite(at.getTime())) throw new H.HttpError(400, 'Invalid open-now time');
  return at;
}
// sort=curated: default browse order for Explore / Nightlife. City of Boston (including its
// neighborhoods) first, then photo quality from stored photo fields only:
//   0 Boston + credited/licensed/website/Wikimedia/Flickr photo
//   1 Boston + Mapillary street view
//   2 other towns + credited photo
//   3 other towns + Mapillary street view
//   4 Google venue photo (after every credited and Mapillary photo; never ranked first)
//   5 no photo (Boston before other towns inside 4 and 5)
// then name, then id. Every value is bound; no stored column is changed.
const BOSTON_CITY_NAMES = ['boston','east boston','dorchester','jamaica plain','allston','south boston','brighton','charlestown','roxbury','mattapan','hyde park','west roxbury','roslindale'];
function curatedOrderSQL(add, schema) {
  const boston = 'lower(btrim(COALESCE(v.city, \'\'))) = ANY(' + add(BOSTON_CITY_NAMES) + '::text[])';
  const source = "COALESCE(v.photo_source, '')";
  const kind = schema && schema.photo_credit ? "COALESCE(v.photo_credit->>'kind', '')" : "''";
  const licensedIds = licensedPhotoIds();
  const licensed = licensedIds.length ? 'v.id = ANY(' + add(licensedIds) + '::uuid[])' : 'FALSE';
  const credited = '(' + licensed + ' OR ' + source + " IN ('venue_website', 'wikimedia_commons', 'flickr_cc') OR " + kind + " IN ('venue_website', 'wikimedia_commons', 'flickr_cc'))";
  const mapillary = '(' + source + " = 'mapillary' OR " + kind + " = 'mapillary')";
  const google = '(' + source + " = 'google_live' OR CASE WHEN jsonb_typeof(v.google_photo_names) = 'array' THEN jsonb_array_length(v.google_photo_names) > 0 ELSE false END)";
  const tier = 'CASE WHEN ' + credited + ' THEN CASE WHEN ' + boston + ' THEN 0 ELSE 2 END' +
    ' WHEN ' + mapillary + ' THEN CASE WHEN ' + boston + ' THEN 1 ELSE 3 END' +
    ' WHEN ' + google + ' THEN 4 ELSE 5 END';
  return tier + ', CASE WHEN ' + boston + ' THEN 0 ELSE 1 END, lower(v.name) ASC, v.id ASC';
}
function build(query = {}, mode = 'all', schema = null, opts = {}) {
  // The to_jsonb predicate stays in source so pre-017 callers keep a readable schema.
  // A probed schema replaces it: real columns, or TRUE when those columns are absent
  // (to_jsonb(row)->>'duplicate_of' is NULL for every pre-017 row).
  const values = [], conditions = [availableVenueSQL('v'), visibleDiscoveryVenueSQL('v')];
  conditions[1] = visibleDiscoveryHotSQL('v', schema);
  const add = value => { values.push(value); return '$'+values.length; };
  const q = H.text(query.q ?? query.search, 'search', 160).toLowerCase();
  const parsed = q ? parseQuery(q) : null;
  if (parsed && parsed.tokenCount > 12) throw new H.HttpError(400, 'Use at most 12 search words');
  const text = parsed ? textFilters(parsed, add, { trgm: Boolean(opts.trgm), vector: opts.vector }) : null;
  // Any remaining word may match. A vibe or "cheap" never has to appear on the row.
  const prefixes = q ? prefixWords(q) : [];
  // Built lazily: every add() binds a parameter, and an unused parameter breaks the count query.
  let prefixSQL = null;
  const prefix = () => (prefixSQL ||= prefixes.length ? prefixMatchSQL(prefixes, add, opts.vector) : null);
  // Prefix matching only ever widens the text match; it is ORed with it, never ANDed.
  // A recognized cuisine or type puts its text match in text.filters, next to any area filter.
  const isAreaFilter = sql => /neighborhood_slug|neighborhood,''\)\)/.test(sql);
  if (text && text.where) conditions.push(prefix() ? `(${text.where} OR ${prefixSQL})` : text.where);
  if (text) {
    const fresh = text.filters.filter(filter => !conditions.includes(filter));
    if (prefixes.length && !text.where) {
      const area = fresh.filter(isAreaFilter), texty = fresh.filter(filter => !isAreaFilter(filter));
      if (texty.length) conditions.push(`((${texty.join(' AND ')}) OR ${prefix()})`);
      // Only an area filter (or none): the query carries no free text to complete, so no prefix clause.
      conditions.push(...area);
    } else conditions.push(...fresh);
  } else if (!text && prefix()) conditions.push(prefixSQL);

  if (query.city && query.city !== 'all') conditions.push(`v.city ILIKE ${add('%'+H.like(H.text(query.city,'city',80))+'%')}`);
  if (query.cuisine && query.cuisine !== 'all') {
    const cuisine = H.text(query.cuisine,'cuisine',80).toLowerCase();
    conditions.push(`lower(COALESCE(v.cuisine,'')) ILIKE ${add('%'+H.like(cuisine)+'%')}`);
  }
  if (query.vibe && query.vibe !== 'all') conditions.push(`concat_ws(' ',v.vibe,v.vibe_tags::text,v.tags::text) ILIKE ${add('%'+H.like(H.text(query.vibe,'vibe',80))+'%')}`);
  let neighborhoodResolved = null, neighborhoodUnrecognized = false;
  if (query.neighborhood && query.neighborhood !== 'all') {
    const n = H.text(query.neighborhood,'neighborhood',80);
    const expanded = expand([n]);
    neighborhoodResolved = expanded.recognized ? expanded.matches[0].slug : null;
    neighborhoodUnrecognized = !expanded.recognized;
    conditions.push(venuePredicateSQL('v', expanded, add));
  }
  if (query.type && query.type !== 'all') {
    const t = H.text(query.type,'category',120).toLowerCase();
    // A comma-separated list ("bar,lounge") selects any of up to 8 types.
    const types = t.split(',').map(x => x.trim()).filter(Boolean);
    if (!types.length || types.length > 8 || types.some(x => x.length > 60 || !/^[a-z_ -]+$/.test(x))) throw new H.HttpError(400,'Invalid category');
    conditions.push(types.length === 1 ? `v.type = ${add(types[0])}` : `v.type = ANY(${add(types)}::text[])`);
  }
  if (mode === 'nightlife') conditions.push(`v.type = ANY(${add(NIGHTLIFE)}::text[])`);
  // Tonight/featured are catalog suggestions, not proof of open hours or popularity.
  // Legacy seed flags must never determine public ranking or eligibility.
  if (query.price_level && query.price_level !== 'all') conditions.push(`${reviewedPriceSQL('v')} = ${add(H.integer(query.price_level,undefined,1,4,'price'))}`);
  if (query.bbox) {
    if (typeof query.bbox !== 'string') throw new H.HttpError(400,'Invalid map bounds');
    const b = query.bbox.split(',').map(s => s.trim() === '' ? NaN : Number(s));
    if (b.length!==4 || b.some(x=>!Number.isFinite(x)) || Math.abs(b[0])>90 || Math.abs(b[2])>90 || Math.abs(b[1])>180 || Math.abs(b[3])>180 || b[0]>b[2] || b[1]>b[3]) throw new H.HttpError(400,'Invalid map bounds');
    conditions.push(`v.lat BETWEEN ${add(b[0])} AND ${add(b[2])}`,`v.lng BETWEEN ${add(b[1])} AND ${add(b[3])}`);
  }
  if (mode==='map') conditions.push('v.lat BETWEEN -90 AND 90 AND v.lng BETWEEN -180 AND 180');
  const whereSql = conditions.join(' AND ');
  // Ranking binds only after this copy, so the count query's parameters are
  // exactly the ones the WHERE clause references.
  const countValues = values.slice();
  const sort = query.sort || (q ? 'relevance' : 'name');
  if (!['relevance','name','rating','curated'].includes(sort)) throw new H.HttpError(400,'Invalid sort');
  // Unqualified name order stays the default. A text query ranks by how many
  // real terms match, then by photo and listed rating. Seed flags stay out.
  let order = 'lower(v.name) ASC, v.id ASC';
  if (q && sort === 'relevance' && parsed) { const ps = prefixScoreSQL(prefixes, add); order = '(' + textScore(parsed, add, { trgm: Boolean(opts.trgm) }).concat(ps ? [ps] : []).join(' + ') + ') DESC, ' + order; }
  if (sort === 'curated') order = curatedOrderSQL(add, schema);
  const sortApplied = sort === 'rating' ? 'name' : sort;
  const understood = parsed ? { venueType: parsed.venueType, nonsense: !parsed.venueType && !parsed.cuisines.length && !parsed.neighborhoods.length && !parsed.keywords.length && !parsed.userVibes.length && !parsed.featureTerms.length } : null;
  return {q,where:whereSql,values,countValues,order,sortApplied,neighborhoodResolved,neighborhoodUnrecognized,understood,parsed: parsed ? {neighborhoods: parsed.neighborhoods, cuisines: parsed.cuisines, venue_type: parsed.venueType, vibes: parsed.userVibes, features: Object.keys(parsed.features).filter(key => parsed.features[key]), price_max: parsed.priceMax, open: parsed.open, keywords: parsed.keywords, source: 'rules'} : null};
}
function install({router,pool,auth}) {
  const cached = res => res.setHeader('Cache-Control','public, max-age=30, s-maxage=30, stale-while-revalidate=30');
  async function browse(req,res,mode) {
    const at = openInstant(req.query);
    const schema = await discoverySchema(pool);
    const trgm = await trgmReady(pool);
    const indexed = await searchIndexed(pool);
    const f=build(req.query,mode,schema,{trgm, vector: indexed.venue}), limit=H.integer(req.query.limit,mode==='featured'?6:24,1,mode==='map'?1000:100), offset=H.integer(req.query.offset,0,0,100000,'offset');
    const openNow = req.query.open_now === '1' || req.query.open_now === 'true';
    let where = f.where, countWhere = f.where, values = f.values, countValues = f.countValues;
    // Discovery lists show one row per place: a thinner duplicate (same name, same
    // spot, typically no street address) is left out while the fuller row is listed.
    // Direct detail lookups below do not apply this, so saved links keep working.
    where = where + ' AND ' + await uniqueDiscoveryVenueSQL(pool, 'v', schema);
    countWhere = where;
    if (openNow) {
      // Listed hours are interpreted in America/New_York. Missing hours are not open.
      const hours = await pool.query(`SELECT v.id, v.hours_json, v.hours_display FROM venues v WHERE ${f.where}`, f.countValues);
      const ids = hours.rows.filter(row => isOpenAt(row.hours_json, row.hours_display, at) === true).map(row => row.id);
      countWhere = `${countWhere} AND v.id = ANY($${f.countValues.length + 1}::uuid[])`;
      where = `${where} AND v.id = ANY($${f.values.length + 1}::uuid[])`;
      values = [...f.values, ids];
      countValues = [...f.countValues, ids];
    }
    const detail = req.query.view === 'detail';
    const columns = listSQL(detail, schema);
    const [counts, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM venues v WHERE ${countWhere}`, countValues),
      pool.query(`SELECT ${columns} FROM venues v WHERE ${where} ORDER BY ${f.order} LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,limit,offset])
    ]);
    cached(res); const total=counts.rows[0].total;
    const body={venues:rows.rows.map(row => present(row, detail, at)),total,limit,offset,has_more:offset+rows.rows.length<total,query:f.q,sort_applied:f.sortApplied,selection_basis:'catalog_not_live_availability',view:detail?'detail':'card'};
    if (f.parsed) body.parsed = f.parsed;
    if (req.query.neighborhood && req.query.neighborhood !== 'all') {
      body.neighborhood_resolved = f.neighborhoodResolved;
      body.neighborhood_unrecognized = f.neighborhoodUnrecognized;
    }
    res.json(body);
  }
  for (const [path,mode] of [['/venues','all'],['/venues/search','all'],['/venues/explore','all'],['/venues/map','map'],['/venues/nightlife','nightlife'],['/venues/tonight','tonight'],['/venues/featured','featured']]) router.get(path,H.wrap((q,s)=>browse(q,s,mode)));
  router.get('/venues/facets',H.wrap(async(req,res)=>{
    const schema = await discoverySchema(pool);
    const r=await pool.query(`SELECT array_agg(DISTINCT neighborhood ORDER BY neighborhood) FILTER (WHERE COALESCE(neighborhood,'')<>'') AS neighborhoods,
      array_agg(DISTINCT type ORDER BY type) FILTER (WHERE COALESCE(type,'')<>'') AS types,
      array_agg(DISTINCT cuisine ORDER BY cuisine) FILTER (WHERE COALESCE(cuisine,'')<>'') AS cuisines FROM venues WHERE ${availableVenueSQL('')} AND ${visibleDiscoveryHotSQL('venues', schema)}`);
    cached(res);res.json(r.rows[0]);
  }));
  async function detail(req,res) {
    const value=H.text(req.params.slug || req.params.identifier,'venue',180,{required:true});
    const where=H.UUID.test(value)?'v.id=$1':'v.slug=$1';
    const schema=await discoverySchema(pool);
    // Hidden venues 404 here, matching the server-rendered page. Reviewed duplicate
    // aliases stay readable so old IDs, slugs and saved references keep working.
    const r=await pool.query(`SELECT ${listSQL(true, schema)} FROM venues v WHERE ${where} AND ${availableVenueSQL('v')} AND ${directReadableVenueSQL('v', schema)} LIMIT 1`,[value]);
    if(!r.rows.length) throw new H.HttpError(404,'Venue not found'); cached(res);res.json(present(r.rows[0], true, openInstant(req.query)));
  }
  router.get('/venues/slug/:slug',H.wrap(detail));
  router.get('/venues/:identifier',H.wrap(detail));
  router.get('/search/universal',auth.optionalAuth,H.noStore,H.wrap(async(req,res)=>{
    const q=H.text(req.query.q,'search',160),limit=H.integer(req.query.limit,6,1,20),me=req.user?.id||null;
    if(q.length<2) return res.json({venues:[],users:[],neighborhoods:[],categories:[],events:[]});
    const schema = await discoverySchema(pool);
    const trgm = await trgmReady(pool);
    const f=build({q}, 'all', schema, {trgm}), pattern='%'+H.like(q)+'%';
    const area = f.parsed && f.parsed.neighborhoods && f.parsed.neighborhoods[0];
    const [v,u,n,named,c,e]=await Promise.all([
      pool.query(`SELECT ${listSQL(false, schema)} FROM venues v WHERE ${f.where} AND ${await uniqueDiscoveryVenueSQL(pool, 'v', schema)} ORDER BY ${f.order} LIMIT $${f.values.length+1}`,[...f.values,limit]),
      require('./people').searchPeople(pool,me,q,limit).then(rows=>({rows})),
      suggest(pool, q, limit).catch(err => { console.error('[search] neighborhoods', err.message); return []; }),
      area ? suggest(pool, area, limit).catch(() => []) : Promise.resolve([]),
      pool.query(`SELECT DISTINCT type AS name FROM venues WHERE ${availableVenueSQL('')} AND ${visibleDiscoveryHotSQL('venues', schema)} AND type ILIKE $1 ORDER BY type LIMIT $2`,[pattern,limit]),
      wantsEvents(parseQuery(q)) ? searchEvents(pool,q,Math.min(limit,6)).catch(err=>{console.error('[search] events unavailable:',err.message);return null;}) : Promise.resolve([])
    ]);
    const neighborhoods = [];
    for (const item of [...(Array.isArray(named) ? named : []), ...(Array.isArray(n) ? n : [])]) {
      const key = item && (item.slug || item.name);
      if (key && !neighborhoods.some(existing => (existing.slug || existing.name) === key)) neighborhoods.push(item);
    }
    res.json({query:q,venues:v.rows.map(row => present(row, false, new Date())),users:u.rows,neighborhoods,categories:c.rows,events:e||[],events_unavailable:e===null,parsed:f.parsed||null});
  }));
}
// Upcoming public events for the sitewide search: one card per time-slot series.
async function searchEvents(pool,queryOrPattern,limit) {
  const {PUBLIC_EVENT,EVENT_COLUMNS,publicEvent}=require('./events');
  const {EVENT_STILL_LISTED_SQL}=require('../services/event-calendar');
  const {groupEventSlots}=require('../services/event-grouping');
  const raw=String(queryOrPattern||'');
  const q=raw.replace(/^%+|%+$/g,'');
  const parsed=parseQuery(q);
  const indexed = await searchIndexed(pool);
  const values=[];
  const add=value=>{values.push(value);return '$'+values.length;};
  const recall=eventRecall(parsed, add, { vector: indexed.event });
  const windowSql=eventWindowSQL(parsed);
  let extra='';
  if(recall.sql) extra=' AND '+recall.sql;
  else if(recall.neighborhoodSql) extra=' AND '+recall.neighborhoodSql;
  else if(!windowSql && q) extra=' AND FALSE';
  if(windowSql) extra+=' AND '+windowSql;
  const musicSql=eventMusicSQL(parsed);
  if(musicSql) extra+=' AND '+musicSql;
  const r=await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
    WHERE ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL}${extra}
    ORDER BY e.date,e.start_time NULLS LAST,e.id LIMIT 300`,values);
  return groupEventSlots(r.rows.map(publicEvent)).slice(0,limit).map(x=>({id:x.id,title:x.title,category:x.category,date:x.date,
    start_time:x.start_time,venue_name:x.venue_name,venue_neighborhood:x.venue_neighborhood,grouped:x.grouped,slot_count:x.slot_count,
    lat:x.lat==null?null:Number(x.lat),lng:x.lng==null?null:Number(x.lng),url:'/events/'+x.id}));
}
module.exports={install,build,CARD,DETAIL,NIGHTLIFE,searchEvents};
