/* SceneLink social profile: persisted profiles, explicit friendship consent and earned activity only. */
(function () {
  'use strict';
  const host = document.getElementById('slSocialProfile');
  if (!host) return;
  const C = () => window.SLConnected;
  const E = value => C().esc(value);
  const $ = id => document.getElementById(id);
  const providers = {instagram:'Instagram',facebook:'Facebook',tiktok:'TikTok',x:'X',youtube:'YouTube',linkedin:'LinkedIn',snapchat:'Snapchat'};
  const state = {epoch:0,session:null,user:null,own:false,public:null,busy:new Set(),search:0,query:'',searchItems:[],searchMore:false,friendSerial:0,friendItems:[],friendMore:false,friendsLoaded:false};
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
  function action(kind, label, id, fid, extra) { return '<button type="button" data-action="' + E(kind) + '"' + (id ? ' data-id="' + E(id) + '"' : '') + (fid ? ' data-fid="' + E(fid) + '"' : '') + (extra || '') + '>' + E(label) + '</button>'; }
  function profileLink(u) { return '/profile?u=' + encodeURIComponent(u.id || u.username); }
  function relationshipActions(u, rel, message, request) {
    let out = '';
    if (rel && rel.status === 'accepted') out += action('remove','Remove friend',u.id, null, ' class="slsp-danger"');
    else if (rel && rel.status === 'pending' && rel.direction === 'incoming') out += action('accept','Accept request',u.id,rel.id) + action('decline','Decline',u.id,rel.id);
    else if (rel && rel.status === 'pending') out += '<span class="slsp-muted slsp-small">Request pending</span>' + action('remove','Cancel request',u.id);
    else out += action('request','Add friend',u.id);
    if (message) out += '<a class="slsp-button" href="/messages?to=' + encodeURIComponent(u.id) + '">Message</a>';
    else if (request) out += '<a class="slsp-button" href="/messages?to=' + encodeURIComponent(u.id) + '">Message request</a>';
    return out;
  }
  function renderLinks(user) {
    const links = Array.isArray(user.social_links) ? user.social_links.filter(l => providers[l.provider] && C().safeUrl(l.url)) : [];
    return '<section class="slsp-card"><h2>Social links</h2><p class="slsp-muted slsp-small">External profile links added by this member. Not connected accounts or verified ownership.</p>' + (links.length ? '<div class="slsp-pills">' + links.map(l => '<a class="slsp-pill" href="' + E(C().safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer">' + E(providers[l.provider]) + ' ↗</a>').join('') + '</div>' : '<p class="slsp-empty">No social links shared.</p>') + '</section>';
  }
  // Member title from the admin-managed ladder (Explorer, Regular, Insider, Local Legend), computed from real activity or set by an admin.
  function titlePill(t) {
    if (!t || typeof t.name !== 'string' || !t.name) return '';
    return '<p class="slsp-title-pill" data-title-source="' + E(t.source === 'override' ? 'override' : 'computed') + '"><span aria-hidden="true">' + E(String(t.icon || '').slice(0, 8)) + '</span> ' + E(t.name.slice(0, 40)) + '</p>';
  }
  function renderHero() {
    const u = state.user, p = state.public || {}, own = state.own;
    return '<section class="slsp-card slsp-hero">' + avatar(u) + '<div class="slsp-grow"><div class="slsp-hero-identity"><p class="slsp-kicker">' + (own ? 'Your SceneLink' : 'SceneLink member') + '</p><h1>' + E(name(u)) + '</h1><p class="slsp-muted">' + E(u.username ? '@' + u.username : 'Username not set') + '</p>' + titlePill(p.title) + '</div><div class="slsp-hero-details">' + ((own || p.can_view === true) && u.bio ? '<p class="slsp-bio">' + E(u.bio) + '</p>' : '') + ((own || p.can_view === true) && (u.neighborhood || u.city) ? '<p class="slsp-muted slsp-small">' + E([u.neighborhood,u.city].filter(Boolean).join(' · ')) + '</p>' : '') + '<div class="slsp-row">' + (own ? action('edit','Edit profile',null,null,' class="slsp-primary"') + '<a class="slsp-button" href="/messages">Open inbox</a>' : C().token() ? relationshipActions(u,p.friendship_status,p.can_message === true,p.message_request === true) + action('block','Block',u.id) + action('mute','Mute',u.id) + action('report','Report',u.id) : '<button type="button" class="sl-auth-trigger slsp-primary">Sign in to connect</button>') + '</div>' + (!own && C().token() && p.can_message !== true ? '<p class="slsp-muted slsp-small slsp-actions">Messaging is unavailable under the current privacy settings.</p>' : '') + '</div></div></section>';
  }
  function editForm() {
    const u = state.user, links = Object.fromEntries((u.social_links || []).map(l => [l.provider,l.url]));
    return '<section class="slsp-card" id="slspEdit" aria-labelledby="slspEditTitle" hidden><div class="slsp-row slsp-end"><h2 id="slspEditTitle">Edit your profile</h2>' + action('cancel-edit','Cancel') + '</div><form id="slspEditForm" data-revision="' + E(u.profile_revision) + '"><div class="slsp-form-grid"><label>Display name<input name="display_name" maxlength="80" required value="' + E(u.display_name || '') + '"></label><label>Username<input name="username" minlength="3" maxlength="24" pattern="[a-z0-9_]{3,24}" required autocapitalize="none" value="' + E(u.username || '') + '"><small>3–24 lowercase letters, numbers or underscores.</small></label><label class="slsp-full">Bio<textarea name="bio" maxlength="500" rows="3">' + E(u.bio || '') + '</textarea></label><label>Favorite neighborhood<input name="neighborhood" maxlength="80" list="slspNeighborhoods" autocomplete="off" value="' + E(u.neighborhood || '') + '"><datalist id="slspNeighborhoods"></datalist><small>Choose a Boston neighborhood, or leave this blank.</small></label><label class="slsp-full">More favorite neighborhoods<input name="favorite_neighborhoods" maxlength="200" placeholder="Back Bay, South End" autocomplete="off"><small>Up to five, separated by commas. Each one must be a Boston neighborhood.</small></label><label class="slsp-full">Cover photo<span id="slspCoverCapability"><input id="slspCoverFile" class="slsp-file" type="file" accept="image/png,image/jpeg,image/webp"><button type="button" data-action="change-cover">Change cover</button><p id="slspCoverStatus" class="slsp-status" role="status"></p></span></label><label>City<input name="city" maxlength="80" value="' + E(u.city || '') + '"></label><div class="slsp-full slsp-photo"><h3>Profile photo</h3><button type="button" class="slsp-photo-hit" data-action="change-photo" aria-label="Change photo"><span id="slspAvatarPreview" class="slsp-row">' + photoPreview(u) + '</span></button><div id="slspAvatarCapability" aria-live="polite"><p class="slsp-muted slsp-small">Checking upload availability…</p></div><label id="slspRemoveAvatar" class="slsp-remove-photo"' + (u.avatar_url ? '' : ' hidden') + '><input type="checkbox" name="remove_avatar">Remove photo</label></div></div><h3>Link your social profiles</h3><p class="slsp-notice">These are external profile links, not OAuth connections or verified accounts. Never enter passwords. Clear a URL to remove a link.</p><div class="slsp-form-grid">' + Object.entries(providers).map(([key,label]) => '<label>' + E(label) + ' URL<input name="social_' + key + '" type="url" maxlength="400" placeholder="https://…" value="' + E(links[key] || '') + '"></label>').join('') + '</div><p id="slspEditStatus" class="slsp-status" role="status"></p><div class="slsp-row"><button class="slsp-primary" type="submit">Save changes</button>' + action('reload-edit','Reload saved profile') + '</div></form></section>';
  }
  function setting(name, title, description, checked) { return '<label class="slsp-checkbox"><input type="checkbox" name="' + name + '"' + (checked ? ' checked' : '') + '>' + title + '<span>' + description + '</span></label>'; }
  function settingsPanel() {
    const u = state.user;
    return '<section class="slsp-card"><h2>Privacy & messaging</h2><p class="slsp-muted">You control how other members find and contact you.</p><form id="slspSettingsForm" data-revision="' + E(u.profile_revision) + '">' + setting('is_private','Private profile','Only accepted friends and people whose follow request you approved can see your shared profile details and activity.',u.is_private === true) + setting('discoverable','Appear in people search','Private profiles require an exact @username search by non-friends. Turning search off hides you from non-friends.',u.discoverable !== false) + '<label>Who can message you?<select name="allow_messages"><option value="friends"' + (u.allow_messages === 'friends' ? ' selected' : '') + '>Accepted friends</option><option value="everyone"' + (u.allow_messages === 'everyone' ? ' selected' : '') + '>Everyone</option><option value="none"' + (u.allow_messages === 'none' ? ' selected' : '') + '>No one</option></select><small>The server checks these permissions for new and existing conversations.</small></label><label>Who can see places you save?<select name="saved_visibility"><option value="private"' + (u.saved_visibility !== 'friends' && u.saved_visibility !== 'public' ? ' selected' : '') + '>Only you</option><option value="friends"' + (u.saved_visibility === 'friends' ? ' selected' : '') + '>Accepted friends</option><option value="public"' + (u.saved_visibility === 'public' ? ' selected' : '') + '>Anyone who can view your profile</option></select><small>Saved places stay private until you choose otherwise.</small></label><label>Who can see visits you share?<select name="visits_visibility"><option value="private"' + (u.visits_visibility === 'private' ? ' selected' : '') + '>Only you</option><option value="friends"' + (u.visits_visibility === 'friends' ? ' selected' : '') + '>Accepted friends</option><option value="public"' + (u.visits_visibility !== 'private' && u.visits_visibility !== 'friends' ? ' selected' : '') + '>Anyone who can view your profile</option></select><small>This is a ceiling. A visit you marked private stays private.</small></label>' + setting('show_achievements','Share earned achievements','Show earned badges to people who can view your profile. Private activity counters are never shared.',u.show_achievements === true) + setting('share_read_receipts','Share read receipts','Let conversation partners see messages you have actually opened. This does not share presence or typing status.',u.share_read_receipts === true) + '<p id="slspSettingsStatus" class="slsp-status" role="status"></p><div class="slsp-row"><button type="submit" class="slsp-primary">Save privacy settings</button>' + action('reload-settings','Reload saved settings') + '</div></form></section><section class="slsp-card"><h2>Blocked people</h2><p class="slsp-muted slsp-small">Unblocking does not restore an old friendship.</p><div id="slspBlocked"><p class="slsp-status">Not loaded yet.</p></div>' + action('blocked','Refresh blocked list') + '</section><section class="slsp-card"><h2>Muted people</h2><p class="slsp-muted slsp-small">Muting hides their posts, visits, and notifications from you. They can still message you, and they are not told.</p><div id="slspMuted"><p class="slsp-status">Not loaded yet.</p></div>' + action('muted','Refresh muted list') + '</section>';
  }
  function loyaltyShell() {
    return '<section class="slsp-card sl-loyalty-card" id="slLoyalty" aria-labelledby="slLoyaltyTitle"><div class="slsp-row slsp-end"><h2 id="slLoyaltyTitle">Loyalty & achievements</h2>' + action('loyalty','Refresh') + '</div><p class="slsp-muted slsp-small">Spendable balance and tier from your activity. A check-in here is not proof of a visit.</p><div id="slLoyaltyBody"><p class="slsp-status">Loading loyalty…</p></div></section>';
  }
  function loyaltyNum(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
  }
  function renderLoyalty(data, target) {
    const balance = data && loyaltyNum(data.balance);
    const lifetime = data && loyaltyNum(data.lifetime_points);
    const tierName = data && data.tier && typeof data.tier.display_name === 'string' ? data.tier.display_name : '';
    const daily = data && data.caps && data.caps.daily;
    const weekly = data && data.caps && data.caps.weekly;
    const dailyLimit = daily ? loyaltyNum(daily.limit) : null;
    const dailyUsed = daily ? loyaltyNum(daily.used) : null;
    const weekLimit = weekly ? loyaltyNum(weekly.limit) : null;
    const weekUsed = weekly ? loyaltyNum(weekly.used) : null;
    const span = data && data.progress ? loyaltyNum(data.progress.span) : null;
    const current = data && data.progress ? loyaltyNum(data.progress.current) : null;
    if (!data || data.source !== 'loyalty_account' || balance == null || lifetime == null || !tierName || dailyLimit == null || dailyUsed == null || weekLimit == null || weekUsed == null || span == null || current == null) {
      target.innerHTML = '<p class="slsp-muted">Loyalty activity is unavailable.</p>' + action('loyalty','Retry');
      return;
    }
    const nextName = data.next_tier && typeof data.next_tier.display_name === 'string' ? data.next_tier.display_name : '';
    const meterMax = Math.max(1, span);
    const meterValue = Math.max(0, Math.min(meterMax, current));
    const labels = {checkin:'Check-in',neighborhood:'New neighborhood',review:'Review',save_milestone:'Saved place',friend_milestone:'Accepted friend',achievement_bonus:'Achievement',spend:'Spent',activity:'Activity'};
    const chips = (list, state) => (Array.isArray(list) ? list : []).map(item => {
      if (!item || typeof item.title !== 'string') return '';
      const threshold = loyaltyNum(item.threshold), progress = loyaltyNum(item.progress);
      return '<article class="sl-loyalty-chip" data-state="' + state + '"><span class="slsp-earned">' + (state === 'earned' ? 'Earned' : state === 'progress' ? 'In progress' : 'Locked') + '</span><h3>' + E(item.title) + '</h3><p>' + E(item.description || '') + '</p>' + (threshold == null ? '' : '<p>' + E(progress == null ? 0 : Math.min(threshold, progress)) + ' / ' + E(threshold) + '</p>') + '</article>';
    }).join('');
    const groups = data.achievements || {};
    const earned = chips(groups.earned, 'earned'), progressing = chips(groups.in_progress, 'progress'), locked = chips(groups.locked, 'locked');
    const entries = (Array.isArray(data.entries) ? data.entries : []).map(entry => {
      const delta = Number(entry && entry.balance_delta);
      if (!Number.isFinite(delta) || typeof entry.event_type !== 'string') return '';
      return '<li><span>' + E(labels[entry.event_type] || 'Activity') + '</span><strong>' + E((delta > 0 ? '+' : '') + delta) + ' pts</strong></li>';
    }).join('');
    const toward = nextName ? E(meterValue) + ' of ' + E(meterMax) + ' pts toward ' + E(nextName) : E(tierName) + ' · highest tier';
    target.innerHTML = '<div class="sl-loyalty"><div class="sl-loyalty-top"><div><p class="slsp-kicker">Spendable balance</p><p class="sl-loyalty-value">' + E(balance) + ' <span>pts</span></p><p>' + E(tierName) + '</p></div><p class="slsp-muted slsp-small">Lifetime ' + E(lifetime) + ' pts</p></div><div class="sl-loyalty-meter"><progress value="' + meterValue + '" max="' + meterMax + '" aria-label="' + E(nextName ? 'Progress to ' + nextName : tierName + ' tier') + '"></progress><p>' + toward + '</p></div><div class="sl-loyalty-meter"><progress value="' + Math.min(Math.max(dailyLimit, 1), dailyUsed) + '" max="' + Math.max(dailyLimit, 1) + '" aria-label="Daily activity cap"></progress><p>Today ' + E(Math.min(dailyUsed, dailyLimit)) + ' of ' + E(dailyLimit) + ' pts</p><p>This week ' + E(Math.min(weekUsed, weekLimit)) + ' of ' + E(weekLimit) + ' pts</p></div><h3>Achievements</h3>' + (earned || progressing ? '<div class="sl-loyalty-achievements">' + earned + progressing + '</div>' : '<p class="slsp-empty">No achievements earned yet.</p>') + (locked ? '<h3>Still locked</h3><div class="sl-loyalty-achievements">' + locked + '</div>' : '') + '<h3>Recent activity</h3>' + (entries ? '<ul class="sl-loyalty-list">' + entries + '</ul>' : '<p class="slsp-empty">No activity yet.</p>') + '</div>';
  }
  async function loadLoyalty() {
    const epoch = state.epoch, session = C().token(), target = $('slLoyaltyBody');
    if (!target) return;
    try {
      const data = await C().request('/loyalty/me');
      if (valid(epoch, session) && target.isConnected) renderLoyalty(data, target);
    } catch (e) {
      if (valid(epoch, session) && target.isConnected) target.innerHTML = '<p class="slsp-muted">Loyalty activity is unavailable.</p>' + action('loyalty','Retry');
    }
  }
  function render() {
    state.search++;state.friendSerial++;state.query='';state.searchItems=[];state.searchMore=false;state.friendItems=[];state.friendMore=false;state.friendsLoaded=false;
    const u = state.user, own = state.own, p = state.public || {};
    host.innerHTML = renderHero() + '<p id="slspActionStatus" class="slsp-status" role="status"></p>' + (own ? editForm() + '<div class="slsp-tabs" role="tablist" aria-label="Your profile sections"><button type="button" id="slspTabProfile" role="tab" data-tab="profile" aria-controls="slspPanelProfile">Overview</button><button type="button" id="slspTabFriends" role="tab" data-tab="friends" aria-controls="slspPanelFriends">Friends & search</button><button type="button" id="slspTabSettings" role="tab" data-tab="settings" aria-controls="slspPanelSettings">Privacy & settings</button></div><section id="slspPanelProfile" role="tabpanel" aria-labelledby="slspTabProfile"><div class="slsp-grid">' + loyaltyShell() + '<section class="slsp-card" id="slspRanks"><h2>Ranks</h2><p class="slsp-muted slsp-small">Local Explorer means check-ins at 10 different venues in one neighborhood. Ranks are public unless you hide them. Loyalty status cannot be redeemed and has no cash value.</p><div id="slspRankList"><p class="slsp-status">Loading ranks…</p></div><form id="slspRanksForm"><label><input type="checkbox" name="show_ranks" checked> Show ranks on your profile</label> <button type="submit">Save rank visibility</button></form></section><section class="slsp-card"><div class="slsp-row slsp-end"><h2>Earned on SceneLink</h2>' + action('achievements','Refresh') + '</div><p class="slsp-muted slsp-small">From your saved venues, accepted friendships, shared posts and collaborative plans. Current milestones can change if activity is removed. Not proof of a real-world visit.</p><div id="slspAchievements"><p class="slsp-status">Loading recorded activity…</p></div></section><div>' + renderLinks(u) + '<section class="slsp-card"><h2>Your plans & discoveries</h2><p class="slsp-muted">Keep the next night out close.</p><div class="slsp-row"><a class="slsp-button" href="/my-lists">Saved lists</a><a class="slsp-button" href="/events#my-rsvps">My RSVPs</a><a class="slsp-button" href="/plan-with-friends">Plan with friends</a><a class="slsp-button" href="/social-feed">Social feed</a></div></section></div></div></section><section id="slspPanelFriends" role="tabpanel" aria-labelledby="slspTabFriends" hidden><section class="slsp-card"><h2>Find your people</h2><p class="slsp-muted">Search SceneLink usernames or names. Requests only become friendships when accepted.</p><form id="slspSearchForm" class="slsp-search"><label>Find a member<input id="slspSearchInput" name="q" type="search" minlength="2" maxlength="80" placeholder="Name or @username" autocomplete="off" required></label><button type="submit" class="slsp-primary">Search</button></form><div id="slspSearchResults" aria-live="polite"><p class="slsp-muted slsp-small">Use an exact @username to look for a private profile. Search visibility settings apply.</p></div></section><div class="slsp-grid"><section class="slsp-card"><div class="slsp-row slsp-end"><h2>Friend requests</h2>' + action('friends','Refresh') + '</div><div id="slspRequests"><p class="slsp-status">Loading requests…</p></div></section><section class="slsp-card"><h2>Your friends</h2><div id="slspFriends"><p class="slsp-status">Loading friends…</p></div></section></div></section><section id="slspPanelSettings" role="tabpanel" aria-labelledby="slspTabSettings" hidden>' + settingsPanel() + '</section>' : p.can_view !== true ? '<section class="slsp-card"><h2>This profile is private</h2><p class="slsp-muted">Connect as friends to see the details this member shares.</p></section>' : '<div class="slsp-grid">' + renderLinks(u) + '<section class="slsp-card"><h2>Earned achievements</h2><div id="slspPublicAchievements"></div></section></div>') + (!own ? '<section class="slsp-card" id="slspReport" hidden><h2>Report this member</h2><p class="slsp-muted slsp-small">A report sends information to SceneLink moderation. It does not automatically block a member or guarantee a moderation outcome.</p><form id="slspReportForm"><label>Reason<select name="reason"><option value="spam">Spam</option><option value="harassment">Harassment</option><option value="hate_speech">Hate speech</option><option value="impersonation">Impersonation</option><option value="violence">Violence</option><option value="sexual_content">Sexual content</option><option value="self_harm">Self-harm concern</option><option value="other">Other</option></select></label><label>Additional details<textarea name="details" maxlength="1000" rows="3"></textarea></label><p id="slspReportStatus" class="slsp-status" role="status"></p><div class="slsp-row"><button type="submit">Submit report</button>' + action('cancel-report','Cancel') + '</div></form></section>' : '');
    if (own) { selectTab(location.hash.slice(1),false); loadAchievements(); loadLoyalty(); loadRanks(); const cover=$('slspCoverFile'); if(cover&&!cover.dataset.bound){cover.dataset.bound='1';cover.addEventListener('change',()=>uploadCover());} }
    else if ($('slspPublicAchievements')) renderAchievements(p.achievements,$('slspPublicAchievements'),false);
    if(!$('slspPlaces')) host.insertAdjacentHTML('beforeend','<div id="slspPlaces"></div>');
    loadSharedPlaces();
    // Notify controls that mount inside the freshly replaced profile panels.
    host.dispatchEvent(new CustomEvent('sl:profile-rendered',{bubbles:true}));
  }
  function renderAchievements(data, target, own) {
    if (!data || data.source !== 'persisted_scenelink_activity') { target.innerHTML = '<p class="slsp-muted">' + (own ? 'Recorded achievements are unavailable.' : 'No achievements are shared with you.') + '</p>'; return; }
    const badges = (Array.isArray(data.badges) ? data.badges : []).filter(b => own || b.earned === true);
    let counts = '';
    if (own && data.source === 'persisted_scenelink_activity' && data.counts) counts = '<div class="slsp-count-grid">' + [['saved_venues','Saved venues'],['friends','Accepted friends'],['shared_posts','Shared posts'],['collaborative_plans','Collaborative plans']].map(([key,label]) => '<div class="slsp-count"><strong>' + E(data.counts[key] != null && data.counts[key] !== '' && Number.isFinite(Number(data.counts[key])) ? Math.max(0,Number(data.counts[key])) : '—') + '</strong>' + label + '</div>').join('') + '</div>';
    target.innerHTML = counts + (badges.length ? '<div class="slsp-badge-grid">' + badges.map(b => { const threshold = Math.max(1,Number(b.threshold)||1), progress = Math.max(0,Number(b.progress)||0); return '<article class="slsp-badge" data-earned="' + (b.earned === true) + '"><span class="slsp-earned">' + (b.earned === true ? 'Earned' : 'In progress') + '</span><h3>' + E(b.title) + '</h3><p>' + E(b.description) + '</p>' + (own ? '<progress value="' + Math.min(threshold,progress) + '" max="' + threshold + '" aria-label="' + E(b.title) + '"></progress><p>' + E(progress) + ' / ' + E(threshold) + '</p>' : '') + '</article>'; }).join('') + '</div>' : '<p class="slsp-empty">No earned achievements yet.</p>');
  }
  async function loadAchievements() {
    const epoch = state.epoch, session = C().token(), target = $('slspAchievements'); if (!target) return;
    try { const d = await C().request('/users/me/achievements'); if (valid(epoch,session) && target.isConnected) renderAchievements(d,target,true); }
    catch (e) { if (valid(epoch,session) && target.isConnected) target.innerHTML = '<p class="slsp-status" data-kind="error">' + E(errorText(e)) + '</p>' + action('achievements','Retry achievements'); }
  }
  async function loadRanks() {
    const epoch = state.epoch, session = C().token(), target = $('slspRankList'); if (!target) return;
    try {
      const data = await C().request('/users/me/ranks'); if (!valid(epoch,session) || !target.isConnected) return;
      const earned = Array.isArray(data.earned) ? data.earned : [];
      target.innerHTML = earned.length ? earned.map(rank => '<p><strong>' + E(rank.title) + '</strong>' + (rank.neighborhood ? ' · ' + E(rank.neighborhood) : '') + ' · ' + E(rank.venues) + ' venues</p>').join('') : '<p class="slsp-muted">No neighborhood rank yet. Check in at different venues to earn Neighborhood Regular, then Local Explorer.</p>';
      const box = $('slspRanksForm'); if (box) box.elements.show_ranks.checked = true;
    } catch (e) { if (valid(epoch,session) && target.isConnected) target.innerHTML = '<p class="slsp-status" data-kind="error">' + E(errorText(e)) + '</p>'; }
  }
  async function saveRankVisibility(form) {
    const epoch = state.epoch, session = C().token();
    try {
      await C().request('/users/me/settings', { method: 'PATCH', body: { show_ranks: form.elements.show_ranks.checked, revision: Number(state.user.profile_revision) } });
      if (!valid(epoch,session)) return;
      const read = await C().request('/users/me'); if (!valid(epoch,session) || !read.user) return;
      state.user = read.user; status('slspActionStatus', 'Rank visibility saved.', 'success');
    } catch (e) { if (valid(epoch,session)) status('slspActionStatus', errorText(e), 'error'); }
  }
  async function uploadCover() {
    const input = $('slspCoverFile'), file = input && input.files && input.files[0]; if (!file) return;
    if (!['image/png','image/jpeg','image/webp'].includes(file.type)) { status('slspCoverStatus', 'Use a PNG, JPEG or WebP image.', 'error'); return; }
    const epoch = state.epoch, session = C().token();
    status('slspCoverStatus', 'Uploading cover…');
    try {
      const data = await readDataURL(file); if (!valid(epoch,session)) return;
      const result = await C().request('/media/upload', { method: 'POST', body: { kind: 'cover', data } });
      if (!valid(epoch,session)) return;
      if (!result.asset || result.asset.kind !== 'cover') throw new Error('Cover upload was not confirmed.');
      input.value = ''; status('slspCoverStatus', 'Cover saved.', 'success');
    } catch (e) { if (valid(epoch,session)) status('slspCoverStatus', errorText(e), 'error'); }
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
    if (tab === 'settings') { loadBlocked(); loadMuted(); }
  }
  function person(u, actions) { return '<li class="slsp-person">' + avatar(u,true) + '<div class="slsp-grow"><a href="' + E(profileLink(u)) + '"><strong>' + E(name(u)) + '</strong></a><p class="slsp-muted slsp-small">' + E(u.username ? '@' + u.username : '') + '</p></div><div class="slsp-row">' + actions + '</div></li>'; }
  function memberRows(data, key, identifiers) {
    const rows=data&&data[key], fields=identifiers||['id'];
    if(!Array.isArray(rows)||rows.some(row=>!row||fields.some(field=>typeof row[field]!=='string'||!row[field].trim())))
      throw new Error('Member data could not be verified. Please retry.');
    return rows;
  }
  function renderFriendList(error, more) {
    const target=$('slspFriends');if(!target)return;
    target.innerHTML=(state.friendItems.length?'<ul class="slsp-list">'+state.friendItems.map(u=>person(u,relationshipActions(u,{status:'accepted'},u.can_message===true,u.message_request===true))).join('')+'</ul>':'<p class="slsp-empty">'+(error?'Friends could not be loaded.':'No accepted friends yet. Search above to send a request.')+'</p>')+(error?'<p class="slsp-status" data-kind="error">'+E(errorText(error))+'</p>'+action(more?'friends-more':'friends','Retry friends'):state.friendMore?action('friends-more','Load more friends'):'');
  }
  async function loadFriends(more) {
    if(!state.own)return;const epoch=state.epoch,session=C().token(),serial=++state.friendSerial,offset=more?state.friendItems.length:0;
    if(!more){state.friendItems=[];state.friendMore=false;}
    const results=await Promise.allSettled([C().request('/friends?limit=50&offset='+offset).then(d=>{memberRows(d,'friends');return d;}),C().request('/friends/pending').then(d=>{memberRows(d,'incoming',['other_user_id','friendship_id']);memberRows(d,'outgoing',['other_user_id','friendship_id']);return d;})]);
    if(!valid(epoch,session)||serial!==state.friendSerial||!$('slspFriends'))return;
    state.friendsLoaded=results.every(r=>r.status==='fulfilled');const f=results[0],p=results[1];
    if(f.status==='fulfilled'){state.friendItems=[...new Map([...state.friendItems,...(f.value.friends||[])].map(u=>[u.id,u])).values()];state.friendMore=f.value.has_more===true;renderFriendList();}else renderFriendList(f.reason,more);
    $('slspRequests').innerHTML=p.status==='fulfilled'?['incoming','outgoing'].map(direction=>'<h3>'+(direction==='incoming'?'Incoming':'Sent')+'</h3>'+((p.value[direction]||[]).length?'<ul class="slsp-list">'+p.value[direction].map(raw=>{const u=Object.assign({},raw,{id:raw.other_user_id});return person(u,relationshipActions(u,{id:raw.friendship_id,status:'pending',direction},false));}).join('')+'</ul>':'<p class="slsp-muted slsp-small">No '+direction+' requests.</p>')).join('<hr class="slsp-divider">')+((p.value.incoming||[]).length+(p.value.outgoing||[]).length>=500?'<p class="slsp-muted slsp-small">Showing up to 500 recent pending requests.</p>':''):'<p class="slsp-status" data-kind="error">'+E(errorText(p.reason))+'</p>'+action('friends','Retry requests');
  }
  function renderSearch(error, more) {
    const target=$('slspSearchResults');if(!target)return;
    target.innerHTML=(state.searchItems.length?'<ul class="slsp-list">'+state.searchItems.map(u=>person(u,relationshipActions(u,u.friendship_status,u.can_message===true,u.message_request===true))).join('')+'</ul>':error?'':'<p class="slsp-empty">No visible matches. Try an exact @username; some members have chosen not to appear in search.</p>')+(error?'<p class="slsp-status" data-kind="error">'+E(errorText(error))+'</p>'+action(more?'search-more':'search','Retry search'):state.searchMore?action('search-more','Load more people'):'');
  }
  async function search(more) {
    const input=$('slspSearchInput'),target=$('slspSearchResults');if(!input||!target)return;
    const q=input.value.trim(),serial=++state.search,epoch=state.epoch,session=C().token();
    if(q.length<2){target.innerHTML='<p class="slsp-muted">Enter at least two characters.</p>';return;}
    if(!more||state.query!==q){state.searchItems=[];state.searchMore=false;more=false;}
    state.query=q;const offset=more?state.searchItems.length:0;
    if(!more)target.innerHTML='<p class="slsp-status">Searching members…</p>';
    else {const button=target.querySelector('[data-action=search-more]');if(button)button.disabled=true;}
    try{const d=await C().request('/users/search?q='+encodeURIComponent(q)+'&limit=20&offset='+offset);if(!valid(epoch,session)||serial!==state.search||input.value.trim()!==q)return;
      state.searchItems=[...new Map([...state.searchItems,...memberRows(d,'results')].map(u=>[u.id,u])).values()];state.searchMore=d.has_more===true;renderSearch();
    }catch(e){if(valid(epoch,session)&&serial===state.search)renderSearch(e,more);}
  }
  async function loadBlocked() {
    const target = $('slspBlocked'); if (!target || state.busy.has('blocked')) return; state.busy.add('blocked');
    const epoch = state.epoch, session = C().token();
    target.innerHTML='<p class="slsp-status" role="status">Loading blocked people…</p>';
    try { const d = await C().request('/users/blocked'); if (!valid(epoch,session) || !target.isConnected) return; const rows=memberRows(d,'blocked'); target.innerHTML = rows.length ? '<ul class="slsp-list">' + rows.map(u => person(u,action('unblock','Unblock',u.id))).join('') + '</ul>'+(rows.length>=200?'<p class="slsp-muted slsp-small">Showing up to 200 blocked people.</p>':'') : '<p class="slsp-empty">No blocked people.</p>'; }
    catch(e) { if (valid(epoch,session) && target.isConnected) target.innerHTML = '<p class="slsp-status" data-kind="error">' + E(errorText(e)) + '</p>'+action('blocked','Retry blocked people'); }
    finally {state.busy.delete('blocked');}
  }
  async function loadMuted() {
    const target = $('slspMuted'); if (!target || state.busy.has('muted')) return; state.busy.add('muted');
    const epoch = state.epoch, session = C().token();
    target.innerHTML='<p class="slsp-status" role="status">Loading muted people…</p>';
    try { const d = await C().request('/users/muted'); if (!valid(epoch,session) || !target.isConnected) return; const rows=memberRows(d,'muted'); target.innerHTML = rows.length ? '<ul class="slsp-list">' + rows.map(u => person(u,action('unmute','Unmute',u.id))).join('') + '</ul>' : '<p class="slsp-empty">No muted people.</p>'; }
    catch(e) { if (valid(epoch,session) && target.isConnected) target.innerHTML = '<p class="slsp-status" data-kind="error">' + E(errorText(e)) + '</p>'+action('muted','Retry muted people'); }
    finally {state.busy.delete('muted');}
  }
  async function loadNeighborhoods() {
    const list=$('slspNeighborhoods'); if(!list || list.childElementCount) return;
    try { const d=await C().request('/neighborhoods'); const names=(d.neighborhoods||[]).map(n=>n&&n.name).filter(Boolean); list.innerHTML=names.map(n=>'<option value="'+E(n)+'"></option>').join(''); }
    catch(_) { /* The text field still saves. The server rejects unknown neighborhoods. */ }
  }
  async function loadSharedPlaces() {
    const box=$('slspPlaces'), user=state.user; if(!box||!user) return;
    const epoch=state.epoch, session=C().token();
    try {
      const d=await C().request('/profiles/'+encodeURIComponent(user.username||user.id)+'/summary');
      if(!valid(epoch,session)||!box.isConnected) return;
      const saved=Array.isArray(d.saved_venues)?d.saved_venues:null, visits=Array.isArray(d.recent_visits)?d.recent_visits:null;
      const lists=Array.isArray(d.lists)?d.lists:[];
      if(saved===null&&visits===null&&!lists.length&&!d.is_me){box.replaceChildren();return;}
      const place=row=>'<li><a href="/explore?venue='+encodeURIComponent(row.venue_id)+'">'+E(row.venue_name||'Venue')+'</a>'+(row.venue_neighborhood?' <span class="slsp-muted slsp-small">'+E(row.venue_neighborhood)+'</span>':'')+'</li>';
      const visName=v=>v==='public'?'Public':v==='friends'?'Friends':'Private';
      const listHref=l=>l.visibility==='public'&&!d.is_me?'/lists/'+encodeURIComponent(l.id):'/my-lists?list='+encodeURIComponent(l.id);
      const listCard=l=>'<li><a class="slsp-listcard" href="'+listHref(l)+'"><span class="slsp-listcover" aria-hidden="true">'+(C().safeUrl(l.cover_url,true)?'<img src="'+E(C().safeUrl(l.cover_url,true))+'" alt="" loading="lazy" referrerpolicy="no-referrer">':'<span>'+E(l.emoji||'📍')+'</span>')+'</span><span class="slsp-listname">'+(l.emoji&&l.cover_url?E(l.emoji)+' ':'')+E(l.name||'List')+'</span><span class="slsp-listmeta">'+E((Number(l.venue_count)||0)+((Number(l.venue_count)||0)===1?' place':' places'))+' · '+E(visName(l.visibility))+'</span></a></li>';
      const listsCard='<section class="slsp-card slsp-lists"><div class="slsp-row slsp-end"><h2>'+(d.is_me?'Your lists':'Lists')+'</h2>'+(d.is_me?'<a class="slsp-link" href="/my-lists">'+(lists.length?'See all':'Create a list')+'</a>':'')+'</div>'+(lists.length?'<ul class="slsp-listgrid">'+lists.map(listCard).join('')+'</ul>':'<p class="slsp-empty">'+(d.is_me?'Start a list for date nights, brunch spots or a weekend plan, then share it with friends.':'No lists to show yet.')+'</p>')+'</section>';
      box.innerHTML=(d.is_me||lists.length?listsCard:'')+'<div class="slsp-grid">'+(saved?'<section class="slsp-card"><h2>Saved places</h2>'+(saved.length?'<ul class="slsp-list">'+saved.map(place).join('')+'</ul>':'<p class="slsp-empty">No saved places to show.</p>')+'</section>':'')+(visits?'<section class="slsp-card"><h2>Visits</h2>'+(visits.length?'<ul class="slsp-list">'+visits.map(place).join('')+'</ul>':'<p class="slsp-empty">No shared visits.</p>')+'</section>':'')+'</div>';
    } catch(_) { if(valid(epoch,session)&&box.isConnected) box.replaceChildren(); }
  }
  async function loadAvatarCapability() {
    const target=$('slspAvatarCapability'),epoch=state.epoch,session=C().token(); if(!target||target.querySelector('input[type=file]')||target.dataset.loading==='true')return;
    const restoreFocus=target.contains(document.activeElement);
    target.dataset.loading='true';target.setAttribute('aria-busy','true');target.innerHTML='<p class="slsp-muted slsp-small">Checking upload availability…</p>';
    try { const d=await C().request('/media/capability'); if(!valid(epoch,session)||!target.isConnected)return;
      if(d.enabled===true && d.contract==='server-upload-v1'){state.media=d;target.innerHTML='<input id="slspAvatarFile" class="slsp-file" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1">'+action('change-photo','Change photo')+action('upload-avatar','Use photo','',null,' class="slsp-file"')+'<progress id="slspAvatarProgress" hidden></progress><p id="slspAvatarStatus" class="slsp-status" role="status"></p>';const file=$('slspAvatarFile');if(file&&!file.dataset.bound){file.dataset.bound='1';file.addEventListener('change',()=>{const picked=file.files&&file.files[0];if(!picked)return;openCrop(picked);});}}
      else target.innerHTML='<p class="slsp-muted slsp-small">Photo uploads are not connected. No photo will be uploaded. Existing photos can be removed when saving.</p>'+action('retry-avatar','Check upload availability again');
    }catch(e){if(valid(epoch,session)&&target.isConnected)target.innerHTML='<p class="slsp-muted slsp-small">Photo upload availability could not be checked. You can still edit the rest of your profile.</p>'+action('retry-avatar','Retry upload availability');}
    finally { delete target.dataset.loading;target.removeAttribute('aria-busy');if(valid(epoch,session)&&target.isConnected){lockPendingControls(target.closest('form'));if(restoreFocus&&document.activeElement===document.body)target.querySelector('input,button')?.focus();} }
  }
  function closeCrop(){const ov=$('slspCrop');if(ov){if(ov._url)URL.revokeObjectURL(ov._url);ov.remove();}}
  function openCrop(file){
    closeCrop();
    const url=URL.createObjectURL(file),ov=document.createElement('div');
    ov.id='slspCrop';ov.className='slsp-crop';ov._url=url;ov.setAttribute('role','dialog');ov.setAttribute('aria-modal','true');ov.setAttribute('aria-label','Crop profile photo');
    ov.innerHTML='<div class="slsp-crop-card"><h3>Crop photo</h3><div class="slsp-crop-frame"><img src="'+E(url)+'" alt="Selected photo preview"></div><label>Zoom<input id="slspCropZoom" type="range" min="1" max="2.4" step="0.01" value="1"></label><div class="slsp-row"><button type="button" class="slsp-primary" data-action="confirm-photo">Use photo</button><button type="button" data-action="cancel-photo">Cancel</button></div><p id="slspCropStatus" class="slsp-status" role="status"></p></div>';
    document.body.appendChild(ov);
    ov.querySelector('[data-action=cancel-photo]').addEventListener('click',()=>{const input=$('slspAvatarFile');if(input)input.value='';closeCrop();status('slspAvatarStatus','');});
    ov.querySelector('[data-action=confirm-photo]').addEventListener('click',function(){uploadAvatar(this);});
    const frame=ov.querySelector('.slsp-crop-frame img'),zoom=ov.querySelector('#slspCropZoom');
    zoom.addEventListener('input',()=>{frame.style.transform='scale('+zoom.value+')';});
  }
  function readDataURL(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reader.onabort=()=>reject(new Error('The image could not be read.'));reader.readAsDataURL(file);});}
  function cropSquare(file){
    if(typeof OffscreenCanvas!=='function')return Promise.resolve(null);
    return new Promise(resolve=>{
      const url=URL.createObjectURL(file),img=new Image();
      const finish=data=>{try{URL.revokeObjectURL(url);}catch(_){}resolve(data);};
      img.onload=()=>{
        try{
          const w=img.naturalWidth||0,h=img.naturalHeight||0;
          if(!(w>0&&h>0)){finish(null);return;}
          const zoom=Number(($('slspCropZoom')||{}).value||1)||1;
          const side=Math.min(w,h);
          const src=Math.max(1,Math.round(side/zoom));
          const canvas=document.createElement('canvas');canvas.width=512;canvas.height=512;
          const ctx=canvas.getContext('2d');if(!ctx){finish(null);return;}
          ctx.drawImage(img,Math.max(0,Math.round((w-src)/2)),Math.max(0,Math.round((h-src)/2)),src,src,0,0,512,512);
          const data=canvas.toDataURL('image/jpeg',0.9);
          finish(data&&data.startsWith('data:image/')&&data.length>64?data:null);
        }catch(_){finish(null);}
      };
      img.onerror=()=>finish(null);
      img.src=url;
    });
  }
  async function uploadAvatar(button) {
    if(state.busy.has('avatar')||state.busy.has('profile-mutation'))return;const input=$('slspAvatarFile'),file=input&&input.files&&input.files[0];
    if(!file){if(input&&!input.disabled)input.click();return;}
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>Math.min(state.media.max_bytes||4194304,4194304)){status('slspAvatarStatus','Use a PNG, JPEG or WebP image up to 4 MB.','error');closeCrop();return;}
    const epoch=state.epoch,session=C().token(),beforeRevision=state.user.profile_revision,progress=$('slspAvatarProgress');state.busy.add('avatar');state.busy.add('profile-mutation');if(button)button.disabled=true;input.disabled=true;if(progress)progress.hidden=false;status('slspAvatarStatus','Uploading photo…');
    try {let data=await cropSquare(file);if(!data)data=await readDataURL(file);
      if(!valid(epoch,session))return;const result=await C().request('/media/upload',{method:'POST',body:{kind:'avatar',data,revision:beforeRevision}});if(!valid(epoch,session))return;
      if(result.pending_review){status('slspAvatarStatus','The provider is reviewing this photo. It has not been attached to your profile.');return;}
      if(!result.asset||result.asset.kind!=='avatar'||!C().safeUrl(result.asset.url,true))throw new Error('Upload did not return a verified profile photo. Reload your profile before retrying.');
      const read=await C().request('/users/me');if(!valid(epoch,session))return;if(!read.user||read.user.id!==state.user.id||read.user.avatar_url!==result.asset.url||!Number.isSafeInteger(read.user.profile_revision)||read.user.profile_revision<=beforeRevision)throw new Error('The uploaded photo could not be confirmed on your account.');input.value='';state.user=read.user;publishProfile(read.user);const onlyUpload=read.user.profile_revision===beforeRevision+1;if(onlyUpload)host.querySelectorAll('#slspEditForm,#slspSettingsForm').forEach(f=>{if(Number(f.dataset.revision)===beforeRevision)f.dataset.revision=read.user.profile_revision;});status('slspAvatarStatus',onlyUpload?'Photo saved and read back. Other profile edits are still unsaved.':'Photo saved and read back. Your account also changed elsewhere. Reload saved profile before applying other edits; your draft is unchanged.','success');const hero=host.querySelector('.slsp-hero');if(hero)hero.outerHTML=renderHero();if($('slspAvatarPreview'))$('slspAvatarPreview').innerHTML=photoPreview(read.user);if($('slspRemoveAvatar'))$('slspRemoveAvatar').hidden=false;
    }catch(e){if(valid(epoch,session))status('slspAvatarStatus',errorText(e)+' Check the saved profile before retrying an upload.','error');}
    finally{state.busy.delete('avatar');state.busy.delete('profile-mutation');closeCrop();if(progress&&progress.isConnected)progress.hidden=true;if(button&&button.isConnected)button.disabled=false;if(input.isConnected)input.disabled=false;}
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
    const fields = settings ? ['display_name','username','bio','neighborhood','city','avatar_url','social_links'] : ['is_private','discoverable','allow_messages','show_achievements','share_read_receipts','saved_visibility','visits_visibility'];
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
  const audienceSettings = ['saved_visibility','visits_visibility'];
  function audienceValue(user, key) { return user[key] || (key === 'saved_visibility' ? 'private' : 'public'); }
  function matchesPrivacy(user, payload, minimumRevision) {
    return Number.isSafeInteger(minimumRevision) && minimumRevision > 0 &&
      Number.isSafeInteger(user.profile_revision) && user.profile_revision >= minimumRevision &&
      privacyFlags.every(key => user[key] === payload[key]) && user.allow_messages === payload.allow_messages &&
      audienceSettings.every(key => audienceValue(user, key) === payload[key]);
  }
  function publishProfile(user) {
    if (window.SLAuth && typeof window.SLAuth.noteProfile === 'function') window.SLAuth.noteProfile(user);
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
    if (settings) { privacyFlags.forEach(k => payload[k] = data.has(k)); payload.allow_messages = data.get('allow_messages'); audienceSettings.forEach(k => payload[k] = data.get(k)); }
    else { ['display_name','username','bio','neighborhood','city'].forEach(k => payload[k] = String(data.get(k)||'').trim()); if(form.elements.favorite_neighborhoods)payload.favorite_neighborhoods=String(form.elements.favorite_neighborhoods.value||'').split(',').map(item=>item.trim()).filter(Boolean); if(data.has('remove_avatar'))payload.avatar_url=null; payload.social_links = Object.keys(providers).map(provider => ({provider,url:String(data.get('social_' + provider)||'').trim()})).filter(l => l.url); }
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
      state.user = read.user; state.friendsLoaded = false; publishProfile(read.user); render(); restoreOtherDraft(draft); if (settings) selectTab('settings',false);
      status('slspActionStatus',settings ? 'Privacy settings saved and read back from your account.' : 'Profile saved and read back from your account.','success');
      // A confirmation opened while saving owns focus until the person closes it.
      if(!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'))
        (settings?$('slspSettingsForm').querySelector('[type=submit]'):host.querySelector('[data-action=edit]'))?.focus();
    } catch (e) { if (valid(epoch,session)) status(sid,saved ? (settings ? 'Privacy readback failed to confirm your choices. Your draft is still here. Reload saved settings to verify before making another change.' : 'Profile readback failed to confirm your changes. Your draft is still here. Reload the saved profile to verify before making another change.') : errorText(e),'error'); }
    finally {state.busy.delete(key); state.busy.delete('profile-mutation'); if(form.isConnected){controls.forEach((disabled,el)=>{if(form.contains(el))el.disabled=disabled;});form.removeAttribute('aria-busy');}formLocks.delete(form);}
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
    if(kind==='mute'||kind==='unmute'){
      if(r.success!==true||r[kind==='mute'?'muted_id':'unmuted_id']!==id)return unconfirmed();
      return kind==='mute'?'Muted. Their posts and notifications are hidden from you.':'Mute removed.';
    }
    return unconfirmed();
  }
  async function friendAction(btn) {
    const kind = btn.dataset.action, id = btn.dataset.id, fid = btn.dataset.fid, key = 'person:' + id;
    if (!C().token()) { if(window.SLAuthUI)window.SLAuthUI.open('login'); return; }
    if (state.busy.has(key)) return;
    if (['remove','block','unblock','mute','unmute'].includes(kind) && !window.confirm(kind === 'block' ? 'Block this member? This ends any friendship and prevents contact.' : kind === 'unblock' ? 'Unblock this member? This will not restore the friendship.' : kind === 'mute' ? 'Mute this member? Their posts and notifications are hidden from you. Messaging stays available, and they are not told.' : kind === 'unmute' ? 'Unmute this member?' : 'Remove this friendship or cancel the pending request?')) return;
    const routes = {request:['POST','/friends/request',{user_id:id}],accept:['POST','/friends/accept',{friendship_id:fid}],decline:['POST','/friends/decline',{friendship_id:fid}],remove:['DELETE','/friends/'+encodeURIComponent(id)],block:['POST','/users/'+encodeURIComponent(id)+'/block'],unblock:['DELETE','/users/'+encodeURIComponent(id)+'/block'],mute:['POST','/users/'+encodeURIComponent(id)+'/mute'],unmute:['DELETE','/users/'+encodeURIComponent(id)+'/mute']};
    const route = routes[kind]; if (!route) return;
    const epoch = state.epoch, session = C().token(); state.busy.add(key); btn.disabled=true; status('slspActionStatus','Saving your choice…');
    try { const result=await C().request(route[1],{method:route[0],body:route[2]}); if (!valid(epoch,session))return; const confirmation=confirmedRelationshipMessage(kind,result,id,fid);
      if (kind === 'block' && !state.own) { host.innerHTML = '<section class="slsp-card"><h1>Member blocked</h1><p>They can no longer contact you. You can manage blocked people in privacy settings.</p><a class="slsp-button" href="/profile#settings">Back to your profile</a></section>'; return; }
      if (state.own) { await loadFriends(); if(state.query)await search(); if(kind==='unblock')await loadBlocked(); if(kind==='unmute')await loadMuted(); loadAchievements(); }
      else { const d = await C().request('/users/'+encodeURIComponent(who())); if (!valid(epoch,session))return; state.public=d;state.user=d.user;render(); }
      if(valid(epoch,session))status('slspActionStatus',confirmation,'success');
    } catch (e) { if(valid(epoch,session))status('slspActionStatus',errorText(e),'error'); }
    finally {state.busy.delete(key); if(btn.isConnected)btn.disabled=false;}
  }
  async function report(form) {
    if(state.busy.has('report'))return; const epoch=state.epoch,session=C().token(),data=new FormData(form),button=form.querySelector('button[type=submit]');state.busy.add('report');button.disabled=true;
    try { await C().request('/reports',{method:'POST',body:{target_type:'user',target_id:state.user.id,reason:data.get('reason'),details:data.get('details')}});if(valid(epoch,session))status('slspReportStatus','Report received by the service. No moderation outcome has been decided.','success'); }
    catch(e){if(valid(epoch,session))status('slspReportStatus',errorText(e),'error');}
    finally{state.busy.delete('report');if(button.isConnected)button.disabled=false;}
  }
  async function boot(force) {
    if (!C()) { host.innerHTML='<p class="slsp-status" data-kind="error">The profile service could not initialize. Reload this page.</p>';return; }
    const session=C().token(),identifier=who();if(!force&&state.session===session)return;
    state.session=session;state.epoch++;state.user=null;state.public=null;state.search++;state.query='';state.searchItems=[];state.searchMore=false;state.friendSerial++;state.friendItems=[];state.friendMore=false;state.friendsLoaded=false;state.busy.clear();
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
    if(['request','accept','decline','remove','block','unblock','mute','unmute'].includes(kind)){friendAction(btn);return;}
    if(kind==='edit'){const el=$('slspEdit');el.hidden=false;el.querySelector('input').focus();loadAvatarCapability();loadNeighborhoods();}
    else if(kind==='cancel-edit'){$('slspEdit').hidden=true;const b=host.querySelector('[data-action=edit]');if(b)b.focus();}
    else if(kind==='reload-edit'||kind==='reload-settings'){if(window.confirm('Discard any unsaved draft and reload your saved profile?')){await boot(true);if(kind==='reload-settings')selectTab('settings',false);else if($('slspEdit')){$('slspEdit').hidden=false;$('slspEdit').querySelector('input').focus();loadAvatarCapability();}}}
    else if(kind==='retry-avatar')loadAvatarCapability();
    else if(kind==='change-photo'){const input=$('slspAvatarFile');if(input&&!input.disabled)input.click();}
    else if(kind==='change-cover'){const input=$('slspCoverFile');if(input&&!input.disabled)input.click();}
    else if(kind==='upload-avatar'||kind==='confirm-photo')uploadAvatar(btn);
    else if(kind==='reload')boot(true);
    else if(kind==='achievements')loadAchievements();
    else if(kind==='loyalty')loadLoyalty();
    else if(kind==='friends'){
      const epoch=state.epoch,session=C().token();
      status('slspActionStatus','');await loadFriends();
      if(valid(epoch,session)&&state.query)await search();
    }
    else if(kind==='friends-more')loadFriends(true);
    else if(kind==='search')search();
    else if(kind==='search-more')search(true);
    else if(kind==='blocked')loadBlocked();
    else if(kind==='muted')loadMuted();
    else if(kind==='report'){$('slspReport').hidden=false;$('slspReport').querySelector('select').focus();}
    else if(kind==='cancel-report'){$('slspReport').hidden=true;host.querySelector('[data-action=report]').focus();}
  });
  host.addEventListener('submit',event=>{const form=event.target;if(!['slspEditForm','slspSettingsForm','slspSearchForm','slspReportForm','slspRanksForm'].includes(form.id))return;event.preventDefault();if(form.id==='slspSearchForm')search();else if(form.id==='slspReportForm')report(form);else if(form.id==='slspRanksForm')saveRankVisibility(form);else saveProfile(form,form.id==='slspSettingsForm');});
  host.addEventListener('input',event=>{if(event.target.id==='slspSearchInput'){state.search++;state.query='';const target=$('slspSearchResults');if(target)target.innerHTML='<p class="slsp-muted slsp-small">Press Search to find members.</p>';}});
  host.addEventListener('error',event=>{const img=event.target;if(!img.matches||!img.matches('img.slsp-avatar'))return;const fallback=document.createElement('span');fallback.className=img.className;fallback.textContent=img.dataset.initial||'S';fallback.setAttribute('aria-hidden','true');img.replaceWith(fallback);},true);
  host.addEventListener('keydown',event=>{if(event.target.matches('[role=tab]')&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const tabs=[...host.querySelectorAll('[role=tab]')],i=tabs.indexOf(event.target),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(i+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;selectTab(tabs[next].dataset.tab,true);tabs[next].focus();}if(event.key==='Escape'){const edit=$('slspEdit'),rep=$('slspReport');if(edit&&!edit.hidden){edit.hidden=true;host.querySelector('[data-action=edit]').focus();}else if(rep&&!rep.hidden){rep.hidden=true;host.querySelector('[data-action=report]').focus();}}});
  window.addEventListener('popstate',()=>selectTab(location.hash.slice(1),false));
  window.addEventListener('hashchange',()=>selectTab(location.hash.slice(1),false));
  ['sl-auth-change','sl-auth-changed'].forEach(type=>{window.addEventListener(type,()=>boot(false));document.addEventListener(type,()=>boot(false));});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>boot(false),{once:true});else boot(false);
})();
