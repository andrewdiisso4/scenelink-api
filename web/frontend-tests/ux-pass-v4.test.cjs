'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FRONTEND = path.resolve(__dirname, '..', 'frontend');
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8');

describe('Desktop, iPad, and iPhone UX pass v4', () => {
  it('sl-global-discovery.js provides SLShare, Apple/Google directions upgrade, and venue hero fallback', () => {
    const js = read('js/sl-global-discovery.js');
    assert.ok(js.includes('window.SLShare = slShare'), 'SLShare exposed globally');
    assert.ok(js.includes('navigator.share'), 'uses native Web Share API when available');
    assert.ok(js.includes('https://maps.apple.com/?'), 'upgrades Apple platforms to Apple Maps');
    assert.ok(js.includes("$$('a[data-sl-directions]', root).forEach"), 'uses $$ array helper for directions');
    assert.ok(js.includes("$$('figure[data-sl-venue-hero]').forEach"), 'uses $$ array helper for hero fallback');
    assert.ok(js.includes('slv-hero-fallback'), 'renders crisp fallback graphic on image error');
  });

  it('sl-universal-search.js supports /, Cmd/Ctrl+K, and Escape hotkeys', () => {
    const js = read('js/sl-universal-search.js');
    assert.ok(js.includes("key==='/'&&!inField"), 'supports / shortcut outside form fields');
    assert.ok(js.includes("key==='Escape'"), 'supports Escape to close search');
  });

  it('sl-events.js renders one-tap Share button wired to SLShare', () => {
    const js = read('js/sl-events.js');
    assert.ok(js.includes('data-share-event='), 'event card renders Share button');
    assert.ok(js.includes('window.SLShare'), 'event Share button calls SLShare');
  });

  it('sl-map-explorer.css compacts filters on iPad Landscape, clears FAB on mapnote, and pads iPhone list', () => {
    const css = read('css/sl-map-explorer.css');
    assert.ok(css.includes('@media (min-width:761px) and (max-height:820px)'), 'iPad Landscape compact filter rule');
    assert.ok(css.includes('.slm-mapnote{right:164px}'), 'desktop mapnote clears Concierge FAB');
    assert.ok(css.includes('.slm-list{padding-bottom:calc(88px + env(safe-area-inset-bottom))}'), 'iPhone list bottom padding');
  });

  it('sl-design-system.css keeps 2-column Home hero on iPad Landscape (960px-1180px)', () => {
    const css = read('css/sl-design-system.css');
    assert.ok(css.includes('@media (min-width: 960px) and (max-width: 1180px)'), 'iPad Landscape 2-col hero');
    assert.ok(css.includes('@media (max-width: 959px)'), 'single-col hero drops below 960px');
  });

  it('sl-auth-page.css centers and constrains auth card on iPad Portrait', () => {
    const css = read('css/sl-auth-page.css');
    assert.ok(css.includes('width: min(500px, calc(100% - 32px))'), 'iPad Portrait auth card max-width');
  });

  it('sl-tonight.css keeps iPhone stat labels single-line and fades horizontal chips', () => {
    const css = read('css/sl-tonight.css');
    assert.ok(css.includes('font-size: 9.5px'), 'compact iPhone stat label');
    assert.ok(css.includes('mask-image: linear-gradient(90deg'), 'horizontal chip scroll fade');
  });

  it('sl-unread-poller.js checks sl_jwt_token first', () => {
    const js = read('js/sl-unread-poller.js');
    assert.ok(js.includes("localStorage.getItem('sl_jwt_token') || localStorage.getItem('sl_auth_token')"));
  });
});
