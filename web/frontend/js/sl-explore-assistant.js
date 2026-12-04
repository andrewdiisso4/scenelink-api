/* Explicit, catalog-grounded AI search. Prompts and refinements stay in this tab. */
(function () {
  'use strict';
  const C = window.SLConnected;
  if (!C) return;
  const E = C.esc;
  let dialog = null, serial = 0, pending = null, context = null, history = [];
  let capability = 'unknown', capabilitySerial = 0, owner = identity();
  let authGenerationObserved = owner.generation !== null;
  function identity() {
    return {token:C.token(), generation:window.SLAuth?.accountSessionGeneration?.() ?? null};
  }
  function same(a, b) { return a.token === b.token && a.generation === b.generation; }
  function engine() { return window.__slExploreData; }
  function cancelRequest() {
    serial++;
    if (pending) { pending.controller.abort(); clearTimeout(pending.timer); }
    pending = null;
  }
  function close(options) {
    const own = dialog;
    if (!own) return;
    const wasPending = !!pending;
    cancelRequest(); dialog = null; own.element.remove();
    document.body.style.overflow = own.overflow;
    document.body.classList.remove('sl-assistant-open');
    if (own.previousFocus?.isConnected) own.previousFocus.focus();
    if (wasPending && options?.restore !== false) engine()?.restoreDirectory?.();
  }
  function reset(options) {
    cancelRequest(); context = null; history = []; capabilitySerial++;
    close({restore:false});
    if (options?.restore && engine()?.restoreDirectory) engine().restoreDirectory();
  }
  function checkIdentity(force) {
    const next = identity();
    // The later deferred auth bundle installs generation 0 without a guest
    // readiness event. This initial installation is not an account switch.
    const initialAuth = !authGenerationObserved && owner.generation === null && next.generation === 0 &&
      owner.token === next.token && !pending && !context && history.length === 0;
    if (next.generation !== null) authGenerationObserved = true;
    if (!force && initialAuth) {
      owner = next;
      if (dialog) capabilities(dialog); // A new GET owns this identity; the old reply stays discarded.
      return;
    }
    if (force || !same(owner, next)) { owner = next; reset({restore:true}); }
  }
  function owns(own, request) {
    return dialog === own && own.element.isConnected && request.serial === serial && same(request.owner, identity());
  }
  function message(own, label, text, user) {
    const item = document.createElement('div');
    item.className = 'sl-assistant-message' + (user ? ' sl-assistant-user' : '');
    item.innerHTML = '<strong>' + E(label) + '</strong><p>' + E(text) + '</p>';
    own.log.appendChild(item);
    while (own.log.children.length > 12) own.log.firstElementChild.remove();
    item.scrollIntoView?.({block:'nearest',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  }
  function updateControls(own) {
    if (dialog !== own) return;
    const busy = !!pending;
    own.send.disabled = busy || capability === 'disabled' || capability === 'checking';
    own.send.textContent = busy ? 'Searching…' : context ? 'Refine with AI' : 'Search with AI';
    own.element.querySelector('[data-ai-start-over]').disabled = busy || !context && history.length === 0;
    own.element.querySelector('[data-ai-check]').hidden = capability !== 'disabled' && capability !== 'unknown';
    own.element.querySelector('[data-ai-check]').disabled = busy;
    own.element.querySelector('[data-ai-results]').hidden = engine()?.getSearchMode?.() !== 'ai' || busy || engine()?.getStatus?.().error;
    own.element.querySelector('[data-ai-context]').textContent = context ? 'Refining the current catalog search. Choose Start over for a new request.' : 'A new catalog search. Your manual filters are included.';
  }
  function historyButtons(own) {
    const host = own.element.querySelector('[data-ai-history]');
    host.innerHTML = history.length ? '<span>Recent prompts in this tab</span>' + history.slice(-4).map((entry,index) => '<button type="button" data-ai-history-index="' + (history.length - Math.min(history.length,4) + index) + '">' + E(entry.query) + '</button>').join('') : '';
    host.hidden = history.length === 0;
  }
  async function capabilities(own) {
    if (dialog !== own || !own.element.isConnected || pending) return;
    if (!same(owner,identity())) { checkIdentity(); return; }
    const request = ++capabilitySerial, requestOwner = identity();
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000);
    capability = 'checking'; own.status.textContent = 'Checking AI availability…'; updateControls(own);
    function ownsCapability() {
      if (dialog !== own || request !== capabilitySerial) return false;
      if (!same(requestOwner,identity())) { checkIdentity(); return false; }
      return true;
    }
    try {
      const response = await fetch('/api/venues/ai-search/capabilities', {headers:{Accept:'application/json'},credentials:'omit',cache:'no-store',signal:controller.signal});
      const data = await response.json();
      if (!ownsCapability()) return;
      capability = response.ok && data.enabled === true ? 'ready' : response.ok && data.enabled === false ? 'disabled' : 'unknown';
      if (!pending) own.status.textContent = capability === 'disabled' ? 'AI search is not enabled on this service. You can still use the directory and manual filters.' : capability === 'unknown' ? 'AI availability could not be checked. You can explicitly retry a search.' : 'Ready. Nothing is sent until you choose Search with AI.';
    } catch (_) {
      if (ownsCapability()) { capability = 'unknown'; if (!pending) own.status.textContent = 'AI availability could not be checked. You can explicitly retry a search.'; }
    } finally { clearTimeout(timer); updateControls(own); }
  }
  function safeFailure(status, code) {
    if (status === 400) return 'This request could not be matched to supported catalog filters. Adjust the manual filters or simplify your prompt, then retry.';
    if (code === 'EMAIL_VERIFICATION_REQUIRED') return 'Verify your email before using AI search with this account. Directory search is still available.';
    if (status === 401) return 'Your session changed or expired. Sign in again, or continue with public directory search.';
    if (status === 429) return 'AI search is busy. Wait a moment before trying again; directory search is available now.';
    if (status === 408) return 'AI search timed out. Retry explicitly, or return to the directory.';
    if (code === 'VENUE_AI_UNAVAILABLE' || status === 503) return 'AI search is unavailable on this service right now. No simulated or substitute AI results are shown.';
    return 'AI search could not confirm a complete response. Retry, or use the directory and manual filters.';
  }
  async function submit(own, value) {
    checkIdentity();
    const query = String(value || '').trim();
    if (dialog !== own || pending || capability === 'disabled' || capability === 'checking' || !query) return;
    if (query.length > 400) { own.status.textContent = 'Keep your request to 400 characters or fewer.'; return; }
    const api = engine();
    if (!api?.beginAISearch) { own.status.textContent = 'Explore is still loading. Try again in a moment.'; return; }
    const body = {query,ai:true,filters:api.getAIFilters?.() || {}};
    if (context) body.context = context;
    const request = {serial:++serial,owner:identity(),epoch:window.SLAuth?.sessionEpoch?.(),controller:new AbortController()};
    request.timer = setTimeout(() => request.controller.abort(), 25000);
    request.ticket = api.beginAISearch(query); pending = request;
    message(own,'You',query,true); own.input.value = ''; own.status.textContent = 'Searching the SceneLink catalog with AI…'; updateControls(own);
    try {
      const headers = {Accept:'application/json','Content-Type':'application/json'};
      if (request.owner.token) headers.Authorization = 'Bearer ' + request.owner.token;
      const response = await fetch('/api/venues/ai-search', {method:'POST',headers,credentials:'omit',cache:'no-store',signal:request.controller.signal,body:JSON.stringify(body)});
      let data;
      try { data = await response.json(); } catch (_) { data = null; }
      if (!same(request.owner,identity())) { checkIdentity(); return; }
      if (!owns(own,request)) return;
      if (request.owner.token && window.SLAuth?.isSessionRejection?.('/venues/ai-search','POST',response.status,data)) {
        window.SLAuth.invalidateSession?.(request.owner.token,request.epoch);
        if (!owns(own,request)) return;
      }
      if (!response.ok || !data || data.ok !== true) throw Object.assign(new Error('AI search failed'), {status:response.status,code:data?.code});
      if (!api.completeAISearch(request.ticket,data)) return;
      // Roundtrip only bounded structured refinement. Visible history is never sent.
      context = data.refinement && typeof data.refinement === 'object' && !Array.isArray(data.refinement) ? JSON.parse(JSON.stringify(data.refinement)) : null;
      history.push({query,mode:data.mode,count:data.venues.length}); if (history.length > 8) history.shift();
      const limitations = Array.isArray(data.limitations) ? data.limitations.filter(s => typeof s === 'string').join(' ') : '';
      message(own,data.mode === 'clarify' ? 'AI clarification' : 'AI-ranked catalog results',data.mode === 'clarify' ? String(data.message || 'What else would help narrow your search?') : data.venues.length + ' matching catalog venues are ready in the list and on the map where coordinates are supplied. ' + limitations,false);
      own.status.textContent = data.mode === 'clarify' ? 'No venue matches have been presented. Add the requested detail to continue.' : 'Results come from SceneLink catalog records. Confirm current hours and availability with the venue.';
      historyButtons(own);
    } catch (error) {
      if (!same(request.owner,identity())) { checkIdentity(); return; }
      if (!owns(own,request)) return;
      const text = safeFailure(error.name === 'AbortError' ? 408 : error.status,error.code);
      api.failAISearch(request.ticket,text); message(own,'AI search unavailable',text,false);
      own.status.textContent = text; own.input.value = query;
    } finally {
      clearTimeout(request.timer);
      if (owns(own,request)) { pending = null; updateControls(own); own.input.focus(); }
    }
  }
  function open(button) {
    checkIdentity();
    engine()?.pauseDirectorySearch?.();
    if (dialog) { dialog.input.focus(); return; }
    window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
    const element = document.createElement('div'); element.className = 'sl-assistant-overlay';
    element.innerHTML = '<section class="sl-assistant-dialog" role="dialog" aria-modal="true" aria-labelledby="slAssistantTitle"><div class="sl-assistant-heading"><div><p class="sl-eyebrow">Search the real catalog</p><h2 id="slAssistantTitle">Describe your next night.</h2></div><button type="button" data-assistant-close aria-label="Close AI search">Close</button></div><p class="sl-assistant-disclosure" id="slAISearchDisclosure">Choosing Search with AI sends this prompt, your selected filters and any prior structured refinement to OpenAI to search SceneLink’s venue catalog. Your profile, messages and device location are not included. Results do not confirm opening hours, bookings or live availability.</p><div class="sl-assistant-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="AI search conversation"></div><div class="sl-assistant-prompts" aria-label="Draft a search"><button type="button" data-sample="Italian dinner in the North End">Italian dinner</button><button type="button" data-sample="Live music and cocktails in Cambridge">Music &amp; cocktails</button><button type="button" data-sample="A casual group dinner in the Seaport">Group dinner</button></div><div class="sl-ai-history" data-ai-history hidden></div><form data-assistant-form data-sl-search-owner="page" data-sl-ai-search-owner="explore"><label for="slAssistantInput">What are you looking for?</label><p class="sl-ai-context" data-ai-context></p><div><textarea id="slAssistantInput" rows="2" maxlength="400" autocomplete="off" required aria-describedby="slAISearchDisclosure" placeholder="A relaxed dinner with outdoor seating…"></textarea><button type="submit">Search with AI</button></div></form><p class="sl-assistant-status" role="status"></p><div class="sl-assistant-next"><button type="button" data-ai-results hidden>View matching venues</button><button type="button" class="sl-secondary" data-ai-start-over>Start over</button><button type="button" class="sl-secondary" data-ai-check hidden>Check AI availability</button></div></section>';
    const own = {element,previousFocus:button || document.activeElement,overflow:document.body.style.overflow};
    own.input=element.querySelector('textarea');own.log=element.querySelector('[role="log"]');own.status=element.querySelector('.sl-assistant-status');own.send=element.querySelector('[type="submit"]');
    dialog=own;document.body.appendChild(element);document.body.style.overflow='hidden';document.body.classList.add('sl-assistant-open');
    message(own,'SceneLink AI search',context ? 'Refine your current results, or start a new search. Your recent prompts stay only in this tab.' : 'Describe a venue, neighborhood or experience. AI interprets your request against real SceneLink catalog records.',false);
    if (!context) own.input.value = document.getElementById('slSearchInput')?.value || '';
    historyButtons(own);updateControls(own);own.input.focus();capabilities(own);
    element.querySelector('form').onsubmit = event => { event.preventDefault(); submit(own,own.input.value); };
    element.addEventListener('click',event => {
      const button=event.target.closest('button'); if(!button)return;
      if(button.hasAttribute('data-assistant-close'))close();
      else if(button.dataset.sample){own.input.value=button.dataset.sample;own.input.focus();}
      else if(button.hasAttribute('data-ai-history-index')){const entry=history[Number(button.dataset.aiHistoryIndex)];if(entry){own.input.value=entry.query;own.input.focus();}}
      else if(button.hasAttribute('data-ai-check'))capabilities(own);
      else if(button.hasAttribute('data-ai-start-over')&&!pending){context=null;history=[];own.log.replaceChildren();own.input.value='';historyButtons(own);updateControls(own);own.status.textContent='New search. Nothing is sent until you submit.';own.input.focus();}
      else if(button.hasAttribute('data-ai-results')){close({restore:false});document.querySelector('.sl-view-btn[data-view="list"]')?.click();document.getElementById('slListCount')?.focus();}
    });
    element.addEventListener('keydown',event => {
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}
      if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&event.target===own.input){event.preventDefault();submit(own,own.input.value);}
      if(event.key==='Tab'){
        const items=Array.from(element.querySelectorAll('button:not([disabled]),textarea')).filter(el=>!el.closest('[hidden]'));
        if(event.shiftKey&&document.activeElement===items[0]){event.preventDefault();items.at(-1)?.focus();}
        else if(!event.shiftKey&&document.activeElement===items.at(-1)){event.preventDefault();items[0]?.focus();}
      }
    });
  }
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-open-ai-search],a[data-sl-real-ai-link]');if(!button)return;
    if(button.tagName==='A'){
      if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||button.hasAttribute('download')||button.target&&button.target!=='_self')return;
      const target=new URL(button.href,location.href);
      if(target.origin!==location.origin||!/^\/explore(?:\.html)?\/?$/.test(target.pathname)||target.searchParams.get('ai')!=='1')return;
    }
    event.preventDefault();open(button);
  });
  function openDeepLink(){
    const url=new URL(location.href);if(url.searchParams.get('ai')!=='1')return;
    // A navigation entry opens the disclosure, never submits or persists a prompt.
    url.searchParams.delete('ai');window.history.replaceState(window.history.state,'',url);
    open(document.querySelector('[data-open-ai-search]'));
  }
  // "interactive" includes earlier deferred scripts, before auth is installed.
  if(document.readyState==='complete')openDeepLink();
  else {
    const ready=()=>{document.removeEventListener('DOMContentLoaded',ready);window.removeEventListener('load',ready);openDeepLink();};
    document.addEventListener('DOMContentLoaded',ready,{once:true});
    window.addEventListener('load',ready,{once:true});
  }
  window.addEventListener('sl-explore-mode-changed',event=>{if(event.detail?.mode==='directory')reset();});
  window.addEventListener('sl-auth-changed',()=>checkIdentity());
  window.addEventListener('sl-auth-ready',()=>checkIdentity());
  window.addEventListener('storage',event=>{if(event.key===null||event.key==='sl_jwt_token')checkIdentity(event.key===null);});
  window.addEventListener('pagehide',()=>reset());
  window.SLExploreAssistant={open,close,reset};
})();
