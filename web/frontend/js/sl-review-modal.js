/* Verified review writes. Private drafts stay in their owning account/dialog. */
(function(){
  'use strict';
  if(window.__SL_REVIEW_MODAL__)return;window.__SL_REVIEW_MODAL__=true;
  const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const labels=['','Poor','Fair','Good','Great','Excellent'];
  let active=null;
  function owner(){
    let token='',user=null;
    try{token=window.SLAuth?.token?.()||window.SLApi?.getToken?.()||'';user=window.SLAuth?.user?.();}catch(_){}
    return{token,id:typeof user?.id==='string'?user.id.toLowerCase():'',generation:window.SLAuth?.accountSessionGeneration?.()??window.SLAuth?.sessionEpoch?.()??null};
  }
  function same(a,b){return a.token===b.token&&a.id===b.id&&a.generation===b.generation;}
  function current(ctx){return active===ctx&&!ctx.closed&&same(ctx.owner,owner());}
  function toast(text,kind){if(window.SLToast)window.SLToast(text,2800,kind||'success');}
  function changed(){if(active&&!current(active))close(active);}
  for(const event of ['sl-auth-changed','sl-auth-change','sl-auth-ready']){
    window.addEventListener(event,changed);document.addEventListener(event,changed);
  }
  window.addEventListener('storage',event=>{if(event.key===null||event.key==='sl_jwt_token'||event.key==='sl_user_cache')changed();});
  for(const event of ['pagehide','popstate','sl:explicit-modal'])window.addEventListener(event,()=>{if(active)close(active);});
  function id(){
    if(window.crypto?.randomUUID)return window.crypto.randomUUID();
    if(!window.crypto?.getRandomValues)throw Error('Secure review requests are unavailable in this browser.');
    const b=window.crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
    const s=Array.from(b,v=>v.toString(16).padStart(2,'0')).join('');return s.slice(0,8)+'-'+s.slice(8,12)+'-'+s.slice(12,16)+'-'+s.slice(16,20)+'-'+s.slice(20);
  }
  function style(){
    if(document.getElementById('sl-review-style'))return;
    const el=document.createElement('style');el.id='sl-review-style';el.textContent=[
      '#slReviewModal{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.78)}',
      '#slReviewModal .sl-review-panel{box-sizing:border-box;width:100%;max-width:480px;max-height:90vh;overflow:auto;background:#11151b;color:#f5f2eb;border:1px solid #373b43;border-radius:18px;padding:24px;font-family:inherit}',
      '#slReviewModal .sl-review-heading{display:flex;gap:20px;align-items:center;justify-content:space-between}#slReviewModal h2{font-size:23px;line-height:1.2;margin:0}',
      '#slReviewModal button{font:inherit;min-height:44px;padding:10px 16px;cursor:pointer;border:1px solid #4a4e57;border-radius:10px;background:#212630;color:inherit}',
      '#slReviewModal button:disabled{opacity:.5;cursor:default}#slReviewModal button:focus-visible,#slReviewModal textarea:focus-visible{outline:3px solid #f3cd68;outline-offset:3px}',
      '#slReviewModal .sl-review-close{font-size:22px;padding:4px 12px}#slReviewVenueLabel{font-size:14px;line-height:1.5;color:#c4c8d0;margin:18px 0}',
      '#slReviewModal fieldset{border:0;padding:0;margin:0 0 18px}#slReviewModal legend{font-size:15px;font-weight:600;margin-bottom:8px}',
      '#slReviewModal .sl-rating-stars{display:flex;gap:8px;justify-content:center}#slReviewModal .sl-rating-stars label{position:relative;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;min-width:44px;min-height:48px}',
      '#slReviewModal .sl-rating-stars input{position:absolute;opacity:0;width:1px;height:1px}#slReviewModal .sl-rating-stars span[aria-hidden]{font-size:34px;color:#686b72;line-height:1.3}',
      '#slReviewModal .sl-rating-stars label.active span[aria-hidden]{color:#f3cd68}#slReviewModal .sl-rating-stars input:focus-visible+span{outline:3px solid #f3cd68;outline-offset:3px;border-radius:4px}',
      '#slReviewModal .sl-review-sr{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}',
      '#slRatingLabel{text-align:center;font-size:14px;min-height:20px;margin:6px 0;color:#c4c8d0}#slReviewModal textarea{box-sizing:border-box;display:block;width:100%;margin-top:8px;padding:12px;border-radius:10px;border:1px solid #4a4e57;background:#0b0e13;color:inherit;font:inherit;resize:vertical;min-height:120px}',
      '#slReviewModal .sl-char-count{font-size:12px;text-align:right;color:#afb5bf;margin-top:6px}#slReviewStatus{font-size:14px;line-height:1.5;min-height:21px;color:#f2d797}',
      '#slReviewModal .sl-review-actions{display:flex;gap:12px;margin-top:18px}#slReviewModal .sl-review-actions button{flex:1}#slReviewSubmit{background:#f3cd68!important;border-color:#f3cd68!important;color:#17140d!important;font-weight:600!important}',
      '@media(max-width:400px){#slReviewModal{padding:12px}#slReviewModal .sl-review-panel{padding:18px}#slReviewModal .sl-rating-stars{gap:4px}}'
    ].join('\n');document.head.appendChild(el);
  }
  function close(ctx){
    if(!ctx||ctx.closed)return;
    ctx.closed=true;clearTimeout(ctx.timer);ctx.attempt++;
    const restore=ctx.element.contains(document.activeElement)||document.activeElement===document.body;
    ctx.text.value='';ctx.radios.forEach(r=>{r.checked=false;});ctx.snapshot=null;ctx.rating=0;ctx.status.textContent='';
    ctx.element.remove();
    if(active===ctx){active=null;document.body.style.overflow=ctx.previousOverflow;if(restore&&ctx.focus?.isConnected)ctx.focus.focus();}
  }
  function controls(ctx){
    ctx.radios.forEach((radio,index)=>{radio.disabled=ctx.pending||!!ctx.snapshot;radio.tabIndex=(ctx.rating?index===ctx.rating-1:index===0)?0:-1;radio.checked=Number(radio.value)===ctx.rating;radio.closest('label').classList.toggle('active',Number(radio.value)<=ctx.rating);});
    ctx.text.disabled=ctx.pending||!!ctx.snapshot;
    ctx.submit.disabled=ctx.pending||ctx.rating<1;
    ctx.submit.textContent=ctx.pending?'Posting…':ctx.snapshot?'Retry review':'Post review';
    ctx.panel.setAttribute('aria-busy',String(ctx.pending));
    ctx.label.textContent=ctx.rating?ctx.rating+' '+(ctx.rating===1?'star':'stars')+' · '+labels[ctx.rating]:'Choose a rating';
  }
  function receipt(data,request,author){
    const row=data?.review;
    return !!row&&typeof data.replayed==='boolean'&&row.id===request.client_id&&row.venue_id===request.venue_id&&row.user_id===author&&
      typeof row.rating==='number'&&row.rating===request.rating&&row.content===request.content&&
      typeof row.created_at==='string'&&Number.isFinite(Date.parse(row.created_at));
  }
  function failure(error){
    const code=error?.data?.code||error?.code,status=error?.status;
    if(code==='EMAIL_VERIFICATION_REQUIRED')return 'Verify your email, then sign in again to post your review.';
    if(status===404)return 'This venue is no longer available for new reviews.';
    if(status===429)return 'Please wait a minute before posting again.';
    if(status===409)return 'This review request could not be reused. Check your saved reviews before starting another.';
    if(status===400)return 'Check your rating and review text, then try again.';
    return 'Your review could not be confirmed. Retry to check the same submission; the draft is kept below.';
  }
  async function submit(ctx){
    if(!current(ctx)||ctx.pending||ctx.rating<1)return;
    if(!ctx.snapshot){
      try{ctx.snapshot={client_id:id(),venue_id:ctx.venueId,rating:ctx.rating,content:ctx.text.value.trim()};}
      catch(error){ctx.status.textContent=error.message;return;}
    }
    const request={...ctx.snapshot},attempt=++ctx.attempt;ctx.pending=true;ctx.status.textContent='Posting your review…';controls(ctx);
    ctx.timer=setTimeout(()=>{
      if(!current(ctx)||attempt!==ctx.attempt)return;
      ctx.attempt++;ctx.pending=false;ctx.status.textContent='The response is taking too long. Retry to check the same submission.';controls(ctx);
    },20000);
    try{
      const result=await window.SLApi.postReview(request);
      if(!same(ctx.owner,owner()))return;
      const ownsAttempt=current(ctx)&&attempt===ctx.attempt;
      if(!receipt(result,request,ctx.owner.id)){
        if(ownsAttempt)throw Error('Unconfirmed review receipt');
        return;
      }
      // A persisted receipt can refresh its own visible venue even after its
      // form closed or timed out. Only the current attempt owns dialog UI.
      if(ownsAttempt){
        clearTimeout(ctx.timer);ctx.pending=false;close(ctx);
        if(same(ctx.owner,owner()))toast('Review saved.','success');
      }
      if(same(ctx.owner,owner())&&!ctx.announced.has(request.client_id)){
        ctx.announced.add(request.client_id);
        window.dispatchEvent(new CustomEvent('sl-review-posted',{detail:{venue_id:request.venue_id,review_id:result.review.id,user_id:ctx.owner.id}}));
      }
    }catch(error){
      if(!current(ctx)||attempt!==ctx.attempt)return;
      clearTimeout(ctx.timer);ctx.pending=false;
      // A definitive pre-write rejection permits correction. An uncertain
      // failure keeps the exact payload and ID, preventing duplicate retries.
      if([400,403,404,409,422,429].includes(error?.status))ctx.snapshot=null;
      ctx.status.textContent=failure(error);controls(ctx);
    }
  }
  function open(venueId,venueName){
    const account=owner();
    if(!account.token){if(active)close(active);if(window.SLAuthOpen)window.SLAuthOpen();else document.querySelector('.sl-auth-trigger')?.click();return;}
    if(!window.SLApi?.postReview||!UUID.test(account.id)){toast('Your account is still loading. Please try again.','error');return;}
    if(typeof venueId!=='string'||!UUID.test(venueId)){toast('Choose a venue before writing a review.','error');return;}
    if(active)close(active);window.dispatchEvent(new CustomEvent('sl:explicit-modal'));style();
    const element=document.createElement('div');element.id='slReviewModal';element.className='sl-modal-overlay active';
    element.innerHTML='<form class="sl-review-panel" role="dialog" aria-modal="true" aria-labelledby="slReviewTitle" tabindex="-1">'+
      '<div class="sl-review-heading"><h2 id="slReviewTitle">Write a review</h2><button type="button" class="sl-review-close" data-review-close aria-label="Close review dialog">×</button></div>'+
      '<p id="slReviewVenueLabel"></p><fieldset aria-describedby="slRatingLabel"><legend>Your rating</legend><div class="sl-rating-stars" id="slRatingStars">'+
      [1,2,3,4,5].map(n=>'<label><input type="radio" name="sl-review-rating" value="'+n+'" required><span aria-hidden="true">★</span><span class="sl-review-sr">'+n+' '+(n===1?'star':'stars')+' — '+labels[n]+'</span></label>').join('')+
      '</div><p id="slRatingLabel">Choose a rating</p></fieldset><label for="slReviewText">Your review (optional)</label><textarea id="slReviewText" rows="5" maxlength="2000" placeholder="Share your experience and useful details for other visitors."></textarea>'+
      '<div class="sl-char-count"><span id="slReviewCount">0</span>/2000</div><p id="slReviewStatus" role="status" aria-live="polite"></p>'+
      '<div class="sl-review-actions"><button type="button" data-review-close>Close</button><button type="submit" id="slReviewSubmit" disabled>Post review</button></div></form>';
    const find=id=>element.querySelector('#'+id),ctx={element,panel:element.querySelector('form'),owner:account,venueId:venueId.toLowerCase(),rating:0,snapshot:null,pending:false,closed:false,attempt:0,timer:null,announced:new Set(),
      text:find('slReviewText'),status:find('slReviewStatus'),submit:find('slReviewSubmit'),label:find('slRatingLabel'),radios:Array.from(element.querySelectorAll('input[type=radio]')),
      previousOverflow:document.body.style.overflow,focus:document.activeElement};
    active=ctx;find('slReviewVenueLabel').textContent='Reviewing '+(typeof venueName==='string'&&venueName.trim()?venueName:'this venue');
    ctx.radios.forEach((radio,i)=>{
      radio.addEventListener('change',()=>{if(!current(ctx)||ctx.pending||ctx.snapshot)return;ctx.rating=Number(radio.value);controls(ctx);});
      radio.addEventListener('keydown',event=>{
        if(!current(ctx)||ctx.pending||ctx.snapshot)return;
        let next;if(['ArrowRight','ArrowDown'].includes(event.key))next=(i+1)%5;else if(['ArrowLeft','ArrowUp'].includes(event.key))next=(i+4)%5;else if(event.key==='Home')next=0;else if(event.key==='End')next=4;else return;
        event.preventDefault();ctx.rating=next+1;controls(ctx);ctx.radios[next].focus();
      });
    });
    ctx.text.addEventListener('input',()=>{if(current(ctx)&&!ctx.snapshot)find('slReviewCount').textContent=ctx.text.value.length;});
    ctx.panel.addEventListener('submit',event=>{event.preventDefault();submit(ctx);});
    element.querySelectorAll('[data-review-close]').forEach(button=>button.addEventListener('click',()=>close(ctx)));
    element.addEventListener('click',event=>{if(event.target===element)close(ctx);});
    element.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(ctx);return;}
      if(event.key!=='Tab')return;
      const focusable=Array.from(element.querySelectorAll('button:not([disabled]),textarea:not([disabled]),input:not([disabled])')).filter(el=>el.tabIndex>=0);
      if(!focusable.length){event.preventDefault();ctx.panel.focus();return;}
      if(event.shiftKey&&document.activeElement===focusable[0]){event.preventDefault();focusable.at(-1).focus();}
      else if(!event.shiftKey&&document.activeElement===focusable.at(-1)){event.preventDefault();focusable[0].focus();}
    });
    document.body.appendChild(element);document.body.style.overflow='hidden';controls(ctx);ctx.radios[0].focus();
  }
  function wire(){ /* Delegation below covers newly rendered venue pages/cards. */ }
  document.addEventListener('click',event=>{
    const trigger=event.target.closest?.('.btn-write-review,[data-action="write-review"],[data-write-review],.write-review-btn');
    if(!trigger)return;
    const venueId=trigger.dataset.venueId||trigger.closest('[data-venue-id]')?.dataset.venueId||document.body.dataset.venueId;
    if(!venueId)return;
    const name=trigger.dataset.venueName||trigger.closest('[data-venue-name]')?.dataset.venueName||document.body.dataset.venueName;
    event.preventDefault();event.stopPropagation();open(venueId,name);
  },true);
  window.SLReviewModal={open,wire,close:()=>{if(active)close(active);}};
})();
