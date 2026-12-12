'use strict';
const H = require('./shared');
const {publicVenue,availableVenueSQL} = require('../services/venue-helpers');
const {visibleDiscoveryVenueSQL, visibleDiscoveryHotSQL, discoverySchema} = require('../services/venue-duplicate-discovery');
const {reviewedPriceSQL} = require('../services/venue-facts');
const {isOpenAt, openNowStatus} = require('../services/opening-hours');
const {expand, venuePredicateSQL, suggest} = require('../services/neighborhoods');
const {fts, DISCOVERY_HAY, profileText} = require('../services/venue-search-sql');
const {aliasedTypeSQL} = require('../services/concierge-query-constraints');
const {understandMessage} = require('../services/concierge-query-understanding');
const NIGHTLIFE = ['bar','nightclub','lounge','cocktail_bar','brewery','beer_hall','dive_bar','rooftop_bar','pub','wine_bar','club','music'];
const ALIASES = {southie:'south boston',rooftops:'rooftop',cocktails:'cocktail',restaurants:'restaurant',bars:'bar'};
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
const HAYSTACK = DISCOVERY_HAY;
// Detail reads stay on to_jsonb so one venue still resolves if 017 has not landed.
// List/map selects use the real column once discoverySchema sees it, so a page of
// cards does not serialize every wide venue row.
const DETAIL_EXTRA = DETAIL.slice(CARD.length);
const LIST = `${CARD}, v.hours_json, v.hours_display`;
function listSQL(detail, schema) {
  const provenance = schema && schema.field_provenance ? 'v.field_provenance' : PROVENANCE_SQL;
  const card = CARD.split(PROVENANCE_SQL).join(provenance);
  return detail ? card + DETAIL_EXTRA : `${card}, v.hours_json, v.hours_display`;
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
function build(query = {}, mode = 'all', schema = null) {
  // The to_jsonb predicate stays in source so pre-017 callers keep a readable schema.
  // A probed schema replaces it: real columns, or TRUE when those columns are absent
  // (to_jsonb(row)->>'duplicate_of' is NULL for every pre-017 row).
  const values = [], conditions = [availableVenueSQL('v'), visibleDiscoveryVenueSQL('v')];
  conditions[1] = visibleDiscoveryHotSQL('v', schema);
  const add = value => { values.push(value); return '$'+values.length; };
  const q = H.text(query.q ?? query.search, 'search', 160).toLowerCase();
  const understood = q ? understandMessage(q) : null;
  const rawTokens = q.split(/\s+/).map(token => token.replace(/^[^a-z0-9%]+|[^a-z0-9%]+$/g, '')).filter(token => token && token !== '_' && !['in','near','the','and','a','an','of','with','for','me','my','to','on','at','or'].includes(token));
  if (rawTokens.length > 12) throw new H.HttpError(400, 'Use at most 12 search words');
  const adjective = new Set(['trendy','hip','stylish','chic','buzzy','cozy','intimate','quiet','lively','rowdy','upscale','fancy','romantic','chill','casual','relaxed','best','good','great','nice','popular']);
  const matchTerms = [];
  for (const term of rawTokens) {
    if (adjective.has(term)) continue;
    const word = ALIASES[term] || term;
    if (!matchTerms.includes(word)) matchTerms.push(word);
  }
  if (understood) {
    for (const cuisine of understood.cuisines) if (!matchTerms.includes(cuisine)) matchTerms.push(cuisine);
    for (const token of understood.softTokens) if (!matchTerms.includes(token)) matchTerms.push(token);
  }
  if (matchTerms.length) {
    const parts = [];
    for (const word of matchTerms) {
      parts.push(`(${fts('v')} @@ plainto_tsquery('simple', ${add(word)}) OR ${HAYSTACK} ILIKE ${add('%'+H.like(word)+'%')} OR ${profileText('v')} ILIKE ${add('%'+H.like(word)+'%')})`);
    }
    conditions.push('(' + parts.join(' OR ') + ')');
  }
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
  const countValues = values.slice();
  const sort = query.sort || (q ? 'relevance' : 'name');
  if (!['relevance','name','rating'].includes(sort)) throw new H.HttpError(400,'Invalid sort');
  // Unqualified name order stays the default. A text query ranks by how many
  // real terms match, then by photo and listed rating. Seed flags stay out.
  let order = 'lower(v.name) ASC, v.id ASC';
  if (q && sort === 'relevance') {
    const exact = add(q), prefix = add(H.like(q) + '%');
    const parts = [`(CASE WHEN lower(v.name)=${exact} THEN 400 WHEN v.name ILIKE ${prefix} THEN 220 ELSE 0 END)`];
    for (const word of matchTerms) {
      const needle = add('%' + H.like(word) + '%');
      parts.push(`(CASE WHEN ${HAYSTACK} ILIKE ${needle} OR ${profileText('v')} ILIKE ${needle} THEN 36 ELSE 0 END)`);
    }
    const typed = understood && understood.venueType ? aliasedTypeSQL(understood.venueType, 'v') : null;
    if (typed) parts.push(`(CASE WHEN ${typed} THEN 180 ELSE 0 END)`);
    for (const token of understood ? understood.rankTokens : []) {
      if (!/^[a-z0-9][a-z0-9 -]{0,32}$/.test(token)) continue;
      const needle = add('%' + H.like(token) + '%');
      parts.push(`(CASE WHEN ${HAYSTACK} ILIKE ${needle} OR ${profileText('v')} ILIKE ${needle} THEN 28 ELSE 0 END)`);
    }
    parts.push(`(CASE WHEN v.has_real_photo IS TRUE OR COALESCE(v.cover_image_url, v.image_url) IS NOT NULL OR (jsonb_typeof(v.google_photo_names)='array' AND jsonb_array_length(v.google_photo_names)>0) THEN 24 ELSE 0 END)`);
    parts.push(`(CASE WHEN COALESCE(v.rating, 0) > 0 THEN LEAST(COALESCE(v.rating, 0), 5) * 4 + LEAST(COALESCE(v.review_count, 0), 400) / 40.0 ELSE 0 END)`);
    parts.push(`(CASE WHEN lower(COALESCE(v.name, '')) ~ '^bar in ' THEN -40 ELSE 0 END)`);
    order = '(' + parts.join(' + ') + ') DESC, ' + order;
  }
  const sortApplied = sort === 'rating' ? 'name' : sort;
  return {q,where:conditions.join(' AND '),values,countValues,order,sortApplied,neighborhoodResolved,neighborhoodUnrecognized,understood: understood ? {venueType: understood.venueType, nonsense: understood.nonsense} : null};
}
function install({router,pool,auth}) {
  const cached = res => res.setHeader('Cache-Control','public, max-age=30, s-maxage=30, stale-while-revalidate=30');
  async function browse(req,res,mode) {
    const at = openInstant(req.query);
    const schema = await discoverySchema(pool);
    const f=build(req.query,mode,schema), limit=H.integer(req.query.limit,mode==='featured'?6:24,1,mode==='map'?1000:100), offset=H.integer(req.query.offset,0,0,100000,'offset');
    const openNow = req.query.open_now === '1' || req.query.open_now === 'true';
    let where = f.where, countWhere = f.where, values = f.values, countValues = f.countValues;
    if (openNow) {
      // Listed hours are interpreted in America/New_York. Missing hours are not open.
      const hours = await pool.query(`SELECT v.id, v.hours_json, v.hours_display FROM venues v WHERE ${f.where}`, f.countValues);
      const ids = hours.rows.filter(row => isOpenAt(row.hours_json, row.hours_display, at) === true).map(row => row.id);
      where = `${f.where} AND v.id = ANY($${f.values.length + 1}::uuid[])`;
      countWhere = `${f.where} AND v.id = ANY($${f.countValues.length + 1}::uuid[])`;
      values = [...f.values, ids];
      countValues = [...f.countValues, ids];
    }
    const detail = req.query.view === 'detail';
    const columns = listSQL(detail, schema);
    let counts, rows;
    let searchNote = null;
    [counts, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM venues v WHERE ${countWhere}`, countValues),
      pool.query(`SELECT ${columns} FROM venues v WHERE ${where} ORDER BY ${f.order} LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,limit,offset])
    ]);
    if (counts.rows[0].total === 0 && f.q && !openNow) {
      const broad = build({...req.query, q: '', search: ''}, mode, schema);
      const broadLimit = H.integer(req.query.limit, mode === 'featured' ? 6 : 24, 1, mode === 'map' ? 1000 : 100);
      const broadOffset = H.integer(req.query.offset, 0, 0, 100000, 'offset');
      const broadValues = [...broad.values, broadLimit, broadOffset];
      [counts, rows] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total FROM venues v WHERE ${broad.where}`, broad.countValues),
        pool.query(`SELECT ${columns} FROM venues v WHERE ${broad.where} ORDER BY ${broad.order} LIMIT $${broadValues.length-1} OFFSET $${broadValues.length}`, broadValues)
      ]);
      searchNote = 'No exact text match for that, so these are well-listed Boston spots. Try a venue type, cuisine, or neighborhood.';
    }
    cached(res); const total=counts.rows[0].total;
    const body={venues:rows.rows.map(row => present(row, detail, at)),total,limit,offset,has_more:offset+rows.rows.length<total,query:f.q,sort_applied:f.sortApplied,selection_basis:'catalog_not_live_availability',view:detail?'detail':'card'};
    if (searchNote) { body.search_note = searchNote; body.relaxed = ['query_text']; }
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
    const r=await pool.query(`SELECT ${DETAIL} FROM venues v WHERE ${where} AND ${availableVenueSQL('v')} LIMIT 1`,[value]);
    if(!r.rows.length) throw new H.HttpError(404,'Venue not found'); cached(res);res.json(present(r.rows[0], true, openInstant(req.query)));
  }
  router.get('/venues/slug/:slug',H.wrap(detail));
  router.get('/venues/:identifier',H.wrap(detail));
  router.get('/search/universal',auth.optionalAuth,H.noStore,H.wrap(async(req,res)=>{
    const q=H.text(req.query.q,'search',160),limit=H.integer(req.query.limit,6,1,20),me=req.user?.id||null;
    if(q.length<2) return res.json({venues:[],users:[],neighborhoods:[],categories:[],events:[]});
    const schema = await discoverySchema(pool);
    const f=build({q}, 'all', schema), pattern='%'+H.like(q)+'%';
    const [v,u,n,c,e]=await Promise.all([
      pool.query(`SELECT ${listSQL(false, schema)} FROM venues v WHERE ${f.where} ORDER BY ${f.order} LIMIT $${f.values.length+1}`,[...f.values,limit]),
      require('./people').searchPeople(pool,me,q,limit).then(rows=>({rows})),
      suggest(pool, q, limit).catch(err => { console.error('[search] neighborhoods', err.message); return []; }),
      pool.query(`SELECT DISTINCT type AS name FROM venues WHERE ${availableVenueSQL('')} AND ${visibleDiscoveryHotSQL('venues', schema)} AND type ILIKE $1 ORDER BY type LIMIT $2`,[pattern,limit]),
      searchEvents(pool,pattern,Math.min(limit,6)).catch(err=>{console.error('[search] events unavailable:',err.message);return null;})
    ]);
    res.json({query:q,venues:v.rows.map(row => present(row, false, new Date())),users:u.rows,neighborhoods:Array.isArray(n)?n:[],categories:c.rows,events:e||[],events_unavailable:e===null});
  }));
}
// Upcoming public events for the sitewide search: one card per time-slot series.
async function searchEvents(pool,pattern,limit) {
  const {PUBLIC_EVENT,EVENT_COLUMNS,publicEvent}=require('./events');
  const {EVENT_TODAY_SQL}=require('../services/event-calendar');
  const {groupEventSlots}=require('../services/event-grouping');
  const r=await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
    WHERE ${PUBLIC_EVENT()} AND e.date>=${EVENT_TODAY_SQL}
      AND concat_ws(' ',e.title,e.category,CASE WHEN e.venue_id IS NOT NULL THEN v.name ELSE e.venue_name END) ILIKE $1
    ORDER BY e.date,e.start_time NULLS LAST,e.id LIMIT 300`,[pattern]);
  return groupEventSlots(r.rows.map(publicEvent)).slice(0,limit).map(x=>({id:x.id,title:x.title,category:x.category,date:x.date,
    start_time:x.start_time,venue_name:x.venue_name,venue_neighborhood:x.venue_neighborhood,grouped:x.grouped,slot_count:x.slot_count,
    lat:x.lat==null?null:Number(x.lat),lng:x.lng==null?null:Number(x.lng),url:'/events#event='+x.id}));
}
module.exports={install,build,CARD,DETAIL,NIGHTLIFE,searchEvents};
