/* Runs right after the shared header markup so a stored session shows the
   signed-in header before first paint (no flash of "Sign in"). sl-header.js
   keeps the state in sync afterwards. */
(function () {
  try {
    var h = document.getElementById('slHeader');
    if (h && (localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token'))) h.setAttribute('data-slh-auth', 'in');
  } catch (e) {}
})();
