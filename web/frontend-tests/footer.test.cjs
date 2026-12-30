'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const pages = [...fs.readdirSync(root).filter(n => n.endsWith('.html')), ...fs.readdirSync(path.join(root, 'neighborhoods')).map(n => 'neighborhoods/' + n)];
const NONE = new Set(['admin.html', 'map.html', 'messages.html', 'offline.html', 'newsletter-email.html']);
const COMPACT = new Set(['reset-password.html', 'verify-email.html', 'business-reset-password.html', '404.html', 'login.html', 'signup.html']);
const footerOf = name => new JSDOM(read(name)).window.document.querySelectorAll('footer.sl-footer');

test('every public page carries exactly one shared footer; app shells carry none', () => {
  for (const name of pages) {
    const found = footerOf(name);
    if (NONE.has(name)) { assert.equal(found.length, 0, name); continue; }
    assert.equal(found.length, 1, name);
    assert.equal(found[0].dataset.slFooter, COMPACT.has(name) ? 'compact' : 'full', name);
    assert.match(read(name), /css\/sl-footer\.css\?v=/, name);
    assert.match(read(name), /js\/sl-footer\.js\?v=/, name);
    assert.equal(new JSDOM(read(name)).window.document.querySelectorAll('footer').length, 1, name + ' has a legacy footer');
  }
});

test('every full footer is identical and carries the newsletter strip, so a page does not invent its own footer', () => {
  const groups = new Map();
  for (const name of pages.filter(n => !NONE.has(n) && !COMPACT.has(n))) {
    const footer = footerOf(name)[0];
    const key = footer.dataset.slFooterNewsletter || 'baseline';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(footer.outerHTML);
  }
  assert.deepEqual([...groups.keys()], ['strip'], 'every full footer carries the newsletter strip');
  assert(groups.get('strip').length >= 20);
  for (const [key, html] of groups) assert.equal(new Set(html).size, 1, key);
});

test('footer content: no Beta, no Press & Media, no Ask AI Concierge; Boston label and copyright present', () => {
  for (const name of pages.filter(n => !NONE.has(n))) {
    const f = footerOf(name)[0], text = f.textContent;
    assert.doesNotMatch(text, /beta/i, name);
    assert.doesNotMatch(text, /press/i, name);
    assert.doesNotMatch(text, /ask ai|concierge/i, name);
    assert.equal(f.querySelector('[data-sl-concierge]'), null, name);
    assert.match(text, /© 2026 SceneLink/, name);
    assert.match(text, /Boston, MA/, name);
  }
  const f = footerOf('index.html')[0];
  assert.deepEqual([...f.querySelectorAll('.slf-col h3')].map(h => h.textContent), ['Discover', 'Plan', 'Company', 'Business', 'Legal']);
  assert.equal([...f.querySelectorAll('a')].find(a => /plan builder/i.test(a.textContent)).textContent, 'Plan Builder');
});

test('every footer link resolves to a real page, redirect or anchor (no 404s)', () => {
  const redirects = read('_redirects').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.trim().split(/\s+/));
  const sources = new Map(redirects.map(r => [r[0], r]));
  const seen = new Set();
  for (const name of pages.filter(n => !NONE.has(n))) {
    for (const a of footerOf(name)[0].querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^https:\/\//.test(href) || href === '#top') continue;
      const [p, hash] = href.split('#');
      const target = p === '/' ? 'index.html' : (sources.get(p)?.[1] || p).replace(/^\//, '');
      const file = fs.existsSync(path.join(root, target)) ? target : (fs.existsSync(path.join(root, target + '.html')) ? target + '.html' : null);
      assert(file, name + ' links to ' + href + ' which does not resolve');
      assert.notEqual(sources.get(p)?.[2], '404', href);
      if (hash) assert(read(file).includes('id="' + hash + '"'), href + ' anchor missing');
      seen.add(href);
    }
  }
  for (const must of ['/explore', '/nightlife', '/tonight', '/events', '/map', '/neighborhoods', '/my-lists', '/plan-with-friends', '/about', '/contact', '/business', '/privacy', '/terms']) assert(seen.has(must), must);
});

test('social links are only the published accounts and open safely', () => {
  const links = [...footerOf('index.html')[0].querySelectorAll('.footer-social-icons a')];
  assert.deepEqual(links.map(a => a.getAttribute('aria-label')), ['Instagram', 'Facebook', 'YouTube']);
  assert.deepEqual(links.map(a => a.getAttribute('href')), ['https://www.instagram.com/scenelink.app/', 'https://www.facebook.com/share/1MvZJkyhtM/', 'https://www.youtube.com/@scenelinkapp']);
  for (const a of links) { assert.match(a.href, /^https:\/\//); assert.equal(a.rel, 'noopener noreferrer'); assert.equal(a.target, '_blank'); assert.doesNotMatch(a.href, /[?&](utm_|si=|mibextid|fqnt)/); }
});

test('X is gone from every footer and the contact page socials match the footer', () => {
  const pages = fs.readdirSync(root).filter(x => x.endsWith('.html')).concat(fs.readdirSync(path.join(root, 'neighborhoods')).filter(x => x.endsWith('.html')).map(x => 'neighborhoods/' + x));
  for (const f of pages) for (const foot of read(f).match(/<footer\b[^>]*>[\s\S]*?<\/footer>/g) || []) assert.doesNotMatch(foot, /x\.com|twitter\.com/i, f);
  const contact = read('contact.html');
  const big = [...contact.matchAll(/<a href="(https:\/\/[^"]+)"[^>]*class="social-link-large"/g)].map(m => m[1]);
  assert.deepEqual(big, ['https://www.instagram.com/scenelink.app/', 'https://www.facebook.com/share/1MvZJkyhtM/', 'https://www.youtube.com/@scenelinkapp']);
});

test('press page is gone, redirects to About, and is not in the sitemap', () => {
  assert.equal(fs.existsSync(path.join(root, 'press.html')), false);
  assert.match(read('_redirects'), /^\/press\s+\/about\.html\s+301$/m);
  assert.match(read('_redirects'), /^\/press\.html\s+\/about\.html\s+301$/m);
  assert.doesNotMatch(read('sitemap-pages.xml'), /press/i);
  assert.doesNotMatch(read('js/consistent-header.js'), /#press/);
});

function newsletter(responder) {
  const dom = new JSDOM(read('index.html'), {url: 'https://scenelink.test/', runScripts: 'outside-only', pretendToBeVisual: true});
  const calls = [];
  dom.window.fetch = async (url, options) => { calls.push({url, body: JSON.parse(options.body)}); return responder(calls.length); };
  dom.window.eval(read('js/sl-newsletter-form.js'));
  return {dom, calls, form: dom.window.document.querySelector('footer form[data-sl-newsletter]'), ready: tick()};
}
const reply = (status, body) => ({ok: status < 400, status, json: async () => body, headers: {get: () => 'application/json'}, text: async () => JSON.stringify(body)});
const tick = () => new Promise(r => setTimeout(r, 30));
async function submit(h, email) {
  await h.ready;
  h.form.elements.email.value = email;
  h.form.dispatchEvent(new h.dom.window.Event('submit', {bubbles: true, cancelable: true}));
  await tick();
  return h.form.querySelector('[data-sl-form-status]').textContent;
}

test('newsletter: honeypot is hidden from people and sent to the API; success, duplicate, invalid, limit and outage messages all show', async () => {
  const hp = newsletter(() => reply(202, {ok: true, message: 'If confirmation is needed, check your inbox for a link to join.'}));
  try {
    const field = hp.form.elements.company_website;
    assert(field && field.tabIndex === -1 && field.closest('[aria-hidden="true"]'));
    assert.match(await submit(hp, 'fixture@example.invalid'), /check your inbox/i);
    assert.equal(hp.calls[0].url, '/api/newsletter/subscribe');
    assert.equal(hp.calls[0].body.company_website, '');
    assert.equal(hp.calls[0].body.source, 'footer');
    // duplicate / already subscribed receives the same neutral 202 text by design (no address enumeration)
    assert.match(await submit(hp, 'fixture@example.invalid'), /check your inbox/i);
  } finally { hp.dom.window.close(); }
  for (const [status, body, pattern] of [
    [400, {error: 'Enter a valid email address.'}, /valid email/i],
    [429, {error: 'Too many signup attempts. Please wait a few minutes and try again.'}, /too many signup attempts/i],
    [503, {error: 'Email signup is temporarily unavailable. Please try again later.'}, /temporarily unavailable/i]]) {
    const h = newsletter(() => reply(status, body));
    try { assert.match(await submit(h, 'fixture@example.invalid'), pattern); assert.equal(h.form.elements.email.value, 'fixture@example.invalid'); } finally { h.dom.window.close(); }
  }
  const down = newsletter(() => { throw new Error('offline'); });
  try { assert.match(await submit(down, 'fixture@example.invalid'), /could not|try again|not confirmed|offline/i); } finally { down.dom.window.close(); }
});

test('footer link columns stay open on phones and desktops so the mobile layout is a link grid', async () => {
  for (const small of [true, false]) {
    const dom = new JSDOM(read('index.html'), {url: 'https://scenelink.test/', runScripts: 'outside-only'});
    dom.window.matchMedia = q => ({matches: /max-width/.test(q) ? small : false, addEventListener() {}, addListener() {}});
    dom.window.eval(read('js/sl-footer.js'));
    await tick();
    const cols = [...dom.window.document.querySelectorAll('.slf-col')];
    assert.equal(cols.length, 5);
    assert(cols.every(c => c.open), 'small=' + small);
    const summary = cols[0].querySelector('summary');
    assert.equal(summary.querySelector('h3').textContent, 'Discover');
    summary.dispatchEvent(new dom.window.MouseEvent('click', {bubbles: true, cancelable: true}));
    assert.equal(cols[0].open, true);
    dom.window.close();
  }
});
