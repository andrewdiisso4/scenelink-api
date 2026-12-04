/**
 * SceneLink Explore - Premium App Engine (LIVE API VERSION)
 * Fetches real venue data from /api/venues
 */
(function(){
'use strict';
function slEsc(value){return window.SLConnected.esc(value);}

// ═══════════════ STATE ═══════════════
var allVenues = [];  // full list from API
var filtered = [];   // after filters
var map, mapLifecycle, mapVenues=[], markers=[], activeId=null, mapViewInteracted=false, mapViewportEstablished=false, pendingMapSelection=null;
var currentView='map', activeChip='all', activeCuisine='all', searchQ='';
var searchMode='directory', aiSerial=0, aiState=null, searchDebounce=null;
var mapSource={generation:0,controller:null,loading:false,error:false,complete:false,capped:false,total:0,offset:0,pages:0};
var MAP_PAGE_SIZE=500, MAP_MAX_PAGES=4;
var areaSearch = window.SLDiscoveryArea.create(function(){refreshVenueSearch();},function(params){
    searchQ=(params.get('q')||params.get('search')||'').trim().toLowerCase();
    activeChip=window.SLDiscoveryFilters.type(params.get('type')||params.get('cat'));
    filterState={vibe:params.get('vibe')||'',neighborhood:params.get('neighborhood')||'',features:params.get('features')||'',price_level:/^[1-4]$/.test(params.get('price_level'))?params.get('price_level'):''};activeCuisine=(params.get('cuisine')||'all').trim().toLowerCase();
    var input=document.getElementById('slSearchInput'); if(input)input.value=searchQ;
    syncFilterChips(); refreshVenueSearch();
});
var filterState={vibe:'',neighborhood:'',price_level:'',features:''};
function reducedMotion(){return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);}
function pauseDirectorySearch(){var pending=searchDebounce!==null;clearTimeout(searchDebounce);searchDebounce=null;return pending;}
function catalogParams(){
    var params=Object.assign({},filterState);
    if(searchQ)params.q=searchQ;
    if(activeChip!=='all')params.type=activeChip;
    if(activeCuisine!=='all')params.cuisine=activeCuisine;
    if(areaSearch.bbox())params.bbox=areaSearch.bbox();
    var sort=new URLSearchParams(location.search).get('sort');
    params.sort=sort||(searchQ?'relevance':'name');
    return params;
}
function lookupVenue(id){return allVenues.find(function(v){return v.id===id;})||mapVenues.find(function(v){return v.id===id;});}
function selectedMapVenue(){return activeId&&!filtered.some(function(v){return v.id===activeId;})?lookupVenue(activeId):null;}
function visibleListVenues(){var selected=selectedMapVenue();return selected?[selected].concat(filtered):filtered.slice();}
function stopMapSearch(clear){
    mapSource.generation++;
    if(mapSource.controller)mapSource.controller.abort();
    mapSource.controller=null;mapSource.loading=false;
    if(clear){mapVenues=[];mapSource.total=0;mapSource.offset=0;mapSource.pages=0;mapSource.complete=false;mapSource.error=false;mapSource.capped=false;}
}
function sourceNotice(){
    var count=mapVenues.filter(validMapPoint).length, message='';
    if(searchMode==='ai'){
        message=venueLoadState.loading?'AI search is preparing catalog matches.':venueLoadState.error?'AI search is unavailable. No directory results are labeled as AI.':count+' AI-matched venues have supplied coordinates.';
    }else if(mapSource.loading)message='Loading matching map venues… '+count+' with coordinates so far.';
    else if(mapSource.error)message='Some map venues could not be loaded. '+count+' with coordinates are available; retry to reload this search.';
    else if(mapSource.capped)message='Showing '+count+' venues with coordinates from the first '+mapSource.offset+' catalog matches. Narrow your filters or search this area for more focused results.';
    else if(mapSource.complete)message=count+' of '+mapSource.total+' catalog matches have supplied coordinates.';
    var sourceState=mapSource.loading||venueLoadState.loading&&searchMode==='ai'?'loading':mapSource.error||searchMode==='ai'&&venueLoadState.error?'error':count?'ready':'empty';
    if(mapLifecycle&&mapLifecycle.setSourceState)mapLifecycle.setSourceState({
        state:sourceState,
        message:sourceState==='ready'&&!mapSource.capped?'':message,
        retry:searchMode==='directory'&&mapSource.error?function(){loadMapVenues();}:null
    });
    if(areaSearch.setResultDescription)areaSearch.setResultDescription((searchMode==='ai'?'AI pins are the returned catalog matches. ':mapSource.capped?'Map results are capped; narrow the search. ':mapSource.complete?count+' of '+mapSource.total+' matches have coordinates. ':'')+'Pins use supplied coordinates; accuracy and current availability are not verified.');
    updateCrowdIndex();
}
async function loadMapVenues(resume){
    if(searchMode!=='directory'||!map||currentView!=='map')return;
    var continuing=resume===true&&mapSource.offset>0&&!mapSource.error&&!mapSource.complete&&!mapSource.capped;
    stopMapSearch(!continuing);
    var generation=mapSource.generation,controller=new AbortController(),params=catalogParams();
    mapSource.controller=controller;mapSource.loading=true;
    if(activeId&&!lookupVenue(activeId))dismissCard();renderMarkers();sourceNotice();
    try{
        for(var page=mapSource.pages;page<MAP_MAX_PAGES;page++){
            var offset=mapSource.offset,query=new URLSearchParams(Object.assign({},params,{limit:String(MAP_PAGE_SIZE),offset:String(offset),view:'detail'}));
            var data=await window.SLConnected.request('/venues/map?'+query,{signal:controller.signal});
            if(generation!==mapSource.generation||searchMode!=='directory'||currentView!=='map')return;
            if(!data||!Array.isArray(data.venues)||data.venues.length>MAP_PAGE_SIZE||!Number.isInteger(data.total)||data.total<0||typeof data.has_more!=='boolean'||data.offset!==undefined&&data.offset!==offset)throw new Error('Invalid map venue response');
            if(!data.venues.length&&data.has_more)throw new Error('Map venue pagination did not advance');
            var known=new Set(mapVenues.map(function(v){return v.id;}));
            var rows=data.venues.map(function(v){if(!v||typeof v.id!=='string'||!v.id)throw new Error('Invalid map venue');return window.SLVenueData.normalize(v);});
            mapVenues=mapVenues.concat(rows.filter(function(v){if(known.has(v.id))return false;known.add(v.id);return true;}));
            mapSource.offset=offset+data.venues.length;mapSource.total=data.total;mapSource.pages=page+1;
            mapSource.complete=!data.has_more;mapSource.capped=data.has_more&&page===MAP_MAX_PAGES-1;
            renderMarkers();sourceNotice();
            if(!data.has_more)break;
        }
    }catch(error){if(generation===mapSource.generation&&!controller.signal.aborted)mapSource.error=true;}
    finally{
        if(generation===mapSource.generation){mapSource.loading=false;mapSource.controller=null;sourceNotice();renderMarkers();if(!mapViewInteracted)mapViewportEstablished=false;syncMapViewport();window.dispatchEvent(new Event('sl-venues-changed'));}
    }
}

var catIcons = {
    restaurant:{icon:'fa-utensils', cls:'cat-restaurant'},
    bar:       {icon:'fa-cocktail', cls:'cat-lounge'},
    lounge:    {icon:'fa-cocktail', cls:'cat-lounge'},
    nightclub: {icon:'fa-fire',     cls:'cat-hot'},
    club:      {icon:'fa-fire',     cls:'cat-hot'},
    music:     {icon:'fa-music',    cls:'cat-music'},
    live_music:{icon:'fa-music',    cls:'cat-music'},
    event:     {icon:'fa-star',     cls:'cat-featured'},
    default:   {icon:'fa-map-marker-alt', cls:'cat-lounge'}
};

function getCatIcon(v){
    var t = (v.type||'').toLowerCase();
    if(t.indexOf('restaurant')!==-1||t.indexOf('dining')!==-1) return catIcons.restaurant;
    if(t.indexOf('nightclub')!==-1||t.indexOf('club')!==-1) return catIcons.nightclub;
    if(t.indexOf('music')!==-1||t.indexOf('live')!==-1) return catIcons.music;
    if(t.indexOf('bar')!==-1||t.indexOf('lounge')!==-1) return catIcons.bar;
    return catIcons[t] || catIcons.default;
}

function getPriceLabel(level){
    if(!level) return '';
    return '$'.repeat(Math.max(1,Math.min(4,parseInt(level))));
}

// ═══════════════ API FETCH ═══════════════
// Recovered candidate: server-side search with bounded, explicit pagination.
var venueLoadState = { total: 0, offset: 0, more: false, error: false, loading: false, generation: 0 };
async function loadVenuesFromAPI(append){
    var generation = ++venueLoadState.generation;
    var offset = append ? venueLoadState.offset : 0;
    if (!append) { mapViewportEstablished=false;mapViewInteracted=!!areaSearch.bbox(); allVenues = []; filtered = []; venueLoadState.total = 0; venueLoadState.offset = 0; renderMarkers(); dismissCard(); }
    venueLoadState.loading = true;
    venueLoadState.error = false;
    venueLoadState.more = false;
    showLoadingState();
    window.dispatchEvent(new Event('sl-venues-changed'));
    try {
        var params = new URLSearchParams(Object.assign({},catalogParams(),{ limit: '100', offset: String(offset), view: 'detail' }));
        areaSearch.syncURL(Object.assign({},filterState,{q:searchQ,type:activeChip,cuisine:activeCuisine}));
        var data = await window.SLVenueData.list(Object.fromEntries(params));
        if (!data || !Array.isArray(data.venues)) throw new Error('Invalid venue response');
        if (generation !== venueLoadState.generation) return allVenues;
        var loaded = data.venues.filter(function(v){ return v && v.id; }).map(function(v){
            var clean = Object.assign({}, v);
            if(clean.metrics_status !== 'verified') { clean.rating=null; clean.review_count=null; clean.buzz_score=null; clean.going_count=null; clean.friends_going=null; clean.trending=false; clean.featured=false; clean.spotlight=false; }
            return clean;
        });
        var known = new Set((append ? allVenues : []).map(function(v){ return v.id; }));
        allVenues = (append ? allVenues : []).concat(loaded.filter(function(v){ if(known.has(v.id)) return false; known.add(v.id); return true; }));
        // Keep canonical server order, including relevance and pagination boundaries.
        venueLoadState.offset = offset + data.venues.length;
        venueLoadState.total = Number.isFinite(Number(data.total)) ? Number(data.total) : allVenues.length;
        venueLoadState.more = data.venues.length > 0 && (data.has_more === true || venueLoadState.offset < venueLoadState.total);
        return allVenues;
    } catch(err){
        if (generation !== venueLoadState.generation) return allVenues;
        console.error('Failed to load venues:', err);
        venueLoadState.error = true;
        // Never substitute seeded or invented venues for a failed live request.
        return allVenues;
    } finally {
        if (generation === venueLoadState.generation) venueLoadState.loading = false;
    }
}
function directoryMode(reason){
    var wasAI=searchMode==='ai',input=document.getElementById('slSearchInput');
    if(pauseDirectorySearch()&&input)searchQ=input.value.trim().toLowerCase();
    if(wasAI&&input)input.value=searchQ;
    aiSerial++;searchMode='directory';aiState=null;
    stopMapSearch(true);renderAISource();
    window.dispatchEvent(new CustomEvent('sl-explore-mode-changed',{detail:{mode:'directory',reason:reason||'manual'}}));
}
function refreshVenueSearch(){
    directoryMode('manual');syncActiveFilters();
    var loading=loadVenuesFromAPI(false);
    loadMapVenues();
    return loading.then(function(){if(searchMode==='directory')applyAll();});
}
function renderAISource(){
    var help=document.getElementById('slExploreSearchHelp');if(help)help.textContent=searchMode==='ai'?'Search by name to start a new directory search.':'Search by name, or describe what you want.';
    var host=document.getElementById('slExploreAIStatus');if(!host)return;
    host.hidden=searchMode!=='ai';if(host.hidden){host.replaceChildren();return;}
    var title=venueLoadState.loading?'Searching with AI…':aiState&&aiState.mode==='clarify'?'AI needs one more detail':venueLoadState.error?'AI search unavailable':'AI-ranked catalog matches';
    host.innerHTML='<div><strong>'+slEsc(title)+'</strong><p class="sl-ai-query">'+slEsc(aiState&&aiState.query||'')+'</p><p>'+slEsc(aiState&&aiState.message||'Only matching SceneLink catalog venues are shown. Hours and availability still need confirmation.')+'</p></div><div><button type="button" data-open-ai-search>'+(venueLoadState.loading?'View search':'Refine with AI')+'</button><button type="button" data-ai-directory>Return to directory</button></div>';
    host.querySelector('[data-ai-directory]').onclick=function(){refreshVenueSearch();};
}
function beginAISearch(query){
    pauseDirectorySearch();
    aiSerial++;searchMode='ai';aiState={query:query,mode:'loading',message:'Your prompt and selected filters are being used to search the catalog.'};
    venueLoadState.generation++;stopMapSearch(true);allVenues=[];filtered=[];
    venueLoadState.loading=true;venueLoadState.error=false;venueLoadState.more=false;venueLoadState.total=0;venueLoadState.offset=0;
    mapViewportEstablished=false;mapViewInteracted=!!areaSearch.bbox();dismissCard();renderMarkers();showLoadingState();sourceNotice();renderAISource();syncActiveFilters();
    window.dispatchEvent(new Event('sl-venues-changed'));
    return aiSerial;
}
function completeAISearch(ticket,data){
    if(ticket!==aiSerial||searchMode!=='ai')return false;
    if(!data||data.ok!==true||data.source!=='openai'||!['ai','clarify'].includes(data.mode)||!Array.isArray(data.venues)||!Array.isArray(data.ranked_ids)||data.venues.length>20||data.ranked_ids.length!==data.venues.length)throw new Error('Invalid AI search response');
    var ids=new Set(),byId=new Map();
    data.venues.forEach(function(v){
        if(!v||typeof v.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.id)||!v.name||ids.has(v.id))throw new Error('Invalid AI venue identity');
        ids.add(v.id);byId.set(v.id,window.SLVenueData.normalize(v));
    });
    var ranked=new Set();allVenues=data.ranked_ids.map(function(id){if(!byId.has(id)||ranked.has(id))throw new Error('Invalid AI ranking');ranked.add(id);return byId.get(id);});
    if(data.mode==='clarify'&&allVenues.length)throw new Error('Invalid AI clarification');
    mapVenues=allVenues.slice();mapSource.complete=true;mapSource.total=allVenues.length;mapSource.offset=allVenues.length;
    venueLoadState.loading=false;venueLoadState.error=false;venueLoadState.total=allVenues.length;venueLoadState.offset=allVenues.length;venueLoadState.more=false;
    aiState={query:aiState.query,mode:data.mode,message:data.mode==='clarify'?String(data.message||'Add a little more detail about the venue you want.'):allVenues.length+' catalog matches. '+(Array.isArray(data.limitations)?data.limitations.join(' '):'Confirm hours and availability with the venue.')};
    applyAll();sourceNotice();renderAISource();return true;
}
function failAISearch(ticket,message){
    if(ticket!==aiSerial||searchMode!=='ai')return false;
    allVenues=[];filtered=[];mapVenues=[];venueLoadState.loading=false;venueLoadState.error=true;venueLoadState.total=0;venueLoadState.more=false;
    aiState={query:aiState.query,mode:'unavailable',message:String(message||'AI search could not complete. Retry, or return to directory search.')};
    applyAll();sourceNotice();renderAISource();return true;
}
function renderPagination(){
    var c = document.getElementById('slListCards');
    if (!c) return;
    var old = document.getElementById('slVenuePagination');
    if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'slVenuePagination';
    box.style.cssText = 'padding:16px;grid-column:1/-1;text-align:center';
    var label = document.createElement('p');
    label.textContent = searchMode==='ai' ? (venueLoadState.error?'AI search is unavailable. Retry the AI search or return to the directory.':aiState&&aiState.mode==='clarify'?'Add more detail in AI search to continue.':'AI ranks catalog records. Confirm current hours, photos and availability with the venue.') : venueLoadState.error ? 'Venue service unavailable. No substitute venues are shown.' :
        (venueLoadState.more ? 'Load more to see the remaining matching venues.' : 'Hours and availability are not confirmed.');
    box.appendChild(label);
    if (searchMode==='directory'&&(venueLoadState.more || venueLoadState.error)) {
        var button = document.createElement('button');
        button.type = 'button'; button.className = 'sl-btn sl-btn-primary';
        button.textContent = venueLoadState.error ? 'Retry venue loading' : 'Load more venues';
        button.addEventListener('click', function(){ button.disabled = true; loadVenuesFromAPI(!venueLoadState.error).then(function(){ applyAll(); }); });
        box.appendChild(button);
    }
    c.appendChild(box);
}

// The map and list share this toolbar; offer a draft only for a completed,
// empty text search. Never submit a query to Concierge from Explore.
function renderAskConcierge(show) {
    var existing = document.getElementById('slExploreAskConcierge');
    if (existing) existing.remove();
    if (searchMode!=='directory'||!show || venueLoadState.loading || venueLoadState.error || venueLoadState.total !== 0) return;
    var input = document.getElementById('slSearchInput'), bar = input && input.closest('.sl-map-searchbar');
    var prompt = input && input.value.trim();
    if (!bar || !prompt || prompt.toLowerCase() !== searchQ) return;
    var button = document.createElement('button');
    button.id = 'slExploreAskConcierge';
    button.className = 'sl-map-search-btn';
    button.type = 'button';
    button.textContent = 'Ask Concierge about this search';
    button.addEventListener('click', function(){
        if (!button.isConnected || input.value.trim() !== prompt || venueLoadState.loading || venueLoadState.error || filtered.length) return;
        window.dispatchEvent(new CustomEvent('sl-concierge-draft', { detail:{ prompt:prompt.slice(0,500) } }));
    });
    bar.insertAdjacentElement('afterend', button);
}

function showLoadingState(){
    renderAskConcierge(false);
    var c = document.getElementById('slListCards');
    if(c) c.innerHTML = '<div style="padding:40px;text-align:center;color:rgba(255,255,255,0.5);"><i class="fas fa-spinner fa-spin" style="font-size:28px;color:#D4AF37;margin-bottom:12px;display:block;"></i>Loading venues...</div>';
    var ct = document.getElementById('slListCount');
    if(ct) ct.textContent = searchMode==='ai'?'Searching with AI…':'Loading...';
    var ci = document.getElementById('slCrowdCount');
    if(ci) ci.textContent = 'Loading venues...';
}

function showError(msg){
    var c = document.getElementById('slListCards');
    if(c) c.innerHTML = '<div style="padding:40px;text-align:center;color:rgba(255,255,255,0.5);">⚠️ '+msg+'</div>';
}

// ═══════════════ INIT ═══════════════
async function init(){
    // Leaflet loads asynchronously; initialize exactly once when it is ready.
    if (window.SLDiscoveryMap) mapLifecycle=window.SLDiscoveryMap.mount(function (readyMap) {
        map = readyMap;
        areaSearch.mount(map);
        renderMarkers();
        mapViewportEstablished=false;
        if(searchMode==='ai'||pendingMapSelection)syncMapViewport();
        if(searchMode==='directory')loadMapVenues();else sourceNotice();
    });
    var canvas = document.getElementById('slMapCanvas');
    if(canvas) ['pointerdown','wheel','keydown','focusin'].forEach(function(type){
        canvas.addEventListener(type,function(){mapViewInteracted=true;},{passive:true});
    });

    // ─── Setup functions (each isolated; one failure shouldn't cascade) ───
    try { setupSearch(); }       catch(e){ console.error('[explore] setupSearch failed:', e); }
    try { setupChips(); }        catch(e){ console.error('[explore] setupChips failed:', e); }
    try { setupCuisineChips(); } catch(e){ console.error('[explore] setupCuisineChips failed:', e); }
    try { setupViewToggle(); }   catch(e){ console.error('[explore] setupViewToggle failed:', e); }
    try { setupFilterModal(); }  catch(e){ console.error('[explore] setupFilterModal failed:', e); }
    try { setupMapControls(); }  catch(e){ console.error('[explore] setupMapControls failed:', e); }

    // Read URL params
    var p = new URLSearchParams(window.location.search);
    var initialQ = p.get('q') || p.get('search') || '';
    var initialCat = window.SLDiscoveryFilters.type(p.get('type') || p.get('cat'));
    activeCuisine = (p.get('cuisine') || 'all').trim().toLowerCase();
    filterState.vibe = p.get('vibe') || '';
    filterState.features = p.get('features') || '';
    filterState.price_level = /^[1-4]$/.test(p.get('price_level')) ? p.get('price_level') : '';
    var initialNeighborhood = p.get('neighborhood') || '';
    searchQ = initialQ.trim().toLowerCase();
    filterState.neighborhood = initialNeighborhood;
    var input = document.getElementById('slSearchInput');
    if(input) input.value = initialQ;
    if(initialCat) activeChip = initialCat;
    syncFilterChips();
    syncActiveFilters();

    // Load real catalog records. Failures never substitute sample venues.
    try {
        await loadVenuesFromAPI();
    } catch(e){
        console.error('[explore] loadVenuesFromAPI crashed:', e);
        allVenues = []; venueLoadState.error = true;
    }

    filtered = (allVenues||[]).slice();
    try { applyAll(); }
    catch(e){
        console.error('[explore] applyAll failed, falling back to direct renderList:', e);
        try { renderList(); } catch(e2){ console.error('[explore] renderList also failed:', e2); }
    }


    setTimeout(function(){ try { if(map) map.invalidateSize(); } catch(_){} }, 200);
}

// ═══════════════ MARKERS ═══════════════
function renderMarkers(){
    if(!map){ return; } // Map failed to initialize — skip marker rendering (cards still render)
    var previous=new Map(markers.map(function(entry){return [entry.venue.id,entry];})),next=[];
    mapResults().forEach(function(v){
        if(!validMapPoint(v)) return;
        var existing=previous.get(v.id);
        if(existing){
            previous.delete(v.id);
            if(existing.leaflet.setLatLng&&(existing.venue.lat!==v.lat||existing.venue.lng!==v.lng))existing.leaflet.setLatLng([Number(v.lat),Number(v.lng)]);
            existing.venue=v;next.push(existing);return;
        }
        var ci = getCatIcon(v);
        var isTrending = v.trending || (v.buzz_score && v.buzz_score > 80);
        var pulse = isTrending ? '<div class="sl-pin-pulse"></div>' : '';
        var html = '<div class="sl-pin '+ci.cls+'" data-id="'+slEsc(v.id)+'" aria-hidden="true">'+pulse+'<div class="sl-pin-body"><i class="fas '+ci.icon+'"></i></div></div>';
        try {
            var lm = window.SLDiscoveryMap.createVenueMarker(map, [Number(v.lat),Number(v.lng)], html, v.name, function(){ selectVenue(v.id); });
            window.SLDiscoveryMap.setVenueMarkerSelected(lm, v.id===activeId);
            next.push({leaflet:lm, venue:v});
        } catch(e){ console.warn('Marker error for',v.name,e); }
    });
    previous.forEach(function(entry){try{map.removeLayer(entry.leaflet);}catch(_){}});
    markers=next;updateMarkerSelection();
}

// ═══════════════ SELECT VENUE ═══════════════
function selectVenue(id){
    var v = lookupVenue(id);
    if(!v) return;
    activeId = id;
    pendingMapSelection = id;
    if(validMapPoint(v))mapViewInteracted=true;

    var w = document.getElementById('slVenueWrap');
    var imgSrc=displayPhoto(v);

    var imgEl = document.getElementById('slCardImg');
    if(imgEl) { imgEl.src = imgSrc; imgEl.alt = imgSrc.includes('placeholder-') ? 'Venue photo unavailable' : v.name; bindPhotoFailure(imgEl); }

    var nameEl = document.getElementById('slCardName');
    if(nameEl)nameEl.innerHTML='<a href="/venue?venue='+encodeURIComponent(v.id)+'">'+slEsc(v.name)+'</a>';
    document.querySelectorAll('#slCardDetailBtn,#slCardReserve').forEach(function(link){if(link.tagName==='A')link.href='/venue?venue='+encodeURIComponent(v.id);});

    var ratingEl = document.getElementById('slCardRating');
    if(ratingEl) ratingEl.innerHTML = window.SLVenueProof ? window.SLVenueProof.ratingHTML(v) : '';

    var peopleEl = document.getElementById('slCardPeople');
    if(peopleEl) {
      // Phase 6A: only show real going_count. No buzz_score derived fakery.
      if (typeof v.going_count === 'number' && v.going_count > 0) {
        peopleEl.textContent = v.going_count + ' going';
        peopleEl.style.display = '';
      } else {
        peopleEl.textContent = '';
        peopleEl.style.display = 'none';
      }
    }

    var distEl = document.getElementById('slCardDist');
    if(distEl) distEl.textContent = v.neighborhood || v.city || 'Boston';

    var typeEl = document.getElementById('slCardType');
    if(typeEl) typeEl.textContent = (v.type||'Venue') + (v.neighborhood ? ' · '+v.neighborhood : '');
    var photos=document.getElementById('slCardPhotos');
    if(photos){var available=hasPhotoGallery(v);photos.hidden=!available;if(available)photos.href='/venue-photos?venue='+encodeURIComponent(v.id);else photos.removeAttribute('href');}

    // Map and list saves share the account-backed action and confirmed state.
    var saveBtn = document.getElementById('slCardSaveBtn') || document.getElementById('slCardSave');
    if(saveBtn){saveBtn.type='button';saveBtn.dataset.slAction='save';saveBtn.dataset.slVenueId=v.id;}
    if(window.SLVenueActions) window.SLVenueActions.syncButtons();

    if(w) w.classList.add('visible');

    // Wire up View button to open real detail
    var viewBtn = document.getElementById('slCardViewBtn');
    if(viewBtn){
        viewBtn.setAttribute('data-slug', v.slug||v.id);
        if(viewBtn.tagName==='A')viewBtn.href='/venue?venue='+encodeURIComponent(v.id);
        else viewBtn.onclick = function(){ openDetail(v.id); };
    }

    updateMarkerSelection();

    // Pan map
    syncMapViewport();

    renderList();renderPagination();updateListSelection(true);
    window.dispatchEvent(new Event('sl-venues-changed'));
}

function updateMarkerSelection(){
    markers.forEach(function(entry){
        window.SLDiscoveryMap.setVenueMarkerSelected(entry.leaflet, entry.venue.id===activeId);
    });
}

function updateListSelection(scroll){
    document.querySelectorAll('.sl-list-card').forEach(function(card){
        var selected = activeId !== null && card.getAttribute('data-id') === String(activeId);
        card.classList.toggle('highlighted', selected);
        if(selected && scroll && currentView==='list'){
            card.scrollIntoView({behavior:window.SLDiscoveryMap.prefersReducedMotion()?'auto':'smooth',block:'nearest'});
        }
    });
}

function dismissCard(){
    var w = document.getElementById('slVenueWrap');
    var restoreFocus=w&&w.contains(document.activeElement),selectedMarker=markers.find(function(entry){return entry.venue.id===activeId;});
    if(w) w.classList.remove('visible');
    var wasMapOnly=!!selectedMapVenue();activeId = null; pendingMapSelection = null;
    updateMarkerSelection();
    updateListSelection(false);
    if(wasMapOnly&&!venueLoadState.loading){renderList();renderPagination();window.dispatchEvent(new Event('sl-venues-changed'));}
    if(restoreFocus){var markerElement=selectedMarker&&selectedMarker.leaflet.getElement&&selectedMarker.leaflet.getElement();if(currentView==='map'&&markerElement&&markerElement.isConnected)markerElement.focus();else (document.getElementById('slListCount')||document.getElementById('slSearchInput'))?.focus();}
}

function openDetail(id){
    var v = lookupVenue(id);
    if(!v) return;
    // Try the real venue detail panel first
    if(window.SLVenueDetail && typeof window.SLVenueDetail.open === 'function'){
        window.SLVenueDetail.open(v.slug || v.id);
    } else if(window.openVenueDetail){
        window.openVenueDetail(v.slug || v.id);
    } else {
        showToast('Opening '+slEsc(v.name)+'...');
    }
}

// ═══════════════ SEARCH ═══════════════
function setupSearch(){
    var input = document.getElementById('slSearchInput');
    if(!input) return;
    input.addEventListener('input', function(){
        renderAskConcierge(false);
        pauseDirectorySearch();
        searchDebounce = setTimeout(function(){
            searchQ = input.value.trim().toLowerCase();
            refreshVenueSearch();
        }, 250);
    });
    input.addEventListener('keydown', function(e){
        if(e.key==='Enter'){ e.preventDefault(); submitSearch(); }
        if(e.key==='Escape'){ pauseDirectorySearch(); input.value=''; searchQ=''; refreshVenueSearch(); }
    });
    function submitSearch(){ pauseDirectorySearch(); searchQ=input.value.trim().toLowerCase(); refreshVenueSearch(); }
    var button = document.getElementById('slSearchBtn');
    if(button) button.addEventListener('click', submitSearch);
}

// ═══════════════ CATEGORY CHIPS ═══════════════
function setupChips(){
    document.querySelectorAll('.sl-chip-btn[data-cat]').forEach(function(btn){
        btn.addEventListener('click', function(){
            setChip(btn.getAttribute('data-cat'));
        });
    });
}

function syncFilterChips(){
    document.querySelectorAll('.sl-chip-btn[data-cat]').forEach(function(button){
        button.classList.toggle('active', button.getAttribute('data-cat') === activeChip);
        button.setAttribute('aria-pressed',String(button.getAttribute('data-cat') === activeChip));
    });
    document.querySelectorAll('.sl-cuisine-chip[data-cuisine]').forEach(function(button){
        button.classList.toggle('active', button.getAttribute('data-cuisine') === activeCuisine);
        button.setAttribute('aria-pressed',String(button.getAttribute('data-cuisine') === activeCuisine));
    });
}
function setFilters(values){
    activeChip=window.SLDiscoveryFilters.type(values.type);activeCuisine=(values.cuisine||'').toLowerCase()||'all';
    filterState={vibe:values.vibe||'',neighborhood:values.neighborhood||'',price_level:values.price_level||'',features:values.features||''};
    searchQ=values.q||'';var input=document.getElementById('slSearchInput');if(input)input.value=searchQ;
    syncFilterChips();return refreshVenueSearch();
}
function syncActiveFilters(){
    var host=document.getElementById('slActiveDiscoveryFilters');if(!host)return;
    var filters=Object.assign({},filterState,{type:activeChip==='all'?'':activeChip,cuisine:activeCuisine==='all'?'':activeCuisine,q:searchMode==='ai'?'':searchQ});
    var labels={q:'Search',type:'Type',cuisine:'Cuisine',vibe:'Vibe',price_level:'Price',features:'Features',neighborhood:'Area'};
    var entries=Object.keys(filters).filter(function(k){return filters[k];});
    host.innerHTML=entries.map(function(key){return '<button type="button" data-remove-filter="'+key+'" aria-label="Remove '+slEsc(labels[key])+' filter">'+slEsc(labels[key])+': '+slEsc(key==='price_level'?'$'.repeat(Number(filters[key])):String(filters[key]).replace(/_/g,' '))+' <span aria-hidden="true">×</span></button>';}).join('')+(entries.length?'<button type="button" data-clear-discovery>Clear filters</button>':'<span>Choose a category, search an area, or ask Concierge.</span>');
    host.onclick=function(e){var b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-clear-discovery'))return setFilters({});var key=b.dataset.removeFilter;if(key==='type')activeChip='all';else if(key==='cuisine')activeCuisine='all';else if(key==='q'){searchQ='';document.getElementById('slSearchInput').value='';}else filterState[key]='';syncFilterChips();refreshVenueSearch();};
    var trigger=document.getElementById('slFilterBtn');if(trigger)trigger.setAttribute('aria-label','Filters'+(entries.length?' · '+entries.length+' applied':''));
}
function setChip(cat){
    activeChip = window.SLDiscoveryFilters.type(cat);
    syncFilterChips();
    refreshVenueSearch();
}
function setupCuisineChips(){
    document.querySelectorAll('.sl-cuisine-chip[data-cuisine]').forEach(function(button){
        button.addEventListener('click', function(){
            var cuisine = button.getAttribute('data-cuisine');
            activeCuisine = activeCuisine === cuisine ? 'all' : cuisine;
            syncFilterChips();
            refreshVenueSearch();
        });
    });
}

// ═══════════════ VIEW TOGGLE ═══════════════
function setupViewToggle(){
    document.querySelectorAll('.sl-view-btn[data-view]').forEach(function(btn){
        btn.addEventListener('click', function(){
            var view = btn.getAttribute('data-view');
            currentView = view;
            document.querySelectorAll('.sl-view-btn').forEach(function(b){ b.classList.toggle('active', b===btn);b.setAttribute('aria-pressed',String(b===btn)); });
            var listEl = document.getElementById('slListView');
            if(listEl) listEl.classList.toggle('active', view==='list');
            if(view==='map'){
                if(searchMode==='directory'&&!mapSource.complete&&!mapSource.capped&&!mapSource.error&&!mapSource.loading)loadMapVenues(true);
                setTimeout(syncMapViewport,0);
            }else if(mapSource.loading){stopMapSearch(false);sourceNotice();}
        });
    });
}

// ═══════════════ FILTER MODAL ═══════════════
function setupFilterModal(){
    window.SLDiscoveryFilters.mount({
        read: function(){ return Object.assign({},filterState,{type:activeChip,cuisine:activeCuisine === 'all' ? '' : activeCuisine}); },
        apply: function(values){
            activeChip=values.type; activeCuisine=values.cuisine.toLowerCase() || 'all';
            filterState={vibe:values.vibe,neighborhood:values.neighborhood,price_level:values.price_level,features:values.features||''};
            syncFilterChips(); refreshVenueSearch();
        }
    });
}

// ═══════════════ MAP CONTROLS ═══════════════
var nearby;
function setupMapControls(){
    var zoomIn  = document.getElementById('slZoomIn');
    var zoomOut = document.getElementById('slZoomOut');
    var fitBtn  = document.getElementById('slFitAll');

    if(zoomIn)  zoomIn.addEventListener('click', function(){ if(map) {mapViewInteracted=true;map.zoomIn();} });
    if(zoomOut) zoomOut.addEventListener('click', function(){ if(map) {mapViewInteracted=true;map.zoomOut();} });
    if(fitBtn) fitBtn.addEventListener('click',function(){mapViewInteracted=true;fitCurrentResults();});
    nearby = window.SLDiscoveryNearby.create(function(){ if (!venueLoadState.loading) { renderList(); renderPagination(); } });
}

// ═══════════════ APPLY ALL FILTERS ═══════════════
function validMapPoint(v){
    return v && ['number','string'].includes(typeof v.lat) && ['number','string'].includes(typeof v.lng) && String(v.lat).trim() !== '' && String(v.lng).trim() !== '' && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng)) && Math.abs(Number(v.lat))<=90 && Math.abs(Number(v.lng))<=180;
}
function mapResults(){return searchMode==='ai'||map&&(mapSource.loading||mapSource.complete||mapSource.error||mapSource.capped||mapVenues.length)?mapVenues:filtered;}
function displayPhoto(v){
    var url=v.thumbnail_url||v.cover_image_url||v.image_url||'';
    // Google-provided photos belong in their attributed, map-free gallery.
    if(!window.SLConnected.safeUrl(url,true)||/\/api\/photo(?:[/?]|$)|googleusercontent\.com|googleapis\.com|ggpht\.com|unsplash\.com|pexels\.com/i.test(url))return '/assets/img/placeholder-venue.svg';
    return url;
}
function hasPhotoGallery(v){return v&&typeof v.id==='string'&&v.google_photos&&v.google_photos.source==='google_maps'&&v.google_photos.status==='available';}
function bindPhotoFailure(img){
    if(!img||img._slExplorePhoto)return;img._slExplorePhoto=true;
    img.addEventListener('error',function(){if(!img.src.includes('placeholder-venue.svg'))img.src='/assets/img/placeholder-venue.svg';img.alt='Venue photo unavailable';var parent=img.closest('.sl-list-card-imgwrap');if(parent)parent.classList.add('sl-photo-unavailable');});
}
function fitCurrentResults(){
    if(!map || currentView !== 'map') return;
    var points=mapResults().filter(validMapPoint).map(function(v){return [Number(v.lat),Number(v.lng)];});
    if(points.length){
        map.invalidateSize();
        map.fitBounds(L.latLngBounds(points),{padding:[60,60],maxZoom:15,animate:!reducedMotion()});
        mapViewportEstablished=true;
    }
}
function syncMapViewport(){
    if(!map || currentView !== 'map') return;
    // List hides the canvas. Recalculate its visible size before establishing a camera target.
    map.invalidateSize();
    if(pendingMapSelection){
        var selected=lookupVenue(pendingMapSelection);
        pendingMapSelection=null;
        if(validMapPoint(selected)){
            map.panTo([Number(selected.lat),Number(selected.lng)],{animate:!reducedMotion(),duration:reducedMotion()?0:0.5});
            mapViewportEstablished=true;
            return;
        }
    }
    if(!areaSearch.bbox() && !mapViewInteracted && !mapViewportEstablished) fitCurrentResults();
}

function applyAll(){
    // The server has already applied every supported filter across the entire directory.
    filtered = allVenues.slice();
    if(venueLoadState.loading){showLoadingState();return;}
    try { renderMarkers(); }    catch(e){ console.error('[explore] renderMarkers failed:', e); }
    try { renderList(); renderPagination(); }       catch(e){ console.error('[explore] renderList failed:', e); }
    try { updateCrowdIndex(); } catch(e){ console.error('[explore] updateCrowdIndex failed:', e); }

    if(activeId && !lookupVenue(activeId)) dismissCard();
    syncMapViewport();
    updateListSelection(false);
    window.dispatchEvent(new Event('sl-venues-changed'));
}

// ═══════════════ RENDER LIST ═══════════════
function renderList(){
    var c = document.getElementById('slListCards');
    if(!c) return;
    c.innerHTML = '';
    renderAskConcierge(filtered.length === 0);

    var countEl = document.getElementById('slListCount');
    if(countEl) countEl.textContent = (venueLoadState.error ? searchMode==='ai'?'AI search unavailable':'Venue service unavailable' : searchMode==='ai'?filtered.length+' AI-ranked catalog matches':filtered.length + ' of ' + venueLoadState.total + ' matching venues'+(selectedMapVenue()?' · plus selected map venue':''));

    if(filtered.length === 0&&!selectedMapVenue()){
        c.innerHTML = '<div style="padding:40px 20px;text-align:center;color:rgba(255,255,255,0.4);">' +
            '<i class="fas fa-search" style="font-size:32px;margin-bottom:12px;display:block;color:#D4AF37;opacity:0.5;"></i>' +
            '<div style="font-size:16px;margin-bottom:8px;">'+(venueLoadState.error ? searchMode==='ai'?'AI search unavailable':'Venue data unavailable' : searchMode==='ai'&&aiState&&aiState.mode==='clarify'?'A little more detail will help':'No venues match your filters')+'</div>' +
            '<div style="font-size:13px;">'+slEsc(searchMode==='ai'&&aiState?aiState.message:'Try adjusting your search or clearing filters')+'</div>' +
            '</div>';
        return;
    }

    var visible=nearby&&searchMode!=='ai'?nearby.sort(filtered.slice()):filtered.slice(),mapSelected=selectedMapVenue();
    if(mapSelected)visible.unshift(mapSelected);
    visible.forEach(function(v){
        var distance = nearby ? nearby.distance(v) : '';
        var img=displayPhoto(v),photoMissing=img.includes('placeholder-');
        var rating = window.SLVenueProof ? window.SLVenueProof.ratingHTML(v) : '';
        var price = getPriceLabel(v.price_level);
        var hood = v.neighborhood || v.city || 'Location not provided';
        var vtype = v.type || 'Venue';
        var isTrending = v.trending || (v.buzz_score && v.buzz_score > 75);
        var isFeatured = v.featured || v.spotlight;
        var badgeText = isTrending ? '🔥 Trending' : (isFeatured ? '⭐ Featured' : '');
        var badgeCls  = isTrending ? 'hot' : 'featured';
        // Phase 6A: only use real going_count when present and > 0. No buzz_score derivation.
        var goingCount = (typeof v.going_count === 'number' && v.going_count > 0) ? v.going_count : null;
        // Phase 6B: never derive "Open status" without real hours_json. Show hours_display only when present.
        var hoursText = v.hours_display || '';

        var tags = [];
        if(v.tags && Array.isArray(v.tags)) tags = v.tags.slice(0,2);
        else if(v.badges && Array.isArray(v.badges)) tags = v.badges.slice(0,2);
        var tagsHtml = tags.map(function(t){ return '<span class="sl-list-tag lounge">'+slEsc(t)+'</span>'; }).join('');

        var saved = (window._slSavedVenues||{})[v.id];

        var card = document.createElement('div');
        card.className = 'sl-list-card';
        card.setAttribute('data-id', v.id);
        card.setAttribute('data-slug', v.slug||'');
        card.innerHTML =
            '<div class="sl-list-card-imgwrap'+(photoMissing?' sl-photo-unavailable':'')+'">' +
                '<img class="sl-list-card-img" src="'+slEsc(img)+'" alt="'+slEsc(photoMissing?'Venue photo unavailable':v.name)+'" loading="lazy">' +
                '<span class="sl-photo-unavailable-label">Photo unavailable</span>'+
                (badgeText ? '<div class="sl-list-card-badge '+badgeCls+'">'+badgeText+'</div>' : '') +
                '<button type="button" class="sl-list-card-save'+(saved?' saved':'')+'" data-sl-action="save" data-sl-venue-id="'+slEsc(v.id)+'" aria-pressed="'+String(!!saved)+'" aria-label="Save '+slEsc(v.name)+'" title="Save to Favorites">' +
                    '<i class="'+(saved?'fas':'far')+' fa-heart"></i>' +
                '</button>' +
                // Energy "here" badge intentionally removed from Explore — kept only on Nightlife
                '' +
            '</div>' +
            '<div class="sl-list-card-body">' +
                (mapSelected&&v.id===mapSelected.id?'<p class="sl-map-selected-label">Selected on map · outside this list page</p>':'')+
                '<div class="sl-list-card-top">' +
                    '<h3 class="sl-list-card-name"><a href="/venue?venue='+encodeURIComponent(v.id)+'">'+slEsc(v.name)+'</a></h3>' +
                    (rating?'<div class="sl-list-card-rating">'+rating+'</div>':'') +
                '</div>' +
                '<div class="sl-list-card-detail">'+slEsc(vtype)+(price?' · '+slEsc(price):'')+(hoursText?' · '+slEsc(hoursText):'')+'</div>' +
                (tagsHtml ? '<div class="sl-list-card-tags">'+tagsHtml+'</div>' : '') +
                '<div class="sl-list-card-bottom">' +
                    '<div class="sl-list-card-dist"><i class="fas fa-map-marker-alt"></i> '+slEsc(hood)+(distance?' · '+slEsc(distance):'')+'</div>' +
                    '<div class="sl-list-card-actions">' +
                        '<button type="button" class="sl-list-plan-btn" data-id="'+slEsc(v.id)+'"><i class="fas fa-calendar-plus" aria-hidden="true"></i> Plan with friends</button>' +
                        '<a class="sl-list-view-btn" href="/venue?venue='+encodeURIComponent(v.id)+'" data-id="'+slEsc(v.id)+'">View details</a>' +
                        (hasPhotoGallery(v)?'<a class="sl-list-add-btn" href="/venue-photos?venue='+encodeURIComponent(v.id)+'" aria-label="View photos of '+slEsc(v.name)+'">Photos</a>':'')+
                        '<button type="button" class="sl-list-add-btn" data-sl-action="add-to-list" data-sl-venue-id="'+slEsc(v.id)+'">Add to list</button>' +
                        (window.SLVenueProof?window.SLVenueProof.bookingHTML(v):'') +
                    '</div>' +
                '</div>' +
            '</div>';

        card.addEventListener('click',function(e){
            if(e.target.closest('a,[data-sl-action],[data-google-rating]'))return;
            if(e.target.closest('.sl-list-card-save')){ e.stopPropagation(); toggleSaveVenue(v.id, e.target.closest('.sl-list-card-save')); return; }
            if(e.target.closest('.sl-list-plan-btn')){ e.stopPropagation(); openPlanNight(v); return; }
            if(e.target.closest('.sl-list-view-btn')){ e.stopPropagation(); openDetail(v.id); return; }
            if(!map || !validMapPoint(v)){ openDetail(v.id); return; }
            selectVenue(v.id);
            if(currentView==='list'){
                currentView='map';
                var listEl = document.getElementById('slListView');
                if(listEl) listEl.classList.remove('active');
                document.querySelectorAll('.sl-view-btn').forEach(function(b){
                    b.classList.toggle('active', b.getAttribute('data-view')==='map');
                    b.setAttribute('aria-pressed',String(b.getAttribute('data-view')==='map'));
                });
                if(searchMode==='directory'&&!mapSource.complete&&!mapSource.capped&&!mapSource.loading)loadMapVenues(true);
                setTimeout(syncMapViewport,reducedMotion()?0:150);
            }
        });

        c.appendChild(card);
        bindPhotoFailure(card.querySelector('img'));
    });
}

// ═══════════════ ACCOUNT-BACKED SAVES ═══════════════
// SLVenueActions owns confirmed state. Browser-only legacy markers are not saves.

function toggleSaveVenue(vid, btn){ return window.SLVenueActions.save(vid,btn); }

function showToast(msg){
    var t = document.createElement('div');
    t.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:rgba(212,175,55,0.95);color:#0a0a0a;padding:12px 24px;border-radius:12px;font-size:14px;font-weight:700;z-index:9999;pointer-events:none;';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function(){ t.style.opacity='0'; t.style.transition='opacity 0.3s'; },2000);
    setTimeout(function(){ if(t.parentNode) t.remove(); },2500);
}

// ═══════════════ PLAN NIGHT ═══════════════
function openPlanNight(v){ window.location.href='/plan-with-friends?venue_id='+encodeURIComponent(v.id); }

// ═══════════════ CROWD INDEX ═══════════════
function updateCrowdIndex(){
    var el = document.getElementById('slCrowdCount');
    if(el) el.textContent = searchMode==='ai'?(venueLoadState.loading?'AI search in progress…':mapResults().filter(validMapPoint).length+' AI matches with coordinates'):(mapSource.loading?'Loading map venues… ':filtered.length+' of '+venueLoadState.total+' venues · ')+mapResults().filter(validMapPoint).length+' with coordinates';
}

// ═══════════════ GLOBAL CLICK EVENTS ═══════════════
document.addEventListener('click',function(e){
    if(e.target.closest('a[href]'))return;
    // View Details button (card popup)
    if(e.target.closest('#slCardViewBtn,#slCardDetailBtn') && activeId){ openDetail(activeId); }

    // Plan Night button (card popup) — supports both #slCardPlan and #slCardPlanBtn
    if((e.target.closest('#slCardPlan') || e.target.closest('#slCardPlanBtn')) && activeId){
        var pv = lookupVenue(activeId);
        if(pv) openPlanNight(pv);
    }

    // Save/Favorite button (card popup) — supports both #slCardSave and #slCardSaveBtn
    if((e.target.closest('#slCardSave') || e.target.closest('#slCardSaveBtn')) && activeId){
        var sBtn = e.target.closest('#slCardSave') || e.target.closest('#slCardSaveBtn');
        toggleSaveVenue(activeId, sBtn);
    }

    // Reserve button (card popup) — opens venue detail which has Resy/OpenTable links
    if(e.target.closest('#slCardReserve') && activeId){
        openDetail(activeId);
    }

    if(e.target.closest('.sl-detail-close')){
        var overlay = document.getElementById('slDetailOverlay');
        if(overlay) overlay.classList.remove('active');
    }
    var detailOverlay = document.getElementById('slDetailOverlay');
    if(detailOverlay && e.target === detailOverlay) detailOverlay.classList.remove('active');
});

// Dismiss card on map background click
document.addEventListener('click',function(e){
    var card = document.getElementById('slVenueWrap');
    if(!card || !card.classList.contains('visible')) return;
    if(card.contains(e.target)) return;
    if(e.target.closest('.sl-discovery-marker')) return;
    if(e.target.closest('.sl-map-toolbar')||e.target.closest('.sl-map-ctrls')||e.target.closest('.sl-crowd-index')) return;
    if(e.target.closest('.leaflet-container')){ dismissCard(); }
});

// Phase 5D-A H4: Venue card close button (X) — wire all close paths
(function wireVenueCardClose(){
    function closeCard(e){
        if(e){ e.preventDefault(); e.stopPropagation(); }
        dismissCard();
        // Also close detail overlay if open
        var ov = document.getElementById('slDetailOverlay');
        if(ov && ov.classList.contains('active')) ov.classList.remove('active');
        // Restore body scroll
        try { document.body.style.overflow = ''; document.documentElement.style.overflow = ''; } catch(_){}
    }
    function bindClose(){
        var btn = document.getElementById('slCardClose');
        if(btn && !btn._slBound){
            btn._slBound = true;
            btn.addEventListener('click', closeCard);
            btn.addEventListener('touchend', closeCard);
        }
        // Also bind any close button in detail overlay
        document.querySelectorAll('.sl-detail-close, [data-venue-close], .sl-venue-close').forEach(function(b){
            if(b._slBound) return;
            b._slBound = true;
            b.addEventListener('click', closeCard);
        });
    }
    // Re-bind on every selectVenue (markup may be re-rendered)
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindClose);
    else bindClose();
    // Watch for late DOM injection
    var mo = new MutationObserver(function(){ bindClose(); });
    try { mo.observe(document.body, {childList:true, subtree:true}); } catch(_){}

    // Escape key closes any visible venue card or detail overlay
    document.addEventListener('keydown', function(e){
        if(e.key === 'Escape' || e.keyCode === 27){
            var card = document.getElementById('slVenueWrap');
            var ov = document.getElementById('slDetailOverlay');
            if((card && card.classList.contains('visible')) || (ov && ov.classList.contains('active'))){
                closeCard(e);
            }
        }
    });
    // Expose for debugging / external triggers
    window.SLVenueCardClose = closeCard;
})();

// ═══════════════ BOOT ═══════════════
var resumeListOnRestore=false,resumeMapOnRestore=false;
window.addEventListener('pagehide',function(){pauseDirectorySearch();resumeListOnRestore=searchMode==='ai'||venueLoadState.loading;resumeMapOnRestore=mapSource.loading;venueLoadState.generation++;aiSerial++;stopMapSearch(false);});
window.addEventListener('pageshow',function(event){if(!event.persisted)return;if(resumeListOnRestore)refreshVenueSearch();else if(resumeMapOnRestore)loadMapVenues(true);resumeListOnRestore=false;resumeMapOnRestore=false;});
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init);
else init();

// Expose for right-side panel sync and debugging
window.__slExploreData = {
    getVenues:  function(){ var ids=new Set(allVenues.map(function(v){return v.id;}));return allVenues.concat(mapVenues.filter(function(v){return !ids.has(v.id);})); },
    getStatus: function(){return {total:venueLoadState.total,loading:venueLoadState.loading,error:venueLoadState.error,mode:searchMode,message:aiState&&aiState.message,selectedOutsidePage:!!selectedMapVenue()};},
    getFiltered:visibleListVenues,
    getSelectedMapVenue:selectedMapVenue,
    getMapVenues:function(){return mapResults().slice();},
    getMapStatus:function(){return {loading:mapSource.loading,error:mapSource.error,complete:mapSource.complete,capped:mapSource.capped,total:mapSource.total,offset:mapSource.offset};},
    getMarkers: function(){ return markers; },
    getActiveId:function(){ return activeId; },
    showVenue:  selectVenue,
    setFilters:setFilters,
    pauseDirectorySearch:pauseDirectorySearch,
    beginAISearch:beginAISearch,completeAISearch:completeAISearch,failAISearch:failAISearch,
    restoreDirectory:refreshVenueSearch,
    getSearchMode:function(){return searchMode;},
    getAIFilters:function(){var values=Object.assign({},filterState);if(activeChip!=='all')values.type=activeChip;if(activeCuisine!=='all')values.cuisine=activeCuisine;if(areaSearch.bbox())values.bbox=areaSearch.bbox().split(',').map(Number);Object.keys(values).forEach(function(k){if(values[k]==='')delete values[k];});if(values.price_level)values.price_level=Number(values.price_level);return values;},
    getFilters:function(){return Object.assign({},filterState,{type:activeChip,cuisine:activeCuisine,q:searchQ});},
    applyAll:   applyAll,
    setSearch:  function(q){ searchQ=String(q||'').trim().toLowerCase();var input=document.getElementById('slSearchInput');if(input)input.value=searchQ;return refreshVenueSearch(); }
};

})();
