/* Opens the sign-in or sign-up modal for /login and /signup deep links. */
(function () {
  'use strict';
  var mode = document.body && document.body.getAttribute('data-sl-auth-open');
  if (mode !== 'login' && mode !== 'signup') return;
  function open() {
    if (window.SLAuthUI && typeof window.SLAuthUI.open === 'function') window.SLAuthUI.open(mode);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', open);
  else open();
})();
