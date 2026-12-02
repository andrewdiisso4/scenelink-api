/* Provider facts are fetched only on request and never mixed with imported ratings. */
(function () {
  'use strict';
  const C=window.SLConnected;if(!C)return;const E=C.esc;
  let modal=null,serial=0,opener=null,overflow='',inert=[];
  function raw(v){return v && (v.raw || v) || {};}
  function external(value){const safe=C.safeUrl(value);if(!safe)return null;const u=new URL(safe);return !u.port && u.hostname.includes('.') && !/^(?:\d+\.){3}\d+$/.test(u.hostname) && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(u.hostname) ? safe:null;}
  function googleSource(value){
    const safe=external(value);if(!safe)return null;const u=new URL(safe);
    if(u.hostname==='www.google.com'&&/^\/maps(?:\/|$)/.test(u.pathname))return safe;
    if(u.hostname==='maps.google.com'&&(u.pathname==='/'&&/^\d+$/.test(u.searchParams.get('cid') || '')||/^\/maps(?:\/|$)/.test(u.pathname)))return safe;
    if(u.hostname==='maps.app.goo.gl'&&/^\/[A-Za-z0-9_-]+\/?$/.test(u.pathname))return safe;
    return null;
  }
  function ratingHTML(value){const v=raw(value);return v.venue_available!==false && v.is_active!==false && v.google_rating?.status==='available' && v.google_rating.source==='google_maps' && v.id ? '<button type="button" class="sl-proof-rating" data-google-rating="'+E(v.id)+'" data-google-name="'+E(v.name)+'">Google rating</button>':'';}
  function bookingHTML(value){
    const v=raw(value),b=v.booking||{},url=b.status==='external_link'?external(b.url):null;if(!url||v.venue_available===false||v.is_active===false)return '';
    const host=new URL(url).hostname.replace(/^www\./,'');
    const provider=/(^|\.)resy\.com$/.test(host)?'Resy':/(^|\.)opentable\.com$/.test(host)?'OpenTable':host;
    return '<a class="sl-proof-booking" href="'+E(url)+'" target="_blank" rel="noopener noreferrer" aria-label="Check reservations at '+E(v.name)+' on '+E(provider)+' (opens external site)">Check reservations <span>on '+E(provider)+'</span></a>';
  }
  function close(){
    serial++;if(!modal)return;modal.remove();modal=null;document.body.classList.remove('sl-proof-open');document.body.style.overflow=overflow;
    inert.forEach(([el,had])=>{if(!had)el.removeAttribute('inert');});inert=[];
    if(opener?.isConnected)opener.focus();
  }
  async function open(id,name,button){
    close();window.dispatchEvent(new CustomEvent('sl:explicit-modal'));opener=button||document.activeElement;overflow=document.body.style.overflow;
    modal=document.createElement('div');modal.className='sl-proof-overlay';
    modal.innerHTML='<section class="sl-proof-dialog" role="dialog" aria-modal="true" aria-labelledby="slProofTitle"><button type="button" class="sl-secondary" data-proof-close>Back to venue</button><p class="sl-eyebrow">Provider rating</p><h2 id="slProofTitle">'+E(name||'Google rating')+'</h2><div data-proof-body role="status">Loading the current Google rating…</div><p class="sl-proof-note">A rating summarizes reviews. It does not establish opening hours or booking availability.</p></section>';
    Array.from(document.body.children).forEach(el=>{inert.push([el,el.hasAttribute('inert')]);el.setAttribute('inert','');});
    document.body.appendChild(modal);document.body.classList.add('sl-proof-open');document.body.style.overflow='hidden';
    modal.querySelector('[data-proof-close]').focus();
    modal.addEventListener('click',e=>{if(e.target.closest('[data-proof-close]'))close();});
    modal.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return;}
      if(e.key==='Tab'){const controls=Array.from(modal.querySelectorAll('button:not([disabled]),a[href]'));const first=controls[0],last=controls.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}
    });
    const own=modal,seq=++serial;
    let loading=false;
    async function load(){
      if(loading||modal!==own||seq!==serial)return;loading=true;
      const body=own.querySelector('[data-proof-body]');body.textContent='Loading the current Google rating…';
      try{
        const d=await C.request('/venues/'+encodeURIComponent(id)+'/google-rating');if(modal!==own||seq!==serial)return;
        const url=googleSource(d.source_url);
        if(d.venue_id!==id||d.source!=='google_maps'||!url)throw new Error('The provider rating could not be verified.');
        if(d.status==='unrated'){body.innerHTML='<p>No rating is available for this place on Google Maps.</p>';return;}
        if(d.status!=='available'||typeof d.name!=='string'||!d.name.trim()||typeof d.address!=='string'||!d.address.trim()||typeof d.rating!=='number'||!Number.isFinite(d.rating)||d.rating<1||d.rating>5||!Number.isSafeInteger(d.review_count)||d.review_count<1)throw new Error('The provider rating could not be verified.');
        if(d.attributions!==undefined&&(!Array.isArray(d.attributions)||d.attributions.length>20||d.attributions.some(a=>!a||typeof a.name!=='string'||!a.name.trim()||a.name.length>200||!external(a.url))))throw new Error('The provider attribution could not be verified.');
        const percent=Math.max(0,Math.min(100,d.rating/5*100));
        body.innerHTML='<div class="sl-google-result"><strong>'+E(d.name)+'</strong><p>'+E(d.address)+'</p><div class="sl-google-stars" role="img" aria-label="'+E(d.rating)+' out of 5 stars"><span aria-hidden="true">★★★★★</span><span aria-hidden="true" style="width:'+percent+'%">★★★★★</span></div><p><strong>'+E(d.rating.toFixed(1))+'</strong> · '+E(d.review_count.toLocaleString())+' Google reviews</p><a href="'+E(url)+'" target="_blank" rel="noopener noreferrer">Read reviews on <span class="sl-google-attribution" translate="no">Google Maps</span></a>'+((d.attributions||[]).filter(a=>a&&a.name&&external(a.url)).map(a=>'<p class="sl-proof-credit"><a href="'+E(external(a.url))+'" target="_blank" rel="noopener noreferrer">'+E(a.name)+'</a></p>').join(''))+'</div>';
      }catch(error){if(modal!==own||seq!==serial)return;body.innerHTML='<p>'+E(error.message)+'</p><button type="button" data-proof-retry>Retry Google rating</button>';body.querySelector('button').onclick=load;}finally{loading=false;}
    }
    load();
  }
  function mount(){/* One delegated listener serves cards added by pagination. */}
  document.addEventListener('click',e=>{const b=e.target.closest('[data-google-rating]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();open(b.dataset.googleRating,b.dataset.googleName,b);},true);
  window.addEventListener('pagehide',close);
  window.SLVenueProof={ratingHTML,bookingHTML,mount,close};
})();
