'use strict';
// Sitewide v1: Discover hub, reset-password request flow, contact FAQ + spam check, social shell consistency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tick = () => new Promise(r => setTimeout(r, 0));

async function resetDom(hash, respond) {
  const dom = new JSDOM(read('reset-password.html').replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://scenelink.app/reset-password' + hash, runScripts: 'outside-only' });
  const calls = [];
  dom.window.fetch = async (url, init) => { calls.push([url, init]); const r = respond(); return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body || {} }; };
  dom.window.eval(read('js/sl-reset-password.js'));
  if (dom.window.document.readyState === 'loading') await new Promise(r => dom.window.document.addEventListener('DOMContentLoaded', r));
  await tick();
  return { dom, calls, $: id => dom.window.document.getElementById(id) };
}
async function requestReset(t, email) {
  t.$('requestEmail').value = email;
  t.$('requestForm').dispatchEvent(new t.dom.window.Event('submit', { cancelable: true }));
  for (let i = 0; i < 5; i++) await tick();
}

test('reset-password with no or invalid token offers the email-a-link form, not a dead password form', async () => {
  for (const hash of ['', '#token=abc']) {
    const t = await resetDom(hash, () => ({ status: 202, body: { ok: true } }));
    await tick();
    assert.equal(t.$('resetForm').hidden, true, hash);
    assert.equal(t.$('requestForm').hidden, false, hash);
    assert.equal(t.$('accountTitle').textContent, 'Reset your password');
    assert.equal(t.calls.length, 0, 'nothing is posted until the member asks');
  }
});

test('request form posts to the real forgot-password route and reports 202, 429, 503 and bad input', async () => {
  let t = await resetDom('', () => ({ status: 202, body: { ok: true } }));
  await requestReset(t, 'not-an-email');
  assert.equal(t.calls.length, 0);
  assert.match(t.$('resetStatus').textContent, /Enter the email/);
  await requestReset(t, 'member@example.com');
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0][0], '/api/auth/forgot-password');
  assert.deepEqual(JSON.parse(t.calls[0][1].body), { email: 'member@example.com' });
  assert.equal(t.$('resetStatus').getAttribute('data-kind'), 'success');
  assert.match(t.$('resetStatus').textContent, /Check your inbox/);
  assert.equal(t.$('requestForm').hidden, true);
  t = await resetDom('', () => ({ status: 429 }));
  await requestReset(t, 'member@example.com');
  assert.match(t.$('resetStatus').textContent, /Too many/);
  assert.equal(t.$('requestSubmit').disabled, false);
  t = await resetDom('', () => ({ status: 503 }));
  await requestReset(t, 'member@example.com');
  assert.match(t.$('resetStatus').textContent, /temporarily unavailable/);
});

test('a valid token still shows the choose-a-new-password form', async () => {
  const t = await resetDom('#token=' + 'a'.repeat(64), () => ({ status: 200, body: { ok: true } }));
  await tick();
  assert.equal(t.$('resetForm').hidden, false);
  assert.equal(t.$('requestForm').hidden, true);
});

test('every link to /reset-password is a plain link (no dead token-less form promise)', () => {
  const pages = fs.readdirSync(root).filter(n => n.endsWith('.html'));
  let found = 0;
  for (const p of pages) for (const m of read(p).matchAll(/href="(\/reset-password[^"]*)"/g)) { found++; assert.match(m[1], /^\/reset-password(\.html)?$/, p); }
  assert.ok(found >= 1);
});

test('contact FAQ is searchable, accurate in shape, and its FAQPage data matches the visible questions', () => {
  const html = read('contact.html');
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const ld = [...doc.querySelectorAll('script[type="application/ld+json"]')].map(s => JSON.parse(s.textContent)).find(j => j['@type'] === 'FAQPage');
  assert.ok(ld, 'FAQPage structured data present');
  const items = doc.querySelectorAll('#slkFaqList details');
  assert.ok(items.length >= 12);
  assert.equal(ld.mainEntity.length, items.length);
  assert.ok(doc.getElementById('slkFaqSearch'));
  assert.ok(doc.querySelector('#slkFaqList a[href="/reset-password"]'));
  const text = doc.getElementById('slkFaqList').textContent;
  assert.match(text, /Not yet verified/);
  assert.match(text, /doesn’t make reservations or sell tickets/);
});

test('contact form carries the self-hosted spam check (no CDN, no reCAPTCHA)', () => {
  const html = read('contact.html');
  assert.match(html, /<altcha-widget[^>]+challengeurl="\/api\/contact\/challenge"/);
  assert.match(html, /src="\/vendor\/altcha\/altcha\.umd\.js/);
  assert.doesNotMatch(html, /recaptcha|hcaptcha|cdn\.jsdelivr|unpkg\.com/i);
  assert.ok(fs.existsSync(path.join(root, 'vendor/altcha/worker.js')));
  assert.ok(fs.existsSync(path.join(root, 'vendor/altcha/LICENSE.txt')));
});

test('Discover picks City of Boston spots with credited photos only and never calls /api/photo', () => {
  const src = read('js/sl-discover.js');
  assert.doesNotMatch(src, /\/api\/photo/);
  const dom = new JSDOM(read('discover.html').replace(/<script[\s\S]*?<\/script>/gi, ''), { runScripts: 'outside-only', url: 'https://scenelink.app/discover' });
  dom.window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ venues: [] }) });
  dom.window.SLVenueData = { licensedPhoto: v => (v.photo ? { url: v.photo, street_view: v.sv } : null), normalize: v => v };
  dom.window.eval(read('js/sl-boston.js'));dom.window.eval(src);
  const { pickSpots, isCityOfBoston } = dom.window.SLDiscover;
  assert.equal(isCityOfBoston({ city: 'Boston', neighborhood: 'North End' }), true);
  assert.equal(isCityOfBoston({ city: 'Cambridge', neighborhood: 'Kendall Square' }), false);
  assert.equal(isCityOfBoston({ city: 'Boston', neighborhood: 'Somerville' }), false);
  const v = (id, extra) => Object.assign({ id, slug: id, name: id, city: 'Boston', neighborhood: 'Seaport', photo: '/p/' + id + '.jpg' }, extra);
  const picked = Array.from(pickSpots([[v('a'), v('b', { photo: null }), v('c', { city: 'Brookline' }), v('d', { sv: true }), v('e')]], 8), r => r.v.id);
  assert.deepEqual(picked, ['a', 'e', 'd'], 'no photo / outside Boston are dropped; street-level photos rank last');
});

test('Discover page is one real-data hub: spots, events, neighborhoods, one reviews section', () => {
  const doc = new JSDOM(read('discover.html')).window.document;
  for (const id of ['sldSpots', 'sldEvents', 'sldNeighborhoods', 'sldReviews', 'sldRoles', 'sldNeighborhood', 'sldEmpty']) assert.ok(doc.getElementById(id), id);
  assert.equal(doc.querySelectorAll('#sldReviews').length, 1);
  for (const img of doc.querySelectorAll('#sldNeighborhoods img')) assert.match(img.getAttribute('src'), /^\/images\/neighborhoods\//);
});

test('social tabs share one tab bar, one shell stylesheet and keep the deep links', () => {
  const pages = ['social-feed.html', 'messages.html', 'profile.html'];
  const navs = pages.map(p => {
    const doc = new JSDOM(read(p)).window.document;
    const nav = doc.querySelector('nav.sl-community-nav');
    assert.ok(nav, p);
    const links = [...nav.querySelectorAll('a')];
    links.forEach(a => assert.ok(a.querySelector('svg'), p + ' tab icon'));
    const sheets = [...doc.querySelectorAll('link[rel="stylesheet"]')].map(l => l.getAttribute('href'));
    const shell = sheets.findIndex(h => /sl-social-shell\.css/.test(h));
    assert.ok(shell >= 0, p + ' loads the social shell');
    const v2 = sheets.findIndex(h => /sl-social-v2\.css/.test(h)), ws = sheets.findIndex(h => /sl-social-workspace\.css/.test(h));
    assert.ok(shell > v2 && shell > ws, p + ' shell overrides the older social sheets');
    assert.ok(/sl-design-system\.css/.test(sheets[sheets.length - 1]), p + ' design system stays last');
    return links.map(a => a.getAttribute('href') + '|' + a.dataset.slWorkspace).join(',');
  });
  assert.equal(new Set(navs).size, 1, 'identical tab links on every social page');
  assert.match(navs[0], /\/profile#friends\|friends/);
  const profile = read('js/sl-social-profile.js');
  assert.match(profile, /\['profile','friends','settings'\]/);
  assert.match(profile, /hashchange/);
  assert.match(profile, /'Add friend'/);
  assert.match(profile, /'Block'[^\n]*pf-block-btn/);
  const css = read('css/sl-social-shell.css');
  assert.match(css, /data-view=settings\],\[data-view=friends\]\) \.pf-hero,/, 'Friends and Settings drop the empty profile strip');
  assert.match(css, /position: sticky !important/);
  const msgs = read('js/sl-social-messages.js');
  assert.doesNotMatch(msgs, /YOUR PEOPLE, YOUR PLANS/);
  assert.match(msgs, /data-start-new/);
  assert.match(msgs, /<details class="slm-capabilities">/);
});
