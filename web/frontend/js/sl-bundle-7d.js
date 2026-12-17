[... earlier output omitted: 6586 lines, 311382 characters dropped from the start ...]
    // Reload when controller changes (after skipWaiting)
    var refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing) return;
      refreshing = true;
      location.reload();
    });
  });

  // ── Install prompt (Add to Home Screen) ─────────────────────────────
  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    // Expose programmatic install
    window.SLInstallPrompt = {
      available: true,
      show: function () {
        if (!deferredPrompt) return Promise.resolve('unavailable');
        deferredPrompt.prompt();
        return deferredPrompt.userChoice.then(function (r) {
          deferredPrompt = null;
          window.SLInstallPrompt.available = false;
          return r.outcome;
        });
      }
    };
  });
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    if (window.SLInstallPrompt) window.SLInstallPrompt.available = false;
    console.log('[pwa] installed');
  });
})();

/* === js/sl-report-modal.js === */
/**
 * SL Report Modal — UGC moderation required by App Store Guideline 1.2
 *
 * Usage (from any button):
 *   <button data-action="report" data-target-type="post" data-target-id="{uuid}">Report</button>
 *
 * Or programmatically:
 *   window.SLReportModal.open('post', '<uuid>', { label: 'this post' });
 *
 * Reasons map 1:1 to backend CHECK constraint.
 */
(function () {
  if (window.__SL_REPORT_MODAL__) return;
  window.__SL_REPORT_MODAL__ = true;

  var REASONS = [
    { k: 'spam',           l: 'Spam or scam' },
    { k: 'harassment',     l: 'Harassment or bullying' },
    { k: 'hate_speech',    l: 'Hate speech' },
    { k: 'violence',       l: 'Violence or threats' },
    { k: 'sexual_content', l: 'Sexual or explicit content' },
    { k: 'misinformation', l: 'Misinformation' },
    { k: 'illegal',        l: 'Illegal activity' },
    { k: 'impersonation',  l: 'Impersonation' },
    { k: 'self_harm',      l: 'Self-harm or suicide' },
    { k: 'other',          l: 'Something else' }
  ];

  function esc(s) { return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function injectStyle() {
    if (document.getElementById('sl-report-modal-style')) return;
    var s = document.createElement('style');
    s.id = 'sl-report-modal-style';
    s.textContent = [
      '.sl-rep-ov{position:fixed;inset:0;background:rgba(0,0,0,0.82);z-index:99999;',
      ' display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(6px);}',
      '.sl-rep-m{background:#111;border:1px solid rgba(255,255,255,0.1);border-radius:16px;',
      ' width:100%;max-width:440px;max-height:90vh;overflow-y:auto;padding:26px;color:#fff;',
      ' font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}',
      '.sl-rep-m h3{margin:0 0 6px 0;font-size:18px;color:#fff;}',
      '.sl-rep-m p.sl-rep-sub{color:rgba(255,255,255,0.6);font-size:13px;margin:0 0 18px 0;}',
      '.sl-rep-m .sl-rep-row{display:flex;align-items:center;gap:10px;padding:12px 14px;',
      ' border:1px solid rgba(255,255,255,0.1);border-radius:10px;margin-bottom:8px;cursor:pointer;',
      ' transition:all 0.15s;}',
      '.sl-rep-m .sl-rep-row:hover{border-color:#D4AF37;background:rgba(212,175,55,0.06);}',
      '.sl-rep-m .sl-rep-row.sel{border-color:#D4AF37;background:rgba(212,175,55,0.1);}',
      '.sl-rep-m .sl-rep-row input{margin:0;}',
      '.sl-rep-m .sl-rep-row label{flex:1;cursor:pointer;font-size:14px;color:#fff;}',
      '.sl-rep-m textarea{width:100%;background:#0a0a0a;border:1px solid rgba(255,255,255,0.15);',
      ' color:#fff;border-radius:8px;padding:10px;font:inherit;font-size:13px;min-height:70px;',
      ' resize:vertical;margin:14px 0 6px 0;box-sizing:border-box;}',
      '.sl-rep-m textarea:focus{outline:none;border-color:#D4AF37;}',
      '.sl-rep-m .sl-rep-actions{display:flex;gap:10px;margin-top:18px;}',
      '.sl-rep-m .sl-rep-btn{flex:1;padding:12px;border-radius:10px;font-weight:600;',
      ' font-size:14px;cursor:pointer;border:none;transition:all 0.15s;}',
      '.sl-rep-m .sl-rep-btn.ghost{background:transparent;color:rgba(255,255,255,0.6);',
      ' border:1px solid rgba(255,255,255,0.15);}',
      '.sl-rep-m .sl-rep-btn.ghost:hover{color:#fff;border-color:rgba(255,255,255,0.3);}',
      '.sl-rep-m .sl-rep-btn.primary{background:#e53935;color:#fff;}',
      '.sl-rep-m .sl-rep-btn.primary:hover{background:#c62828;}',
      '.sl-rep-m .sl-rep-btn.primary:disabled{opacity:0.4;cursor:not-allowed;}',
      '.sl-rep-err{color:#e57373;font-size:13px;margin-top:8px;}',
      '.sl-rep-ok{color:#81c784;font-size:13px;margin-top:8px;}'
    ].join('\n');
    document.head.appendChild(s);
  }

  function toast(msg, kind) {
    if (window.SLToast) return window.SLToast(msg, 2800, kind || 'success');
    // fallback
    try { console.log('[report]', kind || '', msg); } catch(_){}
  }

  function open(targetType, targetId, opts) {
    opts = opts || {};
    if (!targetType || !targetId) return;

    // Require login
    var tok = null;
    try { tok = localStorage.getItem('sl_jwt_token'); } catch(_) {}
    if (!tok) {
      if (window.SLAuthOpen) window.SLAuthOpen();
      else toast('Sign in to report content', 'error');
      return;
    }

    injectStyle();

    // Remove any existing modal
    var prev = document.getElementById('slReportOverlay');
    if (prev) prev.remove();

    var subject = opts.label || (targetType + ' content');

    var ov = document.createElement('div');
    ov.className = 'sl-rep-ov';
    ov.id = 'slReportOverlay';
    ov.innerHTML =
      '<div class="sl-rep-m" role="dialog" aria-modal="true" aria-labelledby="slRepTitle">' +
        '<h3 id="slRepTitle">Report ' + esc(subject) + '</h3>' +
        '<p class="sl-rep-sub">Help us keep SceneLink safe. Your report is anonymous to the person being reported.</p>' +
        '<div id="slRepReasons">' +
          REASONS.map(function (r) {
            return '<div class="sl-rep-row" data-k="' + r.k + '">' +
              '<input type="radio" name="slRepReason" id="slr_' + r.k + '" value="' + r.k + '">' +
              '<label for="slr_' + r.k + '">' + esc(r.l) + '</label>' +
            '</div>';
          }).join('') +
        '</div>' +
        '<textarea id="slRepDetails" placeholder="Optional — add more context (max 1000 chars)" maxlength="1000"></textarea>' +
        '<div id="slRepErr" class="sl-rep-err" style="display:none;"></div>' +
        '<div class="sl-rep-actions">' +
          '<button class="sl-rep-btn ghost" id="slRepCancel">Cancel</button>' +
          '<button class="sl-rep-btn primary" id="slRepSubmit" disabled>Submit report</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';

    function close() {
      try { ov.remove(); } catch(_) {}
      document.body.style.overflow = '';
    }

    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.getElementById('slRepCancel').addEventListener('click', close);

    var chosen = null;
    ov.querySelectorAll('.sl-rep-row').forEach(function (row) {
      row.addEventListener('click', function () {
        chosen = row.dataset.k;
        ov.querySelectorAll('.sl-rep-row').forEach(function (r) { r.classList.remove('sel'); });
        row.classList.add('sel');
        var radio = row.querySelector('input[type=radio]');
        if (radio) radio.checked = true;
        document.getElementById('slRepSubmit').disabled = false;
      });
    });

    document.getElementById('slRepSubmit').addEventListener('click', function () {
      if (!chosen) return;
      var err = document.getElementById('slRepErr');
      err.style.display = 'none';
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Submitting…';
      var details = (document.getElementById('slRepDetails').value || '').trim().slice(0, 1000);

      window.SLApi.reportContent(targetType, targetId, chosen, details).then(function (r) {
        close();
        if (r && r.already_reported) {
          toast('Already reported — thanks for letting us know.', 'success');
        } else {
          toast('Report submitted. Our team will review it shortly.', 'success');
        }
      }).catch(function (e) {
        err.textContent = (e && e.message) || 'Could not submit report';
        err.style.display = 'block';
        btn.disabled = false;
        btn.textContent = 'Submit report';
      });
    });
  }

  // Delegated click for any [data-action="report"]
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-action="report"]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    open(btn.dataset.targetType, btn.dataset.targetId, { label: btn.dataset.targetLabel });
  });

  window.SLReportModal = { open: open };
})();

/* === js/sl-account-settings.js === */
/**
 * SL Account Settings — mounts account controls in the owner's Privacy & settings
 * panel, with a main-content fallback for legacy profile pages.
 *
 * Confirmation uses password re-entry or a recent verified provider sign-in,
 * as required by the server for the current account.
 */
(function () {
  if (window.__SL_ACCOUNT_SETTINGS__) return;
  window.__SL_ACCOUNT_SETTINGS__ = true;

  // Only run on profile page (and only for signed-in users)
  function isProfilePage() {
    var p = (location.pathname || '').toLowerCase();
    return p.endsWith('/profile.html') || p === '/profile' || p.endsWith('/profile/');
  }

  function esc(s) { return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function injectStyle() {
    if (document.getElementById('sl-account-settings-style')) return;
    var s = document.createElement('style');
    s.id = 'sl-account-settings-style';
    s.textContent = [
      '.sl-acct-settings{margin:32px auto 48px;max-width:960px;padding:0 20px;}',
      '#slspPanelSettings>.sl-acct-settings{margin:16px 0 0;max-width:none;padding:0;}',
      '.sl-acct-card{background:var(--sl-ui-surface,#191e23);border:1px solid var(--sl-ui-border,#49535e);',
      ' border-radius:var(--sl-ui-radius,12px);padding:22px;}',
      '.sl-acct-card h3{margin:0 0 6px 0;font-size:16px;color:var(--sl-ui-text,#f5f6f7);}',
      '.sl-acct-card p{margin:0 0 16px 0;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;}',
      '.sl-acct-danger{border-color:rgba(229,57,53,0.35);}',
      '.sl-acct-danger h3{color:#ff8a80;}',
      '.sl-acct-btn{background:transparent;color:#ff8a80;border:1px solid rgba(229,57,53,0.4);',
      ' min-height:44px;padding:10px 16px;border-radius:var(--sl-ui-radius,12px);font-size:14px;font-weight:600;cursor:pointer;',
      ' transition:all 0.15s;}',
      '.sl-acct-btn:hover{background:rgba(229,57,53,0.1);border-color:#e53935;color:#fff;}',
      '.sl-acct-btn.neutral{color:rgba(255,255,255,0.7);border-color:rgba(255,255,255,0.2);}',
      '.sl-acct-btn.neutral:hover{color:#fff;border-color:#D4AF37;}',
      '#slspPanelSettings .sl-acct-btn{background:transparent;color:#ff8a80;border-color:rgba(229,57,53,0.4);}',
      '#slspPanelSettings .sl-acct-btn:hover{background:rgba(229,57,53,0.1);color:#fff;border-color:#e53935;}',
      '#slspPanelSettings .sl-acct-btn.neutral{color:var(--sl-ui-text,#f5f6f7);border-color:var(--sl-ui-border,#49535e);}',
      '#slspPanelSettings .sl-acct-btn.neutral:hover{background:var(--sl-ui-raised,#252b31);border-color:var(--sl-ui-gold,#e3bc54);}',
      '.sl-acct-ov{position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:99999;',
      ' display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;overflow:auto;backdrop-filter:blur(6px);}',
      '.sl-acct-m{background:var(--sl-ui-surface,#191e23);border:1px solid var(--sl-ui-border,#49535e);border-radius:var(--sl-ui-radius,12px);',
      ' width:100%;max-width:460px;max-height:calc(100dvh - 40px);overflow:auto;box-sizing:border-box;padding:28px;color:var(--sl-ui-text,#f5f6f7);box-shadow:var(--sl-ui-shadow,0 18px 60px rgb(0 0 0 / 28%));',
      ' font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}',
      '.sl-acct-m h2{margin:0 0 10px 0;font-size:20px;color:#ff8a80;}',
      '.sl-acct-m p{margin:0 0 16px 0;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;}',
      '.sl-acct-m ul{margin:0 0 18px 20px;padding:0;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;}',
      '.sl-acct-m ul li{margin-bottom:4px;}',
      '.sl-acct-m input{width:100%;min-height:44px;background:var(--sl-ui-bg,#101316);',
      ' border:1px solid var(--sl-ui-border,#49535e);color:var(--sl-ui-text,#f5f6f7);border-radius:var(--sl-ui-radius,12px);padding:12px;',
      ' font-size:16px;box-sizing:border-box;margin-bottom:12px;}',
      '.sl-acct-m label{display:block;margin-bottom:6px;color:var(--sl-ui-muted,#b9c1ca);font-size:14px;}',
      '.sl-acct-m .sl-acct-link{min-height:44px;background:none;border:0;padding:8px 0;color:var(--sl-ui-gold,#e3bc54);text-decoration:underline;font:inherit;font-size:14px;cursor:pointer;}',
      '.sl-acct-m [hidden]{display:none!important;}',
      '.sl-acct-settings :focus-visible,.sl-acct-m :focus-visible{outline:3px solid var(--sl-ui-focus,#f4d88e);outline-offset:3px;}',
      '.sl-acct-m .sl-acct-actions{display:flex;gap:10px;margin-top:12px;}',
      '.sl-acct-m .sl-acct-actions button{flex:1;min-height:44px;padding:12px;border-radius:var(--sl-ui-radius,12px);',
      ' font-weight:600;font-size:14px;cursor:pointer;border:none;}',
      '.sl-acct-m .sl-acct-actions .cancel{background:transparent;color:rgba(255,255,255,0.7);',
      ' border:1px solid rgba(255,255,255,0.15);}',
      '.sl-acct-m .sl-acct-actions .confirm{background:#e53935;color:#fff;}',
      '.sl-acct-m .sl-acct-actions .confirm:disabled{opacity:0.35;cursor:not-allowed;}',
      '.sl-acct-err{color:#e57373;font-size:13px;margin:6px 0 12px;}'
    ].join('\n');
    document.head.appendChild(s);
  }

  var closeDialog = null, pendingOwners = new Set();
  function sessionKey(){
    try { return localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; }
  }

  var observedSession = sessionKey(), sessionGeneration = 0;

  function updateDeleteButton(){
    var button = document.getElementById('slAcctDeleteBtn');
    if (!button) return;
    button.disabled = pendingOwners.has(sessionKey());
    button.textContent = button.disabled ? 'Deletion request pending…' : 'Delete my account';
  }
  function openDeleteModal() {
    var owner = sessionKey();
    if (!owner || pendingOwners.has(owner)) return;
    if (closeDialog) closeDialog();
    var returnFocus = document.activeElement;
    var oldOverflow = document.body.style.overflow;
    var closed = false, generation = sessionGeneration, requirementsTimer = null, requirementsRequest = 0, cancelRequirements = null;
    function ownsSession(){ return sessionKey() === owner && sessionGeneration === generation; }
    function ownsDialog(){ return !closed && ownsSession(); }
    var status = document.getElementById('slAcctStatus');
    if (status) status.textContent = '';

    injectStyle();
    var prev = document.getElementById('slAcctDelOverlay');
    if (prev) prev.remove();

    var pwField =
      '<div id="slAcctPasswordFields" hidden>' +
        '<label for="slAcctPw">Re-enter your SceneLink password</label>' +
        '<input type="password" id="slAcctPw" placeholder="Your password" autocomplete="current-password" disabled>' +
        '<button type="button" id="slAcctRecover" class="sl-acct-link">Forgot your password?</button>' +
      '</div>';

    var ov = document.createElement('div');
    ov.className = 'sl-acct-ov';
    ov.id = 'slAcctDelOverlay';
    ov.innerHTML =
      '<div class="sl-acct-m" role="dialog" aria-modal="true" aria-labelledby="slAcctDelTitle">' +
        '<h2 id="slAcctDelTitle">Delete your account?</h2>' +
        '<p>This is permanent and cannot be undone. The following will be deleted:</p>' +
        '<ul>' +
          '<li>Your profile, posts, reviews, and check-ins</li>' +
          '<li>Your friend connections and messages you sent</li>' +
          '<li>Your plans and all plan invitations</li>' +
          '<li>Your notifications and push-token registrations</li>' +
        '</ul>' +
        '<p>A deletion receipt retains your account ID and deletion time.</p>' +
        '<p>Type <b>DELETE</b> to confirm.</p>' +
        '<input type="text" aria-label="Type DELETE to confirm account deletion" id="slAcctConfirm" placeholder="Type DELETE to confirm" autocomplete="off">' +
        '<p id="slAcctRequirementStatus" role="status" aria-live="polite">Checking how to confirm your account…</p>' +
        '<p id="slAcctAppleRevokeNotice" hidden>Apple access is not revoked automatically. After deletion, we will show how to disconnect SceneLink in your Apple Account settings.</p>' +
        '<button type="button" id="slAcctRetryRequirements" class="sl-acct-link" hidden>Try again</button>' +
        '<button type="button" id="slAcctReauthenticate" class="sl-acct-link" hidden>Sign in again</button>' +
        pwField +
        '<div id="slAcctErr" role="alert" class="sl-acct-err" style="display:none;"></div>' +
        '<div class="sl-acct-actions">' +
          '<button class="cancel" id="slAcctCancel">Keep my account</button>' +
          '<button class="confirm" id="slAcctConfirmBtn" disabled>Delete permanently</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';

    function close() {
      if (closed) return;
      closed = true;
      requirementsRequest++;
      if (requirementsTimer) clearTimeout(requirementsTimer);
      if (cancelRequirements) cancelRequirements();
      ov.querySelectorAll("input, textarea").forEach(function(input){ input.value = ""; });
      closeDialog = null;
      try { ov.remove(); } catch(_){}
      document.body.style.overflow = oldOverflow;
      if (returnFocus && returnFocus.isConnected && !returnFocus.disabled) returnFocus.focus();
      else if (ownsSession()) {
        var replacement = document.getElementById('slAcctDeleteBtn');
        if (replacement && !replacement.disabled && !replacement.closest('[hidden]')) replacement.focus();
      }
      document.removeEventListener('keydown', onKey);
    }
    closeDialog = close;
    function onKey(e){
      if(e.key === 'Escape') { e.preventDefault(); close(); return; }
      if(e.key !== 'Tab') return;
      var items = Array.from(ov.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href]')).filter(function(item){ return !item.closest('[hidden]'); });
      var first = items[0], last = items[items.length - 1];
      if (!first) return;
      if (e.shiftKey && (document.activeElement === first || !ov.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !ov.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    document.getElementById('slAcctRecover').addEventListener('click', function(){
      close();
      if(window.SLAuthUI && window.SLAuthUI.open) window.SLAuthUI.open('forgot');
    });
    document.getElementById('slAcctReauthenticate').addEventListener('click', function(){
      close();
      if(window.SLAuthUI && window.SLAuthUI.open) window.SLAuthUI.open('login');
    });

    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.getElementById('slAcctCancel').addEventListener('click', close);

    var confirmInput = document.getElementById('slAcctConfirm');
    var pwInput = document.getElementById('slAcctPw');
    var confirmBtn = document.getElementById('slAcctConfirmBtn');
    var confirmation = null;
    var requirementStatus = document.getElementById('slAcctRequirementStatus');
    var retryRequirements = document.getElementById('slAcctRetryRequirements');
    var reauthenticate = document.getElementById('slAcctReauthenticate');

    function checkReady() {
      var typed = (confirmInput.value || '').trim() === 'DELETE';
      var confirmed = confirmation && confirmation.can_delete && (confirmation.method === 'recent_provider_sign_in' || pwInput.value.length >= 1);
      confirmBtn.disabled = deleting || !(typed && confirmed);
    }
    confirmInput.addEventListener('input', checkReady);
    if (pwInput) pwInput.addEventListener('input', checkReady);

    var deleting = false;
    function loadRequirements(){
      var attempt = ++requirementsRequest;
      confirmation = null;
      requirementStatus.textContent = 'Checking how to confirm your account…';
      retryRequirements.hidden = true;
      reauthenticate.hidden = true;
      document.getElementById('slAcctAppleRevokeNotice').hidden = true;
      document.getElementById('slAcctPasswordFields').hidden = true;
      pwInput.disabled = true;
      pwInput.value = '';
      checkReady();
      var request;
      try { request = window.SLApi.accountDeletionRequirements(); } catch(error) { request = Promise.reject(error); }
      var timer;
      var cancel;
      var timeout = new Promise(function(_resolve,reject){
        cancel = cancelRequirements = function(){ reject(new Error('Confirmation check dismissed')); };
        timer = requirementsTimer = setTimeout(function(){ reject(new Error('Confirmation check timed out')); },12000);
      });
      Promise.race([Promise.resolve(request),timeout]).then(function(result){
        if(!ownsDialog() || attempt !== requirementsRequest) return;
        var c = result && result.confirmation;
        if(!c || ['password','recent_provider_sign_in','unavailable'].indexOf(c.method) < 0 ||
          [null,'google','apple'].indexOf(c.provider) < 0 || typeof c.can_delete !== 'boolean' || typeof c.recent_sign_in_required !== 'boolean' || c.recent_sign_in_window_seconds !== 300 ||
          (c.method === 'password' && (!c.can_delete || c.recent_sign_in_required)) ||
          (c.method === 'recent_provider_sign_in' && (!c.provider || c.can_delete === c.recent_sign_in_required)) ||
          (c.method === 'unavailable' && c.can_delete)) throw new Error('Invalid account confirmation response');
        confirmation = c;
        document.getElementById('slAcctAppleRevokeNotice').hidden = c.provider !== 'apple';
        if(c.method === 'password'){
          document.getElementById('slAcctPasswordFields').hidden = false;
          pwInput.disabled = false;
          requirementStatus.textContent = 'Confirm with your SceneLink password.';
        }else if(c.method === 'recent_provider_sign_in'){
          var providerName = c.provider === 'apple' ? 'Apple' : 'Google';
          requirementStatus.textContent = c.can_delete ? 'Your recent '+providerName+' sign-in confirms this account. Type DELETE to continue.' : 'Sign in again with '+providerName+', then reopen account deletion within five minutes.';
          reauthenticate.hidden = c.can_delete;
        }else{
          requirementStatus.textContent = 'We could not confirm an available sign-in method for deletion. Contact info@scenelink.app for help.';
          retryRequirements.hidden = false;
        }
        checkReady();
      }).catch(function(){
        if(!ownsDialog() || attempt !== requirementsRequest) return;
        confirmation = null;
        requirementStatus.textContent = 'We could not confirm how to delete this account. Your account has not been deleted. Please try again.';
        retryRequirements.hidden = false;
        checkReady();
      }).finally(function(){ clearTimeout(timer); if(requirementsTimer === timer) requirementsTimer = null; if(cancelRequirements === cancel) cancelRequirements = null; });
    }
    retryRequirements.addEventListener('click',loadRequirements);
    confirmBtn.addEventListener('click', function () {
      if(deleting || confirmBtn.disabled) return;
      if (!ownsDialog()) { close(); return; }
      deleting = true;
      pendingOwners.add(owner);
      updateDeleteButton();
      var err = document.getElementById('slAcctErr');
      err.style.display = 'none';
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Deleting…';
      var pw = confirmation.method === 'password' ? pwInput.value : '';
      var reason = '';

      var request;
      try { request = window.SLApi.deleteAccount(pw, reason, 'DELETE'); } catch(e) { request = Promise.reject(e); }
      pwInput.value = '';
      var deletionTimer;
      var deadline = new Promise(function(_resolve,reject){
        deletionTimer = setTimeout(function(){
          var error = new Error('The deletion outcome is unknown because the request timed out. Reload this page to check your account before trying again.');
          error.code = 'ACCOUNT_DELETION_OUTCOME_UNKNOWN';
          reject(error);
        },20000);
      });
      // A hung fetch or response body cannot keep the account controls disabled.
      // Once the deadline wins, later completion must never claim success or
      // clear a session, even if the same person has opened a new request.
      Promise.race([Promise.resolve(request),deadline]).then(function (result) {
        if (!ownsSession()) return;
        if(!result || result.deleted !== true) throw new Error('Deletion was not confirmed. Please try again.');
        var manualAppleRevocation = result.apple_revocation_required === true;
        close();
        // Preserve native push cleanup while this is still the deleted session.
        if (window.Capacitor && window.SLPush && window.SLPush.unregister) {
          try { Promise.resolve(window.SLPush.unregister()).catch(function(){}); } catch(_){}
        }
        // End the deleted session through the shared auth lifecycle. The API already
        // revoked its sessions; logout also clears caches and broadcasts locally.
        if (window.SLAuth && window.SLAuth.logout) window.SLAuth.logout({reload:false});

        // Show a full-screen confirmation then redirect
        document.body.innerHTML =
          '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;' +
          'background:#0a0a0a;color:#fff;font-family:-apple-system,BlinkMacSystemFont,sans-serif;' +
          'padding:40px;text-align:center;">' +
            '<div style="max-width:380px;">' +
              '<div style="font-size:48px;margin-bottom:16px;">👋</div>' +
              '<h1 style="font-size:22px;margin:0 0 12px;color:#D4AF37;">Account deleted</h1>' +
              '<p style="color:rgba(255,255,255,0.7);font-size:14px;line-height:1.5;margin:0 0 24px;">' +
                'Your SceneLink account has been deleted. A deletion receipt retains your account ID and deletion time.' +
              '</p>' +
              (manualAppleRevocation ?
                '<p style="color:var(--sl-ui-muted,#b9c1ca);font-size:14px;line-height:1.5;">Apple access has not been revoked automatically. On your iPhone, open Settings, choose your Apple Account, then Sign in with Apple. Select SceneLink and follow Apple&#39;s steps to remove access.</p>' +
                '<p><a id="slAcctAppleRevokeHelp" href="https://support.apple.com/102571" target="_blank" rel="noopener noreferrer" style="color:var(--sl-ui-gold,#e3bc54);">Open Apple&#39;s instructions</a></p>' : '') +
              '<a href="/" style="display:inline-block;background:#D4AF37;color:#000;' +
              'padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;">Return home</a>' +
            '</div>' +
          '</div>';
        // Keep the remaining Apple instructions available until the person leaves.
        if(!manualAppleRevocation) setTimeout(function () { if (!sessionKey()) location.href = '/'; }, 3000);
      }).catch(function (e) {
        if (!ownsSession()) return;
        var outcomeUnknown = e && e.code === 'ACCOUNT_DELETION_OUTCOME_UNKNOWN';
        if (closed) {
          var status = document.getElementById('slAcctStatus');
          if (status) status.textContent = outcomeUnknown ? e.message : 'Account deletion was not confirmed. Please try again.';
          return;
        }
        deleting = false;
        if(outcomeUnknown) confirmInput.value = '';
        // Phase 6B: if the backend deletion endpoint isn't live yet,
        // pivot to the honest "contact us to delete" path instead of
        // showing a confusing error. This is a temporary gate until
        // the DELETE /api/auth/account PR is approved + deployed.
        var msg = (e && e.message) || '';
        var status = e && e.status;
        var isNotImplemented = status === 404 || status === 501 ||
          /not.found|endpoint.not.found|not.implemented/i.test(msg);
        if (isNotImplemented) {
          var subject = encodeURIComponent('Account deletion request');
          var body = encodeURIComponent(
            'Hi SceneLink team,\n\n' +
            'Please permanently delete my account and all associated data.\n\n' +
            (reason ? 'Reason: ' + reason + '\n\n' : '') +
            'I understand this action is irreversible.\n\nThank you.'
          );
          var modal = document.querySelector('.sl-acct-m');
          if (modal) {
            modal.innerHTML =
              '<h2 id="slAcctDelTitle">Email us to delete</h2>' +
              '<p>Self-service deletion is currently unavailable. Your account has not been deleted. You can contact support to request help.</p>' +
              '<p style="font-size:12px;color:rgba(255,255,255,0.6);">Your email: <b>' +
                esc((window.SLApi && window.SLApi.getCurrentUser && (window.SLApi.getCurrentUser()||{}).email) || 'your account email') +
              '</b></p>' +
              '<div class="sl-acct-actions" style="margin-top:18px;">' +
                '<button class="cancel" id="slAcctFallbackClose">Close</button>' +
                '<a class="confirm" style="text-align:center;line-height:1.3;text-decoration:none;display:flex;align-items:center;justify-content:center;" ' +
                'href="mailto:info@scenelink.app?subject=' + subject + '&body=' + body + '">Email info@scenelink.app</a>' +
              '</div>';
            modal.querySelector('#slAcctFallbackClose').addEventListener('click', close);
            modal.querySelector('#slAcctFallbackClose').focus();
          }
          return;
        }
        err.textContent = msg || 'Could not delete account';
        err.style.display = 'block';
        if(e && (e.code === 'ACCOUNT_REAUTHENTICATION_REQUIRED' || (e.status === 409 && confirmation && confirmation.method === 'recent_provider_sign_in'))){
          confirmation = null;
          reauthenticate.hidden = false;
          requirementStatus.textContent = 'Sign in again, then reopen account deletion within five minutes.';
        }
        checkReady();
        confirmBtn.textContent = 'Delete permanently';
        if(!reauthenticate.hidden) reauthenticate.focus();
        else if(!pwInput.disabled) pwInput.focus();
        else confirmInput.focus();
      }).finally(function(){ clearTimeout(deletionTimer); pendingOwners.delete(owner); updateDeleteButton(); });
    });

    // Autofocus
    confirmInput.focus();
    loadRequirements();
  }

  function injectSection() {
    if (!isProfilePage()) return;
    if (document.getElementById('slAcctSettings')) return;

    // Only for signed-in users
    var token = null;
    try { token = localStorage.getItem('sl_jwt_token'); } catch(_){}
    if (!token) return;

    // The canonical controller replaces its host after asynchronous profile loads
    // and saves. Only its own-profile settings panel is an account-controls mount.
    var profile = document.getElementById('slSocialProfile');
    var main = profile ? profile.querySelector('#slspPanelSettings') : document.querySelector('main') || document.body;
    if (!main) return;
    injectStyle();
    var section = document.createElement('section');
    section.className = 'sl-acct-settings';
    section.id = 'slAcctSettings';
    section.innerHTML =
      '<div class="sl-acct-card">' +
        '<h3>Account</h3>' +
        '<p>Manage your SceneLink account preferences.</p>' +
        '<button class="sl-acct-btn neutral" id="slAcctLogout">Sign out</button>' +
      '</div>' +
      '<div class="sl-acct-card sl-acct-danger" style="margin-top:14px;">' +
        '<h3>Danger zone</h3>' +
        '<p>Permanently delete your account and the content you created. This cannot be undone.</p>' +
        '<button class="sl-acct-btn" id="slAcctDeleteBtn">Delete my account</button>' +
        '<p id="slAcctStatus" role="status" aria-live="polite"></p>' +
      '</div>';
    main.appendChild(section);
    updateDeleteButton();

    document.getElementById('slAcctLogout').addEventListener('click', function () {
      if (!confirm('Sign out of SceneLink?')) return;
      if (window.SLAuth && window.SLAuth.logout) {
        window.SLAuth.logout({reload:false}).then(function(){
          if (!sessionKey()) location.href = '/';
        });
      }
    });

    document.getElementById('slAcctDeleteBtn').addEventListener('click', function () {
      openDeleteModal();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectSection);
  } else {
    injectSection();
  }
  function refreshAccount(){
    var current = sessionKey();
    if (current !== observedSession) {
      sessionGeneration++; observedSession = current;
      if (closeDialog) closeDialog();
      var section = document.getElementById('slAcctSettings');
      if (section) section.remove();
      // Wait for the new account's profile, independent of auth-listener order.
      if (document.getElementById('slSocialProfile')) return;
    }
    injectSection();
  }
  window.addEventListener('sl:profile-rendered', function(e){
    if (e.target === document.getElementById('slSocialProfile')) injectSection();
  });
  window.addEventListener('sl:explicit-modal', function(){ if (closeDialog) closeDialog(); });
  window.addEventListener('sl-auth-ready', refreshAccount);
  window.addEventListener('sl-auth-changed', refreshAccount);
  window.addEventListener('storage', function(e){
    if (!e.key || e.key === 'sl_jwt_token') refreshAccount();
  });
})();

/* === js/sl-bottom-tabs.js === */
/**
 * SL Bottom Tabs — mobile-only bottom nav (iOS/Android-style).
 * - Auto-injects on screens ≤ 860 px
 * - 5 tabs: Home, Explore, Concierge, Plans, Profile
 * - Respects safe-area insets
 * - Active-state inferred from pathname
 */
(function () {
  if (window.__SL_BOTTOM_TABS__) return;
  window.__SL_BOTTOM_TABS__ = true;

  var TABS = [
    { href: '/',                      icon: 'home',          label: 'Home',      match: ['/', '/index.html'] },
    { href: '/tonight.html',          icon: 'fire',          label: 'Tonight',   match: ['/tonight.html','/tonight-v2.html'] },
    { href: '/explore.html',          icon: 'compass',       label: 'Explore',   match: ['/explore.html','/nightlife.html','/events.html'] },
    { href: '/plan-with-friends.html',icon: 'calendar-alt',  label: 'Plans',     match: ['/plan-with-friends.html','/my-lists.html'] },
    { href: '/profile.html',          icon: 'user',          label: 'You',       match: ['/profile.html','/social-feed.html','/messages.html'] }
  ];

  function injectStyle() {
    if (document.getElementById('sl-bt-style')) return;
    var s = document.createElement('style');
    s.id = 'sl-bt-style';
    s.textContent = [
      /* Only visible on mobile */
      '@media (max-width: 860px) {',
      '  html, body { min-height: 100dvh; }',
      '  body.sl-has-tabs { padding-bottom: calc(148px + env(safe-area-inset-bottom, 0px) + var(--sl-vv-lift, 0px)); }',
      '  body.sl-has-tabs.sl-hide-concierge, body.sl-has-tabs.sl-keyboard-open, body.sl-has-tabs.sl-form-page { padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px) + var(--sl-vv-lift, 0px)); }',
      '  .sl-bottom-tabs {',
      '    position: fixed; left: 0; right: 0; bottom: var(--sl-vv-lift, 0px);',
      '    box-sizing: border-box;',
      '    background: rgba(10,10,10,0.92);',
      '    backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);',
      '    border-top: 1px solid rgba(255,255,255,0.08);',
      '    display: flex; justify-content: space-around; align-items: stretch;',
      '    padding-bottom: env(safe-area-inset-bottom, 0px);',
      '    z-index: 9998;',
      '    min-height: calc(56px + env(safe-area-inset-bottom, 0px));',
      '    height: calc(56px + env(safe-area-inset-bottom, 0px));',
      '  }',
      '  .sl-bottom-tabs a {',
      '    flex: 1; display: flex; flex-direction: column; align-items: center;',
      '    justify-content: center; gap: 3px;',
      '    color: rgba(255,255,255,0.55); text-decoration: none;',
      '    font-size: 10px; font-weight: 500;',
      '    transition: color 0.15s;',
      '    -webkit-tap-highlight-color: transparent;',
      '    padding: 6px 2px 4px;',
      '  }',
      '  .sl-bottom-tabs a i { font-size: 20px; margin-bottom: 1px; }',
      '  .sl-bottom-tabs a.active { color: #D4AF37; }',
      '  .sl-bottom-tabs a.active i {',
      '    transform: scale(1.12); filter: drop-shadow(0 0 8px rgba(212,175,55,0.5));',
      '  }',
      '  .sl-bottom-tabs a:active { background: rgba(212,175,55,0.08); }',
      /* Hide desktop footer on mobile when bottom tabs present (cleaner) */
      '  body.sl-has-tabs footer { padding-bottom: 80px; }',
      '}',
      '@media (min-width: 861px) { .sl-bottom-tabs { display: none !important; } }'
    ].join('\n');
    document.head.appendChild(s);
  }

  function inject() {
    if (document.getElementById('slBottomTabs')) return;

    // Never in Capacitor if using native nav later — but it's still useful, so keep for now
    // Only skip on auth page / embedded flows
    var path = (location.pathname || '/').toLowerCase();
    if (path.endsWith('/auth.html')) return;

    injectStyle();

    var nav = document.createElement('nav');
    nav.className = 'sl-bottom-tabs';
    nav.id = 'slBottomTabs';
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Main navigation');

    var currentPath = path;
    nav.innerHTML = TABS.map(function (t) {
      var active = t.match.some(function (m) {
        if (m === '/' || m === '/index.html') return currentPath === '/' || currentPath === '/index.html';
        return currentPath === m.toLowerCase() || currentPath.endsWith(m.toLowerCase());
      });
      return '<a href="' + t.href + '"' + (active ? ' class="active" aria-current="page"' : '') + '>' +
        '<i class="fas fa-' + t.icon + '"></i>' +
        '<span>' + t.label + '</span>' +
      '</a>';
    }).join('');

    document.body.appendChild(nav);
    document.body.classList.add('sl-has-tabs');
    pinViewport();
  }

  function pinViewport() {
    var vv = window.visualViewport;
    var lift = 0;
    if (vv) lift = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--sl-vv-lift', lift + 'px');
  }

  function watchViewport() {
    pinViewport();
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', pinViewport);
      window.visualViewport.addEventListener('scroll', pinViewport);
    }
    window.addEventListener('resize', pinViewport);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { inject(); watchViewport(); });
  } else {
    inject();
    watchViewport();
  }
})();

/* === js/sl-img-fallback.js === */
/*!
 * sl-img-fallback.js — SceneLink image fallback guard + same-origin avatar helper
 * ------------------------------------------------------------------
 * Single-shot handler. The fallback image is same-origin SVG, so it
 * cannot rate-limit, CORS-block, or 404. Even if it somehow did, we
 * clear `onerror` before re-assigning `src`, so the browser can
 * NEVER loop.
 *
 * Usage from inline HTML:
 *   <img src="..." onerror="SL_IMG_FALLBACK(this,'venue')">
 *   <img src="..." onerror="SL_IMG_FALLBACK(this,'event')">
 *   <img src="..." onerror="SL_IMG_FALLBACK(this,'avatar')">
 *
 * Kind defaults to 'venue' if unknown.
 *
 * Also exposes:
 *   window.SL_AVATAR(name, opts?)  →  data: URI avatar SVG
 *     Replaces external ui-avatars.com calls with a same-origin,
 *     zero-request inline avatar (initials on colored circle).
 *     opts: { size?:number, bg?:string, fg?:string }
 * ------------------------------------------------------------------
 */
(function () {
    'use strict';

    var PLACEHOLDERS = {
        venue:  '/assets/img/placeholder-venue.svg',
        event:  '/assets/img/placeholder-event.svg',
        avatar: '/assets/img/placeholder-avatar.svg'
    };

    function slImgFallback(img, kind) {
        if (!img) return;

        // If we've already swapped this img once, do NOT swap again.
        if (img.__slFallbackUsed) {
            try {
                img.onerror = null;
                img.removeAttribute('onerror');
                img.style.visibility = 'hidden';
            } catch (e) {}
            return;
        }

        img.__slFallbackUsed = true;

        // CRITICAL: clear the handler BEFORE touching src.
        try {
            img.onerror = null;
            img.removeAttribute('onerror');
        } catch (e) {}

        var src = PLACEHOLDERS[kind] || PLACEHOLDERS.venue;
        try {
            img.src = src;
        } catch (e) {
            try { img.style.visibility = 'hidden'; } catch (e2) {}
        }
    }

    // ---- Same-origin avatar generator (zero external request) ----
    // Deterministic color from name so same name → same color.
    var PALETTE = [
        '#D4AF37','#3b82f6','#8b5cf6','#10b981','#ef4444',
        '#f97316','#06b6d4','#ec4899','#eab308','#22c55e'
    ];
    function hashStr(s) {
        var h = 0;
        for (var i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
        return Math.abs(h);
    }
    function initialsOf(name) {
        if (!name) return '?';
        var parts = String(name).trim().split(/\s+/);
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    function slAvatar(name, opts) {
        opts = opts || {};
        var size = opts.size || 96;
        var bg = opts.bg || PALETTE[hashStr(String(name || '')) % PALETTE.length];
        var fg = opts.fg || '#0a0a0a';
        var label = initialsOf(name);
        var svg = '' +
            '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' +
            '<circle cx="' + (size/2) + '" cy="' + (size/2) + '" r="' + (size/2) + '" fill="' + bg + '"/>' +
            '<text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" ' +
            'font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Inter,Helvetica,Arial,sans-serif" ' +
            'font-size="' + Math.round(size * 0.42) + '" font-weight="700" fill="' + fg + '">' +
            label.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') +
            '</text></svg>';
        return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    }

    window.SL_IMG_FALLBACK = slImgFallback;
    // Preserve both supported call styles when the bundled fallback loads after sl-avatar.js.
    slAvatar.local = window.SL_AVATAR && typeof window.SL_AVATAR.local === 'function' ? window.SL_AVATAR.local : slAvatar;
    window.SL_AVATAR = slAvatar;

    window.SL = window.SL || {};
    window.SL.imgFallback = slImgFallback;
    window.SL.avatar = slAvatar;
})();

/* === js/sl-unread-poller.js === */
/*! =========================================================================
 *  sl-unread-poller.js  —  Phase 3
 *  Polls unread message count + notifications when logged in, updates nav badges.
 *  Safe against network errors; backs off on auth errors.
 * ========================================================================= */
(function () {
  if (window.__SLUnreadPoller) return;
  window.__SLUnreadPoller = true;

  var POLL_MS = 60000;          // 60s steady
  var FAST_POLL_MS = 15000;     // 15s right after user activity
  var MAX_BACKOFF_MS = 5 * 60 * 1000;
  var backoff = 0;
  var timer = null;

  function isLoggedIn() {
    try {
      if (window.SLAuth && typeof SLAuth.isLoggedIn === 'function') return !!SLAuth.isLoggedIn();
      return !!(localStorage.getItem('sl_auth_token') || localStorage.getItem('sl_jwt_token'));
    } catch (_) { return false; }
  }

  function setBadges(count) {
    var n = Math.max(0, parseInt(count, 10) || 0);
    var display = n > 99 ? '99+' : String(n);

    var menu = document.querySelector('[data-sl-unread-badge]');
    if (menu) {
      if (n > 0) { menu.textContent = display; menu.removeAttribute('hidden'); }
      else       { menu.textContent = '0';     menu.setAttribute('hidden', ''); }
    }
    var trig = document.querySelector('[data-sl-unread-trigger]');
    if (trig) {
      if (n > 0) { trig.textContent = display; trig.removeAttribute('hidden'); }
      else       { trig.textContent = '0';     trig.setAttribute('hidden', ''); }
    }

    try { window.SL_UNREAD_COUNT = n; } catch (_) {}
    try { window.dispatchEvent(new CustomEvent('sl:unread-updated', { detail: { count: n } })); } catch (_) {}
  }

  async function fetchUnread() {
    if (!isLoggedIn() || !window.SLApi) return null;
    try {
      // Prefer the messages-specific count for the Messages badge.
      if (typeof SLApi.conversationsUnreadCount === 'function') {
        var r = await SLApi.conversationsUnreadCount();
        return (r && typeof r.unread === 'number') ? r.unread : 0;
      }
      // Fallback: direct fetch
      var base = (window.SL_API_BASE || '/api').replace(/\/$/, '');
      var token = localStorage.getItem('sl_auth_token') || localStorage.getItem('sl_jwt_token');
      if (!token) return null;
      var resp = await fetch(base + '/conversations/unread-count', {
        headers: { Authorization: 'Bearer ' + token },
        credentials: 'omit'
      });
      if (resp.status === 401) return 'unauth';
      if (!resp.ok) throw new Error('http ' + resp.status);
      var data = await resp.json();
      return (data && typeof data.unread === 'number') ? data.unread : 0;
    } catch (e) {
      return null;
    }
  }

  async function tick() {
    if (!isLoggedIn()) { setBadges(0); scheduleNext(); return; }
    var n = await fetchUnread();
    if (n === 'unauth') {
      // Token invalid — back off a lot
      backoff = Math.min((backoff || POLL_MS) * 2, MAX_BACKOFF_MS);
    } else if (n === null) {
      backoff = Math.min((backoff || POLL_MS) * 2, MAX_BACKOFF_MS);
    } else {
      backoff = 0;
      setBadges(n);
    }
    scheduleNext();
  }

  function scheduleNext(ms) {
    clearTimeout(timer);
    var wait = ms || backoff || POLL_MS;
    timer = setTimeout(tick, wait);
  }

  function start() {
    scheduleNext(1500); // first tick shortly after boot
    window.addEventListener('sl:login-success', function () { scheduleNext(800); });
    window.addEventListener('sl:auth-changed', function () { scheduleNext(800); });
    window.addEventListener('sl:logout', function () { setBadges(0); clearTimeout(timer); });
    window.addEventListener('focus', function () { scheduleNext(500); });
    // Speed up right after user sends/opens a message
    window.addEventListener('sl:message-sent', function () { scheduleNext(500); });
    window.addEventListener('sl:conversation-opened', function () { scheduleNext(500); });
    // Pause when tab hidden
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { clearTimeout(timer); }
      else { scheduleNext(500); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
