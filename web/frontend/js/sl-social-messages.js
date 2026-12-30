/* Server-backed direct messages. No simulated presence, delivery, typing, media or encryption. */
(function () {
  'use strict';
  const host = document.getElementById('slMessagesWorkspace');
  if (!host) return;
  const C = () => window.SLConnected;
  const E = v => C().esc(v);
  const api = (path, options) => C().request(path, options);
  const enc = encodeURIComponent;
  let session = '', epoch = 0, me, active = null, conversationOffset = 0, moreConversations = false, box = 'inbox';
  let conversations = new Map(), threads = new Map(), listBusy = false, listVersion = 0, searchSeq = 0, searchTimer, listStamp = 0, startBusy = false;
  let pollTimer, started = false, selection = 0;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const $ = s => host.querySelector(s);
  const current = gen => gen === epoch && C().token() === session;
  function name(u) { return u.display_name || u.username || 'SceneLink member'; }
  function avatar(person,label) {
    const image=person&&C().safeUrl(person.avatar_url,true), initial=label.trim().charAt(0).toUpperCase()||'·';
    return '<span class="slm-initial" aria-hidden="true">'+(image?'<img src="'+E(image)+'" alt="" referrerpolicy="no-referrer" data-message-avatar="'+E(initial)+'">':E(initial))+'</span>';
  }
  host.addEventListener('error', event=>{
    const el=event.target;
    if(el?.matches?.('img[data-message-avatar]'))el.replaceWith(document.createTextNode(el.dataset.messageAvatar));
  },true);
  function time(iso) { const date = new Date(iso); return iso && Number.isFinite(date.getTime()) ? date.toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : ''; }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    if (!window.crypto || !window.crypto.getRandomValues) throw new Error('This browser cannot safely create a message retry ID. Use a secure HTTPS browser.');
    const bytes = window.crypto.getRandomValues(new Uint8Array(16)); bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128;
    const s = Array.from(bytes, b => b.toString(16).padStart(2,'0')).join(''); return s.slice(0,8)+'-'+s.slice(8,12)+'-'+s.slice(12,16)+'-'+s.slice(16,20)+'-'+s.slice(20);
  }
  function thread(id) {
    if (!threads.has(id)) threads.set(id,{id, messages:new Map(), cursor:null, more:false, syncSeq:'0', receipts:[], loaded:false, loading:false, olderBusy:false, syncing:false, outbox:[], draft:'', edit:null, error:'', readId:null, failedReadId:null, readBusy:false, allowed:true, accessVersion:0, membersVersion:0});
    return threads.get(id);
  }
  const currentThread = (t,gen,version) => current(gen) && t.accessVersion === version;
  function unavailable(t) {
    // Revoke cached content and any earlier response still in flight. Keep only
    // this account's unsent text; it cannot be retried while the thread is closed.
    ++t.accessVersion;++t.membersVersion;++listVersion;
    t.messages.clear();t.participants=[];t.conversation=null;t.receipts=[];t.edit=null;
    t.loaded=false;t.allowed=false;t.cursor=null;t.more=false;t.syncSeq='0';
    t.loading=false;t.olderBusy=false;t.syncing=false;t.readBusy=false;t.readId=null;t.failedReadId=null;t.lastMarkedDisplayedId=null;
    for(const o of t.outbox){o.sending=false;o.error='Conversation unavailable. Sending was not confirmed.';}
    conversations.delete(t.id);renderList();if(active===t.id)renderThread(t);
  }
  function sorted(t) { return Array.from(t.messages.values()).sort((a,b) => String(a.cursor_at||a.created_at).localeCompare(String(b.cursor_at||b.created_at)) || String(a.id).localeCompare(String(b.id))); }
  function merge(t, messages) {
    for (const m of messages) {
      if (!m || !m.id || m.conversation_id && m.conversation_id !== t.id) continue;
      const old = t.messages.get(m.id);
      if (!old || Number(m.revision || 0) >= Number(old.revision || 0)) t.messages.set(m.id,Object.assign({},old||{},m));
      t.outbox = t.outbox.filter(o => o.id !== m.id);
    }
  }
  function errorText(e) {
    if (e.status === 401) return 'Your session has ended. Sign in again to continue.';
    if (e.status === 403 || e.status === 404) return e.message || 'This conversation is unavailable or its privacy settings changed.';
    if (e.status === 409) return 'This message changed elsewhere. Refresh, review the current version, then try again.';
    return e.message || 'The service is unavailable. Please retry.';
  }
  function status(text, isError) { const el=$('[data-inbox-status]'); if(el){el.textContent=text;el.classList.toggle('slm-error',!!isError);} }
  function renderShell() {
    host.innerHTML = '<div class="slm-heading sl-social-title"><h1>Messages</h1><a class="sl-social-iconbtn" href="/profile#settings" aria-label="Message privacy settings" title="Message privacy settings"><i class="fas fa-gear" aria-hidden="true"></i></a></div>'+
      '<p data-inbox-status class="slm-status" role="status" aria-live="polite"></p><div class="slm-layout" data-view="inbox"><aside class="slm-inbox" aria-label="Conversations"><div class="slm-inbox-head"><h2 data-box-title>Inbox</h2><div class="slm-row"><button type="button" data-box="inbox" class="slm-button slm-secondary" aria-pressed="true">Inbox</button><button type="button" data-box="requests" class="slm-button slm-secondary" aria-pressed="false">Requests</button><button type="button" data-new-group class="slm-button slm-secondary">New group</button><button type="button" data-new-message class="slm-button" aria-expanded="false" aria-controls="slmFindPerson">New message</button></div></div>'+
      '<form id="slmNewGroup" data-group-form hidden class="slm-search"><label for="slGroupTitle">Group name</label><input id="slGroupTitle" name="title" maxlength="80" placeholder="Optional name"><div data-group-friends></div><div class="slm-row"><button class="slm-button" type="submit">Create group</button><button class="slm-button slm-secondary" type="button" data-cancel-group>Cancel</button></div><p data-group-status class="slm-status" role="status"></p></form>'+
      '<form id="slmFindPerson" data-search-form hidden class="slm-search"><label for="slMessageSearch">Find someone</label><div class="slm-row"><input id="slMessageSearch" name="query" type="search" maxlength="80" placeholder="Name or @username" autocomplete="off"><button class="slm-button slm-secondary" type="submit">Search</button></div><p class="slm-muted">Private accounts may require an exact @username. Their messaging preferences still apply.</p><div data-search-results aria-live="polite"></div></form>'+
      '<div data-conversations><p class="slm-empty">Loading conversations…</p></div><button type="button" data-more-conversations class="slm-button slm-secondary slm-wide" hidden>Load more conversations</button><button type="button" data-refresh-inbox class="slm-text-button slm-wide">Refresh inbox</button></aside>'+
      '<section class="slm-thread" data-thread aria-label="Message thread"><div class="slm-empty slm-empty--hero"><span class="slm-empty-ico" aria-hidden="true"><i class="fa-regular fa-comments"></i></span><h2>Your messages</h2><p>Pick a conversation, or start one with a friend.</p><div class="slm-row slm-center"><button type="button" class="slm-button" data-start-new>New message</button><a class="slm-button slm-secondary" href="/profile#friends">Find friends</a></div></div></section></div>'+
      '<details class="slm-capabilities"><summary>About messages and privacy</summary><p>SceneLink stores direct and group text messages and checks for updates while this tab is visible. New accounts hear from friends directly; other people land in Requests until you accept. Read receipts respect each person’s settings. “Sent” means SceneLink saved the message, not that a device received it. Messages are not end-to-end encrypted. Media messages and calls are not available.</p></details>';
    $('[data-new-message]').onclick = () => showSearch($('[data-search-form]').hidden,true);
    if (!host.dataset.startNewBound) { host.dataset.startNewBound = '1'; host.addEventListener('click', e => { if (e.target.closest && e.target.closest('[data-start-new]')) showSearch(true, true); }); }
    host.querySelectorAll('[data-box]').forEach(button => button.onclick = () => { box = button.dataset.box; host.querySelectorAll('[data-box]').forEach(item => item.setAttribute('aria-pressed', String(item === button))); const title = $('[data-box-title]'); if (title) title.textContent = box === 'requests' ? 'Requests' : 'Inbox'; conversationOffset = 0; moreConversations = false; loadConversations(false); });
    $('[data-new-group]').onclick = () => openGroupForm();
    $('[data-cancel-group]').onclick = () => { $('[data-group-form]').hidden = true; };
    $('[data-group-form]').onsubmit = event => { event.preventDefault(); createGroup(); };
    $('[data-search-form]').onsubmit = e => {e.preventDefault();clearTimeout(searchTimer);search();};
    $('#slMessageSearch').oninput = () => {++searchSeq;clearTimeout(searchTimer);if($('#slMessageSearch').value.trim().length<2){$('[data-search-results]').textContent='Enter at least two characters.';return;}searchTimer=setTimeout(search,300);};
    $('[data-more-conversations]').onclick=()=>loadConversations(true);
    $('[data-refresh-inbox]').onclick=()=>loadConversations(false);
  }
  function showSearch(visible, focus) {
    const form=$('[data-search-form]'), button=$('[data-new-message]');
    form.hidden=!visible;button.setAttribute('aria-expanded',String(visible));
    if(visible&&focus)form.querySelector('input').focus();
  }
  function setView(view){host.querySelector('.slm-layout').dataset.view=view;}
  function focusThread(){const heading=$('[data-thread] h2');if(heading){heading.tabIndex=-1;heading.focus();}}
  function renderList() {
    const el=$('[data-conversations]');if(!el)return;
    const rows=Array.from(conversations.values()).sort((a,b)=>String(b.last_message_at||'').localeCompare(String(a.last_message_at||''))||String(b.id).localeCompare(String(a.id)));
    el.innerHTML=rows.length?rows.map(c=>{const people=(c.participants||[]).filter(p=>!me||p.id!==me.id),title=c.title||people.map(name).join(', ')||'Conversation';
      const text=c.last_message_deleted?'Message deleted':typeof c.last_message==='string'?c.last_message:c.last_message&&c.last_message.body;
      return '<button class="slm-conversation '+(c.id===active?'is-active':'')+'" type="button" data-open-conversation="'+E(c.id)+'" aria-pressed="'+(c.id===active)+'">'+avatar(people.length===1?people[0]:null,title)+'<span class="slm-conversation-copy"><strong>'+E(title)+'</strong><span>'+E(text||'No visible message preview')+'</span></span>'+(Number(c.unread_count)>0?'<span class="slm-unread">'+E(c.unread_count)+' unread</span>':'')+'</button>';}).join(''):'<div class="slm-empty"><h3>No conversations yet</h3><p>Find a friend and start talking.</p></div>';
    el.querySelectorAll('[data-open-conversation]').forEach(b=>b.onclick=()=>open(b.dataset.openConversation));
    $('[data-more-conversations]').hidden=!moreConversations;
    $('[data-more-conversations]').disabled=listBusy;
  }
  async function loadConversations(more, quiet) {
    if(listBusy||!me)return;listBusy=true;const gen=epoch,version=listVersion;
    const moreButton=$('[data-more-conversations]');if(moreButton)moreButton.disabled=true;
    try {
      // Refresh every loaded page, rather than merging stale previews forever. Blocks/removals
      // must disappear without discarding previously paginated portions of the inbox.
      const wanted=more?30:Math.max(30,conversationOffset),collected=[];
      let offset=more?conversationOffset:0,remaining=wanted,hasMore=false;
      do {
        const limit=Math.min(100,remaining),data=await api('/conversations?box='+enc(box)+'&limit='+limit+'&offset='+offset);
        if(!current(gen)||version!==listVersion)return;if(!Array.isArray(data.conversations))throw new Error('The service returned an invalid inbox.');
        collected.push(...data.conversations);offset+=data.conversations.length;remaining-=data.conversations.length;hasMore=data.has_more===true;
        if(!data.conversations.length)break;
      } while(!more&&remaining>0&&hasMore);
      if(!more)conversations=new Map();for(const c of collected)conversations.set(c.id,c);
      conversationOffset=offset;moreConversations=hasMore;
      listStamp=Date.now();renderList();if(!quiet)status('Inbox refreshed.');
    } catch(e){if(current(gen)){if(!quiet||!conversations.size)status(errorText(e),true);if(!conversations.size)$('[data-conversations]').textContent='Your inbox could not be loaded. Use Refresh inbox to retry.';}}
    finally{if(current(gen)){listBusy=false;if($('[data-more-conversations]'))$('[data-more-conversations]').disabled=false;}}
  }
  async function search() {
    const q=$('#slMessageSearch').value.trim(),seq=++searchSeq,gen=epoch,target=$('[data-search-results]');
    if(q.length<2){target.textContent='Enter at least two characters.';return;}
    target.textContent='Searching…';
    try{const data=await api('/users/search?q='+enc(q)+'&limit=20');if(!current(gen)||seq!==searchSeq)return;
      const results=data.results||data.users;if(!Array.isArray(results))throw new Error('The service returned an invalid search.');
      const users=results.filter(u=>u.id!==me.id);target.innerHTML=users.length?users.map(u=>{const direct=u.can_message===true,request=u.message_request===true;return '<div class="slm-search-result"><a href="/profile?u='+enc(u.id)+'"><strong>'+E(name(u))+'</strong><span>@'+E(u.username||'')+'</span></a>'+(direct||request?'<button type="button" class="slm-button slm-secondary" data-message-user="'+E(u.id)+'">'+(direct?'Message':'Request')+'</button>':'<span class="slm-muted">Messaging unavailable</span>')+'</div>';}).join(''):'<p>No matching discoverable users. Try their exact @username.</p>';
      target.querySelectorAll('[data-message-user]').forEach(b=>b.onclick=()=>startConversation(b.dataset.messageUser,b));
    }catch(e){if(current(gen)&&seq===searchSeq)target.textContent=errorText(e);}
  }
  async function startConversation(userId,button) {
    if(startBusy||!uuidPattern.test(userId))return;
    startBusy=true;if(button)button.disabled=true;const gen=epoch, selected=selection;status('Opening conversation…');
    try{
      const data=await api('/conversations',{method:'POST',body:{user_id:userId}});if(!current(gen)||selected!==selection)return;
      if(!data.conversation||!uuidPattern.test(data.conversation.id))throw new Error('The service did not confirm the conversation.');
      await loadConversations(false,true);if(!current(gen)||selected!==selection)return;
      showSearch(false);status('Conversation ready.');open(data.conversation.id);
    }catch(e){if(current(gen)&&selected===selection)status(errorText(e),true);}
    finally{if(current(gen)){startBusy=false;if(button?.isConnected)button.disabled=false;}}
  }
  async function openGroupForm() {
    const form = $('[data-group-form]'), status = $('[data-group-status]'), list = $('[data-group-friends]');
    form.hidden = false; status.textContent = 'Loading friends…'; list.innerHTML = '';
    try {
      const data = await api('/friends?limit=100');
      const friends = (data.friends || []).filter(friend => friend && uuidPattern.test(friend.id));
      if (!friends.length) { status.textContent = 'Add a friend before starting a group.'; return; }
      list.innerHTML = friends.map(friend => '<label class="slm-search-result"><input type="checkbox" data-group-user="' + E(friend.id) + '"> <span><strong>' + E(name(friend)) + '</strong></span></label>').join('');
      status.textContent = 'Choose 1 to 7 friends. Groups are for people who already accept your messages.';
    } catch (e) { status.textContent = errorText(e); }
  }
  async function createGroup() {
    const form = $('[data-group-form]'), status = $('[data-group-status]');
    const user_ids = [...form.querySelectorAll('[data-group-user]:checked')].map(input => input.dataset.groupUser);
    if (!user_ids.length || user_ids.length > 7) { status.textContent = 'Choose 1 to 7 friends.'; return; }
    status.textContent = 'Creating group…';
    try {
      const data = await api('/conversations', { method: 'POST', body: { user_ids, title: $('#slGroupTitle').value.trim() } });
      if (!data.conversation || !uuidPattern.test(data.conversation.id)) throw new Error('The service did not confirm the group.');
      form.hidden = true; box = 'inbox'; await loadConversations(false, true); open(data.conversation.id);
    } catch (e) { status.textContent = errorText(e); }
  }
  async function reviewRecipient(identifier, fromHistory) {
    const selected=++selection, gen=epoch;
    preserveDraft();active=null;renderList();setView('review');
    const pane=$('[data-thread]');
    function reviewMarkup(content){return '<div class="slm-recipient"><button type="button" class="slm-text-button" data-cancel-recipient>‹ Inbox</button><h2>New conversation</h2>'+content+'</div>';}
    function bindCancel(){pane.querySelector('[data-cancel-recipient]').onclick=()=>closeThread(false,true);}
    pane.innerHTML=reviewMarkup('<p class="slm-muted" role="status">Checking who can receive this message…</p>');bindCancel();
    try{
      const value=String(identifier||'').trim().replace(/^@/,'');
      if(!value||value.length>80)throw new Error('Member unavailable');
      const result=await api('/users/'+enc(value));
      if(!current(gen)||selected!==selection)return;
      const member=result.user;
      if(!member||!uuidPattern.test(member.id)||member.id===me.id||result.can_message!==true&&result.message_request!==true)throw new Error('Member unavailable');
      const asRequest=result.can_message!==true;
      pane.innerHTML=reviewMarkup('<div class="slm-recipient-person">'+avatar(member,name(member))+'<div><a href="/profile?u='+enc(member.id)+'">'+E(name(member))+'</a><p class="slm-muted">'+E(member.username?'@'+member.username:'SceneLink member')+'</p></div></div><p>'+(asRequest?'This opens a message request. They choose whether to accept it.':'Open this conversation to write your message. Nothing will be sent yet.')+'</p><button class="slm-button" type="button" data-confirm-recipient>Continue to conversation</button>');
      bindCancel();const button=$('[data-confirm-recipient]');
      button.onclick=()=>startConversation(member.id,button);
    }catch(_){
      if(!current(gen)||selected!==selection)return;
      pane.innerHTML=reviewMarkup('<p role="status">This member is unavailable or not accepting messages from you.</p><a class="slm-button slm-secondary" href="/profile#friends">Find friends</a>');bindCancel();
    }
    if(!fromHistory&&document.activeElement===document.body)focusThread();
  }
  function updateLocation(id,replace) {
    const url=new URL(location.href);['user','to','conv','compose'].forEach(key=>url.searchParams.delete(key));
    if(id)url.searchParams.set('conversation',id);else url.searchParams.delete('conversation');
    const next=url.pathname+url.search+url.hash;
    if(next!==location.pathname+location.search+location.hash)history[replace?'replaceState':'pushState']({slConversation:id},'',next);
  }
  function route() {
    const params=new URLSearchParams(location.search),id=params.get('conversation')||params.get('conv'),user=params.get('user')||params.get('to');
    if(id&&uuidPattern.test(id))open(id,true);
    else if(user)reviewRecipient(user,true);
    else {closeThread(true);if(params.get('compose')==='1')showSearch(true,false);}
  }
  // SceneLink venue, explore and profile links shared into chat become tappable.
  // The body is escaped first; only same-site paths with a strict shape are linked.
  function richBody(text) {
    const origins=['https://scenelink.app','https://www.scenelink.app',location.origin].map(o=>o.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
    const re=new RegExp('(?:'+origins.join('|')+')(/(?:venues/[a-z0-9-]{1,160}|lists/[0-9a-f-]{36}|my-lists\\?list=[0-9a-f-]{36}|explore\\?venue=[0-9a-f-]{36}|profile\\?u=[A-Za-z0-9_.-]{1,80}))(?=$|[\\s.,!?)])','g');
    return E(text).replace(re,(full,path)=>'<a class="slm-link" href="'+path+'">'+full+'</a>');
  }
  // A shared place or list (sent from a Share sheet) also gets a tappable preview card.
  function shareCard(text) {
    const origins=['https://scenelink.app','https://www.scenelink.app',location.origin].map(o=>o.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
    const m=String(text||'').match(new RegExp('(?:'+origins.join('|')+')(/(venues/[a-z0-9-]{1,160}|lists/[0-9a-f-]{36}|my-lists\\?list=[0-9a-f-]{36}))(?=$|\\s)'));
    if(!m)return '';
    const lines=String(text).split('\n').map(s=>s.trim()).filter(Boolean),title=lines[0]&&!/^https?:/.test(lines[0])?lines[0]:'';
    if(!title||!/^\p{Extended_Pictographic}/u.test(title))return '';
    const list=!m[2].startsWith('venues/');
    return '<a class="slm-share-card" href="'+E(m[1])+'"><span class="slm-share-kind">'+(list?'Shared list':'Shared place')+'</span><strong>'+E(title)+'</strong><span class="slm-share-open">'+(list?'Open list':'View place')+' →</span></a>';
  }
  function preserveDraft() {if(!active)return;const t=thread(active),input=$('[data-compose]');if(input)t.draft=input.value;const edit=$('[data-edit-body]');if(edit&&t.edit)t.edit.body=edit.value;}
  async function open(id,fromHistory) {
    if(!id)return;
    preserveDraft();const selected=++selection;active=id;setView('thread');
    const t=thread(id);
    if(!fromHistory)updateLocation(id,false);
    renderList();renderThread(t);
    if(!t.loaded&&!t.loading)await loadThread(t);else if(t.loaded)await sync(t);
    if(active===id&&selected===selection){
      markRead(t);
      if(!fromHistory&&document.activeElement===document.body)focusThread();
    }
  }
  function renderThread(t) {
    if(active!==t.id)return;
    const box=$('[data-thread]');if(!box)return;
    const c=t.conversation||conversations.get(t.id)||{},people=(t.participants||c.participants||[]).filter(p=>p.id!==me.id),title=c.title||people.map(name).join(', ')||'Conversation';
    const peer=people.length===1&&!c.is_group?people[0]:null;
    const incomingRequest=c.request_status==='pending'&&c.request_for===me.id;
    const groupControls=c.is_group?'<button type="button" class="slm-text-button" data-leave-group>Leave</button>'+(c.member_role==='owner'?'<button type="button" class="slm-text-button" data-rename-group>Rename</button><button type="button" class="slm-text-button" data-add-member>Add</button>'+people.map(person=>'<button type="button" class="slm-text-button" data-remove-member="'+E(person.id)+'">Remove '+E(name(person))+'</button>').join(''):''):'';
    const requestBar=incomingRequest?'<div class="slm-editor" data-request-bar><p>This is a message request. Accept it to reply, or decline it.</p><div class="slm-row"><button type="button" class="slm-button" data-accept-request>Accept</button><button type="button" class="slm-button slm-secondary" data-decline-request>Decline</button></div></div>':(c.request_status==='pending'?'<p class="slm-muted" data-request-waiting>Waiting for them to accept this request.</p>':'');
    box.innerHTML='<div class="slm-thread-head"><div><h2>'+E(title)+'</h2><p class="slm-muted">'+(c.is_group?'Group conversation':'Direct conversation')+'</p></div><div class="slm-row">'+groupControls+(peer?'<a class="slm-text-button" href="/profile?u='+enc(peer.id)+'">View profile</a><button type="button" class="slm-text-button" data-mute-person="'+E(peer.id)+'">Mute</button><button type="button" class="slm-text-button" data-block-person="'+E(peer.id)+'">Block</button>':'')+'<button type="button" class="slm-text-button" data-close-thread>‹ Inbox</button></div></div>'+requestBar+
      '<div data-thread-status class="slm-status '+(t.error?'slm-error':'')+'" role="status" aria-live="polite">'+E(t.error)+'</div><div data-thread-tools></div>'+
      '<div class="slm-history" data-history tabindex="0" aria-label="Messages"><button type="button" class="slm-text-button slm-wide" data-older '+(!t.more?'hidden':'')+' '+(t.olderBusy?'disabled':'')+'>Load older messages</button><div data-message-list></div></div>'+
      '<div data-outbox></div><div data-message-editor></div><form data-compose-form class="slm-composer"><label for="slMessageCompose">Message</label><textarea id="slMessageCompose" data-compose rows="2" maxlength="5000" placeholder="Write a message…" '+(!t.loaded||!t.allowed?'disabled':'')+'>'+E(t.draft)+'</textarea><div class="slm-row slm-compose-bottom"><span class="slm-muted">Enter for a new line · Ctrl/⌘ + Enter to send</span><button type="submit" class="slm-button" data-send '+(!t.loaded||!t.allowed?'disabled':'')+'>Send</button></div><p class="slm-muted slm-draft-note">Unsent text stays in this tab only. Closing or signing out clears it.</p></form>';
    $('[data-close-thread]').onclick=()=>closeThread(false,true);
    $('[data-older]').onclick=()=>loadThread(t,true);
    if(peer){$('[data-block-person]').onclick=()=>blockPrompt(t,peer);$('[data-mute-person]').onclick=()=>mutePrompt(t,peer);}
    if($('[data-accept-request]')){$('[data-accept-request]').onclick=()=>respondRequest(t,'accept');$('[data-decline-request]').onclick=()=>respondRequest(t,'decline');}
    if($('[data-leave-group]'))$('[data-leave-group]').onclick=()=>leaveGroup(t);
    if($('[data-rename-group]'))$('[data-rename-group]').onclick=()=>renameGroup(t);
    if($('[data-add-member]'))$('[data-add-member]').onclick=()=>addMember(t);
    host.querySelectorAll('[data-remove-member]').forEach(button=>button.onclick=()=>removeMember(t,button.dataset.removeMember));
    $('[data-compose-form]').onsubmit=e=>{e.preventDefault();send(t);};
    $('[data-compose]').oninput=e=>{t.draft=e.target.value;};
    $('[data-compose]').onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();send(t);}};
    $('[data-history]').onscroll=()=>markRead(t);
    renderMessages(t,true);renderOutbox(t);renderEditor(t);
  }
  function renderMessages(t,scrollBottom) {
    if(active!==t.id)return;const el=$('[data-message-list]'),history=$('[data-history]');if(!el)return;
    const nearBottom=history.scrollHeight-history.scrollTop-history.clientHeight<90,oldHeight=history.scrollHeight,oldTop=history.scrollTop;
    const rows=sorted(t);
    el.innerHTML=!t.loaded?'<p class="slm-empty">'+(t.loading?'Loading messages…':'Messages not loaded.')+'</p>':rows.length?rows.map(m=>{
      const mine=m.sender_id===me.id,deleted=!!m.deleted_at;
      return '<article class="slm-message '+(mine?'is-mine':'')+' '+(deleted?'is-deleted':'')+'" data-message-id="'+E(m.id)+'"><div class="slm-bubble"><div class="slm-author">'+E(mine?'You':m.display_name||m.username||'Member')+'</div><p>'+(deleted?E('Message deleted'):richBody(m.body||''))+'</p>'+(deleted?'':shareCard(m.body||''))+'<div class="slm-message-meta"><time datetime="'+E(m.created_at)+'">'+E(time(m.created_at))+'</time>'+(m.edited_at&&!deleted?' · Edited':'')+(mine&&!deleted?' · Sent':'')+'</div></div>'+(!deleted?'<div class="slm-message-actions">'+(mine?'<button type="button" data-edit="'+E(m.id)+'">Edit</button><button type="button" data-delete="'+E(m.id)+'">Delete</button>':'<button type="button" data-report="'+E(m.id)+'">Report</button>')+'</div>':'')+'</article>';}).join(''):'<div class="slm-empty"><p>No messages yet. Say hello.</p></div>';
    const receiptText=(t.receipts||[]).map(r=>{
      const id=r.last_read_message_id||r.through_id,message=t.messages.get(id),person=(t.participants||[]).find(p=>p.id===(r.user_id||r.id));
      if(!message||!person||person.id===me.id)return '';
      return '<p class="slm-read-receipt">'+E(name(person))+' read through '+E(time(message.created_at))+'.</p>';
    }).join('');if(receiptText)el.insertAdjacentHTML('beforeend',receiptText);
    el.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{const m=t.messages.get(b.dataset.edit);t.edit={id:m.id,revision:m.revision,body:m.body,kind:'edit',busy:false};renderEditor(t);});
    el.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>{const m=t.messages.get(b.dataset.delete);t.edit={id:m.id,revision:m.revision,kind:'delete',busy:false};renderEditor(t);});
    el.querySelectorAll('[data-report]').forEach(b=>b.onclick=()=>{if(window.SLReportModal)window.SLReportModal.open('message',b.dataset.report,{label:'this message'});else{t.error='Reporting is unavailable. Please retry later.';setThreadStatus(t);}});
    if(scrollBottom===true||nearBottom&&scrollBottom!==false)history.scrollTop=history.scrollHeight;
    else if(scrollBottom===false)history.scrollTop=oldTop+(history.scrollHeight-oldHeight);
    else history.scrollTop=oldTop;
  }
  function setThreadStatus(t){if(active===t.id&&$('[data-thread-status]')){$('[data-thread-status]').textContent=t.error;$('[data-thread-status]').classList.toggle('slm-error',!!t.error);}}
  async function loadThread(t,older) {
    if(t.loading||t.olderBusy||older&&!t.cursor)return;const gen=epoch,version=t.accessVersion,membersVersion=t.membersVersion;
    if(older)t.olderBusy=true;else{t.loading=true;t.error='';}if(active===t.id){if(!older)renderThread(t);else $('[data-older]').disabled=true;}
    try{const data=await api('/conversations/'+enc(t.id)+'/messages?limit=40'+(older?'&cursor='+enc(t.cursor):''));if(!currentThread(t,gen,version)||membersVersion!==t.membersVersion)return;
      if(!Array.isArray(data.messages))throw new Error('The service returned an invalid message history.');
      merge(t,data.messages);t.conversation=data.conversation;t.participants=data.participants||[];t.cursor=data.next_cursor||null;t.more=data.has_more===true;t.receipts=data.read_receipts||[];t.loaded=true;t.allowed=data.can_send!==false;
      // Older pages cannot advance the change feed past unseen changes.
      if(!older){t.syncSeq=String(data.sync_seq||'0');t.failedReadId=null;}
      const incoming=t.conversation&&t.conversation.request_status==='pending'&&t.conversation.request_for===me.id;
      t.error=t.allowed||incoming?'':'This person is not currently accepting new messages from you.';
      if(active===t.id){if(!older)renderThread(t);else{renderMessages(t,false);$('[data-older]').hidden=!t.more;}}markRead(t);
    }catch(e){if(currentThread(t,gen,version)&&membersVersion===t.membersVersion){t.error=errorText(e);if(e.status===403||e.status===404)unavailable(t);setThreadStatus(t);if(active===t.id&&!older){renderThread(t);const tools=$('[data-thread-tools]');tools.innerHTML='<button type="button" class="slm-button slm-secondary" data-retry-thread>Retry loading</button>';tools.querySelector('button').onclick=()=>loadThread(t);}}}
    finally{if(currentThread(t,gen,version)){t.loading=false;t.olderBusy=false;if(active===t.id&&$('[data-older]'))$('[data-older]').disabled=false;}}
  }
  async function sync(t) {
    if(t.syncing||t.loading||!t.loaded||document.hidden)return;t.syncing=true;const gen=epoch,version=t.accessVersion;let participantsChanged=false;
    try{
      let hasMore=true,rounds=0;
      while(hasMore&&current(gen)&&active===t.id&&!document.hidden){
        const data=await api('/conversations/'+enc(t.id)+'/changes?after_seq='+enc(t.syncSeq)+'&limit=80');if(!currentThread(t,gen,version))return;
        if(!Array.isArray(data.messages))throw new Error('Message updates are unavailable.');
        merge(t,data.messages);t.syncSeq=String(data.next_seq||t.syncSeq);t.receipts=data.read_receipts||[];if(data.can_send!==undefined)t.allowed=data.can_send;
        if(Array.isArray(data.participants)){
          const members=new Set(data.participants.map(p=>p.id)),removed=(t.participants||[]).some(p=>!members.has(p.id));
          if(JSON.stringify(t.participants)!==JSON.stringify(data.participants)){++t.membersVersion;participantsChanged=true;}
          t.participants=data.participants;
          for(const [id,message] of t.messages)if(!members.has(message.sender_id))t.messages.delete(id);
          if(removed){
            // The old preview may belong to the departed author. Hide it until a
            // fresh inbox response, and discard any earlier inbox request.
            ++listVersion;listStamp=0;const inbox=conversations.get(t.id);
            if(inbox){inbox.participants=t.participants.filter(p=>p.id!==me.id);inbox.last_message=null;inbox.last_message_deleted=false;inbox.unread_count=null;renderList();}
          }
        }
        hasMore=data.has_more===true;if(++rounds>=10)break; // Continue next poll; never spin indefinitely on a broken cursor.
      }
      const incoming=t.conversation&&t.conversation.request_status==='pending'&&t.conversation.request_for===me.id;
      t.error=t.allowed||incoming?'':'This person is not currently accepting new messages from you.';if(active===t.id){if(participantsChanged)renderThread(t);else{renderMessages(t);renderOutbox(t);setThreadStatus(t);$('[data-compose]').disabled=!t.allowed;$('[data-send]').disabled=!t.allowed;}}if(participantsChanged)loadConversations(false,true);markRead(t);
    }catch(e){if(currentThread(t,gen,version)){t.error=errorText(e);if(e.status===403||e.status===404)unavailable(t);else setThreadStatus(t);}}
    finally{if(currentThread(t,gen,version))t.syncing=false;}
  }
  async function markRead(t) {
    if(document.hidden||active!==t.id||t.readBusy||!t.loaded)return;
    const h=$('[data-history]');if(!h||h.scrollHeight-h.scrollTop-h.clientHeight>90)return;
    const last=sorted(t).at(-1);if(!last||last.id===t.lastMarkedDisplayedId||last.id===t.failedReadId)return;
    t.readBusy=true;const gen=epoch,version=t.accessVersion;
    try{const r=await api('/conversations/'+enc(t.id)+'/read',{method:'POST',body:{through_id:last.id}});if(!currentThread(t,gen,version))return;if(r.ok!==true||!r.through_id)throw new Error('Read state was not confirmed.');t.readId=r.through_id;t.lastMarkedDisplayedId=last.id;loadConversations(false,true);}
    catch(e){if(currentThread(t,gen,version)){t.error='Read state could not be saved. '+errorText(e);
      if(e.status===404&&e.code==='CONVERSATION_UNAVAILABLE')unavailable(t);
      else{setThreadStatus(t);if(e.status===404){t.failedReadId=last.id;sync(t);}} // Revalidate once; legacy sync may not remove the missing target.
    }}
    finally{if(currentThread(t,gen,version))t.readBusy=false;}
  }
  function renderOutbox(t) {
    if(active!==t.id)return;const el=$('[data-outbox]');if(!el)return;
    el.innerHTML=t.outbox.map(o=>'<div class="slm-outbox" data-outbox-id="'+E(o.id)+'"><p>'+E(o.body)+'</p><span role="status">'+E(o.sending?'Saving to server…':o.error||'Not confirmed')+'</span>'+(!o.sending?'<button class="slm-button slm-secondary" type="button" data-retry-message="'+E(o.id)+'" '+(!t.loaded?'disabled':'')+'>Retry same message</button>':'')+'</div>').join('');
    el.querySelectorAll('[data-retry-message]').forEach(b=>b.onclick=()=>transmit(t,t.outbox.find(o=>o.id===b.dataset.retryMessage)));
  }
  async function send(t) {
    const input=$('[data-compose]');if(!input||active!==t.id||!t.loaded||!t.allowed)return;
    const body=input.value.trim();if(!body)return;if(body.length>5000){t.error='Messages must be 5,000 characters or fewer.';setThreadStatus(t);return;}
    try{const o={id:uuid(),body,sending:false,error:''};t.outbox.push(o);t.draft='';input.value='';await transmit(t,o);}catch(e){t.error=errorText(e);setThreadStatus(t);}
  }
  async function transmit(t,o) {
    if(!o||o.sending||!t.loaded)return;o.sending=true;o.error='';renderOutbox(t);const gen=epoch,version=t.accessVersion;
    try{const data=await api('/conversations/'+enc(t.id)+'/messages',{method:'POST',body:{body:o.body,client_id:o.id}});if(!currentThread(t,gen,version))return;
      if(!data.message||data.message.id!==o.id)throw new Error('The server did not confirm this message.');
      merge(t,[data.message]);t.error='';if(active===t.id){renderMessages(t,true);setThreadStatus(t);}loadConversations(false,true);markRead(t);
    }catch(e){if(currentThread(t,gen,version)){o.error=(e.status===408||!e.status?'Not confirmed — it may already be saved. Retry uses the same message ID. ':'Not sent. ')+errorText(e);if(e.status===404&&e.code==='CONVERSATION_UNAVAILABLE'){t.error=errorText(e);unavailable(t);}else if(e.status===403)t.allowed=false;}}
    finally{if(currentThread(t,gen,version)){o.sending=false;renderOutbox(t);}}
  }
  function renderEditor(t) {
    if(active!==t.id)return;const el=$('[data-message-editor]');if(!el)return;const edit=t.edit;
    if(!edit){el.innerHTML='';return;}
    el.innerHTML='<form class="slm-editor" data-edit-form><h3>'+(edit.kind==='delete'?'Delete your message?':'Edit your message')+'</h3>'+(edit.kind==='delete'?'<p>This replaces the message with a deleted-message marker for participants. Someone may already have read or copied it.</p>':'<label for="slEditMessage">Updated message</label><textarea id="slEditMessage" data-edit-body rows="3" required maxlength="5000">'+E(edit.body)+'</textarea>')+'<p role="status" class="slm-error">'+E(edit.error||'')+'</p><div class="slm-row"><button type="submit" class="slm-button" '+(edit.busy?'disabled':'')+'>'+(edit.busy?'Saving…':edit.kind==='delete'?'Delete for everyone':'Save edit')+'</button><button type="button" data-cancel-edit class="slm-button slm-secondary" '+(edit.busy?'disabled':'')+'>Cancel</button></div></form>';
    $('[data-cancel-edit]').onclick=()=>{t.edit=null;renderEditor(t);$('[data-compose]').focus();};
    if($('[data-edit-body]')){$('[data-edit-body]').oninput=e=>edit.body=e.target.value;if(!edit.busy)$('[data-edit-body]').focus();}
    $('[data-edit-form]').onsubmit=e=>{e.preventDefault();editMessage(t);};
  }
  async function editMessage(t) {
    const edit=t.edit;if(!edit||edit.busy||!t.loaded)return;edit.busy=true;edit.error='';const gen=epoch,version=t.accessVersion;
    const payload={revision:edit.revision};if(edit.kind==='edit'){payload.body=edit.body.trim();if(!payload.body){edit.busy=false;edit.error='Write a message or cancel.';renderEditor(t);return;}}
    renderEditor(t);
    try{const data=await api('/conversations/'+enc(t.id)+'/messages/'+enc(edit.id),{method:edit.kind==='delete'?'DELETE':'PATCH',body:payload});if(!currentThread(t,gen,version))return;if(!data.message||data.message.id!==edit.id)throw new Error('This change was not confirmed.');merge(t,[data.message]);t.edit=null;renderMessages(t);renderEditor(t);loadConversations(false,true);}
    catch(e){if(currentThread(t,gen,version)){edit.error=errorText(e);if(e.status===404&&e.code==='CONVERSATION_UNAVAILABLE'){t.error=errorText(e);unavailable(t);}else if(e.status===409){await sync(t);const fresh=t.messages.get(edit.id);if(fresh){edit.revision=fresh.revision;edit.error+=' Current server message: '+(fresh.deleted_at?'Deleted':fresh.body||'');}}}}
    finally{if(currentThread(t,gen,version)&&t.edit===edit){edit.busy=false;renderEditor(t);}}
  }
  async function respondRequest(t, action) {
    try {
      const result = await api('/conversations/' + enc(t.id) + '/request', { method: 'POST', body: { action } });
      if (result.request_status !== (action === 'accept' ? 'accepted' : 'declined')) throw new Error('The request was not confirmed.');
      if (action === 'decline') { conversations.delete(t.id); closeThread(false, true); await loadConversations(false, true); status('Request declined.'); return; }
      await loadThread(t); status('Request accepted. You can reply.');
    } catch (e) { t.error = errorText(e); setThreadStatus(t); }
  }
  async function leaveGroup(t) {
    try { await api('/conversations/' + enc(t.id) + '/leave', { method: 'POST', body: {} }); conversations.delete(t.id); threads.delete(t.id); closeThread(false, true); await loadConversations(false, true); status('You left the group.'); }
    catch (e) { t.error = errorText(e); setThreadStatus(t); }
  }
  async function renameGroup(t) {
    const title = window.prompt('Group name');
    if (title == null) return;
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 80) { t.error = 'Use a group name of 1 to 80 characters.'; setThreadStatus(t); return; }
    try { const data = await api('/conversations/' + enc(t.id), { method: 'PATCH', body: { title: trimmed } }); t.conversation = Object.assign({}, t.conversation, data.conversation); renderThread(t); }
    catch (e) { t.error = errorText(e); setThreadStatus(t); }
  }
  async function addMember(t) {
    try {
      const data = await api('/friends?limit=100');
      const present = new Set((t.participants || []).map(person => person.id));
      const friends = (data.friends || []).filter(friend => friend && !present.has(friend.id));
      if (!friends.length) { t.error = 'No more friends are available to add.'; setThreadStatus(t); return; }
      const tools = $('[data-thread-tools]');
      tools.innerHTML = '<form class="slm-editor" data-add-form><h3>Add a friend</h3><select data-add-user>' + friends.map(friend => '<option value="' + E(friend.id) + '">' + E(name(friend)) + '</option>').join('') + '</select><div class="slm-row"><button class="slm-button" type="submit">Add</button><button class="slm-button slm-secondary" type="button" data-cancel-add>Cancel</button></div><p role="status"></p></form>';
      $('[data-cancel-add]').onclick = () => { tools.innerHTML = ''; };
      $('[data-add-form]').onsubmit = async event => {
        event.preventDefault();
        try { await api('/conversations/' + enc(t.id) + '/members', { method: 'POST', body: { user_id: $('[data-add-user]').value } }); tools.innerHTML = ''; await loadThread(t); }
        catch (e) { tools.querySelector('[role=status]').textContent = errorText(e); }
      };
    } catch (e) { t.error = errorText(e); setThreadStatus(t); }
  }
  async function removeMember(t, userId) {
    try { await api('/conversations/' + enc(t.id) + '/members/' + enc(userId), { method: 'DELETE' }); await loadThread(t); }
    catch (e) { t.error = errorText(e); setThreadStatus(t); }
  }
  function mutePrompt(t,peer) {
    const tools=$('[data-thread-tools]');tools.innerHTML='<div class="slm-editor"><h3>Mute '+E(name(peer))+'?</h3><p>Their posts and notifications are hidden from you. This conversation stays available, and they are not told.</p><div class="slm-row"><button type="button" data-confirm-mute class="slm-button">Mute</button><button type="button" data-cancel-mute class="slm-button slm-secondary">Cancel</button></div><p role="status"></p></div>';
    $('[data-cancel-mute]').onclick=()=>{tools.innerHTML='';};
    $('[data-confirm-mute]').onclick=async function(){this.disabled=true;const gen=epoch;try{const result=await api('/users/'+enc(peer.id)+'/mute',{method:'POST'});if(!current(gen))return;if(result.success!==true||result.muted_id!==peer.id)throw new Error('Mute was not confirmed.');tools.innerHTML='';status('Muted. Their posts are hidden from your feed.');}catch(e){if(current(gen)){tools.querySelector('[role=status]').textContent=errorText(e);this.disabled=false;}}};
  }
  function blockPrompt(t,peer) {
    const tools=$('[data-thread-tools]');tools.innerHTML='<div class="slm-editor"><h3>Block '+E(name(peer))+'?</h3><p>This removes your friendship and prevents messages and profile access between you. You can manage blocked accounts in your profile.</p><div class="slm-row"><button type="button" data-confirm-block class="slm-button">Block account</button><button type="button" data-cancel-block class="slm-button slm-secondary">Cancel</button></div><p role="status"></p></div>';
    $('[data-cancel-block]').onclick=()=>{tools.innerHTML='';};
    $('[data-confirm-block]').onclick=async function(){this.disabled=true;const gen=epoch;try{await api('/users/'+enc(peer.id)+'/block',{method:'POST'});if(!current(gen))return;threads.delete(t.id);conversations.delete(t.id);closeThread();renderList();status('Account blocked.');}catch(e){if(current(gen)){tools.querySelector('[role=status]').textContent=errorText(e);this.disabled=false;}}};
  }
  function closeThread(fromHistory, restoreFocus) {
    const previous=active;
    preserveDraft();++selection;active=null;setView('inbox');
    if(!fromHistory)updateLocation(null,false);
    renderList();
    $('[data-thread]').innerHTML='<div class="slm-empty slm-empty--hero"><span class="slm-empty-ico" aria-hidden="true"><i class="fa-regular fa-comments"></i></span><h2>Your messages</h2><p>Pick a conversation, or start one with a friend.</p><div class="slm-row slm-center"><button type="button" class="slm-button" data-start-new>New message</button><a class="slm-button slm-secondary" href="/profile#friends">Find friends</a></div></div>';
    if(restoreFocus){const target=[...host.querySelectorAll('[data-open-conversation]')].find(b=>b.dataset.openConversation===previous)||$('[data-new-message]');target?.focus();}
  }
  async function boot() {
    if(!C())return;const next=C().token();if(started&&next===session)return;started=true;session=next;++epoch;const gen=epoch;
    clearInterval(pollTimer);clearTimeout(searchTimer);++searchSeq;active=null;me=null;threads.clear();conversations.clear();listBusy=false;startBusy=false;conversationOffset=0;moreConversations=false;
    if(!session){host.innerHTML='<div class="slm-empty slm-signin"><h1>Your conversations, together</h1><p>Sign in to message people and manage your privacy.</p><button type="button" class="slm-button sl-auth-trigger">Sign in</button><p><a href="/">Keep exploring Boston</a></p></div>';return;}
    renderShell();status('Loading your account…');
    try{const data=await api('/users/me');if(!current(gen))return;me=data.user||data;if(!me.id)throw new Error('Your account could not be loaded.');await loadConversations(false,true);if(!current(gen))return;status('');
      route();
      pollTimer=setInterval(()=>{if(C().token()!==session){boot();return;}if(document.hidden||!me)return;if(active)sync(thread(active));if(Date.now()-listStamp>15000)loadConversations(false,true);},5000);
    }catch(e){if(current(gen)){status(errorText(e),true);const retry=document.createElement('button');retry.type='button';retry.className='slm-button';retry.textContent='Retry account';retry.onclick=()=>{started=false;boot();};$('[data-inbox-status]').after(retry);}}
  }
  window.addEventListener('popstate',()=>{if(me)route();});
  window.addEventListener('online',()=>{if(me){if(active)sync(thread(active));loadConversations(false,true);}});
  document.addEventListener('visibilitychange',()=>{if(C()&&C().token()!==session)boot();else if(!document.hidden&&active)sync(thread(active));});
  ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(event=>{window.addEventListener(event,boot);document.addEventListener(event,boot);});
  window.addEventListener('storage',e=>{if(e.key==='sl_jwt_token')boot();});
  window.addEventListener('pagehide',()=>{clearInterval(pollTimer);clearTimeout(searchTimer);});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
