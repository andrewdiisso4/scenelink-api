/* =========================================================================
   SL AUTH UI — Premium login / signup / forgot-password modal.
   Depends on: SLAuth (sl-auth-core.js).
   Exposes: window.SLAuthUI = { open, close }
   ========================================================================= */
(function(){
  'use strict';

  if (window.SLAuthUI && window.SLAuthUI.__ui === true) return;

  var recoveryEpoch = 0;
  function resetRecovery(){
    recoveryEpoch++;
    if (!overlay) return;
    var btn = overlay.querySelector('[data-form="forgot"] .sl-auth-submit');
    if (btn) { btn.disabled = false; btn.textContent = "Send reset link"; }
  }
  var MOUNTED = false;
  var overlay = null;
  var previousFocus = null, previousOverflow = null, backgroundNodes = [];

  function el(tag, attrs, html){
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs){ n.setAttribute(k, attrs[k]); }
    if (html != null) n.innerHTML = html;
    return n;
  }

  function inAppBrowser(){
    var ua = navigator.userAgent || '';
    if (/Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|Line\/|TikTok|musical_ly|Bytedance|LinkedInApp|Twitter|Snapchat|Pinterest|MicroMessenger|WhatsApp|GSA\/|Slack|Reddit|KAKAOTALK|Discord|Telegram|Gmail/i.test(ua)) return true;
    if (/Android/i.test(ua) && /;\s*wv\)/i.test(ua)) return true;
    var ios = /iPhone|iPad|iPod/i.test(ua);
    if (!ios) return false;
    if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return false;
    if (/Safari\//i.test(ua) && /Version\//i.test(ua)) return false;
    return /AppleWebKit/i.test(ua);
  }
  function inAppBannerHTML(){
    if (!inAppBrowser()) return '';
    return [
      '<div class="sl-inapp-banner" data-inapp-banner>',
      '  <p>Using an in-app browser? Open SceneLink in Safari for Google or Apple sign-in, or continue with email below.</p>',
      '  <div class="sl-inapp-actions">',
      '    <button type="button" data-copy-link>Copy link</button>',
      '    <span data-copy-status role="status" aria-live="polite"></span>',
      '  </div>',
      '  <input class="sl-auth-input" data-copy-fallback readonly hidden aria-label="Page link to open in Safari">',
      '</div>'
    ].join('');
  }
  function oauthButtonsHTML(){
    var appleEnabled = !!(window.SL_CONFIG && window.SL_CONFIG.APPLE_ENABLED);
    var googleEnabled = !!(window.SL_CONFIG && window.SL_CONFIG.GOOGLE_CLIENT_ID);
    var html = '<div class="sl-oauth-stack">';
    if (googleEnabled) {
      html += '<div data-google-host aria-label="Sign in with Google"></div>' +
        '<button type="button" class="sl-oauth-btn" data-oauth="google-retry">Loading Google…</button>';
    }
    // Apple shows only when it is switched on in config.js (backend APPLE_CLIENT_ID + Apple return URL set up). No "coming soon" button.
    if (appleEnabled && window.SL_CONFIG.APPLE_CLIENT_ID) {
      var disabled = false;
      html += [
        '<button type="button" class="sl-oauth-btn sl-oauth-apple' + (disabled ? ' is-disabled' : '') + '" ',
        '        data-oauth="apple"' + (disabled ? ' aria-disabled="true"' : '') + '>',
        '  <span class="sl-oauth-icon" aria-hidden="true">',
        '    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">',
        '      <path d="M16.365 1.43c0 1.14-.468 2.28-1.23 3.1-.84.9-2.206 1.596-3.3 1.5-.138-1.1.42-2.25 1.15-2.97.82-.82 2.208-1.44 3.38-1.63zM20.94 17.1c-.546 1.26-.81 1.83-1.51 2.95-.98 1.57-2.36 3.52-4.07 3.53-1.52.01-1.91-.99-3.97-.98-2.07.01-2.5 1-4.02.98-1.71-.02-3.02-1.78-4-3.35C1.64 15.32.82 9.88 3.73 6.95c1.47-1.48 3.32-2.36 4.99-2.36 1.7 0 2.77.93 4.17.93 1.36 0 2.19-.93 4.15-.93 1.48 0 3.05.81 4.18 2.2-3.68 2.01-3.08 7.27-.28 10.31z"/>',
        '    </svg>',
        '  </span>',
        '  <span>' + (disabled ? 'Apple Sign In — coming soon' : 'Continue with Apple') + '</span>',
        '</button>'
      ].join('');
    }
    html += '</div>';
    if (googleEnabled || appleEnabled) {
      html += '<div class="sl-auth-or">or continue with email</div>';
    }
    return html;
  }

  function build(){
    if (MOUNTED) return;
    overlay = el('div', { class: 'sl-auth-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'slAuthTitle', 'aria-describedby': 'slAuthSubtitle', tabindex: '-1' });
    overlay.innerHTML = [
      '<div class="sl-auth-modal">',
      '  <button type="button" class="sl-auth-close" aria-label="Close">&times;</button>',
      '  <div class="sl-auth-brand">',
      '    <div class="sl-auth-brand-logo"><img class="sl-auth-official-logo" src="/images/brand/scenelink-full.png" alt="SceneLink" width="88" height="88"></div>',
      '    <h2 class="sl-auth-title" id="slAuthTitle" data-sl-title>Welcome back</h2>',
      '    <p class="sl-auth-sub" id="slAuthSubtitle" data-sl-sub>Sign in to continue to SceneLink</p>',
      '  </div>',

      '  <div class="sl-auth-tabs" data-sl-tabs role="tablist" aria-label="Account access">',
      '    <button type="button" class="sl-auth-tab active" id="slAuthLoginTab" role="tab" aria-selected="true" aria-controls="slLoginForm" data-tab="login">Sign in</button>',
      '    <button type="button" class="sl-auth-tab" id="slAuthSignupTab" role="tab" aria-selected="false" aria-controls="slSignupForm" tabindex="-1" data-tab="signup">Create account</button>',
      '  </div>',

      '  <div class="sl-auth-error" id="slAuthError" data-sl-error role="alert" aria-atomic="true"></div>',
      '  <div class="sl-auth-success" data-sl-success role="status" aria-live="polite"></div>',

      '  <div data-sl-oauth-slot>' + inAppBannerHTML() + oauthButtonsHTML() + '</div>',
      '  <button type="button" class="sl-auth-link" data-oauth-cancel hidden>Cancel sign-in and retry</button>',

      '  <form class="sl-auth-form active" data-form="login" id="slLoginForm" aria-labelledby="slAuthLoginTab" autocomplete="on" novalidate>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slLoginEmail">Email</label>',
      '      <input class="sl-auth-input" type="email" inputmode="email" id="slLoginEmail" autocapitalize="none" spellcheck="false" name="email" autocomplete="username" placeholder="you@example.com" required>',
      '    </div>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slLoginPassword">Password</label>',
      '      <div class="sl-auth-password">',
      '        <input class="sl-auth-input" type="password" id="slLoginPassword" name="password" autocomplete="current-password" placeholder="Your password" required>',
      '        <button type="button" class="sl-auth-password-toggle" data-password-toggle="slLoginPassword" aria-controls="slLoginPassword" aria-label="Show password" aria-pressed="false">Show</button>',
      '      </div>',
      '    </div>',
      '    <button type="submit" class="sl-auth-submit">Sign in</button>',
      '    <div class="sl-auth-foot">',
      '      <button type="button" class="sl-auth-link" data-action="forgot">Forgot password?</button>',
      '    </div>',
      '    <p class="sl-auth-switch" hidden>New to SceneLink? <button type="button" class="sl-auth-link" data-switch="signup">Create an account</button></p>',
      '  </form>',

      '  <form class="sl-auth-form" data-form="signup" id="slSignupForm" aria-labelledby="slAuthSignupTab" autocomplete="on" novalidate>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slSignupDisplayName">Display name</label>',
      '      <input class="sl-auth-input" type="text" id="slSignupDisplayName" name="display_name" autocomplete="name" placeholder="How your friends know you" required maxlength="80">',
      '    </div>',
      '    <div class="sl-auth-row">',
      '      <div class="sl-auth-field">',
      '        <label class="sl-auth-label" for="slSignupUsername">Username</label>',
      '        <input class="sl-auth-input" type="text" id="slSignupUsername" autocapitalize="none" spellcheck="false" name="username" autocomplete="username" placeholder="yourhandle" required maxlength="24" minlength="3" pattern="[a-zA-Z0-9_]+" aria-describedby="slSignupUsernameHint">',
      '      </div>',
      '    </div>',
      '    <p class="sl-auth-hint sl-auth-username-hint" id="slSignupUsernameHint">3–24 letters, numbers, or underscores. Friends can find you by this name.</p>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slSignupEmail">Email</label>',
      '      <input class="sl-auth-input" type="email" inputmode="email" id="slSignupEmail" autocapitalize="none" spellcheck="false" name="email" autocomplete="email" placeholder="you@example.com" required>',
      '    </div>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slSignupPassword">Password</label>',
      '      <div class="sl-auth-password">',
      '        <input class="sl-auth-input" type="password" id="slSignupPassword" name="password" autocomplete="new-password" placeholder="At least 8 characters" required minlength="8" aria-describedby="slSignupPasswordHint">',
      '        <button type="button" class="sl-auth-password-toggle" data-password-toggle="slSignupPassword" aria-controls="slSignupPassword" aria-label="Show password" aria-pressed="false">Show</button>',
      '      </div>',
      '      <div class="sl-auth-hint" id="slSignupPasswordHint">Use at least 8 characters. A longer, unique password is best.</div>',
      '    </div>',
      '    <button type="submit" class="sl-auth-submit">Create account</button>',
      '    <button type="button" class="sl-auth-link" data-resend-verification hidden>Resend verification email</button>',
      '    <p class="sl-auth-hint" data-resend-status role="status" aria-live="polite"></p>',
      '    <p class="sl-auth-terms">',
      '      By creating an account, you agree to our ',
      '      <a href="/terms.html" target="_blank" rel="noopener noreferrer">Terms</a> and ',
      '      <a href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.',
      '    </p>',
      '    <p class="sl-auth-switch" hidden>Already have an account? <button type="button" class="sl-auth-link" data-switch="login">Sign in</button></p>',
      '  </form>',

      '  <form class="sl-auth-form" data-form="forgot" id="slRecoveryForm" aria-labelledby="slAuthTitle" autocomplete="on" novalidate>',
      '    <div class="sl-auth-field">',
      '      <label class="sl-auth-label" for="slRecoveryEmail">Email</label>',
      '      <input class="sl-auth-input" type="email" inputmode="email" autocapitalize="none" spellcheck="false" id="slRecoveryEmail" name="email" autocomplete="email" placeholder="you@example.com" required>',
      '      <div class="sl-auth-hint">We\'ll send a password reset link if an account exists.</div>',
      '    </div>',
      '    <button type="submit" class="sl-auth-submit">Send reset link</button>',
      '    <div class="sl-auth-foot">',
      '      <button type="button" class="sl-auth-link" data-action="back-to-login">← Back to sign in</button>',
      '    </div>',
      '  </form>',
      '</div>'
    ].join('');

    document.body.appendChild(overlay);

    // events
    overlay.addEventListener('click', function(e){
      if (e.target === overlay && !inline) close();
    });
    overlay.querySelector('.sl-auth-close').addEventListener('click', close);

    // tabs
    overlay.querySelectorAll('.sl-auth-tab').forEach(function(t){
      t.addEventListener('click', function(){ switchTab(t.getAttribute('data-tab')); });
    });

    // forgot link
    overlay.querySelector('[data-action="forgot"]').addEventListener('click', function(){ switchTab('forgot'); });
    overlay.querySelector('[data-action="back-to-login"]').addEventListener('click', function(){ switchTab('login'); });

    // forms
    overlay.querySelector('[data-form="login"]').addEventListener('submit', onLogin);
    overlay.querySelector('[data-form="signup"]').addEventListener('submit', onSignup);
    overlay.querySelector('[data-form="forgot"]').addEventListener('submit', onForgot);

    overlay.querySelector('[data-oauth-cancel]').addEventListener('click', function(){ failOAuth(oauthEpoch, ''); });
    var copy = overlay.querySelector('[data-copy-link]');
    if (copy) copy.addEventListener('click', copyPageLink);
    overlay.querySelector('[data-resend-verification]').addEventListener('click', resendVerification);

    // OAuth buttons (delegated so re-renders still work)
    overlay.addEventListener('click', function(e){
      var btn = e.target.closest('[data-oauth]');
      if (!btn || btn.classList.contains('is-disabled')) {
        if (btn && btn.classList.contains('is-disabled')) {
          setMessage('error', 'Apple Sign In is coming soon. Please use Google or email.');
        }
        return;
      }
      var provider = btn.getAttribute('data-oauth');
      if (provider === 'google-retry') prepareGoogle(oauthEpoch);
      else if (provider === 'apple') startApple();
    });

    overlay.addEventListener('click', function(event){
      var toggle = event.target.closest('[data-password-toggle]');
      if (!toggle) return;
      var input = document.getElementById(toggle.getAttribute('data-password-toggle'));
      var reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      toggle.textContent = reveal ? 'Hide' : 'Show';
      toggle.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(reveal));
    });
    overlay.addEventListener('input', function(event){
      if (event.target.matches('input')) clearFieldError(event.target);
    });
    overlay.addEventListener('click', function(event){
      var sw = event.target.closest('[data-switch]');
      if (sw) { event.preventDefault(); switchTab(sw.getAttribute('data-switch'), true); }
    });
    // Inline validation when a field is left, without stealing focus.
    overlay.addEventListener('focusout', function(event){
      var input = event.target;
      if (!input.matches || !input.matches('input') || !input.value) return;
      var bad = '';
      if (input.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.value.trim())) bad = 'Enter a valid email address.';
      else if (input.id === 'slSignupPassword' && input.value.length < 8) bad = 'Use a password with at least 8 characters.';
      else if (input.id === 'slSignupUsername' && !/^[A-Za-z0-9_]{3,24}$/.test(input.value)) bad = 'Use 3–24 letters, numbers, or underscores for your username.';
      if (bad) { input.setAttribute('aria-invalid', 'true'); setMessage('error', bad); }
    });
    overlay.addEventListener('keydown', function(event){
      if (event.key === 'Escape') { if (inline) return; event.preventDefault(); event.stopPropagation(); close(); return; }
      var tab = event.target.closest('[role="tab"]');
      if (tab && ['ArrowLeft','ArrowRight','Home','End'].indexOf(event.key) !== -1) {
        event.preventDefault();
        var next = event.key === 'Home' ? 'login' : event.key === 'End' ? 'signup' : tab.dataset.tab === 'login' ? 'signup' : 'login';
        switchTab(next, true); return;
      }
      if (event.key !== 'Tab' || inline) return;
      var controls = focusable();
      var first = controls[0], last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); overlay.focus(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === overlay)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    });
    document.addEventListener('focusin', function(event){
      if (!inline && overlay.classList.contains('open') && !overlay.contains(event.target)) (focusable()[0] || overlay).focus();
    });

    MOUNTED = true;
  }

  function focusable(){
    return Array.from(overlay.querySelectorAll('button, input, a[href], iframe, [tabindex]')).filter(function(node){
      return !node.disabled && node.tabIndex >= 0 && !node.closest('[hidden], [inert]') &&
        (!node.closest('.sl-auth-form') || node.closest('.sl-auth-form').classList.contains('active'));
    });
  }
  function isolateBackground(){
    if (backgroundNodes.length) return;
    Array.from(document.body.children).forEach(function(node){
      if (node === overlay || /^(SCRIPT|STYLE|LINK)$/.test(node.tagName)) return;
      backgroundNodes.push({node:node, had:node.hasAttribute('inert'), value:node.inert});
      node.inert = true; node.setAttribute('inert', '');
    });
  }
  function restoreBackground(){
    backgroundNodes.forEach(function(item){
      item.node.inert = item.value || false;
      if (!item.had) item.node.removeAttribute('inert');
    });
    backgroundNodes = [];
  }
  function fieldError(input, message){
    input.setAttribute('aria-invalid', 'true');
    var described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    if (described.indexOf('slAuthError') === -1) described.push('slAuthError');
    input.setAttribute('aria-describedby', described.join(' '));
    setMessage('error', message); input.focus();
  }
  function clearFieldError(input){
    input.removeAttribute('aria-invalid');
    var described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(function(id){ return id && id !== 'slAuthError'; });
    if (described.length) input.setAttribute('aria-describedby', described.join(' '));
    else input.removeAttribute('aria-describedby');
  }
  function validEmail(input){
    input.value = input.value.trim();
    if (!input.value || !input.validity.valid || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.value)) {
      fieldError(input, 'Enter a valid email address.'); return false;
    }
    return true;
  }

  function setMessage(type, text){
    if (!overlay) return;
    var err = overlay.querySelector('[data-sl-error]');
    var suc = overlay.querySelector('[data-sl-success]');
    err.classList.remove('show'); suc.classList.remove('show');
    err.textContent = ''; suc.textContent = '';
    if (!type) overlay.querySelectorAll('input').forEach(clearFieldError);
    if (type === 'error'   && text){ err.textContent = text; err.classList.add('show'); }
    if (type === 'success' && text){ suc.textContent = text; suc.classList.add('show'); }
  }

  function switchTab(tab, focusTab){
    if (!overlay) return;
    var previous = overlay.querySelector('.sl-auth-form.active [name="email"]');
    var previousEmail = previous && previous.value;
    resetRecovery();
    resetOAuth();
    hideVerificationResend();
    setMessage();
    overlay.querySelectorAll('[aria-invalid]').forEach(function(input){ input.removeAttribute('aria-invalid'); });
    var titles = {
      login:  { t: 'Welcome back',       s: 'Sign in to continue to SceneLink' },
      signup: { t: 'Create your account', s: 'Join SceneLink and start planning nights out' },
      forgot: { t: 'Reset password',     s: 'We\'ll email you a reset link' }
    };
    if (!titles[tab]) tab = 'login';
    var conf = titles[tab];
    overlay.querySelector('[data-sl-title]').textContent = conf.t;
    overlay.querySelector('[data-sl-sub]').textContent   = conf.s;

    // tabs visibility: hide tab strip for forgot
    var tabStrip = overlay.querySelector('[data-sl-tabs]');
    tabStrip.hidden = tab === 'forgot';
    tabStrip.style.display = (tab === 'forgot') ? 'none' : 'flex';

    overlay.querySelectorAll('.sl-auth-tab').forEach(function(el){
      var selected = el.getAttribute('data-tab') === tab;
      el.classList.toggle('active', selected); el.setAttribute('aria-selected', String(selected)); el.tabIndex = selected ? 0 : -1;
    });
    overlay.querySelectorAll('.sl-auth-form').forEach(function(f){
      var active = f.getAttribute('data-form') === tab;
      f.classList.toggle('active', active); f.hidden = !active; f.removeAttribute('aria-busy');
      var email = f.elements.namedItem('email');
      if (active && email && !email.value && previousEmail) email.value = previousEmail;
    });

    overlay.querySelector('[data-sl-oauth-slot]').hidden = tab === 'forgot';
    if (tab !== 'forgot' && overlay.classList.contains('open')) prepareOAuth();

    focusAuthControl(focusTab);
  }

  function focusAuthControl(focusTab){
    if (!overlay || !overlay.classList.contains('open')) return;
    var first = focusTab ? overlay.querySelector('[role="tab"][aria-selected="true"]') : overlay.querySelector('.sl-auth-form.active input');
    (first || overlay).focus();
  }

  // SDK loads are shared; modal lifetimes and sign-in attempts are not.
  var emailSequence = 0, oauthEpoch = 0, oauthAttempt = null, appleReady = false, sdkLoads = {};
  function sessionToken(){ return window.SLAuth && window.SLAuth.token ? window.SLAuth.token() : ''; }
  function isCurrent(epoch){ return epoch === oauthEpoch && overlay && overlay.classList.contains('open'); }
  function restoreOAuth(){
    var slot = overlay.querySelector('[data-sl-oauth-slot]');
    slot.inert = false; slot.removeAttribute('inert'); slot.removeAttribute('aria-busy');
    slot.style.pointerEvents = '';
    slot.querySelectorAll('button').forEach(function(btn){ btn.disabled = false; });
  }
  function resetOAuth(){
    oauthEpoch++; emailSequence++;
    if (oauthAttempt) clearTimeout(oauthAttempt.timer);
    oauthAttempt = null; appleReady = false;
    if (overlay) {
      restoreOAuth(); overlay.querySelector('[data-oauth-cancel]').hidden = true;
      ['login', 'signup'].forEach(function(name){
        var button = overlay.querySelector('[data-form="' + name + '"] .sl-auth-submit');
        button.disabled = false; button.textContent = name === 'login' ? 'Sign in' : 'Create account';
      });
    }
  }
  function loadSDK(name, url, ready){
    if (ready()) return Promise.resolve();
    if (sdkLoads[name]) return sdkLoads[name];
    var pending = new Promise(function(resolve, reject){
      var script = document.createElement('script'), done = false, poll, timer;
      function finish(error){
        if (done) return;
        done = true; clearTimeout(timer); clearInterval(poll);
        script.onload = script.onerror = null;
        if (error) { script.remove(); reject(error); } else resolve();
      }
      timer = setTimeout(function(){ finish(new Error(name + ' sign-in could not load. Check your connection and retry.')); }, 10000);
      script.src = url; script.async = true;
      script.onload = function(){ if (ready()) finish(); else poll = setInterval(function(){ if (ready()) finish(); }, 50); };
      script.onerror = function(){ finish(new Error('Could not reach ' + name + '. Check your connection and retry.')); };
      document.head.appendChild(script);
    });
    sdkLoads[name] = pending;
    pending.catch(function(){ if (sdkLoads[name] === pending) delete sdkLoads[name]; });
    return pending;
  }
  function googleSDK(){ return window.google && window.google.accounts && window.google.accounts.id; }
  function appleSDK(){ return window.AppleID && window.AppleID.auth && typeof window.AppleID.auth.signIn === 'function'; }
  function prepareOAuth(){ prepareGoogle(oauthEpoch); prepareApple(oauthEpoch); }
  function prepareGoogle(epoch){
    var config = window.SL_CONFIG || {}, retry = overlay.querySelector('[data-oauth="google-retry"]'), host = overlay.querySelector('[data-google-host]');
    if (!config.GOOGLE_CLIENT_ID || !retry || retry.disabled && retry.textContent === 'Loading Google…') return;
    retry.hidden = false; retry.disabled = true; retry.textContent = 'Loading Google…'; host.innerHTML = '';
    loadSDK('Google', 'https://accounts.google.com/gsi/client', googleSDK).then(function(){
      if (!isCurrent(epoch)) return;
      // Reject old popups even when GIS delivers them to its latest callback.
      var bytes = new Uint32Array(4); window.crypto.getRandomValues(bytes);
      var nonce = Array.from(bytes).map(function(n){ return n.toString(16); }).join('-'), startingToken = sessionToken();
      googleSDK().initialize({client_id: config.GOOGLE_CLIENT_ID, ux_mode: 'popup', auto_select: false, nonce: nonce,
        callback: function(response){
          if (!isCurrent(epoch) || sessionToken() !== startingToken || oauthAttempt && oauthAttempt.provider !== 'google') return;
          if (oauthAttempt && oauthAttempt.exchanging) return;
          if (!response || !response.credential) { failOAuth(epoch, 'Google did not return a credential. Please retry.'); return; }
          try {
            var b64 = response.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            var pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
            var bin = atob(pad);
            var bytesArr = new Uint8Array(bin.length);
            for (var bi = 0; bi < bin.length; bi++) bytesArr[bi] = bin.charCodeAt(bi);
            var decodedText = typeof TextDecoder !== 'undefined' ? new TextDecoder().decode(bytesArr) : bin;
            var payload = JSON.parse(decodedText);
            if (payload.nonce !== nonce) { failOAuth(epoch, 'Sign-in session expired — please tap Continue with Google again'); return; }
          } catch (error) { failOAuth(epoch, 'Google returned an invalid credential. Please retry.'); return; }
          var attempt = oauthAttempt || beginOAuth('google', epoch);
          if (!attempt) return;
          attempt.exchanging = true;
          exchange(attempt, function(options){ return window.SLAuth.loginWithGoogle(response.credential, options); });
        }
      });
      googleSDK().renderButton(host, {theme: 'filled_black', size: 'large', type: 'standard', shape: 'pill', text: 'continue_with', logo_alignment: 'center',
        width: Math.max(240, Math.min(400, Math.floor((host.parentNode && host.parentNode.clientWidth) || 320))),
        click_listener: function(){ if (isCurrent(epoch) && !oauthAttempt) beginOAuth('google', epoch); }
      });
      retry.hidden = true; retry.disabled = false; retry.textContent = 'Retry Google sign-in';
    }).catch(function(error){
      if (!isCurrent(epoch)) return;
      retry.hidden = false; retry.disabled = false; retry.textContent = 'Retry Google sign-in';
      setMessage('error', error.message || 'Google sign-in could not load. Please retry.');
    });
  }
  function prepareApple(epoch){
    var config = window.SL_CONFIG || {}, btn = overlay.querySelector('[data-oauth="apple"]');
    if (!btn || !config.APPLE_ENABLED || !config.APPLE_CLIENT_ID) return;
    btn.disabled = true; btn.querySelector('span:last-child').textContent = 'Loading Apple…';
    loadSDK('Apple', 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js', appleSDK).then(function(){
      if (!isCurrent(epoch)) return;
      window.AppleID.auth.init({clientId: config.APPLE_CLIENT_ID, scope: 'name email', redirectURI: config.APPLE_REDIRECT_URI || window.location.origin + '/', usePopup: true});
      appleReady = true; btn.disabled = false; btn.querySelector('span:last-child').textContent = 'Continue with Apple';
    }).catch(function(error){
      if (!isCurrent(epoch)) return;
      appleReady = false; btn.disabled = false; btn.querySelector('span:last-child').textContent = 'Retry loading Apple';
      setMessage('error', error.message || 'Apple sign-in could not load. Please retry.');
    });
  }
  function beginOAuth(provider, epoch){
    if (!isCurrent(epoch) || oauthAttempt) return null;
    setMessage();
    emailSequence++;
    var attempt = {provider: provider, epoch: epoch, exchanging: false, startingToken: sessionToken()};
    oauthAttempt = attempt; overlay.querySelector('[data-oauth-cancel]').hidden = false;
    var slot = overlay.querySelector('[data-sl-oauth-slot]');
    slot.inert = true; slot.setAttribute('inert', ''); slot.setAttribute('aria-busy', 'true'); slot.style.pointerEvents = 'none';
    slot.querySelectorAll('button').forEach(function(btn){ btn.disabled = true; });
    attempt.timer = setTimeout(function(){ if (currentAttempt(attempt)) failOAuth(epoch, provider + ' sign-in took too long. Please retry or use email.'); }, 60000);
    return attempt;
  }
  function currentAttempt(attempt){ return oauthAttempt === attempt && isCurrent(attempt.epoch); }
  function failOAuth(epoch, message){
    if (!isCurrent(epoch)) return;
    resetOAuth(); prepareOAuth(); setMessage(message ? 'error' : null, message);
  }
  function exchange(attempt, request){
    Promise.resolve().then(function(){
      if (!currentAttempt(attempt) || sessionToken() !== attempt.startingToken) return null;
      return request({isCurrent: function(){ return currentAttempt(attempt) && sessionToken() === attempt.startingToken; }});
    }).then(function(user){
      if (!currentAttempt(attempt) || !user) return;
      clearTimeout(attempt.timer);
      setMessage('success', 'Welcome, ' + (user.display_name || user.username) + '!');
      attempt.timer = setTimeout(function(){ if (currentAttempt(attempt)) close(); }, 500);
    }).catch(function(error){ if (currentAttempt(attempt)) failOAuth(attempt.epoch, error.message || 'Sign-in failed. Please retry.'); });
  }
  function startApple(){
    var config = window.SL_CONFIG || {};
    if (!config.APPLE_ENABLED || !config.APPLE_CLIENT_ID || oauthAttempt) return;
    if (!appleReady) { prepareApple(oauthEpoch); return; }
    var attempt = beginOAuth('apple', oauthEpoch);
    if (!attempt) return;
    var result;
    // Preserve user activation: signIn is synchronous within this ready-button click.
    try { result = window.AppleID.auth.signIn(); } catch (error) { result = Promise.reject(error); }
    Promise.resolve(result).then(function(data){
      if (!currentAttempt(attempt) || sessionToken() !== attempt.startingToken) return;
      if (!data || !data.authorization || !data.authorization.id_token) throw new Error('Apple did not return an ID token.');
      attempt.exchanging = true;
      exchange(attempt, function(options){ return window.SLAuth.loginWithApple({id_token: data.authorization.id_token, user: data.user || undefined}, options); });
    }).catch(function(error){
      if (!currentAttempt(attempt)) return;
      var message = error && (error.message || error.error) || 'Apple sign-in failed.';
      if (/popup_closed|user_cancel|user_trigger|cancel/i.test(message)) message = '';
      else if (/invalid_client/i.test(message)) message = 'Apple sign-in is unavailable because its provider configuration needs updating. Please use Google or email.';
      failOAuth(attempt.epoch, message);
    });
  }

  // After an email signup the account exists and the person is signed in.
  // Replace the filled-in form with a clear "you're in" moment and next steps
  // (top apps never leave a finished form on screen).
  function safeNext(){
    try {
      var next = new URLSearchParams(window.location.search).get('next') || '';
      if (/^\/(?!\/)[^\s\\\x00-\x1f]*$/.test(next) && !/^\/(login|signup|reset-password|verify-email)(\.html)?([?#]|$)/i.test(next)) return next;
    } catch (e) {}
    return '';
  }
  function showWelcome(user, email){
    if (!overlay) return;
    var name = (user && (user.display_name || user.username)) || '';
    var first = String(name).trim().split(/\s+/)[0] || '';
    var title = overlay.querySelector('[data-sl-title]');
    var sub = overlay.querySelector('[data-sl-sub]');
    if (title) title.textContent = first ? 'You’re in, ' + first + '!' : 'You’re in!';
    if (sub) sub.textContent = 'Your SceneLink account is ready.';
    var box = overlay.querySelector('[data-sl-welcome]');
    if (!box) {
      box = document.createElement('div');
      box.className = 'sl-auth-welcome';
      box.setAttribute('data-sl-welcome', '');
      var form = overlay.querySelector('#slSignupForm');
      var anchor = form && form.querySelector('[data-resend-verification]');
      if (anchor) form.insertBefore(box, anchor); else if (form) form.appendChild(box);
    }
    var onAuthPage = /^\/(login|signup)(\.html)?$/.test(window.location.pathname);
    var explore = safeNext() || (onAuthPage ? '/explore' : '');
    box.innerHTML = '<p class="sl-auth-welcome-copy">We sent a confirmation link to <strong data-sl-welcome-email></strong>. Confirm it to post, comment and message friends. You can start exploring right now.</p>' +
      '<div class="sl-auth-welcome-actions">' +
      (explore ? '<a class="sl-auth-submit sl-auth-welcome-primary" href="' + explore.replace(/"/g, '&quot;') + '">Start exploring</a>' : '<button type="button" class="sl-auth-submit sl-auth-welcome-primary" data-welcome-close>Start exploring</button>') +
      '<a class="sl-auth-welcome-secondary" href="/profile">Set up your profile</a>' +
      '</div>';
    var strong = box.querySelector('[data-sl-welcome-email]');
    if (strong) strong.textContent = email || 'your email';
    var closeBtn = box.querySelector('[data-welcome-close]');
    if (closeBtn) closeBtn.addEventListener('click', close);
    overlay.classList.add('sl-auth-welcome-mode');
  }
  function hideWelcome(){
    if (!overlay) return;
    overlay.classList.remove('sl-auth-welcome-mode');
    var box = overlay.querySelector('[data-sl-welcome]');
    if (box) box.parentNode.removeChild(box);
  }

  function hideVerificationResend(){
    if (!overlay) return;
    var button = overlay.querySelector('[data-resend-verification]');
    var note = overlay.querySelector('[data-resend-status]');
    if (button) { button.hidden = true; button.disabled = false; }
    if (note) note.textContent = '';
  }
  function showVerificationResend(user){
    var button = overlay.querySelector('[data-resend-verification]');
    var note = overlay.querySelector('[data-resend-status]');
    if (!button) return;
    button.hidden = false;
    button.disabled = false;
    if (note) note.textContent = user && (user.verification_delivery === 'failed' || user.verification_delivery === 'unavailable')
      ? 'The confirmation email could not be sent yet. Resend it when you are ready.'
      : 'Open the message from SceneLink and confirm your email. You can resend it if it does not arrive.';
  }
  function resendVerification(){
    var button = overlay.querySelector('[data-resend-verification]');
    var note = overlay.querySelector('[data-resend-status]');
    if (!button || button.disabled) return;
    var token = window.SLAuth && window.SLAuth.token ? window.SLAuth.token() : '';
    if (!token) { if (note) note.textContent = 'Sign in again to resend the confirmation email.'; return; }
    button.disabled = true;
    if (note) note.textContent = 'Requesting a verification email…';
    var base = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || '/api';
    fetch(base + '/auth/verification/request', {
      method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'same-origin',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: '{}'
    }).then(function(response){
      if (!note) return;
      if (response.status === 202) note.textContent = 'Check your inbox to confirm your email. If it is not there, look in spam.';
      else if (response.status === 429) note.textContent = 'Please wait before requesting another verification email.';
      else if (response.status === 503) note.textContent = 'Verification email is temporarily unavailable. Please try again later.';
      else note.textContent = 'The verification email could not be requested. Please try again later.';
    }).catch(function(){
      if (note) note.textContent = 'Unable to reach SceneLink. Your request was not confirmed. Please try again.';
    }).finally(function(){ button.disabled = false; });
  }
  function copyPageLink(){
    var url = location.origin + location.pathname + location.search;
    var status = overlay.querySelector('[data-copy-status]');
    var fallback = overlay.querySelector('[data-copy-fallback]');
    function showFallback(){
      if (fallback) { fallback.hidden = false; fallback.value = url; fallback.focus(); fallback.select(); }
      if (status) status.textContent = 'Select the link and paste it into Safari.';
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function(){
        if (status) status.textContent = 'Link copied. Paste it into Safari.';
      }).catch(showFallback);
    } else showFallback();
  }

  function onLogin(e){
    e.preventDefault();
    var f = e.currentTarget;
    if (f.querySelector('.sl-auth-submit').disabled) return;
    setMessage();
    var emailInput = f.elements.namedItem('email'), passwordInput = f.elements.namedItem('password');
    var email = emailInput.value.trim(), pw = passwordInput.value;
    if (!validEmail(emailInput)) return;
    if (!pw) { fieldError(passwordInput, 'Enter your password.'); return; }
    resetOAuth();
    var emailEpoch = oauthEpoch, sequence = emailSequence;
    function emailCurrent(){ return isCurrent(emailEpoch) && sequence === emailSequence; }
    var btn = f.querySelector('.sl-auth-submit');
    btn.disabled = true; btn.textContent = 'Signing in…'; f.setAttribute('aria-busy', 'true');
    var request;
    try { request = window.SLAuth.login(email, pw, {isCurrent: emailCurrent}); }
    catch (error) { request = Promise.reject(error); }
    Promise.resolve(request).then(function(user){
      if (!emailCurrent()) return;
      setMessage('success', 'Welcome back, ' + (user.display_name || user.username) + '!');
      setTimeout(function(){
        if (!emailCurrent()) return;
        close();
        // if we're on a page that should refresh after login, do so
        try {
          var url = new URL(window.location.href);
          if (url.searchParams.get('after_login')){
            url.searchParams.delete('after_login');
            window.location.href = url.toString();
          } else {
            // soft re-render via event (pages listen to sl-auth-changed)
          }
        } catch(e){}
      }, 400);
    }).catch(function(err){
      if (!emailCurrent() || err.code === 'AUTH_SUPERSEDED') return;
      setMessage('error', err.message || 'Sign in failed. Check your email and password.');
    }).finally(function(){
      if (!emailCurrent()) return;
      prepareOAuth();
      btn.disabled = false; btn.textContent = 'Sign in'; f.removeAttribute('aria-busy');
    });
  }

  function onSignup(e){
    e.preventDefault();
    var f = e.currentTarget;
    if (f.querySelector('.sl-auth-submit').disabled) return;
    setMessage();
    var payload = {
      display_name: f.elements.namedItem('display_name').value.trim(),
      username:     f.elements.namedItem('username').value.trim().toLowerCase(),
      email:        f.elements.namedItem('email').value.trim(),
      password:     f.elements.namedItem('password').value
    };
    if (!payload.display_name) { fieldError(f.elements.namedItem('display_name'), 'Enter the name you want friends to see.'); return; }
    if (!/^[a-z0-9_]{3,24}$/.test(payload.username)){
      fieldError(f.elements.namedItem('username'), 'Use 3–24 letters, numbers, or underscores for your username.'); return;
    }
    if (!validEmail(f.elements.namedItem('email'))) return;
    if (payload.password.length < 8) { fieldError(f.elements.namedItem('password'), 'Use a password with at least 8 characters.'); return; }
    if (new Blob([payload.password]).size > 72 || payload.password.indexOf('\u0000') !== -1) {
      fieldError(f.elements.namedItem('password'), 'This password is too long or contains an unsupported character. Use a shorter password.'); return;
    }
    resetOAuth();
    var emailEpoch = oauthEpoch, sequence = emailSequence;
    function emailCurrent(){ return isCurrent(emailEpoch) && sequence === emailSequence; }
    var btn = f.querySelector('.sl-auth-submit');
    btn.disabled = true; btn.textContent = 'Creating account…'; f.setAttribute('aria-busy', 'true');
    var request;
    try { request = window.SLAuth.signup(payload, {isCurrent: emailCurrent}); }
    catch (error) { request = Promise.reject(error); }
    Promise.resolve(request).then(function(user){
      if (!emailCurrent()) return;
      if (user && user.email_verified === false) {
        setMessage('success', 'Check your inbox to confirm your email.');
        showVerificationResend(user);
        showWelcome(user, payload.email);
        return;
      }
      setMessage('success', 'Welcome to SceneLink, ' + (user.display_name || user.username) + '!');
      setTimeout(function(){ if (emailCurrent()) close(); }, 500);
    }).catch(function(err){
      if (!emailCurrent() || err.code === 'AUTH_SUPERSEDED') return;
      var msg = err.message || 'Sign up failed.';
      var code = err && err.body && err.body.code;
      if (code !== 'EMAIL_TAKEN' && code !== 'USERNAME_TAKEN' && /already|exists|unique|conflict/i.test(msg)) {
        msg = 'That email or username is already taken.';
      }
      setMessage('error', msg);
    }).finally(function(){
      if (!emailCurrent()) return;
      prepareOAuth();
      btn.disabled = false; btn.textContent = 'Create account'; f.removeAttribute('aria-busy');
    });
  }

  function onForgot(e){
    e.preventDefault();
    var f = e.currentTarget;
    var btn = f.querySelector('.sl-auth-submit');
    if (btn.disabled) return;
    setMessage();
    var input = f.elements.namedItem('email');
    var email = input.value.trim();
    if (!validEmail(input)) return;
    var epoch = recoveryEpoch;
    function current(){ return epoch === recoveryEpoch && overlay.classList.contains('open'); }
    btn.disabled = true; btn.textContent = 'Sending…'; f.setAttribute('aria-busy', 'true');
    Promise.resolve().then(function(){ return window.SLAuth.forgotPassword(email); }).then(function(result){
      if (!result || result.ok !== true) throw new Error('Reset request not confirmed');
      if (current()) setMessage('success', 'If an account exists for that email, a password reset link has been requested. Check your inbox and spam folder.');
    }).catch(function(err){
      if (!current()) return;
      setMessage('error', err && err.status === 429
        ? 'Too many reset requests. Please wait a few minutes, then try again.'
        : 'We could not confirm your reset request. Check your connection and try again.');
    }).finally(function(){
      if (current()) { btn.disabled = false; btn.textContent = 'Send reset link'; f.removeAttribute('aria-busy'); }
    });
  }

  // Inline mode (the /signup and /login pages): the same forms and flows, rendered inside the page
  // instead of a modal. No background isolation, scroll lock, focus trap or close button.
  var inline = false;
  function mountInline(slot, tab){
    build();
    inline = true;
    overlay.classList.add('is-inline', 'open');
    // The modal has tabs; the full-page form also gets plain-language switch links.
    overlay.querySelectorAll('.sl-auth-switch').forEach(function(el){ el.hidden = false; });
    overlay.removeAttribute('aria-modal');
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Account access');
    overlay.removeAttribute('tabindex');
    slot.innerHTML = '';
    slot.appendChild(overlay);
    setMessage();
    hideWelcome();
    switchTab(tab || 'login');
    restoreOAuth();
  }
  function open(tab, returnFocus){
    if (inline) { setMessage(); switchTab(tab || 'login'); focusAuthControl(false); return; }
    window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
    build();
    if (!overlay.classList.contains('open')) {
      previousFocus = returnFocus || document.activeElement;
      previousOverflow = document.body.style.overflow;
    }
    setMessage();
    hideWelcome();
    switchTab(tab || 'login');
    overlay.classList.add('open');
    isolateBackground();
    overlay.focus();
    restoreOAuth();
    if ((tab || 'login') !== 'forgot') prepareOAuth();
    document.body.style.overflow = 'hidden';
    // The overlay is now visible. Focus before returning, so a delayed callback
    // cannot steal the person's next click or send typing into the wrong field.
    focusAuthControl(false);
  }

  function close(){
    if (!overlay || !overlay.classList.contains('open')) return;
    if (inline) { resetOAuth(); setMessage(); return; }
    resetRecovery();
    resetOAuth();
    hideVerificationResend();
    hideWelcome();
    overlay.classList.remove('open');
    restoreBackground();
    overlay.querySelectorAll('[name="password"]').forEach(function(input){ input.value = ''; input.type = 'password'; });
    overlay.querySelectorAll('[data-password-toggle]').forEach(function(button){ button.textContent = 'Show'; button.setAttribute('aria-label', 'Show password'); button.setAttribute('aria-pressed', 'false'); });
    document.body.style.overflow = previousOverflow || '';
    if (previousFocus && previousFocus.isConnected && !previousFocus.disabled) previousFocus.focus();
    setMessage();
  }

  // --- Lightweight global click router for [data-sl-auth-action] ---
  document.addEventListener('click', function(e){
    var t = e.target.closest('[data-sl-auth-action]');
    if (!t) return;
    var act = t.getAttribute('data-sl-auth-action');
    if (act === 'login' || act === 'signin')   { e.preventDefault(); open('login'); }
    else if (act === 'signup' || act === 'register'){ e.preventDefault(); open('signup'); }
    else if (act === 'logout'){ e.preventDefault(); window.SLAuth.logout(); }
  });

  // Also handle legacy `.sl-auth-trigger` elements for back-compat
  document.addEventListener('click', function(e){
    var t = e.target.closest('.sl-auth-trigger, [data-auth-open], [data-login-trigger]');
    if (t && !t.hasAttribute('data-sl-auth-action')) {
      e.preventDefault();
      open('login');
    }
  });

  window.SLAuthUI = { __ui: true, open: open, close: close, mountInline: mountInline, isInline: function(){ return inline; } };
  console.log('[SLAuthUI] ready');
})();
