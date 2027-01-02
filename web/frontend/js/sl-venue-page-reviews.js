(function () {
  'use strict';
  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }
  ready(async function () {
    const host = document.querySelector('[data-sl-venue-page-reviews]');
    const section = document.getElementById('slVenueReviews');
    if (!host || !section) return;
    const venueId = section.getAttribute('data-venue-id');
    if (!venueId) { host.innerHTML = '<div class="sl-vd-empty"><p>No reviews yet.</p></div>'; return; }
    try {
      const api = window.SLConnected || window.SLApi;
      const data = api && api.request ? await api.request('/reviews?venue_id=' + encodeURIComponent(venueId))
        : api && api.reviewsForVenue ? await api.reviewsForVenue(venueId)
        : await (await fetch('/api/reviews?venue_id=' + encodeURIComponent(venueId), { credentials: 'same-origin' })).json();
      const reviews = data.reviews || [];
      const summary = data.summary && data.summary.count
        ? '<p>' + esc(String(data.summary.count)) + ' member review' + (data.summary.count === 1 ? '' : 's') + (data.summary.average != null ? ' · ' + esc(String(data.summary.average)) + '/5' : '') + '</p>'
        : '';
      host.innerHTML = summary + (reviews.length ? reviews.map(r => {
        const photos = Array.isArray(r.photo_urls) ? r.photo_urls.filter(u => typeof u === 'string' && (/^https:\/\//.test(u) || u.charAt(0) === '/')) : [];
        const reply = r.owner_reply && r.owner_reply.content ? '<p><strong>Owner reply:</strong> ' + esc(r.owner_reply.content) + '</p>' : '';
        return '<article class="slv-review"><strong>' + esc(r.display_name || r.username || 'SceneLink member') + '</strong>' +
          (Number(r.rating) >= 1 && Number(r.rating) <= 5 ? '<span> · ' + esc(r.rating) + '/5</span>' : '') +
          '<p>' + esc(r.content || '') + '</p>' +
          (photos.length ? '<p>' + photos.map(u => '<img src="' + esc(u) + '" alt="" width="72" height="72" loading="lazy">').join(' ') + '</p>' : '') +
          reply + '</article>';
      }).join('') : '<div class="sl-vd-empty"><p>No reviews yet.</p><button type="button" data-review-venue>Be the first to review</button></div>');
      const openReview = function () {
        if (window.SLReviewModal) window.SLReviewModal.open(venueId, document.querySelector('h1') && document.querySelector('h1').textContent);
      };
      document.querySelectorAll('[data-review-venue]').forEach(function (btn) { btn.addEventListener('click', openReview); });
      if (window.SLReviewModal && data.my_review) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'slv-action';
        btn.textContent = 'Edit your review';
        btn.addEventListener('click', openReview);
        host.appendChild(btn);
      }
    } catch (_) {
      host.textContent = 'Community reviews are unavailable. No substitute reviews are shown.';
    }
  });
})();
