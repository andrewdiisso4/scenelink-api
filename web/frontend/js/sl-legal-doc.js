/* SceneLink legal documents: collapsible contents on small screens, active-section highlight on desktop. */
(function () {
  'use strict';
  var box = document.querySelector('.sll-toc-box');
  if (!box) return;
  var mq = window.matchMedia('(max-width: 960px)');
  function sync() {
    if (mq.matches) { if (!box.dataset.userToggled) box.open = false; }
    else box.open = true;
  }
  box.querySelector('summary').addEventListener('click', function (e) {
    if (!mq.matches) { e.preventDefault(); return; }
    box.dataset.userToggled = '1';
  });
  if (mq.addEventListener) mq.addEventListener('change', function () { delete box.dataset.userToggled; sync(); });
  sync();
  box.addEventListener('click', function (e) {
    var a = e.target.closest('a');
    if (a && mq.matches) box.open = false;
  });
  var links = Array.prototype.slice.call(box.querySelectorAll('a[href^="#"]'));
  var sections = links.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  var ticking = false;
  function update() {
    ticking = false;
    var idx = 0;
    for (var i = 0; i < sections.length; i++) {
      if (sections[i] && sections[i].getBoundingClientRect().top <= 140) idx = i;
    }
    if ((window.innerHeight + window.scrollY) >= document.documentElement.scrollHeight - 4) idx = sections.length - 1;
    links.forEach(function (a, i) { if (i === idx) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
  }
  window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  update();
})();
