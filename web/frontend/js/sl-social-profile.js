/* SceneLink social profile: persisted profiles, explicit friendship consent and earned activity only. */
(function () {
  'use strict';
  const host = document.getElementById('slSocialProfile');
  if (!host) return;
  const C = () => window.SLConnected;
  const E = value => C().esc(value);
  const $ = id => document.getElementById(id);
  const providers = {instagram:'Instagram',facebook:'Facebook',tiktok:'TikTok',x:'X',youtube:'YouTube',linkedin:'LinkedIn',snapchat:'Snapchat'};
  const emptyPage = () => ({items:[],cursor:null,more:false,loading:false,loaded:false,serial:0,error:null,retryMore:false});
  const state = {epoch:0,session:null,user:null,own:false,public:null,busy:new Set(),achievementSerial:0,search:0,query:'',searchItems:[],searchMore:false,searchNext:0,friendSerial:0,friendItems:[],friendMore:false,friendNext:0,friendLoading:false,friendsLoaded:false,requests:{incoming:emptyPage(),outgoing:emptyPage()},blocked:emptyPage()};
  const formLocks=new WeakMap();
  function lockPendingControls(form) {
    const controls=form&&formLocks.get(form);if(!controls)return;
    [...form.elements].filter(el=>'disabled' in el).forEach(el=>{
      if(!controls.has(el))controls.set(el,el.disabled);
      el.disabled=true;
    });
  }
  const who = () => { const p = new URLSearchParams(location.search); return p.get('u') || p.get('user') || p.get('username'); };
  const valid = (epoch, session) => epoch === state.epoch && session === C().token();
  const name = u => u.display_name || u.username || 'SceneLink member';
  function status(id, text, kind) { const el = $(id); if (el) { el.textContent = text; el.dataset.kind = kind || ''; } }
  function errorText(e) { return e.status === 401 ? 'Your session changed or expired. Sign in again to continue.' : e.code === 'STALE_PROFILE' ? 'This profile changed in another session. Reload the saved profile before applying your draft again.' : e.message || 'This service is unavailable. Please retry.'; }
  function avatar(u, small) {
    const url = C().safeUrl(u.avatar_url, true), cl = 'slsp-avatar' + (small ? ' slsp-person-avatar' : ''), initial = name(u).trim().slice(0,1).toUpperCase();
    return url ? '<img class="' + cl + '" src="' + E(url) + '" data-initial="' + E(initial) + '" alt="" referrerpolicy="no-referrer">' : '<span class="' + cl + '" aria-hidden="true">' + E(initial) + '</span>';
  }
  function photoPreview(user) { return avatar(user,true) + '<p class="slsp-muted slsp-small">' + (user.avatar_url ? 'Your current saved photo.' : 'No photo saved. Your initial appears instead.') + '</p>'; }
  function action(kind, label, id, fid, extra) { return '<button type="button" data-action="' + E(kind) + '"' + (id ? ' data-id="' + E(id) + '"' : '') + (fid ? ' data-fid="' + E(fid) + '"' : '') + (id && state.busy.has('person:' + id) ? ' disabled data-person-busy="true"' : '') + (extra || '') + '>' + E(label) + '</button>'; }
  function profileLink(u) { return '/profile?u=' + encodeURIComponent(u.id || u.username); }
  function relationshipActions(u, rel, message) {
    let out = '';
    if (rel && rel.status === 'accepted') out += action('remove','Remove friend',u.id, null, ' class="slsp-danger"');
    else if (rel && rel.status === 'pending' && rel.direction === 'incoming') out += action('accept','Accept request',u.id,rel.id) + action('decline','Decline',u.id,rel.id);
    else if (rel && rel.status === 'pending') out += '<span class="slsp-muted slsp-small">Request pending</span>' + action('remove','Cancel request',u.id);
    else out += action('request','Add friend',u.id);
    if (message) out += '<a class="slsp-button" href="/messages?to=' + encodeURIComponent(u.id) + '">Message</a>';
    return out;
  }
  function renderLinks(user) {
    const links = Array.isArray(user.social_links) ? user.social_links.filter(l => providers[l.provider] && C().safeUrl(l.url)) : [];
    return '<section class="slsp-card"><h2>Social links</h2><p class="slsp-muted slsp-small">External profile links added by this member. Not connected accounts or verified ownership.</p>' + (links.length ? '<div class="slsp-pills">' + links.map(l => '<a class="slsp-pill" href="' + E(C().safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer">' + E(providers[l.provider]) + ' ↗</a>').join('') + '</div>' : '<p class="slsp-empty">No social links shared.</p>') + '</section>';
  }
  function renderHero() {
    const u = state.user, p = state.public || {}, own = state.own;
    return '<section class="slsp-card slsp-hero">' + avatar(u) + '<div class="slsp-grow"><div class="slsp-hero-identity"><p class="slsp-kicker">' + (own ? 'Your SceneLink' : 'SceneLink member') + '</p><h1>' + E(name(u)) + '</h1><p class="slsp-muted">' + E(u.username ? '@' + u.username : 'Username not set') + '</p></div><div class="slsp-hero-details">' + ((own || p.can_view === true) && u.bio ? '<p class="slsp-bio">' + E(u.bio) + '</p>' : '') + ((own || p.can_view === true) && (u.neighborhood || u.city) ? '<p class="slsp-muted slsp-small">' + E([u.neighborhood,u.city].filter(Boolean).join(' · ')) + '</p>' : '') + '<div class="slsp-row">' + (own ? action('edit','Edit profile',null,null,' class="slsp-primary"') + '<a class="slsp-button" href="/messages">Open inbox</a>' : C().token() ? relationshipActions(u,p.friendship_status,p.can_message === true) + action('block','Block',u.id) + action('report','Report',u.id) : '<button type="button" class="sl-auth-trigger slsp-primary">Sign in to connect</button>') + '</div>' + (!own && C().token() && p.can_message !== true ? '<p class="slsp-muted slsp-small slsp-actions">Messaging is unavailable under the current privacy settings.</p>' : '') + '</div></div></section>';
  }
  function editForm() {
    const u = state.user, links = Object.fromEntries((u.social_links || []).map(l => [l.provider,l.url]));
    return '<section class="slsp-card" id="slspEdit" aria-labelledby="slspEditTitle" hidden><div class="slsp-row slsp-end"><h2 id="slspEditTitle">Edit your profile</h2>' + action('cancel-edit','Cancel') + '</div><form id="slspEditForm" data-revision="' + E(u.profile_revision) + '"><div class="slsp-form-grid"><label>Display name<input name="display_name" maxlength="80" required value="' + E(u.display_name || '') + '"></label><label>Username<input name="username" minlength="3" maxlength="24" pattern="[a-z0-9_]{3,24}" required autocapitalize="none" value="' + E(u.username || '') + '"><small>3–24 lowercase letters, numbers or underscores.</small></label><label class="slsp-full">Bio<textarea name="bio" maxlength="500" rows="3">' + E(u.bio || '') + '</textarea></label><label>Neighborhood<input name="neighborhood" maxlength="80" value="' + E(u.neighborhood || '') + '"></label><label>City<input name="city" maxlength="80" value="' + E(u.city || '') + '"></label><div class="slsp-full"><h3>Profile photo</h3><div id="slspAvatarPreview" class="slsp-row">' + photoPreview(u) + '</div><div id="slspAvatarCapability" aria-live="polite"><p class="slsp-muted slsp-small">Checking upload availability…</p></div><label id="slspRemoveAvatar"' + (u.avatar_url ? '' : ' hidden') + '><input type="checkbox" name="remove_avatar">Remove my current photo when saving</label></div></div><h3>Link your social profiles</h3><p class="slsp-notice">These are external profile links, not OAuth connections or verified accounts. Never enter passwords. Clear a URL to remove a link.</p><div class="slsp-form-grid">' + Object.entries(providers).map(([key,label]) => '<label>' + E(label) + ' URL<input name="social_' + key + '" type="url" maxlength="400" placeholder="https://…" value="' + E(links[key] || '') + '"></label>').join('') + '</div><p id="slspEditStatus" class="slsp-status" role="status"></p><div class="slsp-row"><button class="slsp-primary" type="submit">Save changes</button>' + action('reload-edit','Reload saved profile') + '</div></form></section>';
  }
  function setting(name, title, description, checked) { return '<label class="slsp-checkbox"><input type="checkbox" name="' + name + '"' + (checked ? ' checked' : '') + '>' + title + '<span>' + description + '</span></label>'; }
  function settingsPanel() {
    const u = state.user;
    return '<section class="slsp-card"><h2>Privacy & messaging</h2><p class="slsp-muted">You control how other members find and contact you.</p><form id="slspSettingsForm" data-revision="' + E(u.profile_revision) + '">' + setting('is_private','Private profile','Only accepted friends can see your shared profile details and activity.',u.is_private === true) + setting('discoverable','Appear in people search','Private profiles require an exact @username search by non-friends. Turning search off hides you from non-friends.',u.discoverable !== false) + '<label>Who can message you?<select name="allow_messages"><option value="friends"' + (u.allow_messages === 'friends' ? ' selected' : '') + '>Accepted friends</option><option value="everyone"' + (u.allow_messages === 'everyone' ? ' selected' : '') + '>Everyone</option><option value="none"' + (u.allow_messages === 'none' ? ' selected' : '') + '>No one</option></select><small>The server checks these permissions for new and existing conversations.</small></label>' + setting('show_achievements','Share earned achievements','Show earned badges to people who can view your profile. Private activity counters are never shared.',u.show_achievements === true) + setting('share_read_receipts','Share read receipts','Let conversation partners see messages you have actually opened. This does not share presence or typing status.',u.share_read_receipts === true) + '<p id="slspSettingsStatus" class="slsp-status" role="status"></p><div class="slsp-row"><button type="submit" class="slsp-primary">Save privacy settings</button>' + action('reload-settings','Reload saved settings') + '</div></form></section><section class="slsp-card"><h2>Blocked people</h2><p class="slsp-muted slsp-small">Unblocking does not restore an old friendship.</p><div id="slspBlocked"><p class="slsp-status">Not loaded yet.</p></div>' + action('blocked','Refresh blocked list') + '</section>';
  }
  function profileRendered(identityConfirmed) {
    const u=state.user,detail=identityConfirmed&&state.own?{identity:{id:u.id,username:u.username,display_name:u.display_name,avatar_url:u.avatar_url}}:null;
    host.dispatchEvent(new CustomEvent('sl:profile-rendered',{bubbles:true,detail}));
  }
  function inviteCard(user) {
    // A stable profile link, not a token or a communication. Creating and
    // copying it never creates a friendship, uploads contacts or sends mail.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id || '')) return '';
    const url = new URL(profileLink(user), window.location.origin);
    return '<section class="slsp-card" aria-labelledby="slspInviteTitle"><h2 id="slspInviteTitle">Invite a friend</h2><p class="slsp-muted">Share your profile link with someone you know. They can sign in or create an account and send a friend request. You decide whether to accept it. Your profile privacy settings still apply.</p><div class="slsp-search"><label>Profile link<input id="slspInviteLink" type="url" readonly value="' + E(url.href) + '"></label>' + action('copy-invite','Copy invite link') + '</div><p class="slsp-status" id="slspInviteStatus" role="status"></p></section>';
  }
  async function copyInvite(button) {
    const field = $('slspInviteLink'), session = C().token(), epoch = state.epoch;
    if (!state.own || !session || !field || button.disabled) return;
    button.disabled = true;
    try {
      if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(field.value);
      if (valid(epoch, session) && field.isConnected) status('slspInviteStatus','Invite link copied. Nothing was sent.','success');
    } catch (_) {
      if (valid(epoch, session) && field.isConnected) {
        field.focus(); field.select();
        status('slspInviteStatus','Copy the selected link and share it yourself.');
      }
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }
  const ROOM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ROOM_STATES = {planning:'Planning',confirmed:'Venue selected · not booked',cancelled:'Cancelled'};
  const planDate = raw => typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw) ? raw.slice(0,10) : '';
  const planName = p => typeof p?.name === 'string' && p.name.trim() ? p.name : 'Untitled plan';

  function planCard() {
    return '<section class="slsp-card" aria-labelledby="slspPlansTitle"><h2 id="slspPlansTitle">Your plans & saved places</h2>' +
      '<p class="slsp-muted">Open a saved itinerary or get back to a private group plan. Only you see this section on your profile.</p>' +
      '<div class="slsp-row">' + action('plans','Show saved plans',null,null,' id="slspShowPlans" aria-controls="slspSavedPlans" aria-expanded="false"') +
      '<a class="slsp-button" href="/my-lists#want-to-try">Favorites</a><a class="slsp-button" href="/my-lists">Saved lists</a>' +
      '<a class="slsp-button" href="/events#my-rsvps">My RSVPs</a><a class="slsp-button" href="/plan-with-friends">Plan with friends</a>' +
      '<a class="slsp-button" href="/social-feed">Social feed</a></div><p id="slspPlansStatus" class="slsp-status" role="status"></p>' +
      '<div id="slspSavedPlans" hidden></div></section>';
  }
  function planRows(rooms) {
    const rows = rooms.filter(r => r && typeof r.id === 'string' && ROOM_ID.test(r.id) &&
      Object.prototype.hasOwnProperty.call(ROOM_STATES,r.state)).slice(0,5);
    if (!rows.length) return rooms.length ? '<p>Group plan details could not be displayed.</p>' : '<p>No group plans yet.</p>';
    return '<ul>' + rows.map(r => '<li><a href="/plan-with-friends?room_id=' + encodeURIComponent(r.id.toLowerCase()) + '">' +
      E(planName(r)) + '</a><br><small class="slsp-muted">' + E([planDate(r.event_date),
        r.access_restricted === true ? 'Access restricted' : ROOM_STATES[r.state]].filter(Boolean).join(' · ')) + '</small></li>').join('') + '</ul>';
  }
  function itineraryRows(plans) {
    const order = p => Date.parse(p.updated_at || p.created_at || '') || 0;
    const recent = plans.filter(p => p && typeof p === 'object').sort((a,b) => order(b)-order(a)).slice(0,5);
    if (!recent.length) return plans.length ? '<p>Itinerary details could not be displayed.</p>' : '<p>No saved itineraries yet.</p>';
    const stops = (values,tag) => Array.isArray(values) && values.length
      ? '<' + tag + '>' + values.map(v => '<li>' + E(v?.venue_name || v?.name || 'Unnamed venue') +
        (v?.venue_available === false ? ' · Currently unavailable' : '') + '</li>').join('') + '</' + tag + '>' : '';
    return recent.map(p => {
      const ordered = stops(p.stops,'ol'), legacy = stops(p.legacy_venues,'ul'), date = planDate(p.date);
      return '<details class="slsp-notice"><summary>' + E(planName(p)) + '</summary>' + (date ? '<p>' + E(date) + '</p>' : '') +
        (ordered ? '<h4>Stops</h4>' + ordered : '') + (legacy ? '<h4>Other saved venues</h4>' + legacy : '') +
        (!ordered && !legacy ? '<p>' + (Array.isArray(p.stops) ? 'No stops saved yet.' : 'Stop details unavailable.') + '</p>' : '') +
        '<p class="slsp-muted slsp-small">A saved itinerary is not a reservation.</p></details>';
    }).join('');
  }
  async function loadPrivatePlans(btn) {
    const target = $('slspSavedPlans'), session = C().token(), epoch = state.epoch;
    if (!state.own || !session || !target || btn.disabled) return;
    btn.disabled = true;
    status('slspPlansStatus','Loading your saved plans…');
    try {
      const [rooms, itineraries] = await Promise.allSettled([
        C().request('/rooms?limit=5&offset=0'), C().request('/plans')
      ]);
      if (!valid(epoch,session) || !target.isConnected) return;
      const roomsOK = rooms.status === 'fulfilled' && Array.isArray(rooms.value?.rooms);
      const itinerariesOK = itineraries.status === 'fulfilled' && Array.isArray(itineraries.value?.plans);
      target.innerHTML = '<h3>Recent group plans</h3>' + (roomsOK ? planRows(rooms.value.rooms) :
        '<p>Group plans could not be loaded.</p>') + '<h3>Recent saved itineraries</h3>' +
        (itinerariesOK ? itineraryRows(itineraries.value.plans) : '<p>Saved itineraries could not be loaded.</p>') +
        '<p><a href="/plan-with-friends">See all plans and itineraries</a></p>';
      target.hidden = false;btn.setAttribute('aria-expanded','true');
      status('slspPlansStatus',roomsOK && itinerariesOK ? 'Saved plans loaded.' :
        'Some saved plans could not be loaded. Refresh to try again.',roomsOK && itinerariesOK ? 'success' : 'error');
      btn.textContent = 'Refresh saved plans';
    } finally {if (btn.isConnected) btn.disabled = false;}
  }
  function render(identityConfirmed) {
    state.search++;state.friendSerial++;state.query='';state.searchItems=[];state.searchMore=false;state.searchNext=0;state.friendItems=[];state.friendMore=false;state.friendNext=0;state.friendLoading=false;state.friendsLoaded=false;state.requests={incoming:emptyPage(),outgoing:emptyPage()};state.blocked=emptyPage();
    const u = state.user, own = state.own, p = state.public || {};
    host.innerHTML = renderHero() + '<p id="slspActionStatus" class="slsp-status" role="status"></p>' + (own ? editForm() + '<div class="slsp-tabs" role="tablist" aria-label="Your profile sections"><button type="button" id="slspTabProfile" role="tab" data-tab="profile" aria-controls="slspPanelProfile">Overview</button><button type="button" id="slspTabFriends" role="tab" data-tab="friends" aria-controls="slspPanelFriends">Friends & search</button><button type="button" id="slspTabSettings" role="tab" data-tab="settings" aria-controls="slspPanelSettings">Privacy & settings</button></div><section id="slspPanelProfile" role="tabpanel" aria-labelledby="slspTabProfile"><div class="slsp-grid"><section class="slsp-card"><div class="slsp-row slsp-end"><h2>Earned on SceneLink</h2>' + action('achievements','Refresh') + '</div><p class="slsp-muted slsp-small">From your saved venues, accepted friendships, shared posts and collaborative plans. Current milestones can change if activity is removed. Not proof of a real-world visit.</p><div id="slspAchievements"><p class="slsp-status">Loading recorded activity…</p></div></section><div>' + renderLinks(u) + '' + planCard() + '</div></div></section><section id="slspPanelFriends" role="tabpanel" aria-labelledby="slspTabFriends" hidden><section class="slsp-card"><h2>Find your people</h2><p class="slsp-muted">Search SceneLink usernames or names. Requests only become friendships when accepted.</p><form id="slspSearchForm" class="slsp-search"><label>Find a member<input id="slspSearchInput" name="q" type="search" minlength="2" maxlength="80" placeholder="Name or @username" autocomplete="off" required></label><button type="submit" class="slsp-primary">Search</button></form><div id="slspSearchResults" aria-live="polite"><p class="slsp-muted slsp-small">Use an exact @username to look for a private profile. Search visibility settings apply.</p></div></section>' + inviteCard(u) + '<div class="slsp-grid"><section class="slsp-card"><div class="slsp-row slsp-end"><h2>Friend requests</h2>' + action('friends','Refresh') + '</div><div id="slspRequests"><p class="slsp-status">Loading requests…</p></div></section><section class="slsp-card"><h2>Your friends</h2><div id="slspFriends"><p class="slsp-status">Loading friends…</p></div></section></div></section><section id="slspPanelSettings" role="tabpanel" aria-labelledby="slspTabSettings" hidden>' + settingsPanel() + '</section>' : p.can_view !== true ? '<section class="slsp-card"><h2>This profile is private</h2><p class="slsp-muted">Connect as friends to see the details this member shares.</p></section>' : '<div class="slsp-grid">' + renderLinks(u) + '<section class="slsp-card"><h2>Earned achievements</h2><div id="slspPublicAchievements"></div></section></div>') + (!own ? '<section class="slsp-card" id="slspReport" hidden><h2>Report this member</h2><p class="slsp-muted slsp-small">A report sends information to SceneLink moderation. It does not automatically block a member or guarantee a moderation outcome.</p><form id="slspReportForm"><label>Reason<select name="reason"><option value="spam">Spam</option><option value="harassment">Harassment</option><option value="hate_speech">Hate speech</option><option value="impersonation">Impersonation</option><option value="violence">Violence</option><option value="sexual_content">Sexual content</option><option value="self_harm">Self-harm concern</option><option value="other">Other</option></select></label><label>Additional details<textarea name="details" maxlength="1000" rows="3"></textarea></label><p id="slspReportStatus" class="slsp-status" role="status"></p><div class="slsp-row"><button type="submit">Submit report</button>' + action('cancel-report','Cancel') + '</div></form></section>' : '');
    if (own) { selectTab(location.hash.slice(1),false); loadAchievements(); }
    else if ($('slspPublicAchievements')) renderAchievements(p.achievements,$('slspPublicAchievements'),false);
    // Notify controls that mount inside the freshly replaced profile panels.
    profileRendered(identityConfirmed);
  }
  function renderAchievements(data, target, own) {
    if (!data || data.source !== 'persisted_scenelink_activity') { target.innerHTML = '<p class="slsp-muted">' + (own ? 'Recorded achievements are unavailable.' : 'No achievements are shared with you.') + '</p>'; return; }
    const badges = (Array.isArray(data.badges) ? data.badges : []).filter(b => own || b.earned === true);
    let counts = '';
    if (own && data.source === 'persisted_scenelink_activity' && data.counts) counts = '<div class="slsp-count-grid">' + [['saved_venues','Saved venues'],['friends','Accepted friends'],['shared_posts','Shared posts'],['collaborative_plans','Collaborative plans']].map(([key,label]) => '<div class="slsp-count"><strong>' + E(data.counts[key] != null && data.counts[key] !== '' && Number.isFinite(Number(data.counts[key])) ? Math.max(0,Number(data.counts[key])) : '—') + '</strong>' + label + '</div>').join('') + '</div>';
    target.innerHTML = counts + (badges.length ? '<div class="slsp-badge-grid">' + badges.map(b => { const threshold = Math.max(1,Number(b.threshold)||1), progress = Math.max(0,Number(b.progress)||0); return '<article class="slsp-badge" data-earned="' + (b.earned === true) + '"><span class="slsp-earned">' + (b.earned === true ? 'Earned' : 'In progress') + '</span><h3>' + E(b.title) + '</h3><p>' + E(b.description) + '</p>' + (own ? '<progress value="' + Math.min(threshold,progress) + '" max="' + threshold + '" aria-label="' + E(b.title) + '"></progress><p>' + E(progress) + ' / ' + E(threshold) + '</p>' : '') + '</article>'; }).join('') + '</div>' : '<p class="slsp-empty">No earned achievements yet.</p>');
  }
  async function loadAchievements() {
    const epoch = state.epoch, session = C().token(), target = $('slspAchievements'), serial=++state.achievementSerial; if (!target) return;
    try { const d = await C().request('/users/me/achievements'); if (valid(epoch,session) && serial===state.achievementSerial && target.isConnected) renderAchievements(d,target,true); }
    catch (e) { if (valid(epoch,session) && serial===state.achievementSerial && target.isConnected) target.innerHTML = '<p class="slsp-status" data-kind="error">' + E(errorText(e)) + '</p>' + action('achievements','Retry achievements'); }
  }
  function highlightWorkspace(tab) {
    document.querySelectorAll('.sl-community-nav [data-sl-workspace]').forEach(link => {
      if (link.dataset.slWorkspace === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }
  if (who()) highlightWorkspace(null);
  function selectTab(tab, history) {
    if (!state.own) return;
    if(tab==='privacy')tab='settings';
    tab = ['profile','friends','settings'].includes(tab) ? tab : 'profile';
    highlightWorkspace(tab === 'friends' ? 'friends' : 'profile');
    host.querySelectorAll('[data-tab]').forEach(b => { const active = b.dataset.tab === tab; b.setAttribute('aria-selected',String(active)); b.tabIndex = active ? 0 : -1; });
    ['profile','friends','settings'].forEach(t => { const el = $('slspPanel' + t[0].toUpperCase() + t.slice(1)); if (el) el.hidden = t !== tab; });
    if (history) window.history.pushState(null,'',location.pathname + location.search + '#' + tab);
    if (tab === 'friends' && !state.friendsLoaded) loadFriends();
    if (tab === 'settings') loadBlocked();
  }
  function person(u, actions, linked = true) { return '<li class="slsp-person" data-person="' + E(u.id) + '">' + avatar(u,true) + '<div class="slsp-grow">' + (linked ? '<a href="' + E(profileLink(u)) + '"><strong>' + E(name(u)) + '</strong></a>' : '<strong>' + E(name(u)) + '</strong>') + '<p class="slsp-muted slsp-small">' + E(u.username ? '@' + u.username : '') + '</p></div><div class="slsp-row">' + actions + '</div></li>'; }
  function pageFocus(target) {
    const active=document.activeElement,kind=active?.dataset?.action;
    if(!target?.contains(active)||!['friends','friends-more','requests-refresh','requests-more','blocked','blocked-more','search','search-more'].includes(kind))return null;
    return {target,kind,direction:active.dataset.direction,ids:new Set([...target.querySelectorAll('[data-person]')].map(row=>row.dataset.person))};
  }
  function parkPageFocus(focus) {if(focus){focus.target.tabIndex=-1;focus.target.focus({preventScroll:true});}}
  function restorePageFocus(focus,failed) {
    if(!focus||document.activeElement!==focus.target||focus.target.closest('[hidden]'))return;
    const {target,ids,kind,direction}=focus;
    const row=failed?null:[...target.querySelectorAll('[data-person]')].find(node=>!ids.has(node.dataset.person));
    const retry=[...target.querySelectorAll('button[data-action]')].find(button=>!button.disabled&&button.dataset.action===kind&&button.dataset.direction===direction);
    const next=row?.querySelector('a,button:not(:disabled)')||retry;
    if(next)next.focus({preventScroll:true});
  }
  function memberRows(data, key, identifiers) {
    const rows=data&&data[key], fields=identifiers||['id'];
    if(!Array.isArray(rows)||rows.some(row=>!row||fields.some(field=>typeof row[field]!=='string'||!row[field].trim())))
      throw new Error('Member data could not be verified. Please retry.');
    return rows;
  }
  function renderFriendList(error, more) {
    const target=$('slspFriends');if(!target)return;
    target.setAttribute('aria-busy',String(state.friendLoading));
    target.innerHTML=(state.friendLoading?'<p class="slsp-status" role="status">'+(state.friendItems.length?'Refreshing your friends…':'Loading your friends…')+'</p>':'')+(state.friendItems.length?'<p class="slsp-page-count">'+E(state.friendItems.length)+(state.friendItems.length===1?' friend':' friends')+' loaded</p><ul class="slsp-list">'+state.friendItems.map(u=>person(u,relationshipActions(u,{status:'accepted'},u.can_message===true))).join('')+'</ul>':state.friendLoading?'':'<p class="slsp-empty">'+(error?'Friends could not be loaded.':'No accepted friends yet. Search above to send a request.')+'</p>')+(error?'<p class="slsp-status" data-kind="error">'+E(errorText(error))+'</p>'+action(more?'friends-more':'friends','Retry friends'):state.friendMore?action('friends-more','Load more friends',null,null,state.friendLoading?' disabled':''):'');
  }
  async function loadFriends(more) {
    if(!state.own||more&&state.friendLoading)return;const epoch=state.epoch,session=C().token(),serial=++state.friendSerial,offset=more?state.friendNext:0,focus=pageFocus($('slspFriends'));
    state.friendLoading=true;renderFriendList();parkPageFocus(focus);
    const requests=more?Promise.resolve():Promise.all([loadRequests('incoming'),loadRequests('outgoing')]);
    let failure=null;
    try {
      const d=await C().request('/friends?limit=50&offset='+offset),rows=memberRows(d,'friends');
      if(!valid(epoch,session)||serial!==state.friendSerial)return;
      const next=d.next_offset===undefined?offset+rows.length:d.next_offset;
      if(!Number.isSafeInteger(next)||next<offset||d.has_more===true&&next<=offset)throw new Error('The next friends page could not be verified. Refresh your friends.');
      state.friendItems=[...new Map([...(more?state.friendItems:[]),...rows].map(u=>[u.id,u])).values()];state.friendMore=d.has_more===true;state.friendNext=next;state.friendsLoaded=true;
    } catch(e) { if(valid(epoch,session)&&serial===state.friendSerial){failure=e;state.friendsLoaded=false;} }
    finally {if(valid(epoch,session)&&serial===state.friendSerial){state.friendLoading=false;renderFriendList(failure,more);restorePageFocus(focus,!!failure);}await requests;}
  }
  function cursorPage(data, previous, rows) {
    if(typeof data.has_more!=='boolean'||data.has_more&&(!rows.length||typeof data.next_cursor!=='string'||!data.next_cursor||data.next_cursor.length>1000||data.next_cursor===previous))throw new Error('This page could not be verified. Refresh and try again.');
    return data.has_more?data.next_cursor:null;
  }
  function renderRequests(direction) {
    const root=$('slspRequests');if(!root)return;
    if(!$('slspIncomingRequests'))root.innerHTML=['incoming','outgoing'].map(d=>'<section class="slsp-request-section" aria-labelledby="slsp'+(d==='incoming'?'Incoming':'Outgoing')+'Title"><h3 id="slsp'+(d==='incoming'?'Incoming':'Outgoing')+'Title">'+(d==='incoming'?'Incoming':'Sent')+'</h3><div id="slsp'+(d==='incoming'?'Incoming':'Outgoing')+'Requests"></div></section>').join('');
    const page=state.requests[direction],target=$('slsp'+(direction==='incoming'?'Incoming':'Outgoing')+'Requests');
    target.setAttribute('aria-busy',String(page.loading));
    target.innerHTML=(page.loading?'<p class="slsp-status" role="status">Loading '+(direction==='incoming'?'incoming':'sent')+' requests…</p>':'')+(page.items.length?'<p class="slsp-page-count">'+E(page.items.length)+' loaded'+(page.more?' · More available':'')+'</p><ul class="slsp-list">'+page.items.map(raw=>{const u={...raw,id:raw.other_user_id};return person(u,relationshipActions(u,{id:raw.friendship_id,status:'pending',direction},false));}).join('')+'</ul>':page.loaded&&!page.error?'<p class="slsp-muted slsp-small">No '+direction+' requests.</p>':'')+(page.error?'<p class="slsp-status" data-kind="error">'+E(errorText(page.error))+'</p>'+action(page.retryMore?'requests-more':'requests-refresh','Retry requests',null,null,' data-direction="'+direction+'"'):page.more?action('requests-more','Load more '+(direction==='incoming'?'incoming':'sent')+' requests',null,null,' data-direction="'+direction+'"'+(page.loading?' disabled':'')):'');
  }
  async function loadRequests(direction,more) {
    if(!state.own||!['incoming','outgoing'].includes(direction))return;
    const page=state.requests[direction];if(more&&(!page.more||page.loading))return;
    const epoch=state.epoch,session=C().token(),serial=++page.serial,cursor=more?page.cursor:null,focus=pageFocus($('slsp'+(direction==='incoming'?'Incoming':'Outgoing')+'Requests'));
    page.loading=true;page.error=null;page.retryMore=!!more;renderRequests(direction);parkPageFocus(focus);
    try {
      const d=await C().request('/friends/pending?direction='+direction+'&limit=50'+(cursor?'&cursor='+encodeURIComponent(cursor):'')),rows=memberRows(d,direction,['other_user_id','friendship_id']);
      if(!valid(epoch,session)||state.requests[direction]!==page||serial!==page.serial)return;
      if(d.direction!==direction)throw new Error('The request direction could not be verified. Refresh and try again.');
      const next=cursorPage(d,cursor,rows);
      page.items=[...new Map([...(more?page.items:[]),...rows].map(u=>[u.friendship_id,u])).values()];page.cursor=next;page.more=d.has_more;page.loaded=true;
    } catch(e) {if(valid(epoch,session)&&state.requests[direction]===page&&serial===page.serial)page.error=e;}
    finally {if(valid(epoch,session)&&state.requests[direction]===page&&serial===page.serial){page.loading=false;renderRequests(direction);restorePageFocus(focus,!!page.error);}}
  }
  function renderSearch(error, more) {
    const target=$('slspSearchResults');if(!target)return;
    target.innerHTML=(state.searchItems.length?'<ul class="slsp-list">'+state.searchItems.map(u=>person(u,relationshipActions(u,u.friendship_status,u.can_message===true))).join('')+'</ul>':error?'':'<p class="slsp-empty">No visible matches. Try an exact @username; some members have chosen not to appear in search.</p>')+(error?'<p class="slsp-status" data-kind="error">'+E(errorText(error))+'</p>'+action(more?'search-more':'search','Retry search'):state.searchMore?action('search-more','Load more people'):'');
  }
  async function search(more) {
    const input=$('slspSearchInput'),target=$('slspSearchResults');if(!input||!target)return;
    const q=input.value.trim(),serial=++state.search,epoch=state.epoch,session=C().token();
    if(q.length<2){target.innerHTML='<p class="slsp-muted">Enter at least two characters.</p>';return;}
    if(!more||state.query!==q){state.searchItems=[];state.searchMore=false;state.searchNext=0;more=false;}
    state.query=q;const offset=more?state.searchNext:0,focus=pageFocus(target);
    if(!more)target.innerHTML='<p class="slsp-status">Searching members…</p>';
    else {const button=target.querySelector('[data-action=search-more]');if(button)button.disabled=true;}
    parkPageFocus(focus);
    try{const d=await C().request('/users/search?q='+encodeURIComponent(q)+'&limit=20&offset='+offset);if(!valid(epoch,session)||serial!==state.search||input.value.trim()!==q)return;
      const rows=memberRows(d,'results'),next=d.next_offset===undefined?offset+rows.length:d.next_offset;
      if(!Number.isSafeInteger(next)||next<offset||d.has_more===true&&next<=offset)throw new Error('The next search page could not be verified. Search again.');
      state.searchItems=[...new Map([...state.searchItems,...rows].map(u=>[u.id,u])).values()];state.searchMore=d.has_more===true;state.searchNext=next;renderSearch();restorePageFocus(focus,false);
    }catch(e){if(valid(epoch,session)&&serial===state.search){renderSearch(e,more);restorePageFocus(focus,true);}}
  }
  function renderBlocked() {
    const target=$('slspBlocked'),page=state.blocked;if(!target)return;
    target.setAttribute('aria-busy',String(page.loading));
    target.innerHTML=(page.loading?'<p class="slsp-status" role="status">Loading blocked people…</p>':'')+(page.items.length?'<p class="slsp-page-count">'+E(page.items.length)+(page.items.length===1?' blocked person':' blocked people')+' loaded</p><ul class="slsp-list">'+page.items.map(u=>person(u,action('unblock','Unblock',u.id),false)).join('')+'</ul>':page.loaded&&!page.error?'<p class="slsp-empty">No blocked people.</p>':'')+(page.error?'<p class="slsp-status" data-kind="error">'+E(errorText(page.error))+'</p>'+action(page.retryMore?'blocked-more':'blocked','Retry blocked people'):page.more?action('blocked-more','Load more blocked people',null,null,page.loading?' disabled':''):'');
  }
  async function loadBlocked(more) {
    if(!state.own||!$('slspBlocked'))return;
    const page=state.blocked;if(more&&(!page.more||page.loading))return;
    const epoch=state.epoch,session=C().token(),serial=++page.serial,cursor=more?page.cursor:null,focus=pageFocus($('slspBlocked'));page.loading=true;page.error=null;page.retryMore=!!more;renderBlocked();parkPageFocus(focus);
    try { const d=await C().request('/users/blocked?limit=50'+(cursor?'&cursor='+encodeURIComponent(cursor):'')),rows=memberRows(d,'blocked');
      if(!valid(epoch,session)||state.blocked!==page||serial!==page.serial)return;
      const next=cursorPage(d,cursor,rows);page.items=[...new Map([...(more?page.items:[]),...rows].map(u=>[u.id,u])).values()];page.cursor=next;page.more=d.has_more;page.loaded=true;
    } catch(e) {if(valid(epoch,session)&&state.blocked===page&&serial===page.serial)page.error=e;}
    finally {if(valid(epoch,session)&&state.blocked===page&&serial===page.serial){page.loading=false;renderBlocked();restorePageFocus(focus,!!page.error);}}
  }
  async function loadAvatarCapability() {
    const target=$('slspAvatarCapability'),epoch=state.epoch,session=C().token(); if(!target||target.querySelector('input[type=file]')||target.dataset.loading==='true')return;
    const restoreFocus=target.contains(document.activeElement);
    target.dataset.loading='true';target.setAttribute('aria-busy','true');target.innerHTML='<p class="slsp-muted slsp-small">Checking upload availability…</p>';
    try { const d=await C().request('/media/capability'); if(!valid(epoch,session)||!target.isConnected)return;
      if(d.enabled===true && d.contract==='server-upload-v1'){state.media=d;target.innerHTML='<label>Choose a photo<input id="slspAvatarFile" type="file" accept="image/png,image/jpeg,image/webp"><small>PNG, JPEG or WebP, up to 4 MB. Upload saves the photo immediately, separately from your profile draft.</small></label>'+action('upload-avatar','Upload photo')+'<p id="slspAvatarStatus" class="slsp-status" role="status"></p>';}
      else target.innerHTML='<p class="slsp-muted slsp-small">Photo uploads are not connected. No photo will be uploaded. Existing photos can be removed when saving.</p>'+action('retry-avatar','Check upload availability again');
    }catch(e){if(valid(epoch,session)&&target.isConnected)target.innerHTML='<p class="slsp-muted slsp-small">Photo upload availability could not be checked. You can still edit the rest of your profile.</p>'+action('retry-avatar','Retry upload availability');}
    finally { delete target.dataset.loading;target.removeAttribute('aria-busy');if(valid(epoch,session)&&target.isConnected){lockPendingControls(target.closest('form'));if(restoreFocus&&document.activeElement===document.body)target.querySelector('input,button')?.focus();} }
  }
  async function uploadAvatar(button) {
    if(state.busy.has('avatar')||state.busy.has('profile-mutation'))return;const input=$('slspAvatarFile'),file=input&&input.files[0];
    if(!file){status('slspAvatarStatus','Choose an image first.','error');return;}
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>Math.min(state.media.max_bytes||4194304,4194304)){status('slspAvatarStatus','Use a PNG, JPEG or WebP image up to 4 MB.','error');return;}
    const epoch=state.epoch,session=C().token(),beforeRevision=state.user.profile_revision;state.busy.add('avatar');state.busy.add('profile-mutation');button.disabled=true;input.disabled=true;status('slspAvatarStatus','Uploading photo…');
    try {const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reader.onabort=()=>reject(new Error('The image could not be read.'));reader.readAsDataURL(file);});
      if(!valid(epoch,session))return;const result=await C().request('/media/upload',{method:'POST',body:{kind:'avatar',data,revision:beforeRevision}});if(!valid(epoch,session))return;
      if(result.pending_review){status('slspAvatarStatus',result.cleanup_pending===true?'This photo was not approved for attachment and is being removed. Choose another photo.':'The provider is reviewing this photo. It has not been attached to your profile.');return;}
      if(!result.asset||result.asset.kind!=='avatar'||!C().safeUrl(result.asset.url,true))throw new Error('Upload did not return a verified profile photo. Reload your profile before retrying.');
      const read=await C().request('/users/me');if(!valid(epoch,session))return;if(!read.user||read.user.id!==state.user.id||read.user.avatar_url!==result.asset.url||!Number.isSafeInteger(read.user.profile_revision)||read.user.profile_revision<=beforeRevision)throw new Error('The uploaded photo could not be confirmed on your account.');input.value='';state.user=read.user;const onlyUpload=read.user.profile_revision===beforeRevision+1;if(onlyUpload)host.querySelectorAll('#slspEditForm,#slspSettingsForm').forEach(f=>{if(Number(f.dataset.revision)===beforeRevision)f.dataset.revision=read.user.profile_revision;});status('slspAvatarStatus',onlyUpload?'Photo saved and read back. Other profile edits are still unsaved.':'Photo saved and read back. Your account also changed elsewhere. Reload saved profile before applying other edits; your draft is unchanged.','success');const hero=host.querySelector('.slsp-hero');if(hero)hero.outerHTML=renderHero();if($('slspAvatarPreview'))$('slspAvatarPreview').innerHTML=photoPreview(read.user);if($('slspRemoveAvatar'))$('slspRemoveAvatar').hidden=false;profileRendered(true);
    }catch(e){if(valid(epoch,session))status('slspAvatarStatus',errorText(e)+' Check the saved profile before retrying an upload.','error');}
    finally{if(valid(epoch,session)){state.busy.delete('avatar');state.busy.delete('profile-mutation');}if(button.isConnected)button.disabled=false;if(input.isConnected)input.disabled=false;}
  }
  function hasUnsavedDraft(form) {
    return form && [...form.elements].some(el => {
      if (!el.name && el.type !== 'file') return false;
      if (el.type === 'file') return el.files && el.files.length > 0;
      if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
      if (el.tagName === 'SELECT') return el.value !== ([...el.options].find(o => o.defaultSelected) || el.options[0]).value;
      return typeof el.defaultValue === 'string' && el.value !== el.defaultValue;
    });
  }
  function keepOtherDraft(settings, savedUser) {
    const form = $(settings ? 'slspEditForm' : 'slspSettingsForm');
    if (!hasUnsavedDraft(form)) return null;
    const fields = settings ? ['display_name','username','bio','neighborhood','city','avatar_url','social_links'] : ['is_private','discoverable','allow_messages','show_achievements','share_read_receipts'];
    const sameBase = fields.every(key => JSON.stringify(state.user[key] ?? null) === JSON.stringify(savedUser[key] ?? null));
    const safeRevision = sameBase && Number(form.dataset.revision) === state.user.profile_revision;
    // Keep the actual node, including a selected but not yet uploaded photo.
    // Never rebase a stale/conflicted draft over changed saved values.
    if (safeRevision) form.dataset.revision = savedUser.profile_revision;
    return {node:settings ? $('slspEdit') : form, settings:!settings, safeRevision};
  }
  function restoreOtherDraft(draft) {
    if (!draft) return;
    const replacement = $(draft.node.id);
    if (!replacement) return;
    replacement.replaceWith(draft.node);
    const sid = draft.settings ? 'slspSettingsStatus' : 'slspEditStatus';
    status(sid, draft.safeRevision ? 'Your draft is still unsaved.' : 'Your draft is still unsaved. Reload the saved profile before applying it because its revision is out of date.', draft.safeRevision ? '' : 'error');
  }
  const privacyFlags = ['is_private','discoverable','show_achievements','share_read_receipts'];
  function matchesPrivacy(user, payload, minimumRevision) {
    return Number.isSafeInteger(minimumRevision) && minimumRevision > 0 &&
      Number.isSafeInteger(user.profile_revision) && user.profile_revision >= minimumRevision &&
      privacyFlags.every(key => user[key] === payload[key]) && user.allow_messages === payload.allow_messages;
  }
  function comparableLinks(links) {
    if(!Array.isArray(links))return null;
    const hosts={instagram:['instagram.com','www.instagram.com'],facebook:['facebook.com','www.facebook.com'],tiktok:['www.tiktok.com','tiktok.com'],x:['x.com','www.x.com','twitter.com','www.twitter.com'],youtube:['www.youtube.com','youtube.com'],linkedin:['www.linkedin.com','linkedin.com'],snapchat:['www.snapchat.com','snapchat.com']},seen=new Set();
    try{return links.map(link=>{
      if(!link||!hosts[link.provider]||seen.has(link.provider)||typeof link.url!=='string')throw Error();
      const url=new URL(link.url);if(url.protocol!=='https:'||!hosts[link.provider].includes(url.hostname)||url.username||url.password||url.port||url.search||url.hash)throw Error();
      seen.add(link.provider);url.hostname=hosts[link.provider][0];url.pathname=url.pathname.replace(/\/+$/,'');return link.provider+':'+url.href;
    }).sort().join('\n');}catch(_){return null;}
  }
  function matchesProfile(user,payload,minimumRevision) {
    const expected=comparableLinks(payload.social_links),actual=comparableLinks(user.social_links);
    return Number.isSafeInteger(minimumRevision)&&minimumRevision>0&&Number.isSafeInteger(user.profile_revision)&&user.profile_revision>=minimumRevision&&
      user.display_name===payload.display_name&&user.username===payload.username.toLowerCase()&&
      ['bio','neighborhood','city'].every(key=>(user[key]??'')===payload[key])&&
      (!Object.hasOwn(payload,'avatar_url')||user.avatar_url===payload.avatar_url)&&expected!==null&&actual===expected;
  }
  async function saveProfile(form, settings) {
    const key = settings ? 'settings-save' : 'profile-save', sid = settings ? 'slspSettingsStatus' : 'slspEditStatus'; if (state.busy.has(key)||state.busy.has('profile-mutation')) return;
    const epoch = state.epoch, session = C().token(), payload = {revision:Number(form.dataset.revision)}, data = new FormData(form);
    if (settings) { privacyFlags.forEach(k => payload[k] = data.has(k)); payload.allow_messages = data.get('allow_messages'); }
    else { ['display_name','username','bio','neighborhood','city'].forEach(k => payload[k] = String(data.get(k)||'').trim()); if(data.has('remove_avatar'))payload.avatar_url=null; payload.social_links = Object.keys(providers).map(provider => ({provider,url:String(data.get('social_' + provider)||'').trim()})).filter(l => l.url); }
    const controls=new Map();formLocks.set(form,controls);
    state.busy.add(key); state.busy.add('profile-mutation'); lockPendingControls(form); form.setAttribute('aria-busy','true'); status('slspActionStatus',''); status(sid,'Saving…'); let saved = false;
    try {
      const result = await C().request(settings ? '/users/me/settings' : '/auth/profile',{method:settings ? 'PATCH' : 'PUT',body:payload}); saved = true;
      if (!valid(epoch,session)) return;
      if (!result.user || result.user.id !== state.user.id) throw new Error('The server did not return the saved profile. Reload to verify.');
      const minimumRevision=payload.revision+(!settings&&!matchesProfile(state.user,payload,payload.revision)?1:0);
      if (!(settings?matchesPrivacy:matchesProfile)(result.user,payload,minimumRevision)) throw new Error('The save did not confirm the requested changes.');
      const read = await C().request('/users/me'); if (!valid(epoch,session)) return;
      if (!read.user || read.user.id !== state.user.id) throw new Error('The saved profile could not be read back. Reload to verify.');
      if (!(settings?matchesPrivacy:matchesProfile)(read.user,payload,result.user.profile_revision)) throw new Error('The saved profile does not match the submitted choices.');
      const draft = keepOtherDraft(settings,read.user);
      state.user = read.user; state.friendsLoaded = false; render(!settings); restoreOtherDraft(draft); if (settings) selectTab('settings',false);
      status('slspActionStatus',settings ? 'Privacy settings saved and read back from your account.' : 'Profile saved and read back from your account.','success');
      // A confirmation opened while saving owns focus until the person closes it.
      if(!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'))
        (settings?$('slspSettingsForm').querySelector('[type=submit]'):host.querySelector('[data-action=edit]'))?.focus();
    } catch (e) { if (valid(epoch,session)) status(sid,saved ? (settings ? 'Privacy readback failed to confirm your choices. Your draft is still here. Reload saved settings to verify before making another change.' : 'Profile readback failed to confirm your changes. Your draft is still here. Reload the saved profile to verify before making another change.') : errorText(e),'error'); }
    finally {if(valid(epoch,session)){state.busy.delete(key);state.busy.delete('profile-mutation');}if(form.isConnected){controls.forEach((disabled,el)=>{if(form.contains(el))el.disabled=disabled;});form.removeAttribute('aria-busy');}formLocks.delete(form);}
  }
  function confirmedRelationshipMessage(kind, result, id, fid) {
    const r=result||{};
    const unconfirmed=()=>{throw new Error('The service did not confirm this change. Refresh the profile to verify before trying again.');};
    if(kind==='request'){
      if(typeof r.friendship_id!=='string'||!r.friendship_id||!['pending','accepted'].includes(r.status)||!['incoming','outgoing'].includes(r.direction))return unconfirmed();
      if(r.status==='accepted')return 'You are already friends.';
      return r.direction==='incoming'?'This member has already sent you a request. Accept it to become friends.':'Friend request saved. It is pending until the other person accepts.';
    }
    if(kind==='accept'||kind==='decline'){
      if(r.friendship_id!==fid||r.status!==(kind==='accept'?'accepted':'declined'))return unconfirmed();
      return kind==='accept'?'Friend request accepted.':'Request declined.';
    }
    if(kind==='remove'){
      if(r.removed!==true||r.user_id!==id)return unconfirmed();
      return 'Friendship or request removed.';
    }
    if(kind==='block'||kind==='unblock'){
      if(r.success!==true||r[kind==='block'?'blocked_id':'unblocked_id']!==id)return unconfirmed();
      return kind==='block'?'Member blocked. They can no longer contact you.':'Member unblocked. No friendship was restored.';
    }
    return unconfirmed();
  }
  async function friendAction(btn) {
    const kind = btn.dataset.action, id = btn.dataset.id, fid = btn.dataset.fid, key = 'person:' + id;
    if (!C().token()) { if(window.SLAuthUI)window.SLAuthUI.open('login'); return; }
    if (state.busy.has(key)) return;
    if (['remove','block','unblock'].includes(kind) && !window.confirm(kind === 'block' ? 'Block this member? This ends any friendship and prevents contact.' : kind === 'unblock' ? 'Unblock this member? This will not restore the friendship.' : 'Remove this friendship or cancel the pending request?')) return;
    const routes = {request:['POST','/friends/request',{user_id:id}],accept:['POST','/friends/accept',{friendship_id:fid}],decline:['POST','/friends/decline',{friendship_id:fid}],remove:['DELETE','/friends/'+encodeURIComponent(id)],block:['POST','/users/'+encodeURIComponent(id)+'/block'],unblock:['DELETE','/users/'+encodeURIComponent(id)+'/block']};
    const route = routes[kind]; if (!route) return;
    const epoch = state.epoch, session = C().token(), restoreFocus=document.activeElement===btn;
    state.busy.add(key);host.querySelectorAll('button[data-id]').forEach(control=>{if(control.dataset.id===id){control.disabled=true;control.dataset.personBusy='true';}});status('slspActionStatus','Saving your choice…');
    try { const result=await C().request(route[1],{method:route[0],body:route[2]}); if (!valid(epoch,session))return; const confirmation=confirmedRelationshipMessage(kind,result,id,fid);
      if (kind === 'block' && !state.own) { const ownsFocus=restoreFocus&&(document.activeElement===btn||document.activeElement===document.body);host.innerHTML = '<section class="slsp-card"><h1 tabindex="-1">Member blocked</h1><p>They can no longer contact you. You can manage blocked people in privacy settings.</p><a class="slsp-button" href="/profile#settings">Back to your profile</a></section>';if(ownsFocus)host.querySelector('h1').focus();return; }
      if (state.own) {
        // Confirmed mutations supersede reads started before them. Keep a
        // failed refresh from restoring a request or block just removed.
        for(const direction of ['incoming','outgoing']){const page=state.requests[direction];page.serial++;page.loading=false;if(['accept','decline','remove','block'].includes(kind))page.items=page.items.filter(row=>row.other_user_id!==id);renderRequests(direction);}
        if(['remove','block'].includes(kind))state.friendItems=state.friendItems.filter(row=>row.id!==id);
        if(kind==='unblock'){state.blocked.serial++;state.blocked.loading=false;state.blocked.items=state.blocked.items.filter(row=>row.id!==id);renderBlocked();}
        await loadFriends();if(!valid(epoch,session))return;if(state.query)await search();if(!valid(epoch,session))return;if(kind==='unblock')await loadBlocked();loadAchievements();
      }
      else { const d = await C().request('/users/'+encodeURIComponent(who())); if (!valid(epoch,session))return; state.public=d;state.user=d.user;render(); }
      if(valid(epoch,session))status('slspActionStatus',confirmation,'success');
    } catch (e) { if(valid(epoch,session))status('slspActionStatus',errorText(e),'error'); }
    finally {if(valid(epoch,session)){state.busy.delete(key);host.querySelectorAll('button[data-person-busy]').forEach(control=>{if(control.dataset.id===id){control.disabled=false;delete control.dataset.personBusy;}});if(restoreFocus&&(document.activeElement===btn||document.activeElement===document.body)){const visible=control=>!control.disabled&&!control.closest('[hidden]'),replacement=[...host.querySelectorAll('button[data-id]')].find(control=>control.dataset.id===id&&visible(control)),fallback=[...host.querySelectorAll(kind==='unblock'?'[data-action="blocked"]':'[data-action="friends"],[data-action="blocked"]')].find(visible);(replacement||fallback)?.focus();}}}
  }
  async function report(form) {
    if(state.busy.has('report'))return; const epoch=state.epoch,session=C().token(),data=new FormData(form),button=form.querySelector('button[type=submit]');state.busy.add('report');button.disabled=true;
    try { await C().request('/reports',{method:'POST',body:{target_type:'user',target_id:state.user.id,reason:data.get('reason'),details:data.get('details')}});if(valid(epoch,session))status('slspReportStatus','Report received by the service. No moderation outcome has been decided.','success'); }
    catch(e){if(valid(epoch,session))status('slspReportStatus',errorText(e),'error');}
    finally{if(valid(epoch,session))state.busy.delete('report');if(button.isConnected)button.disabled=false;}
  }
  async function boot(force) {
    if (!C()) { host.innerHTML='<p class="slsp-status" data-kind="error">The profile service could not initialize. Reload this page.</p>';return; }
    const session=C().token(),identifier=who();if(!force&&state.session===session)return;
    state.session=session;state.epoch++;state.user=null;state.public=null;state.search++;state.query='';state.searchItems=[];state.searchMore=false;state.searchNext=0;state.friendSerial++;state.friendItems=[];state.friendMore=false;state.friendNext=0;state.friendLoading=false;state.friendsLoaded=false;state.requests={incoming:emptyPage(),outgoing:emptyPage()};state.blocked=emptyPage();state.busy.clear();
    const epoch=state.epoch;
    if(!session&&!identifier){host.innerHTML='<section class="slsp-card"><p class="slsp-kicker">Your people. Your plans.</p><h1>Your SceneLink profile</h1><p class="slsp-muted">Sign in to edit your profile, find friends and manage your privacy.</p><div class="slsp-row"><button type="button" class="sl-auth-trigger slsp-primary">Sign in / Create account</button><a class="slsp-button" href="/">Back to exploring</a></div></section>';return;}
    host.innerHTML='<p class="slsp-status" role="status">Loading profile…</p>';
    try { let d=await C().request(identifier?'/users/'+encodeURIComponent(identifier):'/users/me');if(!valid(epoch,session))return;state.own=!identifier||d.is_me===true;if(state.own&&identifier){d=await C().request('/users/me');if(!valid(epoch,session))return;}
      if(!d.user)throw new Error('Profile unavailable.');state.user=d.user;state.public=d;render();
    } catch(e){if(valid(epoch,session))host.innerHTML='<section class="slsp-card"><h1>Profile unavailable</h1><p class="slsp-status" data-kind="error">'+E(errorText(e))+'</p><div class="slsp-row">'+action('reload','Retry')+'<a class="slsp-button" href="/profile">Your profile</a></div></section>';}
  }
  host.addEventListener('click',async event=>{
    const btn=event.target.closest('button');if(!btn||!host.contains(btn))return;
    if(btn.dataset.tab){selectTab(btn.dataset.tab,true);return;}
    const kind=btn.dataset.action;
    if(['request','accept','decline','remove','block','unblock'].includes(kind)){friendAction(btn);return;}
    if(kind==='edit'){const el=$('slspEdit');el.hidden=false;el.querySelector('input').focus();loadAvatarCapability();}
    else if(kind==='cancel-edit'){$('slspEdit').hidden=true;const b=host.querySelector('[data-action=edit]');if(b)b.focus();}
    else if(kind==='reload-edit'||kind==='reload-settings'){if(window.confirm('Discard any unsaved draft and reload your saved profile?')){await boot(true);if(kind==='reload-settings')selectTab('settings',false);else if($('slspEdit')){$('slspEdit').hidden=false;$('slspEdit').querySelector('input').focus();loadAvatarCapability();}}}
    else if(kind==='retry-avatar')loadAvatarCapability();
    else if(kind==='upload-avatar')uploadAvatar(btn);
    else if(kind==='reload')boot(true);
    else if(kind==='achievements')loadAchievements();
    else if(kind==='plans')await loadPrivatePlans(btn);
    else if(kind==='friends'){
      const epoch=state.epoch,session=C().token();
      status('slspActionStatus','');await loadFriends();
      if(valid(epoch,session)&&state.query)await search();
    }
    else if(kind==='friends-more')loadFriends(true);
    else if(kind==='requests-more')loadRequests(btn.dataset.direction,true);
    else if(kind==='requests-refresh')loadRequests(btn.dataset.direction);
    else if(kind==='copy-invite')copyInvite(btn);
    else if(kind==='search')search();
    else if(kind==='search-more')search(true);
    else if(kind==='blocked')loadBlocked();
    else if(kind==='blocked-more')loadBlocked(true);
    else if(kind==='report'){$('slspReport').hidden=false;$('slspReport').querySelector('select').focus();}
    else if(kind==='cancel-report'){$('slspReport').hidden=true;host.querySelector('[data-action=report]').focus();}
  });
  host.addEventListener('submit',event=>{const form=event.target;if(!['slspEditForm','slspSettingsForm','slspSearchForm','slspReportForm'].includes(form.id))return;event.preventDefault();if(form.id==='slspSearchForm')search();else if(form.id==='slspReportForm')report(form);else saveProfile(form,form.id==='slspSettingsForm');});
  host.addEventListener('input',event=>{if(event.target.id==='slspSearchInput'){state.search++;state.query='';const target=$('slspSearchResults');if(target)target.innerHTML='<p class="slsp-muted slsp-small">Press Search to find members.</p>';}});
  host.addEventListener('error',event=>{const img=event.target;if(!img.matches||!img.matches('img.slsp-avatar'))return;const fallback=document.createElement('span');fallback.className=img.className;fallback.textContent=img.dataset.initial||'S';fallback.setAttribute('aria-hidden','true');img.replaceWith(fallback);},true);
  host.addEventListener('keydown',event=>{if(event.target.matches('[role=tab]')&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const tabs=[...host.querySelectorAll('[role=tab]')],i=tabs.indexOf(event.target),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(i+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;selectTab(tabs[next].dataset.tab,true);tabs[next].focus();}if(event.key==='Escape'){const edit=$('slspEdit'),rep=$('slspReport');if(edit&&!edit.hidden){edit.hidden=true;host.querySelector('[data-action=edit]').focus();}else if(rep&&!rep.hidden){rep.hidden=true;host.querySelector('[data-action=report]').focus();}}});
  window.addEventListener('popstate',()=>selectTab(location.hash.slice(1),false));
  window.addEventListener('hashchange',()=>selectTab(location.hash.slice(1),false));
  ['sl-auth-change','sl-auth-changed'].forEach(type=>{window.addEventListener(type,()=>boot(false));document.addEventListener(type,()=>boot(false));});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>boot(false),{once:true});else boot(false);
})();
