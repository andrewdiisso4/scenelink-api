/**
 * SceneLink newsletter forms.
 * One owner for every [data-sl-newsletter] form: no page reload, no browser
 * validity tooltip, inline sending / success / error states.
 */
(function () {
  'use strict';
  var API_BASE = (window.SL_CONFIG && window.SL_CONFIG.API_BASE_URL) || '/api';
  var EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i;

  function forms() {
    return Array.prototype.slice.call(document.querySelectorAll('form[data-sl-newsletter="1"], form[data-sl-newsletter]'));
  }
  function setStatus(form, msg, ok) {
    var status = form.querySelector('[data-sl-form-status]');
    if (!status) return;
    status.hidden = false;
    status.textContent = msg || '';
    status.classList.toggle('is-ok', ok === true);
    status.classList.toggle('is-error', ok === false);
  }
  function validEmail(value) {
    return !!value && value.length <= 254 && EMAIL.test(value);
  }
  async function subscribe(body) {
    var res = await fetch(API_BASE + '/newsletter/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit'
    });
    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!res.ok) {
      var err = new Error((data && data.error) || ('HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  }
  function wire(form) {
    if (form.__slNewsletter) return;
    form.__slNewsletter = true;
    var pending = false;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (pending) return;
      var input = form.querySelector('input[type="email"], input[name="email"]');
      if (!input) return;
      var email = input.value.trim();
      if (!validEmail(email)) {
        input.setAttribute('aria-invalid', 'true');
        setStatus(form, 'Enter a valid email address.', false);
        input.focus();
        return;
      }
      input.removeAttribute('aria-invalid');
      var fields = form.querySelector('[data-sl-newsletter-fields]');
      var panel = form.querySelector('[data-sl-newsletter-success]');
      if (fields) fields.hidden = false;
      if (panel) panel.hidden = true;
      var btn = form.querySelector('button[type="submit"], button:not([type])');
      var old = btn && btn.innerHTML;
      var trap = form.elements && form.elements.company_website ? form.elements.company_website.value : '';
      var source = form.getAttribute('data-sl-newsletter-source') || 'footer';
      pending = true;
      form.setAttribute('aria-busy', 'true');
      setStatus(form, 'Joining…', true);
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="sln-spinner" aria-hidden="true"></span> Joining…';
      }
      subscribe({ email: email, company_website: trap, source: source }).then(function (result) {
        if (!result || result.ok !== true) throw new Error('Your subscription was not confirmed. Please try again.');
        var message = result.message || 'If confirmation is needed, check your inbox for a link to join.';
        setStatus(form, message, true);
        if (input.value.trim() === email) {
          input.value = '';
          var shown = form.querySelector('[data-sl-newsletter-success-email]');
          if (shown) shown.textContent = email;
          if (fields) fields.hidden = true;
          if (panel) {
            panel.hidden = false;
            if (panel.focus) panel.focus();
          }
        }
      }).catch(function (err) {
        setStatus(form, (err && err.message) || 'We could not confirm your subscription. Your email is still here so you can try again.', false);
      }).then(function () {
        pending = false;
        form.removeAttribute('aria-busy');
        if (btn) { btn.disabled = false; btn.innerHTML = old || 'Join the list'; }
      });
    });
  }
  function boot() { forms().forEach(wire); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
