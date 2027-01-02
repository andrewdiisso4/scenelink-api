(() => {
  'use strict';
  const signedOut = document.getElementById('keysSignedOut');
  const signedIn = document.getElementById('keysSignedIn');
  const list = document.getElementById('keyList');
  const status = document.getElementById('keysStatus');
  const fresh = document.getElementById('freshKey');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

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
      list.innerHTML = '<p class="dev-muted">No keys yet.</p>';
      return;
    }
    list.innerHTML = keys.map(key => `<div class="key-row">
      <div class="key-copy"><strong>${esc(key.name)}</strong><span>${esc(key.prefix)}…</span><span>${key.revoked_at ? 'Revoked' : (key.last_used_at ? 'Last used ' + esc(new Date(key.last_used_at).toLocaleString()) : 'Never used')}</span></div>
      ${key.revoked_at ? '' : `<button class="key-revoke" type="button" data-revoke="${esc(key.id)}">Revoke</button>`}
    </div>`).join('');
  }

  function showFresh(key) {
    fresh.hidden = false;
    fresh.className = 'fresh-box';
    fresh.innerHTML = '<strong>Copy this key now</strong><p class="dev-muted" style="margin:6px 0 0">This is the only time the full key is shown.</p><code id="freshKeyValue"></code><button class="dev-gold" type="button" id="copyFreshKey">Copy</button>';
    document.getElementById('freshKeyValue').textContent = key;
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
      showFresh(created.key);
      await load();
    } catch (error) {
      status.textContent = error.message;
    }
  });

  fresh.addEventListener('click', async event => {
    if (!event.target.closest('#copyFreshKey')) return;
    const value = document.getElementById('freshKeyValue')?.textContent || '';
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = 'Key copied.';
    } catch (_) {
      status.textContent = 'Copy the key from the box above.';
    }
  });

  list.addEventListener('click', async event => {
    const button = event.target.closest('[data-revoke]');
    if (!button) return;
    if (!window.confirm('Revoke this API key? Apps using it will stop working.')) return;
    try {
      await api('/keys/' + button.dataset.revoke, {method: 'DELETE'});
      await load();
    } catch (error) {
      status.textContent = error.message;
    }
  });

  load();
})();
