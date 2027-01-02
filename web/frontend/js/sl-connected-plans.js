/* Persisted private planning, not local-storage plans or reservations. */
(function () {
  'use strict';
  const host = document.getElementById('slConnectedPlans'); if (!host) return;
  const C = window.SLConnected, E = C.esc, enc = encodeURIComponent;
  let generation=0, searchGeneration=0, selected=null, detail=null, friends=[], rooms=[], pendingId=null, pendingBody=null, notice='', loadMore=false, busy=false, meId=null;
  const drafts=new Map();let createDraft={name:'',description:'',date:''},friendsMore=false,friendsOffset=0,friendsBusy=false;
  let managed=null, operationSerial=0, accountSession=C.token();
  let stopEdit=null, reserveEdit=null, pendingFocus=null, planMap=null, resultLayer=null, searchHits=[];
  let eventRsvps=[], lastInv=[], lastRequests={incoming:[],outgoing:[]}, toastTimer=null;
  let activeTab=new URL(location.href).searchParams.get('tab')==='rsvps'?'rsvps':'plans';
  let detailTab='itinerary';
  const params=new URL(location.href).searchParams;
  // Entry contract for discovery surfaces:
  //   /plan-with-friends?venue_id=<uuid>           start a plan with that venue as Stop 1
  //   /plan-with-friends?venue=<uuid-or-slug>      same hand-off; slug is resolved
  //   /plan-with-friends?event_id=<uuid>           start a plan with that event and its venue
  //   /plan-with-friends?room_id=<uuid>            open a plan the person already belongs to, or accept a pending invite
  //   /plan-with-friends?invite=<token>            share-link landing; sign up, then ask to join
  // Signed-out visits keep the query string. Sign in / Sign up on this page returns here with the venue, event, or invite kept.
  const VENUE_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const HANDOFF_KEY='sl_plan_handoff';
  function readHandoff(){try{return JSON.parse(sessionStorage.getItem(HANDOFF_KEY)||'null');}catch(_){return null;}}
  function writeHandoff(next){try{if(next)sessionStorage.setItem(HANDOFF_KEY,JSON.stringify(next));else sessionStorage.removeItem(HANDOFF_KEY);}catch(_){}}
  const savedHandoff=readHandoff()||{};
  const initialVenue=params.get('venue_id')||params.get('venue')||savedHandoff.venue||'';
  const initialEvent=params.get('event_id')||savedHandoff.event_id||'';
  let carriedVenue=initialVenue?{id:VENUE_UUID.test(initialVenue)?initialVenue.toLowerCase():'',lookup:initialVenue,name:'',neighborhood:'',loading:true,missing:false}:null, carriedLoaded=false;
  let carriedEvent=VENUE_UUID.test(initialEvent||'')?{id:initialEvent.toLowerCase(),title:'',date:'',venue_id:'',loading:true,missing:false}:null, carriedEventLoaded=false;
  function rememberHandoff(){writeHandoff({venue:carriedVenue&&(carriedVenue.id||carriedVenue.lookup)||'',event_id:carriedEvent&&carriedEvent.id||'',invite:requestedInvite||'',room_id:requestedRoom||''});}
  function dropCarriedFromUrl(){try{const u=new URL(location.href);['venue_id','venue','event_id'].forEach(k=>u.searchParams.delete(k));history.replaceState(null,'',u.pathname+u.search+u.hash);}catch(_){}writeHandoff(null);}
  function carriedMarkup(){
    if(!carriedVenue&&!carriedEvent)return '';
    const v=carriedVenue;
    if(v&&v.missing&&!(carriedEvent&&!carriedEvent.missing))return '<div class="sl-notice slp-carried" id="slCarriedVenue" role="status"><p>The venue you started from is no longer available in the directory. You can still create the plan and add stops.</p></div>';
    const label=(carriedEvent&&carriedEvent.title)||(v&&(v.name||(v.loading?'Loading the place you picked…':'Selected venue')))||'Selected event';
    const meta=[carriedEvent&&carriedEvent.date,v&&v.name&&carriedEvent?v.name:'',v&&v.neighborhood].filter(Boolean).join(' · ');
    return '<div class="sl-item slp-carried" id="slCarriedVenue" data-venue="'+E(v&&v.id||'')+'"><p class="sl-muted" style="margin:0">Starting with this '+(carriedEvent?'event':'venue')+' as Stop 1</p><p style="margin:4px 0"><strong>'+E(label)+'</strong>'+(meta?' <span class="sl-muted">· '+E(meta)+'</span>':'')+'</p><button type="button" class="sl-secondary" data-act="drop-carried-venue">Remove this '+(carriedEvent?'event':'venue')+'</button></div>';
  }
  async function loadCarriedVenue(){
    if(carriedEvent&&!carriedEventLoaded){
      carriedEventLoaded=true;
      try{
        const d=await C.request('/events/'+enc(carriedEvent.id),{anonymous:true});
        const event=d&&d.event;
        if(!event||!event.title)carriedEvent.missing=true;
        else{
          carriedEvent.title=String(event.title);carriedEvent.date=String(event.date||'').slice(0,10);carriedEvent.venue_id=event.venue_id?String(event.venue_id).toLowerCase():'';
          if(carriedEvent.venue_id&&!carriedVenue)carriedVenue={id:carriedEvent.venue_id,lookup:carriedEvent.venue_id,name:String(event.venue_name||''),neighborhood:String(event.venue_neighborhood||''),loading:true,missing:false};
          if(!createDraft.date&&carriedEvent.date)createDraft.date=carriedEvent.date;
          if(!createDraft.name)createDraft.name=('Night at '+carriedEvent.title).slice(0,100);
        }
      }catch(e){if(e&&e.status===404)carriedEvent.missing=true;}
      carriedEvent.loading=false;
    }
    if(!carriedVenue||carriedLoaded){
      const box=document.getElementById('slCarriedVenue');
      if(box){const tmp=document.createElement('div');tmp.innerHTML=carriedMarkup();if(tmp.firstChild)box.replaceWith(tmp.firstChild);}
      return;
    }
    carriedLoaded=true;
    const v=carriedVenue;
    try{
      const key=v.id||v.lookup;
      const d=VENUE_UUID.test(key)&&window.SLVenueData&&window.SLVenueData.detail?await window.SLVenueData.detail(key):await C.request('/venues/'+enc(key),{anonymous:true});
      const venue=d&&(d.venue||d);
      if(carriedVenue!==v)return;
      if(!venue||!venue.name){v.missing=true;}
      else{if(venue.id)v.id=String(venue.id).toLowerCase();v.name=String(venue.name);v.neighborhood=String(venue.neighborhood||'');}
    }catch(e){if(carriedVenue===v&&e&&e.status===404)v.missing=true;}
    if(carriedVenue!==v)return;v.loading=false;
    const box=document.getElementById('slCarriedVenue');
    if(box){const tmp=document.createElement('div');tmp.innerHTML=carriedMarkup();if(tmp.firstChild)box.replaceWith(tmp.firstChild);}
    const name=document.getElementById('slRoomName');
    const date=document.getElementById('slRoomDate');
    if(name&&!name.value&&!createDraft.name){name.value=(carriedEvent&&carriedEvent.title?'Night at '+carriedEvent.title:'Night at '+v.name).slice(0,100);createDraft.name=name.value;}
    if(date&&!date.value&&carriedEvent&&carriedEvent.date){date.value=carriedEvent.date;createDraft.date=carriedEvent.date;}
  }
  let requestedRoom=params.get('room_id')||savedHandoff.room_id||'';
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedRoom||''))requestedRoom=null;else requestedRoom=requestedRoom.toLowerCase();
  const requestedInvite=params.get('invite')||savedHandoff.invite||null;
  function auth() { if(C.token())return true; if(window.SLAuthUI)window.SLAuthUI.open('login'); return false; }
  const button=(act,text,attrs,secondary)=>'<button type="button" data-act="'+act+'" '+(attrs||'')+' class="'+(secondary?'sl-secondary':'')+'">'+E(text)+'</button>';
  function savedItineraryMarkup(plan) {
    const stops = Array.isArray(plan.stops) ? plan.stops : [];
    const olderVenues = Array.isArray(plan.legacy_venues) ? plan.legacy_venues : [];
    function venueRow(venue) {
      const label = venue.venue_name || venue.name || 'Unnamed venue';
      const unavailable = venue.venue_available === false ? ' · Currently unavailable' : '';
      return '<li>' + E(label) + unavailable + '</li>';
    }
    const date = plan.date || plan.plan_date;
    const savedDate = date ? '<p>' + E(String(date).slice(0, 10)) + '</p>' : '';
    const ordered = stops.length ? '<h4>Stops</h4><ol>' + stops.map(venueRow).join('') + '</ol>' : '';
    const unordered = olderVenues.length ? '<h4>Other saved venues</h4><ul>' + olderVenues.map(venueRow).join('') + '</ul>' : '';
    const empty = Array.isArray(plan.stops) ? 'No stops saved yet.' : 'Stop details unavailable.';
    return '<details class="sl-item"><summary>' + E(plan.name || plan.title || 'Untitled itinerary') +
      '</summary>' + savedDate + (ordered + unordered || '<p>' + empty + '</p>') +
      '<p>Saving an itinerary does not reserve a table.</p></details>';
  }
  function skeleton() {
    host.innerHTML='<h1>Plans</h1><p class="sl-muted">Plan a night with friends. Open a plan to vote, book, and chat.</p><p id="slPlanStatus" role="status" tabindex="-1"></p><div id="slPlanContent"></div>';
  }
  function inviteLandingMarkup(invite) {
    const when=[invite.event_date?fmtDay(invite.event_date):'',invite.start_time?fmtTime(invite.start_time):''].filter(Boolean).join(' · ');
    const going=typeof invite.going_count==='number'&&invite.going_count>0?'<p class="slp-invite-going">'+E(String(invite.going_count))+' going</p>':'';
    const venue=invite.venue_name?venueCardMarkup({name:invite.venue_name,neighborhood:invite.venue_neighborhood,type:invite.venue_type,slug:invite.venue_slug,photo_url:invite.venue_photo_url,venue_id:''}):'';
    return '<div class="slp-invite-card">'+venue+'<p class="slp-invite-kicker">You’re invited</p><h2>'+E(invite.name||'A night out')+'</h2>'+(when?'<p class="slp-invite-when">'+E(when)+'</p>':'')+'<div class="slp-invite-host">'+avatarMarkup(invite.owner_name||'Host',invite.owner_avatar_url)+'<span>'+E(invite.owner_name||'the organizer')+' is hosting</span></div>'+going+'<p class="sl-muted">The host will see your request.</p><button type="button" class="slp-invite-primary sl-btn-primary" data-act="signup">Sign up to join</button><p class="slp-invite-signin">Already have an account? <button type="button" class="slp-back-link" data-act="login">Sign in</button></p></div>';
  }
  function status(text) { notice=text||''; const el=document.getElementById('slPlanStatus');if(el)el.textContent=notice; }
  function memberLabel(member) {return E(member.display_name||member.username||'Member')+' <span class="sl-label">'+E(member.status==='accepted'?'Joined':member.status==='pending'?'Invited — awaiting response':member.status)+'</span>';}
  function toast(text) {
    let el=document.getElementById('slPlanToast');
    if(!el){el=document.createElement('div');el.id='slPlanToast';el.className='slp-toast';el.setAttribute('role','status');el.setAttribute('aria-live','polite');document.body.appendChild(el);}
    el.textContent=text;el.classList.add('slp-toast--show');
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>{el.classList.remove('slp-toast--show');},2800);
  }
  function rsvpBadge(st) {
    if(st==='going')return '<span class="slp-badge slp-badge--going">Going</span>';
    if(st==='maybe')return '<span class="slp-badge slp-badge--maybe">Maybe</span>';
    if(st==='declined'||st==='cant_go')return '<span class="slp-badge slp-badge--declined">Can’t go</span>';
    return '<span class="slp-badge slp-badge--pending">Pending</span>';
  }
  function avatarMarkup(name, url) {
    const initials=String(name||'M').trim().split(/\s+/).map(p=>p[0]).join('').slice(0,2).toUpperCase()||'M';
    if(url&&/^https?:\/\//i.test(url))return '<img class="slp-avatar" src="'+E(url)+'" alt="" width="30" height="30" loading="lazy">';
    return '<span class="slp-avatar slp-avatar--init" aria-hidden="true">'+E(initials)+'</span>';
  }
  function safePhotoUrl(url){return url&&(/^(https:\/\/|\/api\/photo\?|\/images\/)/i.test(url))?url:'';}
  function venueCardMarkup(stop){
    if(!stop||!stop.name)return '';
    const photo=safePhotoUrl(stop.photo_url);
    const media=photo?'<img class="slp-venue-photo" src="'+E(photo)+'" alt="">':'<span class="slp-venue-photo slp-venue-photo--empty" aria-hidden="true">'+E(String(stop.name).trim().slice(0,1).toUpperCase()||'V')+'</span>';
    const meta=[stop.neighborhood,stop.type].filter(Boolean).join(' · ');
    const inner=media+'<span class="slp-venue-copy"><strong>'+E(stop.name)+'</strong>'+(meta?'<span>'+E(meta)+'</span>':'')+'</span>';
    if(stop.slug)return '<a class="slp-venue-card slp-hero-venue" href="/venues/'+enc(stop.slug)+'">'+inner+'</a>';
    if(stop.venue_id)return '<button type="button" class="slp-venue-card slp-hero-venue" data-act="venue-detail" data-venue="'+E(stop.venue_id)+'">'+inner+'</button>';
    return '<div class="slp-venue-card slp-hero-venue">'+inner+'</div>';
  }
  function computeRsvpSummary(r) {
    if(r&&r.rsvp_summary&&typeof r.rsvp_summary.going==='number')return r.rsvp_summary;
    const c={going:0,maybe:0,cant_go:0,pending:0};
    const ownerSt=(r&&r.owner_rsvp_status)||'going';
    if(ownerSt==='going')c.going++;else if(ownerSt==='maybe')c.maybe++;else if(ownerSt==='declined')c.cant_go++;else c.pending++;
    ((r&&r.members)||[]).forEach(m=>{
      if(m.status!=='accepted')return;
      if(m.rsvp_status==='going')c.going++;else if(m.rsvp_status==='maybe')c.maybe++;else if(m.rsvp_status==='declined')c.cant_go++;else c.pending++;
    });
    return {going:c.going,maybe:c.maybe,cant_go:c.cant_go,pending:c.pending,total:c.going+c.maybe+c.cant_go+c.pending};
  }
  function headcountText(sum) {
    const parts=[sum.going+' Going'];
    if(sum.maybe>0)parts.push(sum.maybe+' Maybe');
    if(sum.cant_go>0)parts.push(sum.cant_go+' Can’t go');
    if(sum.pending>0)parts.push(sum.pending+' Pending');
    return parts.join(' · ');
  }
  function memberRow(member, owner) {
    const name=member.display_name||member.username||'Member';
    const badge=member.status==='accepted'?rsvpBadge(member.rsvp_status):'<span class="slp-badge slp-badge--invited">Invited</span>';
    return '<li class="slp-member">'+avatarMarkup(name,member.avatar_url)+'<span class="slp-member-name">'+E(name)+'</span>'+badge+(owner&&['accepted','pending'].includes(member.status)?' '+button('remove-member','Remove','data-user="'+E(member.id)+'"',true):'')+'</li>';
  }
  function icsEscape(v){return String(v==null?'':v).replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r\n|\r|\n/g,'\\n');}
  function addDaysYmd(ymd,days){const d=new Date(ymd+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
  function addMinutesClock(ymd,hhmm,mins){
    const p=hhmm.split(':').map(Number),tot=p[0]*60+p[1]+mins,ds=Math.floor(tot/1440),rem=((tot%1440)+1440)%1440;
    return {ymd:ds?addDaysYmd(ymd,ds):ymd,hhmm:String(Math.floor(rem/60)).padStart(2,'0')+':'+String(rem%60).padStart(2,'0')};
  }
  // Roll the date forward whenever a timed stop's clock is earlier than the previous
  // timed stop's clock (the itinerary crossed midnight). Mirrors buildPlanIcs on the API.
  function planEndAfterStops(ymd,startClock,timed){
    if(timed.length<2)return addMinutesClock(ymd,startClock,180);
    const mins=t=>{const p=t.split(':').map(Number);return p[0]*60+p[1];};
    let off=0,prev=mins(startClock),last=startClock;
    for(let i=1;i<timed.length;i++){const c=timed[i].start_time.slice(0,5),cur=mins(c);if(cur<prev)off++;prev=cur;last=c;}
    return addMinutesClock(off?addDaysYmd(ymd,off):ymd,last,120);
  }
  // Mirrors reservationIcsNote on the API: "(Reserved · OpenTable · 19:30 · Party of 4 · Conf #ABC123)".
  function reservationIcsNote(o){
    if(!o||o.reservation_status!=='reserved')return '';
    const bits=['Reserved'];
    if(o.reservation_booked_provider)bits.push(String(o.reservation_booked_provider));
    if(o.reservation_time&&/^\d{2}:\d{2}/.test(String(o.reservation_time)))bits.push(String(o.reservation_time).slice(0,5));
    if(o.reservation_party_size)bits.push('Party of '+Number(o.reservation_party_size));
    if(o.reservation_code)bits.push('Conf #'+String(o.reservation_code));
    return ' ('+bits.join(' · ')+')';
  }
  // Shared calendar rules, mirrored by the API and browser exporters.
  const CALENDAR_DATE_REQUIRED = 'A confirmed plan date is required before exporting to calendar. Choose and save a date for this plan first.';
  function calendarDay(value) {
    let day = '';
    if (value && typeof value === 'object' && typeof value.getFullYear === 'function') {
      if (!Number.isFinite(value.getTime())) return null;
      // node-postgres returns SQL DATE values as midnight in the server's local time zone.
      day = String(value.getFullYear()).padStart(4, '0') + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
    } else if (typeof value === 'string') {
      const m = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)?$/.exec(value);
      if (!m) return null;
      day = m[1];
    } else return null;
    const d = new Date(day + 'T12:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day ? day : null;
  }
  function calendarEventTime(value, day) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const v = value.trim(), pad = n => String(n).padStart(2, '0');
    const make = (d, h, m, s, absolute = false) => {
      if (!d || h > 23 || m > 59 || s > 59) return null;
      const hhmm = pad(h) + ':' + pad(m), ss = pad(s);
      return {ymd:d, hhmm, ss, absolute, key:d + 'T' + hhmm + ':' + ss};
    };
    let m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(v);
    if (m) return make(day, +m[1], +m[2], +(m[3] || 0));
    m = /^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*([AP])\.?M\.?$/i.exec(v);
    if (m) {
      const h = +m[1];
      if (h < 1 || h > 12) return null;
      return make(day, h % 12 + (m[4].toUpperCase() === 'P' ? 12 : 0), +(m[2] || 0), +(m[3] || 0));
    }
    m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(v);
    if (m && calendarDay(m[1])) {
      if (!m[5]) return make(m[1], +m[2], +m[3], +(m[4] || 0), true);
      const d = new Date(v);
      if (!Number.isFinite(d.getTime())) return null;
      const p = {};
      for (const part of new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'}).formatToParts(d)) p[part.type] = part.value;
      return make(p.year + '-' + p.month + '-' + p.day, +p.hour % 24, +p.minute, +p.second, true);
    }
    return null;
  }
  function calendarLinkedEvent(o, planDay) {
    if (!o || !o.event_id) return null;
    const start = calendarEventTime(o.event_start_time, calendarDay(o.event_date) || planDay);
    if (!start) return null;
    let end = calendarEventTime(o.event_end_time, start.ymd);
    if (end && end.key <= start.key) {
      if (!end.absolute) {
        const next = addDaysYmd(start.ymd, 1);
        end = {...end, ymd:next, key:next + 'T' + end.hhmm + ':' + end.ss};
      } else end = null;
    }
    return {start, end};
  }
  function calendarIcsTime(t) {
    return t.ymd.replace(/-/g, '') + 'T' + t.hhmm.replace(':', '') + t.ss;
  }
  function calendarDefaultEnd(start, minutes) {
    const e = addMinutesClock(start.ymd, start.hhmm, minutes);
    return {ymd:e.ymd, hhmm:e.hhmm, ss:start.ss, key:e.ymd + 'T' + e.hhmm + ':' + start.ss};
  }
  function calendarLinkedSchedule(options, ymd) {
    const linked = options.map(o => calendarLinkedEvent(o, ymd));
    if (!linked.some(Boolean)) return null;
    const timeline = [];
    let day = ymd, prev = null;
    options.forEach((o, i) => {
      if (linked[i]) {
        const start = linked[i].start;
        day = start.ymd; prev = start.hhmm;
        timeline.push({start, linked:linked[i]});
      } else if (typeof o.start_time === 'string' && /^\d{2}:\d{2}/.test(o.start_time)) {
        const hhmm = o.start_time.slice(0, 5);
        if (prev !== null && hhmm < prev) day = addDaysYmd(day, 1);
        prev = hhmm;
        timeline.push({start:{ymd:day, hhmm, ss:'00', key:day + 'T' + hhmm + ':00'}, linked:null});
      }
    });
    timeline.sort((a, b) => a.start.key < b.start.key ? -1 : a.start.key > b.start.key ? 1 : 0);
    const first = timeline[0], last = timeline[timeline.length - 1];
    let end = last.linked && last.linked.end ? last.linked.end : calendarDefaultEnd(last.start, timeline.length < 2 ? 180 : 120);
    for (const t of timeline) {
      if (t.linked && t.linked.end && t.linked.end.key > end.key) end = t.linked.end;
    }
    return {start:calendarIcsTime(first.start), end:calendarIcsTime(end), linked, count:timeline.length};
  }
  // Additional entries keep every linked event's exact showtime, including middle stops.
  function calendarLinkedEntries(roomId, options, schedule, stamp, planUrl) {
    if (!schedule) return [];
    if (schedule.count === 1) return [];
    const lines = [];
    schedule.linked.forEach((ev, i) => {
      if (!ev) return;
      const o = options[i];
      const location = [o.name, o.address, o.city || (o.neighborhood ? o.neighborhood + ', Boston, MA' : 'Boston, MA')].filter(Boolean).join(', ');
      const uid = String(roomId) + '-event-' + String(o.event_id) + '-' + (i + 1);
      lines.push('BEGIN:VEVENT', 'UID:scenelink-plan-' + uid.replace(/[\r\n]/g, '') + '@scenelink.app', 'DTSTAMP:' + stamp,
        'DTSTART;TZID=America/New_York:' + calendarIcsTime(ev.start),
        'DTEND;TZID=America/New_York:' + calendarIcsTime(ev.end || calendarDefaultEnd(ev.start, 180)),
        'SUMMARY:' + icsEscape(o.event_title || o.name || 'SceneLink Event'),
        'LOCATION:' + icsEscape(location),
        'DESCRIPTION:' + icsEscape('Linked event in your SceneLink plan.\nPlan link: ' + planUrl),
        'URL:' + planUrl, 'END:VEVENT');
    });
    return lines;
  }
  function buildClientIcs(r) {
    const link=planLink(r),options=r.options||[],sel=options.find(o=>o.venue_id===r.selected_venue_id)||options[0]||null;
    const ymd=calendarDay(r.event_date);
    if(!ymd)throw new Error(CALENDAR_DATE_REQUIRED);
    // Options are in itinerary order: start at the first timed stop, not the selected venue.
    const timed=options.filter(o=>typeof o.start_time==='string'&&/^\d{2}:\d{2}/.test(o.start_time));
    const first=timed.length?timed[0].start_time:((sel&&sel.start_time)||null);
    const linkedSchedule=calendarLinkedSchedule(options,ymd);
    let dtStart,dtEnd;
    if(linkedSchedule){
      dtStart='DTSTART;TZID=America/New_York:'+linkedSchedule.start;
      dtEnd='DTEND;TZID=America/New_York:'+linkedSchedule.end;
    } else if(first&&/^\d{2}:\d{2}/.test(first)){
      const s=first.slice(0,5);
      const end=planEndAfterStops(ymd,s,timed);
      dtStart='DTSTART;TZID=America/New_York:'+ymd.replace(/-/g,'')+'T'+s.replace(':','')+'00';
      dtEnd='DTEND;TZID=America/New_York:'+end.ymd.replace(/-/g,'')+'T'+end.hhmm.replace(':','')+'00';
    } else {
      dtStart='DTSTART;VALUE=DATE:'+ymd.replace(/-/g,'');
      dtEnd='DTEND;VALUE=DATE:'+addDaysYmd(ymd,1).replace(/-/g,'');
    }
    const loc=sel?[sel.name,sel.address,sel.city||(sel.neighborhood?sel.neighborhood+', Boston, MA':'Boston, MA')].filter(Boolean).join(', '):'Boston, MA';
    const desc=[];if(r.description)desc.push(r.description);
    if(options.length){
      if(desc.length)desc.push('');
      desc.push('Itinerary:');
      options.forEach((o,i)=>{const linkedEvent=linkedSchedule&&linkedSchedule.linked[i];desc.push((i+1)+'. '+(linkedEvent?linkedEvent.start.hhmm+' ':o.start_time?o.start_time.slice(0,5)+' ':'')+o.name+(o.address?' ('+o.address+')':o.neighborhood?' ('+o.neighborhood+')':'')+(o.event_title?' - Event: '+o.event_title+(linkedEvent?' ('+linkedEvent.start.ymd+' '+linkedEvent.start.hhmm+' America/New_York)':''):'')+(o.note?' ['+o.note+']':'')+reservationIcsNote(o));});
    }
    desc.push('','Plan link: '+link,'Planned on SceneLink (not a venue reservation).');
    const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
    return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SceneLink//Plan Builder//EN','CALSCALE:GREGORIAN','METHOD:PUBLISH','BEGIN:VEVENT','UID:scenelink-plan-'+r.id+'@scenelink.app','DTSTAMP:'+stamp,dtStart,dtEnd,'SUMMARY:'+icsEscape(r.name||'SceneLink Plan'),'LOCATION:'+icsEscape(loc),'DESCRIPTION:'+icsEscape(desc.join('\n')),'URL:'+link,'END:VEVENT',...calendarLinkedEntries(r.id,options,linkedSchedule,stamp,link),'END:VCALENDAR'].join('\r\n')+'\r\n';
  }
  function reserveButtonMarkup(o, prominent) {
    if(!o||!o.reservation_url||!o.is_active)return '';
    const prov=o.reservation_provider&&o.reservation_provider!=='External site'&&o.reservation_provider!=='Website'?' · '+o.reservation_provider:'';
    let label=o.reservation_provider==='Website'?'Reserve / Website ↗':'Book on '+(o.reservation_provider&&o.reservation_provider!=='External site'?o.reservation_provider:'the venue site')+' ↗';
    const where=o.reservation_provider&&o.reservation_provider!=='External site'&&o.reservation_provider!=='Website'?o.reservation_provider+'’s site':'the venue’s website';
    // External provider link: SceneLink does not book or confirm anything here.
    if(o.reservation_status==='reserved')label=o.reservation_provider&&o.reservation_provider!=='External site'&&o.reservation_provider!=='Website'?'View on '+o.reservation_provider+' ↗':'View booking ↗';
    return '<a class="slp-reserve-btn'+(prominent?' slp-reserve-btn--lg':'')+'" href="'+E(o.reservation_url)+'" target="_blank" rel="noopener noreferrer" data-act="reserve-click" data-venue="'+E(o.venue_id)+'" title="'+E('Opens '+where+' in a new tab. SceneLink does not book for you.')+'" aria-label="'+E(label.replace(' ↗','')+' — opens '+where+' in a new tab (external link)')+'">'+E(label)+'</a>';
  }
  function renderRsvpCard(r) {
    const sum=computeRsvpSummary(r),cancelled=r.state==='cancelled',cur=r.my_rsvp||(r.is_owner?(r.owner_rsvp_status||'going'):null);
    const segs=[{key:'going',label:'✓ Going',cls:'going'},{key:'maybe',label:'? Maybe',cls:'maybe'},{key:'declined',label:'✕ Can’t go',cls:'declined'}];
    let h='<section class="slp-rsvp-card" aria-labelledby="slRsvpTitle"><div class="slp-rsvp-head"><h3 id="slRsvpTitle">Attendance RSVP</h3><span class="slp-headcount" id="slHeadcountPill">'+E(headcountText(sum))+'</span></div>';
    if(cancelled)h+='<p class="sl-muted">This plan was cancelled. Attendance RSVPs are closed.</p>';
    else h+='<div class="slp-rsvp-seg" role="group" aria-label="Your attendance RSVP">'+segs.map(s=>'<button type="button" class="slp-rsvp-opt slp-rsvp-opt--'+s.cls+(cur===s.key?' is-active':'')+'" data-act="plan-rsvp" data-status="'+s.key+'" aria-pressed="'+(cur===s.key)+'">'+s.label+'</button>').join('')+'</div>';
    return h+'</section>';
  }
  function renderEventRsvpsPanel() {
    let h='<section class="sl-panel slp-ev-panel" aria-labelledby="slEvRsvpsTitle"><div class="sl-row sl-between"><h2 id="slEvRsvpsTitle">Your Event RSVPs</h2><a class="sl-secondary slp-browse-ev" href="/events">Browse events</a></div>';
    if(!eventRsvps.length)return h+'<div class="slp-empty"><p><strong>No event RSVPs yet.</strong></p><p>RSVP to any Boston event on its event page or from an event stop inside a plan — it will appear right here.</p><p><a href="/events">Explore upcoming events</a></p></div></section>';
    h+='<p class="sl-muted">Events you marked Going or Interested on SceneLink. RSVPs track your attendance intent and are not venue reservations.</p><ul class="slp-ev-list">';
    h+=eventRsvps.map(ev=>{
      const title=ev.title||'Event no longer published';
      const meta=[ev.date?fmtDay(ev.date):'',ev.start_time?fmtTime(ev.start_time):'',ev.venue_name,ev.neighborhood].filter(Boolean).join(' · ');
      const titleHtml=ev.event_available?'<a class="slp-ev-title" href="/events/'+enc(ev.event_id)+'">'+E(title)+' ↗</a>':'<span class="slp-ev-title sl-muted">'+E(title)+'</span>';
      const badgeCls=ev.status==='going'?'going':ev.status==='interested'?'maybe':'declined';
      const badgeTxt=ev.status==='going'?'Going':ev.status==='interested'?'Interested':'Not going';
      return '<li class="sl-item slp-ev-card"><div class="slp-ev-card-head"><div>'+titleHtml+(meta?'<p class="sl-muted">'+E(meta)+'</p>':'')+'</div><span class="slp-badge slp-badge--'+badgeCls+'">'+E(badgeTxt)+'</span></div><div class="sl-row slp-ev-actions">'+(ev.event_available?button('my-event-rsvp','Going','data-event="'+E(ev.event_id)+'" data-status="going" aria-pressed="'+(ev.status==='going')+'"',ev.status!=='going')+button('my-event-rsvp','Interested','data-event="'+E(ev.event_id)+'" data-status="interested" aria-pressed="'+(ev.status==='interested')+'"',ev.status!=='interested'):'')+button('remove-event-rsvp','Remove','data-event="'+E(ev.event_id)+'"',true)+'</div></li>';
    }).join('');
    return h+'</ul></section>';
  }
  const dateValue=r=>{
    const raw=r&&r.event_date;
    if(!raw)return '';
    if(typeof raw==='string'&&/^\d{4}-\d{2}-\d{2}/.test(raw))return raw.slice(0,10);
    const d=raw instanceof Date?raw:new Date(raw);
    return Number.isFinite(d.getTime())?d.toISOString().slice(0,10):'';
  };
  function validOwnerDetails(r,id) {
    if(!r||r.id!==id||r.is_owner!==true||!Number.isInteger(r.revision)||r.revision<1||typeof r.name!=='string'||!r.name.trim()||r.name.length>100||typeof r.description!=='string'||r.description.length>1000||!['planning','confirmed','cancelled'].includes(r.state)||!Array.isArray(r.members)||!Array.isArray(r.options))return false;
    if(r.event_date===null)return true;
    if(!dateValue(r))return false;
    const day=dateValue(r),date=new Date(day+'T12:00:00Z');
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day&&Number(day.slice(0,4))>=2020&&Number(day.slice(0,4))<=2100;
  }
  const currentAccount=session=>session===C.token();
  const currentView=(seq,session)=>seq===generation&&currentAccount(session);
  const draftValues=d=>({name:d.name.trim(),description:d.description.trim(),event_date:d.event_date||null});
  function newDraft(r) {
    const d={id:r.id,revision:r.revision,name:r.name||'',description:r.description||'',event_date:dateValue(r),saving:false,needsReview:false,message:''};
    d.original=JSON.stringify(draftValues(d));return d;
  }
  function renderEditor(r) {
    const d=drafts.get(r.id);if(!d||r.is_owner!==true)return '';
    if(d.revision!==r.revision)d.needsReview=true;
    const closed=r.state!=='planning',disabled=d.saving?' disabled':'';
    const conflict=d.needsReview?'<p class="sl-notice">Your draft is kept below. Review the currently saved name, date and notes above before choosing how to continue.</p>':'';
    const review=d.needsReview&&Number.isInteger(r.revision)?button('rebase-edit','Use this version and keep my draft','data-room="'+E(r.id)+'"'+disabled,true):'';
    return '<section class="sl-panel" aria-labelledby="slRoomEditTitle"><h3 id="slRoomEditTitle">Edit plan details</h3>'+conflict+(closed?'<p class="sl-notice">This plan is no longer in planning. Your draft is kept. Reopen planning before saving changes.</p>':'')+'<form id="slEditRoom" data-room="'+E(r.id)+'"><label for="slEditName">Plan name</label><input id="slEditName" name="name" maxlength="100" required value="'+E(d.name)+'"'+disabled+'><label for="slEditDate">Date (optional)</label><input id="slEditDate" name="event_date" type="date" value="'+E(d.event_date)+'"'+disabled+'><label for="slEditDescription">Notes (optional)</label><textarea id="slEditDescription" name="description" maxlength="1000"'+disabled+'>'+E(d.description)+'</textarea><p id="slRoomEditStatus" role="status" tabindex="-1">'+E(d.message)+'</p><div class="sl-row"><button type="submit"'+(d.saving||d.needsReview||closed?' disabled':'')+'>Save plan details</button>'+review+button('reload-edit','Reload saved details','data-room="'+E(r.id)+'"'+disabled,true)+button('cancel-edit','Cancel editing','data-room="'+E(r.id)+'"'+disabled,true)+'</div></form></section>';
  }
  function redrawRoom(id,focus) {
    const box=document.getElementById('slRoomDetail');
    if(!box||selected!==id||!detail||detail.id!==id)return;
    paint(box,detail);
    const el=focus&&box.querySelector(focus);if(el)el.focus();
  }
  async function openManagement(id,seq,session) {
    const data=await C.request('/rooms/'+enc(id)+'/manage-members');
    if(!currentView(seq,session))return;
    if(!Array.isArray(data.members)||!Number.isInteger(data.revision)||data.revision<1||data.members.some(m=>!m||typeof m.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(m.id)||!['pending','accepted'].includes(m.status)||typeof m.restricted!=='boolean'||typeof m.display_name!=='string'))throw new Error('Owner management response incomplete.');
    managed={id,revision:data.revision,members:data.members};detail=null;
    const head=rooms.find(r=>r.id===id&&r.is_owner===true&&r.revision===data.revision),box=document.getElementById('slRoomDetail');if(!box)return;
    box.innerHTML='<section class="sl-panel"><h2>Manage unavailable plan</h2><p>Regular plan details are currently restricted. You can remove a member or cancel this plan. Restricted member identities, venues and votes stay hidden.</p>'+(head?'<p>Your plan: '+E(head.name)+' · '+E(head.state==='confirmed'?'Locked':head.state==='cancelled'?'Cancelled':'Planning')+'</p>':'')+'<h3>Members and invitations</h3><ul>'+data.members.map(m=>'<li>'+E(m.restricted?'Unavailable member':m.display_name||'Member')+' <span class="sl-label">'+E(m.status==='accepted'?'Joined':'Invited')+'</span> '+button('remove-managed-member','Remove from plan','data-room="'+E(id)+'" data-user="'+E(m.id)+'"',true)+'</li>').join('')+'</ul><p class="sl-muted">Removing a member ends their access and removes their votes. It does not unblock the account or restore a friendship.</p><div class="sl-row">'+button('refresh-room','Try opening plan','data-room="'+E(id)+'"',true)+button('refresh-management','Refresh management','data-room="'+E(id)+'"',true)+(head&&head.state==='cancelled'?'<span>Plan cancelled.</span>':button('cancel-managed-room','Cancel plan','data-room="'+E(id)+'"',true))+'</div><p class="sl-muted">Cancelling a SceneLink plan does not cancel a venue reservation or ticket.</p></section>';
  }
  async function reloadDraft(id) {
    const d=drafts.get(id);if(!d||d.saving||busy)return;
    if(JSON.stringify(draftValues(d))!==d.original&&!window.confirm('Replace your unsaved draft with the currently saved plan details?'))return;
    const session=C.token(),op=++operationSerial;let loaded=false;busy=true;d.saving=true;d.message='Loading saved details…';redrawRoom(id);
    try {
      const data=await C.request('/rooms/'+enc(id));
      if(!currentAccount(session)||drafts.get(id)!==d)return;
      if(!validOwnerDetails(data.room,id))throw new Error('Saved plan response incomplete.');
      const replacement=newDraft(data.room);replacement.message='Loaded saved details. Your previous draft was replaced.';drafts.set(id,replacement);
      loaded=true;if(selected===id)detail=data.room;
    } catch(e) {if(currentAccount(session)&&drafts.get(id)===d){d.message='Saved details could not be loaded. Your draft is unchanged.';}}
    finally {if(currentAccount(session)&&op===operationSerial){busy=false;d.saving=false;redrawRoom(id,loaded?'#slEditName':'#slRoomEditStatus');}}
  }
  async function saveDraft(form) {
    const id=form.dataset.room,d=drafts.get(id);if(!d||d.saving||busy||!detail||detail.id!==id||detail.is_owner!==true)return;
    d.name=form.elements.name.value;d.description=form.elements.description.value;d.event_date=form.elements.event_date.value;
    const values=draftValues(d);
    if(!values.name){d.message='Enter a plan name.';redrawRoom(id,'#slEditName');return;}
    if(d.needsReview||detail.state!=='planning'){d.message='Review the saved plan before saving this draft.';redrawRoom(id,'#slRoomEditStatus');return;}
    const session=C.token(),op=++operationSerial;busy=true;d.saving=true;d.message='Saving plan details…';redrawRoom(id);
    let confirmed=false;
    try {
      const saved=await mutate('/rooms/'+enc(id)+'/details','PUT',{...values,revision:d.revision});
      if(!currentAccount(session)||drafts.get(id)!==d)return;
      if(!Number.isInteger(saved.revision)||saved.revision<1)throw new Error('The saved revision was not confirmed.');
      confirmed=true;
      const read=await C.request('/rooms/'+enc(id));
      if(!currentAccount(session)||drafts.get(id)!==d)return;
      const r=read.room;
      if(!validOwnerDetails(r,id)||r.revision<saved.revision)throw new Error('Saved details could not be read back.');
      if(JSON.stringify({name:r.name,description:r.description||'',event_date:dateValue(r)||null})!==JSON.stringify(values)){
        d.needsReview=true;d.message='Your change was saved, but the plan changed again. Your draft is kept. Review the saved details above.';
        if(selected===id){detail=r;redrawRoom(id,'#slRoomEditStatus');}return;
      }
      drafts.delete(id);status('Plan details saved and read back for '+r.name+'.');await load();
      if(selected===id){const edit=host.querySelector('[data-act="edit-room"]');if(edit)edit.focus();}
    } catch(e) {
      if(!currentAccount(session)||drafts.get(id)!==d)return;
      if(confirmed){d.needsReview=true;d.message='The change was confirmed, but saved details could not be read back. Your draft is kept. Reload saved details before saving again.';}
      else if(e.status===409||e.status===428){d.needsReview=true;d.message='This plan changed elsewhere. Your draft is kept. Review the saved details before saving again.';if(selected===id)await openRoom(id);}
      else {d.message=e.status===401?'Your session ended. Sign in again to continue. Your draft has not been sent again.':e.message||'Plan details could not be saved. Your draft is kept.';if(!e.status||e.status===408)d.needsReview=true;}
    } finally {
      if(currentAccount(session)&&op===operationSerial){busy=false;d.saving=false;if(drafts.get(id)===d)redrawRoom(id,'#slRoomEditStatus');}
    }
  }
  function planPhase(r) {
    if(r.plan_status)return r.plan_status;
    if(r.state==='cancelled')return 'cancelled';
    const stop=r.selected_venue_id?(r.options||[]).find(o=>o.venue_id===r.selected_venue_id):null;
    if(r.state==='confirmed'&&stop&&stop.reservation_status==='reserved')return 'booked';
    if(r.state==='confirmed')return 'locked';
    if((r.options||[]).length)return 'voting';
    return 'planning';
  }
  function phaseLabel(phase) {
    return phase==='booked'?'Booked':phase==='locked'?'Locked':phase==='voting'?'Voting':phase==='cancelled'?'Cancelled':'Planning';
  }
  function friendlyWhen(r, stop) {
    const day=dateValue(r);
    if(!day)return 'Date not chosen';
    const time=stop&&(stop.reservation_time||stop.start_time)?fmtTime(stop.reservation_time||stop.start_time):'';
    return fmtDay(day)+' · '+(time||'Time TBD');
  }
  function goingPeople(r) {
    const people=[];
    if((r.owner_rsvp_status||'going')==='going')people.push({name:r.owner_name||'Host',avatar:r.owner_avatar_url});
    (r.members||[]).forEach(m=>{if(m.status==='accepted'&&m.rsvp_status==='going')people.push({name:m.display_name||m.username||'Member',avatar:m.avatar_url});});
    return people;
  }
  function primaryAction(r, stop, phase) {
    if(phase==='booked'&&stop&&stop.reservation_url)return reserveButtonMarkup(stop,true);
    if(phase==='booked')return button('export-ics','Add to calendar',calendarDay(r.event_date)?'':'disabled',false);
    if(phase==='locked'&&stop&&stop.reservation_url)return reserveButtonMarkup(stop,true);
    if(phase==='voting'||phase==='planning'||phase==='locked')return button('focus-vote',friendlyWhen(r,stop).includes('Time TBD')?'Vote on a time':'Vote','',false);
    return '';
  }
  function iconButton(act, label, glyph, attrs) {
    return '<button type="button" class="slp-icon-btn" data-act="'+act+'" '+(attrs||'')+' aria-label="'+E(label)+'" title="'+E(label)+'">'+glyph+'</button>';
  }
  function secondaryActions(r, stop) {
    const cal=iconButton('export-ics','Add to calendar','<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 3.5v4M16 3.5v4M4 10h16" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',calendarDay(r.event_date)?'':'disabled aria-describedby="slCalendarDateRequired"');
    const share=iconButton('share-plan','Share','<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4v10M8 8l4-4 4 4M6 14v5h12v-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>','');
    const dir=stop&&stop.directions_url?'<a class="slp-icon-btn" href="'+E(stop.directions_url)+'" target="_blank" rel="noopener noreferrer" aria-label="Directions" title="Directions"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 21s6-5.2 6-10a6 6 0 1 0-12 0c0 4.8 6 10 6 10z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="11" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></a>':'';
    return '<div class="slp-icon-row">'+cal+share+dir+'</div>';
  }
  function renderRoom(r) {
    const planning=r.state==='planning', owner=r.is_owner, options=r.options||[];
    const selectedStop=r.selected_venue_id?options.find(o=>o.venue_id===r.selected_venue_id):null;
    const phase=planPhase(r), going=goingPeople(r);
    const tab=detailTab||'itinerary';
    let html='<section class="slp-detail-panel">';
    if(tab==='chat'){
      html+='<header class="slp-hero slp-hero--chat"><p class="slp-chat-line"><strong>'+E(r.name)+'</strong><span>'+E(friendlyWhen(r,selectedStop||options[0]))+'</span><span class="slp-status-chip">'+E(phaseLabel(phase))+'</span></p></header>';
    }else{
    html+='<header class="slp-hero"><p class="slp-hero-kicker"><span class="slp-status-chip">'+E(phaseLabel(phase))+'</span></p><h2>'+E(r.name)+'</h2><p class="slp-hero-when">'+E(friendlyWhen(r,selectedStop||options[0]))+'</p>';
    if(selectedStop)html+=venueCardMarkup(selectedStop);
    html+='<div class="slp-going" aria-label="Who is going">'+going.slice(0,6).map(p=>avatarMarkup(p.name,p.avatar)).join('')+'<span>'+E(going.length?going.map(p=>p.name).join(', '):'No one marked going yet')+'</span></div>';
    html+='<div class="slp-hero-action">'+primaryAction(r,selectedStop,phase)+'</div>'+secondaryActions(r,selectedStop||options[0]);
    if(phase==='locked'&&selectedStop){
      const place=selectedStop.reservation_provider&&selectedStop.reservation_provider!=='Website'&&selectedStop.reservation_provider!=='External site'?selectedStop.reservation_provider:'the venue';
      html+='<p class="slp-book-note">You’ll book on '+E(place)+'. Come back and tap “We’re booked” so your group knows.</p>';
      html+=reservationBlock(r,selectedStop);
    } else if(phase==='booked'&&selectedStop){
      const who=selectedStop.reservation_confirmed_by_name||'a member';
      const place=selectedStop.reservation_booked_provider||selectedStop.reservation_provider||'the venue';
      html+='<p class="slp-book-note">Booked by '+E(who)+' on '+E(place)+(selectedStop.reservation_code?' · '+E(selectedStop.reservation_code):'')+'</p>';
      if(reserveEdit===selectedStop.venue_id)html+=reservationBlock(r,selectedStop);
    }
    html+='</header>';
    }
    if(tab!=='chat'){
    if(!calendarDay(r.event_date)){
      const hint=owner?(planning?'Choose and save a date using Edit plan details.':'Reopen planning, then choose and save a date using Edit plan details.'):'Ask the plan owner to choose and save a date.';
      html+='<p class="sl-notice" id="slCalendarDateRequired">A confirmed plan date is required before exporting to calendar. '+hint+'</p>';
    }
    if(r.description)html+='<p class="slp-desc">'+E(r.description)+'</p>';
    if(owner&&planning&&validOwnerDetails(r,r.id))html+='<p>'+button('edit-room','Edit plan details','data-room="'+E(r.id)+'"',true)+'</p>';
    html+=renderEditor(r);
    }
    html+='<nav class="slp-detail-tabs" aria-label="Plan sections"><button type="button" class="slp-tab'+(tab==='itinerary'?' is-active':'')+'" data-act="detail-tab" data-tab="itinerary">Itinerary</button><button type="button" class="slp-tab'+(tab==='chat'?' is-active':'')+'" data-act="detail-tab" data-tab="chat">Chat</button><button type="button" class="slp-tab'+(tab==='people'?' is-active':'')+'" data-act="detail-tab" data-tab="people">People</button></nav>';
    html+='<div class="slp-tab-panel"'+(tab==='itinerary'?'':' hidden')+'>';
    html+=renderStops(r);
    html+='<section class="slp-mapwrap" aria-labelledby="slPlanMapTitle"><h3 id="slPlanMapTitle">Plan map</h3><div id="slPlanMap" class="slp-map" role="region" aria-label="Map of this plan’s stops"><p class="sl-muted slp-maploading">Loading map…</p></div><p id="slPlanMapNote" class="sl-muted" role="status"></p></section>';
    if(planning)html+='<form id="slVenueSearchForm" class="slp-search"><label for="slPlanVenueSearch">Add to this plan</label><div class="slp-searchrow"><select name="kind" aria-label="What to search"><option value="venue">Venues</option><option value="event">Events</option></select><input id="slPlanVenueSearch" type="search" minlength="2" maxlength="160" placeholder="Venue, event, city or neighborhood" required><button type="submit">Search</button></div></form><div id="slPlanVenueResults" aria-live="polite"></div>';
    if(r.review_prompt&&r.review_prompt.venue_id)html+='<section class="slp-review-prompt" aria-labelledby="slReviewPromptTitle"><h3 id="slReviewPromptTitle">After the night</h3><p>'+E(r.review_prompt.message)+'</p><button type="button" class="sl-secondary" data-review-venue data-venue-id="'+E(r.review_prompt.venue_id)+'">Write a review</button></section>';
    html+='</div>';
    html+='<div class="slp-tab-panel slp-chat-panel"'+(tab==='chat'?'':' hidden')+'>'+renderDiscussion(r)+'</div>';
    html+='<div class="slp-tab-panel"'+(tab==='people'?'':' hidden')+'>';
    html+=renderRsvpCard(r);
    html+='<div class="slp-roster-block"><h3>People</h3><ul class="slp-roster">';
    html+='<li class="slp-member">'+avatarMarkup(r.owner_name||'Host',r.owner_avatar_url)+'<span class="slp-member-name">'+E(r.owner_name||'Plan owner')+' <span class="slp-host-tag">Host</span></span>'+rsvpBadge(r.owner_rsvp_status||'going')+'</li>';
    html+=(r.members||[]).map(m=>memberRow(m,owner)).join('')+'</ul></div>';
    if(owner&&planning)html+='<form id="slInviteFriend" class="slp-invite-form"><label for="slRoomFriend">Invite an accepted friend</label><select id="slRoomFriend" required><option value="">Choose a friend</option>'+friends.filter(f=>!(r.members||[]).some(m=>m.id===f.id&&['accepted','pending'].includes(m.status))).map(f=>'<option value="'+E(f.id)+'">'+E(f.display_name||f.username)+' (@'+E(f.username)+')</option>').join('')+'</select><button type="submit">Send invitation</button>'+(friendsMore?button('more-friends','Load more friends','',true):'')+'</form>';
    html+='<h3>Friends</h3><ul id="slAcceptedFriends">'+(friends.length?friends.map(x=>'<li>'+E(x.display_name||x.username)+'</li>').join(''):'<li>No accepted friends yet.</li>')+'</ul>';
    html+=renderShare(r);
    html+='<div class="sl-row">'+(owner?(r.state==='confirmed'||r.state==='cancelled'?button('state','Reopen planning','data-state="planning"',true):button('state','Cancel plan','data-state="cancelled"',true))+button('delete-room','Delete plan','',true):button('leave-room','Leave plan','',true))+'</div>';
    if(rooms.length>1)html+='<details class="slp-other-plans"><summary>Your other plans</summary>'+rooms.filter(x=>x.id!==r.id).map(x=>button('open-room',x.name,'data-room="'+E(x.id)+'"',true)).join('')+'</details>';
    html+='</div></section>';
    return html;
  }
  function fmtTime(t){const m=/^(\d{2}):(\d{2})/.exec(t||'');if(!m)return '';let h=+m[1];const ap=h>=12?'PM':'AM';h=h%12||12;return h+':'+m[2]+' '+ap;}
  function fmtDay(d){const x=new Date(String(d||'').slice(0,10)+'T12:00:00Z');return Number.isFinite(x.getTime())?x.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}):'';}
  function isReserved(o){return !!o&&o.reservation_status==='reserved';}
  function reservationDetails(o){
    const bits=[];
    if(o.reservation_booked_provider)bits.push(E(o.reservation_booked_provider));
    if(o.reservation_time)bits.push(E(fmtTime(o.reservation_time)));
    if(o.reservation_party_size)bits.push('Party of '+E(String(Number(o.reservation_party_size))));
    if(o.reservation_code)bits.push('Conf #'+E(o.reservation_code));
    return bits.join(' · ');
  }
  function reservationBlock(r,o){
    if(o.reservation_tracking_available===false||r.state==='cancelled')return '';
    const v='data-venue="'+E(o.venue_id)+'"',name=E(o.name),reserved=isReserved(o),editing=reserveEdit===o.venue_id;
    let h='<div class="slp-resv'+(reserved?' slp-resv--done':'')+'">';
    if(reserved){
      const details=reservationDetails(o);
      if(r.state==='planning'&&details)h+='<div class="slp-resv-row"><span class="slp-resv-details">'+details+'</span></div>';
      if(!editing&&r.state==='planning')h+='<div class="slp-resv-actions">'+button('edit-reservation','Edit',v+' aria-label="Edit reservation details for '+name+'"',true)+button('clear-reservation','Clear',v+' aria-label="Clear reservation for '+name+'"',true)+'</div>';
    } else if(!editing){
      h+='<div class="slp-resv-actions">'+button('mark-reserved','We’re booked',v+' aria-label="Mark '+name+' as booked" aria-expanded="false"',true)+'</div>';
    }
    if(editing){
      const time=reserved&&o.reservation_time?o.reservation_time:(o.start_time||'');
      const provDefault=reserved?(o.reservation_booked_provider||''):(o.reservation_provider&&o.reservation_provider!=='Website'&&o.reservation_provider!=='External site'?o.reservation_provider:'');
      const id='slResv-'+E(o.venue_id);
      h+='<form class="slp-resv-form" data-venue="'+E(o.venue_id)+'" aria-label="'+E((reserved?'Edit reservation for ':'Mark ')+o.name+(reserved?'':' as reserved'))+'">'
        +'<div class="slp-resv-grid">'
        +'<div><label for="'+id+'-code">Confirmation note <span class="sl-muted">(optional)</span></label><input id="'+id+'-code" name="confirmation_code" maxlength="64" autocomplete="off" value="'+E(reserved?o.reservation_code||'':'')+'" placeholder="Confirmation number or short note"></div>'
        +'<div><label for="'+id+'-time">Reservation time <span class="sl-muted">(optional)</span></label><input id="'+id+'-time" name="reservation_time" type="time" value="'+E(String(time).slice(0,5))+'"></div>'
        +'<div><label for="'+id+'-party">Party size <span class="sl-muted">(optional)</span></label><input id="'+id+'-party" name="party_size" type="number" inputmode="numeric" min="1" max="99" step="1" value="'+E(reserved&&o.reservation_party_size?String(o.reservation_party_size):'')+'"></div>'
        +'<div><label for="'+id+'-prov">Booked with <span class="sl-muted">(optional)</span></label><input id="'+id+'-prov" name="provider" maxlength="40" autocomplete="off" value="'+E(provDefault)+'" placeholder="Resy, OpenTable, by phone…"></div>'
        +'</div>'
        +'<div class="sl-row"><button type="submit">'+(reserved?'Save changes':'We’re booked')+'</button>'+button('cancel-reservation','Cancel',v,true)+'</div></form>';
    }
    return h+'</div>';
  }
  function stopMarkup(r,o,i,n) {
    const owner=r.is_owner===true,planning=r.state==='planning',v='data-venue="'+E(o.venue_id)+'"',name=E(o.name);
    const editing=stopEdit===o.venue_id&&owner&&planning;
    const eventChip=o.event_id&&o.event_title?'<a class="slp-chip slp-event slp-event-link" href="/events/'+enc(o.event_id)+'">Event: '+E(o.event_title)+(o.event_date?' · '+E(fmtDay(o.event_date)):'')+' ↗</a>':'';
    const chips=(o.start_time?'<span class="slp-chip slp-time">'+E(fmtTime(o.start_time))+'</span>':'')+eventChip;
    const reserveBtn=reserveButtonMarkup(o,false);
    const directions=o.directions_url?'<a href="'+E(o.directions_url)+'" target="_blank" rel="noopener noreferrer">Directions</a>':'';
    const phone=o.reservation_phone?'<a href="tel:'+E(o.reservation_phone)+'">Call</a>':'';
    const bookedActions=!planning&&isReserved(o)?button('edit-reservation','Edit booking',v+' aria-label="Edit reservation details for '+name+'"',true)+button('clear-reservation','Clear booking',v+' aria-label="Clear reservation for '+name+'"',true):'';
    let h='<li class="sl-item slp-stop" data-stop="'+E(o.venue_id)+'"><div class="slp-stophead"><span class="slp-num" aria-hidden="true">'+(i+1)+'</span><div class="slp-stopmain"><div class="slp-stop-top"><h4>'+name+'</h4><div class="slp-stop-cta">'+reserveBtn+'<details class="slp-more"><summary aria-label="More actions for '+name+'">⋯</summary><div class="slp-more-menu">'+directions+phone+button('venue-detail','Details',v+' aria-label="Details for '+name+'"',true)+bookedActions+'</div></details></div></div><p class="sl-muted">'+E([o.type,o.neighborhood].filter(Boolean).join(' · '))+'</p>'+(chips?'<p class="slp-chips">'+chips+'</p>':'')+(o.note?'<p class="slp-note">'+E(o.note)+'</p>':'')+'</div></div>';
    if(o.event_id&&o.event_title){
      const curEv=o.my_event_rsvp||null;
      const evBtns=[{key:'going',label:'Going'},{key:'interested',label:'Interested'},{key:'not_going',label:'Not going'}];
      h+='<div class="slp-event-rsvp-row"><span class="slp-event-rsvp-label">Event RSVP</span><div class="slp-event-rsvp-pills" role="group" aria-label="Event RSVP for '+E(o.event_title)+'">'+evBtns.map(eb=>'<button type="button" class="slp-ev-pill'+(curEv===eb.key?' is-active':'')+'" data-act="event-rsvp" data-event="'+E(o.event_id)+'" data-venue="'+E(o.venue_id)+'" data-status="'+eb.key+'" aria-pressed="'+(curEv===eb.key)+'">'+eb.label+'</button>').join('')+'</div></div>';
    }
    if(planning)h+=reservationBlock(r,o);
    if(planning)h+='<p class="slp-vote-tally">'+Number(o.yes_count||0)+' yes · '+Number(o.maybe_count||0)+' maybe · '+Number(o.no_count||0)+' no</p>';
    if(editing)h+='<form id="slStopForm" class="slp-stopform" data-venue="'+E(o.venue_id)+'"><label for="slStopTime">Start time (optional)</label><input id="slStopTime" name="start_time" type="time" value="'+E(o.start_time||'')+'"><label for="slStopNote">Note (optional)</label><input id="slStopNote" name="note" maxlength="280" value="'+E(o.note||'')+'" placeholder="Reserve under Sam, meet at the bar"><div class="sl-row"><button type="submit">Save stop</button>'+button('cancel-stop','Cancel','',true)+'</div></form>';
    if(planning&&o.is_active)h+='<div class="sl-row">'+['yes','maybe','no'].map(choice=>'<button type="button" class="sl-secondary" data-act="vote" '+v+' data-choice="'+choice+'" aria-pressed="'+(o.my_vote===choice)+'">'+choice[0].toUpperCase()+choice.slice(1)+'</button>').join('')+(o.my_vote?button('vote','Clear vote',v+' data-choice="clear"',true):'')+'</div>';
    else if(!o.is_active)h+='<p>Venue unavailable for new votes.</p>';
    if(owner&&planning)h+='<div class="sl-row slp-tools">'+button('move-up','↑ Move up',v+(i===0?' disabled':'')+' aria-label="Move '+name+' up"',true)+button('move-down','↓ Move down',v+(i===n-1?' disabled':'')+' aria-label="Move '+name+' down"',true)+button('edit-stop','Time & note',v+' aria-label="Edit time and note for '+name+'"',true)+(o.is_active?button('decide','Select for the group',v):'')+button('remove-option','Remove',v+' aria-label="Remove '+name+' from the plan"',true)+'</div>';
    return h+'</li>';
  }
  function renderStops(r) {
    const options=r.options||[],planning=r.state==='planning';
    let h='<section class="slp-itinerary" aria-labelledby="slItinTitle"><h3 id="slItinTitle">Itinerary <span class="slp-count">'+options.length+' stop'+(options.length===1?'':'s')+'</span></h3>';
    if(!options.length)return h+'<div class="slp-empty"><p><strong>No stops yet.</strong></p><p>'+(planning?'Search venues or events below, or tap a pin on the map, to build the night.':'This plan has no stops.')+'</p></div></section>';
    h+='<p class="sl-muted">Stops are listed in the order you will visit them.'+(r.is_owner&&planning?' Use the arrows to reorder.':'')+'</p><ol class="slp-stops">'+options.map((o,i)=>stopMarkup(r,o,i,options.length)).join('')+'</ol></section>';
    return h;
  }
  function planLink(r){return location.origin+'/plan-with-friends?room_id='+encodeURIComponent(r.id);}
  function planText(r){
    const lines=[r.name+(r.event_date?' — '+fmtDay(r.event_date):'')];
    (r.options||[]).forEach((o,i)=>lines.push((i+1)+'. '+(o.start_time?fmtTime(o.start_time)+' ':'')+o.name+(o.neighborhood?' ('+o.neighborhood+')':'')+(o.event_title?' — '+o.event_title:'')));
    lines.push('Planned on SceneLink. This is not a reservation.');return lines.join('\n');
  }
  function chatTime(value) {
    const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
    return d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
  }
  function chatItem(c) {
    const name=c.display_name||c.username||'Member';
    const mine=meId&&c.user_id===meId;
    return '<article class="slp-chat-item'+(mine?' slp-chat-item--mine':'')+'">'+(mine?'':avatarMarkup(name,c.avatar_url))+'<div class="slp-chat-bubble"><p class="slp-chat-meta"><strong>'+E(mine?'You':name)+'</strong>'+(c.created_at?' <time>'+E(chatTime(c.created_at))+'</time>':'')+'</p><p>'+E(c.body)+'</p></div></article>';
  }
  function chatDayLabel(value){
    const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
    const today=new Date();
    if(d.toDateString()===today.toDateString())return 'Today';
    const yest=new Date(today);yest.setDate(today.getDate()-1);
    if(d.toDateString()===yest.toDateString())return 'Yesterday';
    return d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
  }
  function chatLogMarkup(comments) {
    if(!comments.length)return '<div class="slp-chat-empty"><p><strong>No messages yet.</strong></p><p>Say hello and share the plan for tonight.</p></div>';
    let last='';
    return comments.map(c=>{
      const day=chatDayLabel(c.created_at);
      const sep=day&&day!==last?'<p class="slp-chat-day">'+E(day)+'</p>':'';
      if(day)last=day;
      return sep+chatItem(c);
    }).join('');
  }
  function scrollChatLog() {
    const log=document.getElementById('slPlanChatLog');
    if(!log)return;
    log.scrollTop=log.scrollHeight;
  }
  function renderDiscussion(r) {
    const comments=Array.isArray(r.comments)?r.comments:[];
    const typing=(r.typing||[]).map(x=>x.display_name||x.username).filter(Boolean);
    let h='<section class="slp-chat" aria-labelledby="slPlanChatTitle"><h3 id="slPlanChatTitle" class="slp-sr">Chat</h3><div id="slPlanChatLog" class="slp-chat-log" aria-live="polite">';
    h+=chatLogMarkup(comments);
    h+='</div><p id="slPlanTyping" class="slp-chat-typing sl-muted" role="status">'+(typing.length?E(typing.join(', '))+' typing…':'')+'</p>';
    if(r.state!=='cancelled')h+='<form id="slPlanCommentForm" class="slp-chat-composer"><label class="slp-sr" for="slPlanComment">Message</label><input id="slPlanComment" maxlength="1000" required placeholder="Message the group"><button type="submit">Send</button></form>';
    return h+'</section>';
  }
  function renderShare(r) {
    const link=planLink(r);
    const send='<form id="slSharePlanMessage"><label for="slShareFriend">Send the link in a message</label><select id="slShareFriend" required><option value="">Choose a friend</option>'+friends.map(f=>'<option value="'+E(f.id)+'">'+E(f.display_name||f.username)+'</option>').join('')+'</select><p class="sl-muted">The link does not let someone in. If you own the plan and they are not invited yet, this also sends an invitation they can accept or decline.</p><button type="submit">Send in a message</button></form>';
    const invite=r.is_owner?button('make-invite-link','Create invite link for non-members','',true):'';
    return '<section class="slp-share" aria-labelledby="slShareTitle"><h3 id="slShareTitle">Share this plan</h3><p class="sl-muted">Opening a share link never joins automatically.</p><div class="slp-searchrow"><input id="slPlanLink" readonly aria-label="Plan link" value="'+E(link)+'" onfocus="this.select()">'+button('copy-link','Copy link','',true)+invite+'</div><p id="slInviteLinkOut" class="sl-muted"></p>'+send+'<div class="sl-row">'+button('export-ics','Download .ics calendar','',true)+button('copy-itinerary','Copy itinerary as text','',true)+(navigator.share?button('share-native','Share…','',true):'')+'</div><p id="slShareStatus" class="sl-muted" role="status"></p></section>';
  }
  // Keep the address bar on the open plan so reload, back and a copied URL return to it.
  function syncUrl(id){try{const u=new URL(location.href);if(id)u.searchParams.set('room_id',id);else u.searchParams.delete('room_id');history.replaceState(null,'',u.pathname+u.search+u.hash);}catch(_){}}
  function paint(box,r) {
    box.hidden=false;box.innerHTML=renderRoom(r);host.classList.add('slp-has-room');document.body.classList.add('slp-plan-open');document.body.classList.toggle('slp-chat-open',(detailTab||'itinerary')==='chat');document.body.classList.toggle('sl-hide-concierge',(detailTab||'itinerary')==='chat');try{window.scrollTo(0,0);}catch(_){}const header=document.getElementById('slHeader');if(header){header.hidden=false;header.classList.remove('header-hidden');}syncUrl(r.id);if((detailTab||'itinerary')==='itinerary')mountPlanMap(r);scrollChatLog();
    if(pendingFocus){const el=box.querySelector(pendingFocus);pendingFocus=null;if(el&&!el.disabled)el.focus();}
  }
  function stopMarkers(r){return (r.options||[]).map((o,i)=>({o,i})).filter(x=>Number.isFinite(x.o.lat)&&Number.isFinite(x.o.lng));}
  async function mountPlanMap(r) {
    if(planMap){
      // Leaflet finishes a zoom transition 250 ms later and throws if the map was removed in between, so remove after it.
      const old=planMap;planMap=null;resultLayer=null;try{old.stop();old.closePopup();}catch(_){}
      setTimeout(()=>{try{old.remove();}catch(_){}},400);
    }
    const el=document.getElementById('slPlanMap'),note=document.getElementById('slPlanMapNote');if(!el)return;
    const stops=stopMarkers(r);
    try{await (window.SLMapCore?window.SLLeaflet.load():window.SLLeaflet.core());}catch(_){if(el.isConnected)el.innerHTML='<p class="sl-notice">The map could not load. Your stops are still listed above.</p>';return;}
    if(!el.isConnected||!window.L||!window.SLMapCore)return;
    const L=window.L,M=window.SLMapCore;el.innerHTML='';
    const map=L.map(el,{zoomControl:false,scrollWheelZoom:false,attributionControl:true}).setView([42.3601,-71.0589],12);planMap=map;
    M.decorate(L,map,{label:'Plan map'});
    const group=L.featureGroup().addTo(map);
    stops.forEach(({o,i})=>{
      const m=L.marker([o.lat,o.lng],{icon:M.pin(L,{category:'stop',stopNumber:i+1,selected:r.selected_venue_id===o.venue_id}),title:(i+1)+'. '+o.name,keyboard:true,alt:'Stop '+(i+1)+': '+o.name}).addTo(group);
      m.bindPopup(M.previewCard({name:o.name,kicker:'Stop '+(i+1)+(o.start_time?' · '+fmtTime(o.start_time):''),meta:[o.type,o.neighborhood].filter(Boolean).join(' · ')}),{closeButton:true,autoPanPadding:[24,24]});M.previewOnHover(m);
    });
    if(stops.length>1)L.polyline(stops.map(x=>[x.o.lat,x.o.lng]),{color:'#d4af37',weight:3,opacity:.75,dashArray:'6 8'}).addTo(map);
    resultLayer=L.layerGroup().addTo(map);
    if(stops.length)map.fitBounds(group.getBounds(),{padding:[36,36],maxZoom:15});
    if(note)note.textContent=stops.length?(stops.length<(r.options||[]).length?'Some stops have no map location and are not shown.':''):((r.options||[]).length?'These stops have no map location yet.':'Add stops to see them on the map.');
    setTimeout(()=>{if(planMap===map){try{map.invalidateSize();}catch(_){}}},250);
    if(searchHits.length)plotHits(searchHits);
  }
  function plotHits(hits) {
    searchHits=hits;if(!planMap||!resultLayer||!window.L)return;
    const L=window.L,M=window.SLMapCore;resultLayer.clearLayers();const pts=[];
    const have=new Set(((detail&&detail.options)||[]).map(o=>o.venue_id));
    hits.filter(h=>Number.isFinite(h.lat)&&Number.isFinite(h.lng)&&!(h.kind==='venue'&&have.has(h.venue_id))).forEach(h=>{
      const popup=document.createElement('div');popup.innerHTML=M.previewCard({name:h.name,kicker:h.kind==='event'?'Event':'Venue',meta:h.meta});
      const add=document.createElement('button');add.type='button';add.className='slmc-cta slp-popadd';add.dataset.act='add-option';add.dataset.venue=h.venue_id;if(h.event_id)add.dataset.event=h.event_id;add.textContent='Add to plan';popup.querySelector('.slmc-card-body').appendChild(add);
      const m=L.marker([h.lat,h.lng],{icon:M.pin(L,{category:M.categoryOf(h.item||{}),picked:true,badge:'+'}),title:h.name,alt:'Search result: '+h.name}).addTo(resultLayer);m.bindPopup(popup);M.previewOnHover(m);pts.push([h.lat,h.lng]);
    });
    if(pts.length){const keep=stopMarkers(detail||{options:[]}).map(x=>[x.o.lat,x.o.lng]);try{planMap.fitBounds(L.latLngBounds(pts.concat(keep)),{padding:[36,36],maxZoom:15});}catch(_){}}
  }
  function renderWorkspace() {
    const content=document.getElementById('slPlanContent');if(!content)return;
    const tabs='<nav class="slp-tabs" aria-label="Plans sections"><button type="button" class="slp-tab'+(activeTab==='plans'?' is-active':'')+'" data-act="switch-tab" data-tab="plans" aria-pressed="'+(activeTab==='plans')+'">Group Plans <span class="slp-tab-count">'+rooms.length+'</span></button><button type="button" class="slp-tab'+(activeTab==='rsvps'?' is-active':'')+'" data-act="switch-tab" data-tab="rsvps" aria-pressed="'+(activeTab==='rsvps')+'">Event RSVPs <span class="slp-tab-count">'+eventRsvps.length+'</span></button></nav>';
    if(activeTab==='rsvps'){content.innerHTML=tabs+renderEventRsvpsPanel();return;}
    if(activeTab==='rsvps'){content.innerHTML=tabs+renderEventRsvpsPanel();return;}
    if(selected){
      content.innerHTML='<p class="slp-back"><button type="button" class="slp-back-link" data-act="back-to-plans">‹ Plans</button></p><div id="slRoomDetail"><section class="sl-panel"><h2>Opening plan</h2></section></div>';
      return;
    }
    const listMarkup=rooms.map(x=>{
      const goingBadge=typeof x.going_count==='number'?'<span class="slp-pill-mini">'+x.going_count+' Going</span>':'';
      const myBadge=x.my_rsvp?rsvpBadge(x.my_rsvp):'';
      const when=dateValue(x)?fmtDay(dateValue(x)):'No date';
      return '<article class="sl-item slp-plan-card"><div class="slp-plan-card-top"><strong>'+E(x.name)+'</strong>'+goingBadge+'</div><p class="sl-muted">'+E(when)+' · '+E(phaseLabel(x.plan_status|| (x.state==='confirmed'?'locked':x.state==='cancelled'?'cancelled':'planning')))+'</p><div class="sl-row slp-plan-card-foot">'+button('open-room','Open','data-room="'+E(x.id)+'"')+myBadge+'</div></article>';
    }).join('');
    content.innerHTML=tabs+'<div id="slRoomDetail" hidden></div><section class="sl-panel"><h2>Your plans</h2>'+listMarkup+(!rooms.length?'<p>No private plans yet.</p>':'')+(loadMore?button('more-rooms','Load more plans','',true):'')+'</section><section class="sl-panel"><h2>Create a plan</h2><form id="slCreateRoom"><label for="slRoomName">Plan name</label><input id="slRoomName" required maxlength="100" placeholder="Friday dinner"><label for="slRoomDate">Date (optional)</label><input id="slRoomDate" type="date"><label for="slRoomDescription">Notes (optional)</label><textarea id="slRoomDescription" maxlength="1000"></textarea>'+((carriedVenue||carriedEvent)?carriedMarkup():'')+'<p><button type="submit">Create plan</button></p></form></section><section class="sl-panel"><h2>Invitations</h2>'+(lastInv.length?lastInv.map(x=>'<article class="sl-item"><strong>'+E(x.name)+'</strong><p>From '+E(x.owner_name)+'</p><div class="sl-row">'+button('accept-invite','Accept','data-room="'+E(x.id)+'"')+button('decline-invite','Decline','data-room="'+E(x.id)+'"',true)+'</div></article>').join(''):'<p>No pending invitations.</p>')+'</section><section class="sl-panel"><h2>Friends</h2><form id="slFriendSearchForm"><label for="slFriendSearch">Find a person by name or username</label><input type="search" id="slFriendSearch" minlength="2" maxlength="80" required autocomplete="off"><p><button type="submit">Find people</button></p></form><div id="slFriendResults" aria-live="polite"></div><h3>Friend requests</h3>'+renderRequests(lastRequests)+'<h3>Accepted friends</h3>'+(friends.length?'<ul id="slAcceptedFriends">'+friends.map(x=>'<li><a href="/profile?user='+enc(x.username||x.id)+'">'+E(x.display_name||x.username)+'</a> (@'+E(x.username)+')</li>').join('')+'</ul>':'<ul id="slAcceptedFriends"></ul><p>No accepted friends yet. Search above and choose the person before sending a request.</p>')+(friendsMore?button('more-friends','Load more friends','',true):'')+'</section><section class="sl-panel"><h2>Saved itineraries</h2><p>Open a saved itinerary to see its stops.</p>'+button('legacy','Load saved itineraries','',true)+'<div id="slLegacyPlans"></div></section>';
    const create=document.getElementById('slCreateRoom');if(create){create.querySelector('#slRoomName').value=createDraft.name;create.querySelector('#slRoomDescription').value=createDraft.description;create.querySelector('#slRoomDate').value=createDraft.date;}
    if(carriedVenue||carriedEvent){loadCarriedVenue();const name=document.getElementById('slRoomName');if(name&&!name.value&&!createDraft.name&&carriedVenue&&carriedVenue.name){name.value=('Night at '+carriedVenue.name).slice(0,100);createDraft.name=name.value;}}
  }
  async function load(append) {
    const create=document.getElementById('slCreateRoom');if(create&&accountSession===C.token())createDraft={name:create.querySelector('#slRoomName').value,description:create.querySelector('#slRoomDescription').value,date:create.querySelector('#slRoomDate').value};
    const seq=++generation; detail=null;managed=null;host.classList.remove('slp-has-room');document.body.classList.remove('slp-plan-open','slp-chat-open');
    if(!C.token()){
      rooms=[];friends=[];eventRsvps=[];selected=null;skeleton();rememberHandoff();
      if(requestedInvite){
        document.body.classList.add('slp-invite-open');
        document.getElementById('slPlanContent').innerHTML='<section class="sl-panel slp-invite-landing" id="slInviteLanding"><p>Loading this plan invite…</p></section>';
        try{
          const preview=await C.request('/rooms/invite/'+enc(requestedInvite),{anonymous:true});
          const box=document.getElementById('slInviteLanding');
          if(box&&preview.invite)box.innerHTML=inviteLandingMarkup(preview.invite);
        }catch(err){const box=document.getElementById('slInviteLanding');if(box)box.innerHTML='<h2>Invite unavailable</h2><p>'+E(err.message||'This invite link is no longer available.')+'</p>'+button('login','Sign in / Sign up');}
        return;
      }
      if(requestedRoom){
        document.getElementById('slPlanContent').innerHTML='<section class="sl-panel"><h2>Open this plan</h2><p>Sign in to open the plan or accept an invitation. This link stays here after you sign up.</p>'+button('login','Sign in / Sign up')+' <a href="/explore">Browse venues</a></section>';
        return;
      }
      document.getElementById('slPlanContent').innerHTML='<section class="sl-panel"><h2>Make plans together</h2><p>Sign in to create a plan, find friends and respond to invitations. You can keep browsing without signing in.</p>'+((carriedVenue&&!carriedVenue.missing)||(carriedEvent&&!carriedEvent.missing)?carriedMarkup()+'<p class="sl-muted">Sign in to create the plan. This '+(carriedEvent?'event':'venue')+' will be Stop 1.</p>':'')+button('login','Sign in / Sign up')+' <a href="/explore">Browse venues</a></section>';
      if(carriedVenue||carriedEvent)loadCarriedVenue();
      return;
    }
    if(requestedRoom){selected=requestedRoom;requestedRoom=null;}
    if(!append){rooms=[];skeleton();document.getElementById('slPlanStatus').textContent='Loading your account plans…';}
    try {
      const [r,f,inv,requests,evMine,me] = await Promise.all([C.request('/rooms?limit=30&offset='+(append?rooms.length:0)),C.request('/friends?limit=100'),C.request('/rooms/invitations'),C.request('/friends/pending'),C.request('/events/rsvps/mine?limit=50').catch(()=>({rsvps:[]})),C.request('/users/me').catch(()=>null)]);
      if(me&&me.user&&me.user.id)meId=me.user.id;
      if(seq!==generation)return;
      if(!Array.isArray(r.rooms)||!Array.isArray(f.friends)||!Array.isArray(inv.invitations))throw new Error('The planning service returned an incomplete response.');
      rooms=append?rooms.concat(r.rooms.filter(x=>!rooms.some(old=>old.id===x.id))):r.rooms; friends=f.friends;friendsOffset=f.friends.length;friendsMore=f.has_more===true; loadMore=!!r.has_more;
      eventRsvps=Array.isArray(evMine&&evMine.rsvps)?evMine.rsvps:[];
      lastInv=inv.invitations;lastRequests=requests;
      renderWorkspace();
      status(notice);
      if(requestedInvite){
        try{
          const preview=await C.request('/rooms/invite/'+enc(requestedInvite));
          const box=document.getElementById('slRoomDetail');
          if(box)box.hidden=false;
          if(box&&preview.invite){
            if(preview.invite.membership==='accepted'){selected=null;status('You are already in this plan.');}
            else if(preview.invite.membership==='pending'){
              box.innerHTML='<section class="sl-panel"><h2>Plan invite</h2><p><strong>'+E(preview.invite.name)+'</strong></p><p>From '+E(preview.invite.owner_name||'the organizer')+'</p><p>Accept to join this plan.</p>'+button('accept-invite','Join this plan','data-room="'+E(preview.invite.room_id||'')+'"')+'</section>';
            }else{
              box.innerHTML='<section class="sl-panel"><h2>Plan invite</h2><p><strong>'+E(preview.invite.name)+'</strong></p><p>From '+E(preview.invite.owner_name||'the organizer')+'</p><p>Opening this link does not join the plan. Ask to join and the organizer can invite you.</p>'+button('request-join','Ask to join','data-invite="'+E(requestedInvite)+'"')+'</section>';
            }
          }
        }catch(err){status(err.message||'Invite unavailable');}
      }
      if(activeTab==='plans'){
        const invitation=inv.invitations.find(x=>x.id===selected);
        if(invitation){const inviteBox=document.getElementById('slRoomDetail');if(inviteBox)inviteBox.hidden=false;inviteBox.innerHTML='<section class="sl-panel"><h2>Private plan invitation</h2><p>'+E(invitation.name)+'</p><p>From '+E(invitation.owner_name)+'</p><p>Accept to join and view this private plan. Opening this link does not join automatically.</p><div class="sl-row">'+button('accept-invite','Accept','data-room="'+E(invitation.id)+'"')+button('decline-invite','Decline','data-room="'+E(invitation.id)+'"',true)+'</div></section>';}
        else if(selected)await openRoom(selected);
        else syncUrl(null);
      }
    }catch(e){if(seq!==generation)return;status(e.message);document.getElementById('slPlanContent').innerHTML='<section class="sl-panel"><h2>Planning unavailable</h2><p>Your saved plans have not been replaced with local or sample data.</p>'+button('reload','Retry')+'</section>';}
  }
  function renderRequests(data){const incoming=data.incoming||[],outgoing=data.outgoing||[];return incoming.map(x=>'<article class="sl-item"><strong>'+E(x.display_name||x.username)+'</strong> (@'+E(x.username)+')<div class="sl-row">'+button('accept-friend','Accept request','data-friendship="'+E(x.friendship_id)+'"')+button('decline-friend','Decline','data-friendship="'+E(x.friendship_id)+'"',true)+'</div></article>').join('')+outgoing.map(x=>'<p>Request pending: '+E(x.display_name||x.username)+'</p>').join('')+(!incoming.length&&!outgoing.length?'<p>No pending friend requests.</p>':'');}
  async function openRoom(id) {
    if(selected!==id){searchHits=[];stopEdit=null;reserveEdit=null;}
    selected=id;detail=null;managed=null;const seq=++generation,session=C.token(),box=document.getElementById('slRoomDetail');if(!box)return;
    box.textContent='Loading selected plan…';
    try {
      const data=await C.request('/rooms/'+enc(id));if(!currentView(seq,session))return;
      if(!data.room||data.room.id!==id)throw new Error('Plan response incomplete.');detail=data.room;
      try{const chat=await C.request('/rooms/'+enc(id)+'/comments');if(currentView(seq,session)){detail.comments=chat.comments||[];detail.typing=chat.typing||[];detail.seen=chat.seen||[];await C.request('/rooms/'+enc(id)+'/comments/seen',{method:'POST',body:{}}).catch(()=>{});}}catch(_){detail.comments=[];}
      paint(box,detail);startChatPoll(id);
    } catch(e) {
      if(!currentView(seq,session))return;
      if(e.status===403||e.status===404){
        try{await openManagement(id,seq,session);return;}catch(_){if(!currentView(seq,session))return;}
      }
      detail=null;managed=null;box.innerHTML='<section class="sl-panel"><h2>Plan unavailable</h2><p>'+E(e.message)+'</p>'+button('refresh-room','Retry','data-room="'+E(id)+'"',true)+'</section>';
    }
  }
  async function perform(buttonEl,fn,message){if(busy)return;busy=true;const epoch=C.token(),op=++operationSerial;buttonEl.disabled=true;try{const r=await fn();if(r && r.ok===false)throw new Error(r.error||'Change not saved');if(epoch!==C.token())return;status(message);await load();}catch(e){if(epoch!==C.token())return;status(e.message);if(e.status===409||e.status===428){if(selected)await openRoom(selected);}if(e.status===401)auth();}finally{if(op===operationSerial&&epoch===C.token()){busy=false;if(buttonEl.isConnected)buttonEl.disabled=false;}}}
  const mutate=(path,method,body)=>C.once(method+path,async()=>{const d=await C.request(path,{method,body});if(d.ok!==true)throw new Error('The service did not confirm this change. Refresh before retrying.');return d;});
  host.addEventListener('click',async e=>{
    const b=e.target.closest('[data-act]');if(!b)return;const session=C.token();const act=b.dataset.act,rid=b.dataset.room||selected,vid=b.dataset.venue,evId=b.dataset.event;
    if(act==='reserve-click'){
      if(vid&&window.SLTrack&&typeof window.SLTrack.track==='function'){
        window.SLTrack.track('website_click',{venue_id:vid});
        if(typeof window.SLTrack.flush==='function')window.SLTrack.flush();
      }
      return;
    }
    if(act==='back-to-plans'){selected=null;detail=null;detailTab='itinerary';document.body.classList.remove('slp-chat-open','sl-hide-concierge','slp-plan-open');syncUrl(null);renderWorkspace();return;}
    if(act==='detail-tab'){detailTab=b.dataset.tab||'itinerary';if(detail)paint(document.getElementById('slRoomDetail'),detail);return;}
    if(act==='focus-vote'){detailTab='itinerary';if(detail)paint(document.getElementById('slRoomDetail'),detail);const vote=document.querySelector('[data-act="vote"]');if(vote)vote.focus();return;}
    if(act==='switch-tab'){
      const next=b.dataset.tab==='rsvps'?'rsvps':'plans';
      if(next===activeTab)return;
      activeTab=next;renderWorkspace();
      if(activeTab==='plans'&&selected)await openRoom(selected);
      return;
    }
    if(act==='export-ics'){
      const r=detail;if(!r||r.id!==rid)return;
      if(!calendarDay(r.event_date)){status(CALENDAR_DATE_REQUIRED);return;}
      const ics=buildClientIcs(r);
      const slug=String(r.name||'scenelink-plan').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,50)||'scenelink-plan';
      try{
        const blob=new Blob([ics],{type:'text/calendar;charset=utf-8'});
        const url=URL.createObjectURL(blob);
        const a=document.createElement('a');a.href=url;a.download=slug+'.ics';document.body.appendChild(a);a.click();a.remove();
        setTimeout(()=>{try{URL.revokeObjectURL(url);}catch(_){}},1000);
        status('Calendar file downloaded for '+r.name+'.');toast('Calendar file downloaded');
      }catch(_){status('Could not download calendar file on this device.');}
      return;
    }
    if(act==='request-join'){
      const token=b.dataset.invite;if(!token)return;
      try{await C.request('/rooms/invite/'+enc(token)+'/request',{method:'POST',body:{}});status('Join request sent. The organizer can invite you.');}
      catch(err){status(err.message||'Could not send the join request.');}
      return;
    }
    if(act==='make-invite-link'){
      const r=detail;if(!r||r.id!==rid)return;
      try{const d=await C.request('/rooms/'+enc(r.id)+'/invite-link',{method:'POST',body:{}});const url=location.origin+(d.link||'');const out=document.getElementById('slInviteLinkOut');if(out)out.textContent=url+' — opening this asks to join; it does not join automatically.';if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(url);status('Invite link ready. It does not join anyone automatically.');}
      catch(err){status(err.message||'Could not create an invite link.');}
      return;
    }
    if(act==='share-plan'){
      const r=detail;if(!r||r.id!==rid)return;
      const link=planLink(r),text=planText(r);
      try{
        if(navigator.share){await navigator.share({title:r.name,text,url:link});toast('Plan shared');return;}
        if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(link);toast('Plan link copied');status('Plan link copied.');return;}
        const i=document.getElementById('slPlanLink');if(i){i.select();if(document.execCommand('copy')){toast('Plan link copied');status('Plan link copied.');return;}}
        throw new Error('copy unavailable');
      }catch(err){if(err&&err.name==='AbortError')return;status('Could not share automatically. Copy the link in the Share section below.');}
      return;
    }
    if(act==='plan-rsvp'){
      const r=detail,nextSt=b.dataset.status;
      if(!r||r.id!==rid||!['going','maybe','declined'].includes(nextSt)||r.state==='cancelled')return;
      const prev={my_rsvp:r.my_rsvp,owner_rsvp_status:r.owner_rsvp_status,rsvp_summary:r.rsvp_summary?{...r.rsvp_summary}:null,members:(r.members||[]).map(m=>({...m}))};
      r.my_rsvp=nextSt;
      if(r.is_owner)r.owner_rsvp_status=nextSt;
      else{const meId=C.user&&C.user().id;(r.members||[]).forEach(m=>{if(meId&&m.id===meId)m.rsvp_status=nextSt;});}
      r.rsvp_summary=null;r.rsvp_summary=computeRsvpSummary(r);
      redrawRoom(rid,'[data-act="plan-rsvp"][data-status="'+nextSt+'"]');
      try{
        const res=await C.request('/rooms/'+enc(rid)+'/rsvp',{method:'PUT',body:{status:nextSt}});
        if(!currentAccount(session)||!detail||detail.id!==rid)return;
        if(res.revision)detail.revision=res.revision;
        if(res.my_rsvp)detail.my_rsvp=res.my_rsvp;
        if(res.owner_rsvp_status)detail.owner_rsvp_status=res.owner_rsvp_status;
        if(res.rsvp_summary)detail.rsvp_summary=res.rsvp_summary;
        if(Array.isArray(res.members))detail.members=res.members;
        const listed=rooms.find(x=>x.id===rid);
        if(listed){listed.my_rsvp=detail.my_rsvp;if(detail.rsvp_summary)listed.going_count=detail.rsvp_summary.going;}
        redrawRoom(rid,'[data-act="plan-rsvp"][data-status="'+nextSt+'"]');
        const label=nextSt==='going'?'Going':nextSt==='maybe'?'Maybe':'Can’t go';
        status('RSVP updated: '+label+'.');toast('RSVP updated: '+label);
      }catch(err){
        if(!currentAccount(session)||!detail||detail.id!==rid)return;
        detail.my_rsvp=prev.my_rsvp;detail.owner_rsvp_status=prev.owner_rsvp_status;detail.rsvp_summary=prev.rsvp_summary;detail.members=prev.members;
        redrawRoom(rid);status(err.message||'Could not update RSVP.');
      }
      return;
    }
    if(act==='event-rsvp'){
      const nextSt=b.dataset.status;
      if(!evId||!['going','interested','not_going'].includes(nextSt)||!detail||detail.id!==rid)return;
      const stop=(detail.options||[]).find(o=>o.event_id===evId&&(!vid||o.venue_id===vid));
      const prevSt=stop?stop.my_event_rsvp:null;
      if(stop){stop.my_event_rsvp=nextSt;redrawRoom(rid,'[data-act="event-rsvp"][data-event="'+evId+'"][data-status="'+nextSt+'"]');}
      try{
        const res=await C.request('/events/'+enc(evId)+'/rsvp',{method:'PUT',body:{status:nextSt}});
        if(!currentAccount(session))return;
        if(stop){stop.my_event_rsvp=res.my_rsvp||nextSt;stop.my_event_rsvp_revision=res.my_rsvp_revision??stop.my_event_rsvp_revision;redrawRoom(rid,'[data-act="event-rsvp"][data-event="'+evId+'"][data-status="'+nextSt+'"]');}
        const existing=eventRsvps.find(x=>x.event_id===evId);
        if(existing){existing.status=res.my_rsvp||nextSt;}
        else if(stop){eventRsvps.unshift({event_id:evId,status:res.my_rsvp||nextSt,event_available:true,title:stop.event_title,date:stop.event_date,start_time:stop.event_start_time,venue_id:stop.venue_id,venue_name:stop.name,neighborhood:stop.neighborhood});}
        const tabCnt=host.querySelector('[data-act="switch-tab"][data-tab="rsvps"] .slp-tab-count');if(tabCnt)tabCnt.textContent=String(eventRsvps.length);
        const label=nextSt==='going'?'Going':nextSt==='interested'?'Interested':'Not going';
        status('Event RSVP saved: '+label+'.');toast('Event RSVP saved: '+label);
      }catch(err){
        if(!currentAccount(session))return;
        if(stop&&detail&&detail.id===rid){stop.my_event_rsvp=prevSt;redrawRoom(rid);}
        status(err.message||'Could not update event RSVP.');
      }
      return;
    }
    if(act==='my-event-rsvp'){
      const nextSt=b.dataset.status;if(!evId||!['going','interested','not_going'].includes(nextSt))return;
      b.disabled=true;
      try{
        const res=await C.request('/events/'+enc(evId)+'/rsvp',{method:'PUT',body:{status:nextSt}});
        if(!currentAccount(session))return;
        const item=eventRsvps.find(x=>x.event_id===evId);if(item)item.status=res.my_rsvp||nextSt;
        renderWorkspace();toast('Event RSVP updated');
      }catch(err){if(currentAccount(session))status(err.message);}finally{if(b.isConnected)b.disabled=false;}
      return;
    }
    if(act==='remove-event-rsvp'){
      if(!evId)return;
      b.disabled=true;
      try{
        await C.request('/events/'+enc(evId)+'/rsvp',{method:'DELETE'});
        if(!currentAccount(session))return;
        eventRsvps=eventRsvps.filter(x=>x.event_id!==evId);
        renderWorkspace();toast('Event RSVP removed');
      }catch(err){if(currentAccount(session))status(err.message);}finally{if(b.isConnected)b.disabled=false;}
      return;
    }
    if(act==='drop-carried-venue'){carriedVenue=null;carriedEvent=null;dropCarriedFromUrl();const box=document.getElementById('slCarriedVenue');if(box)box.remove();status('Removed. The new plan will start with no stops.');return;}
    if(act==='signup'){if(window.SLAuthUI)window.SLAuthUI.open('signup');return;} if(act==='login'){auth();return;} if(act==='reload'){await load();return;}if(act==='more-rooms'){await load(true);return;}
    if(act==='more-friends'){if(friendsBusy)return;friendsBusy=true;const session=C.token();b.disabled=true;try{const data=await C.request('/friends?limit=100&offset='+friendsOffset);if(!currentAccount(session))return;if(!Array.isArray(data.friends))throw new Error('Friends response incomplete.');friends=[...new Map([...friends,...data.friends].map(f=>[f.id,f])).values()];friendsOffset+=data.friends.length;friendsMore=data.has_more===true;const select=document.getElementById('slRoomFriend');if(select&&detail){const old=select.value;select.innerHTML='<option value="">Choose a friend</option>'+friends.filter(f=>!(detail.members||[]).some(m=>m.id===f.id&&['accepted','pending'].includes(m.status))).map(f=>'<option value="'+E(f.id)+'">'+E(f.display_name||f.username)+' (@'+E(f.username)+')</option>').join('');select.value=old;}const list=document.getElementById('slAcceptedFriends');if(list)list.innerHTML=friends.map(f=>'<li><a href="/profile?user='+enc(f.username||f.id)+'">'+E(f.display_name||f.username)+'</a> (@'+E(f.username)+')</li>').join('');if(!friendsMore)host.querySelectorAll('[data-act="more-friends"]').forEach(el=>el.remove());status('Additional friends loaded for invitations.');}catch(error){if(currentAccount(session))status(error.message);}finally{if(currentAccount(session)){friendsBusy=false;if(b.isConnected)b.disabled=false;}}return;}if(act==='open-room'||act==='refresh-room'){await openRoom(rid);return;}
    if(act==='refresh-management'){
      const seq=++generation,session=C.token();detail=null;managed=null;
      try{await openManagement(rid,seq,session);}catch(e){if(currentView(seq,session)){const box=document.getElementById('slRoomDetail');if(box)box.innerHTML='<section class="sl-panel"><h2>Owner management unavailable</h2><p>Refresh the plan to check your current access.</p>'+button('refresh-room','Retry','data-room="'+E(rid)+'"',true)+'</section>';}}return;
    }
    if(act==='edit-room'){if(validOwnerDetails(detail,rid)&&detail.state==='planning'){if(!drafts.has(rid))drafts.set(rid,newDraft(detail));redrawRoom(rid,'#slEditName');}return;}
    if(act==='cancel-edit'){if(drafts.get(rid)?.saving)return;drafts.delete(rid);redrawRoom(rid,'[data-act="edit-room"]');return;}
    if(act==='reload-edit'){await reloadDraft(rid);return;}
    if(act==='rebase-edit'){
      const d=drafts.get(rid);if(d&&!d.saving&&detail&&detail.id===rid&&detail.is_owner===true&&Number.isInteger(detail.revision)){d.revision=detail.revision;d.needsReview=false;d.message='Your draft is kept against the saved version shown above. Save when ready.';redrawRoom(rid,'#slEditName');}return;
    }
    if(act==='venue-detail'){window.SLVenueDetail.open(vid);return;}
    if(act==='copy-link'||act==='copy-itinerary'||act==='share-native'){
      const st=document.getElementById('slShareStatus'),r=detail;if(!r||r.id!==rid)return;
      const text=act==='copy-itinerary'?planText(r):planLink(r);
      try{
        if(act==='share-native'&&navigator.share){await navigator.share({title:r.name,text:planText(r),url:planLink(r)});if(st)st.textContent='Shared.';return;}
        if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(text);
        else{const i=document.getElementById('slPlanLink');if(!i||act!=='copy-link')throw new Error('copy unavailable');i.select();if(!document.execCommand('copy'))throw new Error('copy unavailable');}
        if(st)st.textContent=act==='copy-itinerary'?'Itinerary copied.':'Link copied.';
      }catch(err){if(err&&err.name==='AbortError')return;if(st)st.textContent=act==='copy-link'?'Could not copy automatically. Select the link above and copy it.':'Could not copy automatically on this device.';}
      return;
    }
    if(act==='mark-reserved'||act==='edit-reservation'){
      if(!detail||detail.id!==rid){status('Refresh the selected plan first.');return;}
      reserveEdit=vid;stopEdit=null;redrawRoom(rid,'#slResv-'+vid+'-code');return;
    }
    if(act==='cancel-reservation'){reserveEdit=null;redrawRoom(rid,'[data-act="mark-reserved"][data-venue="'+vid+'"],[data-act="edit-reservation"][data-venue="'+vid+'"]');return;}
    if(act==='clear-reservation'){
      if(!auth())return;
      if(!detail||detail.id!==rid){status('Refresh the selected plan first.');return;}
      if(!window.confirm('Clear the saved reservation details for this stop? This only removes the record in SceneLink; it does not cancel anything with the venue.'))return;
      reserveEdit=null;pendingFocus='[data-act="mark-reserved"][data-venue="'+vid+'"]';
      await perform(b,()=>mutate('/rooms/'+enc(rid)+'/options/'+enc(vid)+'/reservation','PUT',{reserved:false,revision:detail.revision}),'Reservation cleared for this stop.');
      return;
    }
    if(act==='edit-stop'){stopEdit=vid;reserveEdit=null;redrawRoom(rid,'#slStopTime');return;}
    if(act==='cancel-stop'){const was=stopEdit;stopEdit=null;redrawRoom(rid,'[data-act="edit-stop"][data-venue="'+was+'"]');return;}

    if (act === 'legacy') {
      const target = document.getElementById('slLegacyPlans');
      b.disabled = true;
      try {
        const data = await C.request('/plans');
        if (!currentAccount(session) || !target?.isConnected) return;
        if (!Array.isArray(data?.plans)) throw new Error('Couldn’t load your saved itineraries. Please try again.');
        target.innerHTML = data.plans.length
          ? data.plans.map(savedItineraryMarkup).join('')
          : '<p>No saved itineraries yet.</p>';
      } catch (err) {
        if (currentAccount(session) && target?.isConnected) status(err.message);
      } finally {
        if (b.isConnected) b.disabled = false;
      }
      return;
    }
    if(!auth())return;
    if(act==='request-friend'){await perform(b,async()=>{const d=await C.request('/friends/request',{method:'POST',body:{user_id:b.dataset.user}});if(!['pending','accepted'].includes(d.status))throw new Error('Friend request not confirmed');},'Friend relationship saved. Pending requests require the other person to accept.');return;}
    if(act==='accept-friend'||act==='decline-friend'){await perform(b,async()=>{const d=await C.request('/friends/'+(act==='accept-friend'?'accept':'decline'),{method:'POST',body:{friendship_id:b.dataset.friendship}});if(d.status!==(act==='accept-friend'?'accepted':'declined'))throw new Error('Response not confirmed');},act==='accept-friend'?'Friend request accepted. You can now invite this friend.':'Friend request declined.');return;}
    if(act==='accept-invite'||act==='decline-invite'){if(act==='accept-invite')selected=rid;else if(selected===rid)selected=null;await perform(b,()=>mutate('/rooms/'+enc(rid)+'/invitation','PUT',{response:act==='accept-invite'?'accepted':'declined'}),act==='accept-invite'?'Invitation accepted. You joined the private plan.':'Invitation declined.');return;}
    if(act==='remove-managed-member'||act==='cancel-managed-room'){
      if(!managed||managed.id!==rid){status('Refresh owner management before making this change.');return;}
      const path='/rooms/'+enc(rid);
      if(act==='remove-managed-member')await perform(b,()=>mutate(path+'/members/'+enc(b.dataset.user),'DELETE'),'Member removed from the plan. Their votes and access were removed; no friendship was restored.');
      else await perform(b,()=>mutate(path+'/state','PUT',{state:'cancelled',revision:managed.revision}),'Plan cancelled. This does not cancel any venue reservation or ticket.');
      return;
    }
    if(!detail||detail.id!==rid){status('Refresh the selected plan first.');return;}
    const path='/rooms/'+enc(rid);
    if(act==='add-option'){const ev=b.dataset.event;await perform(b,()=>mutate(path+'/options/'+enc(vid),'PUT',ev?{event_id:ev}:{}),ev?'Event added to this plan.':'Venue added to this plan.');}
    if(act==='move-up'||act==='move-down'){const ids=detail.options.map(o=>o.venue_id),i=ids.indexOf(vid),j=act==='move-up'?i-1:i+1;if(i<0||j<0||j>=ids.length)return;[ids[i],ids[j]]=[ids[j],ids[i]];pendingFocus='[data-act="'+act+'"][data-venue="'+vid+'"]:not([disabled])';await perform(b,()=>mutate(path+'/order','PUT',{venue_ids:ids,revision:detail.revision}),'Stop order saved. Stop '+(j+1)+' is now '+(detail.options[i]?.name||'moved')+'.');}
    if(act==='delete-room'){if(!window.confirm('Delete this plan for everyone? Its stops, votes and invitations are removed. This cannot be undone.'))return;await perform(b,async()=>{await mutate(path,'DELETE',{revision:detail.revision});drafts.delete(rid);if(selected===rid){selected=null;detail=null;generation++;}},'Plan deleted.');}

    if(act==='vote')await perform(b,()=>mutate(path+'/options/'+enc(vid)+'/vote','PUT',{choice:b.dataset.choice==='clear'?null:b.dataset.choice}),'Your vote was saved to this plan.');
    if(act==='decide')await perform(b,()=>mutate(path+'/decision','PUT',{venue_id:vid,revision:detail.revision}),'Group venue selected. No reservation has been made.');
    if(act==='remove-option')await perform(b,()=>mutate(path+'/options/'+enc(vid),'DELETE',{revision:detail.revision}),'Venue option removed.');
    if(act==='remove-member')await perform(b,()=>mutate(path+'/members/'+enc(b.dataset.user),'DELETE'),'Member or invitation removed.');
    if(act==='cancel-room'||act==='reopen-room')await perform(b,()=>mutate(path+'/state','PUT',{state:act==='cancel-room'?'cancelled':'planning',revision:detail.revision}),act==='cancel-room'?'Plan cancelled. This does not cancel any external booking.':'Plan reopened.');
    if(act==='leave-room')await perform(b,async()=>{const me=await C.request('/users/me');if(!currentAccount(session))return;await mutate(path+'/members/'+enc(me.user.id),'DELETE');if(!currentAccount(session))return;drafts.delete(rid);if(selected===rid){selected=null;detail=null;generation++;}},'You left this plan.');
  });
  host.addEventListener('submit',async e=>{
    const form=e.target;if(!form.matches('form'))return;e.preventDefault();if(!auth())return;const session=C.token();const b=form.querySelector('button[type=submit]'),seq=++searchGeneration;
    if(form.id==='slEditRoom'){await saveDraft(form);return;}
    if(form.id==='slCreateRoom'){
      const view=generation;const carried=carriedVenue&&!carriedVenue.missing?carriedVenue:null;const body={name:form.querySelector('#slRoomName').value.trim(),description:form.querySelector('#slRoomDescription').value.trim(),event_date:form.querySelector('#slRoomDate').value||null};
      if(carried&&carried.id)body.venue_id=carried.id;
      const signature=JSON.stringify(body);if(signature!==pendingBody){pendingId=crypto.randomUUID();pendingBody=signature;}body.client_id=pendingId;
      await perform(b,async()=>{const d=await C.request('/rooms',{method:'POST',body});if(!currentAccount(session))return;if(!d.room||!d.room.id)throw new Error('Plan creation was not confirmed');if(carried){const stops=Array.isArray(d.room.options)?d.room.options:[];if(!stops.some(o=>String(o.venue_id).toLowerCase()===carried.id)){if(view===generation)selected=d.room.id;try{const added=await C.request('/rooms/'+enc(d.room.id)+'/options/'+enc(carried.id),{method:'PUT',body:carriedEvent&&!carriedEvent.missing?{event_id:carriedEvent.id}:{}});if(!added||added.ok!==true)throw new Error('not confirmed');}catch(_){throw new Error('Your plan was created, but '+(carried.name||'the venue')+' could not be added as Stop 1. Open the plan and add it from search.');}}else if(carriedEvent&&!carriedEvent.missing){try{await C.request('/rooms/'+enc(d.room.id)+'/options/'+enc(carried.id),{method:'PUT',body:{event_id:carriedEvent.id}});}catch(_){}}if(carriedVenue===carried){carriedVenue=null;carriedEvent=null;dropCarriedFromUrl();}}const newer=document.getElementById('slRoomName');const kept=newer&&(newer.value.trim()!==body.name||(document.getElementById('slRoomDescription')&&document.getElementById('slRoomDescription').value.trim()!==body.description));if(view===generation&&!kept)selected=d.room.id;pendingId=null;pendingBody=null;if(!kept&&form.isConnected&&form.querySelector('#slRoomName').value.trim()===body.name&&form.querySelector('#slRoomDescription').value.trim()===body.description&&(form.querySelector('#slRoomDate').value||null)===body.event_date){form.reset();createDraft={name:'',description:'',date:''};}},carried?'Private plan saved with '+(carried.name||'your venue')+' as Stop 1. Invite friends when you are ready.':'Private plan saved. Invite friends when you are ready.');return;
    }
    if(form.classList.contains('slp-resv-form')){
      const vid=form.dataset.venue,rid=selected;if(!detail||detail.id!==rid)return;
      const partyRaw=String(form.elements.party_size.value||'').trim();
      if(partyRaw&&(!/^\d{1,2}$/.test(partyRaw)||Number(partyRaw)<1||Number(partyRaw)>99)){status('Party size must be a whole number from 1 to 99.');form.elements.party_size.focus();return;}
      const code=String(form.elements.confirmation_code.value||'').trim();
      if(code.length>64){status('Confirmation number can be up to 64 characters.');form.elements.confirmation_code.focus();return;}
      const body={reserved:true,confirmation_code:code||null,reservation_time:form.elements.reservation_time.value||null,party_size:partyRaw?Number(partyRaw):null,provider:String(form.elements.provider.value||'').trim()||null,revision:detail.revision};
      reserveEdit=null;pendingFocus='[data-act="edit-reservation"][data-venue="'+vid+'"]';
      await perform(b,()=>mutate('/rooms/'+enc(rid)+'/options/'+enc(vid)+'/reservation','PUT',body),'');toast(body.reserved?"Marked booked. Your group's been notified.":'Booking mark cleared.');
      return;
    }
    if(form.id==='slStopForm'){const vid=form.dataset.venue,rid=selected;if(!detail||detail.id!==rid)return;stopEdit=null;pendingFocus='[data-act="edit-stop"][data-venue="'+vid+'"]';await perform(b,()=>mutate('/rooms/'+enc(rid)+'/options/'+enc(vid)+'/stop','PUT',{start_time:form.elements.start_time.value||null,note:form.elements.note.value.trim(),revision:detail.revision}),'Stop saved.');return;}
    if(form.id==='slInviteFriend'){await perform(b,()=>mutate('/rooms/'+enc(selected)+'/invitations','POST',{user_id:form.querySelector('select').value}),'Invitation saved in SceneLink. Awaiting your friend’s response.');return;}
    if(form.id==='slSharePlanMessage'){const user=form.querySelector('select').value;if(!user)return;await perform(b,()=>mutate('/rooms/'+enc(selected)+'/share','POST',{user_id:user}),'Link sent in a message. A new person also gets an invitation to accept or decline.');return;}
    if(form.id==='slPlanCommentForm'){const text=form.querySelector('#slPlanComment').value.trim();if(!text||!selected)return;detailTab='chat';await perform(b,async()=>{const d=await C.request('/rooms/'+enc(selected)+'/comments',{method:'POST',body:{body:text}});if(!d.comment)throw new Error('Comment was not saved');},'');return;}
    b.disabled=true;
    try{
      if(form.id==='slFriendSearchForm'){const q=form.querySelector('input').value.trim(),out=document.getElementById('slFriendResults');if(q.replace(/^@/,'').length<2){out.innerHTML='<p class="sl-muted">Enter at least two characters.</p>';return;}out.innerHTML='<p class="sl-muted" role="status">Searching…</p>';const d=await C.request('/users/search?q='+enc(q)+'&limit=20');if(seq!==searchGeneration||!currentAccount(session))return;const users=d.results||[];out.innerHTML=users.length?users.map(u=>'<article class="sl-item"><strong>'+E(u.display_name||u.username)+'</strong> (@'+E(u.username)+') '+(friends.some(f=>f.id===u.id)||u.friendship_status?.status==='accepted'?'<span>Already friends</span>':u.friendship_status?.status==='pending'?u.friendship_status.direction==='incoming'?button('accept-friend','Accept request','data-friendship="'+E(u.friendship_status.id)+'"')+button('decline-friend','Decline','data-friendship="'+E(u.friendship_status.id)+'"',true):'<span>Friend request pending</span>':button('request-friend','Send friend request','data-user="'+E(u.id)+'"',true))+'</article>').join(''):'<p>No people match this search.</p>';}
      if(form.id==='slVenueSearchForm'){
        const q=form.querySelector('input[type=search]').value.trim(),rid=selected,kind=form.elements.kind?form.elements.kind.value:'venue',out=document.getElementById('slPlanVenueResults');
        out.innerHTML='<p class="sl-muted" role="status">Searching…</p>';
        if(kind==='event'){
          const d=await C.request('/events?limit=20&q='+enc(q));if(seq!==searchGeneration||rid!==selected||!currentAccount(session))return;
          const evs=Array.isArray(d.events)?d.events:[];
          const addable=e=>e&&e.venue_id&&e.title;
          out.innerHTML=evs.length?evs.map(e=>'<article class="sl-item"><strong>'+E(e.title)+'</strong><p>'+E([fmtDay(e.date),e.start_time?fmtTime(e.start_time):'',e.venue_name,e.venue_neighborhood].filter(Boolean).join(' · '))+'</p>'+(addable(e)?button('add-option','Add to this plan','data-venue="'+E(e.venue_id)+'" data-event="'+E(e.id)+'"',true):'<p class="sl-muted">This event has no SceneLink venue yet, so it can’t be added to a plan.</p>')+'</article>').join(''):'<p>No upcoming events match your search.</p>';
          plotHits(evs.filter(addable).map(e=>({kind:'event',venue_id:e.venue_id,event_id:e.id,name:e.title,meta:[e.venue_name,fmtDay(e.date)].filter(Boolean).join(' · '),lat:e.lat==null?NaN:Number(e.lat),lng:e.lng==null?NaN:Number(e.lng)})));
        } else {
          const d=await window.SLVenueData.list({q,limit:20});if(seq!==searchGeneration||rid!==selected||!currentAccount(session))return;
          out.innerHTML=d.venues.length?d.venues.map(v=>'<article class="sl-item"><strong>'+E(v.name)+'</strong><p>'+E([v.neighborhood,v.city,v.address].filter(Boolean).join(' · '))+'</p>'+button('add-option','Add to this plan','data-venue="'+E(v.id)+'"',true)+'</article>').join('')+(d.has_more?'<p>Showing 20 matches. Refine your search for more specific results.</p>':''):'<p>No venues match your search.</p>';
          plotHits(d.venues.map(v=>({kind:'venue',venue_id:v.id,name:v.name,meta:[v.neighborhood,v.type].filter(Boolean).join(' · '),lat:v.lat,lng:v.lng,item:v})));
        }
      }
    }catch(err){if(currentAccount(session))status(err.message);}finally{if(b.isConnected)b.disabled=false;}
  });
  host.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||!reserveEdit)return;
    const form=e.target.closest&&e.target.closest('form.slp-resv-form');if(!form)return;
    e.preventDefault();const vid=reserveEdit;reserveEdit=null;
    if(selected)redrawRoom(selected,'[data-act="mark-reserved"][data-venue="'+vid+'"],[data-act="edit-reservation"][data-venue="'+vid+'"]');
  });
  host.addEventListener('input',e=>{
    const form=e.target.form;if(!form||form.id!=='slEditRoom')return;const d=drafts.get(form.dataset.room);if(!d||d.saving)return;
    d.name=form.elements.name.value;d.description=form.elements.description.value;d.event_date=form.elements.event_date.value;
  });
  let chatTimer=null, typeTimer=null;
  function startChatPoll(id){
    if(chatTimer)clearInterval(chatTimer);
    chatTimer=setInterval(async()=>{
      if(document.hidden||!selected||selected!==id||!C.token()||busy)return;
      try{
        const chat=await C.request('/rooms/'+enc(id)+'/comments');
        if(!detail||detail.id!==id)return;
        detail.comments=chat.comments||[];detail.typing=chat.typing||[];
        const log=document.getElementById('slPlanChatLog'), typing=document.getElementById('slPlanTyping');
        if(log){log.innerHTML=chatLogMarkup(detail.comments);scrollChatLog();}
        if(typing)typing.textContent=(detail.typing||[]).map(x=>x.display_name||x.username).filter(Boolean).join(', ')+(detail.typing&&detail.typing.length?' typing…':'');
      }catch(_){}
    },4000);
  }
  host.addEventListener('input',e=>{
    if(!e.target||e.target.id!=='slPlanComment'||!selected)return;
    clearTimeout(typeTimer);
    typeTimer=setTimeout(()=>{C.request('/rooms/'+enc(selected)+'/typing',{method:'POST',body:{}}).catch(()=>{});},250);
  });
  function authChanged(){
    if(accountSession!==C.token()){accountSession=C.token();drafts.clear();managed=null;detail=null;selected=null;reserveEdit=null;rooms=[];friends=[];pendingId=null;pendingBody=null;createDraft={name:'',description:'',date:''};friendsMore=false;friendsOffset=0;friendsBusy=false;operationSerial++;busy=false;skeleton();}
    ++searchGeneration;notice='';load();
  }
  ['sl-auth-changed','sl-auth-change','sl-auth-ready'].forEach(type=>{window.addEventListener(type,authChanged);document.addEventListener(type,authChanged);});
  window.addEventListener('storage',event=>{if(event.key===null||event.key==='sl_jwt_token')authChanged();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&C.token()&&!busy)load();});
  setInterval(async()=>{
    if(document.hidden||!selected||!C.token()||busy||drafts.get(selected))return;
    const active=document.activeElement;
    if(active&&(active.id==='slPlanComment'||active.closest&&active.closest('form')))return;
    try{
      const data=await C.request('/rooms/'+enc(selected));
      if(data.room&&detail&&data.room.revision!==detail.revision)await openRoom(selected);
    }catch(_){}
  },8000);
  skeleton();load();
})();
