/* SceneLink footer behaviour: mobile accordion (details/summary) + back to top. No network, no storage. */
(function () {
  'use strict';
  var mq = window.matchMedia ? window.matchMedia('(max-width: 719px)') : null;
  function sync() {
    var small = !!(mq && mq.matches);
    document.querySelectorAll('.sl-footer .slf-col').forEach(function (d) {
      if (!d.hasAttribute('data-slf-init')) { d.setAttribute('data-slf-init', '1'); d.open = !small; return; }
      if (!small) d.open = true;
      else if (d.dataset.slfWide === '1') d.open = false;
      d.dataset.slfWide = small ? '0' : '1';
    });
  }
  function init() {
    sync();
    if (mq) { if (mq.addEventListener) mq.addEventListener('change', sync); else if (mq.addListener) mq.addListener(sync); }
    document.addEventListener('click', function (e) {
      var s = e.target.closest && e.target.closest('.sl-footer .slf-col > summary');
      if (s && !(mq && mq.matches)) e.preventDefault(); // desktop: columns are always open
      var top = e.target.closest && e.target.closest('[data-slf-top]');
      if (top) { e.preventDefault(); window.scrollTo({ top: 0, behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
