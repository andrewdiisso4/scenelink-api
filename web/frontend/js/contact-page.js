/**
 * SceneLink Contact page (redesign, December 2026)
 * - Topic cards pre-select the form topic and reveal topic-specific fields.
 * - Inline validation, loading, success and error states.
 * - Venue lookup for business claims and photo/content reports (GET /api/venues?q=).
 * - POST /api/contact: stored in contact_messages and forwarded by email to the SceneLink inbox.
 * - Deep links: /contact?topic=privacy, /contact.html?subject=photo&venue=<slug> (photo credit reports).
 */
(function () {
  'use strict';

  var TOPICS = {
    general: 'General question or feedback',
    support: 'Account & support',
    business: 'Business / claim a venue',
    press: 'Press & partnerships',
    privacy: 'Privacy request',
    report: 'Report content',
    photo: 'Report or remove a venue photo'
  };
  var CARD_FOR = { photo: 'report' };
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function $(id) { return document.getElementById(id); }
  function ready(fn) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn); else fn(); }

  ready(function () {
    var form = $('contactForm');
    if (!form) return;
    var topic = $('topic'), name = $('name'), email = $('email'), message = $('message');
    var venue = $('venue'), link = $('link'), role = $('businessRole'), hp = $('company_website');
    var btn = $('contactSubmitBtn'), alertBox = $('contactAlert'), live = $('contactLive');
    var success = $('contactSuccess'), receipt = $('contactReceipt');
    var cards = Array.prototype.slice.call(document.querySelectorAll('.slk-topic'));
    var startedAt = Date.now();

    function fieldOf(el) { return el.closest('.slk-field'); }
    function setError(el, msg) {
      var err = $(el.id + 'Error');
      if (msg) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
      if (err) { err.textContent = msg || ''; err.hidden = !msg; }
      var f = fieldOf(el); if (f) f.classList.toggle('is-invalid', !!msg);
      return !msg;
    }
    function linkFieldHidden() { var f = $('linkField'); return !f || f.hidden; }
    var validators = {
      topic: function () { return setError(topic, topic.value ? '' : 'Choose a topic so we can route your message.'); },
      name: function () { var v = name.value.trim(); return setError(name, !v ? 'Enter your name.' : v.length < 2 ? 'Enter at least 2 characters.' : ''); },
      email: function () { var v = email.value.trim(); return setError(email, !v ? 'Enter your email so we can reply.' : !EMAIL_RE.test(v) || v.length > 255 ? 'Enter a valid email address, like name@example.com.' : ''); },
      link: function () {
        var v = link.value.trim();
        if (!v || linkFieldHidden()) return setError(link, '');
        try { var u = new URL(v); if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('x'); }
        catch (_) { return setError(link, 'Enter a full link starting with https://.'); }
        return setError(link, '');
      },
      message: function () { var v = message.value.trim(); return setError(message, !v ? 'Write a message.' : v.length < 10 ? 'Please add a little more detail (at least 10 characters).' : v.length > 5000 ? 'Please keep your message under 5,000 characters.' : ''); }
    };
    [[topic, 'topic', 'change'], [name, 'name', 'blur'], [email, 'email', 'blur'], [link, 'link', 'blur'], [message, 'message', 'blur']].forEach(function (t) {
      t[0].addEventListener(t[2], function () { validators[t[1]](); });
      t[0].addEventListener('input', function () { if (t[0].getAttribute('aria-invalid') === 'true') validators[t[1]](); });
    });

    var count = $('messageCount');
    function updateCount() { var n = message.value.length; count.textContent = n + ' / 5000'; count.classList.toggle('is-near', n > 4500); }
    message.addEventListener('input', updateCount); updateCount();

    function applyTopic(value) {
      if (value && !TOPICS[value]) value = '';
      topic.value = value || '';
      var cardKey = CARD_FOR[value] || value;
      cards.forEach(function (c) { c.setAttribute('aria-pressed', c.getAttribute('data-topic') === cardKey ? 'true' : 'false'); });
      Array.prototype.forEach.call(form.querySelectorAll('[data-for]'), function (f) {
        var keys = f.getAttribute('data-for').split(/\s+/);
        f.hidden = !(value && keys.indexOf(value) !== -1);
      });
      var vl = form.querySelector('[data-venue-label]');
      if (vl) vl.textContent = value === 'business' ? 'Your venue' : 'Venue or page';
      var ll = form.querySelector('[data-link-label]');
      if (ll) ll.textContent = value === 'press' ? 'Link to your publication or work' : value === 'privacy' ? 'Link to your profile' : 'Link to the content';
      if (value !== 'privacy') Array.prototype.forEach.call(form.querySelectorAll('input[name="privacy_request"]'), function (r) { r.checked = false; });
      if (topic.getAttribute('aria-invalid') === 'true') validators.topic();
    }

    function scrollToForm() {
      var card = $('contactFormCard');
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      card.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }

    cards.forEach(function (c) {
      c.addEventListener('click', function () {
        applyTopic(c.getAttribute('data-topic'));
        scrollToForm();
        var isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        if (!isTouch) { try { topic.focus({ preventScroll: true }); } catch (_) {} }
        if (live) live.textContent = 'Topic set to ' + (TOPICS[c.getAttribute('data-topic')] || '') + '.';
      });
    });
    topic.addEventListener('change', function () { applyTopic(topic.value); });

    try {
      var params = new URLSearchParams(window.location.search);
      var wanted = params.get('topic') || params.get('subject');
      var legacy = { feedback: 'general', account: 'support', venue: 'business', partnership: 'press', other: 'general' };
      if (wanted && legacy[wanted]) wanted = legacy[wanted];
      if (wanted && TOPICS[wanted]) applyTopic(wanted); else applyTopic('');
      var venueRef = String(params.get('venue') || '').replace(/[^A-Za-z0-9._~-]/g, '').slice(0, 200);
      if (venueRef) {
        if (!topic.value) applyTopic('photo');
        venue.value = venueRef;
        if (topic.value === 'photo' || topic.value === 'report') {
          fetch('/api/venues/' + encodeURIComponent(venueRef), { headers: { Accept: 'application/json' } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { var v = d && (d.venue || d); if (v && v.name && venue.value === venueRef) venue.value = v.name; })
            .catch(function () {});
        }
      }
      if ((wanted && TOPICS[wanted]) || venueRef) setTimeout(scrollToForm, 50);
    } catch (_) { applyTopic(''); }

    try {
      var cached = JSON.parse(localStorage.getItem('sl_user_cache') || localStorage.getItem('sl_user') || 'null');
      if (cached && typeof cached === 'object') {
        if (!name.value && (cached.display_name || cached.name)) name.value = String(cached.display_name || cached.name).slice(0, 255);
        if (!email.value && cached.email) email.value = String(cached.email).slice(0, 255);
      }
    } catch (_) {}

    var list = $('venueList'), activeIdx = -1, items = [], timer = null, seq = 0;
    function closeList() { list.hidden = true; venue.setAttribute('aria-expanded', 'false'); venue.removeAttribute('aria-activedescendant'); activeIdx = -1; }
    function renderList(venues) {
      items = venues; activeIdx = -1; list.innerHTML = '';
      if (!venues.length) {
        var li = document.createElement('li'); li.className = 'slk-combo-empty'; li.textContent = 'No matching venues. You can type the name yourself.'; list.appendChild(li);
      }
      venues.forEach(function (v, i) {
        var li = document.createElement('li');
        li.id = 'venueOpt' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
        li.textContent = v.name;
        var sub = [v.neighborhood, v.address].filter(Boolean).join(' · ');
        if (sub) { var s = document.createElement('small'); s.textContent = sub; li.appendChild(s); }
        li.addEventListener('mousedown', function (e) { e.preventDefault(); choose(i); });
        list.appendChild(li);
      });
      list.hidden = false; venue.setAttribute('aria-expanded', 'true');
    }
    function highlight(i) {
      var opts = list.querySelectorAll('[role="option"]');
      if (!opts.length) return;
      activeIdx = (i + opts.length) % opts.length;
      Array.prototype.forEach.call(opts, function (o, j) { o.setAttribute('aria-selected', j === activeIdx ? 'true' : 'false'); });
      venue.setAttribute('aria-activedescendant', opts[activeIdx].id);
      opts[activeIdx].scrollIntoView({ block: 'nearest' });
    }
    function choose(i) { if (items[i]) { venue.value = items[i].name; } closeList(); venue.focus(); }
    function search(q) {
      var my = ++seq;
      fetch('/api/venues?q=' + encodeURIComponent(q) + '&limit=6', { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : { venues: [] }; })
        .then(function (d) { if (my !== seq) return; renderList((d.venues || []).slice(0, 6).map(function (v) { return { name: v.name, neighborhood: v.neighborhood, address: v.address }; })); })
        .catch(function () { if (my === seq) closeList(); });
    }
    venue.addEventListener('input', function () {
      var q = venue.value.trim();
      clearTimeout(timer);
      if (q.length < 2) { closeList(); return; }
      timer = setTimeout(function () { search(q); }, 220);
    });
    venue.addEventListener('keydown', function (e) {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); highlight(activeIdx + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(activeIdx - 1); }
      else if (e.key === 'Enter' && activeIdx >= 0) { e.preventDefault(); choose(activeIdx); }
      else if (e.key === 'Escape') { closeList(); }
    });
    venue.addEventListener('blur', function () { setTimeout(closeList, 120); });

    var widget = $('contactAltcha'), humanErr = $('altchaError'), humanPayload = '';
    function humanValue() {
      var input = form.querySelector('input[name="altcha"]');
      return input && input.value ? input.value : humanPayload;
    }
    function humanError(msg) {
      if (!humanErr) return;
      humanErr.textContent = msg || ''; humanErr.hidden = !msg;
    }
    function resetHuman() { humanPayload = ''; try { if (widget && widget.reset) widget.reset(); } catch (_) {} }
    function ensureHuman() {
      return new Promise(function (resolve, reject) {
        if (humanValue()) return resolve();
        if (!widget || typeof widget.verify !== 'function') return reject('The spam check could not load. Refresh the page, or email info@scenelink.app.');
        var done = false;
        var timer = setTimeout(function () { finish(false, 'The spam check is taking too long. Try again, or email info@scenelink.app.'); }, 30000);
        function finish(ok, msg) { if (done) return; done = true; clearTimeout(timer); widget.removeEventListener('statechange', onState); ok ? resolve() : reject(msg); }
        function onState(ev) {
          var st = ev && ev.detail && ev.detail.state;
          if (st === 'verified') finish(true);
          else if (st === 'error' || st === 'expired') finish(false, st === 'expired' ? 'The spam check expired. Verify again.' : 'The spam check failed. Try again, or email info@scenelink.app.');
        }
        widget.addEventListener('statechange', onState);
        try { widget.verify(); } catch (_) { finish(false); }
      });
    }
    if (widget) widget.addEventListener('statechange', function (ev) {
      var d = ev && ev.detail || {};
      if (d.state === 'verified') { humanPayload = typeof d.payload === 'string' ? d.payload : humanPayload; humanError(''); }
      else if (d.state === 'expired' || d.state === 'unverified') humanPayload = '';
    });

    function showAlert(html) { alertBox.innerHTML = html; alertBox.hidden = false; }
    function clearAlert() { alertBox.hidden = true; alertBox.innerHTML = ''; }
    function setLoading(on) {
      btn.disabled = on; btn.classList.toggle('is-loading', on);
      btn.querySelector('.slk-submit-label').textContent = on ? 'Sending…' : 'Send message';
      form.setAttribute('aria-busy', on ? 'true' : 'false');
    }
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (btn.disabled) return;
      clearAlert();
      var results = [validators.topic(), validators.name(), validators.email(), validators.link(), validators.message()];
      if (results.indexOf(false) !== -1) {
        var bad = form.querySelector('[aria-invalid="true"]');
        if (bad) bad.focus();
        if (live) live.textContent = 'Please fix the highlighted fields.';
        return;
      }
      var privacyChoice = (form.querySelector('input[name="privacy_request"]:checked') || {}).value || '';
      var payload = {
        name: name.value.trim(),
        email: email.value.trim(),
        topic: topic.value,
        subject: TOPICS[topic.value] || '',
        message: message.value.trim(),
        venue: $('venueField').hidden ? '' : venue.value.trim(),
        link: linkFieldHidden() ? '' : link.value.trim(),
        business_role: $('businessRoleField').hidden ? '' : role.value,
        privacy_request: $('privacyField').hidden ? '' : privacyChoice,
        company_website: hp ? hp.value : '',
        form_started_at: startedAt,
        source: 'contact-page',
        altcha: humanValue()
      };
      if (!payload.altcha) {
        // Solve the spam check first, then resubmit automatically. Never send without it.
        setLoading(true);
        if (live) live.textContent = 'Running a quick spam check…';
        ensureHuman().then(function () { setLoading(false); form.requestSubmit ? form.requestSubmit() : btn.click(); }, function (msg) {
          setLoading(false); humanError(msg || 'Please complete the spam check, then send again.');
        });
        return;
      }
      var headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      try { var t = (window.SLAuth && SLAuth.token && SLAuth.token()) || localStorage.getItem('sl_jwt_token') || ''; if (t) headers.Authorization = 'Bearer ' + t; } catch (_) {}
      setLoading(true);
      if (live) live.textContent = 'Sending your message…';
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var timeout = ctrl ? setTimeout(function () { ctrl.abort(); }, 20000) : null;
      fetch('/api/contact', { method: 'POST', headers: headers, body: JSON.stringify(payload), signal: ctrl ? ctrl.signal : undefined })
        .then(function (r) { return r.text().then(function (txt) { var d = null; try { d = JSON.parse(txt); } catch (_) {} return { status: r.status, ok: r.ok, data: d || {} }; }); })
        .then(function (res) {
          setLoading(false);
          if (res.ok && res.data.ok) {
            resetHuman();
            showSuccess(payload, res.data);
            try { if (window.SLAnalytics) window.SLAnalytics.track('contact_form_submit', { topic: payload.topic }); } catch (_) {}
            return;
          }
          var mail = ' or email <a href="mailto:info@scenelink.app">info@scenelink.app</a>';
          if (res.data && (res.data.field === 'altcha' || res.data.code === 'CAPTCHA_UNAVAILABLE')) {
            resetHuman();
            if (res.data.field === 'altcha') { humanError(res.data.error || 'Please complete the spam check.'); return; }
            showAlert(esc(res.data.error)); return;
          }
          if (res.status === 429) showAlert('You’ve sent several messages in a short time. Please wait a few minutes and try again' + mail + '.');
          else if (res.status === 400 && res.data.field && $(res.data.field)) {
            var el = $(res.data.field);
            setError(el, res.data.error || 'Please check this field.'); el.focus();
          } else showAlert(esc(res.data.error || 'We couldn’t send your message.') + ' Please try again' + mail + '.');
        })
        .catch(function () {
          setLoading(false);
          showAlert('We couldn’t reach SceneLink. Check your connection and try again, or email <a href="mailto:info@scenelink.app">info@scenelink.app</a>. Your message is still here.');
        })
        .then(function () { if (timeout) clearTimeout(timeout); });
    });

    function showSuccess(payload, data) {
      form.hidden = true;
      $('contactSuccessMsg').textContent = data.email_confirmation
        ? 'Thanks, we got your message. We’ve sent a confirmation to ' + payload.email + ', and the team will reply by email.'
        : 'Thanks, we got your message. The team will reply by email to ' + payload.email + '.';
      var rows = [['Topic', TOPICS[payload.topic] || payload.subject], ['Reply to', payload.email]];
      if (data.reference) rows.push(['Reference', data.reference]);
      receipt.innerHTML = rows.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join('');
      success.hidden = false;
      try { success.focus({ preventScroll: true }); } catch (_) { success.focus(); }
      scrollToForm();
    }

    $('contactAgain').addEventListener('click', function () {
      form.reset(); success.hidden = true; form.hidden = false; clearAlert();
      ['topic', 'name', 'email', 'link', 'message'].forEach(function (id) { setError($(id), ''); });
      applyTopic(''); updateCount(); startedAt = Date.now(); resetHuman(); humanError('');
      topic.focus();
    });
  });
})();

/* FAQ search: filters questions and answers as you type; categories with no match hide. */
(function () {
  'use strict';
  function init() {
    var input = document.getElementById('slkFaqSearch'), list = document.getElementById('slkFaqList'), empty = document.getElementById('slkFaqEmpty');
    if (!input || !list) return;
    var items = Array.prototype.slice.call(list.querySelectorAll('.slk-faq-item'));
    var cats = Array.prototype.slice.call(list.querySelectorAll('.slk-faq-cat'));
    function norm(s) { return String(s || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim(); }
    function apply() {
      var q = norm(input.value), words = q ? q.split(' ') : [], shown = 0;
      items.forEach(function (item) {
        var text = norm(item.textContent);
        var match = words.every(function (w) { return text.indexOf(w) !== -1; });
        item.hidden = !match; if (match) shown++;
        if (q && match && words.length && norm(item.querySelector('summary').textContent).indexOf(q) === -1) item.open = true;
        if (!q) item.open = false;
      });
      cats.forEach(function (cat) {
        var next = cat.nextElementSibling, any = false;
        while (next && !next.classList.contains('slk-faq-cat')) { if (!next.hidden) any = true; next = next.nextElementSibling; }
        cat.hidden = !any;
      });
      if (empty) empty.hidden = shown !== 0;
    }
    input.addEventListener('input', apply);
    input.addEventListener('search', apply);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
