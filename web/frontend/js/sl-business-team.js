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

  function renderMembers(payload, user) {
    const host = $('bdTeamMembers');
    if (!host) return;
    const manage = canManage(user);
    const rows = [...(payload.members || []).map(member => ({...member, kind: 'member'})),
      ...(payload.invites || []).map(invite => ({...invite, kind: 'invite'}))];
    if (!rows.length) {
      host.innerHTML = '<p style="color:var(--dim);margin:0">No teammates yet.</p>';
      return;
    }
    host.innerHTML = rows.map(row => {
      if (row.kind === 'invite') {
        return `<div class="bd-team-row"><div><div>${esc(row.email)}</div><div class="bd-team-role">Pending ${esc(row.role)}</div></div>
          ${manage ? `<button class="bd-b bd-b-o" type="button" data-revoke="${esc(row.id)}">Revoke invite</button>` : ''}</div>`;
      }
      return `<div class="bd-team-row"><div><div>${esc(row.display_name || row.email)}</div><div style="color:var(--dim);font-size:12px">${esc(row.email)}</div><div class="bd-team-role">${esc(row.role)}</div></div>
        ${manage ? `<div style="display:flex;gap:8px;flex-wrap:wrap">
          <select class="bd-form-select" data-role="${esc(row.id)}" aria-label="Role for ${esc(row.email)}">
            <option value="owner"${row.role==='owner'?' selected':''}>Owner</option>
            <option value="manager"${row.role==='manager'?' selected':''}>Manager</option>
            <option value="staff"${row.role==='staff'?' selected':''}>Staff</option>
          </select>
          <button class="bd-b bd-b-o" type="button" data-remove="${esc(row.id)}">Remove</button>
        </div>` : ''}</div>`;
    }).join('');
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

  async function load(user) {
    const tab = $('bdTeamTab');
    const inviteCard = $('bdTeamInviteCard');
    if (!user || !user.venue_id) {
      if (tab) tab.hidden = true;
      return;
    }
    const manage = canManage(user);
    if (tab) tab.hidden = !manage && user.team_role !== 'owner' && user.role !== 'business';
    if (tab) tab.hidden = false;
    if (inviteCard) inviteCard.hidden = !manage;
    if (!manage) {
      $('bdTeamLead').textContent = 'Your role is ' + (user.team_role || user.role) + '. Owners manage invites and role changes.';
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
      renderAudit(payload.audit);
    } catch (error) {
      $('bdTeamMembers').textContent = error.message;
    }
  }

  document.addEventListener('click', async event => {
    const user = window.SLBizAccess && window.SLBizAccess.user && window.SLBizAccess.user();
    if (!user || !user.venue_id) return;
    const revoke = event.target.closest('[data-revoke]');
    const remove = event.target.closest('[data-remove]');
    try {
      if (revoke) {
        await api('/team/invites/' + revoke.dataset.revoke + '/revoke', {method: 'POST', body: JSON.stringify({venue_id: user.venue_id})});
        await load(user);
      }
      if (remove) {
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
    if (!select || !user) return;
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
      await load(user);
    } catch (error) {
      status.textContent = error.message;
    }
  });

  window.SLBizTeam = {load};
})();
