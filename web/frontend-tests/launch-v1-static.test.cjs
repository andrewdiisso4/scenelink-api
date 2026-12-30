'use strict';
// launch-v1 static checks: share cards, canonicals, font loading and well-formed head markup on every public page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', 'frontend');
const PRIVATE = new Set(['admin.html', 'newsletter-email.html', 'business-reset-password.html']);
const pages = fs.readdirSync(root).filter(f => f.endsWith('.html')).concat(fs.readdirSync(path.join(root, 'neighborhoods')).filter(f => f.endsWith('.html')).map(f => 'neighborhoods/' + f));
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const OG = 'https://scenelink.app/images/og/scenelink-og-1200x630.png';

test('the share image is a 1200x630 PNG', () => {
  const png = fs.readFileSync(path.join(root, 'images/og/scenelink-og-1200x630.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert(png.length < 600 * 1024, 'share image stays under 600 KB');
});

test('no page has an escaped script end tag or a doubled ">" after a meta tag', () => {
  for (const page of pages) {
    const html = read(page);
    assert(!html.includes('<\\/script>'), page + ' has <\\/script>');
    assert(!/<meta [^>]*">>/.test(html), page + ' has a stray ">" after a meta tag');
  }
});

test('public pages: large share card, branded image, clean canonical', () => {
  for (const page of pages.filter(p => !PRIVATE.has(p))) {
    const html = read(page);
    const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html);
    if (canonical) assert(!/\.html$/.test(canonical[1]), page + ' canonical ends in .html');
    if (!/<meta property="og:title"/.test(html)) continue;
    assert.match(html, /<meta name="twitter:card" content="summary_large_image">/, page);
    const og = /<meta property="og:image" content="([^"]+)"/.exec(html);
    assert(og, page + ' has og:image');
    assert(!/icon-512|favicon/.test(og[1]), page + ' og:image is not the app icon');
    if (og[1] === OG) assert.match(html, /og:image:width" content="1200"/, page);
  }
});

test('fonts: self-hosted Inter with preload, one Font Awesome, no blocking third-party font CSS', () => {
  assert(fs.statSync(path.join(root, 'fonts/inter-latin-var.woff2')).size > 20000);
  for (const page of pages.filter(p => !['admin.html', 'newsletter-email.html'].includes(p))) {
    const html = read(page);
    assert(!/fonts\.googleapis\.com\/css/.test(html), page + ' loads Google Fonts CSS');
    assert(!/cdnjs\.cloudflare\.com\/ajax\/libs\/font-awesome/.test(html), page + ' loads Font Awesome from cdnjs');
    assert.match(html, /<link rel="preload" href="\/fonts\/inter-latin-var\.woff2" as="font" type="font\/woff2" crossorigin>/, page);
    const fa = html.match(/<link rel="stylesheet" href="\/?vendor\/fontawesome\/css\/all\.min\.css[^"]*"[^>]*>/g) || [];
    for (const tag of fa) if (!/<noscript>/.test(html.slice(Math.max(0, html.indexOf(tag) - 10), html.indexOf(tag)))) assert.match(tag, /media="print" onload="this\.media='all'"/, page + ' Font Awesome is non-blocking');
  }
});

test('Home preloads only the hero image for the current viewport', () => {
  const html = read('index.html');
  assert.match(html, /scenelinkbghero\.webp" type="image\/webp" media="\(min-width: 769px\)" fetchpriority="high"/);
  assert.match(html, /scenelinkbghero-mobile\.webp" type="image\/webp" media="\(max-width: 768px\)" fetchpriority="high"/);
});

test('Terms and Privacy close the contents box on small screens before the article is parsed', () => {
  for (const page of ['terms.html', 'privacy.html']) {
    const html = read(page);
    const sync = html.indexOf('id="sll-toc-sync"');
    assert(sync > 0 && sync < html.indexOf('<article class="sll-doc"'), page);
  }
});

test('Events ships a pre-rendered header that sl-events.js keeps', () => {
  assert.match(read('events.html'), /<main id="slConnectedEvents" class="sl-connected sle">[\s\S]*<h1 class="sle-h1">Boston events<\/h1>/);
  assert.match(read('js/sl-events.js'), /fresh\.replaceWith\(preTitle\)/);
});

test('the first service worker install does not reload the page', () => {
  for (const f of ['js/sl-pwa-boot.js', 'js/sl-bundle-7d.js']) {
    const js = read(f);
    assert.match(js, /var hadController = !!navigator\.serviceWorker\.controller;/, f);
    assert.match(js, /if \(refreshing \|\| !hadController\) return;/, f);
  }
});
