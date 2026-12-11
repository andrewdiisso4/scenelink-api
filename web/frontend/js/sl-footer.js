/* SceneLink footer behaviour: link columns stay open (a 2-column grid on phones) + back to top. No network, no storage. */
(function () {
  'use strict';
  function openColumns() {
    document.querySelectorAll('.sl-footer .slf-col').forEach(function (d) { d.open = true; });
  }
  function init() {
    openColumns();
    document.addEventListener('click', function (e) {
      var s = e.target.closest && e.target.closest('.sl-footer .slf-col > summary');
      if (s) e.preventDefault();
      var top = e.target.closest && e.target.closest('[data-slf-top]');
      if (top) {
        e.preventDefault();
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
