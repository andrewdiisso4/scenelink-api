/**
 * SceneLink — Write / edit review modal.
 * Photos upload through /api/media/upload when storage is configured.
 * One review per member per venue; a second submit opens edit instead of duplicating.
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
    setTimeout(wireTriggers, 1500);
    setTimeout(wireTriggers, 4000);
  });

  function injectStyles() {
    if (document.getElementById('sl-review-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-review-style';
    st.textContent = [
      '#slReviewModal .sl-modal{max-width:520px;width:calc(100vw - 24px)}',
      '#slReviewModal .sl-rating-stars{display:flex;gap:6px;font-size:32px;justify-content:center;padding:12px 0}',
      '#slReviewModal .sl-rating-stars button{background:none;border:0;color:rgba(255,255,255,.22);cursor:pointer;font-size:32px;line-height:1;min-width:44px;min-height:44px}',
      '#slReviewModal .sl-rating-stars button.active{color:#D4AF37}',
      '#slReviewModal .sl-rating-label{text-align:center;color:rgba(255,255,255,.65);font-size:13px;min-height:18px;margin-bottom:8px}',
      '#slReviewModal .sl-review-help{font-size:13px;color:rgba(255,255,255,.62);margin:0 0 10px}',
      '#slReviewModal .sl-review-photos-pick{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}',
      '#slReviewModal .sl-review-photos-pick img{width:64px;height:64px;object-fit:cover;border-radius:8px}',
      '#slReviewModal .sl-review-status{min-height:18px;font-size:13px;color:#f5d0d0}',
      '@media (max-width:640px){#slReviewModal .sl-modal{margin:12px;max-height:calc(100vh - 24px);overflow:auto}}'
    ].join('');
    document.head.appendChild(st);
  }

  var state = { rating: 0, photos: [], editingId: null, venueId: '', venueName: '' };

  function buildModal() {
    if (document.getElementById('slReviewModal')) return;
    var m = document.createElement('div');
    m.id = 'slReviewModal';
    m.className = 'sl-modal-overlay';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'slReviewTitle');
    m.innerHTML =
      '<div class="sl-modal">' +
      '  <div class="sl-modal-header">' +
      '    <h2 id="slReviewTitle">Write a review</h2>' +
      '    <button class="sl-modal-close" type="button" data-close="slReviewModal" aria-label="Close review form"><i class="fas fa-times"></i></button>' +
      '  </div>' +
      '  <div class="sl-modal-body">' +
      '    <div id="slReviewVenueLabel" class="sl-review-help"></div>' +
      '    <p class="sl-review-help">Your rating is a real member score. SceneLink never fills in missing reviews.</p>' +
      '    <div class="sl-rating-stars" id="slRatingStars" role="radiogroup" aria-label="Rating">' +
      '      <button type="button" data-rating="1" aria-label="1 star">★</button>' +
      '      <button type="button" data-rating="2" aria-label="2 stars">★</button>' +
      '      <button type="button" data-rating="3" aria-label="3 stars">★</button>' +
      '      <button type="button" data-rating="4" aria-label="4 stars">★</button>' +
      '      <button type="button" data-rating="5" aria-label="5 stars">★</button>' +
      '    </div>' +
      '    <div class="sl-rating-label" id="slRatingLabel">Tap to rate</div>' +
      '    <div class="sl-form-group">' +
      '      <label for="slReviewText">Your review (optional)</label>' +
      '      <textarea class="sl-input" id="slReviewText" rows="5" maxlength="2000" placeholder="What stood out, who it is good for, or a tip for someone going tonight."></textarea>' +
      '      <div class="sl-char-count"><span id="slReviewCount">0</span>/2000</div>' +
      '    </div>' +
      '    <div class="sl-form-group"><label for="slReviewVisit">Visit date (optional)</label><input class="sl-input" id="slReviewVisit" type="date"></div>' +
      '    <div class="sl-form-group"><label for="slReviewDishes">Standout dishes or drinks (optional, comma separated)</label><input class="sl-input" id="slReviewDishes" maxlength="200" placeholder="oyster plate, house negroni"></div>' +
      '    <div class="sl-form-group"><label><input type="checkbox" id="slReviewComped"> This visit was complimentary</label></div>' +
      '    <div class="sl-form-group"><label><input type="checkbox" id="slReviewDiscover"> Share on Discover if my profile is public</label></div>' +
      '    <div class="sl-form-group" id="slReviewPhotoGroup"><label for="slReviewPhotos">Photos (optional, up to 4)</label><input id="slReviewPhotos" type="file" accept="image/png,image/jpeg,image/webp" multiple><div class="sl-review-photos-pick" id="slReviewPhotoPreview"></div><p class="sl-review-help" id="slReviewPhotoHelp">Photos stay off until image storage is available.</p></div>' +
      '    <p class="sl-review-status" id="slReviewStatus" role="status"></p>' +
      '  </div>' +
      '  <div class="sl-modal-footer">' +
      '    <button class="sl-btn sl-btn-secondary" type="button" data-close="slReviewModal">Cancel</button>' +
      '    <button class="sl-btn sl-btn-primary" type="button" id="slReviewSubmit" disabled>Post review</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(m);

    m.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { close(); });
    });
    m.addEventListener('click', function (e) { if (e.target === m) close(); });

    var labels = ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'];
    m.querySelectorAll('#slRatingStars button').forEach(function (star) {
      star.addEventListener('click', function () {
        state.rating = parseInt(this.dataset.rating, 10);
        paintStars(state.rating);
        document.getElementById('slRatingLabel').textContent = labels[state.rating] || '';
        document.getElementById('slReviewSubmit').disabled = state.rating < 1;
      });
    });
    document.getElementById('slReviewText').addEventListener('input', function () {
      document.getElementById('slReviewCount').textContent = this.value.length;
    });
    document.getElementById('slReviewPhotos').addEventListener('change', onPickPhotos);
    document.getElementById('slReviewSubmit').addEventListener('click', submit);
  }

  function paintStars(r) {
    document.querySelectorAll('#slRatingStars button').forEach(function (s) {
      s.classList.toggle('active', parseInt(s.dataset.rating, 10) <= r);
      s.setAttribute('aria-checked', parseInt(s.dataset.rating, 10) === r ? 'true' : 'false');
    });
  }

  function close() {
    var m = document.getElementById('slReviewModal');
    if (!m) return;
    m.classList.remove('active');
    document.body.style.overflow = '';
  }

  function reset(venueId, venueName, existing) {
    state.venueId = venueId || '';
    state.venueName = venueName || '';
    state.editingId = existing && existing.id ? existing.id : null;
    state.rating = existing ? Math.round(Number(existing.rating) || 0) : 0;
    state.photos = existing && Array.isArray(existing.photo_urls) ? existing.photo_urls.slice(0, 4) : [];
    document.getElementById('slReviewTitle').textContent = state.editingId ? 'Edit your review' : 'Write a review';
    document.getElementById('slReviewVenueLabel').textContent = venueName ? ((state.editingId ? 'Updating your review of ' : 'Reviewing ') + venueName) : '';
    paintStars(state.rating);
    document.getElementById('slRatingLabel').textContent = state.rating ? ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'][state.rating] : 'Tap to rate';
    document.getElementById('slReviewText').value = existing && existing.content ? existing.content : '';
    document.getElementById('slReviewCount').textContent = String(document.getElementById('slReviewText').value.length);
    document.getElementById('slReviewVisit').value = existing && existing.visit_date ? String(existing.visit_date).slice(0, 10) : '';
    document.getElementById('slReviewDishes').value = existing && existing.standout_dishes ? existing.standout_dishes.join(', ') : '';
    document.getElementById('slReviewComped').checked = !!(existing && existing.is_comped);
    document.getElementById('slReviewDiscover').checked = !!(existing && existing.discover_opt_in);
    document.getElementById('slReviewSubmit').disabled = state.rating < 1;
    document.getElementById('slReviewSubmit').textContent = state.editingId ? 'Save changes' : 'Post review';
    document.getElementById('slReviewStatus').textContent = '';
    renderPhotoPreview();
    checkMedia();
  }

  function renderPhotoPreview() {
    var host = document.getElementById('slReviewPhotoPreview');
    host.innerHTML = state.photos.map(function (url) {
      return '<img src="' + String(url).replace(/"/g, '') + '" alt="Selected review photo">';
    }).join('');
  }

  async function checkMedia() {
    var help = document.getElementById('slReviewPhotoHelp');
    var input = document.getElementById('slReviewPhotos');
    try {
      var cap = await window.SLApi.mediaCapability();
      if (cap && cap.enabled) {
        input.disabled = false;
        help.textContent = 'Add up to 4 photos from this visit. Photos are uploaded to your account.';
      } else {
        input.disabled = true;
        help.textContent = 'Photo upload is not available in this environment. You can still post a written review.';
      }
    } catch (_) {
      input.disabled = true;
      help.textContent = 'Photo upload is not available right now. You can still post a written review.';
    }
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function onPickPhotos(e) {
    var files = Array.prototype.slice.call(e.target.files || []).slice(0, 4 - state.photos.length);
    var status = document.getElementById('slReviewStatus');
    for (var i = 0; i < files.length; i++) {
      try {
        status.textContent = 'Uploading photo…';
        var data = await readFile(files[i]);
        var uploaded = await window.SLApi.uploadMedia({ kind: 'review', data: data });
        if (uploaded && uploaded.asset && uploaded.asset.url) state.photos.push(uploaded.asset.url);
      } catch (err) {
        status.textContent = err.message || 'Photo upload failed';
        return;
      }
    }
    status.textContent = '';
    renderPhotoPreview();
    e.target.value = '';
  }

  function dishesFromInput() {
    return document.getElementById('slReviewDishes').value.split(',').map(function (part) { return part.trim(); }).filter(Boolean).slice(0, 6);
  }

  async function submit() {
    var btn = document.getElementById('slReviewSubmit');
    var status = document.getElementById('slReviewStatus');
    if (!state.venueId || state.rating < 1) return;
    btn.disabled = true;
    btn.textContent = state.editingId ? 'Saving…' : 'Posting…';
    var body = {
      venue_id: state.venueId,
      rating: state.rating,
      content: document.getElementById('slReviewText').value.trim(),
      visit_date: document.getElementById('slReviewVisit').value || null,
      standout_dishes: dishesFromInput(),
      is_comped: document.getElementById('slReviewComped').checked,
      discover_opt_in: document.getElementById('slReviewDiscover').checked,
      photo_urls: state.photos
    };
    try {
      if (state.editingId) await window.SLApi.updateReview(state.editingId, body);
      else await window.SLApi.postReview(body);
      if (window.SLToast) window.SLToast(state.editingId ? 'Review updated' : 'Review posted', 2800, 'success');
      close();
      window.dispatchEvent(new CustomEvent('sl-review-posted', { detail: { venue_id: state.venueId } }));
    } catch (err) {
      if (err && err.status === 409) {
        status.textContent = 'You already reviewed this venue. Opening your review to edit.';
        try {
          var listed = await window.SLApi.reviewsForVenue(state.venueId);
          var mine = (listed.reviews || []).find(function (row) { return row.mine; });
          if (mine) reset(state.venueId, state.venueName, mine);
        } catch (_) {}
      } else {
        status.textContent = err.message || 'Could not save review';
        if (window.SLToast) window.SLToast(err.message || 'Could not save review', 2800, 'error');
      }
      btn.disabled = false;
      btn.textContent = state.editingId ? 'Save changes' : 'Post review';
    }
  }

  async function open(venueId, venueName, existing) {
    if (!window.SLApi.isLoggedIn()) {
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
    var mine = existing || null;
    if (!mine) {
      try {
        var listed = await window.SLApi.reviewsForVenue(venueId);
        mine = (listed.reviews || []).find(function (row) { return row.mine; }) || null;
      } catch (_) {}
    }
    reset(venueId, venueName, mine);
    var m = document.getElementById('slReviewModal');
    m.classList.add('active');
    document.body.style.overflow = 'hidden';
    document.getElementById('slRatingStars').querySelector('button').focus();
  }

  function wireTriggers() {
    ['.btn-write-review', '[data-action="write-review"]', '[data-write-review]', '.write-review-btn', '[data-review-venue]'].forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (el) {
        if (el.dataset.slReviewWired) return;
        el.dataset.slReviewWired = '1';
        el.addEventListener('click', function (e) {
          var venueId = this.dataset.venueId || (this.closest('[data-venue-id]') && this.closest('[data-venue-id]').dataset.venueId) || document.body.dataset.venueId || '';
          var venueName = this.dataset.venueName || (this.closest('[data-venue-name]') && this.closest('[data-venue-name]').dataset.venueName) || document.body.dataset.venueName || '';
          if (!venueId) return;
          e.preventDefault();
          e.stopPropagation();
          open(venueId, venueName);
        }, true);
      });
    });
  }

  window.SLReviewModal = { open: open, wire: wireTriggers };
})();
