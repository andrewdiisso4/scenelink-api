'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FE = path.resolve(__dirname, '../frontend');
const read = rel => fs.readFileSync(path.join(FE, rel), 'utf8');

test('all web HTML entry pages declare viewport-fit=cover for iOS notch/safe-area polish', () => {
  for (const file of ['login.html', 'signup.html', 'reset-password.html', 'verify-email.html', 'business-reset-password.html', '404.html', 'index.html', 'map.html', 'events.html', 'plan-with-friends.html', 'offline.html']) {
    const html = read(file);
    assert.match(html, /viewport-fit=cover/i, file + ' must include viewport-fit=cover');
  }
});

test('map search/neighborhood inputs keep icon clearance and mobile list toggle avoids sort overlap', () => {
  const css = read('css/sl-map-explorer.css');
  assert.match(css, /html body\.slm-body \.slm-search input,html body\.slm-body \.slm-hood-pick input\{[^}]*padding:9px 36px 9px 40px!important/);
  assert.match(css, /\.slm-sheet-toggle\{left:auto;right:14px;margin:0;bottom:calc\(18px \+ env\(safe-area-inset-bottom\)\)\}/);
});

test('active plan tab count badge maintains gold-on-dark contrast and verification banner buttons meet touch target width', () => {
  const connCss = read('css/sl-connected.css');
  assert.match(connCss, /\.slp-tab\.is-active \.slp-tab-count\{background:rgba\(227,188,84,\.22\)!important;color:#f4d88e!important\}/);
  const hdrCss = read('css/sl-header.css');
  assert.match(hdrCss, /#slVerificationBanner \.slvb-more,#slVerificationBanner \.slvb-close\{min-width:38px;width:38px;height:38px/);
});

test('events mobile Map button uses dark/gold theme and offline page hides floating auth dropdown', () => {
  const evCss = read('css/sl-events-v1.css');
  assert.match(evCss, /background: #17171c !important; color: #f4f4f6 !important; border: 1px solid rgba\(226,189,82,\.45\) !important;/);
  const offHtml = read('offline.html');
  assert.match(offHtml, /#sl-user-dropdown, \.sl-user-dropdown, \.sl-auth-pill \{ display: none !important; \}/);
});
