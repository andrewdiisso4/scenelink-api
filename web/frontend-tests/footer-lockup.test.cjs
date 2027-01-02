'use strict';
// Footer brand lockup: transparent pin + wordmark image, linked home, sized in sl-footer.css.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const pages = [...fs.readdirSync(root).filter(n => n.endsWith('.html')), ...fs.readdirSync(path.join(root, 'neighborhoods')).map(n => 'neighborhoods/' + n)];
const COMPACT = new Set(['reset-password.html', 'verify-email.html', 'business-reset-password.html', '404.html', 'login.html', 'signup.html']);
const NONE = new Set(['admin.html', 'map.html', 'messages.html', 'offline.html', 'newsletter-email.html']);

function checkLockup(doc, label) {
  const link = doc.querySelector('footer.sl-footer a.slf-logo');
  assert(link, label + ' footer logo link');
  assert.equal(link.getAttribute('href'), '/', label);
  const img = link.querySelector('img');
  assert.equal(img.getAttribute('src'), '/images/logo-transparent.webp', label);
  assert(img.getAttribute('alt'), label + ' alt');
  assert(!img.classList.contains('sl-brand-fullmark'), label + ' must not use the 38px fullmark rule');
  const art = link.querySelector('.slf-lockup-art');
  assert(art && art.contains(img), label + ' art clip box');
  const tagline = link.querySelector('.slf-lockup-tagline');
  assert(tagline && tagline.textContent.trim() === 'Eat. Drink. Discover.', label + ' real-text tagline');
  assert(art.compareDocumentPosition(tagline) & 4, label + ' tagline follows the art');
}

test('every full footer uses the transparent brand lockup linked to /', () => {
  let count = 0;
  for (const name of pages) {
    if (NONE.has(name) || COMPACT.has(name)) continue;
    const dom = new JSDOM(read(name));
    checkLockup(dom.window.document, name);
    dom.window.close();
    count++;
  }
  assert(count >= 20, 'checked ' + count);
  const chrome = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../src/services/site-chrome.json'), 'utf8'));
  assert.equal(chrome.footerSlim, undefined, 'server pages use the one full footer');
  for (const key of ['footer']) {
    const dom = new JSDOM(chrome[key]);
    checkLockup(dom.window.document, 'site-chrome ' + key);
    dom.window.close();
  }
});

test('lockup asset is a transparent PNG at least 2x the desktop width, and CSS sizes it', () => {
  const png = fs.readFileSync(path.join(root, 'images/logo-transparent.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png[25], 6, 'RGBA color type');
  // Artwork spans 374 of the 500 source pixels; 186 CSS px needs >= 372 source px at 2x.
  assert(png.readUInt32BE(16) * 374 / 500 >= 372, 'artwork width');
  // The page serves a same-size WebP of the PNG source (alpha kept, about a third of the bytes).
  const webp = fs.readFileSync(path.join(root, 'images/logo-transparent.webp'));
  assert.equal(webp.subarray(0, 4).toString(), 'RIFF'); assert.equal(webp.subarray(8, 12).toString(), 'WEBP');
  assert.equal(webp.subarray(12, 16).toString(), 'VP8X', 'extended WebP');
  assert(webp[20] & 0x10, 'WebP keeps the alpha channel');
  assert.equal((webp[24] | webp[25] << 8 | webp[26] << 16) + 1, 500, 'same 500 px canvas as the PNG');
  assert(webp.length < png.length / 2, 'WebP is much smaller than the PNG');
  const css = read('css/sl-footer.css');
  assert.match(css, /slf-logo\.slf-logo--lockup\{[^}]*width:220px/);
  assert.match(css, /@media \(max-width:719px\)[\s\S]*slf-logo\.slf-logo--lockup\{width:184px;margin:0 auto\}/);
  assert.doesNotMatch(css, /slf-logo\.slf-logo--lockup\{width:1(?:40|48|56)px/);
  assert.match(css, /@media \(max-width:719px\)[\s\S]*\.slf-brand\{display:flex;flex-direction:column;align-items:center/);
});
