(() => {
  'use strict';
  const lead = document.getElementById('inviteLead');
  const venues = document.getElementById('inviteVenues');
  const status = document.getElementById('inviteStatus');
  const actions = document.getElementById('inviteActions');
  const token = new URLSearchParams(location.search).get('token') || '';
  const next = '/business/invite?token=' + encodeURIComponent(token);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function consumerToken() {
    try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; }
  }

  function roleLabel(role) {
    const value = String(role || '');
    return value ? value.charAt(0).toUpperCase() + value.slice(1) : 'teammate';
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
      const who = invite.invited_by || 'A venue owner';
      lead.innerHTML = esc(who) + ' invited you as <strong style="color:#D4AF37">' + esc(roleLabel(invite.role)) + '</strong>. Sign in with <strong>' + esc(invite.email) + '</strong> to accept.';
      venues.innerHTML = (invite.venues || []).map(venue => {
        const area = venue.neighborhood || venue.city || 'Boston';
        const photo = venue.image_url && /^(https:\/\/|\/)/.test(venue.image_url)
          ? '<img src="' + esc(venue.image_url) + '" alt="">'
          : '<span class="invite-initial" aria-hidden="true">' + esc(String(venue.name || 'V').charAt(0).toUpperCase()) + '</span>';
        return '<li class="invite-venue">' + photo + '<div><strong>' + esc(venue.name) + '</strong><span>' + esc(area) + '</span></div></li>';
      }).join('');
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
