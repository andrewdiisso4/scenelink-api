/* Persisted private planning, not local-storage plans or reservations. */
(function () {
  'use strict';
  const host = document.getElementById('slConnectedPlans'); if (!host) return;
  const C = window.SLConnected, E = C.esc, enc = encodeURIComponent;
  let generation=0, searchGeneration=0, selected=null, detail=null, friends=[], rooms=[], pendingId=null, pendingBody=null, notice='', loadMore=false, busy=false;
  const drafts=new Map();let createDraft={name:'',description:'',date:''},friendsMore=false,friendsOffset=0,friendsBusy=false;
  let managed=null, operationSerial=0, accountSession=C.token();
  let stopEdit=null, pendingFocus=null, planMap=null, resultLayer=null, searchHits=[];
  const params=new URL(location.href).searchParams, initialVenue=params.get('venue_id');
  let requestedRoom=params.get('room_id');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedRoom||''))requestedRoom=null;else requestedRoom=requestedRoom.toLowerCase();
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
    host.innerHTML='<h1>Plan builder</h1><p class="sl-muted">Build a night out with friends: real venues and events in order, with times, a map and shared votes. Plans are private to the people you invite.</p><details class="sl-notice sl-notice--compact"><summary>Plans help your group decide. They are not reservations.</summary><p>A group decision or SceneLink RSVP is <strong>not a reservation</strong>. In-site reservations are not connected yet. Choosing a venue does not submit a booking request.</p></details><p id="slPlanStatus" role="status" tabindex="-1"></p><div id="slPlanContent"></div>';
  }
  function status(text) { notice=text||''; const el=document.getElementById('slPlanStatus');if(el)el.textContent=notice; }
  function memberLabel(member) {return E(member.display_name||member.username||'Member')+' <span class="sl-label">'+E(member.status==='accepted'?'Joined':member.status==='pending'?'Invited — awaiting response':member.status)+'</span>';}
  const dateValue=r=>typeof r.event_date==='string'?r.event_date.slice(0,10):'';
  function validOwnerDetails(r,id) {
    if(!r||r.id!==id||r.is_owner!==true||!Number.isInteger(r.revision)||r.revision<1||typeof r.name!=='string'||!r.name.trim()||r.name.length>100||typeof r.description!=='string'||r.description.length>1000||!['planning','confirmed','cancelled'].includes(r.state)||!Array.isArray(r.members)||!Array.isArray(r.options))return false;
    if(r.event_date===null)return true;
    if(typeof r.event_date!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)?$/.test(r.event_date))return false;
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
    box.innerHTML='<section class="sl-panel"><h2>Manage unavailable plan</h2><p>Regular plan details are currently restricted. You can remove a member or cancel this plan. Restricted member identities, venues and votes stay hidden.</p>'+(head?'<p>Your plan: '+E(head.name)+' · '+E(head.state==='confirmed'?'Venue selected — not booked':head.state)+'</p>':'')+'<h3>Members and invitations</h3><ul>'+data.members.map(m=>'<li>'+E(m.restricted?'Unavailable member':m.display_name||'Member')+' <span class="sl-label">'+E(m.status==='accepted'?'Joined':'Invited')+'</span> '+button('remove-managed-member','Remove from plan','data-room="'+E(id)+'" data-user="'+E(m.id)+'"',true)+'</li>').join('')+'</ul><p class="sl-muted">Removing a member ends their access and removes their votes. It does not unblock the account or restore a friendship.</p><div class="sl-row">'+button('refresh-room','Try opening plan','data-room="'+E(id)+'"',true)+button('refresh-management','Refresh management','data-room="'+E(id)+'"',true)+(head&&head.state==='cancelled'?'<span>Plan cancelled.</span>':button('cancel-managed-room','Cancel plan','data-room="'+E(id)+'"',true))+'</div><p class="sl-muted">Cancelling a SceneLink plan does not cancel a venue reservation or ticket.</p></section>';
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
  function renderRoom(r) {
    const planning=r.state==='planning', owner=r.is_owner, options=r.options||[];
    const accepted=(r.members||[]).filter(m=>m.status==='accepted');
    let html='<section class="sl-panel"><div class="sl-row sl-between"><h2>'+E(r.name)+'</h2>'+button('refresh-room','Refresh','',true)+'</div><p>'+E(r.description||'')+'</p><p>'+E(r.event_date?String(r.event_date).slice(0,10):'Date not chosen')+' · '+E(r.state==='confirmed'?'Venue selected — not booked':r.state)+'</p><p class="sl-muted">Owner: '+E(r.owner_name||'Plan owner')+'. '+accepted.length+' accepted member'+(accepted.length===1?'':'s')+' besides the owner.</p>';
    if(owner&&planning&&validOwnerDetails(r,r.id))html+='<p>'+button('edit-room','Edit plan details','data-room="'+E(r.id)+'"',true)+'</p>';
    html+=renderEditor(r);
    html+='<h3>Members and invitations</h3><ul>'+(r.members||[]).map(m=>'<li>'+memberLabel(m)+(owner&&['accepted','pending'].includes(m.status)?' '+button('remove-member','Remove','data-user="'+E(m.id)+'"',true):'')+'</li>').join('')+'</ul>';
    if(owner&&planning)html+='<form id="slInviteFriend"><label for="slRoomFriend">Invite an accepted friend</label><select id="slRoomFriend" required><option value="">Choose a friend</option>'+friends.filter(f=>!(r.members||[]).some(m=>m.id===f.id&&['accepted','pending'].includes(m.status))).map(f=>'<option value="'+E(f.id)+'">'+E(f.display_name||f.username)+' (@'+E(f.username)+')</option>').join('')+'</select><p class="sl-muted">Invitations stay pending until your friend accepts. No email or external message is sent.</p><button type="submit">Send in-app invitation</button>'+(friendsMore?button('more-friends','Load more friends','',true):'')+'</form>';
    html+=renderStops(r);
    html+='<section class="slp-mapwrap" aria-labelledby="slPlanMapTitle"><h3 id="slPlanMapTitle">Plan map</h3><div id="slPlanMap" class="slp-map" role="region" aria-label="Map of this plan’s stops"><p class="sl-muted slp-maploading">Loading map…</p></div><p id="slPlanMapNote" class="sl-muted" role="status"></p></section>';
    if(planning)html+='<form id="slVenueSearchForm" class="slp-search"><label for="slPlanVenueSearch">Add to this plan</label><div class="slp-searchrow"><select name="kind" aria-label="What to search"><option value="venue">Venues</option><option value="event">Events</option></select><input id="slPlanVenueSearch" type="search" minlength="2" maxlength="160" placeholder="Venue, event, city or neighborhood" required><button type="submit">Search</button></div><p class="sl-muted">Results come from real SceneLink venues and reviewed events. Matches also appear on the map above, where you can add them from the pin.</p></form><div id="slPlanVenueResults" aria-live="polite"></div>';
    if(initialVenue&&planning&&!options.some(o=>o.venue_id===initialVenue))html+='<p>'+button('add-option','Add the venue you selected','data-venue="'+E(initialVenue)+'"')+'</p>';
    html+=renderShare(r);
    html+='<div class="sl-row">'+(owner?(planning?button('cancel-room','Cancel plan','',true):button('reopen-room','Reopen planning','',true))+button('delete-room','Delete plan','',true):button('leave-room','Leave plan','',true))+'<a href="/messages">Open Messages</a></div><p class="sl-muted">Messages are separate conversations, not an invented group chat.</p></section>';
    return html;
  }
  function fmtTime(t){const m=/^(\d{2}):(\d{2})/.exec(t||'');if(!m)return '';let h=+m[1];const ap=h>=12?'PM':'AM';h=h%12||12;return h+':'+m[2]+' '+ap;}
  function fmtDay(d){const x=new Date(String(d||'').slice(0,10)+'T12:00:00Z');return Number.isFinite(x.getTime())?x.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}):'';}
  function stopMarkup(r,o,i,n) {
    const owner=r.is_owner===true,planning=r.state==='planning',v='data-venue="'+E(o.venue_id)+'"',name=E(o.name);
    const editing=stopEdit===o.venue_id&&owner&&planning;
    const chips=(o.start_time?'<span class="slp-chip slp-time">'+E(fmtTime(o.start_time))+'</span>':'')+(o.event_id&&o.event_title?'<span class="slp-chip slp-event">Event: '+E(o.event_title)+(o.event_date?' · '+E(fmtDay(o.event_date)):'')+'</span>':'');
    let h='<li class="sl-item slp-stop" data-stop="'+E(o.venue_id)+'"><div class="slp-stophead"><span class="slp-num" aria-hidden="true">'+(i+1)+'</span><div class="slp-stopmain"><div class="sl-row sl-between"><h4>'+name+'</h4>'+button('venue-detail','Details',v+' aria-label="Details for '+name+'"',true)+'</div><p class="sl-muted">'+E([o.type,o.neighborhood].filter(Boolean).join(' · '))+'</p>'+(chips?'<p class="slp-chips">'+chips+'</p>':'')+(o.note?'<p class="slp-note">'+E(o.note)+'</p>':'')+'</div></div>';
    if(r.selected_venue_id===o.venue_id)h+='<p class="sl-notice">Selected by your group. <strong>Not a venue booking.</strong></p>';
    h+='<p>'+Number(o.yes_count||0)+' yes · '+Number(o.maybe_count||0)+' maybe · '+Number(o.no_count||0)+' no — votes from members</p>';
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
  function renderShare(r) {
    const link=planLink(r);
    const send='<form id="slSharePlanMessage"><label for="slShareFriend">Send the link in a message</label><select id="slShareFriend" required><option value="">Choose a friend</option>'+friends.map(f=>'<option value="'+E(f.id)+'">'+E(f.display_name||f.username)+'</option>').join('')+'</select><p class="sl-muted">The link does not let someone in. If you own the plan and they are not invited yet, this also sends an invitation they can accept or decline.</p><button type="submit">Send in a message</button></form>';
    return '<section class="slp-share" aria-labelledby="slShareTitle"><h3 id="slShareTitle">Share this plan</h3><p class="sl-muted">The link below opens this plan for people you have invited. Anyone else sees “Plan unavailable”, and opening it never joins a plan automatically. Invite friends above to give them access.</p><div class="slp-searchrow"><input id="slPlanLink" readonly aria-label="Plan link" value="'+E(link)+'" onfocus="this.select()">'+button('copy-link','Copy link','',true)+'</div>'+send+'<div class="sl-row">'+button('copy-itinerary','Copy itinerary as text','',true)+(navigator.share?button('share-native','Share…','',true):'')+'</div><p id="slShareStatus" class="sl-muted" role="status"></p></section>';
  }
  // Keep the address bar on the open plan so reload, back and a copied URL return to it.
  function syncUrl(id){try{const u=new URL(location.href);if(id)u.searchParams.set('room_id',id);else u.searchParams.delete('room_id');history.replaceState(null,'',u.pathname+u.search+u.hash);}catch(_){}}
  function paint(box,r) {
    box.innerHTML=renderRoom(r);host.classList.add('slp-has-room');syncUrl(r.id);mountPlanMap(r);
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
  async function load(append) {
    const create=document.getElementById('slCreateRoom');if(create&&accountSession===C.token())createDraft={name:create.querySelector('#slRoomName').value,description:create.querySelector('#slRoomDescription').value,date:create.querySelector('#slRoomDate').value};
    const seq=++generation; detail=null;managed=null;host.classList.remove('slp-has-room');
    if(!C.token()){rooms=[];friends=[];selected=null;skeleton();document.getElementById('slPlanContent').innerHTML='<section class="sl-panel"><h2>Make plans together</h2><p>Sign in to create a plan, find friends and respond to invitations. You can keep browsing without signing in.</p>'+button('login','Sign in / Sign up')+' <a href="/explore">Browse venues</a></section>';return;}
    if(requestedRoom){selected=requestedRoom;requestedRoom=null;}
    if(!append){rooms=[];skeleton();document.getElementById('slPlanStatus').textContent='Loading your account plans…';}
    try {
      const [r,f,inv,requests] = await Promise.all([C.request('/rooms?limit=30&offset='+(append?rooms.length:0)),C.request('/friends?limit=100'),C.request('/rooms/invitations'),C.request('/friends/pending')]);
      if(seq!==generation)return;
      if(!Array.isArray(r.rooms)||!Array.isArray(f.friends)||!Array.isArray(inv.invitations))throw new Error('The planning service returned an incomplete response.');
      rooms=append?rooms.concat(r.rooms.filter(x=>!rooms.some(old=>old.id===x.id))):r.rooms; friends=f.friends;friendsOffset=f.friends.length;friendsMore=f.has_more===true; loadMore=!!r.has_more;
      const content=document.getElementById('slPlanContent');
      content.innerHTML='<div class="sl-columns"><div><section class="sl-panel"><h2>Your plans</h2>'+rooms.map(x=>'<p>'+button('open-room',x.name,'data-room="'+E(x.id)+'"',x.id!==selected)+' <small>'+E(x.state==='confirmed'?'Venue selected':x.state)+'</small></p>').join('')+(!rooms.length?'<p>No private plans yet.</p>':'')+(loadMore?button('more-rooms','Load more plans','',true):'')+'</section><section class="sl-panel"><h2>Create a private plan</h2><form id="slCreateRoom"><label for="slRoomName">Plan name</label><input id="slRoomName" required maxlength="100" placeholder="Friday dinner"><label for="slRoomDate">Date (optional)</label><input id="slRoomDate" type="date"><label for="slRoomDescription">Notes (optional)</label><textarea id="slRoomDescription" maxlength="1000"></textarea><p><button type="submit">Create plan</button></p></form></section><section class="sl-panel"><h2>Plan invitations</h2>'+(inv.invitations.length?inv.invitations.map(x=>'<article class="sl-item"><strong>'+E(x.name)+'</strong><p>From '+E(x.owner_name)+'</p><div class="sl-row">'+button('accept-invite','Accept','data-room="'+E(x.id)+'"')+button('decline-invite','Decline','data-room="'+E(x.id)+'"',true)+'</div></article>').join(''):'<p>No pending invitations.</p>')+'</section></div><div><div id="slRoomDetail"><section class="sl-panel"><h2>Choose a plan</h2><p>Create or open a plan to invite friends, shortlist venues and vote together.</p></section></div><section class="sl-panel"><h2>Friends</h2><form id="slFriendSearchForm"><label for="slFriendSearch">Find a person by name or username</label><input type="search" id="slFriendSearch" minlength="2" maxlength="80" required autocomplete="off"><p><button type="submit">Find people</button></p></form><div id="slFriendResults" aria-live="polite"></div><h3>Friend requests</h3>'+renderRequests(requests)+'<h3>Accepted friends</h3>'+(friends.length?'<ul id="slAcceptedFriends">'+friends.map(x=>'<li><a href="/profile?user='+enc(x.username||x.id)+'">'+E(x.display_name||x.username)+'</a> (@'+E(x.username)+')</li>').join('')+'</ul>':'<ul id="slAcceptedFriends"></ul><p>No accepted friends yet. Search above and choose the person before sending a request.</p>')+(friendsMore?button('more-friends','Load more friends','',true):'')+'</section><section class="sl-panel"><h2>Saved itineraries</h2><p>Open a saved itinerary to see its stops.</p>'+button('legacy','Load saved itineraries','',true)+'<div id="slLegacyPlans"></div></section></div></div>';
      const create=document.getElementById('slCreateRoom');create.querySelector('#slRoomName').value=createDraft.name;create.querySelector('#slRoomDescription').value=createDraft.description;create.querySelector('#slRoomDate').value=createDraft.date;status(notice);
      const invitation=inv.invitations.find(x=>x.id===selected);
      if(invitation){document.getElementById('slRoomDetail').innerHTML='<section class="sl-panel"><h2>Private plan invitation</h2><p>'+E(invitation.name)+'</p><p>From '+E(invitation.owner_name)+'</p><p>Accept to join and view this private plan. Opening this link does not join automatically.</p><div class="sl-row">'+button('accept-invite','Accept','data-room="'+E(invitation.id)+'"')+button('decline-invite','Decline','data-room="'+E(invitation.id)+'"',true)+'</div></section>';}
      else if(selected)await openRoom(selected);
      else syncUrl(null);
    }catch(e){if(seq!==generation)return;status(e.message);document.getElementById('slPlanContent').innerHTML='<section class="sl-panel"><h2>Planning unavailable</h2><p>Your saved plans have not been replaced with local or sample data.</p>'+button('reload','Retry')+'</section>';}
  }
  function renderRequests(data){const incoming=data.incoming||[],outgoing=data.outgoing||[];return incoming.map(x=>'<article class="sl-item"><strong>'+E(x.display_name||x.username)+'</strong> (@'+E(x.username)+')<div class="sl-row">'+button('accept-friend','Accept request','data-friendship="'+E(x.friendship_id)+'"')+button('decline-friend','Decline','data-friendship="'+E(x.friendship_id)+'"',true)+'</div></article>').join('')+outgoing.map(x=>'<p>Request pending: '+E(x.display_name||x.username)+'</p>').join('')+(!incoming.length&&!outgoing.length?'<p>No pending friend requests.</p>':'');}
  async function openRoom(id) {
    if(selected!==id){searchHits=[];stopEdit=null;}
    selected=id;detail=null;managed=null;const seq=++generation,session=C.token(),box=document.getElementById('slRoomDetail');if(!box)return;
    box.textContent='Loading selected plan…';
    try {
      const data=await C.request('/rooms/'+enc(id));if(!currentView(seq,session))return;
      if(!data.room||data.room.id!==id)throw new Error('Plan response incomplete.');detail=data.room;paint(box,detail);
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
    const b=e.target.closest('button[data-act]');if(!b)return;const session=C.token();const act=b.dataset.act,rid=b.dataset.room||selected,vid=b.dataset.venue;
    if(act==='login'){auth();return;} if(act==='reload'){await load();return;}if(act==='more-rooms'){await load(true);return;}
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
    if(act==='edit-stop'){stopEdit=vid;redrawRoom(rid,'#slStopTime');return;}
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
      const view=generation;const body={name:form.querySelector('#slRoomName').value.trim(),description:form.querySelector('#slRoomDescription').value.trim(),event_date:form.querySelector('#slRoomDate').value||null};
      const signature=JSON.stringify(body);if(signature!==pendingBody){pendingId=crypto.randomUUID();pendingBody=signature;}body.client_id=pendingId;
      await perform(b,async()=>{const d=await C.request('/rooms',{method:'POST',body});if(!currentAccount(session))return;if(!d.room||!d.room.id)throw new Error('Plan creation was not confirmed');if(view===generation)selected=d.room.id;pendingId=null;pendingBody=null;if(form.isConnected&&form.querySelector('#slRoomName').value.trim()===body.name&&form.querySelector('#slRoomDescription').value.trim()===body.description&&(form.querySelector('#slRoomDate').value||null)===body.event_date){form.reset();createDraft={name:'',description:'',date:''};}},'Private plan saved. Invite friends when you are ready.');return;
    }
    if(form.id==='slStopForm'){const vid=form.dataset.venue,rid=selected;if(!detail||detail.id!==rid)return;stopEdit=null;pendingFocus='[data-act="edit-stop"][data-venue="'+vid+'"]';await perform(b,()=>mutate('/rooms/'+enc(rid)+'/options/'+enc(vid)+'/stop','PUT',{start_time:form.elements.start_time.value||null,note:form.elements.note.value.trim(),revision:detail.revision}),'Stop saved.');return;}
    if(form.id==='slInviteFriend'){await perform(b,()=>mutate('/rooms/'+enc(selected)+'/invitations','POST',{user_id:form.querySelector('select').value}),'Invitation saved in SceneLink. Awaiting your friend’s response.');return;}
    if(form.id==='slSharePlanMessage'){const user=form.querySelector('select').value;if(!user)return;await perform(b,()=>mutate('/rooms/'+enc(selected)+'/share','POST',{user_id:user}),'Link sent in a message. A new person also gets an invitation to accept or decline.');return;}
    b.disabled=true;
    try{
      if(form.id==='slFriendSearchForm'){const q=form.querySelector('input').value.trim(),d=await C.request('/users/search?q='+enc(q)+'&limit=20');if(seq!==searchGeneration||!currentAccount(session))return;const users=d.results||[];document.getElementById('slFriendResults').innerHTML=users.length?users.map(u=>'<article class="sl-item"><strong>'+E(u.display_name||u.username)+'</strong> (@'+E(u.username)+') '+(friends.some(f=>f.id===u.id)||u.friendship_status?.status==='accepted'?'<span>Already friends</span>':u.friendship_status?.status==='pending'?u.friendship_status.direction==='incoming'?button('accept-friend','Accept request','data-friendship="'+E(u.friendship_status.id)+'"')+button('decline-friend','Decline','data-friendship="'+E(u.friendship_status.id)+'"',true):'<span>Friend request pending</span>':button('request-friend','Send friend request','data-user="'+E(u.id)+'"',true))+'</article>').join(''):'<p>No people match this search.</p>';}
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
  host.addEventListener('input',e=>{
    const form=e.target.form;if(!form||form.id!=='slEditRoom')return;const d=drafts.get(form.dataset.room);if(!d||d.saving)return;
    d.name=form.elements.name.value;d.description=form.elements.description.value;d.event_date=form.elements.event_date.value;
  });
  function authChanged(){
    if(accountSession!==C.token()){accountSession=C.token();drafts.clear();managed=null;detail=null;selected=null;rooms=[];friends=[];pendingId=null;pendingBody=null;createDraft={name:'',description:'',date:''};friendsMore=false;friendsOffset=0;friendsBusy=false;operationSerial++;busy=false;skeleton();}
    ++searchGeneration;notice='';load();
  }
  ['sl-auth-changed','sl-auth-change','sl-auth-ready'].forEach(type=>{window.addEventListener(type,authChanged);document.addEventListener(type,authChanged);});
  window.addEventListener('storage',event=>{if(event.key===null||event.key==='sl_jwt_token')authChanged();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&C.token()&&!busy)load();});
  skeleton();load();
})();
