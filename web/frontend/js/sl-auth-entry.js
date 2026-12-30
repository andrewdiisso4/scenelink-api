/* Opens the sign-in or sign-up modal for /login and /signup deep links,
   and sends people on once they are signed in instead of leaving them on
   an empty sign-in page. */
(function () {
  'use strict';
  var mode = document.body && document.body.getAttribute('data-sl-auth-open');
  if (mode !== 'login' && mode !== 'signup') return;
  function destination() {
    try {
      var next = new URLSearchParams(window.location.search).get('next') || '';
      // Same-site paths only; never bounce back to an auth page.
      if (/^\/(?!\/)[^\s\\\x00-\x1f]*$/.test(next) && !/^\/(login|signup|reset-password|verify-email)(\.html)?([?#]|$)/i.test(next)) return next;
    } catch (e) {}
    return '/';
  }
  function authed() {
    try { return !!(window.SLAuth && typeof window.SLAuth.isAuthed === 'function' && window.SLAuth.isAuthed()); } catch (e) { return false; }
  }
  var leaving = false;
  function leave() {
    if (leaving) return;
    leaving = true;
    window.location.replace(destination());
  }
  function open() {
    if (authed()) { leave(); return; }
    var slot = document.getElementById('slAuthSlot');
    // The redesigned /login and /signup pages render the forms inline next to the brand panel.
    if (slot && window.SLAuthUI && typeof window.SLAuthUI.mountInline === 'function') { window.SLAuthUI.mountInline(slot, mode); return; }
    if (window.SLAuthUI && typeof window.SLAuthUI.open === 'function') window.SLAuthUI.open(mode);
  }
  window.addEventListener('sl-auth-changed', function (event) {
    var detail = event && event.detail;
    if (!detail || !detail.authed) return;
    // Let the modal show its confirmation first. A fresh email signup shows a
    // welcome panel with its own next steps, so it is left in place.
    setTimeout(function () {
      if (document.querySelector('.sl-auth-overlay.sl-auth-welcome-mode')) return;
      leave();
    }, 650);
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', open);
  else open();
})();
