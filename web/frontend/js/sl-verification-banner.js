/* Candidate-only helper; deploy only with the paired verification backend release.
   Only an explicit false email_verified flag plus an existing auth token qualifies. */
(function () {
  'use strict';
  var banner, button, status, busy = false, cooldownUntil = 0, timer;
  var bannerOwner, activeRequest, generation = 0;
  var layoutHeader, headerObserver;
  function alignBanner() {
    if (!banner || !layoutHeader) return;
    banner.style.marginTop = '0px';
    if (window.getComputedStyle(layoutHeader).position !== 'fixed') return;
    // Body spacing can still reflect the old, shorter header. Reserve only
    // its uncovered height; document coordinates keep this stable when scrolled.
    var start = banner.getBoundingClientRect().top + (window.scrollY || 0);
    banner.style.marginTop = Math.max(0, Math.ceil(layoutHeader.getBoundingClientRect().bottom - start)) + 'px';
  }
  function placeBanner() {
    layoutHeader = document.getElementById('mainHeader');
    if (!layoutHeader || layoutHeader.parentNode !== document.body) {
      layoutHeader = null; document.body.prepend(banner); return;
    }
    // The mobile header occupies normal flow; place the prompt after it, too.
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
    if (window.SLApi && typeof window.SLApi.getToken === 'function') return window.SLApi.getToken();
    return '';
  }
  function eligible() { var current = user(); return !!(current && current.email_verified === false && token()); }
  function owner() {
    var current = user(), authToken = token();
    var auth = window.SLAuth;
    // Token equality alone cannot detect queued cross-tab A -> B -> A changes.
    // Ordinary request epochs need not retire a canonical account's cooldown.
    var sessionGeneration = auth && typeof auth.accountSessionGeneration === 'function' ? auth.accountSessionGeneration() :
      auth && typeof auth.sessionEpoch === 'function' ? auth.sessionEpoch() : null;
    return current && current.email_verified === false && authToken ? { id: current.id || '', token: authToken, sessionGeneration: sessionGeneration } : null;
  }
  function sameOwner(left, right) {
    return !!(left && right && left.id === right.id && left.token === right.token && left.sessionGeneration === right.sessionGeneration);
  }
  function ownsRequest(request) {
    return activeRequest === request && request.generation === generation && request.banner === banner && sameOwner(request.owner, owner());
  }
  function message(text) { if (status) status.textContent = text; }
  function countdown() {
    if (!banner) return;
    var seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    button.disabled = busy || seconds > 0;
    button.textContent = seconds > 0 ? 'Resend available in ' + seconds + 's' : 'Resend verification email';
    if (seconds > 0) timer = setTimeout(countdown, 1000);
  }
  function cooldown(response) {
    var raw = response.headers && response.headers.get('Retry-After');
    var seconds = raw && /^\d+$/.test(raw) ? Number(raw) : 60;
    seconds = Math.max(1, Math.min(seconds, 3600));
    cooldownUntil = Date.now() + seconds * 1000;
  }
  async function resend() {
    refresh();
    if (busy || Date.now() < cooldownUntil || !eligible()) return;
    busy = true; button.disabled = true; message('Requesting a verification email…');
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var request = { owner: bannerOwner, banner: banner, generation: generation }, timeoutTimer, cancelRequest;
    var cancelled = new Promise(function (_resolve, reject) { cancelRequest = reject; });
    var timeout = new Promise(function (_resolve, reject) {
      timeoutTimer = setTimeout(function () {
        reject(new Error('Verification request timed out'));
        if (controller) controller.abort();
      }, 15000);
    });
    request.cancel = function () {
      clearTimeout(timeoutTimer);
      cancelRequest(new Error('Verification request no longer belongs to this session'));
      if (controller) controller.abort();
    };
    activeRequest = request;
    try {
      var response = await Promise.race([fetch('/api/auth/verification/request', {
        // An origin-only referrer preserves CORS without exposing this page's path.
        method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'strict-origin',
        signal: controller && controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + request.owner.token }, body: '{}'
      }), timeout, cancelled]);
      if (!ownsRequest(request)) return;
      if (response.status === 202) { message('If verification is needed, an email has been requested. Check your inbox and spam folder; delivery is not confirmed.'); cooldown(response); }
      else if (response.status === 429) { message('Too many requests. Please wait before requesting another email.'); cooldown(response); }
      else if (response.status === 401) message('Your session has expired. Sign in again to request verification.');
      else if (response.status === 503) message('Verification email is temporarily unavailable. Please try again later.');
      else if (response.ok) message('The request completed. Refresh your account to check verification status.');
      else message('The verification email could not be requested. Please try again later.');
    } catch (_) {
      if (ownsRequest(request)) message('Unable to reach the email service. Your request was not confirmed. Please try again.');
    } finally {
      clearTimeout(timeoutTimer);
      if (activeRequest === request) {
        var current = ownsRequest(request);
        activeRequest = null; busy = false;
        if (current) countdown(); else refresh();
      }
    }
  }
  function clearBanner() {
    generation += 1;
    if (activeRequest) {
      var request = activeRequest; activeRequest = null; request.cancel();
    }
    releaseLayout();
    if (banner) banner.remove();
    banner = button = status = bannerOwner = null;
    if (timer) clearTimeout(timer);
    timer = null; cooldownUntil = 0; busy = false;
  }
  function refresh() {
    if (!document.body) return;
    var current = owner();
    if (banner && sameOwner(current, bannerOwner)) return;
    clearBanner();
    if (!current) return;
    bannerOwner = current;
    banner = document.createElement('aside');
    banner.id = 'slVerificationBanner'; banner.setAttribute('aria-label', 'Email verification');
    banner.style.cssText = 'padding:16px;background:#18150d;color:#f5f5f5;border-bottom:1px solid #d4af37;font:14px/1.5 system-ui';
    var title = document.createElement('p'); title.textContent = 'Please verify your email address. Until verified, you can browse but cannot post, connect, or send messages.';
    status = document.createElement('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    button = document.createElement('button'); button.type = 'button'; button.textContent = 'Resend verification email';
    button.style.cssText = 'padding:10px 16px;background:#d4af37;color:#111;border:1px solid #d4af37;border-radius:6px;font:inherit;cursor:pointer';
    button.addEventListener('click', resend);
    banner.appendChild(title); banner.appendChild(status); banner.appendChild(button); placeBanner();
    countdown();
  }
  window.addEventListener('sl-auth-ready', refresh);
  window.addEventListener('sl-auth-changed', refresh);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, { once: true }); else refresh();
})();
