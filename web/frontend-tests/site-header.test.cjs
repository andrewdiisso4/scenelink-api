'use strict';
// One shared site header (web/frontend-tools/header.py) on every page, plus the
// server-rendered venue pages: full logo, four primary destinations, More menu,
// search, Concierge, and the account controls. DOM checks run in jsdom.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const pages = [...fs.readdirSync(root).filter(f => f.endsWith('.html')), ...fs.readdirSync(path.join(root, 'neighborhoods')).map(f => 'neighborhoods/' + f)]
  .filter(f => !['offline.html', 'newsletter-email.html'].includes(f));
const venueHtml = require('../../src/services/venue-html');
const TAG = 'connected-20270102-launch-complete';

function boot(file, url, {signedIn = false, admin = false} = {}) {
  const dom = new JSDOM(read(file), {url: url || 'https://scenelink.test/' + file.replace(/\.html$/, ''), runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window;
  if (signedIn) {
    w.localStorage.setItem('sl_jwt_token', 'test-token');
    w.localStorage.setItem('sl_user', JSON.stringify({id: 'u1', username: 'casey', display_name: 'Casey Rivera', role: admin ? 'admin' : 'user'}));
  }
  w.eval(read('js/sl-header-boot.js'));
  w.eval(read('js/sl-header.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return dom;
}
const click = (w, el) => el.dispatchEvent(new w.MouseEvent('click', {bubbles: true}));
const key = (w, el, k) => el.dispatchEvent(new w.KeyboardEvent('keydown', {key: k, bubbles: true}));

test('every page carries exactly one shared header, its boot script, stylesheet and behaviour', () => {
  assert(pages.length >= 30);
  for (const file of pages) {
    const html = read(file);
    assert.equal((html.match(/id="slHeader"/g) || []).length, 1, file);
    assert.equal((html.match(/id="slhDrawer"/g) || []).length, 1, file);
    assert(html.includes('<script src="/js/sl-header-boot.js?v=' + TAG + '"><\/script>'), file + ' boot');
    assert(html.includes('css/sl-header.css?v=' + TAG), file + ' css');
    assert(html.includes('js/sl-header.js?v=' + TAG), file + ' js');
    assert.doesNotMatch(html, /<header class="(header-enhanced|sl-phase8-nav|slm-header)"|<div class="sl-explore-header sl-unified-nav"/, file + ' still has a legacy header');
  }
});

test('Explore and Nightlife keep their Map/List switch inside the shared header', () => {
  for (const file of ['explore.html', 'nightlife.html']) {
    const d = new JSDOM(read(file));
    const tools = d.window.document.querySelector('#slHeader .slh-tools');
    assert(tools && tools.querySelector('[data-view="map"]') && tools.querySelector('[data-view="list"]'), file);
    d.window.close();
  }
});

test('server-rendered venue pages use the same shared header with the release asset tag', () => {
  const html = venueHtml.renderVenuePage({id: 'v1', slug: 'photo-bar', name: 'Photo Bar', type: 'bar', neighborhood: 'South End', city: 'Boston'});
  assert.equal((html.match(/id="slHeader"/g) || []).length, 1);
  assert(html.includes('sl-header-boot.js?v=' + TAG));
  assert(html.includes('sl-header.js?v=' + TAG));
  assert(html.includes('css/sl-header.css?v=' + TAG));
  assert.doesNotMatch(html, /slv-header/);
  assert.match(html, /id="slvBackMap"/);
});

test('the logo is the full vector wordmark and is never cropped', () => {
  const svg = read('images/brand/scenelink-wordmark.svg');
  assert.match(svg, /^<svg[^>]*viewBox="40 -782 4968 796"/);
  const d = boot('index.html');
  const img = d.window.document.querySelector('#slHeader .slh-wordmark');
  assert.equal(img.getAttribute('src'), '/images/brand/scenelink-wordmark.svg');
  assert.equal(img.getAttribute('alt'), 'SceneLink');
  const css = read('css/sl-header.css');
  assert.match(css, /\.slh-wordmark\{[^}]*aspect-ratio:4968\/796/);
  assert.match(css, /\.slh-wordmark\{[^}]*object-fit:contain/);
  d.window.close();
});

test('primary navigation is Explore, Map, Tonight, Social plus More, and every link is a real route', () => {
  const d = boot('index.html');
  const doc = d.window.document;
  const labels = [...doc.querySelectorAll('#slHeader .slh-links > li > a, #slHeader .slh-links > li > button')].map(a => a.textContent.trim());
  assert.deepEqual(labels, ['Explore', 'Map', 'Tonight', 'Social', 'More']);
  const redirects = read('_redirects');
  const hrefs = new Set([...doc.querySelectorAll('#slHeader a[href], #slhDrawer a[href]')].map(a => a.getAttribute('href').split('#')[0]));
  for (const href of hrefs) {
    if (!href.startsWith('/')) continue;
    const file = href === '/' ? 'index.html' : href.replace(/^\//, '') + '.html';
    const ok = fs.existsSync(path.join(root, file)) || redirects.split('\n').some(line => line.trim().split(/\s+/)[0] === href);
    assert(ok, 'route exists: ' + href);
  }
  for (const href of ['/discover', '/nightlife', '/events', '/neighborhoods', '/plan-with-friends', '/my-lists']) {
    assert(doc.querySelector('#slhMoreMenu a[href="' + href + '"]'), 'More menu links ' + href);
    assert(doc.querySelector('#slhDrawer a[href="' + href + '"]'), 'drawer links ' + href);
  }
  d.window.close();
});

test('the current page is marked active, and More is marked when one of its pages is open', () => {
  for (const [file, url, expected] of [
    ['map.html', 'https://scenelink.test/map', '/map'],
    ['tonight.html', 'https://scenelink.test/tonight', '/tonight'],
    ['social-feed.html', 'https://scenelink.test/social-feed', '/social-feed'],
    ['events.html', 'https://scenelink.test/events', '/events'],
  ]) {
    const d = boot(file, url);
    const doc = d.window.document;
    const current = [...doc.querySelectorAll('#slHeader [aria-current="page"]')].map(a => a.getAttribute('data-slh-nav') || a.getAttribute('href'));
    assert(current.includes(expected), file + ' marks ' + expected + ' (got ' + current.join(',') + ')');
    if (expected === '/events') assert(doc.getElementById('slhMoreBtn').classList.contains('is-active'), 'More is active on Events');
    d.window.close();
  }
});

test('signed out: one Sign in pill, no bell or avatar; signed in: avatar menu with profile, lists, settings, log out', () => {
  const guest = boot('index.html');
  const g = guest.window.document.getElementById('slHeader');
  assert.equal(g.getAttribute('data-slh-auth'), 'out');
  assert.equal(g.querySelector('[data-slh-signin]').textContent.trim(), 'Sign in');
  assert.equal(g.querySelector('[data-slh-account]').hidden, true);
  assert.equal(g.querySelector('[data-slh-bell]').hidden, true);
  assert.doesNotMatch(read('index.html'), /Log in \/ Sign up/);
  guest.window.close();

  const member = boot('index.html', null, {signedIn: true});
  const m = member.window.document.getElementById('slHeader');
  assert.equal(m.getAttribute('data-slh-auth'), 'in', 'boot script marks the stored session before paint');
  assert.equal(m.querySelector('[data-slh-account]').hidden, false);
  assert.equal(m.querySelector('[data-slh-bell]').hidden, false);
  assert.equal(m.querySelector('[data-slh-signin]').hidden, true);
  assert.equal(m.querySelector('#slhAccountBtn [data-slh-avatar]').textContent, 'CR');
  const items = [...m.querySelectorAll('#slhAccountMenu [role="menuitem"]')].map(a => a.textContent.trim());
  for (const label of ['Profile', 'Messages', 'My Lists', 'My Plans', 'Settings', 'Log out']) assert(items.some(t => t.startsWith(label)), label);
  assert.equal(m.querySelector('#slhAccountMenu [data-slh-admin]').hidden, true, 'no admin entry for members');
  const btn = m.querySelector('#slhAccountBtn');
  assert.equal(btn.getAttribute('aria-haspopup'), 'true');
  click(member.window, btn);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(member.window.document.getElementById('slhAccountMenu').hidden, false);
  key(member.window, member.window.document, 'Escape');
  assert.equal(member.window.document.getElementById('slhAccountMenu').hidden, true);
  member.window.close();

  const admin = boot('index.html', null, {signedIn: true, admin: true});
  const a = admin.window.document.getElementById('slHeader');
  assert.equal(a.querySelector('#slhAccountMenu [data-slh-admin]').hidden, false);
  assert.match(a.querySelector('#slhAccountBtn').getAttribute('aria-label'), /admin/);
  admin.window.close();
});

test('signing out later in the page updates the header (no stale signed-in or signed-out state)', () => {
  const d = boot('profile.html', 'https://scenelink.test/profile', {signedIn: true});
  const w = d.window, h = w.document.getElementById('slHeader');
  assert.equal(h.getAttribute('data-slh-auth'), 'in');
  w.localStorage.removeItem('sl_jwt_token');
  w.localStorage.removeItem('sl_user');
  w.dispatchEvent(new w.CustomEvent('sl-auth-changed', {detail: {authed: false}}));
  assert.equal(h.getAttribute('data-slh-auth'), 'out');
  assert.equal(h.querySelector('[data-slh-account]').hidden, true);
  assert.equal(h.querySelector('[data-slh-signin]').hidden, false);
  w.close();
});

test('mobile menu opens as a modal drawer, closes on Escape, and keeps the safe areas', () => {
  const d = boot('index.html');
  const w = d.window, doc = w.document;
  const opener = doc.querySelector('#slHeader [data-slh-menu]');
  assert.equal(opener.getAttribute('aria-controls'), 'slhDrawer');
  click(w, opener);
  const drawer = doc.getElementById('slhDrawer');
  assert.equal(drawer.hidden, false);
  assert.equal(drawer.getAttribute('aria-modal'), 'true');
  assert.equal(opener.getAttribute('aria-expanded'), 'true');
  assert(doc.documentElement.classList.contains('slh-lock'));
  key(w, drawer, 'Escape');
  assert.equal(opener.getAttribute('aria-expanded'), 'false');
  assert(!doc.documentElement.classList.contains('slh-lock'));
  const css = read('css/sl-header.css');
  assert.match(css, /env\(safe-area-inset-top,0px\)/);
  assert.match(css, /env\(safe-area-inset-bottom,0px\)/);
  assert.match(css, /height:100dvh/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /:focus-visible/);
  w.close();
});

test('More menu is a keyboard menu button', () => {
  const d = boot('index.html');
  const w = d.window, doc = w.document;
  const btn = doc.getElementById('slhMoreBtn');
  assert.equal(btn.getAttribute('aria-controls'), 'slhMoreMenu');
  key(w, btn, 'ArrowDown');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement.getAttribute('href'), '/discover');
  key(w, doc.getElementById('slhMoreMenu'), 'ArrowDown');
  assert.equal(doc.activeElement.getAttribute('href'), '/nightlife');
  w.close();
});

test('a signed-in business session is recognized on the dashboard, not shown as Sign in', () => {
  const d = new JSDOM(read('business.html'), {url: 'https://scenelink.test/business-dashboard', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = d.window;
  w.localStorage.setItem('sl_biz_token', 'biz-token');
  w.SLBizAccess = { user: () => ({ venue_name: 'El Pelon', email: 'owner@example.test' }) };
  w.eval(read('js/sl-header-boot.js'));
  w.eval(read('js/sl-header.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const header = w.document.getElementById('slHeader');
  assert.equal(header.getAttribute('data-slh-auth'), 'in');
  assert.equal(w.document.querySelector('[data-slh-signin]').hidden, true);
  assert.match(w.document.querySelector('[data-slh-name]').textContent, /El Pelon/);
  w.close();
});

test('home hero shows the live visible venue count with a sensible fallback', () => {
  const html = read('index.html');
  assert.match(html, /data-sl-proof="venues">—</);
  assert.doesNotMatch(html, /6,500\+|6,973/);
  const js = read('js/sl-phase8-completion.js');
  assert.match(js, /api\('\/venues\?limit=1'\)/);
  const route = fs.readFileSync(path.resolve(__dirname, '../../src/routes/neighborhoods.js'), 'utf8');
  assert.match(route, /hidden_at: columns\.has\('hidden_at'\)/);
});
