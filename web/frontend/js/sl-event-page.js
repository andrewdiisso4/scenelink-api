/* Event page actions: RSVP (private by default), share, nearby places, friends going. */
(function () {
  'use strict';
  var root = document.querySelector('[data-sl-event-id]');
  if (!root) return;
  var id = root.getAttribute('data-sl-event-id'), title = root.getAttribute('data-sl-event-title') || 'this event';
  var mine = root.getAttribute('data-my-rsvp') || '', revision = Number(root.getAttribute('data-rsvp-revision')) || 0;
  var busy = false;
  function toast(msg, href, linkText) {
    if (window.SLMotion) return window.SLMotion.toast(msg, { own: true, href: href, linkText: linkText });
    alert(msg);
  }
  function paint() {
    Array.prototype.forEach.call(root.querySelectorAll('[data-sle-rsvp]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-sle-rsvp') === mine)); });
  }
  function signedIn() { var C = window.SLConnected; try { return !!(C && C.token && C.token()); } catch (e) { return false; } }
  function esc(value) {
    var C = window.SLConnected;
    if (C && C.esc) return C.esc(value);
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function paintFriends(list) {
    var box = document.getElementById('sleFriendsGoing');
    if (!box) return;
    if (!list || !list.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '<p class="sle-friends"><strong>Friends going</strong> ' + list.map(function (f) {
      var name = f.display_name || f.username || 'Friend';
      var href = f.username ? '/profile?u=' + encodeURIComponent(f.username) : '';
      return href ? '<a href="' + esc(href) + '">' + esc(name) + '</a>' : esc(name);
    }).join(', ') + '</p>';
  }
  function paintNearby(venues) {
    var section = document.getElementById('sleNearby'), list = document.getElementById('sleNearbyList');
    if (!section || !list) return;
    if (!venues || !venues.length) { section.hidden = true; list.innerHTML = ''; return; }
    section.hidden = false;
    list.innerHTML = venues.map(function (v) {
      var href = v.url || (v.slug ? '/venues/' + encodeURIComponent(v.slug) : '');
      var label = esc(v.name || 'Listed place') + (v.neighborhood ? ' · ' + esc(v.neighborhood) : '');
      return '<li>' + (href ? '<a href="' + esc(href) + '">' + label + '</a>' : label) + '</li>';
    }).join('');
  }
  function hydrate() {
    var C = window.SLConnected;
    if (!C || !C.request) return;
    C.request('/events/' + encodeURIComponent(id)).then(function (d) {
      if (d && d.event) {
        mine = d.event.my_rsvp || ''; revision = d.event.my_rsvp_revision || 0; paint();
        paintFriends(d.event.friends_going);
      }
    }).catch(function () {});
    C.request('/events/' + encodeURIComponent(id) + '/nearby').then(function (d) {
      paintNearby(d && d.venues);
    }).catch(function () { paintNearby([]); });
  }
  root.addEventListener('click', function (e) {
    var b = e.target.closest('[data-sle-rsvp]');
    if (b) {
      e.preventDefault();
      if (busy) return;
      var C = window.SLConnected;
      if (!C || !signedIn()) { toast('Sign in to RSVP.', '/login?next=' + encodeURIComponent(location.pathname), 'Sign in'); return; }
      var status = b.getAttribute('data-sle-rsvp'), prev = mine, removing = prev === status;
      mine = removing ? '' : status; paint(); busy = true;
      var req = removing ? C.request('/events/' + encodeURIComponent(id) + '/rsvp', { method: 'DELETE' })
        : C.request('/events/' + encodeURIComponent(id) + '/rsvp', { method: 'PUT', body: { status: status, audience: 'private', revision: revision } });
      req.then(function (d) {
        revision = (d && d.my_rsvp_revision) || revision + 1;
        toast(removing ? 'RSVP removed.' : (status === 'going' ? 'You’re going. Saved to your plans.' : 'Marked as interested.'), removing ? '' : '/plan-with-friends', removing ? '' : 'View');
      }).catch(function (err) {
        mine = prev; paint();
        toast((err && err.message) || 'Couldn’t save your RSVP. Try again.');
      }).then(function () { busy = false; });
      return;
    }
    var s = e.target.closest('[data-sle-share]');
    if (s) {
      e.preventDefault();
      var url = location.origin + '/events/' + id;
      if (navigator.share) { navigator.share({ title: title, url: url }).catch(function () {}); return; }
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { toast('Link copied.'); }, function () { toast(url); });
    }
  });
  if (document.readyState === 'complete') hydrate(); else window.addEventListener('load', hydrate);
})();
