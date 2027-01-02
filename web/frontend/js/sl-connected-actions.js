/* Saves, lists and sharing backed by the account API.
   Saves are optimistic: the heart flips at once, the explicit idempotent POST/DELETE confirms it, and a
   failure rolls the heart back and re-reads the server. Nothing is kept as a local-only save. */
(function(){
 'use strict';
 const C=window.SLConnected;if(!C)return;const E=C.esc,enc=encodeURIComponent;
 const CSS='/css/sl-save-kit.css?v=connected-20270102-launch-complete';
 (function(){try{if(document.getElementById('slSaveKitCss')||!document.head)return;const l=document.createElement('link');l.id='slSaveKitCss';l.rel='stylesheet';l.href=CSS;document.head.appendChild(l);}catch(_){}})();
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 const PENDING='sl_pending_save_v1',CACHE='sl_saved_ids_v1';
 const EMOJI=['📍','🍝','🍸','☕','🍣','🥂','🌮','🍕','🎶','❤️'];
 const PRIVACY=[['private','Private','Only you'],['friends','Friends','Your SceneLink friends'],['public','Public','Anyone with the link']];
 let session=C.token(),epoch=0,favorites=null,loadSerial=0,sheet=null,sheetFocus=null,sheetOverflow='',toastTimer=0,lastRefresh=0,channel=null;
 const inflight=new Map(),venueMeta=new Map();
 const current=(s,e)=>s===C.token()&&e===epoch;
 const accountChanged=()=>C.error('Your account changed. Refresh and try again.',401,'SESSION_CHANGED');
 const uuid=()=>{if(window.crypto&&window.crypto.randomUUID)return window.crypto.randomUUID();throw new Error('Use a secure browser to share.');};
 const idFor=b=>{const card=b.closest('[data-sl-venue-id],[data-venue-id]');const id=b.dataset.slVenueId||b.dataset.venueId||b.dataset.id||(card&&(card.dataset.slVenueId||card.dataset.venueId));return id&&UUID.test(id)?id:(id||null);};
 function hash(t){let h=0;for(let i=0;i<t.length;i++)h=(h*31+t.charCodeAt(i))|0;return String(h);}
 // ---------- venue identity for titles and share links (read from the page, never invented) ----------
 function remember(id,v){if(!id||!v)return;const old=venueMeta.get(id)||{};venueMeta.set(id,{...old,...Object.fromEntries(Object.entries(v).filter(([,x])=>x))});}
 function metaFrom(id,el){
  const out={...(venueMeta.get(id)||{})},saved=window._slSavedVenues&&window._slSavedVenues[id];
  if(saved){out.name=out.name||saved.venue_name||saved.name;out.slug=out.slug||saved.venue_slug||saved.slug;out.neighborhood=out.neighborhood||saved.venue_neighborhood||saved.neighborhood;}
  if(el){const d=el.dataset,card=el.closest('[data-sl-venue-id],[data-venue-id],article,li,.sl-card,.venue-card');out.name=out.name||d.slVenueName||d.venueName||d.slShareTitle;out.slug=out.slug||d.slVenueSlug||d.venueSlug;
   if(card){if(!out.name){const h=card.querySelector('h1,h2,h3,h4,[class*="name" i],[class*="title" i]');if(h)out.name=h.textContent.trim().slice(0,120);}
    if(!out.slug){const a=card.querySelector('a[href*="/venues/"]');const m=a&&a.getAttribute('href').match(/\/venues\/([A-Za-z0-9-]{1,200})/);if(m)out.slug=m[1];}}}
  if(!out.name&&/^\/venues\//.test(location.pathname)){const h=document.querySelector('main h1');if(h)out.name=h.textContent.trim();out.slug=out.slug||location.pathname.split('/')[2];}
  remember(id,out);return out;
 }
 // ---------- toast ----------
 function toast(message,kind,actions){
  let el=document.getElementById('slSaveToast');
  if(!el){el=document.createElement('div');el.id='slSaveToast';el.className='sl-sk-toast';el.setAttribute('role','status');el.setAttribute('aria-live','polite');document.body.appendChild(el);}
  clearTimeout(toastTimer);el.className='sl-sk-toast is-'+(kind||'info');
  el.innerHTML='<span class="sl-sk-toast-icon" aria-hidden="true">'+(kind==='error'?'!':kind==='saved'?'♥':kind==='removed'?'♡':'✓')+'</span><span class="sl-sk-toast-text">'+E(message)+'</span>'+(actions||[]).map((a,i)=>'<button type="button" class="sl-sk-toast-btn" data-toast-action="'+i+'">'+E(a.label)+'</button>').join('');
  (actions||[]).forEach((a,i)=>{el.querySelector('[data-toast-action="'+i+'"]').onclick=()=>{hideToast();a.run();};});
  void el.offsetWidth;el.classList.add('is-open');toastTimer=setTimeout(hideToast,(actions&&actions.length)?6000:3500);
  return el;
 }
 function hideToast(){const el=document.getElementById('slSaveToast');if(el)el.classList.remove('is-open');}
 function notify(message,kind){toast(message,kind==='error'?'error':'info');}
 // ---------- saved state ----------
 function readCache(){try{const c=JSON.parse(localStorage.getItem(CACHE)||'null');if(c&&c.t===hash(C.token())&&Array.isArray(c.ids))return new Set(c.ids);}catch(_){}return null;}
 function writeCache(){try{if(favorites&&C.token())localStorage.setItem(CACHE,JSON.stringify({t:hash(C.token()),ids:[...favorites]}));else localStorage.removeItem(CACHE);}catch(_){}}
 let cached=C.token()?readCache():null;
 function known(){return favorites||cached;}
 function syncButtons(){
  if(!window.document)return;const set=known();
  document.querySelectorAll('[data-sl-action="save"],.sl-rp-save').forEach(b=>{const id=idFor(b);if(!id)return;const saved=!!(set&&set.has(id));
   if(b.classList.contains('saved')!==saved)b.classList.toggle('saved',saved);if(b.classList.contains('sl-saved')!==saved)b.classList.toggle('sl-saved',saved);
   if(b.getAttribute('aria-pressed')!==String(saved))b.setAttribute('aria-pressed',String(saved));
   const busy=inflight.has(id);if(b.classList.contains('is-busy')!==busy)b.classList.toggle('is-busy',busy);
   const icon=b.querySelector('i');if(icon&&/heart|bookmark/.test(icon.className)){icon.classList.toggle('fas',saved);icon.classList.toggle('far',!saved);}
   const text=b.querySelector('.sl-btn-label,.btn-label'),label=saved?'Saved':'Save';if(text){if(text.textContent!==label)text.textContent=label;}
   if(b.classList.contains('sl-place-icon')){const next=(saved?'Saved: ':'Save ')+(b.dataset.slVenueName||'');if(b.getAttribute('aria-label')!==next)b.setAttribute('aria-label',next);const want=saved?'saved':'save';if(b.dataset.slIcon!==want){b.dataset.slIcon=want;b.innerHTML=iconSvg(want);}}
   else{const node=[...b.childNodes].find(n=>n.nodeType===3&&/^\s*Saved?\s*$/.test(n.textContent));if(node&&node.textContent.trim()!==label)node.textContent=node.textContent.replace(/Saved?/,label);}});
 }
 let aliasForCanonical={};
 function savedSet(data){if(!Array.isArray(data.favorites))throw new Error('Saved venues could not be checked. Please retry.');const ids=new Set();aliasForCanonical={};for(const v of data.favorites){const id=v.venue_id||v.id;if(!id)continue;ids.add(id);if(v.canonical_id){ids.add(v.canonical_id);aliasForCanonical[v.canonical_id]=id;}}return ids;}
 function storedFavoriteId(id){return aliasForCanonical[id]||id;}
 function updateState(data){favorites=savedSet(data);cached=null;window._slSavedVenues=Object.fromEntries(data.favorites.flatMap(v=>{const id=v.venue_id||v.id;const rows=[[id,v]];if(v.canonical_id)rows.push([v.canonical_id,v]);return rows;}));writeCache();syncButtons();}
 // A background refresh never overwrites a heart that is mid-write; commit() asks for a forced read.
 async function refresh(force){const s=C.token(),e=epoch,serial=++loadSerial;lastRefresh=Date.now();if(!s){favorites=new Set();cached=null;window._slSavedVenues={};syncButtons();return;}
  try{const d=await C.request('/favorites');if(current(s,e)&&serial===loadSerial&&(force===true||!inflight.size))updateState(d);}catch(_){/* Unknown save state must not be replaced with invented saved records. */}}
 function apply(id,saved){if(!favorites)favorites=new Set(cached||[]);cached=null;if(saved)favorites.add(id);else{favorites.delete(id);const alias=aliasForCanonical[id];if(alias)favorites.delete(alias);const canon=Object.keys(aliasForCanonical).find(key=>aliasForCanonical[key]===id);if(canon)favorites.delete(canon);}syncButtons();}
 function broadcast(detail){window.dispatchEvent(new CustomEvent('sl-lists-changed',{detail}));try{if(channel)channel.postMessage({t:hash(C.token()),detail});}catch(_){}}
 function commit(id,desired){
  const s=C.token(),e=epoch;if(!s)return Promise.reject(C.error('Sign in to save this venue.',401,'AUTH_REQUIRED'));
  const running=inflight.get(id);
  if(running){if(desired===undefined||running.desired===desired)return running.promise;return running.promise.catch(()=>{}).then(()=>commit(id,desired));}
  const entry={desired};
  entry.promise=(async()=>{
   if(!favorites){const d=await C.request('/favorites');if(!current(s,e))throw accountChanged();updateState(d);}
   const was=favorites.has(id);if(typeof entry.desired!=='boolean')entry.desired=!was;const want=entry.desired;
   apply(id,want);
   try{
    const writeId=storedFavoriteId(id);
    const d=await C.request('/favorites/'+enc(writeId),{method:want?'POST':'DELETE'});
    if(!current(s,e))throw accountChanged();
    if(d.favorited!==want)throw new Error('The change was not confirmed. Please retry.');
    writeCache();broadcast({venue_id:id,favorited:want,confirmed:true});
    return {favorited:want,venue_id:id};
   }catch(error){
    if(current(s,e)){apply(id,was);setTimeout(()=>{if(current(s,e))refresh();},0);}
    throw error;
   }
  })();
  inflight.set(id,entry);syncButtons();
  entry.promise.then(()=>{},()=>{}).then(()=>{if(inflight.get(id)===entry)inflight.delete(id);if(current(s,e))syncButtons();});
  return entry.promise;
 }
 function pop(button){if(!button)return;button.classList.remove('sl-sk-pop');void button.offsetWidth;button.classList.add('sl-sk-pop');setTimeout(()=>button.classList.remove('sl-sk-pop'),600);}
 async function save(id,button,opts){
  if(!id)return null;if(!C.token()){guestPrompt('save',id,button);return null;}
  const s=C.token(),e=epoch,meta=metaFrom(id,button);const want=opts&&typeof opts.desired==='boolean'?opts.desired:(known()?!known().has(id):undefined);
  if(want!==false)pop(button);
  try{const d=await commit(id,want);if(!current(s,e))return d;
   const name=meta.name?meta.name:'This place';
   if(d.favorited)toast(name+' added to Want to Try','saved',[{label:'Undo',run:()=>commit(id,false).then(()=>toast('Removed from Want to Try','removed'),err=>toast(err.message,'error'))},{label:'Add to list',run:()=>addToList(id,button)}]);
   else toast(name+' removed from Want to Try','removed',[{label:'Undo',run:()=>commit(id,true).then(()=>toast('Saved again','saved'),err=>toast(err.message,'error'))}]);
   return d;
  }catch(error){if(current(s,e))toast(error.status===401&&error.code!=='SESSION_CHANGED'?'Sign in again to save.':'Couldn’t update your saved places. '+(error.message||''),'error',[{label:'Retry',run:()=>save(id,button,{desired:want})}]);return null;}
 }
 // ---------- guest prompt that resumes after sign-in ----------
 function setPending(p){try{localStorage.setItem(PENDING,JSON.stringify({...p,at:Date.now()}));}catch(_){}}
 function takePending(){try{const p=JSON.parse(localStorage.getItem(PENDING)||'null');localStorage.removeItem(PENDING);if(p&&Date.now()-p.at<30*60*1000)return p;}catch(_){}return null;}
 function planHref(id,eventId){let href='/plan-with-friends?venue_id='+enc(id);if(eventId&&UUID.test(eventId))href+='&event_id='+enc(eventId);return href;}
 function directionsHref(lat,lng,name,address){const located=Number.isFinite(+lat)&&Number.isFinite(+lng);const q=located?(lat+','+lng):[name,address].filter(Boolean).join(' ');return q?'https://www.google.com/maps/search/?api=1&query='+enc(q):'';}
 function bookHref(url){if(typeof url!=='string'||!/^https:\/\//.test(url))return '';try{const u=new URL(url);if(/opentable\.com$/i.test(u.hostname)&&/^\/s\/?$/.test(u.pathname))return '';if(/resy\.com$/i.test(u.hostname)&&/\/search/.test(u.pathname))return '';return u.href;}catch(_){return '';}}
 function bookLabel(url){try{const host=new URL(url).hostname.replace(/^www\./,'');if(/resy\.com$/i.test(host))return 'Book on Resy';if(/opentable\.com$/i.test(host))return 'Book on OpenTable';if(/(^|\.)exploretock\.com$/i.test(host)||/(^|\.)tock\.com$/i.test(host))return 'Book on Tock';if(/sevenrooms\.com$/i.test(host))return 'Book on SevenRooms';return 'Book';}catch(_){return 'Book';}}
 function phoneHref(phone){const digits=String(phone||'').replace(/[^\d+]/g,'');return digits.replace(/\D/g,'').length>=7?'tel:'+digits:'';}
 function iconSvg(kind){
  const paths={
   save:'<path d="M12 20s-7-4.35-7-9.15C5 8.1 6.7 6.5 8.85 6.5c1.35 0 2.45.7 3.15 1.75.7-1.05 1.8-1.75 3.15-1.75C17.3 6.5 19 8.1 19 10.85 19 15.65 12 20 12 20z"/>',
   saved:'<path d="M12 20s-7-4.35-7-9.15C5 8.1 6.7 6.5 8.85 6.5c1.35 0 2.45.7 3.15 1.75.7-1.05 1.8-1.75 3.15-1.75C17.3 6.5 19 8.1 19 10.85 19 15.65 12 20 12 20z" fill="currentColor"/>',
   share:'<path d="M12 4v10"/><path d="m8 8 4-4 4 4"/><path d="M5 13v6h14v-6"/>',
   directions:'<path d="M12 21s6-5.1 6-10a6 6 0 1 0-12 0c0 5 6 10 6 10z"/><circle cx="12" cy="11" r="2"/>',
   call:'<path d="M7.2 3.8h2.6l1.3 3.4-1.7 1.2a11.2 11.2 0 0 0 5.2 5.2l1.2-1.7 3.4 1.3v2.6a1.8 1.8 0 0 1-1.9 1.8A14.6 14.6 0 0 1 5.4 5.7a1.8 1.8 0 0 1 1.8-1.9z"/>',
   more:'<circle cx="6.5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="17.5" cy="12" r="1.3" fill="currentColor" stroke="none"/>'
  };
  return '<svg class="sl-place-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'+(paths[kind]||'')+'</svg>';
 }
 function bar(item,opts){
  const v=item||{},id=v.id||v.venue_id;if(!id)return '';
  const name=v.name||v.venue_name||'';
  const dirs=directionsHref(v.lat,v.lng,name,v.address);
  const book=bookHref(v.reservation_url);
  const tickets=v.event_id?bookHref(v.event_url):'';
  const call=phoneHref(v.phone);
  const more=opts&&opts.more;
  return '<div class="sl-place-actions sl-place-actions--sheet" data-sl-venue-id="'+E(id)+'">'+
   '<a class="sl-place-primary" data-sl-action="plan" data-sl-venue-id="'+E(id)+'"'+(v.event_id?' data-sl-event-id="'+E(v.event_id)+'"':'')+' href="'+E(planHref(id,v.event_id))+'">Plan with friends</a>'+
   (tickets?'<a class="sl-place-book" href="'+E(tickets)+'" target="_blank" rel="noopener noreferrer sponsored">Tickets ↗</a>':book?'<a class="sl-place-book" href="'+E(book)+'" target="_blank" rel="noopener noreferrer">'+E(bookLabel(book))+' ↗</a>':'')+
   '<div class="sl-place-icons">'+
    '<button type="button" class="sl-place-icon" data-sl-action="save" data-sl-venue-id="'+E(id)+'" data-sl-venue-name="'+E(name)+'"'+(v.slug?' data-sl-venue-slug="'+E(v.slug)+'"':'')+' aria-pressed="false" aria-label="Save '+E(name)+'">'+iconSvg('save')+'</button>'+
    '<button type="button" class="sl-place-icon" data-sl-action="share" data-sl-venue-id="'+E(id)+'" data-sl-venue-name="'+E(name)+'"'+(v.slug?' data-sl-venue-slug="'+E(v.slug)+'"':'')+' aria-label="Share '+E(name)+'">'+iconSvg('share')+'</button>'+
    (dirs?'<a class="sl-place-icon" href="'+E(dirs)+'" target="_blank" rel="noopener noreferrer" aria-label="Directions to '+E(name)+'">'+iconSvg('directions')+'</a>':'')+
    (call?'<a class="sl-place-icon" href="'+E(call)+'" aria-label="Call '+E(name)+'">'+iconSvg('call')+'</a>':'')+
    (more?'<button type="button" class="sl-place-icon" data-sl-more aria-expanded="false" aria-label="More actions">'+iconSvg('more')+'</button>':'')+
   '</div>'+
   (more?'<div class="sl-place-menu" hidden>'+more+'</div>':'')+
   '</div>';
 }
 function guestPrompt(action,id,opener,extra){
  const meta=action==='share-list'?{name:extra&&extra.title}:metaFrom(id,opener);setPending({action,id,name:meta.name||'',path:location.pathname+location.search,event_id:extra&&extra.event_id,...(extra||{})});
  const copy=action==='save'?['Save '+(meta.name||'this place'),'Create a free SceneLink account to keep your favorite spots in one place — on every device.']:action==='add-to-list'?['Build your lists','Sign in to save '+(meta.name||'this place')+' to a list you can share with friends.']:action==='plan'?['Plan with friends','Sign in to start a plan with '+(meta.name||'this place')+'. You’ll come back to this plan after you sign in.']:['Share with friends','Sign in to send this to your SceneLink friends. You can still copy the link.'];
  const body='<div class="sl-sk-guest"><div class="sl-sk-guest-icon" aria-hidden="true">'+(action==='save'?'♥':action==='add-to-list'?'＋':'↗')+'</div><h2 id="slSheetTitle">'+E(copy[0])+'</h2><p>'+E(copy[1])+'</p><div class="sl-sk-guest-actions"><button type="button" class="sl-sk-primary" data-guest="signup">Create free account</button><button type="button" class="sl-sk-ghost" data-guest="login">Sign in</button></div><p class="sl-sk-fine">We’ll finish this for you right after you sign in.</p></div>';
  const m=openSheet(body,opener,'sl-sk-sheet--guest');
  m.querySelectorAll('[data-guest]').forEach(b=>b.onclick=()=>{const tab=b.dataset.guest;closeSheet(true);if(window.SLAuthUI&&window.SLAuthUI.open)window.SLAuthUI.open(tab==='signup'?'signup':'login',opener);else location.href='/'+(tab==='signup'?'signup':'login')+'.html?next='+enc(location.pathname+location.search);});
 }
 async function resumePending(){
  if(!C.token())return;const p=takePending();if(!p||!p.id)return;
  if(p.action==='save'){if(window.SLAuthUI&&window.SLAuthUI.close)try{window.SLAuthUI.close();}catch(_){}
   try{const d=await commit(p.id,true);if(d&&d.favorited)toast((p.name||'Place')+' added to Want to Try','saved',[{label:'Add to list',run:()=>addToList(p.id)}]);}catch(err){toast('Couldn’t finish saving. '+err.message,'error');}}
  else if(p.action==='add-to-list')addToList(p.id);
  else if(p.action==='share-venue')share('venue',p.id,null,{title:p.name});
  else if(p.action==='share-list')share('list',p.id,null,{title:p.name});
  else if(p.action==='plan')location.href=planHref(p.id,p.event_id);
 }
 // ---------- sheet shell ----------
 function closeSheet(keepFocus){if(!sheet)return;const m=sheet;sheet=null;m.classList.remove('sl-open');m.remove();document.body.style.overflow=sheetOverflow||'';if(!keepFocus&&sheetFocus&&sheetFocus.isConnected)try{sheetFocus.focus();}catch(_){}}
 function openSheet(inner,opener,extraClass){
  closeSheet(true);sheetFocus=opener||document.activeElement;sheetOverflow=document.body.style.overflow;
  const m=document.createElement('div');sheet=m;m.id='slListPicker';m.className='sl-sk-overlay sl-open';
  m.innerHTML='<section class="sl-sk-sheet '+(extraClass||'')+'" role="dialog" aria-modal="true" aria-labelledby="slSheetTitle" tabindex="-1"><div class="sl-sk-grab" aria-hidden="true"></div><button type="button" class="sl-sk-close" data-close-picker aria-label="Close">×</button>'+inner+'</section>';
  document.body.appendChild(m);document.body.style.overflow='hidden';
  m.addEventListener('click',ev=>{if(ev.target===m||ev.target.closest('[data-close-picker]'))closeSheet();});
  m.addEventListener('keydown',ev=>{if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();closeSheet();}
   if(ev.key==='Tab'){const c=[...m.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea,select,a[href]')].filter(x=>x.offsetParent!==null||x===document.activeElement);if(!c.length)return;if(ev.shiftKey&&document.activeElement===c[0]){ev.preventDefault();c.at(-1).focus();}else if(!ev.shiftKey&&document.activeElement===c.at(-1)){ev.preventDefault();c[0].focus();}}});
  (window.requestAnimationFrame||(f=>setTimeout(f,0)))(()=>m.classList.add('is-in'));
  (m.querySelector('[data-autofocus]')||m.querySelector('[data-close-picker]')).focus();
  return m;
 }
 function privacyIcon(v){return v==='public'?'🌐':v==='friends'?'👥':'🔒';}
 function privacyLabel(v){return v==='public'?'Public':v==='friends'?'Friends':'Private';}
 function visOf(l){return l.visibility||(l.is_public?'public':'private');}
 function cover(l,size){const photos=(Array.isArray(l.venues)?l.venues:[]).map(v=>photoOf(v)).filter(Boolean).slice(0,4);
  if(!photos.length)return '<span class="sl-sk-cover sl-sk-cover--empty '+(size||'')+'" aria-hidden="true">'+E(l.emoji||'📍')+'</span>';
  return '<span class="sl-sk-cover n'+photos.length+' '+(size||'')+'" aria-hidden="true">'+photos.map(u=>'<img src="'+E(u)+'" alt="" loading="lazy" referrerpolicy="no-referrer">').join('')+(l.emoji?'<b>'+E(l.emoji)+'</b>':'')+'</span>';}
 // Real photos only: stored/proxied thumbnails or credited photos; never a stock placeholder.
 // Small covers use only photos that need no on-image credit; credited photos appear where their credit fits.
 function photoOf(v,credited){if(!v)return null;const c=v.photo_credit;const url=(credited&&c&&typeof c==='object'&&c.url)||v.thumbnail_url||v.image_url||v.venue_image;return C.safeUrl(url,true);}
 // ---------- save to list ----------
 async function addToList(venueId,opener){
  if(!venueId)return;if(!C.token()){guestPrompt('add-to-list',venueId,opener);return;}
  const s=C.token(),e=epoch,meta=metaFrom(venueId,opener);
  const m=openSheet('<header class="sl-sk-head"><p class="sl-sk-kicker">Save to list</p><h2 id="slSheetTitle">'+E(meta.name||'Choose lists')+'</h2></header><div class="sl-sk-body" data-picker-body><div class="sl-sk-skeleton"></div><div class="sl-sk-skeleton"></div><div class="sl-sk-skeleton"></div></div><p class="sl-sk-status" data-picker-status role="status"></p><footer class="sl-sk-foot"><a class="sl-sk-link" href="/my-lists">Manage lists</a><button type="button" class="sl-sk-primary" data-close-picker>Done</button></footer>',opener,'sl-sk-sheet--lists');
  const valid=()=>current(s,e)&&sheet===m,status=t=>{const el=m.querySelector('[data-picker-status]');if(el)el.textContent=t||'';};
  let rows=[],offset=0,more=false,creating=false,createAttempt=null;const busy=new Set();
  const inList=l=>Array.isArray(l.venues)&&l.venues.some(v=>(v.venue_id||v.id)===venueId);
  function render(){const body=m.querySelector('[data-picker-body]');if(!body)return;const fav=!!(known()&&known().has(venueId));
   const editable=rows.filter(l=>l.can_add_venues===true||l.is_owner===true||l.is_owner===undefined);
   body.innerHTML='<ul class="sl-sk-rows" role="list"><li><button type="button" class="sl-sk-row'+(fav?' is-on':'')+'" data-fav-row aria-pressed="'+fav+'"><span class="sl-sk-cover sl-sk-cover--fav" aria-hidden="true">♥</span><span class="sl-sk-row-text"><strong>Want to Try</strong><small>Your saved places</small></span><span class="sl-sk-check" aria-hidden="true"></span></button></li>'+
    editable.map(l=>{const on=inList(l),n=Array.isArray(l.venues)?l.venues.length:Number(l.venue_count)||0;return '<li><button type="button" class="sl-sk-row'+(on?' is-on':'')+(busy.has(l.id)?' is-busy':'')+'" data-list-row="'+E(l.id)+'" aria-pressed="'+on+'">'+cover(l,'sm')+'<span class="sl-sk-row-text"><strong>'+E(l.name)+'</strong><small>'+privacyIcon(visOf(l))+' '+privacyLabel(visOf(l))+' · '+n+(n===1?' place':' places')+(l.is_owner===false?' · shared':'')+'</small></span><span class="sl-sk-check" aria-hidden="true"></span></button></li>';}).join('')+'</ul>'+
    (more?'<button type="button" class="sl-sk-ghost sl-sk-more" data-more-lists>Load more lists</button>':'')+
    (creating?newListForm():'<button type="button" class="sl-sk-new" data-new-list><span aria-hidden="true">＋</span> New list</button>')+
    (!editable.length&&!creating?'<p class="sl-sk-empty">You don’t have any lists yet. Start one for date nights, brunch spots or a weekend plan.</p>':'');
   wire();}
  function newListForm(){return '<form class="sl-sk-newform" data-new-form><label class="sl-sk-label" for="slNewListName">List name</label><input id="slNewListName" name="name" maxlength="80" required placeholder="e.g. Date night ideas" data-autofocus autocomplete="off"><fieldset class="sl-sk-emoji"><legend class="sl-sk-label">Emoji (optional)</legend>'+EMOJI.map((x,i)=>'<label><input type="radio" name="emoji" value="'+E(x)+'"'+(i===0?' checked':'')+'><span>'+E(x)+'</span></label>').join('')+'<label><input type="radio" name="emoji" value=""><span class="sl-sk-none">None</span></label></fieldset><fieldset class="sl-sk-privacy"><legend class="sl-sk-label">Who can see it</legend>'+PRIVACY.map(([v,t,d],i)=>'<label><input type="radio" name="visibility" value="'+v+'"'+(i===0?' checked':'')+'><span><b>'+privacyIcon(v)+' '+t+'</b><small>'+d+'</small></span></label>').join('')+'</fieldset><div class="sl-sk-row-actions"><button type="button" class="sl-sk-ghost" data-cancel-new>Cancel</button><button type="submit" class="sl-sk-primary">Create & save</button></div></form>';}
  function wire(){
   const fav=m.querySelector('[data-fav-row]');if(fav)fav.onclick=async()=>{const want=!(known()&&known().has(venueId));fav.classList.toggle('is-on',want);try{await commit(venueId,want);if(valid())status(want?'Added to Want to Try.':'Removed from Want to Try.');}catch(err){if(valid())status(err.message);}if(valid())render();};
   m.querySelectorAll('[data-list-row]').forEach(b=>b.onclick=()=>toggleList(b.dataset.listRow));
   const moreB=m.querySelector('[data-more-lists]');if(moreB)moreB.onclick=()=>{moreB.disabled=true;load(true);};
   const nb=m.querySelector('[data-new-list]');if(nb)nb.onclick=()=>{creating=true;render();const i=m.querySelector('#slNewListName');if(i)i.focus();};
   const cn=m.querySelector('[data-cancel-new]');if(cn)cn.onclick=()=>{creating=false;render();};
   const f=m.querySelector('[data-new-form]');if(f)f.onsubmit=ev=>{ev.preventDefault();createList(f);};
  }
  async function toggleList(id){
   const l=rows.find(x=>x.id===id);if(!l||busy.has(id))return;const on=inList(l);busy.add(id);
   const before=Array.isArray(l.venues)?l.venues.slice():[];l.venues=on?before.filter(v=>(v.venue_id||v.id)!==venueId):[{id:venueId,venue_id:venueId},...before];render();
   const attempt=async()=>on?C.request('/lists/'+enc(id)+'/venues/'+enc(venueId),{method:'DELETE',body:{revision:l.revision}}):C.request('/lists/'+enc(id)+'/venues',{method:'POST',body:{venue_id:venueId}});
   try{let d;try{d=await attempt();}catch(err){if(on&&(err.status===409||err.status===428)){const fresh=await C.request('/lists/'+enc(id));if(!valid())return;l.revision=fresh.list.revision;d=await attempt();}else throw err;}
    if(!valid())return;if(d.success!==true&&d.ok!==true)throw new Error('The change was not confirmed.');if(Number.isSafeInteger(d.revision))l.revision=d.revision;
    status(on?'Removed from '+l.name+'.':'Saved to '+l.name+'.');broadcast({list_id:id,venue_id:venueId,in_list:!on,confirmed:true});
   }catch(err){if(!valid())return;l.venues=before;status(err.message||'That change didn’t save.');}
   finally{busy.delete(id);if(valid())render();}
  }
  async function createList(form){
   const name=form.elements.name.value.trim();if(!name)return;const visibility=(form.querySelector('[name=visibility]:checked')||{}).value||'private',emoji=(form.querySelector('[name=emoji]:checked')||{}).value||'';
   const body={name,visibility,...(emoji?{emoji}:{})};const sig=JSON.stringify(body);if(!createAttempt||createAttempt.sig!==sig)createAttempt={sig,id:uuid()};body.client_id=createAttempt.id;
   const btn=form.querySelector('[type=submit]');btn.disabled=true;status('Creating '+name+'…');
   try{const d=await C.request('/lists',{method:'POST',body});if(!valid())return;if(!d.list||d.list.id!==body.client_id)throw new Error('List creation was not confirmed. Retry to check the same list.');
    createAttempt=null;rows=[{...d.list,venues:d.list.venues||[]},...rows.filter(r=>r.id!==d.list.id)];creating=false;render();broadcast({list_id:d.list.id,created:true,confirmed:true});await toggleList(d.list.id);
   }catch(err){if(valid()){status(err.message);btn.disabled=false;}}
  }
  async function load(next){try{const d=await C.request('/lists'+(next?'?limit=100&offset='+offset:''));if(!valid())return;if(!Array.isArray(d.lists))throw new Error('The lists response was incomplete.');
    rows=next?[...new Map([...rows,...d.lists].map(l=>[l.id,l])).values()]:d.lists;offset=(next?offset:0)+d.lists.length;more=d.has_more===true;render();}
   catch(err){if(!valid())return;const body=m.querySelector('[data-picker-body]');body.innerHTML='<p class="sl-sk-empty">Lists could not be loaded.</p><button type="button" class="sl-sk-ghost" data-retry-picker>Retry</button>';status(err.message);body.querySelector('[data-retry-picker]').onclick=()=>load(false);}}
  await load(false);
 }
 // ---------- share ----------
 const ORIGIN=/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(location.origin)?location.origin:'https://scenelink.app';
 async function share(kind,id,opener,info){
  kind=kind==='list'?'list':'venue';if(!id)return;info=info||{};
  const s=C.token(),e=epoch;let title=info.title,link='',vis=info.visibility,listRow=null;
  if(kind==='venue'){const meta=metaFrom(id,opener);title=title||meta.name;if(meta.slug)link=ORIGIN+'/venues/'+enc(meta.slug);
   if(!meta.slug){try{const d=await C.request('/venues/'+enc(id));const v=d.venue||d;if(v&&v.slug){remember(id,{slug:v.slug,name:v.name});link=ORIGIN+'/venues/'+enc(v.slug);title=title||v.name;}}catch(_){}}
   if(!link)link=ORIGIN+'/explore?venue='+enc(id);}
  else{link=ORIGIN+'/lists/'+enc(id);if(C.token()){try{const d=await C.request('/lists/'+enc(id));listRow=d.list;title=title||listRow.name;vis=visOf(listRow);if(vis!=='public')link=ORIGIN+'/my-lists?list='+enc(id);}catch(_){}}}
  if(!current(s,e))return;
  const privateList=kind==='list'&&vis==='private';
  const linkBlock='<section class="sl-sk-linkshare"><h3 class="sl-sk-label">Share a link</h3>'+(privateList?'<p class="sl-sk-note">This list is private, so it has no public link. Make it Friends or Public to share it.</p>'+(listRow&&listRow.is_owner?'<div class="sl-sk-row-actions sl-sk-left"><button type="button" class="sl-sk-ghost" data-make="friends">👥 Make friends-only</button><button type="button" class="sl-sk-ghost" data-make="public">🌐 Make public</button></div>':''):
   '<div class="sl-sk-linkrow"><input class="sl-sk-linkfield" readonly value="'+E(link)+'" aria-label="Share link"><button type="button" class="sl-sk-ghost" data-copy>Copy</button>'+(navigator.share?'<button type="button" class="sl-sk-ghost" data-native>More…</button>':'')+'</div>'+(kind==='list'&&vis==='friends'?'<p class="sl-sk-fine">Only your SceneLink friends can open this list.</p>':'')+'')+'</section>';
  const friendsBlock=C.token()?'<section class="sl-sk-friends"><h3 class="sl-sk-label">Send to friends</h3><input type="search" class="sl-sk-search" placeholder="Search friends" aria-label="Search friends" data-friend-q><div class="sl-sk-friendlist" data-friends role="group" aria-label="Friends"><div class="sl-sk-skeleton"></div><div class="sl-sk-skeleton"></div></div><label class="sl-sk-label" for="slShareNote">Add a note (optional)</label><textarea id="slShareNote" maxlength="280" rows="2" placeholder="'+(kind==='list'?'Thought you’d like this list…':'You have to try this place…')+'" data-note></textarea><button type="button" class="sl-sk-primary sl-sk-send" data-send disabled>Choose friends</button></section>':
   '<section class="sl-sk-friends"><p class="sl-sk-note">Sign in to send this straight to your SceneLink friends.</p><button type="button" class="sl-sk-ghost" data-guest-share>Sign in to send</button></section>';
  const m=openSheet('<header class="sl-sk-head"><p class="sl-sk-kicker">'+(kind==='list'?'Share list':'Share place')+'</p><h2 id="slSheetTitle">'+E(title||'SceneLink')+'</h2></header><div class="sl-sk-body">'+(privateList?'':friendsBlock)+linkBlock+'</div><p class="sl-sk-status" data-picker-status role="status"></p>',opener,'sl-sk-sheet--share');
  const valid=()=>current(s,e)&&sheet===m,status=t=>{const el=m.querySelector('[data-picker-status]');if(el)el.textContent=t||'';};
  const copy=m.querySelector('[data-copy]');if(copy)copy.onclick=async()=>{const f=m.querySelector('.sl-sk-linkfield');try{await navigator.clipboard.writeText(link);}catch(_){f.select();try{document.execCommand('copy');}catch(__){}}copy.textContent='Copied ✓';status('Link copied.');setTimeout(()=>{if(copy.isConnected)copy.textContent='Copy';},2000);};
  const nat=m.querySelector('[data-native]');if(nat)nat.onclick=async()=>{try{await navigator.share({title:(title||'SceneLink')+' · SceneLink',text:kind==='list'?'A SceneLink list: '+(title||''):(title||'')+' on SceneLink',url:link});status('Shared.');}catch(err){if(err&&err.name!=='AbortError')status('Sharing was not available. Copy the link instead.');}};
  m.querySelectorAll('[data-make]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const d=await C.request('/lists/'+enc(id),{method:'PATCH',body:{visibility:b.dataset.make,revision:listRow.revision}});if(!valid())return;broadcast({list_id:id,visibility:b.dataset.make,confirmed:true});closeSheet(true);share('list',id,opener,{title:d.list.name});}catch(err){if(valid()){status(err.message);b.disabled=false;}}});
  const gs=m.querySelector('[data-guest-share]');if(gs)gs.onclick=()=>guestPrompt(kind==='list'?'share-list':'share-venue',id,opener,{title});
  const box=m.querySelector('[data-friends]');if(!box)return;
  let friends=[],picked=new Set(),attempt=null,sending=false;
  function drawFriends(){const q=(m.querySelector('[data-friend-q]').value||'').trim().toLowerCase();const shown=friends.filter(f=>!q||(String(f.display_name||'')+' '+String(f.username||'')).toLowerCase().includes(q));
   box.innerHTML=friends.length?(shown.length?shown.map(f=>{const on=picked.has(f.id),nm=f.display_name||f.username||'Friend';return '<button type="button" class="sl-sk-friend'+(on?' is-on':'')+'" data-friend="'+E(f.id)+'" aria-pressed="'+on+'"><span class="sl-sk-avatar" aria-hidden="true">'+(C.safeUrl(f.avatar_url)?'<img src="'+E(C.safeUrl(f.avatar_url))+'" alt="">':E(nm.trim().charAt(0).toUpperCase()||'?'))+'</span><span class="sl-sk-friend-name">'+E(nm)+'</span><small>@'+E(f.username||'')+'</small><span class="sl-sk-check" aria-hidden="true"></span></button>';}).join(''):'<p class="sl-sk-empty">No friends match “'+E(q)+'”.</p>'):'<p class="sl-sk-empty">No friends yet. <a href="/profile#friends">Find friends</a> to share places in SceneLink.</p>';
   box.querySelectorAll('[data-friend]').forEach(b=>b.onclick=()=>{const fid=b.dataset.friend;if(picked.has(fid))picked.delete(fid);else if(picked.size<10)picked.add(fid);else status('You can send to up to 10 friends at a time.');drawFriends();});
   const send=m.querySelector('[data-send]');send.disabled=!picked.size||sending;send.textContent=sending?'Sending…':picked.size?'Send to '+picked.size+(picked.size===1?' friend':' friends'):'Choose friends';}
  m.querySelector('[data-friend-q]').oninput=drawFriends;
  m.querySelector('[data-send]').onclick=async()=>{if(!picked.size||sending)return;const note=m.querySelector('[data-note]').value.trim();const body={kind,id,user_ids:[...picked].sort(),note};const sig=JSON.stringify(body);if(!attempt||attempt.sig!==sig)attempt={sig,id:uuid()};body.client_id=attempt.id;
   sending=true;drawFriends();status('');
   try{const d=await C.request('/share',{method:'POST',body});if(!valid())return;if(d.ok!==true||!Array.isArray(d.delivered))throw new Error('Sending was not confirmed. Retry to check the same share.');
    attempt=null;const n=d.delivered.length,names=friends.filter(f=>picked.has(f.id)).map(f=>f.display_name||f.username);closeSheet();toast('Sent to '+(n===1?names[0]||'1 friend':n+' friends'),'info',[{label:'Open messages',run:()=>{location.href='/messages';}}]);
   }catch(err){if(!valid())return;sending=false;drawFriends();status(err.message||'Sending failed.');}};
  try{const d=await C.request('/friends?limit=100&offset=0');if(!valid())return;friends=Array.isArray(d.friends)?d.friends:[];drawFriends();}catch(err){if(valid()){box.innerHTML='<p class="sl-sk-empty">Friends could not be loaded.</p>';status(err.message);}}
 }
 // ---------- wiring ----------
 function authChanged(){const next=C.token();if(next===session)return;session=next;epoch++;loadSerial++;favorites=null;cached=next?readCache():null;inflight.clear();closeSheet(true);hideToast();window._slSavedVenues={};const st=document.getElementById('slVenueActionStatus');if(st)st.textContent='';if(!next)writeCache();syncButtons();refresh().then(()=>{if(C.token()===next)resumePending();});}
 window.SLVenueActions={save,setFavorite:commit,addToList,share,refresh:()=>refresh(),syncButtons,isSaved:id=>favorites?favorites.has(id):undefined,toast,bar,icon:iconSvg,planHref,directionsHref,bookHref,bookLabel};
 document.addEventListener('click',e=>{
  const more=e.target.closest('[data-sl-more]');
  if(more){const host=more.closest('.sl-place-actions');const menu=host&&host.querySelector('.sl-place-menu');if(menu){const open=menu.hidden;document.querySelectorAll('.sl-place-menu').forEach(m=>{m.hidden=true;});menu.hidden=!open;more.setAttribute('aria-expanded',String(open));}return;}
  if(!e.target.closest('.sl-place-menu'))document.querySelectorAll('.sl-place-menu').forEach(m=>{m.hidden=true;});
  const b=e.target.closest('[data-sl-action="save"],[data-sl-action="plan"],[data-sl-action="add-to-list"],[data-sl-action="share"],.sl-rp-save');if(!b)return;
  if(b.dataset.slAction==='share'){const kind=b.dataset.slShareKind==='list'?'list':'venue',sid=kind==='list'?b.dataset.slListId:idFor(b);if(!sid)return;e.preventDefault();e.stopImmediatePropagation();share(kind,sid,b,{title:b.dataset.slShareTitle});return;}
  const id=idFor(b);if(!id)return;e.preventDefault();e.stopImmediatePropagation();if(b.dataset.slAction==='plan'){if(!C.token()){guestPrompt('plan',id,b,{event_id:b.dataset.slEventId});return;}window.location.href=planHref(id,b.dataset.slEventId);}else addToList(id,b);},true);
 ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(type=>{window.addEventListener(type,authChanged);document.addEventListener(type,authChanged);});
 window.addEventListener('storage',e=>{if(e.key===null||e.key==='sl_jwt_token')authChanged();});
 try{if(window.BroadcastChannel){channel=new BroadcastChannel('sl-saves');channel.onmessage=ev=>{if(ev.data&&ev.data.t===hash(C.token()))refresh();};}}catch(_){channel=null;}
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&C.token()&&Date.now()-lastRefresh>20000)refresh();});
 function boot(){refresh().then(()=>resumePending());new MutationObserver(syncButtons).observe(document.body,{childList:true,subtree:true});syncButtons();}
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
