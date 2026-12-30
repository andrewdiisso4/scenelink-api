/* Shareable /venues/:slug pages: load genuine community reviews after paint. */
(function () {
  'use strict';
  function boot() {
    var host = document.querySelector('[data-sl-venue-reviews]');
    if (!host || !window.SLApi) return;
    var venueId = host.getAttribute('data-venue-id');
    var venueName = host.getAttribute('data-venue-name') || '';
    document.body.dataset.venueId = venueId || '';
    document.body.dataset.venueName = venueName;
    if (window.SLVenueReviews) window.SLVenueReviews.injectStyles();
    if (!venueId) { host.textContent = 'Community reviews are unavailable for this listing.'; return; }
    window.SLApi.reviewsForVenue(venueId).then(function (data) {
      if (window.SLVenueReviews) window.SLVenueReviews.render(host, data, { id: venueId, name: venueName });
      else host.textContent = (data.reviews && data.reviews.length) ? (data.reviews.length + ' member reviews') : 'No community reviews yet. SceneLink does not invent ratings.';
      if (window.SLReviewModal) window.SLReviewModal.wire();
      host.querySelectorAll('[data-edit-review]').forEach(function (btn) {
        btn.addEventListener('click', function () { if (window.SLReviewModal) window.SLReviewModal.open(venueId, venueName); });
      });
      host.querySelectorAll('[data-delete-review]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          if (!window.confirm('Delete your review of this venue?')) return;
          try { await window.SLApi.deleteReview(btn.getAttribute('data-delete-review')); boot(); }
          catch (err) { host.insertAdjacentHTML('beforeend', '<p role="status">' + (window.SLVenueReviews ? window.SLVenueReviews.esc(err.message) : 'Could not delete review') + '</p>'); }
        });
      });
    }).catch(function () {
      if (window.SLVenueReviews) window.SLVenueReviews.unavailable(host);
      else host.textContent = 'Community reviews are unavailable. No substitute reviews are shown.';
    });
  }
  window.addEventListener('sl-review-posted', boot);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
