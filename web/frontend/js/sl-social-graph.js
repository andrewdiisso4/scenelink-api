/* SceneLink social graph UI: follows, Beli-style rankings, taste match, out-tonight
   statuses, rich profiles, follow suggestions, infinite scroll and share-to-chat.
   Every write is confirmed by the server before the UI claims success; optimistic
   states roll back on failure. Same-origin API only (SLConnected). */
(function(){
  'use strict';
  var C=function(){return window.SLConnected;};
  function E(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function $(id){return document.getElementById(id);}
  function token(){return C()?C().token():'';}
  function api(path,opts){return C().request(path,opts);}
  function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();var b=crypto.getRandomValues(new Uint8Array(16));b[6]=b[6]&15|64;b[8]=b[8]&63|128;var h=Array.from(b,function(x){return x.toString(16).padStart(2,'0');}).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);}
  function name(u){return (u&&(u.display_name||u.username))||'SceneLink member';}
  function profileHref(u){return '/profile?u='+encodeURIComponent(u.username||u.id||u.user_id);}
  function venueHref(v){return v.venue_slug?'/venues/'+encodeURIComponent(v.venue_slug):'/explore?venue='+encodeURIComponent(v.venue_id||v.id);}
  function initial(n){return (String(n||'S').trim().charAt(0)||'S').toUpperCase();}
  function avatar(u,size,cls){
    size=size||40;var url=C()&&C().safeUrl(u&&u.avatar_url,true);var n=name(u);
    return url?'<img class="sg-av '+(cls||'')+'" src="'+E(url)+'" alt="" width="'+size+'" height="'+size+'" style="width:'+size+'px;height:'+size+'px" loading="lazy" data-initial="'+E(initial(n))+'">':
      '<span class="sg-av sg-av-letter '+(cls||'')+'" style="width:'+size+'px;height:'+size+'px;font-size:'+Math.round(size*.42)+'px" aria-hidden="true">'+E(initial(n))+'</span>';
  }
  var TIER={loved:{label:'Loved it',icon:'fa-heart',cls:'sg-loved'},fine:{label:'It was fine',icon:'fa-face-meh',cls:'sg-fine'},disliked:{label:"Didn't like it",icon:'fa-thumbs-down',cls:'sg-disliked'}};
  function scorePill(score,tier){var n=Number(score);return '<span class="sg-score '+((TIER[tier]||{}).cls||(n>=6.7?'sg-loved':n>=3.4?'sg-fine':'sg-disliked'))+'" title="Personal score out of 10">'+E(n.toFixed(1))+'</span>';}
  function venueTile(v,size){var n=v.venue_name||v.name||'?';var hue=0;for(var i=0;i<n.length;i++)hue=(hue*31+n.charCodeAt(i))%360;
    return '<span class="sg-vtile" style="width:'+(size||44)+'px;height:'+(size||44)+'px;background:linear-gradient(135deg,hsl('+hue+',45%,28%),hsl('+((hue+40)%360)+',55%,16%))" aria-hidden="true">'+E(initial(n))+'</span>';}
  function venueMeta(v){return [v.venue_neighborhood||v.neighborhood,v.venue_cuisine||v.cuisine||v.venue_category||v.category].filter(Boolean).map(E).join(' · ');}
  function timeLeft(iso){var ms=new Date(iso).getTime()-Date.now();if(!(ms>0))return 'expired';var h=Math.floor(ms/3600000);return h>=1?h+'h left':Math.max(1,Math.round(ms/60000))+'m left';}
  function ago(iso){var s=(Date.now()-new Date(iso).getTime())/1000;if(!(s>=0))return '';if(s<60)return 'just now';if(s<3600)return Math.floor(s/60)+'m';if(s<86400)return Math.floor(s/3600)+'h';if(s<604800)return Math.floor(s/86400)+'d';return new Date(iso).toLocaleDateString();}
  function toast(msg,kind){var t=document.createElement('div');t.className='sg-toast'+(kind?' sg-toast-'+kind:'');t.setAttribute('role','status');t.textContent=msg;document.body.appendChild(t);requestAnimationFrame(function(){t.classList.add('in');});setTimeout(function(){t.classList.remove('in');setTimeout(function(){t.remove();},300);},3200);}
  function skeleton(n,cls){var h='';for(var i=0;i<(n||3);i++)h+='<div class="sg-skel '+(cls||'')+'"><span class="sg-skel-c"></span><span class="sg-skel-l"></span></div>';return h;}
  function errText(e){return e&&e.status===401?'Sign in again to continue.':(e&&e.message)||'Something went wrong. Please retry.';}

  // ── Bottom sheet ──────────────────────────────────────────────────────
  var openSheets=[];
  function sheet(title,body,opts){
    opts=opts||{};var prev=document.activeElement;
    var wrap=document.createElement('div');wrap.className='sg-sheet-wrap';
    wrap.innerHTML='<div class="sg-sheet-backdrop" data-close></div><section class="sg-sheet" role="dialog" aria-modal="true" aria-label="'+E(title)+'"><div class="sg-sheet-grab" aria-hidden="true"></div><header class="sg-sheet-head"><h2>'+E(title)+'</h2><button type="button" class="sg-icon-btn" data-close aria-label="Close"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div class="sg-sheet-body"></div></section>';
    wrap.querySelector('.sg-sheet-body').innerHTML=body||'';document.body.appendChild(wrap);document.body.classList.add('sg-locked');
    requestAnimationFrame(function(){wrap.classList.add('in');});
    function close(){if(!wrap.isConnected)return;wrap.classList.remove('in');document.removeEventListener('keydown',key);openSheets=openSheets.filter(function(s){return s!==api_;});setTimeout(function(){wrap.remove();if(!openSheets.length)document.body.classList.remove('sg-locked');},220);if(prev&&prev.focus)try{prev.focus();}catch(_){} if(opts.onClose)opts.onClose();}
    function key(e){if(e.key==='Escape')close();}
    document.addEventListener('keydown',key);
    wrap.addEventListener('click',function(e){if(e.target.closest('[data-close]'))close();});
    var api_={el:wrap.querySelector('.sg-sheet-body'),root:wrap,close:close,title:function(t){wrap.querySelector('.sg-sheet-head h2').textContent=t;}};
    openSheets.push(api_);setTimeout(function(){var f=wrap.querySelector('input,textarea,button:not([data-close])');if(f)f.focus();},60);
    return api_;
  }
  function closeAllSheets(){openSheets.slice().forEach(function(s){s.close();});}

  // ── Venue picker (shared) ─────────────────────────────────────────────
  function venuePicker(host,onPick,placeholder){
    host.innerHTML='<label class="sg-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-sg-vq placeholder="'+E(placeholder||'Search Boston venues')+'" aria-label="Search venues" autocomplete="off"></label><div class="sg-vresults" data-sg-vr role="listbox" aria-label="Venue results"><p class="sg-muted sg-small">Type at least 2 letters.</p></div>';
    var input=host.querySelector('[data-sg-vq]'),out=host.querySelector('[data-sg-vr]'),timer,serial=0,items=[];
    input.addEventListener('input',function(){clearTimeout(timer);var q=input.value.trim();if(q.length<2){out.innerHTML='<p class="sg-muted sg-small">Type at least 2 letters.</p>';return;}
      out.innerHTML=skeleton(3,'sg-skel-row');timer=setTimeout(function(){var my=++serial;
        window.SLVenueData.list({q:q,limit:8}).then(function(d){if(my!==serial)return;items=d.venues||[];
          out.innerHTML=items.length?items.map(function(v,i){return '<button type="button" class="sg-vrow" role="option" data-i="'+i+'">'+venueTile(v,40)+'<span class="sg-grow"><strong>'+E(v.name)+'</strong><span class="sg-muted sg-small">'+venueMeta(v)+'</span></span><i class="fas fa-chevron-right sg-muted" aria-hidden="true"></i></button>';}).join(''):'<p class="sg-muted sg-small">No venues match “'+E(q)+'”.</p>';
        }).catch(function(e){if(my===serial)out.innerHTML='<p class="sg-error sg-small">'+E(errText(e))+'</p>';});},220);});
    out.addEventListener('click',function(e){var b=e.target.closest('.sg-vrow');if(!b)return;var v=items[Number(b.dataset.i)];if(v)onPick({venue_id:v.id,venue_name:v.name,venue_slug:v.slug,venue_neighborhood:v.neighborhood,venue_category:v.category,venue_cuisine:v.cuisine});});
  }

  // ── Ranking flow (Beli-style binary insertion) ────────────────────────
  function openRank(preset){
    if(!token()){toast('Sign in to rank places.');return;}
    var s=sheet('Rank a place','');var st={venue:preset||null,tier:null,audience:'public',note:'',visit:false,list:[],slots:[],lo:0,hi:0,existing:null,busy:false,retried:false};
    function stepVenue(){s.title('Rank a place');s.el.innerHTML='<p class="sg-muted">Pick somewhere you have been. You will compare it with places you already ranked.</p><div data-picker></div>';venuePicker(s.el.querySelector('[data-picker]'),function(v){st.venue=v;stepTier();},'Where did you go?');}
    function head(){var v=st.venue;return '<div class="sg-rank-venue">'+venueTile(v,52)+'<div class="sg-grow"><strong>'+E(v.venue_name)+'</strong><span class="sg-muted sg-small">'+venueMeta(v)+'</span></div></div>';}
    function stepTier(){
      s.title('How was it?');
      s.el.innerHTML=head()+'<p class="sg-existing" data-existing hidden></p><div class="sg-tiers">'+Object.keys(TIER).map(function(k){return '<button type="button" class="sg-tier '+TIER[k].cls+'" data-tier="'+k+'"><i class="fas '+TIER[k].icon+'" aria-hidden="true"></i><span>'+TIER[k].label+'</span></button>';}).join('')+'</div>'+
        '<details class="sg-more"><summary>Note, audience &amp; visit</summary><label class="sg-field">Note (optional)<textarea data-note maxlength="500" rows="2" placeholder="What stood out?"></textarea></label>'+
        '<label class="sg-field">Who can see this ranking<select data-aud><option value="public">Everyone</option><option value="friends">Friends</option><option value="private">Only me</option></select></label>'+
        '<label class="sg-check"><input type="checkbox" data-visit> Also log a visit today</label></details>'+(preset?'':'<button type="button" class="sg-link" data-back>Choose a different place</button>');
      s.el.querySelector('[data-aud]').value=st.audience;s.el.querySelector('[data-note]').value=st.note;s.el.querySelector('[data-visit]').checked=st.visit;
      api('/rankings/venue/'+encodeURIComponent(st.venue.venue_id)+'/mine').then(function(d){st.existing=d.ranking;var p=s.el.querySelector('[data-existing]');if(d.ranking&&p){p.hidden=false;p.innerHTML='You ranked this '+scorePill(d.ranking.score,d.ranking.tier)+'. Ranking again replaces it.';if(!st.note&&d.ranking.note)s.el.querySelector('[data-note]').value=d.ranking.note;st.audience=d.ranking.audience;s.el.querySelector('[data-aud]').value=d.ranking.audience;}}).catch(function(){});
      s.el.onclick=function(e){var b=e.target.closest('[data-tier]');if(b){read();st.tier=b.dataset.tier;loadTier();}if(e.target.closest('[data-back]'))stepVenue();};
    }
    function read(){var n=s.el.querySelector('[data-note]');if(n){st.note=n.value.trim();st.audience=s.el.querySelector('[data-aud]').value;st.visit=s.el.querySelector('[data-visit]').checked;}}
    function loadTier(){
      s.el.onclick=null;s.el.innerHTML=head()+skeleton(2,'sg-skel-card');
      api('/rankings/mine/'+st.tier+'?exclude='+encodeURIComponent(st.venue.venue_id)).then(function(d){st.list=d.rankings||[];st.slots=d.slots||[];st.count=d.count;st.lo=0;st.hi=st.list.length;compare();})
        .catch(function(e){s.el.innerHTML=head()+'<p class="sg-error">'+E(errText(e))+'</p><button type="button" class="sg-btn" data-retry>Retry</button>';s.el.querySelector('[data-retry]').onclick=loadTier;});
    }
    function compare(){
      if(st.lo>=st.hi)return save();
      var mid=Math.floor((st.lo+st.hi)/2),other=st.list[mid],left=Math.max(1,Math.ceil(Math.log2(st.hi-st.lo+1)));
      s.title('Which did you prefer?');
      s.el.innerHTML='<p class="sg-muted sg-small sg-center">About '+left+' more comparison'+(left===1?'':'s')+'</p><div class="sg-vs">'+
        '<button type="button" class="sg-vs-card" data-pick="new">'+venueTile(st.venue,64)+'<strong>'+E(st.venue.venue_name)+'</strong><span class="sg-muted sg-small">'+venueMeta(st.venue)+'</span></button>'+
        '<span class="sg-vs-or" aria-hidden="true">or</span>'+
        '<button type="button" class="sg-vs-card" data-pick="old">'+venueTile(other,64)+'<strong>'+E(other.venue_name)+'</strong><span class="sg-muted sg-small">'+venueMeta(other)+'</span>'+scorePill(other.score,other.tier)+'</button></div>'+
        '<button type="button" class="sg-link sg-center-block" data-pick="tie">Too tough — call it even</button>';
      s.el.onclick=function(e){var b=e.target.closest('[data-pick]');if(!b)return;var p=b.dataset.pick;b.classList.add('chosen');
        if(p==='new')st.hi=mid;else if(p==='old')st.lo=mid+1;else{st.lo=mid+1;st.hi=mid+1;}
        setTimeout(compare,140);};
    }
    function save(){
      if(st.busy)return;st.busy=true;s.el.onclick=null;
      var position=st.lo<st.list.length?st.slots.indexOf(st.list[st.lo].venue_id):st.slots.length;if(position<0)position=st.slots.length;
      s.title('Saving…');s.el.innerHTML=head()+'<div class="sg-saving"><span class="sg-spinner" aria-hidden="true"></span> Saving your ranking…</div>';
      api('/rankings',{method:'PUT',body:{venue_id:st.venue.venue_id,tier:st.tier,position:position,expected_count:st.count,audience:st.audience,note:st.note||undefined}}).then(function(d){
        st.busy=false;var r=d.ranking;var visitP=st.visit?api('/checkins',{method:'POST',body:{venue_id:st.venue.venue_id,client_id:uuid(),audience:st.audience,note:st.note||undefined}}).then(function(){return true;},function(){return false;}):Promise.resolve(null);
        visitP.then(function(v){done(r,v);});
        document.dispatchEvent(new CustomEvent('sg:ranked',{detail:r}));
      }).catch(function(e){st.busy=false;
        if(e.status===409&&!st.retried){st.retried=true;toast('Your list changed elsewhere. Comparing again.');loadTier();return;}
        s.el.innerHTML=head()+'<p class="sg-error">'+E(errText(e))+'</p><button type="button" class="sg-btn" data-retry>Try again</button>';s.el.querySelector('[data-retry]').onclick=save;});
    }
    function done(r,visit){
      s.title('Ranked!');
      s.el.innerHTML='<div class="sg-done"><div class="sg-done-score '+TIER[r.tier].cls+'">'+E(Number(r.score).toFixed(1))+'</div><h3>'+E(r.venue_name)+'</h3><p class="sg-muted">#'+E(r.overall_rank)+' of '+E(r.total)+' on your list'+(r.audience==='private'?' · only you can see it':r.audience==='public'?' · shared with everyone':' · shared with friends')+'</p>'+
        (visit===true?'<p class="sg-ok sg-small"><i class="fas fa-check" aria-hidden="true"></i> Visit logged</p>':visit===false?'<p class="sg-error sg-small">The visit could not be logged. Your ranking is saved.</p>':'')+
        '<div class="sg-row sg-center-row"><a class="sg-btn" href="/profile#rankings">My rankings</a><button type="button" class="sg-btn sg-primary" data-again>Rank another</button></div></div>';
      s.el.querySelector('[data-again]').onclick=function(){st=Object.assign(st,{venue:null,tier:null,note:'',visit:false,existing:null,retried:false});stepVenue();};
    }
    if(st.venue)stepTier();else stepVenue();
  }

  // ── Follow button ─────────────────────────────────────────────────────
  function followLabel(status){return status==='accepted'?'Following':status==='pending'?'Requested':'Follow';}
  function followButton(u,status,extra){return '<button type="button" class="sg-follow'+(status?' is-on':'')+(extra?' '+extra:'')+'" data-sg-follow="'+E(u.id)+'" data-status="'+E(status||'')+'" aria-pressed="'+(status?'true':'false')+'">'+followLabel(status)+'</button>';}
  document.addEventListener('click',function(e){
    var b=e.target.closest('[data-sg-follow]');if(!b||b.disabled)return;e.preventDefault();
    if(!token()){toast('Sign in to follow people.');return;}
    var id=b.dataset.sgFollow,was=b.dataset.status||'';var unfollow=!!was;
    if(unfollow&&was==='accepted'&&b.dataset.confirm!=='no'&&!window.confirm('Unfollow?'))return;
    // Optimistic toggle, rolled back if the server does not confirm.
    b.disabled=true;var guess=unfollow?'':'accepted';set(b,guess);
    api('/follows/'+encodeURIComponent(id),{method:unfollow?'DELETE':'POST'}).then(function(d){set(b,d.status||'');document.dispatchEvent(new CustomEvent('sg:follow-changed',{detail:{id:id,status:d.status||null}}));if(d.status==='pending')toast('Follow request sent.');})
      .catch(function(err){set(b,was);toast(errText(err),'error');}).finally(function(){b.disabled=false;});
    function set(btn,s){btn.dataset.status=s;btn.classList.toggle('is-on',!!s);btn.setAttribute('aria-pressed',s?'true':'false');btn.textContent=followLabel(s);}
  });

  // ── People list sheet (followers / following) ─────────────────────────
  function personRow(u,status){return '<li class="sg-person">'+'<a href="'+E(profileHref(u))+'" class="sg-person-link">'+avatar(u,44)+'<span class="sg-grow"><strong>'+E(name(u))+'</strong>'+(u.username?'<span class="sg-muted sg-small">@'+E(u.username)+'</span>':'')+(u.reason?'<span class="sg-muted sg-small">'+E(u.reason)+'</span>':'')+'</span></a>'+(status!==false&&state.me&&u.id!==state.me.id?followButton(u,status,'sg-sm'):'')+'</li>';}
  function openPeople(id,list,label){
    var s=sheet(label,'<ul class="sg-people">'+skeleton(4,'sg-skel-row')+'</ul>'),offset=0;
    function load(){api('/follows/'+encodeURIComponent(id)+'/'+list+'?limit=30&offset='+offset).then(function(d){var ul=s.el.querySelector('.sg-people');if(!offset)ul.innerHTML='';
        ul.insertAdjacentHTML('beforeend',d.users.map(function(u){return personRow(u,u.my_follow_status||'');}).join('')||(!offset?'<p class="sg-muted">No one yet.</p>':''));
        offset+=d.users.length;var more=s.el.querySelector('[data-more]');if(more)more.remove();if(d.has_more){s.el.insertAdjacentHTML('beforeend','<button type="button" class="sg-btn" data-more>Show more</button>');s.el.querySelector('[data-more]').onclick=load;}})
      .catch(function(e){s.el.innerHTML='<p class="sg-error">'+E(errText(e))+'</p>';});}
    load();
  }

  // ── Share to chat ─────────────────────────────────────────────────────
  function openShare(item){
    if(!token()){toast('Sign in to share.');return;}
    var url=location.origin+item.path;
    var s=sheet('Send to a friend','<div class="sg-share-item">'+venueTile({venue_name:item.title},40)+'<div class="sg-grow"><strong>'+E(item.title)+'</strong><span class="sg-muted sg-small">'+E(url)+'</span></div></div><label class="sg-field">Add a message<input data-msg maxlength="300" placeholder="We should go"></label><ul class="sg-people" data-list>'+skeleton(3,'sg-skel-row')+'</ul>'+(navigator.share?'<button type="button" class="sg-btn" data-native><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i> Share another way</button>':'<button type="button" class="sg-btn" data-copy><i class="fas fa-link" aria-hidden="true"></i> Copy link</button>'));
    var nat=s.el.querySelector('[data-native]');if(nat)nat.onclick=function(){navigator.share({title:item.title,url:url}).catch(function(){});};
    var cp=s.el.querySelector('[data-copy]');if(cp)cp.onclick=function(){navigator.clipboard.writeText(url).then(function(){toast('Link copied.');},function(){toast('Copy failed.','error');});};
    api('/friends?limit=100').then(function(d){var list=(d.friends||[]).filter(function(f){return f.can_message;});var ul=s.el.querySelector('[data-list]');
      ul.innerHTML=list.length?list.map(function(f){return '<li class="sg-person">'+avatar(f,40)+'<span class="sg-grow"><strong>'+E(name(f))+'</strong>'+(f.username?'<span class="sg-muted sg-small">@'+E(f.username)+'</span>':'')+'</span><button type="button" class="sg-btn sg-sm sg-primary" data-send="'+E(f.id)+'">Send</button></li>';}).join(''):'<p class="sg-muted">No friends who accept messages yet. <a href="/profile#friends">Find friends</a></p>';})
      .catch(function(e){s.el.querySelector('[data-list]').innerHTML='<p class="sg-error">'+E(errText(e))+'</p>';});
    s.el.addEventListener('click',function(e){var b=e.target.closest('[data-send]');if(!b||b.disabled)return;b.disabled=true;b.textContent='Sending…';
      var note=s.el.querySelector('[data-msg]').value.trim();var body=(note?note+'\n':'')+item.title+' on SceneLink: '+url;
      api('/conversations',{method:'POST',body:{user_id:b.dataset.send}}).then(function(d){return api('/conversations/'+encodeURIComponent(d.conversation.id)+'/messages',{method:'POST',body:{body:body,client_id:uuid()}});})
        .then(function(){b.textContent='Sent';b.classList.remove('sg-primary');b.classList.add('is-on');}).catch(function(err){b.disabled=false;b.textContent='Send';toast(errText(err),'error');});});
  }

  // ── State ─────────────────────────────────────────────────────────────
  var state={session:null,me:null,epoch:0};
  function loadMe(){var t=token();if(!t){state.me=null;return Promise.resolve(null);}if(state.me&&state.session===t)return Promise.resolve(state.me);
    return api('/users/me').then(function(d){state.me=d.user||null;state.session=t;return state.me;}).catch(function(){state.me=null;return null;});}

  // ── Feed page: stories bar, tabs, suggestions, infinite scroll ───────
  var feed={statusTimer:null,observer:null};
  function renderStatuses(){
    var host=$('sfStories');if(!host||!token())return;
    host.hidden=false;host.classList.add('sg-stories');
    host.innerHTML='<p class="sg-muted sg-small" role="status">Loading tonight…</p>';
    api('/statuses').then(function(d){
      var me=state.me||{},mine=d.mine,others=d.statuses.filter(function(x){return !x.is_mine;});
      if(!others.length){host.hidden=true;host.innerHTML='';host.classList.remove('sg-stories');return;}
      host.hidden=false;host.classList.add('sg-stories');
      host.innerHTML='<div class="sg-stories-row" role="list" aria-label="Out tonight">'+
        '<button type="button" class="sg-story'+(mine?' has-status':' is-add')+'" role="listitem" data-story="'+(mine?E(mine.id):'add')+'"><span class="sg-ring">'+avatar(me,58)+(mine?'':'<span class="sg-plus" aria-hidden="true">+</span>')+'</span><span class="sg-story-name">'+(mine?'Your night':'Out tonight?')+'</span></button>'+
        others.map(function(x){return '<button type="button" class="sg-story has-status" role="listitem" data-story="'+E(x.id)+'"><span class="sg-ring">'+avatar(x,58)+'</span><span class="sg-story-name">'+E((x.display_name||x.username||'').split(' ')[0])+'</span>'+(x.venue_name?'<span class="sg-story-venue">'+E(x.venue_name)+'</span>':'')+'</button>';}).join('')+
        '</div>';
      host.onclick=function(e){var b=e.target.closest('[data-story]');if(!b)return;if(b.dataset.story==='add')openStatusComposer();else{var x=d.statuses.find(function(s){return s.id===b.dataset.story;});if(x)openStatusViewer(x);}};
    }).catch(function(e){
      host.hidden=false;host.classList.add('sg-stories');
      host.innerHTML='<p class="sg-error sg-small" role="status">'+E(errText(e))+'</p><button type="button" class="sg-btn sg-sm" data-retry-stories>Retry</button>';
      host.querySelector('[data-retry-stories]').onclick=function(){renderStatuses();};
    });
  }
  function openStatusComposer(){
    var st={venue:null};
    var s=sheet("What's the move tonight?",'<p class="sg-muted sg-small">Your status disappears after 24 hours. One status at a time: a new one replaces the old.</p><div data-chosen></div><div data-picker></div><label class="sg-field">Status<input data-note maxlength="140" placeholder="Pregame at mine, then dancing"></label><label class="sg-field">Who can see it<select data-aud><option value="friends">Friends</option><option value="public">Friends &amp; followers</option></select></label><button type="button" class="sg-btn sg-primary sg-block" data-share>Share for 24 hours</button><p class="sg-error sg-small" data-err role="status"></p>');
    function chosen(){var h=s.el.querySelector('[data-chosen]');h.innerHTML=st.venue?'<div class="sg-rank-venue">'+venueTile(st.venue,44)+'<div class="sg-grow"><strong>'+E(st.venue.venue_name)+'</strong><span class="sg-muted sg-small">'+venueMeta(st.venue)+'</span></div><button type="button" class="sg-link" data-clear>Change</button></div>':'';s.el.querySelector('[data-picker]').hidden=!!st.venue;var c=h.querySelector('[data-clear]');if(c)c.onclick=function(){st.venue=null;chosen();};}
    venuePicker(s.el.querySelector('[data-picker]'),function(v){st.venue=v;chosen();},'Where are you headed? (optional)');
    s.el.querySelector('[data-share]').onclick=function(){var b=this,note=s.el.querySelector('[data-note]').value.trim();if(!note&&!st.venue){s.el.querySelector('[data-err]').textContent='Pick a venue or write a status.';return;}
      b.disabled=true;b.textContent='Sharing…';api('/statuses',{method:'POST',body:{venue_id:st.venue?st.venue.venue_id:undefined,note:note||undefined,audience:s.el.querySelector('[data-aud]').value}})
        .then(function(){s.close();toast('Shared for 24 hours.');renderStatuses();}).catch(function(e){b.disabled=false;b.textContent='Share for 24 hours';s.el.querySelector('[data-err]').textContent=errText(e);});};
  }
  function openStatusViewer(x){
    var s=sheet(x.is_mine?'Your night':name(x),'<div class="sg-status-view"><a href="'+E(profileHref(x))+'" class="sg-status-who">'+avatar(x,72,'sg-ring-av')+'<strong>'+E(name(x))+'</strong></a><p class="sg-status-line">'+(x.venue_name?'Out tonight at <a href="'+E(venueHref(x))+'">'+E(x.venue_name)+'</a>'+(x.venue_neighborhood?' <span class="sg-muted">· '+E(x.venue_neighborhood)+'</span>':''):'Out tonight')+'</p>'+(x.note?'<p class="sg-status-note">'+E(x.note)+'</p>':'')+'<p class="sg-muted sg-small">'+E(ago(x.created_at))+' ago · '+E(timeLeft(x.expires_at))+(x.is_mine?' · '+(x.audience==='public'?'friends & followers':'friends'):'')+'</p><div class="sg-row sg-center-row">'+
      (x.is_mine?'<button type="button" class="sg-btn" data-clear>Clear status</button><button type="button" class="sg-btn sg-primary" data-new>Update</button>':'<a class="sg-btn sg-primary" href="/messages?to='+encodeURIComponent(x.user_id)+'"><i class="fas fa-paper-plane" aria-hidden="true"></i> Reply</a>'+(x.venue_id?'<a class="sg-btn" href="'+E(venueHref(x))+'">View venue</a>':''))+'</div></div>');
    var c=s.el.querySelector('[data-clear]');if(c)c.onclick=function(){c.disabled=true;api('/statuses/mine',{method:'DELETE'}).then(function(){s.close();toast('Status cleared.');renderStatuses();}).catch(function(e){c.disabled=false;toast(errText(e),'error');});};
    var n=s.el.querySelector('[data-new]');if(n)n.onclick=function(){s.close();setTimeout(openStatusComposer,240);};
  }
  function renderSuggestions(){
    var main=document.querySelector('#socialFeed .sf-main');if(!main||!token())return;
    var host=feed.suggest||$('sgSuggest');if(!host){host=document.createElement('section');host.id='sgSuggest';host.className='sg-suggest';host.setAttribute('aria-label','Suggested people');}feed.suggest=host;placeSuggest();
    if(sessionStorage.getItem('sg-suggest-hidden')==='1'){host.hidden=true;return;}
    host.innerHTML='<div class="sg-suggest-head"><h2>Suggested for you</h2><button type="button" class="sg-link" data-hide>Hide</button></div><div class="sg-suggest-row">'+skeleton(3,'sg-skel-tile')+'</div>';
    api('/follows/suggestions?limit=12').then(function(d){
      var list=d.suggestions||[],row=host.querySelector('.sg-suggest-row');
      row.innerHTML=(list.map(function(u){return '<article class="sg-suggest-card"><a href="'+E(profileHref(u))+'">'+avatar(u,64)+'<strong>'+E(name(u))+'</strong><span class="sg-muted sg-small">'+E(u.reason)+'</span></a>'+followButton(u,'','sg-sm')+'</article>';}).join(''))+
        '<article class="sg-suggest-card sg-invite"><span class="sg-av sg-av-letter" style="width:64px;height:64px;font-size:26px"><i class="fas fa-user-plus" aria-hidden="true"></i></span><strong>Invite friends</strong><span class="sg-muted sg-small">SceneLink is better with your crew</span><button type="button" class="sg-follow sg-sm" data-invite>Invite</button></article>';
      if(!list.length){host.hidden=true;}
    }).catch(function(){host.hidden=true;});
    host.onclick=function(e){if(e.target.closest('[data-hide]')){sessionStorage.setItem('sg-suggest-hidden','1');host.hidden=true;}if(e.target.closest('[data-invite]'))invite();};
  }
  function invite(){
    var me=state.me;var url=location.origin+(me&&me.username?'/profile?u='+encodeURIComponent(me.username):'/');
    var text='Join me on SceneLink, Boston nightlife and dining with friends.';
    if(navigator.share){navigator.share({title:'SceneLink',text:text,url:url}).catch(function(){});return;}
    if(navigator.clipboard)navigator.clipboard.writeText(text+' '+url).then(function(){toast('Invite link copied.');},function(){toast(url);});else toast(url);
  }
  function enhanceTabs(){
    var tabs=document.querySelector('#socialFeed .sf-tabs');if(!tabs||tabs.querySelector('[data-tab="following"]'))return;
    var b=document.createElement('button');b.type='button';b.className='sf-tab';b.dataset.tab='following';b.setAttribute('aria-pressed','false');b.textContent='Following';
    var friends=tabs.querySelector('[data-tab="friends"]');tabs.insertBefore(b,friends);
  }
  function enhanceComposer(){
    var actions=document.querySelector('#socialFeed .sf-create-actions');if(!actions||actions.querySelector('[data-act="rank"]'))return;
    actions.insertAdjacentHTML('afterbegin','<button type="button" class="sf-create-action sg-rank-action" data-act="rank"><i class="fas fa-ranking-star" aria-hidden="true"></i> <span>Rank</span></button><button type="button" class="sf-create-action" data-act="tonight"><i class="fas fa-moon" aria-hidden="true"></i> <span>Out tonight</span></button>');
    actions.querySelector('[data-act="rank"]').addEventListener('click',function(){openRank();});
    actions.querySelector('[data-act="tonight"]').addEventListener('click',openStatusComposer);
  }
  // Suggestions sit inside the feed after the third card, the way large social apps interleave them.
  function placeSuggest(){
    var host=feed.suggest,content=$('sfFeedContent');if(!host||!content||!token())return;
    var cards=content.querySelectorAll(':scope > .sf-card');
    if(!cards.length){if(host.parentNode)host.remove();return;}
    var target=cards[Math.min(2,cards.length-1)];
    if(host.previousElementSibling!==target||host.parentNode!==content)target.after(host);
  }
  function decorateCards(){
    var content=$('sfFeedContent');if(!content)return;
    content.querySelectorAll('.sf-card:not([data-sg])').forEach(function(card){
      card.setAttribute('data-sg','1');card.classList.add('sg-card-in');
      var link=card.querySelector('a[href*="/explore?venue="],a[href^="/venues/"]');if(!link)return;
      var href=link.getAttribute('href');var title=link.textContent.trim();
      var bar=card.querySelector('.sf-card-actions');var btn=document.createElement('button');btn.type='button';btn.className='sg-card-share';btn.title='Send to a friend';btn.setAttribute('aria-label','Send '+title+' to a friend');btn.innerHTML='<i class="fas fa-paper-plane" aria-hidden="true"></i>';
      btn.addEventListener('click',function(){openShare({title:title,path:href});});
      if(card.dataset.kind!=='post'||!bar){var foot=document.createElement('div');foot.className='sg-card-foot';
        if(card.dataset.kind!=='ranking'){foot.appendChild(btn);}else{var rb=document.createElement('button');rb.type='button';rb.className='sg-link sg-small';rb.textContent='Rank it yourself';rb.addEventListener('click',function(){var m=/venue=([0-9a-f-]{36})/i.exec(href);if(m)openRank({venue_id:m[1],venue_name:title});});foot.appendChild(rb);foot.appendChild(btn);}
        var body=card.querySelector('div[style*="flex:1"]')||card;body.appendChild(foot);}
      else bar.insertBefore(btn,bar.querySelector('.sf-report'));
    });
    placeSuggest();
    // Infinite scroll: auto-load the next page when the button scrolls into view.
    var more=$('sfLoadMore');if(more&&!more.dataset.sgObserved&&'IntersectionObserver' in window){more.dataset.sgObserved='1';
      var io=new IntersectionObserver(function(entries){entries.forEach(function(en){if(en.isIntersecting&&!more.disabled){io.disconnect();more.click();}});},{rootMargin:'600px 0px'});io.observe(more);}
  }
  function bootFeed(){
    if(!$('socialFeed'))return;
    enhanceTabs();enhanceComposer();
    var content=$('sfFeedContent');if(content&&!feed.observer){feed.observer=new MutationObserver(decorateCards);feed.observer.observe(content,{childList:true,subtree:true});}
    var t=token();if(!t){var h=$('sfStories');if(h){h.hidden=true;h.innerHTML='';}var sg=$('sgSuggest');if(sg)sg.remove();feed.suggest=null;return;}
    loadMe().then(function(){renderStatuses();renderSuggestions();decorateCards();});
    clearInterval(feed.statusTimer);feed.statusTimer=setInterval(function(){if(document.visibilityState==='visible'&&token())renderStatuses();},90000);
  }

  // ── Profile page ──────────────────────────────────────────────────────
  var prof={serial:0,tab:'rankings',data:null};
  function profileIdentifier(){var p=new URLSearchParams(location.search);return p.get('u')||p.get('user')||p.get('username')||'me';}
  function renderProfile(){
    var host=$('slSocialProfile');if(!host)return;var hero=host.querySelector('.slsp-hero');if(!hero)return;
    var ident=profileIdentifier();if(ident==='me'&&!token())return;
    var main=$('pfMain');var box=$('sgProfile');
    if(!box){box=document.createElement('section');box.id='sgProfile';box.className='sg-profile';if(main)main.insertAdjacentElement('afterbegin',box);else hero.insertAdjacentElement('afterend',box);}
    var slot=$('pfStats');if(slot&&!slot.firstChild)slot.innerHTML='<div class="sg-stats pf-stats">'+[1,2,3,4,5].map(function(){return '<div class="sg-stat"><span class="pf-skel" style="height:20px;width:34px;display:block;margin:0 auto 6px"></span><span class="pf-skel" style="height:10px;width:52px;display:block;margin:0 auto"></span></div>';}).join('')+'</div>';
    if(!box.firstChild)box.innerHTML='<div class="sg-tabs pf-tabs"><span class="pf-skel" style="height:18px;width:60%"></span></div><div class="pf-grid">'+skeleton(4,'sg-skel-row')+'</div>';
    var my=++prof.serial;
    Promise.all([loadMe(),api('/profiles/'+encodeURIComponent(ident)+'/summary')]).then(function(r){if(my!==prof.serial||!box.isConnected)return;prof.data=r[1];drawProfile(box,r[1]);})
      .catch(function(e){if(my===prof.serial)box.innerHTML='<p class="sg-error">'+E(errText(e))+'</p>';});
  }
  function stat(n,label,attr){return '<'+(attr?'button type="button" '+attr:'div')+' class="sg-stat"><strong>'+(n==null?'—':E(n))+'</strong><span>'+label+'</span></'+(attr?'button':'div')+'>';}
  var TABS=[['rankings','Rankings','fa-ranking-star'],['lists','Lists','fa-layer-group'],['visits','Visits','fa-location-dot'],['posts','Posts','fa-border-all']];
  function drawProfile(box,d){
    var u=d.user,isMe=d.is_me;
    var match='';var m=d.taste_match;
    if(m&&state.me&&!isMe){match=m.score==null?'<p class="sg-match is-pending"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> '+(m.common?'You share '+m.common+' ranked place'+(m.common===1?'':'s')+'. Rank '+(m.needed-m.common)+' more in common to unlock your taste match.':'Rank places you have both been to unlock your taste match.')+'</p>':
      '<p class="sg-match '+(m.score>=70?'is-high':m.score>=40?'is-mid':'is-low')+'"><strong>'+E(m.score)+'%</strong> taste match <span class="sg-muted">· '+E(m.common)+' places in common</span></p>';}
    var stats='<div class="sg-stats pf-stats">'+stat(d.post_count,'Posts',d.can_view?'data-sg-tab="posts"':'')+stat(d.follower_count,'Followers',d.can_view?'data-sg-people="followers"':'')+stat(d.following_count,'Following',d.can_view?'data-sg-people="following"':'')+stat(d.ranking_count,'Ranked',d.can_view?'data-sg-tab="rankings"':'')+stat(d.place_count,'Places',d.can_view?'data-sg-tab="visits"':'')+'</div>';
    var slot=$('pfStats'),ms=$('pfMatch'),fs=$('pfFollowSlot');
    if(slot){slot.innerHTML=stats;slot.onclick=function(e){handle(e,box,d);};}
    if(ms)ms.innerHTML=match+(!isMe&&d.follows_me?'<span class="sg-badge pf-follows-you">Follows you</span>':'');
    if(fs&&!isMe&&state.me)fs.innerHTML=followButton(u,d.follow_status||'','sg-lg pf-btn pf-primary');
    var html=slot?'':stats+(!isMe&&state.me?'<div class="sg-row sg-profile-actions">'+followButton(u,d.follow_status||'','sg-lg')+'</div>':'')+match;
    if(isMe&&d.pending_requests)html+='<div class="sg-requests pf-card" data-sg-requests><h3>Follow requests <span class="sg-badge">'+E(d.pending_requests)+'</span></h3><ul class="sg-people">'+skeleton(1,'sg-skel-row')+'</ul></div>';
    if(!d.can_view){html+='<div class="sg-locked-card pf-card pf-locked"><i class="fas fa-lock" aria-hidden="true"></i><h3>This account is private</h3><p class="sg-muted">Follow '+E(name(u))+' to see their rankings, visits and posts.</p></div>';box.innerHTML=html;wire(box,d);return;}
    if(!prof.picked){prof.picked=true;if(location.hash==='#rankings')prof.tab='rankings';else if(!d.ranking_count){prof.tab=(d.lists&&d.lists.length)?'lists':(d.posts&&d.posts.length)?'posts':(d.recent_visits&&d.recent_visits.length)?'visits':'rankings';}}
    html+='<div class="sg-tabs pf-tabs" role="tablist" aria-label="Profile content">'+TABS.map(function(t){return '<button type="button" role="tab" data-sg-tab="'+t[0]+'" aria-selected="'+(prof.tab===t[0])+'"><i class="fas '+t[2]+'" aria-hidden="true"></i><span>'+t[1]+'</span></button>';}).join('')+'</div><div class="sg-tabpanel" data-sg-panel role="tabpanel"></div>';
    box.innerHTML=html;wire(box,d);panel(box,d);
    if(isMe&&d.pending_requests)loadRequests(box);
  }
  function photoTile(x,size){var ph=x.venue_photo&&C().safeUrl(x.venue_photo.url,true);return ph?'<span class="sg-vtile has-img" style="width:'+(size||44)+'px;height:'+(size||44)+'px" aria-hidden="true"><img src="'+E(ph)+'" alt="" loading="lazy" referrerpolicy="no-referrer"></span>':venueTile(x,size);}
  function emptyState(icon,title,text,cta){return '<div class="sg-empty pf-empty"><span class="pf-empty-icon"><i class="fas '+icon+'" aria-hidden="true"></i></span><h3>'+title+'</h3><p>'+text+'</p>'+(cta||'')+'</div>';}
  function panel(box,d){
    var p=box.querySelector('[data-sg-panel]');if(!p)return;var isMe=d.is_me,who=E(name(d.user));
    box.querySelectorAll('[data-sg-tab]').forEach(function(b){b.setAttribute('aria-selected',String(b.dataset.sgTab===prof.tab));});
    if(prof.tab==='rankings'){
      p.innerHTML='<ol class="sg-rank-list">'+skeleton(3,'sg-skel-row')+'</ol>';var offset=0;
      var load=function(){api('/rankings/user/'+encodeURIComponent(d.user.id)+'?limit=50&offset='+offset).then(function(r){var ol=p.querySelector('.sg-rank-list');if(!offset)ol.innerHTML='';
        if(!r.rankings.length&&!offset){p.innerHTML=emptyState('fa-ranking-star',isMe?'Rank your favorite spots':'No rankings yet',isMe?'Compare two places at a time and SceneLink builds your personal top list.':who+' has not shared any rankings yet.',isMe?'<button type="button" class="sg-btn sg-primary pf-btn pf-primary" data-sg-rank>Rank your first place</button>':'');return;}
        ol.insertAdjacentHTML('beforeend',r.rankings.map(function(x){return '<li class="sg-rank-row"><span class="sg-rank-n">'+E(x.rank)+'</span>'+photoTile(x,52)+'<a class="sg-grow" href="'+E(venueHref(x))+'"><strong>'+E(x.venue_name)+'</strong><span class="sg-muted sg-small">'+venueMeta(x)+(isMe&&x.audience!=='public'?' · '+(x.audience==='private'?'only you':'friends'):'')+'</span>'+(x.note?'<span class="sg-rank-note">'+E(x.note)+'</span>':'')+'</a>'+scorePill(x.score,x.tier)+(isMe?'<button type="button" class="sg-icon-btn" data-sg-rerank="'+E(x.venue_id)+'" data-name="'+E(x.venue_name)+'" aria-label="Re-rank '+E(x.venue_name)+'"><i class="fas fa-arrows-up-down" aria-hidden="true"></i></button>':(state.me?'<button type="button" class="sg-icon-btn" data-sg-rerank="'+E(x.venue_id)+'" data-name="'+E(x.venue_name)+'" aria-label="Rank '+E(x.venue_name)+' yourself"><i class="fas fa-plus" aria-hidden="true"></i></button>':''))+'</li>';}).join(''));
        offset+=r.rankings.length;var more=p.querySelector('[data-more]');if(more)more.remove();if(r.has_more){p.insertAdjacentHTML('beforeend','<button type="button" class="sg-btn pf-btn" data-more>Show more</button>');p.querySelector('[data-more]').onclick=load;}
        if(isMe&&!r.has_more&&!p.querySelector('.pf-add-row'))p.insertAdjacentHTML('beforeend','<button type="button" class="pf-add-row" data-sg-rank><i class="fas fa-plus" aria-hidden="true"></i> Rank another place</button>');
      }).catch(function(e){p.innerHTML='<p class="sg-error">'+E(errText(e))+'</p>';});};load();
    } else if(prof.tab==='lists'){
      var ls=d.lists||[];var vis=function(v){return v==='public'?'<i class="fas fa-globe" aria-hidden="true"></i> Public':v==='friends'?'<i class="fas fa-user-group" aria-hidden="true"></i> Friends':'<i class="fas fa-lock" aria-hidden="true"></i> Private';};
      var href=function(l){return l.visibility==='public'&&!isMe?'/lists/'+encodeURIComponent(l.id):'/my-lists?list='+encodeURIComponent(l.id);};
      p.innerHTML=ls.length||isMe?'<div class="pf-list-grid">'+ls.map(function(l){var c=C().safeUrl(l.cover_url,true),n=Number(l.venue_count)||0;return '<a class="pf-list-card" href="'+E(href(l))+'"><span class="pf-list-cover">'+(c?'<img src="'+E(c)+'" alt="" loading="lazy" referrerpolicy="no-referrer">':'<span class="pf-list-emoji">'+E(l.emoji||'📍')+'</span>')+'</span><span class="pf-list-info"><strong>'+(l.emoji&&c?E(l.emoji)+' ':'')+E(l.name||'List')+'</strong><span>'+E(n+(n===1?' place':' places'))+(isMe?' · '+vis(l.visibility):'')+'</span></span></a>';}).join('')+(isMe?'<a class="pf-list-card pf-list-new" href="/my-lists?new=1"><span class="pf-list-cover"><i class="fas fa-plus" aria-hidden="true"></i></span><span class="pf-list-info"><strong>New list</strong><span>Date nights, brunch, weekend plans</span></span></a>':'')+'</div>':emptyState('fa-layer-group','No lists yet',who+' has not shared any lists with you.');
    } else if(prof.tab==='visits'){
      var v=d.recent_visits||[];
      p.innerHTML=v.length?'<ul class="sg-visit-list">'+v.map(function(x){return '<li class="sg-visit">'+photoTile(x,52)+'<a class="sg-grow" href="'+E(venueHref(x))+'"><strong>'+E(x.venue_name)+'</strong><span class="sg-muted sg-small">'+venueMeta(x)+' · '+E(ago(x.created_at))+(isMe?' · '+({private:'only you',friends:'friends',public:'public'}[x.audience]||''):'')+'</span>'+(x.note?'<span class="sg-rank-note">'+E(x.note)+'</span>':'')+'</a>'+(state.me?'<button type="button" class="sg-icon-btn" data-sg-rerank="'+E(x.venue_id)+'" data-name="'+E(x.venue_name)+'" aria-label="Rank '+E(x.venue_name)+'"><i class="fas fa-ranking-star" aria-hidden="true"></i></button>':'')+'</li>';}).join('')+'</ul>':
        emptyState('fa-location-dot',isMe?'Log where you have been':'No visits yet',isMe?'Log a visit from the feed or any venue page. You choose who sees each one.':'No visits shared with you yet.',isMe?'<a class="sg-btn sg-primary pf-btn pf-primary" href="/social-feed?compose=visit">Log a visit</a>':'');
    } else {
      var ps=d.posts||[];
      p.innerHTML=ps.length?'<div class="sg-grid pf-post-grid">'+ps.map(function(x){var img=C().safeUrl(x.thumb_url||x.image_url,true)||(x.venue_photo&&C().safeUrl(x.venue_photo.url,true));return '<a class="sg-tile pf-tile'+(img?' has-img':'')+'" href="/social-feed?post='+encodeURIComponent(x.id)+'" aria-label="Open post">'+(img?'<img src="'+E(img)+'" alt="" loading="lazy" referrerpolicy="no-referrer">':'')+'<span class="pf-tile-text">'+E((x.body||x.venue_name||'').slice(0,110))+'</span>'+(x.venue_name?'<span class="pf-tile-venue"><i class="fas fa-location-dot" aria-hidden="true"></i> '+E(x.venue_name)+'</span>':'')+'<span class="sg-tile-meta"><i class="fas fa-heart" aria-hidden="true"></i> '+E(x.like_count||0)+' <i class="fas fa-comment" aria-hidden="true"></i> '+E(x.comment_count||0)+'</span></a>';}).join('')+'</div>':
        emptyState('fa-border-all',isMe?'Share your first post':'No posts yet',isMe?'Post a find, a photo or where you are headed tonight.':'No posts shared with you yet.',isMe?'<a class="sg-btn sg-primary pf-btn pf-primary" href="/social-feed?compose=1">Create a post</a>':'');
    }
  }
  function loadRequests(box){
    var host=box.querySelector('[data-sg-requests] ul');if(!host)return;
    api('/follows/requests').then(function(d){host.innerHTML=d.requests.map(function(u){return '<li class="sg-person"><a href="'+E(profileHref(u))+'" class="sg-person-link">'+avatar(u,40)+'<span class="sg-grow"><strong>'+E(name(u))+'</strong><span class="sg-muted sg-small">@'+E(u.username||'')+'</span></span></a><button type="button" class="sg-btn sg-sm sg-primary" data-sg-req="accept" data-id="'+E(u.id)+'">Confirm</button><button type="button" class="sg-btn sg-sm" data-sg-req="decline" data-id="'+E(u.id)+'">Delete</button></li>';}).join('')||'<p class="sg-muted">No pending requests.</p>';})
      .catch(function(e){host.innerHTML='<p class="sg-error">'+E(errText(e))+'</p>';});
  }
  function wire(box,d){box.onclick=function(e){handle(e,box,d);};}
  function handle(e,box,d){
      var t=e.target.closest('[data-sg-tab]');if(t){prof.tab=t.dataset.sgTab;panel(box,d);if(!box.contains(t)){var tb=box.querySelector('.pf-tabs');if(tb&&tb.scrollIntoView)tb.scrollIntoView({behavior:'smooth',block:'start'});}return;}
      var pp=e.target.closest('[data-sg-people]');if(pp){openPeople(d.user.id,pp.dataset.sgPeople,pp.dataset.sgPeople==='followers'?'Followers':'Following');return;}
      if(e.target.closest('[data-sg-rank]')){openRank();return;}
      var rr=e.target.closest('[data-sg-rerank]');if(rr){openRank({venue_id:rr.dataset.sgRerank,venue_name:rr.dataset.name});return;}
      var tile=e.target.closest('[data-sg-post]');if(tile){var x=(d.posts||[])[Number(tile.dataset.sgPost)];if(x){var img=C().safeUrl(x.image_url,true);
        sheet('Post',(img?'<img class="sg-post-img" src="'+E(img)+'" alt="">':'')+(x.body?'<p class="sg-post-body">'+E(x.body)+'</p>':'')+(x.venue_name?'<p><a href="'+E(venueHref(x))+'">'+E(x.venue_name)+'</a></p>':'')+'<p class="sg-muted sg-small">'+E(ago(x.created_at))+' · '+E(x.like_count||0)+' likes · '+E(x.comment_count||0)+' comments</p><a class="sg-btn" href="/social-feed">Open the feed</a>');}return;}
      if(e.target.closest('[data-sg-invite]')){invite();return;}
      if(e.target.closest('[data-sg-copy]')){var url=location.origin+'/profile?u='+encodeURIComponent(d.user.username||d.user.id);if(navigator.clipboard)navigator.clipboard.writeText(url).then(function(){toast('Profile link copied.');},function(){toast(url);});else toast(url);return;}
      var q=e.target.closest('[data-sg-req]');if(q&&!q.disabled){var li=q.closest('li');li.querySelectorAll('button').forEach(function(b){b.disabled=true;});
        api('/follows/requests/'+encodeURIComponent(q.dataset.id)+'/'+q.dataset.sgReq,{method:'POST'}).then(function(){li.classList.add('sg-gone');setTimeout(function(){li.remove();},240);toast(q.dataset.sgReq==='accept'?'Request confirmed.':'Request deleted.');})
          .catch(function(err){li.querySelectorAll('button').forEach(function(b){b.disabled=false;});toast(errText(err),'error');});}
  }
  document.addEventListener('sg:follow-changed',function(){if($('sgProfile')&&prof.data&&!prof.data.is_me)renderProfile();});
  document.addEventListener('sg:ranked',function(){if($('sgProfile'))setTimeout(renderProfile,50);});
  document.addEventListener('sl:profile-rendered',function(){if(location.hash==='#rankings')prof.tab='rankings';renderProfile();});
  document.addEventListener('error',function(e){var img=e.target;if(!img||!img.matches||!img.matches('img.sg-av'))return;var s=document.createElement('span');s.className=img.className+' sg-av-letter';s.style.cssText=img.style.cssText;s.textContent=img.dataset.initial||'S';img.replaceWith(s);},true);

  function boot(){
    var t=token();if(t!==state.session){state.me=null;state.session=t;closeAllSheets();}
    bootFeed();
  }
  ['sl-auth-change','sl-auth-changed'].forEach(function(type){window.addEventListener(type,function(){setTimeout(boot,0);});});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
  window.SLSocialGraph={openRank:openRank,openShare:openShare,openStatusComposer:openStatusComposer,openPeople:openPeople,invite:invite,_scorePill:scorePill};
})();
