(() => {
  'use strict';
  const lead = document.getElementById('inviteLead');
  const venues = document.getElementById('inviteVenues');
  const status = document.getElementById('inviteStatus');
  const actions = document.getElementById('inviteActions');
  const token = new URLSearchParams(location.search).get('token') || '';
  const next = '/business/invite?token=' + encodeURIComponent(token);

  function consumerToken() {
    try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; }
  }

  async function preview() {
    const response = await fetch('/api/business/team/invites/preview?token=' + encodeURIComponent(token), {cache: 'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'This invite is invalid or expired.');
    return data;
  }

  async function accept() {
    const session = consumerToken();
    if (!session) {
      location.href = '/login?next=' + encodeURIComponent(next);
      return;
    }
    const response = await fetch('/api/business/team/invites/accept', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + session},
      body: JSON.stringify({token}),
      cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      location.href = '/login?next=' + encodeURIComponent(next);
      return;
    }
    if (!response.ok) throw new Error(data.error || 'Could not accept this invite.');
    status.textContent = 'Invite accepted. Opening the business dashboard…';
    location.replace('/business');
  }

  (async () => {
    if (!/^[0-9a-f]{64}$/.test(token)) {
      lead.textContent = 'This invite link is missing or incomplete.';
      return;
    }
    try {
      const invite = await preview();
      lead.innerHTML = 'You were invited as <strong class="gold">' + invite.role + '</strong> for the venues below. Sign in with <strong>' + invite.email + '</strong> to accept.';
      venues.innerHTML = (invite.venues || []).map(venue => '<li>' + venue.name + (venue.neighborhood ? ' · ' + venue.neighborhood : '') + '</li>').join('');
      if (!consumerToken()) {
        actions.innerHTML = '<a class="btn btn-gold" href="/login?next=' + encodeURIComponent(next) + '">Sign in to accept</a>' +
          '<a class="btn btn-out" href="/signup?next=' + encodeURIComponent(next) + '">Create an account</a>';
      } else {
        actions.innerHTML = '<button class="btn btn-gold" type="button" id="acceptInvite">Accept invite</button>';
        document.getElementById('acceptInvite').addEventListener('click', () => accept().catch(error => { status.textContent = error.message; }));
      }
    } catch (error) {
      lead.textContent = error.message;
    }
  })();
})();
