/* Dedicated reset entry point. Token stays in this closure only. */
(function () {
  'use strict';
  var business = /^\/business-reset-password(?:\.html)?\/?$/.test(window.location.pathname);
  var endpoint = business ? '/api/business/reset-password' : '/api/auth/reset-password';
  var token = '';
  var safeUrl = false;
  var initialHref = window.location.hash + window.location.search;
  try {
    var fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    var query = new URLSearchParams(window.location.search);
    var tokens = fragment.has('token') ? fragment.getAll('token') : query.getAll('token');
    // Reject ambiguous links rather than choosing between two different tokens.
    if (fragment.has('token') && query.has('token') && query.getAll('token').some(function (value) { return value !== tokens[0]; })) tokens = [];
    if (tokens.length === 1 && /^[a-f0-9]{64}$/i.test(tokens[0])) token = tokens[0];
  } catch (_) { token = ''; }
  try {
    window.history.replaceState(null, '', window.location.pathname);
    safeUrl = true;
  } catch (_) { token = ''; }

  function requestJSON(endpoint, payload) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null, timer;
    var timeout = new Promise(function (_resolve, reject) {
      timer = setTimeout(function () {
        var error = new Error('Account service timed out'); error.code = 'ACCOUNT_TIMEOUT'; reject(error);
        if (controller) controller.abort();
      }, 15000);
    });
    var request = Promise.resolve().then(function () {
      return fetch(endpoint, {
        method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'same-origin', signal: controller && controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
    }).then(async function (response) {
      return { response: response, body: await response.json().catch(function () { return null; }) };
    });
    return Promise.race([request, timeout]).finally(function () { clearTimeout(timer); });
  }
  function init() {
    var form = document.getElementById('resetForm');
    var password = document.getElementById('newPassword');
    var confirm = document.getElementById('confirmPassword');
    var submit = document.getElementById('resetSubmit');
    var status = document.getElementById('resetStatus');
    if (!form || !password || !confirm || !submit || !status) return;
    var busy = false;
    function message(text, kind) { status.textContent = text; status.setAttribute('data-kind', kind || ''); }
    var toggles = document.querySelectorAll ? document.querySelectorAll('[data-password-toggle]') : [];
    function disabled(value) {
      password.disabled = value; confirm.disabled = value; submit.disabled = value;
      Array.from(toggles).forEach(function (button) { button.disabled = value; });
    }
    Array.from(toggles).forEach(function (button) {
      button.addEventListener('click', function () {
        var input = document.getElementById(button.getAttribute('data-password-toggle'));
        var show = input.type === 'password'; input.type = show ? 'text' : 'password';
        button.textContent = show ? 'Hide' : 'Show'; button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        button.setAttribute('aria-pressed', String(show));
      });
    });
    var requestForm = document.getElementById('requestForm');
    function showRequest(note, kind) {
      // No usable token: offer the "email me a link" step instead of a dead password form.
      if (!requestForm) { disabled(true); message(note || 'This reset link is missing or invalid. Return to SceneLink and request a new password reset link.', 'error'); return; }
      form.hidden = true; requestForm.hidden = false;
      var title = document.getElementById('accountTitle'), intro = document.getElementById('accountIntro');
      if (title) title.textContent = 'Reset your password';
      if (intro) intro.textContent = 'Enter the email on your SceneLink account and we’ll send you a link to choose a new password.';
      message(note || '', kind || '');
    }
    if (requestForm) {
      var reqEmail = document.getElementById('requestEmail'), reqBtn = document.getElementById('requestSubmit'), sending = false;
      requestForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        if (sending) return;
        var value = String(reqEmail.value || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) { message('Enter the email address on your account.', 'error'); reqEmail.focus(); return; }
        sending = true; reqBtn.disabled = true; reqEmail.disabled = true; reqBtn.textContent = 'Sending…';
        message('Sending your reset link…');
        try {
          var result = await requestJSON(business ? '/api/business/forgot-password' : '/api/auth/forgot-password', { email: value });
          var status = result.response.status;
          if (result.response.ok) {
            requestForm.hidden = true;
            message('Check your inbox. If ' + value + ' has a SceneLink account, a reset link is on its way. It expires in 1 hour. Not there? Check spam, or contact us.', 'success');
            return;
          }
          if (status === 429) message('Too many reset requests. Please wait a few minutes and try again.', 'error');
          else if (status === 503) message('Password reset email is temporarily unavailable. Please try again later or contact info@scenelink.app.', 'error');
          else message((result.body && result.body.error) || 'We couldn’t send a reset link. Please try again.', 'error');
        } catch (_) {
          message('Unable to reach SceneLink. Check your connection and try again.', 'error');
        } finally {
          sending = false; reqBtn.disabled = false; reqEmail.disabled = false; reqBtn.textContent = 'Email me a reset link';
        }
      });
    }
    if (!token || !safeUrl) {
      disabled(true);
      showRequest(token === '' && /token=/.test(String(initialHref)) ? 'That reset link is invalid or incomplete. Request a new one below.' : '');
      return;
    }
    disabled(false);
    message('Enter and confirm your new password.');
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (busy || !token) return;
      if (password.value.length < 8) { message('Use a password with at least 8 characters.', 'error'); password.focus(); return; }
      if (new TextEncoder().encode(password.value).length > 72) { message('Use a password of no more than 72 UTF-8 bytes (some characters use more than one byte).', 'error'); password.focus(); return; }
      if (password.value !== confirm.value) { message('The passwords do not match.', 'error'); confirm.focus(); return; }
      busy = true;
      disabled(true);
      message('Resetting your password…');
      try {
        var result = await requestJSON(endpoint, { token: token, password: password.value });
        var response = result.response;
        if (!response.ok) {
          if (response.status === 400) { token = ''; showRequest('That reset link is invalid or has expired. Request a new one below.', 'error'); return; }
          else if (response.status === 429) message('Too many attempts. Please wait before trying again.', 'error');
          else message('Password reset is temporarily unavailable. Please try again later.', 'error');
          return;
        }
        if (!result.body || result.body.ok !== true) {
          message('The password change could not be confirmed. Try signing in or request a fresh link.', 'error');
          return;
        }
        token = '';
        password.value = '';
        confirm.value = '';
        form.hidden = true;
        message('Your password has been reset. Return to SceneLink to log in with your new password.', 'success');
      } catch (_) {
        message('Unable to reach the reset service. Your password reset was not confirmed. Try signing in with the new password, or request a fresh reset link.', 'error');
      } finally {
        busy = false;
        disabled(!token);
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
