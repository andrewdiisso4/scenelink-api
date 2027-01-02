/* Compact email-verification bar (launch v1).
   "Verify your email to post and connect · Resend", with Change email and Hide in an overflow menu.
   Only an explicit false email_verified flag plus an existing auth token qualifies. Unverified people
   are still signed in and can save venues and make private lists. */
(function () {
  'use strict';
  var banner, button, status, text, more, menu, closeBtn, form, busy = false, cooldownUntil = 0, timer, failed = false;
  var layoutHeader, headerObserver;
  var DISMISS_KEY = 'sl-verify-bar-hidden';
  function alignBanner() {
    if (!banner || !layoutHeader) return;
    banner.style.marginTop = '0px';
    if (window.getComputedStyle(layoutHeader).position !== 'fixed') return;
    var start = banner.getBoundingClientRect().top + (window.scrollY || 0);
    banner.style.marginTop = Math.max(0, Math.ceil(layoutHeader.getBoundingClientRect().bottom - start)) + 'px';
  }
  function placeBanner() {
    layoutHeader = document.getElementById('mainHeader') || document.getElementById('slHeader');
    if (!layoutHeader || layoutHeader.parentNode !== document.body) {
      layoutHeader = null; document.body.prepend(banner); return;
    }
    layoutHeader.insertAdjacentElement('afterend', banner);
    alignBanner();
    window.addEventListener('resize', alignBanner);
    if (typeof window.ResizeObserver === 'function') {
      headerObserver = new window.ResizeObserver(alignBanner);
      headerObserver.observe(layoutHeader);
    }
  }
  function releaseLayout() {
    if (headerObserver) headerObserver.disconnect();
    headerObserver = layoutHeader = null;
    window.removeEventListener('resize', alignBanner);
  }
  function user() { return (window.SLAuth && typeof window.SLAuth.user === 'function' ? window.SLAuth.user() : null) || window.SL_USER; }
  function token() {
    if (window.SLAuth && typeof window.SLAuth.getToken === 'function') return window.SLAuth.getToken();
    if (window.SLAuth && typeof window.SLAuth.token === 'function') return window.SLAuth.token();
    if (window.SLApi && typeof window.SLApi.getToken === 'function') return window.SLApi.getToken();
    return '';
  }
  function dismissed() { try { var u = user(); return !!(u && window.sessionStorage && window.sessionStorage.getItem(DISMISS_KEY) === String(u.id || '1')); } catch (_) { return false; } }
  function eligible() { var current = user(); return !!(current && current.email_verified === false && token()) && !dismissed(); }
  function message(msg, kind) {
    if (!status) return;
    status.textContent = msg;
    if (status.setAttribute) status.setAttribute('data-kind', kind || '');
    if (banner && banner.setAttribute) banner.setAttribute('data-state', kind || '');
  }
  function countdown() {
    if (!banner) return;
    var seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    button.disabled = busy || seconds > 0;
    button.textContent = busy ? 'Sending…' : seconds > 0 ? 'Resend in ' + seconds + 's' : failed ? 'Retry' : 'Resend';
    if (seconds > 0) timer = setTimeout(countdown, 1000);
  }
  function cooldown(response) {
    var raw = response.headers && response.headers.get('Retry-After');
    var seconds = raw && /^\d+$/.test(raw) ? Number(raw) : 60;
    seconds = Math.max(1, Math.min(seconds, 3600));
    cooldownUntil = Date.now() + seconds * 1000;
  }
  function post(path, body) {
    return fetch(path, {
      method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'same-origin',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() }, body: body || '{}'
    });
  }
  async function resend() {
    if (busy || Date.now() < cooldownUntil || !eligible()) return;
    busy = true; failed = false; countdown(); message('', '');
    try {
      var response = await post('/api/auth/verification/request');
      if (response.status === 202) { message('Sent. Check your inbox and spam folder.', 'ok'); cooldown(response); }
      else if (response.status === 429) { message('Just sent one. Try again in a minute.', 'wait'); cooldown(response); }
      else if (response.status === 401) { failed = true; message('Sign in again to resend.', 'error'); }
      else if (response.ok) message('Done. Refresh to check your status.', 'ok');
      else { failed = true; message('Couldn’t send right now.', 'error'); }
    } catch (_) { failed = true; message('You seem to be offline. Your request was not confirmed.', 'error'); }
    finally { busy = false; countdown(); }
  }
  function closeMenu() { if (menu) { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); } }
  function toggleMenu() { if (!menu) return; var open = menu.hidden; menu.hidden = !open; more.setAttribute('aria-expanded', String(open)); }
  function dismiss() {
    try { var u = user(); window.sessionStorage.setItem(DISMISS_KEY, String((u && u.id) || '1')); } catch (_) {}
    teardown();
  }
  function openChange() {
    closeMenu();
    if (form) { form.hidden = false; return; }
    form = document.createElement('form');
    form.className = 'slvb-form';
    form.setAttribute('novalidate', '');
    var email = document.createElement('input'); email.type = 'email'; email.name = 'email'; email.required = true; email.autocomplete = 'email'; email.placeholder = 'New email address';
    email.setAttribute('aria-label', 'New email address');
    var pw = document.createElement('input'); pw.type = 'password'; pw.name = 'password'; pw.required = true; pw.autocomplete = 'current-password'; pw.placeholder = 'Your password';
    pw.setAttribute('aria-label', 'Your password');
    var save = document.createElement('button'); save.type = 'submit'; save.className = 'slvb-btn'; save.textContent = 'Send link';
    var cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'slvb-link'; cancel.textContent = 'Cancel';
    cancel.addEventListener('click', function () { form.hidden = true; });
    form.appendChild(email); form.appendChild(pw); form.appendChild(save); form.appendChild(cancel);
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (busy) return;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { message('Enter a valid email.', 'error'); email.focus(); return; }
      busy = true; save.disabled = true; save.textContent = 'Sending…';
      try {
        var r = await post('/api/auth/verification/change-email', JSON.stringify({ email: email.value.trim(), password: pw.value }));
        var data = null; try { data = await r.json(); } catch (_) {}
        if (r.status === 202) {
          var u = user(); if (u && data && data.email) u.email = data.email;
          if (window.SLAuth && typeof window.SLAuth.refresh === 'function') { try { window.SLAuth.refresh(); } catch (_) {} }
          form.hidden = true; pw.value = '';
          message(data && data.verification_delivery === 'sent' ? 'Email updated. We sent a new link to ' + data.email + '.' : 'Email updated to ' + (data && data.email) + '. Tap Resend to get the link.', data && data.verification_delivery === 'sent' ? 'ok' : 'wait');
        } else message((data && data.error) || 'Couldn’t change your email right now.', 'error');
      } catch (_) { message('You seem to be offline. Try again.', 'error'); }
      finally { busy = false; save.disabled = false; save.textContent = 'Send link'; }
    });
    banner.appendChild(form);
    email.focus && email.focus();
  }
  function teardown() {
    releaseLayout();
    if (banner) banner.remove(); banner = button = status = text = more = menu = closeBtn = form = null;
    if (timer) clearTimeout(timer);
  }
  function refresh() {
    if (!document.body) return;
    if (!eligible()) { teardown(); return; }
    if (banner) return;
    banner = document.createElement('aside');
    banner.id = 'slVerificationBanner'; banner.className = 'slvb'; banner.setAttribute('aria-label', 'Email verification');
    text = document.createElement('p'); text.className = 'slvb-text'; text.textContent = 'Verify your email to post and connect';
    status = document.createElement('p'); status.className = 'slvb-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    button = document.createElement('button'); button.type = 'button'; button.className = 'slvb-btn'; button.textContent = 'Resend';
    button.addEventListener('click', resend);
    more = document.createElement('button'); more.type = 'button'; more.className = 'slvb-more'; more.setAttribute('aria-label', 'More options'); more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false');
    more.textContent = '⋯';
    more.addEventListener('click', toggleMenu);
    menu = document.createElement('div'); menu.className = 'slvb-menu'; menu.setAttribute('role', 'menu'); menu.hidden = true;
    var change = document.createElement('button'); change.type = 'button'; change.setAttribute('role', 'menuitem'); change.textContent = 'Change email';
    change.addEventListener('click', openChange);
    var hide = document.createElement('button'); hide.type = 'button'; hide.setAttribute('role', 'menuitem'); hide.textContent = 'Hide for now';
    hide.addEventListener('click', dismiss);
    menu.appendChild(change); menu.appendChild(hide);
    closeBtn = document.createElement('button'); closeBtn.type = 'button'; closeBtn.className = 'slvb-close'; closeBtn.setAttribute('aria-label', 'Hide the verification reminder'); closeBtn.textContent = '×';
    closeBtn.addEventListener('click', dismiss);
    banner.appendChild(text); banner.appendChild(status); banner.appendChild(button); banner.appendChild(more); banner.appendChild(menu); banner.appendChild(closeBtn);
    placeBanner();
    countdown();
  }
  window.addEventListener('sl-auth-ready', refresh);
  window.addEventListener('sl-auth-changed', refresh);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, { once: true }); else refresh();

  var pendingAction = null;
  var prompt = null;
  function showGate() {
    if (prompt) { prompt.hidden = false; return; }
    prompt = document.createElement('aside');
    prompt.id = 'slVerifyGate';
    prompt.className = 'slvb slvb-gate';
    prompt.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(148px + env(safe-area-inset-bottom,0px));z-index:1400;display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:14px;border-radius:16px;border:1px solid rgba(227,188,84,.55);background:#1a1710;color:#f5f1e6;box-shadow:0 16px 40px rgba(0,0,0,.45)';
    prompt.setAttribute('role', 'dialog');
    prompt.setAttribute('aria-label', 'Verify your email');
    prompt.innerHTML = '<p class="slvb-text">Verify your email to post, RSVP, plan, or message. Saving places and private lists still works.</p><p class="slvb-status" role="status"></p><button type="button" class="slvb-btn" data-verify-resend>Resend verification email</button>';
    prompt.querySelector('[data-verify-resend]').addEventListener('click', async function () {
      var statusEl = prompt.querySelector('.slvb-status');
      statusEl.textContent = 'Sending…';
      try {
        var response = await post('/api/auth/verification/request');
        statusEl.textContent = response.status === 202 || response.ok ? 'Sent. Check your inbox, then come back. We’ll finish what you started.' : 'Couldn’t send right now. Try again in a minute.';
      } catch (_) { statusEl.textContent = 'You seem to be offline. Your request was not confirmed.'; }
    });
    document.body.appendChild(prompt);
  }
  async function resumeIfVerified() {
    if (!pendingAction || !token()) return;
    try {
      var action = pendingAction;
      var response = await originalFetch(action.url, action.init);
      var payload = await response.clone().json().catch(function () { return null; });
      if (response.status === 403 && payload && payload.code === 'EMAIL_VERIFICATION_REQUIRED') return;
      if (!response.ok) return;
      pendingAction = null;
      if (prompt) prompt.hidden = true;
      window.dispatchEvent(new CustomEvent('sl-verification-resumed'));
    } catch (_) {}
  }
  if (!window.__slVerifyFetch && typeof window.fetch === 'function') {
    window.__slVerifyFetch = true;
    var originalFetch = window.fetch.bind(window);
    window.fetch = async function (input, init) {
      var response = await originalFetch(input, init);
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        if (response.status === 403 && method !== 'GET' && url.indexOf('/api/') !== -1) {
          var payload = await response.clone().json().catch(function () { return null; });
          if (payload && payload.code === 'EMAIL_VERIFICATION_REQUIRED') {
            pendingAction = { url: url, init: init || {} };
            showGate();
          }
        }
      } catch (_) {}
      return response;
    };
    window.addEventListener('focus', resumeIfVerified);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) resumeIfVerified(); });
    if (typeof setInterval === 'function') setInterval(resumeIfVerified, 8000);
  }
})();
