/* Runs right after the shared header markup so a stored session shows the
   signed-in header before first paint (no flash of "Sign in"). sl-header.js
   keeps the state in sync afterwards. */
(function () {
  try {
    var h = document.getElementById('slHeader');
    var businessPage = /^\/(business|developers)(?:\/|$)/.test(location.pathname) || /(business|developers)\.html$/.test(location.pathname);
    var signedIn = localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token') || (businessPage && localStorage.getItem('sl_biz_token'));
    if (h && signedIn) h.setAttribute('data-slh-auth', 'in');
  } catch (e) {}
})();
