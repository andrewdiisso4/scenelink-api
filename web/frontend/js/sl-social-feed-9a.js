/**
 * SceneLink — Phase 9A Social Feed Hub (js/sl-social-feed-9a.js)
 *
 * Drives social-feed.html using window.SL.social.*. Populates the EXISTING shell:
 *   #socialLanding  (logged-out premium landing — shown when not authed)
 *   #socialFeed     (logged-in hub — composer, feed, sidebar)
 *
 * Real data only. No fakes. Loaders clear on success/failure/timeout/logged-out.
 * Never blocks the app shell. Pagination via cursor. Friend requests, suggestions,
 * stats, trending, messages preview, notifications preview — all real.
 *
 * Requires: js/sl-social-core.js (window.SL.social)
 */
(function () {
  'use strict';

  function ready(fn){ if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',fn); else fn(); }

  function social(){ return (window.SL && window.SL.social) || null; }
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function $(id){ return document.getElementById(id); }
  function initial(name){ return (String(name||'S').trim().charAt(0)||'S').toUpperCase(); }
  function timeAgo(iso){
    if(!iso) return 'Just now';
    var t=new Date(iso).getTime();if(!isFinite(t))return '';
    var s=Math.floor((Date.now()-t)/1000);
    if(s<60) return 'Just now';
    if(s<3600) return Math.floor(s/60)+'m';
    if(s<86400) return Math.floor(s/3600)+'h';
    if(s<604800) return Math.floor(s/86400)+'d';
    var d=new Date(t),now=new Date();
    return d.toLocaleDateString(undefined,d.getFullYear()===now.getFullYear()?{month:'short',day:'numeric'}:{month:'short',day:'numeric',year:'numeric'});
  }
  function fullDate(iso){ try{ return new Date(iso).toLocaleString(undefined,{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}); }catch(_){ return ''; } }
  function avatarHtml(url, name, size){
    size = size||40;
    var st='width:'+size+'px;height:'+size+'px;font-size:'+Math.round(size*0.42)+'px';
    if(url){
      return '<img class="sf2-av" src="'+esc(url)+'" alt="" width="'+size+'" height="'+size+'" loading="lazy" referrerpolicy="no-referrer" style="'+st+'" data-initial="'+esc(initial(name))+'">';
    }
    return '<span class="sf2-av sf2-av-letter" style="'+st+'" aria-hidden="true">'+esc(initial(name))+'</span>';
  }
  // Text with @mentions and links made tappable. Everything else stays escaped.
  function richText(s){
    return esc(s).replace(/(^|[^A-Za-z0-9_@&])@([A-Za-z0-9_.]{2,30})/g,function(m,pre,h){h=h.replace(/\.+$/,'');return pre+'<a class="sf2-mention" href="/profile?u='+encodeURIComponent(h)+'">@'+h+'</a>';})
      .replace(/\bhttps:\/\/[^\s<]+/g,function(u){return '<a href="'+u+'" target="_blank" rel="noopener noreferrer nofollow">'+u.replace(/^https:\/\//,'').slice(0,48)+(u.length>56?'…':'')+'</a>';});
  }
  var FOCUS_POST=(function(){try{var v=new URLSearchParams(location.search).get('post');return /^[0-9a-f-]{36}$/i.test(v||'')?v:null;}catch(_){return null;}})();
  var STATE = {
    me: null,
    feed: [],
    nextCursor: null,
    hasMore: false,
    loadingFeed: false,
    feedRequest: 0,
    activeTab: 'all',
    mediaEnabled: false,
    booted: false,
    session: null,
    epoch: 0,
    postBusy: false,
    postAttempt: null,
    commentAttempts: Object.create(null),
    focusPost: FOCUS_POST,
    focusLoaded: false,
    focusOpened: false
  };

  function sessionToken(){
    try {
      if(window.SLAuth && window.SLAuth.getToken) return window.SLAuth.getToken() || '';
      if(window.SLApi && window.SLApi.getToken) return window.SLApi.getToken() || '';
      return localStorage.getItem('sl_jwt_token') || '';
    } catch(_){ return ''; }
  }
  function forSession(callback){
    var epoch=STATE.epoch, token=STATE.session;
    return function(){
      if(epoch!==STATE.epoch || token!==sessionToken()) return;
      return callback.apply(this,arguments);
    };
  }
  var sessionCleanups=[];
  function clearPrivateState(){
    sessionCleanups.splice(0).forEach(function(close){close();});
    STATE.me=null;STATE.feed=[];STATE.nextCursor=null;STATE.hasMore=false;STATE.loadingFeed=false;
    STATE.feedRequest++;STATE.activeTab='all';renderFeedTabs();
    STATE.pendingImage=null;STATE.mediaEnabled=false;pendingVenue=null;STATE.postBusy=false;STATE.postAttempt=null;STATE.commentAttempts=Object.create(null);
    ['sfFeedContent','sfSuggestions','sfTrending','sfStories','sfComposerExtra','sfPostStatus'].forEach(function(id){var el=$(id);if(el)el.innerHTML='';});
    ['sfRequestsCard','sfMessagesCard'].forEach(function(id){var el=$(id);if(el)el.remove();});
    ['sfStatCheckins','sfStatReviews','sfStatSaved','sfStatScene'].forEach(function(id){setText(id,'—');});
    var avatar=$('sfUserAvatar');if(avatar)avatar.textContent='?';
    var input=$('sfCreateInput');if(input){input.value='';input.placeholder="Share what you're up to tonight...";}
    var post=$('sfPostBtn');if(post){post.disabled=false;post.textContent='Post';}
    var audience=$('sfAudience');if(audience)audience.value='friends';
    document.querySelectorAll('[data-sf-session-toast]').forEach(function(el){el.remove();});
  }

  // ── Boot / auth toggle ──────────────────────────────────────────────
  function boot(force){
    var s = social();
    var landing = $('socialLanding');
    var feed = $('socialFeed');
    if(!landing || !feed){ return; } // not the social page shell

    if(!s){
      // social core failed to load → show landing (logged-out clean state), never spin
      showLanding(); 
      return;
    }

    var next=sessionToken();
    if(STATE.session===next && force!==true) return;
    var changed=STATE.session!==next;STATE.session=next;STATE.epoch++;
    if(changed)clearPrivateState();
    if(s.isLoggedIn()){
      showFeed();
      loadMe().then(forSession(function(){
        if(!STATE.me){
          var content=$('sfFeedContent');if(content){content.innerHTML=errorState('Could not load your account.', 'sfRetryAccount');var retry=$('sfRetryAccount');if(retry)retry.onclick=function(){boot(true);};}
          return;
        }
        renderComposerIdentity();
        wireComposerExpand();wirePullToRefresh();var rf=$('sf2Refresh');if(rf&&!rf.dataset.w){rf.dataset.w='1';rf.addEventListener('click',function(){rf.classList.add('spin');setTimeout(function(){rf.classList.remove('spin');},700);refreshFeed(false);});}
        loadFeed(true);
        var qs=new URLSearchParams(location.search);if(qs.get('compose')==='visit')setTimeout(openVenuePicker,300);else if(qs.get('compose')){var ci=$('sfCreateInput');if(ci)setTimeout(function(){ci.focus();},300);}
        loadSidebar();
        detectMedia();
      }));
    } else {
      showLanding();
    }
  }

  function askSignIn(){
    if(window.SLAuth && typeof window.SLAuth.openLogin==='function') window.SLAuth.openLogin('login');
    else { var trigger=document.querySelector('.sl-auth-trigger'); if(trigger) trigger.click(); }
  }
  function showLanding(){
    STATE.epoch++;clearPrivateState();
    var landing=$('socialLanding'), feed=$('socialFeed');
    if(landing){ landing.classList.remove('hidden'); landing.style.display=''; }
    if(feed){ feed.classList.remove('active'); feed.style.display='none'; }
    loadPublicPreview();
  }
  function loadPublicPreview(){
    var host=$('slHeroActivityFeed'), s=social();
    if(!host || !s || sessionToken()) return;
    var epoch=STATE.epoch, original=host.innerHTML;
    s.getFeed(null,5,'all').then(function(r){
      if(epoch!==STATE.epoch || sessionToken() || !host.isConnected) return;
      var items=r.ok && r.data && r.data.items;
      if(!Array.isArray(items) || !items.length){ host.innerHTML=original; return; }
      host.innerHTML=items.map(function(x){
        var who=esc(x.display_name||x.username||'SceneLink member');
        var line=esc(String(x.body||x.venue_name||'Shared a public update').slice(0,160));
        return '<article class="sl-preview-item"><strong>'+who+'</strong><p>'+line+'</p><button type="button" class="sl-auth-trigger" data-guest-action="like">Sign in to like</button> <button type="button" class="sl-auth-trigger" data-guest-action="comment">Sign in to comment</button></article>';
      }).join('')+'<p>Public posts only. Sign in to like, comment, or see friends.</p>';
      host.querySelectorAll('[data-guest-action]').forEach(function(button){ button.addEventListener('click', function(event){ event.preventDefault(); askSignIn(); }); });
    }).catch(function(){ if(epoch===STATE.epoch && host.isConnected && !sessionToken()) host.innerHTML=original; });
  }
  function showFeed(){
    var landing=$('socialLanding'), feed=$('socialFeed');
    if(landing){ landing.classList.add('hidden'); landing.style.display='none'; }
    if(feed){ feed.classList.add('active'); feed.style.display=''; }
  }

  function loadMe(){
    var s=social();
    return s.getMe().then(forSession(function(r){
      STATE.me = (r.ok && r.data && (r.data.user||r.data)) || null;
      if(!STATE.me && r.loggedOut){ showLanding(); }
      return STATE.me;
    }));
  }

  // ── Composer identity + actions ─────────────────────────────────────
  function renderComposerIdentity(){
    var av=$('sfUserAvatar');
    if(av && STATE.me){
      var name = STATE.me.display_name || (STATE.me.email||'').split('@')[0] || 'you';
      av.outerHTML = '<div id="sfUserAvatar">'+avatarHtml(STATE.me.avatar_url, name, 40)+'</div>';
    }
    var input=$('sfCreateInput');
    if(input && STATE.me){
      var fn=(STATE.me.display_name||'').split(' ')[0]||'';
      input.placeholder = fn ? ("What's the move tonight, "+fn+'?') : "Share what you're up to tonight...";
    }
  }

  function detectMedia(){
    var s=social();
    s.getMediaCapability().then(forSession(function(r){
      STATE.mediaEnabled = !!(r.ok && r.data && r.data.enabled===true && r.data.contract==='server-upload-v1');
      // Photo availability is explicit; this does not enable the provider.
      var photoBtn = document.querySelector('.sf-create-action[data-act="photo"]');
      if(photoBtn){photoBtn.setAttribute('title',STATE.mediaEnabled?'Choose a PNG, JPEG or WebP image up to 4 MB':'Photo uploads are not connected');photoBtn.style.opacity=STATE.mediaEnabled?'':'0.55';}
    }));
  }

  function wireComposer(){
    var input=$('sfCreateInput');
    var postBtn=$('sfPostBtn');
    var composer=document.querySelector('.sf-create');
    if(composer&&!$('sfAudience')){
      var label=document.createElement('label');label.className='sf-post-audience';
      label.innerHTML='<span class="sf2-aud-label">Audience</span> <select id="sfAudience" aria-label="Post audience"><option value="friends">Friends</option><option value="public">Public</option><option value="private">Only me</option></select>';
      composer.insertBefore(label,composer.querySelector('.sf-create-bottom'));
    }
    if(composer&&!$('sfPostStatus')){var postStatus=document.createElement('p');postStatus.id='sfPostStatus';postStatus.setAttribute('role','status');postStatus.style.cssText='font-size:13px;color:#ccc';composer.appendChild(postStatus);}
    var actions=document.querySelectorAll('.sf-create-action');

    if(postBtn && input){
      postBtn.addEventListener('click', submitPost);
      input.addEventListener('keydown', function(e){
        if(e.isComposing)return;
        if((e.key==='Enter') && (e.metaKey||e.ctrlKey)){ e.preventDefault(); submitPost(); }
      });
    }

    // Tag legacy Photo / Plan controls. Visit logging always goes through the venue form.
    actions.forEach(function(btn){
      var label=(btn.textContent||'').toLowerCase();
      if(label.indexOf('photo')>=0) btn.setAttribute('data-act','photo');
      else if(label.indexOf('plan')>=0) btn.setAttribute('data-act','plan');
      btn.addEventListener('click', function(){ onComposerAction(btn.getAttribute('data-act')); });
    });

    // tabs
    // Delegated so tabs added later (Following) work too.
    document.addEventListener('click', function(e){
      var tab=e.target.closest&&e.target.closest('.sf-tab'); if(!tab) return;
      var scope=tab.getAttribute('data-tab');
      if(!['all','following','friends'].includes(scope) || STATE.activeTab===scope) return;
      STATE.activeTab=scope;
      renderFeedTabs();
      // Guests can change tabs. Friends and Following stay signed-in reads, so a
      // signed-out click must not hit the feed guard or look stuck on All.
      if(!STATE.me) return;
      loadFeed(true);
    });
  }

  function renderFeedTabs(){
    document.querySelectorAll('.sf-tab').forEach(function(tab){
      var active=tab.getAttribute('data-tab')===STATE.activeTab;
      tab.classList.toggle('active',active);
      tab.setAttribute('aria-pressed',String(active));
    });
  }

  var pendingVenue = null; // for attaching a venue to a post
  function onComposerAction(act){
    if(act==='visit'){ openVenuePicker(); }
    else if(act==='photo'){
      if(!STATE.mediaEnabled){ toast('Photo uploads are not connected.'); return; }
      openPhotoPicker();
    }
    else if(act==='plan'){ window.location.href='plan-with-friends.html'; }
  }

  function postSubmissionId(){
    if(window.crypto && window.crypto.randomUUID)return window.crypto.randomUUID();
    if(!window.crypto || !window.crypto.getRandomValues)throw Error('Use a secure browser to post safely.');
    var bytes=window.crypto.getRandomValues(new Uint8Array(16));bytes[6]=bytes[6]&15|64;bytes[8]=bytes[8]&63|128;
    var h=Array.from(bytes,function(b){return b.toString(16).padStart(2,'0');}).join('');
    return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
  }
  function submitPost(){
    var input=$('sfCreateInput'); var postBtn=$('sfPostBtn');
    if(!input || !postBtn || STATE.postBusy || !STATE.me || STATE.session!==sessionToken()) return;
    var body=(input.value||'').trim();
    if(!body && !pendingVenue && !STATE.pendingImage){ input.focus(); return; }
    var payload={ body: body, audience: $('sfAudience') ? $('sfAudience').value : 'friends' };
    if(pendingVenue) payload.venue_id = pendingVenue.id;
    if(STATE.pendingImage) payload.image_url = STATE.pendingImage;
    var fingerprint=JSON.stringify(payload),attempt=STATE.postAttempt;
    try {if(!attempt||attempt.fingerprint!==fingerprint)attempt={id:postSubmissionId(),fingerprint:fingerprint};}
    catch(e){setText('sfPostStatus',e.message);return;}
    STATE.postAttempt=attempt;payload.client_id=attempt.id;STATE.postBusy=true;
    postBtn.disabled=true;postBtn.textContent='Posting…';setText('sfPostStatus','Saving your post…');
    social().createPost(payload).then(forSession(function(r){
      STATE.postBusy=false;postBtn.disabled=false;postBtn.textContent='Post';
      if(r.ok && (!r.data || !r.data.post || r.data.post.id!==attempt.id))r={ok:false,error:'The service did not confirm the saved post.'};
      if(r.ok){
        STATE.postAttempt=null;
        // Do not erase text or attachments added while the earlier post was saving.
        if(input.value.trim()===body)input.value='';
        if(pendingVenue && pendingVenue.id===payload.venue_id)pendingVenue=null;
        if(STATE.pendingImage===payload.image_url)STATE.pendingImage=null;
        if(!pendingVenue&&!STATE.pendingImage)clearComposerExtras();
        setText('sfPostStatus','Post saved.');setTimeout(forSession(function(){var ps=$('sfPostStatus');if(ps&&ps.textContent==='Post saved.')ps.textContent='';}),3000);var cr=document.querySelector('.sf-create');if(cr&&!input.value.trim()){cr.classList.remove('is-open');input.style.height='';input.blur();}loadFeed(true);loadSidebar();
      } else if(r.loggedOut){ showLanding(); }
      else {setText('sfPostStatus',(r.error||'Posting was not confirmed.')+' Try again without changing the post to avoid duplicates.');}
    }));
  }

  function clearComposerExtras(){
    var ex=$('sfComposerExtra'); if(ex) ex.innerHTML='';
  }
  function setComposerExtra(html){
    var create=document.querySelector('.sf-create');
    var ex=$('sfComposerExtra');
    if(!ex && create){ ex=document.createElement('div'); ex.id='sfComposerExtra'; ex.style.cssText='margin-top:8px;'; create.appendChild(ex); }
    if(ex) ex.innerHTML=html;
  }

  // ── Pick a venue to open its explicit visit form; never log on selection. ──
  function openVenuePicker(){
    var html='<div style="display:flex;gap:8px;align-items:center;background:#0c0c0c;border:1px solid rgba(212,175,55,.25);border-radius:10px;padding:8px;">'+
      '<i class="fas fa-location-dot" style="color:#D4AF37;"></i>'+
      '<input id="sfVenueSearch" aria-label="Find a venue to mark Been" placeholder="Find a venue to mark Been…" '+
        'style="flex:1;background:none;border:none;color:#fff;font-size:13px;outline:none;">'+
      '<button type="button" id="sfVenueCancel" aria-label="Close venue search" style="background:none;border:none;color:rgba(255,255,255,.4);cursor:pointer;font-size:16px;">&times;</button>'+
      '</div><div id="sfVenueResults" style="margin-top:6px;"></div>';
    setComposerExtra(html);
    var inp=$('sfVenueSearch'); if(inp) inp.focus();
    var cancel=$('sfVenueCancel'); if(cancel) cancel.addEventListener('click', clearComposerExtras);
    if(inp){
      var t=null;
      inp.addEventListener('input', forSession(function(){
        clearTimeout(t);
        var q=inp.value.trim();
        if(q.length<2){ $('sfVenueResults').innerHTML=''; return; }
        t=setTimeout(forSession(function(){ if(inp.isConnected && inp.value.trim()===q) searchVenues(q,inp); }), 250);
      }));
    }
  }

  function searchVenues(q,input){
    var box=$('sfVenueResults'); if(!box) return;
    function current(){return box.isConnected && input.isConnected && input.value.trim()===q;}
    box.innerHTML='<div role="status">Searching…</div>';
    // venue search endpoint (public)
    fetch((window.SL_CONFIG&&window.SL_CONFIG.API_BASE_URL||'/api')+'/venues/search?q='+encodeURIComponent(q)+'&limit=6')
      .then(forSession(function(r){ if(!r.ok) throw Error('Search unavailable'); return r.json(); }))
      .then(forSession(function(d){
        if(!current()) return;
        var list = d && (d.venues || d.items || d.results);
        if(!Array.isArray(list)) throw Error('Search unavailable');
        list=list.filter(function(v){return v && typeof v.id==='string' && v.id && typeof v.name==='string' && v.name;});
        if(!list.length){ box.innerHTML='<div style="color:rgba(255,255,255,.4);font-size:12px;padding:6px;">No venues found.</div>'; return; }
        box.innerHTML = list.map(function(v){
          return '<a class="sf-venue-result" href="/explore?venue='+encodeURIComponent(v.id)+'" '+
            'style="display:flex;width:100%;text-align:left;gap:8px;align-items:center;background:#141414;border:1px solid rgba(255,255,255,.05);border-radius:8px;padding:8px;margin-bottom:4px;cursor:pointer;color:#fff;">'+
            '<i class="fas fa-martini-glass" style="color:#D4AF37;font-size:12px;"></i>'+
            '<span style="font-size:13px;">'+esc(v.name)+(v.neighborhood?' <span style="color:rgba(255,255,255,.4);">· '+esc(v.neighborhood)+'</span>':'')+'</span>'+
            '</a>';
        }).join('');
        box.querySelectorAll('.sf-venue-result').forEach(function(b){
          b.addEventListener('click', function(event){
            if(!window.SLVenueDetail || typeof window.SLVenueDetail.open!=='function' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            window.SLVenueDetail.open(new URL(b.href).searchParams.get('venue'));
          });
        });
      }))
      .catch(forSession(function(){ if(current()) box.innerHTML='<div role="status">Venue search is unavailable. Try again or <a href="/explore">open Explore</a>.</div>'; }));
  }

  function openPhotoPicker(){
    var inp=document.createElement('input');
    inp.type='file'; inp.accept='image/png,image/jpeg,image/webp';
    inp.addEventListener('change', forSession(function(){
      var f=inp.files&&inp.files[0]; if(!f) return;
      setComposerExtra('<div style="color:rgba(255,255,255,.5);font-size:12px;">Uploading photo…</div>');
      social().uploadMedia(f,'post').then(forSession(function(r){
        if(r.ok&&r.url){ STATE.pendingImage=r.url;
          setComposerExtra('<div style="position:relative;display:inline-block;"><img src="'+esc(r.url)+'" style="max-height:120px;border-radius:8px;"><button onclick="window.__sfClearImg&&window.__sfClearImg()" style="position:absolute;top:4px;right:4px;background:rgba(0,0,0,.7);border:none;color:#fff;border-radius:50%;width:24px;height:24px;cursor:pointer;">&times;</button></div>');
          window.__sfClearImg=function(){ STATE.pendingImage=null; clearComposerExtras(); };
        } else if(r.pending_review){setComposerExtra('<p role="status">'+esc(r.error)+'</p>');}
        else { setComposerExtra('<div style="color:#f66;font-size:12px;">'+esc(r.error||'Upload failed')+'</div>'); }
      }));
    }));
    inp.click();
  }

  // ── Feed ────────────────────────────────────────────────────────────
  function loadFeed(reset){
    var content=$('sfFeedContent'); if(!content || !STATE.me) return;
    if(!reset && (STATE.loadingFeed || !STATE.nextCursor)) return;
    var request=++STATE.feedRequest, scope=STATE.activeTab, settled=false;
    STATE.loadingFeed=true;
    if(reset){ STATE.feed=[]; STATE.nextCursor=null; STATE.hasMore=false; content.innerHTML = skeletonFeed(); }
    var cursor = reset ? null : STATE.nextCursor;
    function current(){return request===STATE.feedRequest && scope===STATE.activeTab && !settled;}
    function showError(message){
      if(!current()) return;
      settled=true;
      STATE.loadingFeed=false;
      if(reset){ content.innerHTML=errorState(message,'sfRetryFeed');wireRetry(); }
      else {
        var more=$('sfLoadMore');
        if(more){more.disabled=false;more.textContent='Try loading more again';}
        var error=$('sfFeedPageError');
        if(error)error.textContent=message;
      }
    }
    var guard=setTimeout(forSession(function(){showError('Feed is taking too long.');}),13000);
    social().getFeed(cursor,15,scope).then(forSession(function(r){
      clearTimeout(guard);if(!current())return;
      if(r.loggedOut){ showLanding(); return; }
      var d=r.data||{};
      if(!r.ok || !Array.isArray(d.items) || d.items.some(function(x){return !x || typeof x.id!=='string' || !x.id || !['post','checkin','review','ranking','list_share','save','plan'].includes(x.kind);}) ||
        (d.has_more && (typeof d.next_cursor!=='string' || !d.next_cursor || d.next_cursor===cursor))){
        showError('Could not load this activity.');return;
      }
      settled=true;
      STATE.loadingFeed=false;
      var seen=new Set(STATE.feed.map(function(x){return x.kind+':'+x.id;}));
      d.items.forEach(function(x){var key=x.kind+':'+x.id;if(!seen.has(key)){seen.add(key);STATE.feed.push(x);}});
      STATE.nextCursor = d.next_cursor || null;
      STATE.hasMore = !!d.has_more;
      renderFeed();
      if(reset)ensureFocusPost();
    })).catch(forSession(function(){clearTimeout(guard);showError('Could not load this activity.');}));
  }

  function wireRetry(){
    var b=$('sfRetryFeed'); if(b) b.addEventListener('click', function(){ loadFeed(true); });
  }

  function renderFeed(){
    var content=$('sfFeedContent'); if(!content) return;
    if(!STATE.feed.length && !STATE.hasMore){ content.innerHTML=emptyFeed(); wireEmpty(content); return; }
    var html = STATE.feed.map(renderCard).join('');
    html += STATE.hasMore
      ? '<p role="status" id="sfFeedPageError" class="sf2-page-error"></p><button type="button" id="sfLoadMore" class="sf2-load-more">Load more</button>'
      : '<div class="sf2-end"><span class="sf2-end-icon"><i class="fas fa-check" aria-hidden="true"></i></span><strong>You\'re all caught up</strong><span>You have seen all new activity.</span></div>';
    content.innerHTML=html;
    var lm=$('sfLoadMore'); if(lm) lm.addEventListener('click', function(){ lm.innerHTML='<span class="sf2-spinner" aria-hidden="true"></span> Loading';lm.disabled=true;$('sfFeedPageError').textContent='';loadFeed(false); });
    STATE.feed.forEach(function(x){ wireCard(x); });
    if(STATE.focusPost){ var target=document.querySelector('.sf-card[data-id="'+cssEsc(STATE.focusPost)+'"]'); if(target) target.classList.add('sf2-focus'); }
  }

  function kindLabel(x){
    if(x.kind==='checkin') return 'logged a visit at';
    if(x.kind==='save') return 'saved';
    if(x.kind==='plan') return 'is planning';
    if(x.kind==='ranking') return 'ranked';
    if(x.kind==='review') return 'reviewed';
    if(x.kind==='list_share' || (x.ref_type==='list_share')) return 'shared a list';
    return '';
  }
  function venueHref(x){ return '/explore?venue='+encodeURIComponent(x.venue_id); }
  function audienceIcon(a){
    var m={public:['fa-earth-americas','Public'],friends:['fa-user-group','Shared with accepted friends'],private:['fa-lock','Only you']}[a];
    return m?'<span class="sf2-aud" title="'+m[1]+'"><i class="fas '+m[0]+'" aria-hidden="true"></i><span class="sf2-sr">'+m[1]+'</span></span>':'';
  }
  function venueCard(x){
    if(!x.venue_id || !x.venue_name) return '';
    var ph=x.venue_photo, url=ph&&ph.url;
    var meta=[x.venue_neighborhood].filter(Boolean).map(esc).join(' · ');
    if(url){
      var credit=ph.credit&&ph.credit.text?'<span class="sf2-credit">'+(ph.credit.href?'<a href="'+esc(ph.credit.href)+'" target="_blank" rel="noopener noreferrer">'+esc(ph.credit.text)+'</a>':esc(ph.credit.text))+'</span>':'';
      return '<div class="sf2-media sf2-venue-photo"><a href="'+esc(venueHref(x))+'" class="sf2-media-link" aria-label="Open '+esc(x.venue_name)+'"><img src="'+esc(url)+'" alt="'+esc(x.venue_name)+'" loading="lazy" referrerpolicy="no-referrer"><span class="sf2-venue-chip"><i class="fas fa-location-dot" aria-hidden="true"></i><span><strong>'+esc(x.venue_name)+'</strong>'+(meta?'<small>'+meta+'</small>':'')+'</span><i class="fas fa-chevron-right sf2-chev" aria-hidden="true"></i></span></a>'+credit+'</div>';
    }
    return '<a class="sf2-venue-row" href="'+esc(venueHref(x))+'"><span class="sf2-venue-ico"><i class="fas fa-location-dot" aria-hidden="true"></i></span><span class="sf2-venue-txt"><strong>'+esc(x.venue_name)+'</strong>'+(meta?'<small>'+meta+'</small>':'')+'</span><i class="fas fa-chevron-right sf2-chev" aria-hidden="true"></i></a>';
  }

  function renderCard(x){
    var name=x.display_name||x.username||'SceneLink member';
    var href='/profile?u='+encodeURIComponent(x.username||x.user_id);
    var klabel=kindLabel(x);
    var isPost = x.kind==='post';
    var mine = STATE.me && STATE.me.id===x.user_id;
    var canModerate = STATE.me && !mine;
    var inlineVenue = !isPost && x.venue_name ? ' <a class="sf2-inline-venue" href="'+esc(venueHref(x))+'">'+esc(x.venue_name)+'</a>' : '';
    var body = x.body ? '<div class="sf2-text">'+richText(x.body)+'</div>' : '';
    var img = x.image_url ? '<div class="sf2-media"><img src="'+esc(x.image_url)+'" alt="" loading="lazy" referrerpolicy="no-referrer"></div>' : '';
    var rating = (x.kind==='review' && x.rating) ? '<div class="sf2-rating">'+stars(Number(x.rating))+'</div>' : (x.kind==='ranking' && x.rating!=null) ? '<div class="sg-feed-rank sf2-rank">'+(window.SLSocialGraph?window.SLSocialGraph._scorePill(x.rating,x.ref_type):esc(Number(x.rating).toFixed(1)))+' <span>'+esc(({loved:'Loved it',fine:'It was fine',disliked:"Didn't like it"})[x.ref_type]||'')+'</span></div>' : '';
    var media = img || venueCard(x);
    var menu = '';
    if(isPost) menu += '<button type="button" class="sf2-copy" role="menuitem"><i class="fas fa-link" aria-hidden="true"></i> Copy link</button>';
    if(mine && isPost) menu += '<button type="button" class="sf2-delete sf2-danger" role="menuitem"><i class="fas fa-trash" aria-hidden="true"></i> Delete post</button>';
    if(canModerate){
      if(isPost) menu += '<button type="button" class="sf-report sf2-danger" data-id="'+esc(x.id)+'" role="menuitem"><i class="fas fa-flag" aria-hidden="true"></i> Report post</button>';
      menu += '<button type="button" class="sf-mute" data-user="'+esc(x.user_id)+'" role="menuitem"><i class="fas fa-volume-xmark" aria-hidden="true"></i> Mute '+esc(name)+'</button>';
      menu += '<button type="button" class="sf-block sf2-danger" data-user="'+esc(x.user_id)+'" role="menuitem"><i class="fas fa-ban" aria-hidden="true"></i> Block '+esc(name)+'</button>';
    }
    var menuHtml = menu ? '<details class="sf2-menu"><summary aria-label="More options"><i class="fas fa-ellipsis" aria-hidden="true"></i></summary><div class="sf2-menu-pop" role="menu">'+menu+'</div></details>' : '';
    var share = '<button type="button" class="sf2-act sf2-share" aria-label="Share"><i class="far fa-paper-plane" aria-hidden="true"></i><span>Share</span></button>';
    var rankIt = x.kind==='ranking' && STATE.me && !mine && x.venue_id ? '<button type="button" class="sf2-act sf2-rank-it" aria-label="Rank '+esc(x.venue_name||'')+' yourself"><i class="fas fa-ranking-star" aria-hidden="true"></i><span>Rank it</span></button>' : '';
    var actions = isPost ? (
      '<div class="sf-card-actions sf2-actions">'+
        '<button type="button" class="sf-like sf2-act'+(x.liked_by_me?' is-on':'')+'" data-id="'+esc(x.id)+'" aria-pressed="'+(x.liked_by_me?'true':'false')+'" aria-label="Like"><i class="'+(x.liked_by_me?'fas':'far')+' fa-heart" aria-hidden="true"></i><span class="sf-like-count">'+(x.like_count||0)+'</span></button>'+
        '<button type="button" class="sf-comment-toggle sf2-act" data-id="'+esc(x.id)+'" aria-label="Comments"><i class="far fa-comment" aria-hidden="true"></i><span class="sf-comment-count">'+(x.comment_count||0)+'</span></button>'+
        share+
      '</div>'+
      ((x.comment_count||0)>0?'<button type="button" class="sf2-view-comments">View '+((x.comment_count||0)===1?'1 comment':'all '+x.comment_count+' comments')+'</button>':'')+
      '<div class="sf-comments sf2-comments" data-id="'+esc(x.id)+'" style="display:none;"></div>'
    ) : '<div class="sf2-actions sf2-actions-lite">'+rankIt+share+'</div>';

    return '<article class="sf-card sf2-card" data-id="'+esc(x.id)+'" data-kind="'+esc(x.kind)+'" data-sg="1">'+
      '<header class="sf2-head">'+
        '<a class="sf2-av-link" href="'+href+'" aria-label="'+esc(name)+'">'+avatarHtml(x.avatar_url,name,40)+'</a>'+
        '<div class="sf2-who"><p class="sf2-line"><a class="sf2-name" href="'+href+'">'+esc(name)+'</a>'+(klabel?' <span class="sf2-verb">'+klabel+'</span>':'')+inlineVenue+'</p>'+
        '<p class="sf2-meta"><time datetime="'+esc(x.created_at||'')+'" title="'+esc(fullDate(x.created_at))+'">'+timeAgo(x.created_at)+'</time>'+(mine&&x.audience?' · '+audienceIcon(x.audience):'')+(isPost&&x.venue_neighborhood&&!media?' · '+esc(x.venue_neighborhood):'')+'</p></div>'+
        menuHtml+
      '</header>'+
      body+rating+media+actions+
    '</article>';
  }
  function postLink(id){ return location.origin+'/social-feed?post='+encodeURIComponent(id); }
  function copyText(text, done){
    try{ if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(text).then(function(){toast(done);},function(){toast(text);}); return; } }catch(_){}
    toast(text);
  }
  if(!window.__sf2MenuClose){ window.__sf2MenuClose=true;
    document.addEventListener('click',function(e){ document.querySelectorAll('details.sf2-menu[open]').forEach(function(d){ if(!d.contains(e.target)) d.open=false; }); });
    document.addEventListener('keydown',function(e){ if(e.key==='Escape') document.querySelectorAll('details.sf2-menu[open]').forEach(function(d){ d.open=false; var su=d.querySelector('summary'); if(su) su.focus(); }); });
  }
  function wireCard(x){
    var article=document.querySelector('.sf-card[data-id="'+cssEsc(x.id)+'"]');
    if(!article) return;
    var menu=article.querySelector('.sf2-menu');
    if(menu){ menu.addEventListener('click',function(e){ if(e.target.closest('.sf2-menu-pop button')) menu.open=false; }); }
    var like=article.querySelector('.sf-like');
    if(like) like.addEventListener('click', function(){
      if(!STATE.me) return askSignIn();
      if(like.dataset.busy==='1') return;
      var icon=like.querySelector('i'), cnt=like.querySelector('.sf-like-count');
      var before={liked:!!x.liked_by_me,count:Number(x.like_count)||0};
      function paint(liked,count){ x.liked_by_me=liked; x.like_count=count; if(icon){ icon.classList.toggle('fas',liked); icon.classList.toggle('far',!liked); } like.classList.toggle('is-on',liked); like.setAttribute('aria-pressed',liked?'true':'false'); if(cnt) cnt.textContent=count; }
      // Optimistic: flip now, confirm with the server, roll back if it fails.
      paint(!before.liked, Math.max(0,before.count+(before.liked?-1:1)));
      if(!before.liked){ like.classList.remove('sf2-pop'); void like.offsetWidth; like.classList.add('sf2-pop'); }
      like.dataset.busy='1';
      social().likePost(x.id).then(forSession(function(r){
        if(r.ok && r.data){ paint(r.data.liked!=null?!!r.data.liked:!before.liked, r.data.like_count!=null?Number(r.data.like_count):x.like_count); }
        else { paint(before.liked,before.count); if(r.loggedOut) askSignIn(); else toast(r.error||'Could not update this like. Please retry.'); }
      })).catch(forSession(function(){ paint(before.liked,before.count); toast('Could not update this like. Please retry.'); })).finally(forSession(function(){ delete like.dataset.busy; }));
    });
    article.querySelectorAll('.sf-block,.sf-mute').forEach(function(button){
      button.addEventListener('click', function(){
        if(!STATE.me) return askSignIn();
        var userId=button.getAttribute('data-user'); if(!userId) return;
        var mute=button.classList.contains('sf-mute');
        if(!window.confirm(mute?'Mute this member? Their posts and notifications are hidden from you. They are not told.':'Block this member? This ends any friendship and prevents contact.')) return;
        button.disabled=true;
        var call=mute?social().muteUser(userId):social().blockUser(userId);
        call.then(forSession(function(r){
          if(r.ok && r.data && r.data.success===true){
            STATE.feed=STATE.feed.filter(function(item){return item.user_id!==userId;});
            renderFeed();
            toast(mute?'Muted. Their posts are hidden from your feed.':'Blocked. They can no longer contact you.');
          } else if(r.loggedOut) askSignIn();
          else { toast(r.error||'Could not update this person. Please retry.'); if(button.isConnected) button.disabled=false; }
        })).catch(forSession(function(){ toast('Could not update this person. Please retry.'); if(button.isConnected) button.disabled=false; }));
      });
    });
    var del=article.querySelector('.sf2-delete');
    if(del) del.addEventListener('click',function(){
      if(!window.confirm('Delete this post? This cannot be undone.')) return;
      article.classList.add('sf2-removing');
      social().deletePost(x.id).then(forSession(function(r){
        if(r.ok){ STATE.feed=STATE.feed.filter(function(i){return !(i.kind==='post'&&i.id===x.id);}); setTimeout(forSession(renderFeed),180); toast('Post deleted.'); loadStats(); }
        else { article.classList.remove('sf2-removing'); toast(r.error||'Could not delete this post. Please retry.'); }
      })).catch(forSession(function(){ article.classList.remove('sf2-removing'); toast('Could not delete this post. Please retry.'); }));
    });
    var copy=article.querySelector('.sf2-copy');
    if(copy) copy.addEventListener('click',function(){ copyText(postLink(x.id),'Link copied.'); });
    var share=article.querySelector('.sf2-share');
    if(share) share.addEventListener('click',function(){
      var isPost=x.kind==='post', path=isPost?'/social-feed?post='+encodeURIComponent(x.id):(x.venue_id?venueHref(x):'/social-feed');
      var title=isPost?((x.display_name||x.username||'A friend')+' on SceneLink'):(x.venue_name||'SceneLink');
      if(STATE.me && window.SLSocialGraph && window.SLSocialGraph.openShare){ window.SLSocialGraph.openShare({title:title,path:path}); return; }
      var url=location.origin+path;
      if(navigator.share){ navigator.share({title:title,url:url}).catch(function(){}); return; }
      copyText(url,'Link copied.');
    });
    var rankIt=article.querySelector('.sf2-rank-it');
    if(rankIt) rankIt.addEventListener('click',function(){ if(window.SLSocialGraph&&window.SLSocialGraph.openRank) window.SLSocialGraph.openRank({venue_id:x.venue_id,venue_name:x.venue_name}); });
    var view=article.querySelector('.sf2-view-comments');

    var ct=article.querySelector('.sf-comment-toggle');
    var box=article.querySelector('.sf-comments');
    function openComments(focus){
      if(view) view.hidden=true;
      if(box.style.display!=='none'&&!focus){ box.style.display='none'; if(view&&(x.comment_count||0)>0) view.hidden=false; return; }
      box.style.display='block';
      if(box.querySelector('.sf-comment-input')||box.dataset.loading==='true'){ if(focus){var i=box.querySelector('.sf-comment-input');if(i)i.focus();} return; }
      box.dataset.loading='true';
      box.innerHTML='<div class="sf2-comment-skel"><span class="pf-skel" style="width:28px;height:28px;border-radius:50%"></span><span class="pf-skel" style="height:34px;flex:1"></span></div>';
      social().getComments(x.id).then(forSession(function(r){
        if(!box.isConnected)return;delete box.dataset.loading;
        var comments=r.ok&&r.data&&(r.data.comments||r.data.items);
        if(!Array.isArray(comments)){box.innerHTML='<p role="status" class="sf2-muted">Comments could not be loaded. Close and reopen comments to retry.</p>';return;}
        box.innerHTML=commentsHtml(comments);
        wireCommentSubmit(box,x,article);
        if(focus){var i=box.querySelector('.sf-comment-input');if(i)i.focus();}
      })).catch(forSession(function(){if(!box.isConnected)return;delete box.dataset.loading;box.innerHTML='<p role="status" class="sf2-muted">Comments could not be loaded. Close and reopen comments to retry.</p>';}));
    }
    if(ct && box) ct.addEventListener('click', function(){ openComments(false); });
    if(view && box) view.addEventListener('click', function(){ openComments(false); });
    if(STATE.focusPost===x.id && box && !STATE.focusOpened){ STATE.focusOpened=true; openComments(false); }

    var rep=article.querySelector('.sf-report');
    if(rep) rep.addEventListener('click', function(){ openReport('post', x.id); });
  }
  function commentCard(c, nested){
    var mine=STATE.me && c.user_id===STATE.me.id;
    var other=STATE.me && c.user_id && c.user_id!==STATE.me.id;
    var nm=c.display_name||c.username||'SceneLink member';
    var actions='<div class="sf-comment-actions sf2-c-actions"><time title="'+esc(fullDate(c.created_at))+'">'+timeAgo(c.created_at)+'</time>'+(c.edited_at?'<span>Edited</span>':'');
    if(STATE.me){
      actions+='<button type="button" class="sf-comment-like'+(c.liked_by_me?' is-on':'')+'" data-id="'+esc(c.id)+'">'+(c.liked_by_me?'Liked':'Like')+((c.like_count||0)>0?' · '+c.like_count:'')+'</button>';
      if(!nested) actions+='<button type="button" class="sf-comment-reply" data-id="'+esc(c.id)+'" data-name="'+esc(nm)+'" data-username="'+esc(c.username||'')+'">Reply</button>';
    }
    var menu='';
    if(mine){
      menu+='<button type="button" class="sf-comment-edit" data-id="'+esc(c.id)+'" data-revision="'+(Number(c.revision)||1)+'">Edit</button>';
      menu+='<button type="button" class="sf-comment-delete sf2-danger" data-id="'+esc(c.id)+'">Delete</button>';
    }
    if(other){
      menu+='<button type="button" class="sf-comment-report sf2-danger" data-id="'+esc(c.id)+'">Report</button>';
      menu+='<button type="button" class="sf-comment-mute" data-user="'+esc(c.user_id)+'">Mute</button>';
      menu+='<button type="button" class="sf-comment-block sf2-danger" data-user="'+esc(c.user_id)+'">Block</button>';
    }
    if(menu) actions+='<details class="sf2-menu sf2-menu-sm"><summary aria-label="Comment options"><i class="fas fa-ellipsis" aria-hidden="true"></i></summary><div class="sf2-menu-pop" role="menu">'+menu+'</div></details>';
    actions+='</div>';
    var who=(c.user_id||c.username)?'<a href="/profile?u='+encodeURIComponent(c.username||c.user_id)+'">'+esc(nm)+'</a>':'<strong>'+esc(nm)+'</strong>';
    return '<div class="sf-comment sf2-comment'+(nested?' is-reply':'')+'" data-comment="'+esc(c.id)+'">'+
      avatarHtml(c.avatar_url, nm, nested?24:30)+
      '<div class="sf2-c-main"><div class="sf2-bubble"><div class="sf-comment-byline">'+who+'</div>'+
        '<div class="sf-comment-body">'+richText(c.body)+'</div></div>'+
        actions+
      '</div></div>';
  }
  function commentsHtml(comments){
    var known={};comments.forEach(function(c){if(c&&c.id)known[c.id]=true;});
    var replies={};
    comments.forEach(function(c){if(c.parent_id&&known[c.parent_id]){(replies[c.parent_id]=replies[c.parent_id]||[]).push(c);}});
    var tops=comments.filter(function(c){return !c.parent_id||!known[c.parent_id];}).slice().reverse();
    var list=tops.map(function(c){
      return commentCard(c,false)+(replies[c.id]||[]).slice().reverse().map(function(r){return commentCard(r,true);}).join('');
    }).join('') || '<p class="sf2-muted sf2-first">No comments yet. Start the conversation.</p>';
    var me=STATE.me||{};
    var composer = STATE.me
      ? '<div class="sf2-c-compose">'+avatarHtml(me.avatar_url,me.display_name||me.username,30)+'<input class="sf-comment-input" placeholder="Add a comment…" maxlength="1000" aria-label="Add a comment"><button type="button" class="sf-comment-submit">Post</button></div>'
      : '<p class="sf2-muted">Sign in to comment.</p>';
    return '<div class="sf-comment-list">'+list+'</div>'+composer+'<p class="sf-comment-status sf2-c-status" role="status"></p>';
  }
  function wireCommentSubmit(box, x, article){
    var btn=box.querySelector('.sf-comment-submit'); var inp=box.querySelector('.sf-comment-input');
    if(!btn||!inp) return;
    btn.disabled=!!STATE.commentAttempts[x.id];
    var attempt=null;
    function commentStatus(text,target){var el=(target||box).querySelector('.sf-comment-status');if(el)el.textContent=text;}
    function unlock(){if(STATE.commentAttempts[x.id]!==attempt)return;delete STATE.commentAttempts[x.id];document.querySelectorAll('.sf-comments[data-id="'+cssEsc(x.id)+'"] .sf-comment-submit').forEach(function(button){button.disabled=false;});}
    function submit(){
      if(STATE.commentAttempts[x.id]||!STATE.me||STATE.session!==sessionToken())return;
      var submitted=inp.value||'',body=submitted.trim(); if(!body) return;
      attempt={};STATE.commentAttempts[x.id]=attempt;btn.disabled=true;commentStatus('Saving comment…');
      var editing=STATE.editComment&&STATE.editComment.postId===x.id?STATE.editComment:null;
      var parent=STATE.replyTo&&STATE.replyTo.postId===x.id?STATE.replyTo.id:null;
      var save=editing?social().editComment(x.id, editing.id, body, editing.revision):social().commentPost(x.id, body, parent);
      save.then(forSession(function(r){
        var target=box.isConnected?box:document.querySelector('.sf-comments[data-id="'+cssEsc(x.id)+'"]');
        if(!target||!target.querySelector('.sf-comment-input')){unlock();return;}
        if(r.ok){
          if(inp.isConnected&&inp.value===submitted){inp.value='';inp.placeholder='Add a comment…';}
          if(editing)STATE.editComment=null; if(parent)STATE.replyTo=null;
          commentStatus('Comment saved. Refreshing comments…',target);
          social().getComments(x.id).then(forSession(function(rr){
            unlock();if(!target.isConnected)return;
            var comments=rr.ok&&rr.data&&(rr.data.comments||rr.data.items);
            if(!Array.isArray(comments)){commentStatus('Comment saved, but comments could not be refreshed. Your new draft is unchanged.',target);return;}
            var replacement=document.createElement('div');replacement.innerHTML=commentsHtml(comments);
            var list=target.querySelector('.sf-comment-list');if(list)list.innerHTML=replacement.querySelector('.sf-comment-list').innerHTML;
            var targetArticle=target.closest('.sf-card'),cc=targetArticle&&targetArticle.querySelector('.sf-comment-count'); if(cc) cc.textContent=comments.length;
            commentStatus('Comment saved.',target);
          })).catch(forSession(function(){unlock();if(target.isConnected)commentStatus('Comment saved, but comments could not be refreshed. Your new draft is unchanged.',target);}));
        } else if(r.loggedOut){showLanding();}
        else {unlock();commentStatus((r.error||'The comment could not be confirmed.')+' Your draft is unchanged. Check the comments before retrying.',target);}
      })).catch(forSession(function(){unlock();commentStatus('The comment could not be confirmed. Your draft is unchanged. Check the comments before retrying.');}));
    }
    btn.addEventListener('click', submit);
    inp.addEventListener('keydown', function(e){ if(e.key==='Enter'&&!e.shiftKey){ e.preventDefault(); submit(); } });
    if(!box.dataset.moderation){
      box.dataset.moderation='1';
      box.addEventListener('click', function(e){
        var report=e.target.closest('.sf-comment-report');
        var person=e.target.closest('.sf-comment-block, .sf-comment-mute');
        var reply=e.target.closest('.sf-comment-reply');
        var edit=e.target.closest('.sf-comment-edit');
        var remove=e.target.closest('.sf-comment-delete');
        var like=e.target.closest('.sf-comment-like');
        if(report){ if(!STATE.me) return askSignIn(); openReport('comment', report.getAttribute('data-id')); return; }
        if(reply){ STATE.replyTo={id:reply.getAttribute('data-id'),postId:x.id}; STATE.editComment=null; inp.placeholder='Reply to '+reply.getAttribute('data-name'); var handle=reply.getAttribute('data-username'); if(handle&&STATE.me&&handle!==STATE.me.username&&inp.value.indexOf('@'+handle)===-1){ inp.value='@'+handle+' '+inp.value.replace(/^\s+/,''); } inp.focus(); try{ inp.setSelectionRange(inp.value.length,inp.value.length); }catch(_){} return; }
        if(edit){ STATE.editComment={id:edit.getAttribute('data-id'),postId:x.id,revision:Number(edit.getAttribute('data-revision'))||1}; STATE.replyTo=null; var bodyEl=edit.closest('.sf-comment').querySelector('.sf-comment-body'); inp.value=bodyEl?bodyEl.textContent:''; inp.placeholder='Edit your comment…'; inp.focus(); return; }
        if(remove){
          if(!window.confirm('Delete this comment?')) return;
          social().deleteComment(x.id, remove.getAttribute('data-id')).then(forSession(function(r){ if(r.ok){ social().getComments(x.id).then(forSession(function(rr){ var comments=rr.ok&&rr.data&&rr.data.comments; if(Array.isArray(comments)){ var replacement=document.createElement('div'); replacement.innerHTML=commentsHtml(comments); var list=box.querySelector('.sf-comment-list'); if(list) list.innerHTML=replacement.querySelector('.sf-comment-list').innerHTML; } })); } else toast(r.error||'Could not delete that comment.'); }));
          return;
        }
        if(like){
          social().likeComment(x.id, like.getAttribute('data-id')).then(forSession(function(r){ if(r.ok&&r.data){ like.textContent=(r.data.liked?'Liked':'Like')+((r.data.like_count||0)>0?' · '+r.data.like_count:''); like.style.color=r.data.liked?'#D4AF37':'rgba(255,255,255,.45)'; } else toast(r.error||'Could not update this like.'); }));
          return;
        }
        if(!person) return;
        if(!STATE.me) return askSignIn();
        var userId=person.getAttribute('data-user'); if(!userId) return;
        var mute=person.classList.contains('sf-comment-mute');
        if(!window.confirm(mute?'Mute this member? Their posts and comments are hidden from you. They are not told.':'Block this member? They cannot message you, comment on your posts, or see your private content.')) return;
        var call=mute?social().muteUser(userId):social().blockUser(userId);
        call.then(forSession(function(r){
          if(r.ok && r.data && r.data.success===true){
            if(!mute){ STATE.feed=STATE.feed.filter(function(item){return item.user_id!==userId;}); renderFeed(); }
            toast(mute?'Muted. Their comments are hidden from you.':'Blocked. They can no longer reach you.');
          } else if(r.loggedOut) askSignIn();
          else toast(r.error||'Could not update this person. Please retry.');
        })).catch(forSession(function(){ toast('Could not update this person. Please retry.'); }));
      });
    }
  }

  // ── Sidebar: stats, friend requests, suggestions, trending ──────────
  function loadSidebar(){
    loadStats();
    loadFriendRequests();
    loadSuggestions();
    loadTrending();
    loadMessagesPreview();
  }

  function loadStats(){
    social().getSummary().then(forSession(function(r){
      if(!r.ok || !r.data) return;
      var d=r.data;
      setText('sfStatCheckins', Number.isInteger(d.checkins)&&d.checkins>=0?d.checkins:'—');
      setText('sfStatReviews', d.reviews!=null?d.reviews:'—');
      setText('sfStatSaved', d.saved_venues!=null?d.saved_venues:'—');
      setText('sfStatScene', d.lists!=null?d.lists:'—');
    }));
  }
  function setText(id,v){ var el=$(id); if(el) el.textContent=String(v); }

  function loadFriendRequests(){
    social().getFriendRequests().then(forSession(function(r){
      var incoming=(r.ok&&r.data&&r.data.incoming)||[];
      // find or create a requests card above suggestions
      var host=$('sfSuggestions'); if(!host) return;
      var reqCard=$('sfRequestsCard');
      if(!incoming.length){ if(reqCard) reqCard.remove(); return; }
      if(!reqCard){
        reqCard=document.createElement('div');
        reqCard.className='sf-sidebar-card'; reqCard.id='sfRequestsCard';
        host.closest('.sf-sidebar-card').parentNode.insertBefore(reqCard, host.closest('.sf-sidebar-card'));
      }
      reqCard.innerHTML='<div class="sf-sidebar-title">Friend Requests <span style="background:#D4AF37;color:#000;border-radius:10px;padding:1px 8px;font-size:11px;font-weight:700;">'+incoming.length+'</span></div>'+
        incoming.map(function(f){
          return '<div class="sf-req" data-fid="'+esc(f.friendship_id)+'" style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.04);">'+
            avatarHtml(f.avatar_url,f.display_name||f.username,36)+
            '<div style="flex:1;min-width:0;"><div style="font-size:13px;color:#fff;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+esc(f.display_name||f.username)+'</div>'+
              (f.username?'<div style="font-size:11px;color:rgba(255,255,255,.4);">@'+esc(f.username)+'</div>':'')+'</div>'+
            '<div style="display:flex;gap:4px;flex-shrink:0;">'+
              '<button class="sf-accept" style="background:#D4AF37;color:#000;border:none;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:700;cursor:pointer;">Accept</button>'+
              '<button class="sf-decline" style="background:rgba(255,255,255,.08);color:rgba(255,255,255,.6);border:none;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer;">×</button>'+
            '</div></div>';
        }).join('');
      reqCard.querySelectorAll('.sf-req').forEach(function(row){
        var fid=row.getAttribute('data-fid');
        row.querySelector('.sf-accept').addEventListener('click', function(){
          social().acceptFriendRequest(fid).then(forSession(function(rr){ if(rr.ok){ row.remove(); loadStats(); loadSuggestions(); refreshBadges(); if(!reqCard.querySelectorAll('.sf-req').length) reqCard.remove(); } else if(rr.loggedOut){showLanding();} else toast(rr.error||'Could not accept that request.'); }));
        });
        row.querySelector('.sf-decline').addEventListener('click', function(){
          social().declineFriendRequest(fid).then(forSession(function(rr){ if(rr.ok){ row.remove(); if(!reqCard.querySelectorAll('.sf-req').length) reqCard.remove(); } else if(rr.loggedOut){showLanding();} else toast(rr.error||'Could not decline that request.'); }));
        });
      });
    }));
  }

  function loadSuggestions(){
    var host=$('sfSuggestions'); if(!host) return;
    host.innerHTML='<div style="color:rgba(255,255,255,.3);font-size:12px;padding:8px 0;">Loading…</div>';
    social().getSuggestions(6).then(forSession(function(r){
      var list=(r.ok&&r.data&&r.data.suggestions)||[];
      var card=host.closest('.sf-sidebar-card');
      var title=card&&card.querySelector('.sf-sidebar-title');
      if(title) title.firstChild.textContent='People You May Know ';
      if(!list.length){ host.innerHTML='<div style="color:rgba(255,255,255,.4);font-size:12px;padding:8px 0;">No suggestions yet. Search for friends to connect.</div>'; return; }
      host.innerHTML=list.map(function(u){
        return '<div class="sf-sugg" data-id="'+esc(u.id)+'" style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.04);">'+
          '<a href="profile.html?u='+encodeURIComponent(u.username||u.id)+'">'+avatarHtml(u.avatar_url,u.display_name||u.username,36)+'</a>'+
          '<div style="flex:1;min-width:0;"><a href="profile.html?u='+encodeURIComponent(u.username||u.id)+'" style="font-size:13px;color:#fff;font-weight:600;text-decoration:none;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+esc(u.display_name||u.username)+'</a>'+
            (u.neighborhood?'<div style="font-size:11px;color:rgba(255,255,255,.4);">'+esc(u.neighborhood)+'</div>':'')+'</div>'+
          '<button class="sf-add" style="background:rgba(212,175,55,.12);border:1px solid rgba(212,175,55,.3);color:#D4AF37;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;flex-shrink:0;">Add</button>'+
        '</div>';
      }).join('');
      host.querySelectorAll('.sf-sugg').forEach(function(row){
        var id=row.getAttribute('data-id');
        var btn=row.querySelector('.sf-add');
        btn.addEventListener('click', function(){
          btn.disabled=true; btn.textContent='…';
          social().sendFriendRequest(id).then(forSession(function(rr){
            if(rr.ok){ btn.textContent='Requested'; btn.style.opacity='0.6'; }
            else if(rr.loggedOut){ showLanding(); }
            else { btn.disabled=false; btn.textContent='Add'; toast(rr.error||'Could not send that request.'); }
          }));
        });
      });
    }));
  }

  function loadTrending(){
    var host=$('sfTrending'); if(!host) return;
    // The API has no popularity ranking (sort=trending was rejected with a 400 and the
    // card always fell back to an empty hint). Link the published neighborhood guides
    // instead: real directory pages, no implied "trending" signal.
    var guides=[['back-bay','Back Bay'],['beacon-hill','Beacon Hill'],['cambridge','Cambridge'],['downtown','Downtown'],['fenway','Fenway'],['north-end','North End'],['seaport','Seaport'],['south-end','South End']];
    host.innerHTML=guides.map(function(g){
      return '<a href="/neighborhoods/'+g[0]+'" style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.04);text-decoration:none;">'+
        '<div style="width:36px;height:36px;border-radius:8px;background:rgba(212,175,55,.12);display:flex;align-items:center;justify-content:center;flex-shrink:0;"><i class="fas fa-map-marker-alt" style="color:#D4AF37;font-size:13px;"></i></div>'+
        '<div style="flex:1;min-width:0;"><div style="font-size:13px;color:#fff;font-weight:600;">'+esc(g[1])+'</div><div style="font-size:11px;color:rgba(255,255,255,.4);">Neighborhood guide</div></div></a>';
    }).join('');
  }

  function loadMessagesPreview(){
    // Add a messages preview card to sidebar (top) if not present
    var sidebar=document.querySelector('.sf-sidebar'); if(!sidebar) return;
    var card=$('sfMessagesCard');
    if(!card){
      card=document.createElement('div'); card.className='sf-sidebar-card'; card.id='sfMessagesCard';
      sidebar.insertBefore(card, sidebar.firstChild);
    }
    card.innerHTML='<div class="sf-sidebar-title">Messages <a href="/messages" class="sf-see-all">Open inbox</a></div><div id="sfMsgList" style="color:rgba(255,255,255,.3);font-size:12px;padding:8px 0;">Loading…</div>';
    social().getConversations().then(forSession(function(r){
      var host=$('sfMsgList'); if(!host) return;
      var list=r.ok&&r.data&&r.data.conversations;
      if(!Array.isArray(list)){host.innerHTML='<p class="sf-preview-note">Inbox preview is unavailable. <a href="/messages">Open inbox</a></p>';return;}
      if(!list.length){ host.innerHTML='<p class="sf-preview-note">No conversations yet. <a href="/messages?compose=1">Start one</a></p>'; return; }
      host.innerHTML=list.slice(0,4).map(function(c){
        var peers=(c.participants||[]).filter(function(p){return !STATE.me||p.id!==STATE.me.id;});
        var peer=peers.length===1?peers[0]:null;
        var name=c.title||peers.map(function(p){return p.display_name||p.username||'SceneLink member';}).join(', ')||'Conversation';
        var preview=c.last_message_deleted?'Message deleted':typeof c.last_message==='string'?c.last_message:c.last_message&&c.last_message.body||'';
        var unread=c.unread_count||0;
        return '<a href="/messages?conversation='+encodeURIComponent(c.id||c.conversation_id)+'" class="sf-inbox-preview">'+
          avatarHtml(peer&&peer.avatar_url,name,34)+
          '<div style="flex:1;min-width:0;"><div style="font-size:13px;color:#fff;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+esc(name)+'</div>'+
            '<div style="font-size:11px;color:rgba(255,255,255,.4);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+esc(preview)+'</div></div>'+
          (Number.isSafeInteger(Number(unread))&&Number(unread)>0?'<span class="sf-inbox-unread" aria-label="'+Number(unread)+' unread">'+Math.min(99,Number(unread))+(Number(unread)>99?'+':'')+'</span>':'')+
        '</a>';
      }).join('');
    }));
  }

  // ── Report modal ────────────────────────────────────────────────────
  function openReport(type, id){
    var reasons=[['spam','Spam'],['harassment','Harassment or bullying'],['hate_speech','Hate speech'],['violence','Violence'],['sexual_content','Sexual content'],['other','Something else']];
    var ov=document.createElement('div');
    ov.className='sf2-sheet';ov.setAttribute('role','dialog');ov.setAttribute('aria-modal','true');ov.setAttribute('aria-label','Report this '+type);
    ov.innerHTML='<div class="sf2-sheet-panel"><span class="sf2-grabber" aria-hidden="true"></span>'+
      '<h3>Report this '+esc(type)+'</h3><p class="sf2-muted">Why are you reporting it? Your report is anonymous to the author.</p>'+
      '<div id="sfReasons" class="sf2-reasons">'+reasons.map(function(r){ return '<button type="button" data-r="'+r[0]+'">'+r[1]+'<i class="fas fa-chevron-right" aria-hidden="true"></i></button>'; }).join('')+'</div>'+
      '<button type="button" id="sfReportCancel" class="sf2-sheet-cancel">Cancel</button>'+
    '</div>';
    document.body.appendChild(ov);
    function close(){ ov.remove(); document.removeEventListener('keydown',onKey);sessionCleanups=sessionCleanups.filter(function(fn){return fn!==close;}); }
    sessionCleanups.push(close);
    function onKey(e){ if(e.key==='Escape') close(); }
    document.addEventListener('keydown',onKey);
    ov.addEventListener('click', function(e){ if(e.target===ov) close(); });
    ov.querySelector('#sfReportCancel').addEventListener('click', close);
    var first=ov.querySelector('#sfReasons button'); if(first) first.focus();
    ov.querySelectorAll('#sfReasons button').forEach(function(b){
      b.addEventListener('click', function(){
        var reason=b.getAttribute('data-r');
        social().reportContent(type,id,reason).then(forSession(function(r){ if(r.ok){ close(); if(type==='comment'){ hideReportedComment(id); toast('Thanks. That comment is now hidden for you.'); } else toast('Thanks. Our team will review this report.'); } else toast(r.error || 'Report could not be submitted. Please try again.'); }));
      });
    });
  }

  // A member who reports a comment stops seeing it (the server applies the same rule on reload).
  function hideReportedComment(id){
    document.querySelectorAll('.sf-comment-report[data-id]').forEach(function(b){
      if(b.getAttribute('data-id')!==String(id)) return;
      var row=b.closest('.sf-comment'); if(!row) return;
      row.innerHTML='<p class="sf-comment-hidden sf2-muted">You reported this comment. It is hidden for you.</p>';
    });
  }

  // ── Skeletons / empty / error / toast ───────────────────────────────
  function skeletonFeed(){
    var one='<div class="sf2-card sf2-skel-card" aria-hidden="true"><div class="sf2-head"><span class="pf-skel" style="width:40px;height:40px;border-radius:50%"></span><div style="flex:1;display:grid;gap:8px"><span class="pf-skel" style="height:12px;width:45%"></span><span class="pf-skel" style="height:10px;width:20%"></span></div></div><span class="pf-skel" style="height:12px;width:92%;margin:4px 16px 8px"></span><span class="pf-skel" style="height:12px;width:70%;margin:0 16px 12px"></span><span class="pf-skel sf2-skel-media"></span></div>';
    return '<div role="status" aria-label="Loading activity">'+one+one+'</div>';
  }
  function emptyFeed(){
    var t=STATE.activeTab;
    var title=t==='friends'?'No friend activity yet':t==='following'?'Nothing from people you follow':'Your feed is just getting started';
    var text=t==='friends'?'When friends post, log visits or rank places, it shows up here.':t==='following'?'Follow people to see their rankings, visits and posts here.':'Share a find, log a visit, or follow a few people to fill your feed.';
    return '<div class="sf2-empty"><span class="sf2-empty-icon"><i class="fas '+(t==='all'?'fa-compass':'fa-user-group')+'" aria-hidden="true"></i></span><h3>'+title+'</h3><p>'+text+'</p>'+
      '<div class="sf2-empty-ctas"><button type="button" id="sfEmptyCheckin" class="sf2-btn sf2-primary">Log a visit</button><button type="button" class="sf2-btn" data-empty="rank">Rank a place</button><button type="button" class="sf2-btn" data-empty="people">Find people</button></div></div>';
  }
  function wireEmpty(content){
    var c=$('sfEmptyCheckin'); if(c) c.addEventListener('click',openVenuePicker);
    var rk=content.querySelector('[data-empty=rank]'); if(rk){ if(window.SLSocialGraph&&window.SLSocialGraph.openRank) rk.addEventListener('click',function(){window.SLSocialGraph.openRank();}); else rk.remove(); }
    var p=content.querySelector('[data-empty=people]'); if(p) p.addEventListener('click',function(){ window.location.href='/profile#friends'; });
  }
  function errorState(msg, retryId){
    return '<div class="sf2-empty sf2-error"><span class="sf2-empty-icon"><i class="fas fa-wifi" aria-hidden="true"></i></span><h3>'+esc(msg)+'</h3><p>Check your connection and try again.</p>'+
      '<button type="button" id="'+esc(retryId)+'" class="sf2-btn sf2-primary">Try again</button></div>';
  }
  function stars(r){ var n=Math.max(0,Math.min(5,Math.round(r))); return '<span class="sf2-stars" aria-label="'+n+' out of 5 stars">'+'★'.repeat(n)+'<span>'+'★'.repeat(5-n)+'</span></span>'; }
  function toast(msg){
    document.querySelectorAll('.sf2-toast').forEach(function(el){el.remove();});
    var t=document.createElement('div');
    t.textContent=msg;t.setAttribute('data-sf-session-toast','');t.setAttribute('role','status');t.className='sf2-toast';
    document.body.appendChild(t);
    (window.requestAnimationFrame||setTimeout)(function(){t.classList.add('in');});
    setTimeout(forSession(function(){ t.classList.remove('in'); setTimeout(forSession(function(){t.remove();}),300); }), 2600);
  }
  // ── New-activity pill, pull to refresh, deep links, composer ─────────
  function newPill(n){
    var pill=$('sf2NewPill');
    if(!n){ if(pill) pill.classList.remove('in'); return; }
    if(!pill){ pill=document.createElement('button'); pill.type='button'; pill.id='sf2NewPill'; pill.className='sf2-new-pill'; document.body.appendChild(pill);
      pill.addEventListener('click',function(){ pill.classList.remove('in'); refreshFeed(true); }); }
    pill.innerHTML='<i class="fas fa-arrow-up" aria-hidden="true"></i> '+(n>=5?'New posts':n+' new '+(n===1?'post':'posts'));
    (window.requestAnimationFrame||setTimeout)(function(){ pill.classList.add('in'); });
  }
  function refreshFeed(scroll){
    newPill(0);
    if(scroll){ var f=$('socialFeed'); var top=f?f.getBoundingClientRect().top+window.scrollY-80:0; window.scrollTo({top:Math.max(0,top),behavior:'smooth'}); }
    loadFeed(true);
  }
  function checkNew(){
    if(!STATE.me||!STATE.feed.length) return;
    var scope=STATE.activeTab, newest=new Date(STATE.feed[0].created_at).getTime()||0;
    var seen=new Set(STATE.feed.map(function(x){return x.kind+':'+x.id;}));
    social().getFeed(null,5,scope).then(forSession(function(r){
      if(scope!==STATE.activeTab) return;
      var items=r.ok&&r.data&&Array.isArray(r.data.items)?r.data.items:[];
      var fresh=items.filter(function(x){ return x&&!seen.has(x.kind+':'+x.id)&&(new Date(x.created_at).getTime()||0)>newest&&!(STATE.me&&x.user_id===STATE.me.id); }).length;
      if(fresh) newPill(fresh);
    })).catch(function(){});
  }
  function wirePullToRefresh(){
    var feed=$('socialFeed'); if(!feed||feed.dataset.ptr) return; feed.dataset.ptr='1';
    var ind=document.createElement('div'); ind.className='sf2-ptr'; ind.setAttribute('aria-hidden','true'); ind.innerHTML='<span class="sf2-spinner"></span>';
    feed.insertBefore(ind,feed.firstChild);
    var startY=null, dy=0;
    feed.addEventListener('touchstart',function(e){ if(window.scrollY>2||!STATE.me||e.touches.length!==1){startY=null;return;} startY=e.touches[0].clientY; dy=0; },{passive:true});
    feed.addEventListener('touchmove',function(e){ if(startY==null) return; dy=Math.max(0,e.touches[0].clientY-startY); if(dy>4){ ind.style.height=Math.min(72,dy*0.5)+'px'; ind.classList.toggle('ready',dy>110); } },{passive:true});
    feed.addEventListener('touchend',function(){ if(startY==null) return; var go=dy>110; startY=null; if(go){ ind.classList.add('loading'); ind.style.height='52px'; refreshFeed(false); setTimeout(function(){ ind.classList.remove('loading','ready'); ind.style.height='0'; },900); } else { ind.classList.remove('ready'); ind.style.height='0'; } });
  }
  function ensureFocusPost(){
    var id=STATE.focusPost; if(!id||STATE.focusLoaded) return; STATE.focusLoaded=true;
    var scroll=function(){ var el=document.querySelector('.sf-card[data-id="'+cssEsc(id)+'"]'); if(el){ el.classList.add('sf2-focus'); el.scrollIntoView({behavior:'smooth',block:'start'}); } };
    if(STATE.feed.some(function(x){return x.kind==='post'&&x.id===id;})){ renderFeed(); setTimeout(scroll,60); return; }
    var C=window.SLConnected; if(!C||!C.request){ return; }
    C.request('/posts/'+encodeURIComponent(id)).then(forSession(function(d){
      if(!d||!d.post) return; d.post.kind='post';
      STATE.feed=[d.post].concat(STATE.feed.filter(function(x){return !(x.kind==='post'&&x.id===id);})); renderFeed(); setTimeout(scroll,60);
    })).catch(forSession(function(){ toast('That post is no longer available.'); }));
  }
  function wireComposerExpand(){
    var create=document.querySelector('.sf-create'), input=$('sfCreateInput'); if(!create||!input||create.dataset.expand) return;
    create.dataset.expand='1'; create.classList.add('sf2-composer');
    var open=function(){ create.classList.add('is-open'); };
    var maybeClose=function(){ setTimeout(function(){ if(create.contains(document.activeElement)) return; if((input.value||'').trim()||$('sfComposerExtra')&&$('sfComposerExtra').innerHTML.trim()) return; create.classList.remove('is-open'); },160); };
    input.addEventListener('focus',open); create.addEventListener('focusout',maybeClose);
    var grow=function(){ input.style.height='auto'; input.style.height=Math.min(240,input.scrollHeight)+'px'; var post=$('sfPostBtn'); if(post&&!STATE.postBusy) post.classList.toggle('is-ready',!!input.value.trim()); var cnt=$('sf2Count'); if(cnt){ var left=2000-input.value.length; cnt.textContent=left<200?String(left):''; } };
    input.addEventListener('input',grow);
    if(!$('sf2Count')){ var c=document.createElement('span'); c.id='sf2Count'; c.className='sf2-count'; c.setAttribute('aria-live','polite'); var bottom=create.querySelector('.sf-create-bottom'); if(bottom) bottom.insertBefore(c,$('sfPostBtn')); }
  }
  function cssEsc(s){ return String(s).replace(/["\\]/g,'\\$&'); }

  // realtime badges — bump message preview / requests on unread change
  function refreshBadges(){
    var s=social(); if(!s) return;
    s.getSummary().then(forSession(function(r){ if(r.ok&&r.data){ /* header badges handled by integration script */ } }));
  }

  // ── Init ────────────────────────────────────────────────────────────
  ready(function(){
    // ensure skeleton CSS exists
    if(!document.getElementById('sl-skel-css')){
      var st=document.createElement('style'); st.id='sl-skel-css';
      st.textContent='.sl-skel{background:linear-gradient(90deg,rgba(255,255,255,.04),rgba(255,255,255,.10),rgba(255,255,255,.04));background-size:200% 100%;animation:slShimmer 1.4s infinite;}@keyframes slShimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}';
      document.head.appendChild(st);
    }
    // wait briefly for SL.social to be present
    var tries=0;
    (function waitCore(){
      if(social() || tries>30){ wireComposer(); boot(); STATE.booted=true; return; }
      tries++; setTimeout(waitCore, 100);
    })();

    // react to auth changes
    ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(function(type){window.addEventListener(type,boot);document.addEventListener(type,boot);});
    window.addEventListener('storage',function(e){if(e.key===null||e.key==='sl_jwt_token'||e.key==='sl_user')boot();});
    window.addEventListener('pageshow',boot);
    window.addEventListener('sl-checkins-changed',function(){if(STATE.me && STATE.session===sessionToken()){loadFeed(true);loadStats();}});
    document.addEventListener('visibilitychange',function(){if(!document.hidden)boot();});
    setInterval(function(){
      if(document.hidden||!STATE.me||STATE.loadingFeed) return;
      var draft=document.querySelector('.sf-comment-input');
      if(draft&&draft.value) return;
      if(STATE.commentAttempts&&Object.keys(STATE.commentAttempts).length) return;
      checkNew();
    }, 45000);
    // realtime: refresh message preview when unread changes
    var s=social();
    if(s && s.realtime && s.realtime.on){
      s.realtime.on(function(u){
        if(STATE.me && STATE.session===sessionToken()){ loadMessagesPreview(); loadFriendRequests(); }
      });
    }
  });
})();
