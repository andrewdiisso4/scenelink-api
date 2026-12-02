/* Explicit simulated conversation. Real venue results are loaded only after Apply. */
(function(){
  'use strict';
  const C=window.SLConnected;if(!C)return;const E=C.esc;
  const cuisines=['Italian','Japanese','Mexican','Seafood','French','Indian','Thai','Chinese','Spanish','Mediterranean','Steakhouse'];
  const neighborhoods=['North End','Back Bay','South Boston','South End','Seaport','Downtown','Cambridge','Somerville','Brookline','Dorchester','Roslindale','Quincy'];
  function interpret(text,previous){
    const q=String(text||'').trim().toLowerCase(),f=Object.assign({type:'all',cuisine:'',neighborhood:'',vibe:'',price_level:'',features:''},previous||{}),found=[];
    if(/^(?:please\s+)?(?:start over|clear(?: all)?(?: filters)?|reset(?: all)?(?: filters)?)[.!]?$/.test(q))return {filters:{type:'all',cuisine:'',neighborhood:'',vibe:'',price_level:'',features:''},found:['a fresh search']};
    // This preview only supports positive filters. Do not turn exclusions into
    // the exact feature or place a person asked to avoid. 'No budget' is the
    // explicit supported exception: it clears a price restriction.
    const constraints=q.replace(/\bno\s+budget\b/g,'any price');
    if(/\b(?:no|not|without|except|exclude|excluding|avoid|avoiding|skip|minus|remove|clear|reset|neither|nor|only)\b|\b(?:don[’']?t|isn[’']?t|aren[’']?t|can[’']?t|instead of|rather than)\b/.test(constraints)){
      return {filters:f,found:[],clarification:'This simulated preview cannot apply exclusions or removals. Tell me the places and features you want, or ask live Concierge to handle the full request. Your last suggested filters have not changed.'};
    }
    cuisines.forEach(s=>{if(q.includes(s.toLowerCase())){f.cuisine=s.toLowerCase();found.push(s+' cuisine');}});
    neighborhoods.forEach(s=>{if(q.includes(s.toLowerCase())){f.neighborhood=s;found.push(s);}});
    if(/\bsouthie\b/.test(q)){f.neighborhood='South Boston';found.push('South Boston');}
    const type=/\b(nightclub|dancing)\b/.test(q)?'nightclub':/\b(cocktails?|cocktail bar)\b/.test(q)?'cocktail_bar':/\b(brewery|breweries)\b/.test(q)?'brewery':/\b(cafe|coffee)\b/.test(q)?'cafe':/\b(bar|bars)\b/.test(q)?'bar':/\b(dinner|restaurant|restaurants|brunch)\b/.test(q)?'restaurant':'';
    if(type){f.type=type;found.push(type.replace(/_/g,' '));}
    const vibe=/\b(romantic|date night)\b/.test(q)?'romantic':/\b(chill|relaxed)\b/.test(q)?'chill':/\b(casual)\b/.test(q)?'casual':/\b(lively|energetic)\b/.test(q)?'lively':/\b(upscale|fancy)\b/.test(q)?'upscale':'';
    if(vibe){f.vibe=vibe;found.push(vibe+' vibe');}
    if(/\b(any price|no\s+budget|any budget)\b/.test(q)){f.price_level='';found.push('any price');}
    else if(/\b(budget|cheap|affordable)\b/.test(q)){f.price_level='1';found.push('$ price');}
    else if(/\b(moderate|midrange)\b/.test(q)){f.price_level='2';found.push('$$ price');}
    const features=[];if(/\blive music\b/.test(q))features.push('Live Music');if(/\b(outdoor|patio)\b/.test(q))features.push('Outdoor Seating');if(/\brooftop\b/.test(q)){f.type='rooftop_bar';found.push('rooftop bar');}
    if(features.length){
      const combined=String(f.features||'').split(',').map(s=>s.trim()).filter(Boolean);
      features.forEach(feature=>{if(!combined.some(existing=>existing.toLowerCase()===feature.toLowerCase()))combined.push(feature);});
      f.features=combined.join(', ');found.push(...features);
    }
    return {filters:f,found};
  }
  let overlay=null,previousFocus,previousOverflow='',timer,filters={},count=0;
  function close(){clearTimeout(timer);if(!overlay)return;overlay.remove();overlay=null;document.body.style.overflow=previousOverflow;document.body.classList.remove('sl-assistant-open');if(previousFocus?.isConnected)previousFocus.focus();}
  function open(button){
    if(overlay)return;window.dispatchEvent(new CustomEvent('sl:explicit-modal'));previousFocus=button||document.activeElement;previousOverflow=document.body.style.overflow;
    filters={};count=0;overlay=document.createElement('div');overlay.className='sl-assistant-overlay';
    overlay.innerHTML='<section class="sl-assistant-dialog" role="dialog" aria-modal="true" aria-labelledby="slAssistantTitle"><div class="sl-assistant-heading"><div><p class="sl-eyebrow">AI conversation preview</p><h2 id="slAssistantTitle">What kind of night?</h2></div><button type="button" data-assistant-close aria-label="Close conversation preview">Close</button></div><p class="sl-assistant-disclosure">Simulated responses · This preview turns your words into suggested filters. It does not contact an AI model or confirm live availability.</p><div class="sl-assistant-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Simulated conversation"><div class="sl-assistant-message"><strong>SceneLink preview</strong><p>Tell me a cuisine, neighborhood, vibe or feature. We’ll turn it into a search you can refine.</p></div></div><div class="sl-assistant-prompts" aria-label="Try a sample prompt"><button type="button" data-sample="Italian date night in the North End">Italian date night</button><button type="button" data-sample="Live music and cocktails in Cambridge">Music &amp; cocktails</button><button type="button" data-sample="A casual group dinner in the Seaport">Group dinner</button></div><form data-assistant-form><label for="slAssistantInput">Describe your night</label><div><input id="slAssistantInput" maxlength="160" autocomplete="off" required placeholder="A relaxed dinner with outdoor seating…"><button type="submit">Send</button></div></form><p class="sl-assistant-status" role="status"></p><div class="sl-assistant-next" hidden><button type="button" data-assistant-apply>Apply suggested filters</button><button type="button" class="sl-secondary" data-assistant-live>Ask live Concierge</button></div></section>';
    document.body.appendChild(overlay);document.body.style.overflow='hidden';document.body.classList.add('sl-assistant-open');
    const own=overlay,input=own.querySelector('input'),log=own.querySelector('[role="log"]'),status=own.querySelector('.sl-assistant-status'),next=own.querySelector('.sl-assistant-next'),send=own.querySelector('[type="submit"]'),apply=own.querySelector('[data-assistant-apply]');let canApply=false;input.focus();
    function add(label,text,user){const msg=document.createElement('div');msg.className='sl-assistant-message'+(user?' sl-assistant-user':'');msg.innerHTML='<strong>'+E(label)+'</strong><p>'+E(text)+'</p>';log.appendChild(msg);if(log.children.length>13)log.children[1].remove();msg.scrollIntoView?.({block:'nearest',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}
    function submit(text){
      text=String(text||'').trim().slice(0,160);if(!text||send.disabled)return;count++;add('You',text,true);input.value='';send.disabled=true;canApply=false;status.textContent='Preparing a simulated suggestion…';next.hidden=true;
      timer=setTimeout(()=>{if(overlay!==own)return;const result=interpret(text,filters);filters=result.filters;
        const chosen=[filters.cuisine,filters.neighborhood,filters.vibe,filters.price_level?'$'.repeat(Number(filters.price_level)):'',filters.features,filters.type!=='all'?filters.type.replace(/_/g,' '):''].filter(Boolean);
        add('SceneLink preview',result.clarification|| (result.found.length?'Suggested search: '+(chosen.join(' · ')||'all venues')+'. Apply it to browse matching catalog listings, then save a place or start a private plan.':'Try a cuisine such as Italian, a neighborhood such as Back Bay, or a feature such as live music. The live Concierge can handle more detailed requests.'),false);
        status.textContent='Simulated response. Filters use listed venue details; availability is not confirmed.';send.disabled=false;canApply=!result.clarification&&result.found.length>0;apply.hidden=!canApply;next.hidden=!canApply&&!result.clarification;input.focus();
      },window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?0:450);
    }
    own.querySelector('form').onsubmit=e=>{e.preventDefault();submit(input.value);};
    own.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-assistant-close'))close();else if(b.dataset.sample)submit(b.dataset.sample);else if(b.hasAttribute('data-assistant-apply')){if(!canApply)return;const f=Object.assign({},filters);close();window.__slExploreData?.setFilters?.(f);const target=document.getElementById('slSearchInput');if(target)target.focus();}else if(b.hasAttribute('data-assistant-live')){const prompt=Array.from(log.querySelectorAll('.sl-assistant-user p')).map(p=>p.textContent).join('. ').slice(0,500);close();const launch=document.createElement('button');launch.hidden=true;launch.dataset.slConcierge=prompt||'Help me plan a night in Boston';document.body.appendChild(launch);launch.click();launch.remove();}});
    own.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}if(e.key==='Tab'){const all=Array.from(own.querySelectorAll('button:not([disabled]),input')).filter(el=>!el.closest('[hidden]'));if(e.shiftKey&&document.activeElement===all[0]){e.preventDefault();all.at(-1).focus();}else if(!e.shiftKey&&document.activeElement===all.at(-1)){e.preventDefault();all[0].focus();}}});
  }
  document.addEventListener('click',e=>{const b=e.target.closest('[data-open-assistant-preview]');if(b){e.preventDefault();open(b);}});
  window.addEventListener('pagehide',close);
  window.SLExploreAssistant={interpret,close};
})();
