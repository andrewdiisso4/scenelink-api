(() => {
  'use strict';
  const signedOut = document.getElementById('keysSignedOut');
  const signedIn = document.getElementById('keysSignedIn');
  const list = document.getElementById('keyList');
  const status = document.getElementById('keysStatus');
  const fresh = document.getElementById('freshKey');

  function session() {
    try {
      return localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_biz_token') || '';
    } catch (_) { return ''; }
  }

  async function api(path, options = {}) {
    const headers = {'Content-Type': 'application/json', ...(options.headers || {})};
    const token = session();
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch('/api/developer' + path, {...options, headers, cache: 'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not update API keys.');
    return data;
  }

  function render(keys) {
    if (!keys.length) {
      list.innerHTML = '<p>No keys yet.</p>';
      return;
    }
    list.innerHTML = keys.map(key => `<div class="key-row">
      <div><strong>${key.name}</strong><div>${key.prefix}… · ${key.revoked_at ? 'Revoked' : (key.last_used_at ? 'Last used ' + new Date(key.last_used_at).toLocaleString() : 'Never used')}</div></div>
      ${key.revoked_at ? '' : `<button class="out" type="button" data-revoke="${key.id}">Revoke</button>`}
    </div>`).join('');
  }

  async function load() {
    if (!session()) {
      signedOut.hidden = false;
      signedIn.hidden = true;
      return;
    }
    signedOut.hidden = true;
    signedIn.hidden = false;
    try {
      const data = await api('/keys');
      render(data.keys || []);
    } catch (error) {
      status.textContent = error.message;
    }
  }

  document.getElementById('createKeyForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const created = await api('/keys', {method: 'POST', body: JSON.stringify({name: document.getElementById('keyName').value})});
      fresh.textContent = 'Copy this key now: ' + created.key;
      await load();
    } catch (error) {
      status.textContent = error.message;
    }
  });

  list.addEventListener('click', async event => {
    const button = event.target.closest('[data-revoke]');
    if (!button) return;
    try {
      await api('/keys/' + button.dataset.revoke, {method: 'DELETE'});
      await load();
    } catch (error) {
      status.textContent = error.message;
    }
  });

  load();
})();
