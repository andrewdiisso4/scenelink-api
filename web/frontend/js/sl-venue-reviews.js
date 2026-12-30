/**
 * Shared community-review rendering for venue overlays and shareable venue pages.
 * Ratings come only from member reviews returned by the API. Empty lists stay empty.
 */
(function (root) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function stars(rating) {
    var n = Math.round(Number(rating) || 0);
    if (n < 1 || n > 5) return '';
    return '<span class="sl-review-stars" aria-label="' + n + ' out of 5">' + '★'.repeat(n) + '☆'.repeat(5 - n) + '</span>';
  }
  function when(value) {
    if (!value) return '';
    var d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  }
  function photos(urls) {
    var list = (urls || []).filter(function (url) { return typeof url === 'string' && (/^https:\/\//i.test(url) || (url.charAt(0) === '/' && url.charAt(1) !== '/')); }).slice(0, 4);
    if (!list.length) return '';
    return '<div class="sl-review-photos">' + list.map(function (url) {
      return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer"><img src="' + esc(url) + '" alt="Photo from this review" loading="lazy" referrerpolicy="no-referrer"></a>';
    }).join('') + '</div>';
  }
  function summaryLine(summary) {
    var count = Number(summary && summary.count) || 0;
    if (!count) return '<p class="sl-review-summary">No community rating yet. SceneLink does not invent scores.</p>';
    var avg = Number(summary.community_rating != null ? summary.community_rating : summary.average);
    var label = Number.isFinite(avg) ? avg.toFixed(1) + ' / 5 from ' + count + ' member review' + (count === 1 ? '' : 's') : count + ' member review' + (count === 1 ? '' : 's');
    return '<p class="sl-review-summary"><strong>' + esc(label) + '</strong> · Genuine SceneLink member ratings</p>';
  }
  function emptyState(venueName) {
    return '<div class="sl-review-empty">' +
      '<p><strong>No community reviews yet.</strong></p>' +
      '<p>Be the first to share a real visit' + (venueName ? ' to ' + esc(venueName) : '') + '. Ratings appear only after members submit them.</p>' +
      '<button type="button" class="sl-review-write" data-review-venue>Write a review</button>' +
      '</div>';
  }
  function card(review) {
    var name = review.display_name || review.username || 'SceneLink member';
    var meta = [when(review.visit_date || review.created_at), review.is_comped ? 'Comped visit' : ''].filter(Boolean).join(' · ');
    var dishes = (review.standout_dishes || []).filter(Boolean);
    var tags = (review.vibe_tags || []).filter(Boolean);
    var mine = review.mine === true;
    var response = review.owner_response && review.owner_response.content
      ? '<div class="sl-review-owner"><strong>Response from the venue</strong><p>' + esc(review.owner_response.content) + '</p></div>'
      : '';
    return '<article class="sl-review-card" data-review-id="' + esc(review.id) + '">' +
      '<header><strong>' + esc(name) + '</strong> ' + stars(review.rating) +
      (meta ? '<span class="sl-review-meta">' + esc(meta) + '</span>' : '') + '</header>' +
      (review.content ? '<p class="sl-review-body">' + esc(review.content) + '</p>' : '') +
      (dishes.length ? '<p class="sl-review-tags">Standouts: ' + esc(dishes.join(', ')) + '</p>' : '') +
      (tags.length ? '<p class="sl-review-tags">' + esc(tags.join(' · ')) + '</p>' : '') +
      photos(review.photo_urls) +
      response +
      (mine ? '<div class="sl-review-mine"><button type="button" data-edit-review="' + esc(review.id) + '">Edit your review</button> <button type="button" data-delete-review="' + esc(review.id) + '">Delete</button></div>' : '') +
      '</article>';
  }
  function render(host, data, venue) {
    if (!host) return;
    var reviews = Array.isArray(data && data.reviews) ? data.reviews : [];
    var summary = data && data.summary ? data.summary : { count: reviews.length, average: null };
    if (!summary.count && reviews.length) summary = { count: reviews.length, average: null };
    host.innerHTML = summaryLine(summary) + (reviews.length ? '<div class="sl-review-list">' + reviews.map(card).join('') + '</div>' : emptyState(venue && venue.name));
  }
  function unavailable(host) {
    if (host) host.textContent = 'Community reviews are unavailable. No substitute reviews are shown.';
  }

  function injectStyles() {
    if (document.getElementById('sl-review-list-style')) return;
    var st = document.createElement('style');
    st.id = 'sl-review-list-style';
    st.textContent = [
      '.sl-review-summary{margin:0 0 12px;color:rgba(255,255,255,.72);font-size:14px}',
      '.sl-review-empty{padding:18px 16px;border:1px dashed rgba(212,175,55,.35);border-radius:14px;background:rgba(212,175,55,.05)}',
      '.sl-review-empty p{margin:0 0 8px;color:rgba(255,255,255,.78)}',
      '.sl-review-write,.sl-review-mine button{min-height:44px;padding:8px 14px;border-radius:999px;border:1px solid #D4AF37;background:transparent;color:#D4AF37;font:inherit;font-weight:650;cursor:pointer}',
      '.sl-review-card{padding:14px 0;border-top:1px solid rgba(255,255,255,.08)}',
      '.sl-review-card header{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline}',
      '.sl-review-stars{color:#D4AF37;letter-spacing:1px}',
      '.sl-review-meta,.sl-review-tags{display:block;margin:4px 0 0;color:rgba(255,255,255,.55);font-size:13px}',
      '.sl-review-body{margin:8px 0 0;white-space:pre-wrap}',
      '.sl-review-photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;margin-top:10px}',
      '.sl-review-photos img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;display:block}',
      '.sl-review-owner{margin-top:10px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08)}',
      '.sl-review-owner p{margin:6px 0 0}',
      '.sl-review-mine{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}',
      '@media (max-width:640px){.sl-review-card header{align-items:flex-start}}'
    ].join('');
    document.head.appendChild(st);
  }

  root.SLVenueReviews = { render: render, unavailable: unavailable, injectStyles: injectStyles, esc: esc };
})(window);
