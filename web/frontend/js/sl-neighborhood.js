(function () {
  'use strict';
  var box = document.getElementById('sl-neighborhood-results');
  if (!box) return;
  var neighborhood = box.getAttribute('data-neighborhood') || '';
  var settled = false;
  function finish(html) {
    if (settled) return;
    settled = true;
    box.innerHTML = html;
  }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];
    });
  }
  setTimeout(function () {
    finish('<p role="status">The venue list did not finish loading. Refresh to try again.</p>');
  }, 15000);
  var url = '/api/venues?limit=60&view=card&neighborhood=' + encodeURIComponent(neighborhood);
  fetch(url).then(function (response) {
    if (!response.ok) throw new Error('unavailable');
    return response.json();
  }).then(function (data) {
    var venues = data && Array.isArray(data.venues) ? data.venues : null;
    if (!venues) throw new Error('invalid');
    if (!venues.length) {
      finish('<p role="status">No active venues are listed in ' + esc(neighborhood) + ' yet.</p>');
      return;
    }
    finish('<div class="grid">' + venues.map(function (venue) {
      if (!venue || !venue.name) return '';
      var href = venue.slug ? '/venues/' + encodeURIComponent(venue.slug) : '/explore?venue=' + encodeURIComponent(venue.id || '');
      var open = venue.open_now_status === 'open' ? 'Open now' : venue.open_now_status === 'closed' ? 'Closed' : 'Hours not confirmed';
      return '<article><h2><a href="' + esc(href) + '">' + esc(venue.name) + '</a></h2><p class="muted">' + esc([venue.cuisine || venue.type, open].filter(Boolean).join(' · ')) + '</p></article>';
    }).join('') + '</div>');
  }).catch(function () {
    finish('<p role="status">Venue list unavailable. No substitute places are shown.</p>');
  });
})();
