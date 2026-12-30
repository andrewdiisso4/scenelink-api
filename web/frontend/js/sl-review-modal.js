/**
 * SceneLink — Write Review Modal (Yelp-style, no check-in required)
 * Wires any `.btn-write-review`, `[data-action="write-review"]` element,
 * or a data-venue-id attribute to a modal that POSTs to /api/reviews.
 *
 * Exposes: window.SLReviewModal.open(venueId, venueName)
 */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    if (!window.SLApi) return;
    injectStyles();
    wireTriggers();
    // Re-wire whenever new DOM is injected (venue cards etc.)
    setTimeout(wireTriggers, 1500);
    setTimeout(wireTriggers, 4000);
  });

  function injectStyles() {
    if (document.getElementById('sl-review-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-review-style';
    st.textContent = `
      #slReviewModal .sl-rating-stars {
        display: flex; gap: 4px; font-size: 32px; justify-content: center;
        padding: 12px 0;
      }
      #slReviewModal .sl-rating-stars button {
        color: rgba(255,255,255,0.45); cursor: pointer; transition: transform 0.1s; border:0;background:none;font-size:inherit;padding:6px;min-width:44px;min-height:44px;
      }
      #slReviewModal .sl-rating-stars button:hover { transform: scale(1.1); }
      #slReviewModal .sl-rating-stars button.active { color: #D4AF37; }
      #slReviewModal .sl-rating-label {
        text-align: center; color: rgba(255,255,255,0.6); font-size: 13px;
        min-height: 18px; margin-bottom: 8px;
      }
    `;
    document.head.appendChild(st);
  }

  function buildModal() {
    if (document.getElementById('slReviewModal')) return;
    var m = document.createElement('div');
    m.id = 'slReviewModal';
    m.className = 'sl-modal-overlay';
    m.innerHTML =
      '<div class="sl-modal">' +
      '  <div class="sl-modal-header">' +
      '    <h2>Write a Review</h2>' +
      '    <button class="sl-modal-close" data-close="slReviewModal"><i class="fas fa-times"></i></button>' +
      '  </div>' +
      '  <div class="sl-modal-body">' +
      '    <div id="slReviewVenueLabel" style="font-size:14px;color:rgba(255,255,255,0.7);margin-bottom:8px;"></div>' +
      '    <div class="sl-rating-stars" id="slRatingStars">' +
      '      <button type="button" class="fas fa-star" data-rating="1" aria-label="1 of 5 stars" aria-pressed="false"></button>' +
      '      <button type="button" class="fas fa-star" data-rating="2" aria-label="2 of 5 stars" aria-pressed="false"></button>' +
      '      <button type="button" class="fas fa-star" data-rating="3" aria-label="3 of 5 stars" aria-pressed="false"></button>' +
      '      <button type="button" class="fas fa-star" data-rating="4" aria-label="4 of 5 stars" aria-pressed="false"></button>' +
      '      <button type="button" class="fas fa-star" data-rating="5" aria-label="5 of 5 stars" aria-pressed="false"></button>' +
      '    </div>' +
      '    <div class="sl-rating-label" id="slRatingLabel">Tap to rate</div>' +
      '    <div class="sl-form-group">' +
      '      <label for="slReviewText">Your review (optional)</label>' +
      '      <textarea class="sl-input" id="slReviewText" rows="5" maxlength="4000" placeholder="Share what you loved, what stood out, or any tips for others…"></textarea>' +
      '      <div class="sl-char-count"><span id="slReviewCount">0</span>/4000</div>' +
      '    </div>' +
      '    <p id="slReviewStatus" role="status"></p>' +
      '  </div>' +
      '  <div class="sl-modal-footer">' +
      '    <button type="button" class="sl-btn sl-btn-secondary" id="slReviewDelete" hidden>Remove review</button>' +
      '    <button class="sl-btn sl-btn-secondary" data-close="slReviewModal">Cancel</button>' +
      '    <button class="sl-btn sl-btn-primary" id="slReviewSubmit" disabled><i class="fas fa-check"></i> Post Review</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(m);

    m.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { close(); });
    });

    var rating = 0, existing = null, busy = false, loaded = false, attempt = 0, session = '', restoreOverflow = '', confirmRemove = false;
    var status = document.getElementById('slReviewStatus'), submit = document.getElementById('slReviewSubmit'), remove = document.getElementById('slReviewDelete'), reviewText = document.getElementById('slReviewText');
    function valid(n){return n===attempt && session===window.SLApi.getToken() && m.classList.contains('active');}
    function updateControls(){submit.textContent=existing?'Save changes':'Post review';submit.disabled=!loaded||busy||rating<1||Boolean(existing&&existing.moderated);remove.hidden=!existing;remove.disabled=busy||!loaded;reviewText.disabled=!loaded||busy||Boolean(existing&&existing.moderated);m.querySelectorAll('[data-rating]').forEach(b=>b.disabled=reviewText.disabled);}
    var labels = ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'];
    m.querySelectorAll('#slRatingStars button').forEach(function (star) {
      star.addEventListener('mouseenter', function () {
        var r = parseInt(this.dataset.rating, 10);
        paintStars(r);
      });
      star.addEventListener('mouseleave', function () { paintStars(rating); });
      star.addEventListener('click', function () {
        rating = parseInt(this.dataset.rating, 10);
        paintStars(rating);
        document.getElementById('slRatingLabel').textContent = labels[rating] || '';
        updateControls();
      });
    });

    function paintStars(r) {
      m.querySelectorAll('#slRatingStars button').forEach(function (s) {
        var v = parseInt(s.dataset.rating, 10);
        s.classList.toggle('active', v <= r);
        s.setAttribute('aria-pressed',String(v===rating));
      });
    }

    document.getElementById('slReviewText').addEventListener('input', function () {
      document.getElementById('slReviewCount').textContent = this.value.length;
    });

    async function mutate(deleting) {
      if(!loaded||busy||(!deleting&&(rating<1||(existing&&existing.moderated)))||(deleting&&!existing))return;
      const ticket=attempt, venueId=m.dataset.venueId;
      busy=true;updateControls();status.textContent=deleting?'Removing review…':'Saving review…';
      try {
        const data=deleting?await window.SLApi.deleteReview(existing.id,existing.review_revision):
          existing?await window.SLApi.editReview(existing.id,{rating:rating,content:reviewText.value.trim(),review_revision:existing.review_revision}):
            await window.SLApi.postReview({venue_id:venueId,rating:rating,content:reviewText.value.trim()});
        if(!valid(ticket))return;
        if(deleting ? data?.deleted!==true : !data?.review?.id)throw new Error('The change could not be confirmed. Reopen to check.');
        if(window.SLToast)window.SLToast(deleting?'Review removed':existing?'Review updated':'Review posted',2800,'success');
        close();
        window.dispatchEvent(new CustomEvent('sl-review-posted',{detail:{venue_id:venueId}}));
      } catch(err) {
        if(valid(ticket)){
          busy=false;confirmRemove=false;remove.textContent='Remove review';updateControls();
          if(err.status===409){loaded=false;updateControls();}
          status.textContent=(err.message||'Review change failed')+(err.status===409?' Close and reopen your review before retrying.':'');
        }
      }
    }
    submit.addEventListener('click',()=>mutate(false));
    remove.addEventListener('click',()=>{
      if(!loaded||busy||!existing)return;
      if(!confirmRemove){confirmRemove=true;remove.textContent='Confirm removal';status.textContent='Remove this review and its text/photos from SceneLink? You can review again after 24 hours if it was not moderated.';return;}
      mutate(true);
    });
    m._reset = async function (venueId, venueName) {
      const ticket=++attempt;session=window.SLApi.getToken();restoreOverflow=document.body.style.overflow;
      m.dataset.venueId=venueId;
      existing=null;busy=false;loaded=false;confirmRemove=false;remove.textContent='Remove review';rating=0;paintStars(0);
      m.querySelector('h2').textContent='Write a Review';
      document.getElementById('slReviewVenueLabel').textContent=venueName?'Reviewing '+venueName:'';
      document.getElementById('slRatingLabel').textContent='Tap to rate';
      reviewText.value='';document.getElementById('slReviewCount').textContent='0';
      status.textContent='Checking for your existing review…';updateControls();
      try {
        const data=await window.SLApi.reviewsForVenue(venueId);
        if(!valid(ticket))return;
        if(!data||!Object.hasOwn(data,'my_review'))throw new Error('Review editing is unavailable. Please reload after the update.');
        existing=data.my_review;loaded=true;
        if(existing){
          m.querySelector('h2').textContent='Your review';
          rating=Number(existing.rating)||0;paintStars(rating);
          document.getElementById('slRatingLabel').textContent=rating+' / 5';
          reviewText.value=existing.content||'';document.getElementById('slReviewCount').textContent=reviewText.value.length;
        }
        status.textContent=existing&&existing.moderated?'This review is not visible. You may remove it but cannot republish it.':'';
        updateControls();
      } catch(err){if(valid(ticket)){status.textContent=err.message||'Reviews are unavailable. Reopen to retry.';}}
    };
    function close() {
      ++attempt;m.classList.remove('active');document.body.style.overflow=restoreOverflow;
      busy=false;loaded=false;existing=null;reviewText.value='';status.textContent='';
    }
    ['sl-auth-change','sl-auth-changed','sl-auth-ready'].forEach(type=>window.addEventListener(type,()=>{if(session!==window.SLApi.getToken()&&m.classList.contains('active'))close();}));
    window.addEventListener('storage',e=>{if(e.key==='sl_jwt_token'||e.key===null){if(session!==window.SLApi.getToken()&&m.classList.contains('active'))close();}});
  }

  function open(venueId, venueName) {
    if (!window.SLApi.isLoggedIn()) {
      // Trigger sign-in flow
      var trig = document.querySelector('.sl-auth-trigger');
      if (trig) trig.click();
      else if (window.SLToast) window.SLToast('Please sign in first');
      return;
    }
    if (!venueId) {
      if (window.SLToast) window.SLToast('No venue specified');
      return;
    }
    buildModal();
    var m = document.getElementById('slReviewModal');
    m.classList.add('active');
    m._reset(venueId, venueName);
    document.body.style.overflow = 'hidden';
  }

  function wireTriggers() {
    var sels = [
      '.btn-write-review',
      '[data-action="write-review"]',
      '[data-write-review]',
      '.write-review-btn'
    ];
    sels.forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (el) {
        if (el.dataset.slReviewWired) return;
        el.dataset.slReviewWired = '1';
        el.addEventListener('click', function (e) {
          var venueId = this.dataset.venueId ||
                        this.closest('[data-venue-id]') && this.closest('[data-venue-id]').dataset.venueId;
          var venueName = this.dataset.venueName ||
                          this.closest('[data-venue-name]') && this.closest('[data-venue-name]').dataset.venueName;
          if (!venueId) {
            // Try a common body attribute on venue pages
            venueId = document.body.dataset.venueId || '';
            venueName = document.body.dataset.venueName || '';
          }
          if (!venueId) return; // silently skip if no venue context
          e.preventDefault();
          e.stopPropagation();
          open(venueId, venueName);
        }, true);
      });
    });
  }

  window.SLReviewModal = { open: open, wire: wireTriggers };
})();