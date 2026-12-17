'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('homepage menu reserves its own row after search at the shared mobile breakpoint', () => {
  const css = read('css/sl-phase8f-polish.css').split('/* The homepage has its own header:')[1];
  assert(css.includes('@media (max-width: 860px)'));
  assert(!css.includes('.sl-phase8-actions .sl-phase8-btn.dark'), 'Do not extend legacy <=760px guest login hiding to tablet widths');
  assert(css.includes('grid-template-areas: "brand actions" "search search" "links links"'));
  assert(css.includes('grid-area: links; position: static; display: none'));
  assert(css.includes('.sl-phase8-links.open { display: flex; }'));
  assert(css.includes('overflow-y: auto; overscroll-behavior: contain'));
  assert(css.includes('min-height: 44px; box-sizing: border-box; flex-shrink: 0'));
  assert(css.includes(':has(.sl-phase8-links.open) .slus-panel { display: none; }'));
});

test('real homepage menu supports repeated toggles, Escape, link and outside dismissal', async () => {
  const doc = new JSDOM(read('index.html'), { url: 'https://scenelink.test/', runScripts: 'outside-only' });
  const w = doc.window;
  // Disconnect observers before jsdom teardown, just as unloading a browser document would.
  const observers = [], Observer = w.MutationObserver;
  w.MutationObserver = class extends Observer { constructor(callback) { super(callback); observers.push(this); } };
  // No network or production interactions. The shared site header owns menu interaction.
  w.fetch = async () => ({ ok: true, text: async () => '{"venues":[]}' });
  await new Promise(resolve => w.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  w.eval(read('js/sl-header.js'));
  w.eval(read('js/sl-phase8d-recovery.js'));
  w.eval(read('js/sl-boston.js'));w.eval(read('js/sl-phase8-completion.js'));
  const button = w.document.querySelector('[data-slh-menu]');
  const drawer = w.document.getElementById('slhDrawer');
  const scrim = w.document.querySelector('[data-slh-scrim]');
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const isOpen = () => !drawer.hidden && button.getAttribute('aria-expanded') === 'true';
  try {
    assert(button, 'menu button'); assert(drawer, 'menu drawer');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.getAttribute('aria-controls'), drawer.id);
    for (let repeat = 0; repeat < 3; repeat++) {
      button.click(); assert(isOpen(), 'opens');
      drawer.querySelector('[data-slh-close]').click(); assert(!isOpen(), 'close button closes');
      await wait(400);
    }
    button.click(); assert(isOpen());
    drawer.querySelector('a[href]').focus();
    drawer.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert(!isOpen(), 'Escape closes');
    assert.equal(w.document.activeElement, button);
    await wait(400);
    button.click();
    drawer.querySelector('a[href]').addEventListener('click', event => event.preventDefault());
    drawer.querySelector('a[href]').click(); assert(!isOpen(), 'link closes');
    await wait(400);
    button.click(); scrim.click(); assert(!isOpen(), 'scrim/outside closes');
    assert.equal(w.location.href, 'https://scenelink.test/');
  } finally { observers.forEach(observer => observer.disconnect()); w.close(); }
});

test('provider badge lane shifts only app controls and preserves the iframe', () => {
  const css = read('css/sl-phase8f-polish.css').split('/* The provider\'s 64px badge')[1];
  assert(css.includes('@media (max-width: 860px)'));
  assert(css.includes('body:has(iframe#nl-badge-frame) .sl-bottom-tabs { bottom: 80px !important; }'));
  assert(css.includes('padding-bottom: calc(144px + env(safe-area-inset-bottom, 0px))'));
  assert(!/iframe#nl-badge-frame\s*\{/.test(css));
  assert(!/(visibility|pointer-events|z-index|display)\s*:/.test(css));
});
