/* SceneLink shared micro-animations (launch v1). Tokens live in css/sl-motion.css.
   - Press: scale .97 + slight dim on buttons, chips and cards (120ms).
   - Pop: spring pop when Save, RSVP or Follow turns on (aria-pressed -> true).
   - Fade: lazy images fade in once loaded, inside reserved boxes.
   - Lift: 2px hover lift on desktop cards.
   Uses the Web Animations API on the independent scale/translate properties only, so it never
   replaces a component's transform or transition, and it does nothing under prefers-reduced-motion. */
(function () {
  'use strict';
  if (window.SLMotion) return;
  var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduced() { return !!(mq && mq.matches); }
  var canAnimate = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
  var PRESS = 'button:not([disabled]),[role="button"],.sl-press,a[class*="chip"],a[class*="btn"],a[class*="pill"],a[class*="card"],[class*="-chip"]:not(input):not(label),.slh-tile,.slf-link';
  var LIFT = '[class*="-card"]:not(.sl-skel-card),.sl-lift';
  var POP = '[data-sl-action="save"],[data-rsvp],[data-sle-rsvp],[data-follow],[data-sl-follow],[data-action="follow"],.sl-follow-btn,[data-sk-save]';
  var live = new WeakMap();

  function press(el, on) {
    if (!canAnimate || reduced()) return;
    var prev = live.get(el);
    if (on) {
      if (prev) prev.cancel();
      var big = el.offsetWidth > 260;
      var a = el.animate([{ scale: '1', opacity: 1 }, { scale: big ? '0.985' : '0.97', opacity: 0.88 }], { duration: 120, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
      live.set(el, a);
    } else if (prev) {
      live.delete(el);
      try { prev.reverse(); prev.onfinish = function () { prev.cancel(); }; } catch (e) { prev.cancel(); }
    }
  }
  function pop(el) {
    if (!el || !canAnimate || reduced()) return;
    el.animate([{ scale: '1' }, { scale: '1.14' }, { scale: '1' }], { duration: 260, easing: 'cubic-bezier(.34,1.56,.64,1)' });
  }
  function lift(el, on) {
    if (!canAnimate || reduced()) return;
    var key = '__slLift';
    if (el[key]) { el[key].cancel(); el[key] = null; }
    if (on) el[key] = el.animate([{ translate: '0 0' }, { translate: '0 -2px' }], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
  }
  var current = null;
  document.addEventListener('pointerdown', function (e) {
    if (e.button > 0) return;
    var t = e.target && e.target.closest ? e.target.closest(PRESS) : null;
    if (!t || t.closest('.leaflet-container .leaflet-marker-pane')) return;
    current = t; press(t, true);
  }, { passive: true, capture: true });
  function release() { if (current) { press(current, false); current = null; } }
  ['pointerup', 'pointercancel', 'dragstart'].forEach(function (n) { document.addEventListener(n, release, { passive: true, capture: true }); });
  document.addEventListener('pointerleave', release, { passive: true });
  window.addEventListener('blur', release);

  var fine = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;
  if (fine && fine.matches) {
    document.addEventListener('mouseover', function (e) {
      var c = e.target.closest && e.target.closest(LIFT);
      if (!c || c.contains(e.relatedTarget)) return;
      if (c.offsetWidth > 720) return;
      lift(c, true);
    }, { passive: true });
    document.addEventListener('mouseout', function (e) {
      var c = e.target.closest && e.target.closest(LIFT);
      if (!c || c.contains(e.relatedTarget)) return;
      lift(c, false);
    }, { passive: true });
  }

  function fade(img) {
    if (!img || img.__slFade || reduced()) return;
    img.__slFade = true;
    if (img.loading !== 'lazy' || img.getAttribute('fetchpriority') === 'high') return;
    if (img.complete && img.naturalWidth) return;
    img.classList.add('sl-fade');
    var done = function () { img.classList.add('is-loaded'); };
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  }
  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.tagName === 'IMG') fade(root);
    Array.prototype.forEach.call(root.querySelectorAll('img[loading="lazy"]'), fade);
  }
  var mo = new MutationObserver(function (recs) {
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (r.type === 'childList') { for (var j = 0; j < r.addedNodes.length; j++) if (r.addedNodes[j].nodeType === 1) scan(r.addedNodes[j]); }
      else if (r.type === 'attributes' && r.attributeName === 'aria-pressed' && r.target.getAttribute('aria-pressed') === 'true' && r.oldValue !== 'true' && r.target.matches && r.target.matches(POP)) pop(r.target);
    }
  });
  function start() { scan(document.body); mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed'], attributeOldValue: true }); }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);


  // Concierge button never covers content: it tucks away while scrolling down and comes back when the
  // page rests, unless a link, button, field, chip or heading sits under it.
  var FAB = '.sl-concierge-launcher,.sl-concierge-fab-v5';
  var UNDER = 'a,button,input,select,textarea,label,summary,[role="button"],[role="link"],h1,h2,h3,h4,[class*="chip"],[class*="card"] p';
  function fabCovers(fab) {
    var r = fab.getBoundingClientRect();
    if (!r.width || !document.elementsFromPoint) return false;
    var pts = [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4], [r.left + r.width / 2, r.top + r.height / 2]];
    for (var i = 0; i < pts.length; i++) {
      var stack = document.elementsFromPoint(pts[i][0], pts[i][1]);
      for (var j = 0; j < stack.length; j++) {
        var el = stack[j];
        if (el === fab || fab.contains(el) || el === document.body || el === document.documentElement) continue;
        if (el.closest('[data-sl-fab-ok],.leaflet-container,.sl-concierge-panel,.slc-panel')) break;
        var hit = el.closest(UNDER);
        if (hit && !hit.contains(fab) && hit.offsetWidth < window.innerWidth * 0.98) return true;
        var cs = window.getComputedStyle(el);
        if (cs.position === 'fixed' || cs.position === 'sticky') break;
      }
    }
    return false;
  }
  function fabGuard() {
    var lastY = window.scrollY || 0, idle = 0, frame = 0;
    function fab() { return document.querySelector(FAB); }
    function set(tucked) { var f = fab(); if (f) f.classList.toggle('sl-fab-tucked', !!tucked); }
    function settle() { var f = fab(); if (!f) return; f.classList.remove('sl-fab-tucked'); if (fabCovers(f)) f.classList.add('sl-fab-tucked'); }
    window.addEventListener('scroll', function () {
      if (frame) return;
      frame = requestAnimationFrame(function () {
        frame = 0;
        var y = window.scrollY || 0;
        if (y > lastY + 4) set(true);
        lastY = y;
        clearTimeout(idle); idle = setTimeout(settle, 160);
      });
    }, { passive: true });
    window.addEventListener('resize', function () { clearTimeout(idle); idle = setTimeout(settle, 160); });
    window.addEventListener('load', function () { setTimeout(settle, 300); });
    setTimeout(settle, 900); setTimeout(settle, 2500);
  }
  if (typeof requestAnimationFrame === 'function') fabGuard();

  function toast(message, opts) {
    opts = opts || {};
    if (window.SLVenueActions && typeof window.SLVenueActions.toast === 'function' && !opts.own) { try { return window.SLVenueActions.toast(message, opts.kind, opts.actions); } catch (e) {} }
    var old = document.querySelector('.sl-toast'); if (old) old.remove();
    var el = document.createElement('div'); el.className = 'sl-toast'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
    el.textContent = message;
    if (opts.href && opts.linkText) { var a = document.createElement('a'); a.href = opts.href; a.textContent = opts.linkText; el.appendChild(a); }
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add('is-leaving'); setTimeout(function () { el.remove(); }, reduced() ? 0 : 200); }, opts.ms || 3200);
    return el;
  }
  function skeletonCards(n, variant) {
    var out = '';
    for (var i = 0; i < (n || 6); i++) {
      out += variant === 'row'
        ? '<div class="sl-skel-row" aria-hidden="true"><span class="sl-skel sl-skel--thumb"></span><span class="sl-skel--lines"><span class="sl-skel sl-skel--line"></span><span class="sl-skel sl-skel--line"></span></span></div>'
        : '<div class="sl-skel-card" aria-hidden="true"><span class="sl-skel sl-skel--media"></span><span class="sl-skel sl-skel--line"></span><span class="sl-skel sl-skel--line"></span></div>';
    }
    return out;
  }
  window.SLMotion = { fabCovers: fabCovers, pop: pop, press: press, toast: toast, skeletonCards: skeletonCards, reduced: reduced, fade: fade };
})();
