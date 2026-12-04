/* Personal and collaborative lists backed by the account API. */
(function(){
 'use strict';
 const host=document.getElementById('slConnectedLists'),C=window.SLConnected;if(!host||!C)return;const E=C.esc,enc=encodeURIComponent;
 let session=null,epoch=0,indexSerial=0,detailSerial=0,visitSerial=0,selected=null,detail=null,me=null,lists=[],favorites=[],invitations=[],friends=[],friendOffset=0,friendMore=false,friendBusy=false,listMore=false,listOffset=0,inviteMore=false,inviteOffset=0;
 let visitRows=[],removingVisit=null;
 let createAttempt=null;const busy=new Set(),drafts=new Map();
 let indexLoading=false;const pageRequests=new Map();
 let indexError=null,listView={query:'',access:'all',sort:'recent',layout:'grid'};
 let loaded={lists:false,favorites:false,invitations:false};
 const templates=[
   {name:'Date Night',description:'A personal shortlist for dinner and a relaxed evening together.',icon:'heart'},
   {name:'Best Boston Bars',description:'Bars I want to explore around Boston.',icon:'glass'},
   {name:'Brunch Ideas',description:'Places to consider for a slow morning or weekend catch-up.',icon:'sun'},
   {name:'Group Night Out',description:'Ideas to shortlist before making a plan with friends.',icon:'people'}
 ];
 const collectionIcon='<svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="M12 8h16a2 2 0 0 1 2 2v25l-10-6-10 6V10a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="1.7"/><path d="M16 15h8M16 20h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
 const listCount=l=>Array.isArray(l.venues)?l.venues.length:Number.isSafeInteger(Number(l.venue_count))&&Number(l.venue_count)>=0?Number(l.venue_count):0;
 const joined=l=>(Array.isArray(l.members)?l.members:[]).filter(m=>m.status==='accepted').length;
 const placeCount=n=>n+' '+(n===1?'place':'places');
 const updated=l=>Number.isFinite(Date.parse(l.updated_at))?Date.parse(l.updated_at):0;
 const dateLabel=l=>updated(l)?new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'America/New_York'}).format(updated(l)):'';
 function photo(raw){
   if(raw.venue_available===false)return '';
   const v=venue(raw),licensed=window.SLVenueData?.licensedPhotoMarkup?.(v);
   if(licensed)return '<div class="sl-list-photo">'+licensed+'</div>';
   const src=v.thumbnail;
   if(!src||/placeholder-|unsplash\.com|pexels\.com/i.test(src))return '';
   return '<figure class="sl-list-photo"><img data-list-photo src="'+E(src)+'" alt="'+E(v.name)+'" loading="lazy"><figcaption>From '+E(v.name)+'</figcaption></figure>';
 }
 function collectionCover(l){
   const image=(Array.isArray(l.venues)?l.venues:[]).map(photo).find(Boolean);
   return image||'<div class="sl-list-art" aria-hidden="true">'+collectionIcon+'<span>SceneLink collection</span></div>';
 }
 function renderSummary(){
   const summary=$('slCollectionSummary');if(!summary)return;
   summary.innerHTML=[['lists',loaded.lists?lists.length:'—',listMore?'Collections loaded':'Collections'],['favorites',loaded.favorites?favorites.length:'—','Want to Try'],['invitations',loaded.invitations?invitations.length:'—',inviteMore?'Invitations loaded':'Pending invitations']].map(([key,value,label])=>'<div><dt>'+E(label)+'</dt><dd data-list-count="'+key+'">'+E(value)+'</dd></div>').join('');
 }
 function matchingLists(){
   const fold=value=>String(value??'').normalize('NFC').toLocaleLowerCase('en-US');
   const q=fold(listView.query);
   return lists.filter(l=>{
     const text=fold([l.name,l.description,...(Array.isArray(l.venues)?l.venues:[]).map(v=>v.name||v.venue_name)].filter(Boolean).join(' '));
     if(q&&!text.includes(q))return false;
     return listView.access==='private'?l.is_public===false&&!l.access_restricted:listView.access==='public'?l.is_public===true:listView.access==='shared'?l.is_owner===false:listView.access==='collaborative'?joined(l)>0:listView.access==='mine'?l.is_owner===true:true;
   }).sort((a,b)=>{
     const byName=String(a.name||'').localeCompare(String(b.name||''),undefined,{sensitivity:'base'});
     return listView.sort==='name'?byName:listView.sort==='places'?(listCount(b)-listCount(a)||byName):(updated(b)-updated(a)||byName);
   });
 }
 function collectionCard(l){
   const people=joined(l),when=dateLabel(l),access=l.access_restricted?'Access restricted':l.is_owner===false?'Shared with you':l.is_public?'Public':'Private';
   return '<article class="sl-collection-card'+(selected===l.id?' is-selected':'')+'" data-collection="'+E(l.id)+'">'+collectionCover(l)+'<div class="sl-collection-copy"><div class="sl-row sl-between"><span class="sl-label">'+E(access)+'</span><span class="sl-collection-count">'+E(placeCount(listCount(l)))+'</span></div><h3>'+button('open',l.name,'data-list="'+E(l.id)+'" aria-pressed="'+(selected===l.id)+'" aria-controls="slListDetail"')+'</h3><p class="sl-collection-description">'+E(l.description|| (l.access_restricted?'This collection is no longer available to you.':listCount(l)?'Your saved shortlist, ready when you are.':'Add a few places to make this collection yours.'))+'</p><p class="sl-collection-meta">'+(people?E(people+' '+(people===1?'collaborator':'collaborators')):l.is_owner===true?'Created by you':'')+(when?' <span>Updated '+E(when)+'</span>':'')+'</p>'+(l.can_leave===true?button('leave-restricted','Leave shared list','data-list="'+E(l.id)+'"'):'')+'</div></article>';
 }
 function focusCreate(){const panel=$('slCreateListPanel');if(!panel)return;panel.open=true;$('slListName')?.focus();panel.scrollIntoView?.({block:'nearest'});}
 function useTemplate(index){
   const template=templates[index],form=$('slCreateList');if(!template||!form)return;
   const name=form.elements.name.value.trim(),description=form.elements.description.value.trim();
   if((name||description)&&(name!==template.name||description!==template.description)&&!window.confirm('Replace your unsaved list draft with the '+template.name+' template?'))return;
   form.elements.name.value=template.name;form.elements.description.value=template.description;focusCreate();
   $('slCreateListStatus').textContent='Template ready. Review the name and description, then create your private list. No venues or invitations have been added.';
 }

 const $=id=>document.getElementById(id),valid=(s,e)=>s===C.token()&&e===epoch;
 const pending=m=>m.status==='pending'&&(!m.expires_at||!Number.isFinite(Date.parse(m.expires_at))||Date.parse(m.expires_at)>Date.now());
 const button=(act,label,attrs='')=>'<button type="button" class="sl-secondary" data-list-action="'+act+'" '+attrs+'>'+E(label)+'</button>';
 const uuid=()=>{if(window.crypto&&window.crypto.randomUUID)return crypto.randomUUID();throw new Error('Use a secure browser to save this list.');};
 function status(text,error){const el=$('slListsStatus');if(el){el.textContent=text||'';el.classList.toggle('sl-error',!!error);}}
 function requested(){const p=new URL(location.href),m=p.hash.match(/^#list=(.+)$/);try{return p.searchParams.get('list')||p.searchParams.get('list_id')||(m&&decodeURIComponent(m[1]));}catch(_){return null;}}
 function updateLocation(id,replace){const u=new URL(location.href);u.searchParams.delete('list_id');u.hash='';if(id)u.searchParams.set('list',id);else u.searchParams.delete('list');history[replace?'replaceState':'pushState']({},'',u.pathname+u.search);}
 function venue(raw){return {...raw,id:raw.venue_id||raw.id,name:raw.venue_name||raw.name||'Venue',slug:raw.venue_slug||raw.slug,neighborhood:raw.venue_neighborhood||raw.neighborhood,type:raw.venue_type||raw.type,thumbnail:C.safeUrl(raw.thumbnail_url||raw.image_url||raw.venue_image,true)||'/assets/img/placeholder-venue.svg'};}
 function venueCard(raw,inList){const v=venue(raw),available=v.venue_available!==false;return '<article class="sl-item sl-list-venue" data-venue-id="'+E(v.id)+'">'+photo(v)+'<h3>'+E(v.name)+'</h3><p class="sl-muted">'+E([v.type,v.neighborhood].filter(Boolean).join(' · '))+'</p>'+(!available?'<p class="sl-notice">This venue is no longer available in the directory. You can still remove it from this list.</p>':'')+'<div class="sl-row">'+(available?(inList?button('venue','View details','data-venue="'+E(v.id)+'"'):'<a class="sl-link-button sl-secondary" href="/explore?venue='+enc(v.id)+'">View venue</a>')+'<button type="button" class="sl-secondary" data-sl-action="add-to-list" data-sl-venue-id="'+E(v.id)+'">Add to another list</button><a class="sl-link-button sl-secondary" href="/plan-with-friends?venue_id='+enc(v.id)+'">Plan with friends</a>':'')+(inList?(detail&&detail.can_remove_venues===true?button('remove-venue','Remove from list','data-venue="'+E(v.id)+'"'):''):button('remove-save','Remove from Want to Try','data-venue="'+E(v.id)+'"'))+'</div></article>';}
 function shell(){
   host.classList.add('sl-lists-workspace');
   const intro='<header class="sl-lists-heading"><div><p class="sl-lists-eyebrow">Your SceneLink</p><h1>My Lists</h1><p class="sl-muted">A place for every place you want to go. Build a shortlist, revisit a favorite, and make your next plan together.</p></div>';
   if(!C.token()){
     host.innerHTML=intro+'</header><p id="slListsStatus" role="status" tabindex="-1"></p><section class="sl-panel sl-lists-signin"><div class="sl-list-art" aria-hidden="true">'+collectionIcon+'</div><div><h2>Your places, wherever you sign in</h2><p>Sign in to save venues, see your recorded visits, create a list and respond to invitations.</p><button type="button" class="sl-auth-trigger">Sign in / Create account</button><a class="sl-link-button sl-secondary" href="/explore">Explore venues</a></div></section><div id="slListDetail"></div>';
     return;
   }
   host.innerHTML=intro+'<div class="sl-row">'+button('new-list','New list')+'<a class="sl-link-button sl-secondary" href="/explore">Explore venues</a></div></header><dl id="slCollectionSummary" class="sl-lists-summary" aria-label="Your collection overview"></dl><p id="slListsStatus" role="status" tabindex="-1"></p>'+
     '<nav class="sl-lists-nav" aria-label="Your places"><a href="#collections">Collections</a><a href="#want-to-try">Want to Try</a><a href="#been">Been</a><a href="#list-invitations">Invitations</a><a href="/plan-with-friends">Plans & itineraries</a></nav>'+
     '<section class="sl-panel sl-collections-panel" id="collections" tabindex="-1"><div class="sl-row sl-between"><div><h2>Your collections</h2><p class="sl-muted">Organize your places around the moments you have in mind.</p></div>'+button('refresh','Refresh')+'</div>'+
     '<div class="sl-collection-tools"><div class="sl-collection-search"><label for="slCollectionQuery">Find a collection</label><input id="slCollectionQuery" type="search" maxlength="160" placeholder="Search names, notes or venues" autocomplete="off"></div><div><label for="slCollectionAccess">Show</label><select id="slCollectionAccess"><option value="all">All collections</option><option value="mine">Created by me</option><option value="private">Private</option><option value="shared">Shared with me</option><option value="collaborative">With collaborators</option><option value="public">Public</option></select></div><div><label for="slCollectionSort">Sort by</label><select id="slCollectionSort"><option value="recent">Recently updated</option><option value="name">Name A–Z</option><option value="places">Most places</option></select></div><div class="sl-collection-layout" role="group" aria-label="Collection layout">'+button('layout-grid','Grid','aria-pressed="true" aria-label="Show collections as a grid"')+button('layout-list','List','aria-pressed="false" aria-label="Show collections as a list"')+'</div></div><p id="slCollectionResults" class="sl-muted" role="status"></p><div id="slListIndex" class="sl-collection-grid" aria-busy="true">Loading lists…</div></section>'+
     '<section class="sl-lists-templates" aria-labelledby="slTemplatesHeading"><div class="sl-row sl-between"><div><p class="sl-lists-eyebrow">Start with an idea</p><h2 id="slTemplatesHeading">Make room for a good night</h2></div><p>Templates begin as empty, private lists.</p></div><div class="sl-list-template-grid">'+templates.map((t,i)=>'<button type="button" class="sl-list-template" data-list-action="template" data-template="'+i+'"><span class="sl-template-mark" aria-hidden="true">'+['♡','◇','☀','◉'][i]+'</span><strong>'+E(t.name)+'</strong><span>Use template</span></button>').join('')+'</div></section>'+
     '<div class="sl-list-workbench"><div><details class="sl-panel sl-create-list" id="slCreateListPanel"><summary>Create a private list</summary><form id="slCreateList"><label for="slListName">List name</label><input id="slListName" name="name" maxlength="80" required placeholder="Places to try"><label for="slListDescription">Description (optional)</label><textarea id="slListDescription" name="description" maxlength="500" rows="3" placeholder="What brings these places together?"></textarea><p>Only you can view a new list until you invite someone or change its visibility.</p><button type="submit">Create list</button><p id="slCreateListStatus" role="status"></p></form></details>'+
     '<section class="sl-panel" id="list-invitations" tabindex="-1"><h2>List invitations</h2><p class="sl-muted">Choose the collections you want to build together.</p><div id="slListInvitations">Loading invitations…</div></section><section class="sl-panel sl-list-planning"><p class="sl-lists-eyebrow">From idea to evening</p><h2>Bring your people</h2><p>Save places here, then use a private plan to invite friends, compare options and choose a venue together.</p><a class="sl-link-button sl-secondary" href="/plan-with-friends">Open plans & itineraries</a><p class="sl-muted">Invitations and venue choices are always deliberate. A plan is not a booking.</p></section></div>'+
     '<div id="slListDetail"><section class="sl-panel sl-list-detail-empty"><div class="sl-list-art" aria-hidden="true">'+collectionIcon+'</div><h2>Choose a collection</h2><p>Open a list above to add places, edit its details or invite an accepted friend.</p></section></div></div>'+
     '<section class="sl-panel" id="want-to-try" tabindex="-1"><div class="sl-row sl-between"><div><h2>Want to Try</h2><p class="sl-muted">Your private saved venues. Recording a visit doesn’t remove a saved place.</p></div><a class="sl-link-button sl-secondary" href="/explore">Find another place</a></div><div id="slSavedVenues" class="sl-saved-venue-grid" aria-live="polite">Loading saved venues…</div></section>'+
     '<section class="sl-panel" id="been" tabindex="-1"><div class="sl-row sl-between"><h2>Been</h2>'+button('refresh-visits','Refresh visits')+'</div><p class="sl-muted">Your self-reported visits, based on up to 100 recent records. These aren’t verified visits.</p><p id="slBeenStatus" role="status"></p><div id="slBeenVenues" class="sl-saved-venue-grid" aria-live="polite">Loading visits…</div></section>';
   renderSummary();
 }
 function syncPageControls(){
   host.querySelectorAll('[data-list-action="more-lists"],[data-list-action="more-invites"]').forEach(b=>{b.disabled=indexLoading||pageRequests.has(b.dataset.listAction);});
 }
 function renderIndex(error){
   const el=$('slListIndex');if(!el)return;if(arguments.length)indexError=error||null;
   el.classList.toggle('is-list',listView.layout==='list');
   const waiting=!loaded.lists&&!indexError,result=$('slCollectionResults');
   if(indexLoading||waiting)el.setAttribute('aria-busy','true');else el.removeAttribute('aria-busy');
   host.querySelectorAll('[data-list-action^="layout-"]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.listAction==='layout-'+listView.layout)));
   if(waiting){el.textContent='Loading lists…';if(result)result.textContent='Loading your collections…';renderSummary();return;}
   const matching=matchingLists();
   if(result)result.textContent=indexError?'Collections could not be loaded.':loaded.lists?(matching.length+' of '+lists.length+' '+(listMore?'loaded ':'')+'collections'+(listView.query?' match your search':'')+'.'+(listMore?' Load more to include the rest in search and sorting.':'')):'';
   el.innerHTML=indexError?'<div class="sl-list-empty"><p>'+E(indexError.message)+'</p>'+button('refresh','Retry lists')+'</div>':!lists.length?'<div class="sl-list-empty"><h3>Start your first collection</h3><p>No lists yet. Choose a template or create a list for the places you want to try.</p>'+button('new-list','Create a private list')+'</div>':matching.length?matching.map(collectionCard).join(''):'<div class="sl-list-empty"><h3>No matching collections</h3><p>Try another name, venue or visibility filter.</p>'+button('clear-collection-filters','Clear search & filters')+'</div>';
   if(listMore&&!indexError)el.insertAdjacentHTML('beforeend','<div class="sl-list-load-more">'+button('more-lists','Load more lists')+'</div>');
   syncPageControls();renderSummary();
 }
 function renderInvitations(error){const el=$('slListInvitations');if(!el)return;if(indexLoading)el.setAttribute('aria-busy','true');else el.removeAttribute('aria-busy');el.innerHTML=error?'<p>'+E(error.message)+'</p>'+button('refresh','Retry invitations'):invitations.length?invitations.map(i=>'<article class="sl-item"><strong>'+E(i.name)+'</strong><p>From '+E(i.owner_name||i.owner_username||'a SceneLink friend')+'</p><p>Accept to view this list and add or remove venues. Opening the invitation does not join automatically.</p><div class="sl-row">'+button('accept-invite','Accept','data-list="'+E(i.id)+'" data-invitation="'+E(i.invitation_id)+'"')+button('decline-invite','Decline','data-list="'+E(i.id)+'" data-invitation="'+E(i.invitation_id)+'"')+'</div></article>').join('')+(inviteMore?button('more-invites','Load more invitations'):''):'<p>No pending list invitations.</p>';syncPageControls();}
 async function reload(){const s=C.token(),e=epoch,serial=++indexSerial;if(!s)return;indexLoading=true;pageRequests.clear();$('slListIndex')?.setAttribute('aria-busy','true');$('slListInvitations')?.setAttribute('aria-busy','true');syncPageControls();const values=await Promise.allSettled([C.request('/lists'),C.request('/favorites'),C.request('/lists/invitations'),C.request('/users/me')]);if(!valid(s,e)||serial!==indexSerial)return;indexLoading=false;
   const [l,f,i,u]=values;if(l.status==='fulfilled'&&Array.isArray(l.value.lists)){lists=l.value.lists;listMore=l.value.has_more===true;listOffset=lists.length;loaded.lists=true;renderIndex(null);}else{loaded.lists=false;renderIndex(l.reason||new Error('Lists are unavailable.'));}
   if(f.status==='fulfilled'&&Array.isArray(f.value.favorites)){favorites=f.value.favorites;loaded.favorites=true;$('slSavedVenues').innerHTML=favorites.length?favorites.map(v=>venueCard(v,false)).join(''):'<p>No saved venues yet. Save a venue while exploring to add it to Want to Try.</p>';}else {loaded.favorites=false;$('slSavedVenues').innerHTML='<p>Saved venues could not be loaded.</p>'+button('refresh','Retry saved venues');}
   if(i.status==='fulfilled'&&Array.isArray(i.value.invitations)){invitations=i.value.invitations;inviteMore=i.value.has_more===true;inviteOffset=invitations.length;loaded.invitations=true;renderInvitations();}else{loaded.invitations=false;renderInvitations(i.reason||new Error('Invitations are unavailable.'));}
   if(u.status==='fulfilled'&&u.value.user&&u.value.user.id)me=u.value.user;renderSummary();
 }
 async function loadPage(action){
   const isList=action==='more-lists';
   if(indexLoading||pageRequests.has(action)||!(isList?listMore:inviteMore))return;
   const s=C.token(),e=epoch,generation=indexSerial,offset=isList?listOffset:inviteOffset,request={};
   if(!s)return;pageRequests.set(action,request);syncPageControls();
   const current=()=>valid(s,e)&&generation===indexSerial&&pageRequests.get(action)===request;
   try{
     const data=await C.request((isList?'/lists':'/lists/invitations')+'?limit=100&offset='+offset);
     if(!current())return;
     const rows=isList?data.lists:data.invitations;if(!Array.isArray(rows))throw new Error('The next page was incomplete.');
     if(isList){lists=[...new Map([...lists,...rows].map(x=>[x.id,x])).values()];listOffset=offset+rows.length;listMore=data.has_more===true;loaded.lists=true;renderIndex(null);}
     else{invitations=[...new Map([...invitations,...rows].map(x=>[x.id,x])).values()];inviteOffset=offset+rows.length;inviteMore=data.has_more===true;loaded.invitations=true;renderInvitations();renderSummary();}
     status('More results loaded.');
   }catch(error){if(current())status(error.message,true);}
   finally{if(current()){pageRequests.delete(action);syncPageControls();}}
 }
 function scrollPlaces(){const id=location.hash.slice(1);if(['been','want-to-try','collections','list-invitations'].includes(id))$(id)?.scrollIntoView?.({block:'start'});}
 const visitVenueId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 const visitDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:'America/New_York'});
 function visitTime(r){const time=Date.parse(r.created_at);return Number.isFinite(time)?visitDate.format(time)+' ET':'Time unavailable';}
 function visitAudience(r){return r.audience==='private'?'Only you':r.audience==='friends'?'Friends':r.audience==='public'?'Public':'Audience unavailable';}
 function visitStatus(message,error){
   const el=$('slBeenStatus');if(!el)return;el.textContent=message;el.classList.toggle('sl-error',!!error);
 }
 function renderVisits(target){
   const expanded=new Set([...target.querySelectorAll('details[open]')].map(el=>el.dataset.visitVenue));
   const groups=new Map();
   for(const row of visitRows){const key=row.venue_id.toLowerCase();if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
   target.innerHTML=groups.size?[...groups.entries()].map(([key,rows])=>{
     const r=rows[0];
     return '<article class="sl-item"><h3>'+E(r.venue_name)+'</h3><p class="sl-muted">'+(Number.isFinite(Date.parse(r.created_at))?'Last recorded ':'')+E(visitTime(r))+'</p>'+
       '<a class="sl-link-button sl-secondary" href="/explore?venue='+enc(r.venue_id)+'">View venue</a>'+
       '<details data-visit-venue="'+E(key)+'"'+(expanded.has(key)?' open':'')+'><summary>View '+rows.length+' '+(rows.length===1?'visit record':'visit records')+'</summary><ul>'+
       rows.map(v=>'<li><div class="sl-row"><span>'+E(visitTime(v))+' · '+E(visitAudience(v))+'</span>'+
         button('remove-visit','Remove visit','data-visit="'+E(v.id)+'" aria-label="'+E('Remove visit for '+v.venue_name+', '+visitTime(v)+', '+visitAudience(v))+'"')+'</div></li>').join('')+
       '</ul></details></article>';
   }).join(''):'<p>No visits recorded yet. Open a venue and choose Been to log one.</p>';
 }
 async function loadVisits(keepStatus=false){
   const target=$('slBeenVenues'),s=C.token(),e=epoch;if(!s||!target||removingVisit)return;
   const serial=++visitSerial;
   if(!keepStatus)visitStatus('');
   target.setAttribute('aria-busy','true');
   try{
     const d=await C.request('/checkins');if(!valid(s,e)||serial!==visitSerial||!target.isConnected)return;
     if(!Array.isArray(d?.checkins)||!d.checkins.every(r=>r&&typeof r.id==='string'&&visitVenueId.test(r.id)&&typeof r.venue_id==='string'&&visitVenueId.test(r.venue_id)&&typeof r.venue_name==='string'&&r.venue_name.trim())||new Set(d.checkins.map(r=>r.id.toLowerCase())).size!==d.checkins.length)throw new Error('Incomplete visits response.');
     visitRows=d.checkins.slice().sort((a,b)=>(Date.parse(b.created_at)||0)-(Date.parse(a.created_at)||0));
     renderVisits(target);
   }catch(_){
     if(valid(s,e)&&serial===visitSerial&&target.isConnected){
       if(!visitRows.length)target.textContent='Your visits could not be loaded. Use Refresh visits to try again.';
       else visitStatus('Your visits could not be refreshed. Showing the last loaded records. Use Refresh visits to try again.',true);
     }
   }finally{
     if(valid(s,e)&&serial===visitSerial&&target.isConnected)target.removeAttribute('aria-busy');
   }
 }
 async function removeVisit(id,b){
   const target=$('slBeenVenues'),s=C.token(),e=epoch;
   const row=visitRows.find(v=>v.id===id);if(!s||!target||!row||removingVisit)return;
   if(!window.confirm('Remove this visit for '+row.venue_name+'? '+visitTime(row)+' · '+visitAudience(row)+'. This removes this record from SceneLink activity. It will not remove the venue from Want to Try or delete any other visits.'))return;
   if(!valid(s,e)||!target.isConnected)return;
   removingVisit=id;++visitSerial;target.setAttribute('aria-busy','true');b.disabled=true;visitStatus('Removing visit…');
   let removed=false;
   try{
     const d=await C.request('/checkins/'+enc(id),{method:'DELETE'});
     if(!valid(s,e)||!target.isConnected)return;
     if(d?.removed!==true||d.id!==id)throw new Error('Removal not confirmed.');
     visitRows=visitRows.filter(v=>v.id!==id);const restoreFocus=document.activeElement===b||document.activeElement===document.body;
     renderVisits(target);
     if(restoreFocus)(target.querySelector('[data-visit-venue="'+row.venue_id.toLowerCase()+'"] summary')||host.querySelector('[data-list-action="refresh-visits"]'))?.focus();
     visitStatus('Visit removed from Been and SceneLink activity.');removed=true;
   }catch(_){
     if(valid(s,e)&&target.isConnected)visitStatus('Visit removal could not be confirmed. Refresh visits before trying again.',true);
   }finally{
     if(valid(s,e)&&target.isConnected){
       if(removed)window.dispatchEvent(new Event('sl-checkins-changed'));
       removingVisit=null;target.removeAttribute('aria-busy');if(b.isConnected)b.disabled=false;
     }
   }
 }
 function friendOptions(r){return '<option value="">Choose a friend</option>'+friends.filter(f=>!(r.members||[]).some(m=>m.id===f.id&&(m.status==='accepted'||pending(m)))).map(f=>'<option value="'+E(f.id)+'">'+E(f.display_name||f.username)+' (@'+E(f.username||'')+')</option>').join('');}
 function syncFriendControls(){
   const form=$('slInviteToList'),select=$('slListFriend');if(!form||!select||!detail?.is_owner||detail.id!==selected)return;
   const chosen=select.value;select.innerHTML=friendOptions(detail);if([...select.options].some(option=>option.value===chosen))select.value=chosen;
   const empty=form.querySelector('[data-friends-empty]');if(empty)empty.hidden=friends.length>0;
   const more=form.querySelector('[data-friends-more]');if(more)more.innerHTML=friendMore?button('more-friends','Load more friends'):'';
 }
 function renderDetail(){const box=$('slListDetail'),oldId=box?.dataset.list,query=$('slListVenueQuery')?.value,results=$('slListVenueResults')?.innerHTML,friend=$('slListFriend')?.value;const r=detail;if(!r||selected!==r.id)return;const own=r.is_owner===true,canAdd=r.can_add_venues===true||own,canRemove=r.can_remove_venues===true||own,d=drafts.get(r.id);detail.can_remove_venues=canRemove;let html='<section class="sl-panel sl-list-detail-panel"><p class="sl-lists-eyebrow">'+E(placeCount(r.venues.length))+' in this collection</p><div class="sl-row sl-between"><h2 tabindex="-1">'+E(r.name)+'</h2>'+button('refresh-detail','Refresh list')+'</div><p>'+E(r.description||'')+'</p><p class="sl-muted">'+E(r.is_public?'Public list':'Private list')+(own?' · You manage this list':' · Shared by '+E(r.display_name||r.owner_name||r.username||'another member'))+'</p>';
   if(own)html+='<div class="sl-row">'+button('edit','Edit list details')+button('delete-list','Delete list')+'</div>';
   else if((canAdd||r.can_leave===true)&&me)html+='<p>'+button('leave','Leave shared list')+'</p>';
   if(d){const stale=d.revision!==r.revision;html+='<form id="slEditList" data-list="'+E(r.id)+'"><h3>Edit list</h3><label for="slEditListName">Name</label><input id="slEditListName" name="name" maxlength="80" required value="'+E(d.name)+'"><label for="slEditListDescription">Description</label><textarea id="slEditListDescription" name="description" maxlength="500">'+E(d.description)+'</textarea><label><input type="checkbox" name="is_public"'+(d.is_public?' checked':'')+'> Make this list public</label><p>Public lists may be viewed by people who can view your profile. Invitations never make a private list public.</p>'+(stale?'<p class="sl-notice">The saved list changed. Your draft is kept. Reload the saved details before editing again.</p>':'')+'<div class="sl-row"><button type="submit"'+(stale?' disabled':'')+'>Save details</button>'+button('reload-edit','Reload saved details')+button('cancel-edit','Cancel editing')+'</div></form>';}
   if(canAdd)html+='<form id="slSearchListVenues"><label for="slListVenueQuery">Add a venue</label><div class="sl-row"><input id="slListVenueQuery" type="search" minlength="2" maxlength="160" required placeholder="Venue, city or neighborhood"><button type="submit">Search venues</button></div></form><div id="slListVenueResults" aria-live="polite"></div>';
   html+='<h3>Places in this list</h3><div class="sl-list-detail-venues">'+(r.venues.length?r.venues.map(v=>venueCard(v,true)).join(''):'<div class="sl-list-empty"><p>This list has no places yet.</p><p>'+E(canAdd?'Search above to add a venue, or save places from Explore to this collection.':'The owner and accepted collaborators can add places to this list.')+'</p><a href="/explore">Browse the directory</a></div>')+'</div>';
   if(own||canAdd){html+='<h3>People on this list</h3><ul>'+(r.members||[]).map(m=>'<li>'+E(m.display_name||m.username||'Unavailable member')+' <span class="sl-label">'+E(m.status==='accepted'?'Joined':pending(m)?'Invitation pending':'Invitation expired')+'</span>'+(own?button('remove-member',m.status==='pending'?'Cancel invitation':'Remove member','data-user="'+E(m.id)+'"'):'')+'</li>').join('')+'</ul>';}
   if(own)html+='<form id="slInviteToList"><label for="slListFriend">Invite an accepted friend</label><select id="slListFriend" required>'+friendOptions(r)+'</select><p>Your friend must accept before viewing a private list. Accepted members can add and remove venues, but cannot change the list’s settings.</p><button type="submit">Send in-app invitation</button>'+'<p data-friends-empty'+(friends.length?' hidden':'')+'>No accepted friends loaded. <a href="/profile#friends">Find and manage friends</a>.</p><span data-friends-more>'+(friendMore?button('more-friends','Load more friends'):'')+'</span></form>';
   box.innerHTML=html+'</section>';box.dataset.list=r.id;if(oldId===r.id){if(query!==undefined&&$('slListVenueQuery'))$('slListVenueQuery').value=query;if(results!==undefined&&$('slListVenueResults'))$('slListVenueResults').innerHTML=results;if(friend&&$('slListFriend'))$('slListFriend').value=friend;}
 }
 async function loadFriends(more){if(friendBusy||!C.token())return;friendBusy=true;const s=C.token(),e=epoch,offset=more?friendOffset:0;try{const d=await C.request('/friends?limit=100&offset='+offset);if(!valid(s,e))return;if(!Array.isArray(d.friends))throw new Error('Friends unavailable.');friends=more?[...new Map([...friends,...d.friends].map(f=>[f.id,f])).values()]:d.friends;friendOffset=offset+d.friends.length;friendMore=d.has_more===true;syncFriendControls();}catch(error){if(valid(s,e))status('Friends could not be loaded. '+error.message,true);}finally{if(valid(s,e))friendBusy=false;}}
 async function open(id,historyMode){if(!id)return;selected=id;detail=null;const serial=++detailSerial,s=C.token(),e=epoch;if(historyMode!=='history')updateLocation(id,historyMode==='replace');renderIndex();const box=$('slListDetail');box.innerHTML='<section class="sl-panel"><p>Loading list…</p></section>';
   const invite=invitations.find(i=>i.id===id);if(invite){box.innerHTML='<section class="sl-panel"><h2>'+E(invite.name)+'</h2><p>From '+E(invite.owner_name||'a SceneLink friend')+'</p><p>Accept to view the private list and contribute places.</p>'+button('accept-invite','Accept invitation','data-list="'+E(id)+'" data-invitation="'+E(invite.invitation_id)+'"')+' '+button('decline-invite','Decline','data-list="'+E(id)+'" data-invitation="'+E(invite.invitation_id)+'"')+'</section>';return;}
   try{const d=await C.request('/lists/'+enc(id));if(!valid(s,e)||serial!==detailSerial||selected!==id)return;if(!d.list||d.list.id!==id||!Array.isArray(d.list.venues))throw new Error('The list response was incomplete.');detail=d.list;renderDetail();if(historyMode!=='history'){box.querySelector('h2')?.focus({preventScroll:true});box.scrollIntoView?.({block:'nearest'});}if(detail.is_owner&&friends.length===0)loadFriends(false);}catch(error){if(valid(s,e)&&serial===detailSerial)box.innerHTML='<section class="sl-panel"><h2>List unavailable</h2><p>'+E(error.message)+'</p>'+button('refresh-detail','Retry')+'</section>';}
 }
 async function mutation(key,fn,success){if(busy.has(key))return;busy.add(key);const s=C.token(),e=epoch;try{await fn();if(valid(s,e))status(success);}catch(error){if(valid(s,e))status(error.message,true);}finally{if(valid(s,e))busy.delete(key);}}
 async function readSelected(id){const d=await C.request('/lists/'+enc(id));if(!d.list||d.list.id!==id||!Array.isArray(d.list.venues))throw new Error('The saved list could not be read back. Refresh before making another change.');return d.list;}
 async function refreshSelected(id){const s=C.token(),e=epoch;id=id||selected;await reload();if(valid(s,e)&&id===selected)await open(id,'history');}
 host.addEventListener('click',async event=>{const b=event.target.closest('[data-list-action]');if(!b)return;const action=b.dataset.listAction,id=b.dataset.list||selected,r=detail,s=C.token(),e=epoch;
   if(action==='new-list'){focusCreate();return;}
   if(action==='template'){useTemplate(Number(b.dataset.template));return;}
   if(action==='layout-grid'||action==='layout-list'){listView.layout=action.slice(7);renderIndex();return;}
   if(action==='clear-collection-filters'){listView.query='';listView.access='all';$('slCollectionQuery').value='';$('slCollectionAccess').value='all';renderIndex();$('slCollectionQuery').focus();return;}
   if(action==='refresh-visits'){await loadVisits();return;}if(action==='remove-visit'){await removeVisit(b.dataset.visit,b);return;}if(action==='refresh'){await reload();return;}if(action==='open'){await open(id);return;}if(action==='refresh-detail'){await open(id,'history');return;}
   if(action==='more-lists'||action==='more-invites'){await loadPage(action);return;}if(action==='venue'){if(window.SLVenueDetail)window.SLVenueDetail.open(b.dataset.venue);return;}if(action==='more-friends'){await loadFriends(true);return;}
   if(action==='remove-save'){await mutation('save:'+b.dataset.venue,async()=>{const d=await window.SLVenueActions.setFavorite(b.dataset.venue,false);if(d.favorited!==false)throw new Error('Removal was not confirmed.');if(valid(s,e))await reload();},'Venue removed from Want to Try.');return;}
   if(action==='accept-invite'||action==='decline-invite'){const view=detailSerial;await mutation('invite:'+id,async()=>{const d=await C.request('/lists/'+enc(id)+'/invitation',{method:'PUT',body:{response:action==='accept-invite'?'accepted':'declined',invitation_id:b.dataset.invitation}});if(d.ok!==true&&d.success!==true)throw new Error('Invitation response was not confirmed.');if(!valid(s,e))return;await reload();if(!valid(s,e))return;if(action==='accept-invite'&&view===detailSerial&&(!selected||selected===id))await open(id);else if(action==='decline-invite'&&view===detailSerial&&selected===id){selected=null;detail=null;detailSerial++;updateLocation(null,true);$('slListDetail').innerHTML='<section class="sl-panel"><p>Invitation declined.</p></section>';}},action==='accept-invite'?'You joined the list.':'Invitation declined.');return;}
   if(action==='leave-restricted'){if(!me||!lists.some(l=>l.id===id&&l.can_leave===true)||!window.confirm('Leave this shared list? You will lose access to the shared collection.'))return;await mutation('list:'+id,async()=>{const d=await C.request('/lists/'+enc(id)+'/members/'+enc(me.id),{method:'DELETE',body:{}});if(!valid(s,e))return;if(d.ok!==true)throw new Error('Leaving was not confirmed.');drafts.delete(id);if(selected===id){selected=null;detail=null;detailSerial++;updateLocation(null,true);$('slListDetail').innerHTML='<section class="sl-panel"><p>You left the list.</p></section>';}await reload();},'You left the shared list.');return;}if(!r||r.id!==id)return;
   if(action==='edit'&&r.is_owner){if(!drafts.has(id))drafts.set(id,{revision:r.revision,name:r.name,description:r.description||'',is_public:r.is_public===true});renderDetail();$('slEditListName')?.focus();return;}
   if(action==='cancel-edit'){if(busy.has('metadata:'+id))return;drafts.delete(id);renderDetail();return;}
   if(action==='reload-edit'){if(!window.confirm('Discard your unsaved list details and reload the saved version?'))return;await mutation('reload:'+id,async()=>{const next=await readSelected(id);if(!valid(s,e))return;drafts.set(id,{revision:next.revision,name:next.name,description:next.description||'',is_public:next.is_public===true});if(selected===id){detail=next;renderDetail();}},'Saved list details reloaded.');return;}
   if(action==='delete-list'&&r.is_owner){if(!window.confirm('Permanently delete '+r.name+'? This removes the list for everyone, but does not remove their saved favorites.'))return;await mutation('list:'+id,async()=>{const d=await C.request('/lists/'+enc(id),{method:'DELETE',body:{revision:r.revision}});if(d.success!==true&&d.ok!==true)throw new Error('Deletion was not confirmed.');if(!valid(s,e))return;drafts.delete(id);if(selected===id){selected=null;detail=null;updateLocation(null,true);$('slListDetail').innerHTML='<section class="sl-panel"><p>List deleted.</p></section>';}await reload();},'List deleted.');return;}
   if(action==='remove-venue'&&r.can_remove_venues===true){await mutation('list:'+id,async()=>{const d=await C.request('/lists/'+enc(id)+'/venues/'+enc(b.dataset.venue),{method:'DELETE',body:{revision:r.revision}});if(d.success!==true&&d.ok!==true)throw new Error('Removal was not confirmed.');if(valid(s,e))await refreshSelected(id);},'Venue removed from the list.');return;}
   if(action==='remove-member'||action==='leave'){const user=action==='leave'?me?.id:b.dataset.user;if(!user)return;if(!window.confirm(action==='leave'?'Leave this shared list? You will lose access.':'Remove this person or cancel their invitation? Their list access will end.'))return;await mutation('list:'+id,async()=>{const d=await C.request('/lists/'+enc(id)+'/members/'+enc(user),{method:'DELETE',body:{revision:r.revision}});if(d.ok!==true&&d.success!==true)throw new Error('Membership change was not confirmed.');if(!valid(s,e))return;if(action==='leave'){if(selected===id){selected=null;detail=null;updateLocation(null,true);$('slListDetail').innerHTML='<section class="sl-panel"><p>You left the list.</p></section>';}await reload();}else if(valid(s,e))await refreshSelected(id);},action==='leave'?'You left the shared list.':'Member or invitation removed.');}
 });
 let searchSerial=0;
 host.addEventListener('submit',async event=>{const form=event.target;if(!form.matches('form'))return;event.preventDefault();const s=C.token(),e=epoch;if(!s){if(window.SLAuthUI)window.SLAuthUI.open('login');return;}
   if(form.id==='slCreateList'){const view=detailSerial;const body={name:form.elements.name.value.trim(),description:form.elements.description.value.trim(),is_public:false};if(!body.name)return;const signature=JSON.stringify(body);if(!createAttempt||createAttempt.signature!==signature)createAttempt={signature,id:uuid()};body.client_id=createAttempt.id;await mutation('create',async()=>{const d=await C.request('/lists',{method:'POST',body});if(!valid(s,e))return;if(!d.list||d.list.id!==body.client_id)throw new Error('List creation was not confirmed. Retry the unchanged draft to check the same list.');const r=await readSelected(d.list.id);if(!valid(s,e))return;createAttempt=null;if(form.isConnected&&form.elements.name.value.trim()===body.name&&form.elements.description.value.trim()===body.description){form.reset();const hint=$('slCreateListStatus');if(hint)hint.textContent='';}await reload();if(valid(s,e)&&view===detailSerial)await open(r.id);},'Private list saved. You can now add venues or invite a friend.');return;}
   if(form.id==='slEditList'){const id=selected,draft=drafts.get(id);if(!draft||!detail||draft.revision!==detail.revision)return;const body={name:draft.name.trim(),description:draft.description.trim(),is_public:draft.is_public,revision:draft.revision};await mutation('metadata:'+id,async()=>{const result=await C.request('/lists/'+enc(id),{method:'PATCH',body});if(!valid(s,e))return;if(!result.list||result.list.id!==id)throw new Error('The edit was not confirmed.');const r=await readSelected(id);if(!valid(s,e))return;if(r.name!==body.name||String(r.description||'')!==body.description||r.is_public!==body.is_public)throw new Error('The saved list changed again. Your draft is kept; refresh to review it.');if(draft.name.trim()===body.name&&draft.description.trim()===body.description&&draft.is_public===body.is_public)drafts.delete(id);else draft.revision=r.revision;await reload();if(valid(s,e)&&selected===id){detail=r;renderDetail();}},'List details saved and read back.');return;}
   if(form.id==='slInviteToList'){const id=selected,user=form.querySelector('select').value;if(!user)return;await mutation('invite:'+id,async()=>{const d=await C.request('/lists/'+enc(id)+'/invitations',{method:'POST',body:{user_id:user}});if(d.ok!==true&&d.success!==true)throw new Error('Invitation was not confirmed.');if(valid(s,e))await refreshSelected(id);},'Invitation saved in SceneLink. Your friend must accept before joining.');return;}
   if(form.id==='slSearchListVenues'){const seq=++searchSerial,id=selected,q=form.querySelector('input').value.trim();if(q.length<2)return;const target=$('slListVenueResults');target.textContent='Searching the venue directory…';try{const d=await window.SLVenueData.list({q,limit:20});if(!valid(s,e)||selected!==id||seq!==searchSerial||!target.isConnected)return;target.innerHTML=d.venues.length?d.venues.map(v=>'<article class="sl-item"><strong>'+E(v.name)+'</strong><p>'+E([v.neighborhood,v.city,v.address].filter(Boolean).join(' · '))+'</p>'+button('add-venue','Add to this list','data-venue="'+E(v.id)+'"')+'</article>').join('')+(d.has_more?'<p>Showing 20 matches. Refine the search to find a specific place.</p>':''):'<p>No venues matched. Try another name or neighborhood.</p>';}catch(error){if(valid(s,e)&&seq===searchSerial)target.textContent=error.message;}}
 });
 host.addEventListener('click',async event=>{const b=event.target.closest('[data-list-action="add-venue"]');if(!b||!selected)return;const id=selected,s=C.token(),e=epoch;await mutation('list:'+id,async()=>{const d=await C.request('/lists/'+enc(id)+'/venues',{method:'POST',body:{venue_id:b.dataset.venue}});if(!valid(s,e))return;if(d.success!==true&&d.ok!==true)throw new Error('The addition was not confirmed.');const r=await readSelected(id);if(!valid(s,e))return;if(!r.venues.some(v=>(v.venue_id||v.id)===b.dataset.venue))throw new Error('The added venue could not be read back. Retry to check the same addition.');if(selected===id){detail=r;renderDetail();}await reload();},'Venue added to the list.');});
 host.addEventListener('input',event=>{if(event.target.id==='slCollectionQuery'){listView.query=event.target.value.trim();renderIndex();return;}if(event.target.id==='slListVenueQuery'){searchSerial++;const el=$('slListVenueResults');if(el)el.textContent='Press Search to find venues.';}const form=event.target.form;if(form?.id==='slEditList'){const d=drafts.get(form.dataset.list);if(d){d.name=form.elements.name.value;d.description=form.elements.description.value;d.is_public=form.elements.is_public.checked;}}});
 host.addEventListener('change',event=>{if(event.target.id==='slCollectionAccess'){listView.access=event.target.value;renderIndex();}if(event.target.id==='slCollectionSort'){listView.sort=event.target.value;renderIndex();}});
 host.addEventListener('error',event=>{const image=event.target;if(image.matches?.('img[data-list-photo]')){const figure=image.closest('figure');if(figure)figure.outerHTML='<div class="sl-list-art" aria-hidden="true">'+collectionIcon+'<span>Venue photo unavailable</span></div>'; }},true);
 async function boot(){const next=C.token();if(next===session)return;session=next;epoch++;indexSerial++;detailSerial++;visitSerial++;searchSerial++;visitRows=[];removingVisit=null;busy.clear();drafts.clear();createAttempt=null;detail=null;me=null;lists=[];favorites=[];invitations=[];friends=[];friendOffset=0;friendMore=false;friendBusy=false;listMore=false;listOffset=0;inviteMore=false;inviteOffset=0;selected=requested();indexLoading=false;pageRequests.clear();indexError=null;listView={query:'',access:'all',sort:'recent',layout:'grid'};loaded={lists:false,favorites:false,invitations:false};shell();scrollPlaces();const s=next,e=epoch;if(next){loadVisits();await reload();}if(valid(s,e)&&selected)await open(selected,'history');}
 ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(type=>{window.addEventListener(type,boot);document.addEventListener(type,boot);});window.addEventListener('storage',event=>{if(event.key===null||event.key==='sl_jwt_token')boot();});window.addEventListener('sl-lists-changed',()=>{if(C.token())reload();});window.addEventListener('sl-checkins-changed',()=>{if(C.token())loadVisits(true);});window.addEventListener('popstate',()=>{const id=requested();if(id)open(id,'history');else{detailSerial++;searchSerial++;selected=null;detail=null;$('slListDetail').innerHTML='<section class="sl-panel"><p>Choose a list.</p></section>';renderIndex();}});window.addEventListener('hashchange',()=>{const id=requested();if(id&&id!==selected)open(id,'history');else scrollPlaces();});boot();
})();
