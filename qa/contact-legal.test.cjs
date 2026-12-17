'use strict';
// Contact form: server validation, spam protection, storage and email forwarding (mail transport mocked),
// plus the redesigned Contact page contract and the December 2026 tab-title rules.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

// Minimal tag helpers so the root test suite (which has no jsdom) can inspect the static pages.
const tags = (html, name) => [...html.matchAll(new RegExp('<' + name + '\\b[^>]*>', 'g'))].map(m => m[0]);
const attr = (tag, name) => { const q = String.fromCharCode(39); const re = new RegExp('\\s' + name + '(?:=(?:"([^"]*)"|' + q + '([^' + q + ']*)' + q + '|([^\\s>]*)))?'); const m = re.exec(tag); return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null; };
const byId = (html, id) => (new RegExp('<[a-zA-Z][^>]*\\sid="' + id + '"[^>]*>').exec(html) || [])[0] || '';
const textOf = (html, cls) => { const m = new RegExp('<(\\w+)[^>]*class="' + cls + '"[^>]*>([\\s\\S]*?)<\\/\\1>').exec(html); return m ? m[2].replace(/<[^>]+>/g, '') : ''; };
const inner = (html, tag, cls) => { const m = new RegExp('<' + tag + '[^>]*class="' + cls + '"[^>]*>([\\s\\S]*?)<\\/' + tag + '>').exec(html); return m ? m[1] : ''; };

process.env.EMAIL_PROVIDER = 'disabled';
process.env.CONTACT_CAPTCHA_HMAC_KEY = 'contact-legal-test-captcha-key-0123456789';
const captcha = require('../src/services/contact-captcha');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'contact-legal-test-secret-0123456789abcdef';
const mailer = require('../src/services/mailer');
const pool = require('../src/config/database');

// In-memory stand-in for contact_messages. No database connection is opened.
const rows = [];
pool.query = async (sql, params) => {
  if (/CREATE TABLE IF NOT EXISTS contact_messages/.test(sql)) return { rows: [] };
  if (/INSERT INTO contact_messages/.test(sql)) {
    const row = { id: 'abcdef12-3456-4789-8abc-def012345678', created_at: new Date() };
    rows.push({ name: params[0], email: params[1], subject: params[2], message: params[3], source: params[4], user_id: params[5], id: row.id });
    return { rows: [row] };
  }
  throw new Error('unexpected query: ' + sql);
};
const sends = [];
let mailReady = true;
mailer.sendMail = async (opts) => { sends.push(opts); return { ok: true }; };
mailer.isReady = () => mailReady;

const contact = require('../src/routes/contact');
let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/contact', contact);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise(r => server.close(r)));
beforeEach(() => { rows.length = 0; sends.length = 0; mailReady = true; });

const post = (body) => fetch(base + '/api/contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify('altcha' in body ? body : { ...body, altcha: captcha.solveForTests(captcha.createChallenge({ maxNumber: 2000 })) }) })
  .then(async r => ({ status: r.status, data: await r.json() }));
const OLD = Date.now() - 60000;

test('valid business claim is stored with topic details and forwarded to the SceneLink inbox', async () => {
  const r = await post({ name: '  Casey Owner ', email: 'Casey@Example.Invalid', topic: 'business', venue: '29 Bistro Pho X Thai', business_role: 'Owner', message: 'I would like to claim my venue listing.', form_started_at: OLD });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.reference, 'SL-ABCDEF12');
  assert.equal(r.data.email_confirmation, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Casey Owner');
  assert.equal(rows[0].email, 'casey@example.invalid');
  assert.equal(rows[0].subject, 'Business / claim a venue');
  assert.match(rows[0].message, /^Topic: Business \/ claim a venue\nVenue: 29 Bistro Pho X Thai\nRole: Owner\n\nI would like/);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sends.length, 2, 'admin forward + sender acknowledgement');
  assert.equal(sends[0].to, mailer.CONTACT_FORWARD_TO);
  assert.equal(sends[0].replyTo, 'casey@example.invalid');
  assert.equal(sends[1].to, 'casey@example.invalid');
});

test('privacy request and report details are kept in the stored message', async () => {
  await post({ name: 'Pat', email: 'pat@example.invalid', topic: 'privacy', privacy_request: 'Access or copy of my data', message: 'Please send me a copy of my data.', form_started_at: OLD });
  await post({ name: 'Sam', email: 'sam@example.invalid', topic: 'report', link: 'https://scenelink.app/social-feed', message: 'This post is spam, please review.', form_started_at: OLD });
  assert.match(rows[0].message, /Privacy request: Access or copy of my data/);
  assert.equal(rows[0].subject, 'Privacy request');
  assert.match(rows[1].message, /Link: https:\/\/scenelink\.app\/social-feed/);
});

test('legacy submissions without a topic still work and keep their subject', async () => {
  const r = await post({ name: 'Legacy User', email: 'legacy@example.invalid', subject: 'Technical Support', message: 'Old client message' });
  assert.equal(r.status, 200);
  assert.equal(rows[0].subject, 'Technical Support');
  assert.equal(rows[0].message, 'Old client message');
});

test('invalid input is rejected with the field name and nothing is stored', async () => {
  for (const [body, field] of [
    [{ name: 'A', email: 'a@example.invalid', message: 'hello there' }, 'name'],
    [{ name: 'Ann', email: 'not-an-email', message: 'hello there' }, 'email'],
    [{ name: 'Ann', email: 'a@example.invalid', message: 'hi' }, 'message'],
    [{ name: 'Ann', email: 'a@example.invalid', topic: 'sales', message: 'hello there' }, 'topic'],
    [{ name: 'Ann', email: 'a@example.invalid', topic: 'report', link: 'javascript:alert(1)', message: 'hello there' }, 'link'],
    [{ name: 'Ann', email: 'a@example.invalid', message: 'x'.repeat(5001) }, 'message'],
  ]) {
    const checked = contact.validateContact({ ...body, form_started_at: OLD });
    assert.equal(checked.field, field, JSON.stringify(body).slice(0, 80));
  }
  const r = await post({ name: 'A', email: 'a@example.invalid', message: 'hello there', form_started_at: OLD });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'name');
  assert.equal(rows.length, 0);
  assert.equal(sends.length, 0);
});

test('honeypot and implausibly fast submissions are dropped silently', async () => {
  const a = await post({ name: 'Bot', email: 'bot@example.invalid', message: 'buy cheap things', company_website: 'http://spam.example', form_started_at: OLD });
  const b = await post({ name: 'Bot', email: 'bot@example.invalid', message: 'buy cheap things', form_started_at: Date.now() - 200 });
  for (const r of [a, b]) { assert.equal(r.status, 200); assert.equal(r.data.ok, true); assert.equal(r.data.id, undefined); }
  assert.equal(rows.length, 0);
  assert.equal(sends.length, 0);
  assert.equal(contact.looksAutomated({ form_started_at: OLD }), false);
});

test('when email is not configured the message is still stored and the response says no confirmation was sent', async () => {
  mailReady = false;
  const r = await post({ name: 'Ann', email: 'a@example.invalid', topic: 'general', message: 'Hello from a stored message', form_started_at: OLD });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.email_confirmation, false);
  assert.equal(rows.length, 1);
});

test('repeated submissions are rate limited', async () => {
  let limited = false;
  for (let i = 0; i < 12; i++) {
    const r = await post({ name: 'Ann', email: 'a@example.invalid', topic: 'general', message: 'Rate limit probe message', form_started_at: OLD });
    if (r.status === 429) { limited = true; break; }
  }
  assert.equal(limited, true);
});

const FE = path.join(__dirname, '../web/frontend');
const read = f => fs.readFileSync(path.join(FE, f), 'utf8');

test('Contact page: topic cards, accessible form, honeypot, smart fields and one submit owner', () => {
  const html = read('contact.html');
  const cards = tags(html, 'button').filter(t => (attr(t, 'class') || '').split(/\s+/).includes('slk-topic'));
  assert.deepEqual(cards.map(c => attr(c, 'data-topic')), ['general', 'support', 'business', 'press', 'privacy', 'report']);
  for (const c of cards) { assert.equal(attr(c, 'type'), 'button'); assert.equal(attr(c, 'aria-pressed'), 'false'); }
  const form = byId(html, 'contactForm');
  assert.match(form, /^<form\b/);
  assert.notEqual(attr(form, 'novalidate'), null);
  assert.equal(attr(form, 'data-sl-contact-owner'), 'page');
  for (const id of ['topic', 'name', 'email', 'venue', 'link', 'message', 'businessRole']) {
    assert.ok(byId(html, id), id);
    assert.ok(new RegExp('<label[^>]*\\sfor="' + id + '"').test(html), 'label for ' + id);
  }
  for (const id of ['topic', 'name', 'email', 'message']) assert.match(byId(html, id), /\srequired(?=[\s>])/, id + ' required');
  const hp = byId(html, 'company_website');
  assert.equal(attr(hp, 'tabindex'), '-1');
  const hpWrap = /<div class="slk-hp" aria-hidden="true">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(hpWrap && hpWrap[1].includes('id="company_website"'), 'honeypot inside aria-hidden wrapper');
  assert.equal(attr(byId(html, 'venue'), 'role'), 'combobox');
  assert.equal(attr(byId(html, 'contactAlert'), 'role'), 'alert');
  assert.equal(attr(byId(html, 'contactSuccess'), 'aria-live'), 'polite');
  assert.ok((html.match(/class="[^"]*\bslk-faq-item\b/g) || []).length >= 6);
  const side = /<aside class="slk-side"[^>]*>([\s\S]*?)<\/aside>/.exec(html);
  assert.ok(side, 'side panel');
  const hrefs = [...side[1].matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map(m => m[1]);
  for (const h of ['mailto:info@scenelink.app', '/business', '/privacy#rights', '#faq', '/terms']) assert.ok(hrefs.includes(h), h);
  assert.match(read('js/sl-phase8-completion.js'), /data-sl-contact-owner'\) === 'page'\) return;/);
  const js = read('js/contact-page.js');
  assert.match(js, /params\.get\('subject'\)/);
  assert.doesNotMatch(js, /mailto:info@scenelink\.app\?subject/, 'no surprise mailto fallback');
  assert.doesNotMatch(html, /within 1 business day|1–2 business days/, 'no unverified response-time promise');
});

test('Privacy and Terms: dated December 16, 2026, summary, contents and section anchors', () => {
  for (const f of ['privacy.html', 'terms.html']) {
    const html = read(f);
    assert.match(textOf(html, 'sll-meta'), /Last updated:\s*December 16, 2026/);
    assert.match(html, /<section class="sll-summary"/, f + ' summary');
    const links = [...inner(html, 'nav', 'sll-toc').matchAll(/<a\b[^>]*\shref="(#[^"]*)"/g)].map(m => m[1]);
    assert.ok(links.length >= 12, f + ' toc');
    for (const h of links) assert.ok(byId(html, h.slice(1)), f + ' missing ' + h);
    assert.ok(tags(html, 'link').some(t => (attr(t, 'href') || '').includes('sl-legal-doc.css')));
  }
  const p = read('privacy.html');
  for (const s of ['OpenAI', 'Cloudinary', 'Google Analytics', 'Sentry', 'Delete my account', 'double opt-in', 'Do Not Track', '18 and older']) assert.ok(p.includes(s), 'privacy mentions ' + s);
  assert.doesNotMatch(p, /legal@scenelink\.app/);
  assert.doesNotMatch(read('terms.html'), /legal@scenelink\.app/);
});

test('Tab titles: pipe separator, no em or en dashes, under 60 characters', () => {
  const files = fs.readdirSync(FE).filter(f => f.endsWith('.html')).concat(fs.readdirSync(path.join(FE, 'neighborhoods')).filter(f => f.endsWith('.html')).map(f => 'neighborhoods/' + f));
  const titleOf = html => ((/<title>([^<]*)<\/title>/.exec(html) || [])[1] || '').replace(/&amp;/g, '&');
  for (const f of files) {
    const html = read(f);
    const title = titleOf(html);
    assert.ok(title, f + ' has a title');
    assert.doesNotMatch(title, /[\u2014\u2013]/, f + ' title has a dash: ' + title);
    assert.ok(title.length <= 60, f + ' title too long: ' + title);
    if (f !== 'newsletter-email.html') assert.ok(/ \| SceneLink$/.test(title) || /^SceneLink \| /.test(title), f + ' title format: ' + title);
    for (const m of html.matchAll(/<meta (?:property="og:title"|name="twitter:title") content="([^"]*)"/g)) assert.doesNotMatch(m[1], /[\u2014\u2013]/, f + ' social title dash');
  }
  assert.equal(titleOf(read('index.html')), 'SceneLink | Boston Restaurants, Bars & Nightlife');
  for (const [f, want] of [['explore.html', 'Explore'], ['tonight.html', 'Tonight'], ['social-feed.html', 'Social'], ['map.html', 'Map'], ['contact.html', 'Contact'], ['privacy.html', 'Privacy Policy'], ['terms.html', 'Terms of Service']]) {
    assert.equal(titleOf(read(f)), want + ' | SceneLink', f);
  }
  const venueSrc = fs.readFileSync(path.join(__dirname, '../src/services/venue-html.js'), 'utf8');
  assert.match(venueSrc, /const title = .\$\{venue\.name\} \| SceneLink.;/);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/services/list-html.js'), 'utf8'), /const title = list\.name \+ ' \| SceneLink';/);
});
