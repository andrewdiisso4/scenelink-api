/* Venue team screen for the business dashboard. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function token() {
    return window.SLBizAccess && window.SLBizAccess.token && window.SLBizAccess.token();
  }

  async function api(path, options = {}) {
    const headers = {'Content-Type': 'application/json', ...(options.headers || {})};
    const session = token();
    if (session) headers.Authorization = 'Bearer ' + session;
    const response = await fetch('/api/business' + path, {...options, headers, cache: 'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'Team request failed'), {status: response.status});
    return data;
  }

  function canManage(user) {
    return user && (user.team_role === 'owner' || user.role === 'business' || (user.permissions || []).includes('team.manage'));
  }

  function initials(name) {
    const parts = String(name || 'S').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || 'S').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
  }

  function isSelf(member, user) {
    return member.email && user.email && member.email.toLowerCase() === user.email.toLowerCase();
  }

  function renderMembers(payload, user) {
    const host = $('bdTeamMembers');
    if (!host) return;
    const manage = canManage(user);
    const owners = (payload.members || []).filter(row => row.role === 'owner').length;
    if (!(payload.members || []).length) {
      host.innerHTML = '<p style="color:var(--dim);margin:0">No teammates yet.</p>';
      return;
    }
    host.innerHTML = payload.members.map(member => {
      const self = isSelf(member, user);
      const lastOwner = member.role === 'owner' && owners <= 1;
      const menu = manage && !self ? `<details class="bd-team-menu">
          <summary aria-label="Actions for ${esc(member.email)}">⋯</summary>
          <div class="bd-team-menu-pop">
            <label class="bd-team-you">Role</label>
            <select class="bd-form-select" data-role="${esc(member.id)}" ${lastOwner ? 'disabled title="The last owner cannot be demoted"' : ''}>
              <option value="owner"${member.role==='owner'?' selected':''}>Owner</option>
              <option value="manager"${member.role==='manager'?' selected':''} ${lastOwner ? 'disabled' : ''}>Manager</option>
              <option value="staff"${member.role==='staff'?' selected':''} ${lastOwner ? 'disabled' : ''}>Staff</option>
            </select>
            <button class="bd-b bd-b-o" type="button" data-remove="${esc(member.id)}" ${lastOwner ? 'disabled title="The last owner cannot be removed"' : ''}>Remove</button>
          </div>
        </details>` : (self ? '<span class="bd-team-you">You</span>' : '');
      return `<div class="bd-team-row">
        <div class="bd-team-avatar" aria-hidden="true">${esc(initials(member.display_name || member.email))}</div>
        <div class="bd-team-copy"><strong>${esc(member.display_name || member.email)}</strong><span>${esc(member.email)}</span></div>
        <span class="bd-team-pill">${esc(member.role)}</span>
        ${menu}
      </div>`;
    }).join('');
  }

  function renderInvites(invites, manage) {
    const host = $('bdTeamInvites');
    if (!host) return;
    if (!invites || !invites.length) {
      host.innerHTML = '<p style="color:var(--dim);margin:0">No pending invites.</p>';
      return;
    }
    host.innerHTML = invites.map(invite => `<div class="bd-team-row">
      <div class="bd-team-avatar" aria-hidden="true">${esc(initials(invite.email))}</div>
      <div class="bd-team-copy"><strong>${esc(invite.email)}</strong><span>Expires ${esc(new Date(invite.expires_at).toLocaleDateString())}</span></div>
      <span class="bd-team-pill">${esc(invite.role)}</span>
      ${manage ? `<div style="display:flex;gap:8px"><button class="bd-b bd-b-o" type="button" data-resend="${esc(invite.id)}">Resend</button><button class="bd-b bd-b-o" type="button" data-revoke="${esc(invite.id)}">Cancel</button></div>` : ''}
    </div>`).join('');
  }

  function renderAudit(rows) {
    const host = $('bdTeamAudit');
    if (!host) return;
    if (!rows || !rows.length) {
      host.textContent = 'No team changes yet.';
      return;
    }
    host.innerHTML = rows.map(row => `<div>${esc(row.action)} · ${esc(row.target_email || '')} · ${esc(new Date(row.created_at).toLocaleString())}</div>`).join('');
  }

  function setInviteOpen(open) {
    const card = $('bdTeamInviteCard');
    if (card) card.hidden = !open;
  }

  async function load(user) {
    const tab = $('bdTeamTab');
    const inviteOpen = $('bdTeamInviteOpen');
    if (!user || !user.venue_id) {
      if (tab) tab.hidden = true;
      return;
    }
    const manage = canManage(user);
    if (tab) tab.hidden = false;
    if (inviteOpen) inviteOpen.hidden = !manage;
    if (!manage) {
      $('bdTeamMembers').innerHTML = '<p style="color:var(--dim);margin:0">Ask an owner if you need a different role.</p>';
      return;
    }
    try {
      const venues = await api('/venues');
      const choices = $('bdTeamVenueChoices');
      choices.innerHTML = (venues.venues || []).map(venue =>
        `<label><input type="checkbox" name="venue" value="${esc(venue.id)}" ${venue.id === user.venue_id ? 'checked' : ''}> ${esc(venue.name)}</label>`
      ).join('');
      const payload = await api('/team?venue_id=' + encodeURIComponent(user.venue_id));
      renderMembers(payload, user);
      renderInvites(payload.invites, manage);
      renderAudit(payload.audit);
    } catch (error) {
      $('bdTeamMembers').textContent = error.message;
    }
  }

  document.addEventListener('click', async event => {
    if (event.target.closest('#bdTeamInviteOpen')) { setInviteOpen(true); $('bdTeamEmail')?.focus(); return; }
    if (event.target.closest('#bdTeamInviteClose')) { setInviteOpen(false); return; }
    const user = window.SLBizAccess && window.SLBizAccess.user && window.SLBizAccess.user();
    if (!user || !user.venue_id) return;
    const revoke = event.target.closest('[data-revoke]');
    const resend = event.target.closest('[data-resend]');
    const remove = event.target.closest('[data-remove]');
    try {
      if (revoke) {
        await api('/team/invites/' + revoke.dataset.revoke + '/revoke', {method: 'POST', body: JSON.stringify({venue_id: user.venue_id})});
        await load(user);
      }
      if (resend) {
        const result = await api('/team/invites/' + resend.dataset.resend + '/resend', {method: 'POST', body: JSON.stringify({venue_id: user.venue_id})});
        $('bdTeamInviteStatus').textContent = result.email_sent ? 'Invite resent.' : 'Invite refreshed. Share the new link if email is not configured.';
        await load(user);
      }
      if (remove && !remove.disabled) {
        await api('/team/members/' + remove.dataset.remove + '?venue_id=' + encodeURIComponent(user.venue_id), {method: 'DELETE'});
        await load(user);
      }
    } catch (error) {
      $('bdTeamInviteStatus').textContent = error.message;
    }
  });

  document.addEventListener('change', async event => {
    const select = event.target.closest('[data-role]');
    const user = window.SLBizAccess && window.SLBizAccess.user && window.SLBizAccess.user();
    if (!select || !user || select.disabled) return;
    try {
      await api('/team/members/' + select.dataset.role, {method: 'PATCH', body: JSON.stringify({venue_id: user.venue_id, role: select.value})});
      await load(user);
    } catch (error) {
      $('bdTeamInviteStatus').textContent = error.message;
    }
  });

  document.addEventListener('submit', async event => {
    if (event.target.id !== 'bdTeamInviteForm') return;
    event.preventDefault();
    const user = window.SLBizAccess && window.SLBizAccess.user && window.SLBizAccess.user();
    const status = $('bdTeamInviteStatus');
    const venueIds = [...document.querySelectorAll('#bdTeamVenueChoices input:checked')].map(input => input.value);
    try {
      const result = await api('/team/invites', {method: 'POST', body: JSON.stringify({
        email: $('bdTeamEmail').value, role: $('bdTeamRole').value, venue_ids: venueIds,
      })});
      status.textContent = result.email_sent ? 'Invite sent.' : 'Invite created. Share the link if email is not configured.';
      setInviteOpen(false);
      await load(user);
    } catch (error) {
      status.textContent = error.message;
    }
  });

  window.SLBizTeam = {load};
})();
