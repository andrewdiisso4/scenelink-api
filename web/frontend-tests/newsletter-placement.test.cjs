'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 30));

// The site-wide footer strip is the only email signup. Pages without any footer are app shells or
// token landing pages; forms listed here collect an email for an account or a message, not a newsletter.
const NO_FOOTER = new Set(['admin.html', 'map.html', 'messages.html', 'offline.html', 'newsletter-email.html']);
const NON_SIGNUP_EMAIL = {'admin.html': ['adminEmail'], 'business.html': ['bdTeamInviteForm', 'bzFormLogin', 'bzFormClaim', 'bzFormForgot'], 'contact.html': ['contactForm'], 'reset-password.html': ['requestForm']};
function htmlPages() {
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      if (entry.name.startsWith('.') || entry.name === 'components' || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.html')) out.push(path.relative(root, full));
    }
  })(root);
  return out.sort();
}

test('the footer strip is the only email signup, and every page with a footer has it', () => {
  const pages = htmlPages();
  assert(pages.length >= 35, 'checked ' + pages.length);
  for (const name of pages) {
    const doc = new JSDOM(read(name)).window.document;
    const outside = [...doc.querySelectorAll('[data-sl-newsletter], [data-sl-newsletter-placement], form[data-sl-newsletter-source], .sln')].filter(el => !el.closest('footer'));
    assert.deepEqual(outside.map(el => el.outerHTML.slice(0, 80)), [], name + ' has a newsletter signup outside the footer');
    const emailForms = [...doc.querySelectorAll('input[type="email"]')].filter(el => !el.closest('footer')).map(el => (el.closest('form') || {}).id || el.id);
    assert.deepEqual(emailForms, NON_SIGNUP_EMAIL[name] || [], name + ' has an email field outside the footer');
    if (NO_FOOTER.has(name)) { assert.equal(doc.querySelector('footer'), null, name); continue; }
    const strips = doc.querySelectorAll('footer .sln--footer form[data-sl-newsletter-source="footer"]');
    assert.equal(strips.length, 1, name + ' needs exactly one footer newsletter strip');
    assert.equal(doc.querySelectorAll('form[data-sl-newsletter]').length, 1, name);
    assert(/\/?js\/sl-newsletter-form\.js\?/.test(read(name)) || name === 'reset-password.html' || name === 'business-reset-password.html' || name === 'verify-email.html', name + ' loads the footer form script');
  }
  // Server-rendered venue and list pages reuse the same footer, strip included.
  const chrome = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../src/services/site-chrome.json'), 'utf8'));
  assert.deepEqual(Object.keys(chrome).filter(k => /footer/i.test(k)), ['footer']);
  assert.equal(new JSDOM(chrome.footer).window.document.querySelectorAll('.sln--footer form[data-sl-newsletter-source="footer"]').length, 1);
  for (const file of ['venue-html.js', 'list-html.js']) {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/services/' + file), 'utf8');
    assert(!/venueCompact|footerSlim|newsletter-placement/.test(src), file);
  }
  // No script injects a second signup: the dormant app-badge waitlist popup is not loaded anywhere.
  for (const name of pages) assert(!read(name).includes('sl-app-waitlist.js'), name);
  assert(!read('js/sl-bundle-7d-ui.js').includes('js/sl-app-waitlist.js'));
  assert(!/home-band|sln--band|sln--compact/.test(read('css/sl-footer.css')));
  assert(!/sl-phase8-newsletter/.test(read('css/sl-phase8-launch.css') + read('css/sl-design-system.css')));
  assert(!fs.existsSync(path.join(root, 'js/sl-newsletter.js')));
  assert(!read('js/venue-details.js').includes('subscribeNewsletter'));
  assert(!read('js/sl-phase8-completion.js').includes('function wireNewsletter'));
  const footerCss = read('css/sl-footer.css');
  assert(/grid-template-columns:\s*1fr 1fr/.test(footerCss));
  assert(/min-height:\s*44px/.test(footerCss));
});

test('the footer newsletter on a neighborhood page subscribes with source footer and does not reload', async () => {
  const dom = new JSDOM(read('neighborhoods/south-end.html'), {
    url: 'https://scenelink.test/neighborhoods/south-end.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const calls = [];
  dom.window.fetch = async (url, options) => {
    calls.push({url, body: JSON.parse(options.body)});
    return {ok: true, status: 202, text: async () => JSON.stringify({ok: true, message: 'If confirmation is needed, check your inbox for a link to join.'})};
  };
  try {
    dom.window.eval(read('js/sl-newsletter-form.js'));
    await tick();
    const form = dom.window.document.querySelector('footer form[data-sl-newsletter-source="footer"]');
    assert(form);
    const input = form.querySelector('input[type="email"]');
    input.value = 'not-an-email';
    form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}));
    await tick();
    assert.equal(calls.length, 0);
    assert.equal(dom.window.document.activeElement, input);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.match(form.querySelector('[data-sl-form-status]').textContent, /valid email/i);
    assert.equal(dom.window.location.search, '');

    let release;
    dom.window.fetch = (url, options) => new Promise(resolve => {
      calls.push({url, body: JSON.parse(options.body)});
      release = resolve;
    });
    input.value = 'southend@example.invalid';
    form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}));
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/newsletter/subscribe');
    assert.equal(calls[0].body.source, 'footer');
    assert.equal(calls[0].body.email, 'southend@example.invalid');
    assert.equal(calls[0].body.company_website, '');
    assert.equal(dom.window.location.search, '');
    assert.equal(dom.window.location.pathname, '/neighborhoods/south-end.html');
    assert.match(form.querySelector('button[type="submit"]').textContent, /Joining/);
    release({ok: true, status: 202, text: async () => JSON.stringify({ok: true, message: 'If confirmation is needed, check your inbox for a link to join.'})});
    await tick();
    const panel = form.querySelector('[data-sl-newsletter-success]');
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /Check your inbox to confirm/);
    assert.match(panel.textContent, /southend@example\.invalid/);
    assert.equal(form.querySelector('[data-sl-newsletter-fields]').hidden, true);
  } finally { dom.window.close(); }
});
