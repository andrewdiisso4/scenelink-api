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
  function paintRetain(event) {
    if (!event) return;
    Array.prototype.forEach.call(root.querySelectorAll('[data-sle-follow]'), function (b) {
      var kind = b.getAttribute('data-sle-follow');
      var on = kind === 'venue' ? !!event.following_venue : !!event.following_attraction;
      b.setAttribute('aria-pressed', String(on));
      b.textContent = on ? (kind === 'venue' ? 'Following venue' : 'Following artist') : (kind === 'venue' ? 'Follow venue' : 'Follow artist');
    });
    var remind = root.querySelector('[data-sle-remind]');
    if (remind) {
      remind.setAttribute('aria-pressed', String(!!event.reminder_enabled));
      remind.textContent = event.reminder_enabled ? 'Reminder on' : 'Remind me';
    }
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
        paintRetain(d.event);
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
        toast(removing ? 'RSVP removed.' : (status === 'going' ? 'You’re going. Saved to your plans.' : status === 'not_going' ? 'Marked as not going.' : 'Marked as interested.'), removing || status === 'not_going' ? '' : '/plan-with-friends?event_id=' + encodeURIComponent(id), removing || status === 'not_going' ? '' : 'Plan with friends');
      }).catch(function (err) {
        mine = prev; paint();
        toast((err && err.message) || 'Couldn’t save your RSVP. Try again.');
      }).then(function () { busy = false; });
      return;
    }
    var follow = e.target.closest('[data-sle-follow]');
    if (follow) {
      e.preventDefault();
      var C2 = window.SLConnected;
      if (!C2 || !signedIn()) { toast('Sign in to follow.', '/login?next=' + encodeURIComponent(location.pathname), 'Sign in'); return; }
      var kind = follow.getAttribute('data-sle-follow'), key = follow.getAttribute('data-follow-key'), label = follow.getAttribute('data-follow-label') || '';
      var on = follow.getAttribute('aria-pressed') === 'true';
      var reqFollow = on
        ? C2.request('/events/follows/' + encodeURIComponent(kind) + '/' + encodeURIComponent(key), { method: 'DELETE' })
        : C2.request('/events/follows', { method: 'PUT', body: { kind: kind, target_key: key, label: label } });
      reqFollow.then(function () {
        follow.setAttribute('aria-pressed', on ? 'false' : 'true');
        follow.textContent = on ? (kind === 'venue' ? 'Follow venue' : 'Follow artist') : (kind === 'venue' ? 'Following venue' : 'Following artist');
        toast(on ? 'Unfollowed.' : 'Following. New listed events will show in notifications.');
      }).catch(function (err) { toast((err && err.message) || 'Couldn’t update that follow.'); });
      return;
    }
    var remind = e.target.closest('[data-sle-remind]');
    if (remind) {
      e.preventDefault();
      var C3 = window.SLConnected;
      if (!C3 || !signedIn()) { toast('Sign in to get a reminder.', '/login?next=' + encodeURIComponent(location.pathname), 'Sign in'); return; }
      var reminded = remind.getAttribute('aria-pressed') === 'true';
      C3.request('/events/' + encodeURIComponent(id) + '/reminder', { method: 'PUT', body: { enabled: !reminded } }).then(function () {
        remind.setAttribute('aria-pressed', reminded ? 'false' : 'true');
        remind.textContent = reminded ? 'Remind me' : 'Reminder on';
        toast(reminded ? 'Reminder off.' : 'We’ll remind you in SceneLink before this event.');
      }).catch(function (err) { toast((err && err.message) || 'Couldn’t save that reminder.'); });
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
