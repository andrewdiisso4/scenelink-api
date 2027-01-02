/* Reviewed events + persisted first-party RSVP. No ticket, capacity or reservation claims.
   Layout v1: search + date/category chips, events grouped by day, compact cards, and a map with one pin per venue
   (desktop: list left, map right; phone: list with a full-screen map toggle). */
(function () {
  'use strict';
  const C=window.SLConnected,E=C.esc,enc=encodeURIComponent;
  const statuses={going:'Going',interested:'Interested',not_going:'Not going'};
  async function update(event,status,audience){
    if(!Object.prototype.hasOwnProperty.call(statuses,status)||!['private','public'].includes(audience))throw new Error('Choose a valid RSVP and audience.');
    return C.once('event-rsvp:'+event.id,async()=>{const d=await C.request('/events/'+enc(event.id)+'/rsvp',{method:'PUT',body:{status,audience,revision:event.my_rsvp_revision||0}});
      if(!d.rsvp||d.my_rsvp!==status||d.rsvp_is_reservation!==false)throw new Error('RSVP confirmation was incomplete. Refresh before retrying.');return d;});
  }
  async function remove(id){return C.once('event-rsvp:'+id,async()=>{const d=await C.request('/events/'+enc(id)+'/rsvp',{method:'DELETE'});if(d.my_rsvp!==null||d.rsvp_is_reservation!==false)throw new Error('Removal was not confirmed. Refresh before retrying.');return d;});}
  window.SLEventRSVP={update,remove};
  const host=document.getElementById('slConnectedEvents');if(!host)return;
  const eventHash=()=>{const m=/^#event=([0-9a-f-]{36})$/i.exec(window.location.hash||'');return m?m[1].toLowerCase():'';};
  const initialParams=new URLSearchParams(window.location.search);
  const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
  const WHENS=['weekend','week'];
  const CATS=[['music','Music'],['sports','Sports'],['theater','Theater & dance'],['comedy','Comedy'],['other','More']];
  let single=eventHash(),events=[],generation=0,hasMore=false,
    query=(initialParams.get('q')||'').trim().slice(0,160),
    date=DATE_RE.test(initialParams.get('date')||'')?initialParams.get('date'):'',
    when=WHENS.includes(initialParams.get('when'))?initialParams.get('when'):'',
    cat=CATS.some(c=>c[0]===initialParams.get('category'))?initialParams.get('category'):'',
    busy=new Set(),mineSerial=0,mineVisible=false,selected='',loadingMore=false;
  function status(text){const el=document.getElementById('slEventStatus');if(el)el.textContent=text;}
  const chosen={};
  const clock=t=>{const m=/^(\d{2}):(\d{2})/.exec(t||'');if(!m)return '';const h=+m[1];return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM');};
  const asDate=d=>{const m=DATE_RE.exec(d||'');return m?new Date(+d.slice(0,4),+d.slice(5,7)-1,+d.slice(8,10),12):null;};
  const day=d=>{const x=asDate(d);return x?x.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'}):(d||'');};
  const ymd=x=>x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0');
  function todayET(){try{return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}catch(e){return ymd(new Date());}}
  function plusDays(d,n){const x=asDate(d)||new Date();x.setDate(x.getDate()+n);return ymd(x);}
  function weekend(){const t=todayET(),x=asDate(t),dow=x.getDay();const fri=dow===0?plusDays(t,-2):dow===6?plusDays(t,-1):plusDays(t,5-dow);return [dow===0||dow===6?t:fri,plusDays(fri,2)];}
  function catOf(e){const c=String(e.category||'').toLowerCase(),k=String(e.event_class||'').toLowerCase();if(/(^|\|)comedy(\||$)/.test(k))return 'comedy';if(c==='music'||c==='sports'||c==='other')return c;if(c==='arts')return 'theater';return 'other';}
  const catLabel=k=>(CATS.find(c=>c[0]===k)||[k,''])[1];
  // A grouped card is one listing sold at several times; each slot keeps its own id, RSVP and ticket link.
  function slotRow(group,slotId){const slot=(group.slots||[]).find(x=>x.id===slotId);if(!slot)return group;return Object.assign({},group,slot,{url:slot.url||(slot.id?'/events/'+enc(slot.id):group.url),source_url:slot.event_url||group.source_url,event_url:slot.event_url||group.event_url});}
  function rowFor(id){for(const g of events){if(g.id===id&&!(g.grouped))return g;if((g.slots||[]).some(x=>x.id===id))return slotRow(g,id);}return null;}
  function publicOptIn(){const el=document.getElementById('slRsvpPublic');return !!(el&&el.checked);}

  // ---------- coordinates: reviewed venue lookup first, then API coordinates inside Boston ----------
  let coordsTable=null,coordsPromise=null;
  const BBOX=[42.227,-71.191,42.40,-70.986];
  const normName=s=>String(s||'').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
  const inBoston=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&a>=BBOX[0]&&a<=BBOX[2]&&b>=BBOX[1]&&b<=BBOX[3];
  function loadCoords(){if(coordsPromise)return coordsPromise;if(typeof fetch!=='function')return Promise.resolve(null);
    coordsPromise=fetch('/data/event-venue-coords.json',{headers:{Accept:'application/json'}}).then(r=>r.ok?r.json():null).then(d=>{coordsTable=d&&d.venues?d.venues:{};return coordsTable;}).catch(()=>{coordsTable={};return coordsTable;});return coordsPromise;}
  function pointFor(e){
    if(e.location_source!=='venue'&&coordsTable){const hit=coordsTable[normName(e.venue_name)];if(hit&&inBoston(hit.lat,hit.lng))return [hit.lat,hit.lng];}
    const lat=Number(e.lat),lng=Number(e.lng);if(e.lat!=null&&e.lng!=null&&inBoston(lat,lng))return [lat,lng];
    return null;
  }

  // ---------- filtering + grouping ----------
  function visible(){
    let rows=events.slice();
    if(when==='weekend'){const [a,b]=weekend();rows=rows.filter(e=>e.date&&e.date>=a&&e.date<=b);}
    if(when==='week'){const t=todayET();rows=rows.filter(e=>e.date&&e.date>=t&&e.date<=plusDays(t,6));}
    if(cat)rows=rows.filter(e=>catOf(e)===cat);
    return rows;
  }
  // Legacy links (/events?event=<id>, /events#event=<id>) open the dedicated event page.
  (function(){try{const u=new URL(window.location.href);const id=u.searchParams.get('event')||((/^#event=([0-9a-f-]{36})$/i.exec(u.hash||'')||[])[1]);if(id&&/^[0-9a-f-]{36}$/i.test(id)&&!window.__SL_EVENTS_NO_REDIRECT__){window.location.replace('/events/'+id.toLowerCase());}}catch(_){}})();
  const TILE_ICONS={
    music:'<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    sports:'<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5.5a2.5 2.5 0 0 0 2.6 3.6M16 6h2.5a2.5 2.5 0 0 1-2.6 3.6M12 13v4M9 20h6M10 17h4v3h-4z"/>',
    arts:'<path d="M4 5h8v6a4 4 0 0 1-8 0zM12 9h8v6a4 4 0 0 1-8 0"/>',
    comedy:'<circle cx="12" cy="12" r="8.5"/><path d="M8 14.5c1 1.4 2.4 2 4 2s3-.6 4-2M9 10h.01M15 10h.01"/>',
    food:'<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M17 3c-1.7 1-2.5 3-2.5 6v3H17v9"/>',
    event:'<path d="M4 9a2 2 0 0 0 0 4v4h16v-4a2 2 0 0 0 0-4V5H4z"/><path d="M14 5v12" stroke-dasharray="2 2"/>'
  };
  function mediaHtml(ev,group,d){
    const photo=(ev.hero_photo&&ev.hero_photo.url)||(ev.provider_photo&&ev.provider_photo.url)||(ev.venue_photo&&ev.venue_photo.url);
    const ph=photo&&C.safeUrl(photo,true);
    const street=!!((ev.hero_photo&&ev.hero_photo.street_view)||(ev.venue_photo&&ev.venue_photo.street_view));
    const kind=TILE_ICONS[ev.tile_kind]?ev.tile_kind:'event';
    const date=d?'<span class="sle-media-date"><span>'+E(d.toLocaleDateString('en-US',{month:'short'}))+'</span><b>'+d.getDate()+'</b></span>':'';
    const href='/events/'+enc(ev.id||group.id);
    return '<a class="sle-media'+(ph?' has-photo':'')+'" href="'+E(href)+'" tabindex="-1" aria-hidden="true">'+(ph?'<img src="'+E(ph)+'" alt="" width="96" height="96" loading="lazy" decoding="async"'+(street?' class="is-street"':'')+' onerror="this.remove()">':'')+'<span class="sle-tile sle-tile--'+E(kind)+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+TILE_ICONS[kind]+'</svg></span>'+date+'</a>';
  }
  function dayLabel(d){if(!d)return 'Date to be announced';const t=todayET();if(d===t)return 'Today';if(d===plusDays(t,1))return 'Tomorrow';return day(d);}

  function cardHtml(group){
    const grouped=!!(group.grouped&&Array.isArray(group.slots)&&group.slots.length>1);
    const pick=grouped?(chosen[group.id]&&group.slots.some(x=>x.id===chosen[group.id])?chosen[group.id]:group.slots[0].id):group.id;
    const ev=grouped?slotRow(group,pick):group;
    const source=C.safeUrl(ev.event_url||ev.source_url);
    const isTm=String(ev.source||'')==='ticketmaster';
    const d=asDate(group.date);
    const count=ev.attending_count_source==='public_scenelink_rsvps'&&Number.isInteger(Number(ev.attending_count))?Number(ev.attending_count):0;
    const venue=[group.venue_name,group.venue_neighborhood].filter(Boolean).join(' · ');
    const time=grouped?'':clock(ev.start_time);
    const k=catOf(group);
    const located=!!pointFor(group);
    const times=grouped?'<label class="sle-times"><span class="sl-sr-only">See times</span><select id="slSlot-'+E(group.id)+'" data-slot-select="'+E(group.id)+'" aria-label="Choose a time for '+E(group.title)+'">'+group.slots.map(x=>'<option value="'+E(x.id)+'"'+(x.id===pick?' selected':'')+'>'+E(clock(x.start_time)||'Time not listed')+(x.my_rsvp?' · '+E(statuses[x.my_rsvp]||''):'')+'</option>').join('')+'</select><span class="sle-times-n">'+group.slots.length+' times</span></label>':'';
    const ticket=source?'<a class="sle-primary" href="'+E(source)+'" target="_blank" rel="noopener noreferrer"'+(grouped?' data-slot-ticket':'')+' aria-label="'+E((isTm?'Tickets':'Event page')+(grouped&&clock(ev.start_time)?' for '+clock(ev.start_time):'')+' (opens the provider site in a new tab)')+'">'+(isTm?'Tickets':'Event page')+' <span aria-hidden="true">↗</span></a>':'';
    const rsvp='<div class="sle-rsvp" role="group" aria-label="Your SceneLink RSVP. This saves attendance intent and does not buy a ticket.">'+Object.keys(statuses).map(s=>'<button type="button" data-rsvp="'+s+'" aria-pressed="'+(ev.my_rsvp===s)+'">'+statuses[s]+'</button>').join('')+(ev.my_rsvp?'<button type="button" data-remove-rsvp class="sle-remove" aria-label="Remove RSVP">Remove</button>':'')+'</div>';
    const extra=single?(
      (ev.description?'<p class="sle-desc">'+E(ev.description)+'</p>':'')+
      (ev.price?'<p class="sle-fact"><span>Price</span> '+E(ev.price)+'</p>':'')+
      (source?'<p class="sle-fact"><span>Source</span> '+(isTm?'Ticketmaster listing':'Event listing')+(ev.source_reviewed_at?', reviewed '+E(day(String(ev.source_reviewed_at).slice(0,10))):'')+'</p>':'')+
      (ev.venue_id?'<p class="sle-fact"><button type="button" class="sle-link" data-event-venue="'+E(ev.venue_id)+'">Venue details</button></p>':'')):'';
    return '<article class="sle-card'+(selected===group.id?' is-selected':'')+(single?' sle-card--single':'')+'" data-event="'+E(ev.id)+'" data-card="'+E(group.id)+'"'+(located?' data-located':'')+'>'+
      (single?(d?'<div class="sle-date" aria-hidden="true"><span>'+E(d.toLocaleDateString('en-US',{month:'short'}))+'</span><b>'+d.getDate()+'</b><span>'+E(d.toLocaleDateString('en-US',{weekday:'short'}))+'</span></div>':'<div class="sle-date sle-date--tba" aria-hidden="true"><span>Date</span><b>?</b><span>TBA</span></div>'):mediaHtml(ev,group,d))+
      '<div class="sle-body">'+
        '<p class="sle-when">'+E([d?day(group.date):'',time].filter(Boolean).join(' · '))+'</p>'+
        (single?'<h1 class="sle-title">'+E(group.title)+'</h1>':'<h3 class="sle-title"><a href="/events/'+enc(ev.id)+'">'+E(group.title)+'</a></h3>')+
        (venue?'<p class="sle-venue"><i class="fas fa-location-dot" aria-hidden="true"></i> '+E(venue)+'</p>':'')+
        '<div class="sle-tags"><span class="sle-tag sle-tag--'+E(k)+'">'+E(catLabel(k))+'</span>'+(ev.price?'<span class="sle-tag sle-tag--soft">'+E(ev.price)+'</span>':'')+(count>0?'<span class="sle-tag sle-tag--soft">'+count+' going on SceneLink</span>':'')+(ev.my_rsvp?'<span class="sle-tag sle-tag--mine">Your RSVP: '+E(statuses[ev.my_rsvp]||ev.my_rsvp)+(ev.my_rsvp_audience==='public'?' · public':'')+'</span>':'')+'</div>'+
        extra+
        '<div class="sle-actions">'+times+ticket+rsvp+'<button type="button" class="sle-share-btn" data-share-event="'+E(ev.id)+'" data-share-title="'+E(group.title)+'" aria-label="Share '+E(group.title)+'"><span aria-hidden="true">↗</span> Share</button>'+(ev.venue_id?'<a class="sle-more" data-sl-action="plan" data-sl-venue-id="'+E(ev.venue_id)+'" data-sl-event-id="'+E(ev.id)+'" href="/plan-with-friends?venue_id='+enc(ev.venue_id)+'&event_id='+enc(ev.id)+'">Plan with friends</a>':'')+(single?'':'<a class="sle-more" href="/events/'+enc(ev.id)+'" aria-label="Details for '+E(group.title)+'">Details</a>')+'</div>'+
      '</div></article>';
  }
  function noteHtml(){
    return '<aside class="sle-note" id="slRsvpNote" aria-labelledby="slRsvpNoteTitle"><h2 id="slRsvpNoteTitle">About SceneLink RSVPs</h2>'+
      '<p><strong>RSVP is not a booking.</strong> No attendance, admission, table, price or availability is guaranteed by a SceneLink RSVP. It does not reserve admission, book a table or buy a ticket.</p>'+
      '<p>In-site tickets and reservations are unavailable. No booking request or payment has been submitted. Tickets are sold on the provider’s site.</p>'+
      '<label class="sle-optin"><input type="checkbox" id="slRsvpPublic" data-rsvp-public> <span>Include my going RSVPs in the public SceneLink count</span></label>'+
      '<p class="sle-muted">Private by default. A private profile is never included in the public count. Counts show public SceneLink RSVPs marked going, not venue attendance or capacity.</p>'+
      '<p class="sle-muted">Source-reviewed listings only. We do not substitute demo events. Map pins use each venue’s reviewed street-address location (© OpenStreetMap contributors).</p></aside>';
  }
  function chipsHtml(){
    const t=todayET(),tm=plusDays(t,1);
    const nyeYear=t.slice(5)<='12-31'&&t.slice(0,4);const nye=(t<=nyeYear+'-12-31'?nyeYear:String(+nyeYear+1))+'-12-31';
    const dateChip=(label,on,attrs)=>'<button type="button" class="sle-chip" aria-pressed="'+on+'" '+attrs+'>'+label+'</button>';
    const counts={};events.forEach(e=>{const k=catOf(e);counts[k]=(counts[k]||0)+1;});
    return '<div class="sle-chips" role="group" aria-label="Dates">'+
      dateChip('All dates',!date&&!when,'data-when=""')+dateChip('Tonight',date===t,'data-date="'+t+'"')+dateChip('Tomorrow',date===tm,'data-date="'+tm+'"')+dateChip('This week',when==='week','data-when="week"')+dateChip('This weekend',when==='weekend','data-when="weekend"')+(nye>=t?dateChip('New Year’s Eve',date===nye,'data-date="'+nye+'"'):'')+
      '<label class="sle-chip sle-chip--date'+(date&&date!==t&&date!==tm?' is-on':'')+'"><i class="fas fa-calendar" aria-hidden="true"></i><span class="sl-sr-only">Pick a date</span><input type="date" id="slEventDate" aria-label="Pick a date" value="'+E(date)+'" min="'+t+'"></label></div>'+
      '<div class="sle-chips" role="group" aria-label="Categories">'+'<button type="button" class="sle-chip" aria-pressed="'+(!cat)+'" data-cat="">All</button>'+
      CATS.filter(c=>counts[c[0]]||cat===c[0]).map(c=>'<button type="button" class="sle-chip" aria-pressed="'+(cat===c[0])+'" data-cat="'+c[0]+'">'+E(c[1])+(counts[c[0]]?' <span class="sle-n">'+counts[c[0]]+'</span>':'')+'</button>').join('')+'</div>';
  }
  function renderChips(){const el=document.getElementById('slEventChips');if(!el)return;const focus=document.activeElement&&el.contains(document.activeElement)?(document.activeElement.dataset.cat!=null?'[data-cat="'+document.activeElement.dataset.cat+'"]':document.activeElement.dataset.date?'[data-date="'+document.activeElement.dataset.date+'"]':document.activeElement.dataset.when!=null?'[data-when="'+document.activeElement.dataset.when+'"]':document.activeElement.id?'#'+document.activeElement.id:''):'';el.innerHTML=chipsHtml();if(focus){const f=el.querySelector(focus);if(f)f.focus();}}
  // The list shows PAGE cards at a time; the map and counts still use every loaded event.
  const PAGE=30;let shown=PAGE;
  function render(){
    const grid=document.getElementById('eventsGrid');
    host.classList.toggle('sle--single',!!single);
    if(single){grid.innerHTML=(events.length?events.map(cardHtml).join(''):'<div class="sle-empty"><h2>Event unavailable</h2><p>This listing is past, unpublished or awaiting source review.</p></div>')+'<p class="sle-back"><a href="/events" data-all-events>← All Boston events</a></p>';document.getElementById('slMoreEvents').hidden=true;renderChips();drawMap();return;}
    const all=visible(),rows=all.slice(0,shown);
    if(!rows.length){grid.innerHTML=events.length?'<div class="sle-empty"><h2>Nothing on this list</h2><p>No reviewed events match these filters. Try another date or category.</p><button type="button" class="sle-chip" data-clear-filters>Clear filters</button></div>':'<div class="sle-empty"><h2>No upcoming events listed</h2><p>There are no source-reviewed listings for these filters. SceneLink does not fill the page with demo events.</p><a href="/explore">Browse the venue directory</a></div>';}
    else{let html='',last=null;rows.forEach(g=>{const d=g.date||'';if(d!==last){if(last!==null)html+='</div></section>';html+='<section class="sle-day" aria-label="'+E(dayLabel(d))+'"><h2 class="sle-day-h"><span>'+E(dayLabel(d))+'</span>'+(d&&dayLabel(d)!==day(d)?'<small>'+E(day(d))+'</small>':'')+'</h2><div class="sle-day-list">';last=d;}html+=cardHtml(g);});html+='</div></section>';grid.innerHTML=html;}
    const more=document.getElementById('slMoreEvents');more.hidden=!(all.length>shown||(hasMore&&!loadingMore));more.disabled=false;more.textContent=all.length>shown?'Show more events ('+(all.length-shown)+' more)':'Load more events';
    const count=document.getElementById('slEventCount');if(count)count.textContent=rows.length?rows.length+(rows.length===1?' event':' events')+(hasMore?'+':''):'';
    renderChips();drawMap();
  }
  async function load(append){const seq=++generation;if(!append)shown=PAGE;status('Loading reviewed events…');if(!append){events=[];document.getElementById('eventsGrid').innerHTML=skeleton();}try{if(single){let rows=[];try{const one=await C.request('/events/'+enc(single)+'?with_slots=1');if(seq!==generation)return;if(one&&one.event&&one.event.source_review_status==='reviewed'&&one.event.rsvp_is_reservation===false){rows=[one.event];if(one.event.grouped)chosen[one.event.id]=single;}}catch(err){if(seq!==generation)return;if(err.status!==404)throw err;}events=rows;hasMore=false;await coordsReady();render();status('');if(rows[0]){document.title=rows[0].title+' · SceneLink Events';selected=rows[0].id;focusSelected(true);}return;}
      const page=async off=>{const params=new URLSearchParams({limit:24,offset:off,group:'slots'});if(query)params.set('q',query);if(date)params.set('date',date);const d=await C.request('/events?'+params);if(!Array.isArray(d.events))throw new Error('Invalid events response.');return d;};
      let d=await page(append?events.length:0);if(seq!==generation)return;
      let rows=d.events.filter(e=>e.source_review_status==='reviewed'&&e.rsvp_is_reservation===false),hidden=rows.length!==d.events.length;
      events=append?events.concat(rows.filter(e=>!events.some(old=>old.id===e.id))):rows;hasMore=!!d.has_more;await coordsReady();if(seq!==generation)return;
      // Fill the rest of the list (and the map) without a click, up to a sane bound.
      loadingMore=hasMore&&events.length<240;render();
      while(hasMore&&events.length<240){d=await page(events.length);if(seq!==generation)return;rows=d.events.filter(e=>e.source_review_status==='reviewed'&&e.rsvp_is_reservation===false);hidden=hidden||rows.length!==d.events.length;const fresh=rows.filter(e=>!events.some(old=>old.id===e.id));events=events.concat(fresh);hasMore=!!d.has_more&&fresh.length>0;}
      loadingMore=false;render();status(hidden?'Some listings are awaiting source review and are not displayed.':'');
    }catch(e){if(seq!==generation)return;loadingMore=false;status(e.message);document.getElementById('eventsGrid').innerHTML='<div class="sle-empty"><h2>Events unavailable</h2><p>No replacement or demo events are shown.</p><button type="button" class="sle-chip" data-retry-events>Retry</button></div>';}}
  function coordsReady(){return coordsTable?Promise.resolve():Promise.race([loadCoords(),new Promise(r=>setTimeout(r,1500))]);}
  function skeleton(){return '<div class="sle-skel" aria-hidden="true">'+'<span></span>'.repeat(6)+'</div>';}
  async function mine(openLogin=true){
    mineVisible=true;const seq=++mineSerial,session=C.token(),panel=document.getElementById('slMyRSVPs');
    if(!session){panel.innerHTML='<section class="sle-mine"><h2>Your saved RSVPs</h2><p>Sign in to view your saved RSVPs.</p></section>';if(openLogin&&window.SLAuthUI)window.SLAuthUI.open('login');return;}
    panel.innerHTML='<section class="sle-mine" role="status">Loading your saved RSVPs…</section>';
    try{
      const d=await C.request('/events/rsvps/mine?limit=100');if(seq!==mineSerial||session!==C.token())return;
      if(!Array.isArray(d.rsvps))throw new Error('Saved RSVPs could not be loaded. Please retry.');
      panel.innerHTML='<section class="sle-mine"><h2>Your saved RSVPs</h2><p class="sle-muted">Saved intent only. These are not tickets, reservations or verified attendance.</p>'+
        (d.rsvps.length?d.rsvps.map(r=>'<article class="sle-mine-item"><div><strong>'+E(r.title||'Event no longer available')+'</strong><p>'+E(statuses[r.status]||r.status)+' · '+E(r.audience)+' · not a booking</p></div><button type="button" data-remove-own="'+E(r.event_id)+'" class="sle-chip">Remove RSVP</button></article>').join(''):'<p>No saved RSVPs.</p>')+
        (d.has_more?'<p>Showing the first 100 RSVPs.</p>':'')+'</section>';
    }catch(e){if(seq!==mineSerial||session!==C.token())return;panel.innerHTML='<section class="sle-mine"><h2>Saved RSVPs unavailable</h2><p>'+E(e.message)+'</p><button type="button" data-show-rsvps class="sle-chip">Retry saved RSVPs</button></section>';}
  }

  // ---------- page skeleton ----------
  host.classList.add('sle');
  // Keep the pre-rendered title (events.html) so the largest text paint is not replaced after load.
  const preTitle=host.querySelector('.sle-top > .sle-titlebar');
  host.innerHTML='<div class="sle-top"><div class="sle-titlebar"><div><h1 class="sle-h1">Boston events</h1><p class="sle-sub">Concerts, games, shows and nights out from source-reviewed listings. Tap Going or Interested to save a SceneLink RSVP. <a href="#slRsvpNote">An RSVP is not a ticket.</a></p></div><button type="button" class="sle-mine-btn" data-show-rsvps><i class="fas fa-bookmark" aria-hidden="true"></i> My RSVPs</button></div>'+
    '<form id="slEventFilters" class="sle-search" role="search"><i class="fas fa-search" aria-hidden="true"></i><label for="slEventQuery" class="sl-sr-only">Search events</label><input type="search" id="slEventQuery" maxlength="160" placeholder="Search events, artists, teams or venues" autocomplete="off"><button type="submit">Search</button></form>'+
    '<div id="slEventChips" class="sle-chipbar"></div></div>'+
    '<div class="sle-layout"><div class="sle-listcol"><div class="sle-listhead"><p id="slEventStatus" role="status"></p><span id="slEventCount" class="sle-count"></span><button type="button" class="sle-maptoggle" id="slEventsMapToggle" aria-controls="slEventsMapCol" aria-expanded="false"><i class="fas fa-map" aria-hidden="true"></i> Map</button></div><div id="slMyRSVPs"></div><div id="eventsGrid" class="sle-list"></div><button type="button" id="slMoreEvents" class="sle-chip sle-moreall" hidden>Load more events</button>'+noteHtml()+'</div>'+
    '<div class="sle-mapcol" id="slEventsMapCol"><div class="sle-map" id="slEventsMap" role="region" aria-label="Map of event venues"></div><div class="sle-mapcard" id="slEventsMapCard" hidden></div><p class="sle-map-note" id="slEventsMapNote"></p></div></div>';
  if(preTitle){const fresh=host.querySelector('.sle-titlebar');const btn=preTitle.querySelector('.sle-mine-btn');if(btn){btn.disabled=false;btn.setAttribute('data-show-rsvps','');}if(fresh)fresh.replaceWith(preTitle);}
  document.getElementById('slEventQuery').value=query;
  try{document.getElementById('slRsvpPublic').checked=localStorage.getItem('sl_rsvp_public_count')==='1';}catch(e){}
  renderChips();
  function syncFilters(){const next=new URLSearchParams();if(query)next.set('q',query);if(date)next.set('date',date);if(when)next.set('when',when);if(cat)next.set('category',cat);const qs=next.toString();history.replaceState(history.state,'',window.location.pathname+(qs?'?'+qs:'')+window.location.hash);}
  function leaveSingle(){if(single){single='';if(/^#event=/.test(window.location.hash))history.replaceState(history.state,'',window.location.pathname+window.location.search);}}
  host.addEventListener('submit',e=>{if(e.target.id!=='slEventFilters')return;e.preventDefault();query=document.getElementById('slEventQuery').value.trim().slice(0,160);leaveSingle();syncFilters();load();});
  window.addEventListener('popstate',()=>{const params=new URLSearchParams(window.location.search);query=(params.get('q')||'').trim().slice(0,160);date=DATE_RE.test(params.get('date')||'')?params.get('date'):'';when=WHENS.includes(params.get('when'))?params.get('when'):'';cat=CATS.some(c=>c[0]===params.get('category'))?params.get('category'):'';const qEl=document.getElementById('slEventQuery');if(qEl)qEl.value=query;if(single){single='';}load();});
  host.addEventListener('change',e=>{
    if(e.target.id==='slRsvpPublic'){try{localStorage.setItem('sl_rsvp_public_count',e.target.checked?'1':'0');}catch(x){}return;}
    if(e.target.id==='slEventDate'){const v=e.target.value;date=DATE_RE.test(v)?v:'';when='';leaveSingle();syncFilters();load();return;}
    const sel=e.target.closest('[data-slot-select]');if(!sel)return;chosen[sel.dataset.slotSelect]=sel.value;const focusId=sel.id;render();const again=document.getElementById(focusId);if(again)again.focus();});
  host.addEventListener('click',async e=>{
    const chip=e.target.closest('button.sle-chip[data-cat],button.sle-chip[data-date],button.sle-chip[data-when],[data-clear-filters]');
    if(chip){if(chip.hasAttribute('data-clear-filters')){cat='';when='';const reload=!!date;date='';syncFilters();if(reload)load();else render();return;}
      if(chip.dataset.cat!=null){cat=chip.dataset.cat;shown=PAGE;syncFilters();render();return;}
      if(chip.dataset.date){const next=date===chip.dataset.date?'':chip.dataset.date;date=next;when='';leaveSingle();syncFilters();load();return;}
      if(chip.dataset.when!=null){const reload=!!date;when=chip.dataset.when;date='';leaveSingle();syncFilters();if(reload||single)load();else render();return;}}
    const cardEl0=e.target.closest('.sle-card');
    if(cardEl0&&!e.target.closest('a,button,select,label,input')){select(cardEl0.dataset.card,true);return;}
    const b=e.target.closest('button');if(!b)return;
    if(b.id==='slEventsMapToggle'){toggleMap();return;}
    if(b.matches('[data-show-rsvps]')){await mine();const p=document.getElementById('slMyRSVPs');if(p&&p.scrollIntoView)p.scrollIntoView({block:'nearest'});return;}if(b.id==='slMoreEvents'){if(visible().length>shown){shown+=PAGE;render();return;}b.disabled=true;await load(true);return;}if(b.matches('[data-retry-events]')){await load();return;}if(b.dataset.eventVenue){window.SLVenueDetail.open(b.dataset.eventVenue);return;}
    if(b.dataset.shareEvent){const evUrl=location.origin+'/events/'+enc(b.dataset.shareEvent);const evTitle=b.dataset.shareTitle||'Boston event';if(window.SLShare){window.SLShare({title:evTitle+' · SceneLink',text:evTitle+' on SceneLink',url:evUrl});}else if(navigator.clipboard){navigator.clipboard.writeText(evUrl).catch(()=>{});}return;}
    if(b.matches('[data-map-close]')){toggleMap(false);return;}
    if(!b.matches('[data-rsvp],[data-remove-rsvp],[data-remove-own]'))return;
    if(!C.token()){status('Sign in to save an RSVP.');if(window.SLAuthUI)window.SLAuthUI.open('login');return;}
    const cardEl=b.closest('[data-event]'),id=b.dataset.removeOwn||(cardEl&&cardEl.dataset.event),ev=rowFor(id);
    if(!id||busy.has(id))return;busy.add(id);const session=C.token(),buttons=Array.from((cardEl||b.parentElement).querySelectorAll('button'));buttons.forEach(x=>x.disabled=true);
    try{if(b.hasAttribute('data-rsvp'))await update(ev,b.dataset.rsvp,publicOptIn()?'public':'private');else await remove(id);if(session!==C.token())return;await load();if(session!==C.token())return;status(b.hasAttribute('data-rsvp')?'Your SceneLink RSVP was saved. No ticket or reservation was booked.':'Your SceneLink RSVP was removed. This does not cancel external tickets or reservations.');if(mineVisible)await mine(false);}
    catch(err){if(session!==C.token())return;if(err.status===409)await load();status(err.code==='EMAIL_VERIFICATION_REQUIRED'?'':err.message);}finally{busy.delete(id);buttons.forEach(x=>{if(x.isConnected)x.disabled=false;});}
  });
  host.addEventListener('mouseover',e=>{const c=e.target.closest&&e.target.closest('.sle-card');if(c)hoverPin(c.dataset.card);});

  // ---------- map ----------
  let map=null,L=null,layer=null,markers={},mapFailed=false,mapOpen=false;
  const phone=window.matchMedia?window.matchMedia('(max-width: 1023px)'):{matches:false};
  function initMap(){
    if(map||mapFailed)return Promise.resolve(map);
    const el=document.getElementById('slEventsMap');if(!el||!window.SLLeaflet||!window.SLLeaflet.load)return Promise.resolve(null);
    return window.SLLeaflet.load().then(Lx=>{L=Lx;const Core=window.SLMapCore;
      map=L.map(el,{zoomControl:true,attributionControl:true,scrollWheelZoom:true,zoomSnap:0.5,tap:false});
      if(Core&&Core.decorate)Core.decorate(L,map,{label:'Map of event venues',locate:false});else L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap contributors',maxZoom:19}).addTo(map);
      map.setView([42.3555,-71.075],13);layer=L.layerGroup().addTo(map);drawMap(true);return map;
    }).catch(()=>{mapFailed=true;const n=document.getElementById('slEventsMapNote');if(n)n.textContent='The map couldn’t load. Every event is still in the list.';return null;});
  }
  function venueKey(e){const p=pointFor(e);return p?p[0].toFixed(5)+','+p[1].toFixed(5):'';}
  function pinIcon(n,on){const Core=window.SLMapCore;if(Core&&Core.pin)return Core.pin(L,{category:'event',selected:on,badge:n>1?String(n):''});return L.divIcon({className:'sle-pin'+(on?' on':''),html:'<span>'+(n>1?n:'')+'</span>',iconSize:[28,28]});}
  function drawMap(fit){
    if(!map||!layer)return;
    const rows=single?events:visible();const groups={};
    rows.forEach(e=>{const k=venueKey(e);if(!k)return;(groups[k]=groups[k]||{p:pointFor(e),venue:e.venue_name,hood:e.venue_neighborhood,items:[]}).items.push(e);});
    layer.clearLayers();markers={};const pts=[];
    Object.keys(groups).forEach(k=>{const g=groups[k];const on=g.items.some(x=>x.id===selected);
      const m=L.marker(g.p,{icon:pinIcon(g.items.length,on),title:g.venue||'Event venue',alt:g.venue||'Event venue',keyboard:true,riseOnHover:true,zIndexOffset:on?1000:0}).addTo(layer);
      m.on('click',()=>{select(g.items.some(x=>x.id===selected)?selected:g.items[0].id,false,true);});
      g.items.forEach(x=>{markers[x.id]={m,k,n:g.items.length};});pts.push(g.p);});
    const missing=rows.filter(e=>!pointFor(e)).length;
    const note=document.getElementById('slEventsMapNote');if(note&&!mapFailed)note.textContent=missing?missing+(missing===1?' event has':' events have')+' no confirmed location yet and appear only in the list.':'';
    if(fit&&pts.length){if(single&&pts.length===1)map.setView(pts[0],16);else map.fitBounds(L.latLngBounds(pts).pad(0.12),{maxZoom:15});}
  }
  function hoverPin(id){if(!map||!markers[id]||phone.matches)return;Object.keys(markers).forEach(k=>{const el=markers[k].m.getElement&&markers[k].m.getElement();if(el)el.classList.toggle('sle-hover',k===id);});}
  function select(id,fromList,fromMap){
    if(!id)return;selected=id;
    host.querySelectorAll('.sle-card').forEach(c=>c.classList.toggle('is-selected',c.dataset.card===id));
    const card=host.querySelector('.sle-card[data-card="'+(window.CSS&&CSS.escape?CSS.escape(id):id)+'"]');
    if(fromMap&&card&&!phone.matches&&card.scrollIntoView)card.scrollIntoView({block:'center',behavior:'smooth'});
    if(map){drawMap(false);const mk=markers[id];if(mk&&fromList){if(phone.matches&&!mapOpen)toggleMap(true);map.panTo(mk.m.getLatLng(),{animate:true});}}
    else if(fromList&&phone.matches&&pointFor(rowFor(id)||{}))toggleMap(true);
    mapCard();
  }
  function focusSelected(fit){initMap().then(()=>{if(!map)return;drawMap(true);});}
  function mapCard(){
    const box=document.getElementById('slEventsMapCard');if(!box)return;
    const g=events.find(x=>x.id===selected);if(!g||!phone.matches){box.hidden=true;box.innerHTML='';return;}
    const ev=(g.grouped&&chosen[g.id])?slotRow(g,chosen[g.id]):g;
    const src=C.safeUrl(ev.event_url||ev.source_url);const mk=markers[g.id];
    box.innerHTML='<p class="sle-when">'+E([day(g.date),g.grouped?(g.slots||[]).length+' times':clock(ev.start_time)].filter(Boolean).join(' · '))+'</p><p class="sle-title">'+E(g.title)+'</p><p class="sle-venue">'+E([g.venue_name,g.venue_neighborhood].filter(Boolean).join(' · '))+(mk&&mk.n>1?' · '+mk.n+' events here':'')+'</p><div class="sle-actions">'+(src?'<a class="sle-primary" href="'+E(src)+'" target="_blank" rel="noopener noreferrer">'+(g.source==='ticketmaster'?'Tickets':'Event page')+' ↗</a>':'')+'<a class="sle-more" href="/events/'+enc(ev.id)+'">Details</a></div>';
    box.hidden=false;
  }
  function toggleMap(force){
    mapOpen=typeof force==='boolean'?force:!mapOpen;
    document.documentElement.classList.toggle('sle-map-open',mapOpen);
    const t=document.getElementById('slEventsMapToggle');if(t){t.setAttribute('aria-expanded',String(mapOpen));t.innerHTML=mapOpen?'<i class="fas fa-list" aria-hidden="true"></i> List':'<i class="fas fa-map" aria-hidden="true"></i> Map';}
    if(mapOpen)initMap().then(()=>{if(map){map.invalidateSize();drawMap(!selected);if(selected&&markers[selected])map.setView(markers[selected].m.getLatLng(),15);}mapCard();});
  }
  if(window.addEventListener)window.addEventListener('resize',()=>{if(map)map.invalidateSize();if(!phone.matches&&mapOpen)toggleMap(false);});
  function measure(){const h=document.querySelector('.slh');const hh=h?Math.round(h.getBoundingClientRect().height):0;if(hh)host.style.setProperty('--sle-sticky',hh+'px');const tabs=document.getElementById('slBottomTabs');const th=tabs?Math.round(tabs.getBoundingClientRect().height):0;if(th)host.style.setProperty('--sle-tabs',th+'px');}
  measure();if(window.addEventListener)window.addEventListener('load',measure);
  // Desktop shows the map beside the list at once; phones build it on first open.
  if(!phone.matches)setTimeout(()=>initMap(),0);
  loadCoords();

  window.addEventListener('sl-auth-changed',()=>{++mineSerial;document.getElementById('slMyRSVPs').textContent='';load();if(mineVisible)mine(false);});
  window.addEventListener('sl-auth-ready',()=>{load();if(mineVisible)mine(false);});
  window.addEventListener('hashchange',()=>{if(window.location.hash==='#my-rsvps'){mine(false);return;}if(window.location.hash==='#slRsvpNote')return;const next=eventHash();if(next!==single){single=next;load();if(next)window.scrollTo(0,0);}});
  load();
  if(window.location.hash==='#my-rsvps')mine(false);
})();
