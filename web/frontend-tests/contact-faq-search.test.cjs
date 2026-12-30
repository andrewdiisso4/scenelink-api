'use strict';
// Contact FAQ search on iPhone: the magnifier must not sit on the placeholder, and the legacy
// sitewide venue dropdown (sl-search-enhanced) must not bind to the FAQ field or other page-owned searches.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../frontend');
const read = n => fs.readFileSync(path.join(root, n), 'utf8');
const legacy = read('js/sl-search-enhanced.js');
const bundle = read('js/sl-bundle-7d-ui.js');
const bundled = bundle.split('/* === js/sl-search-enhanced.js === */')[1].split('/* === js/')[0].trim();

function px(v) { const m = String(v || '').trim().match(/^(-?[\d.]+)px$/); return m ? parseFloat(m[1]) : NaN; }

test('FAQ search keeps room for its magnifier despite the design-system input padding', () => {
  const dom = new JSDOM(read('contact.html'), { url: 'https://scenelink.test/contact' });
  const doc = dom.window.document;
  assert.equal(doc.documentElement.getAttribute('data-sl-design'), 'unified');
  const input = doc.getElementById('slkFaqSearch');
  assert.ok(input, 'FAQ search input exists');
  assert.equal(input.getAttribute('type'), 'search');
  assert.ok(input.closest('.slk-faq-search'), 'FAQ input sits in its .slk-faq-search wrapper');
  assert.ok(doc.querySelector('label[for="slkFaqSearch"]'), 'FAQ input keeps its label');

  const css = read('css/sl-contact.css');
  const base = css.match(/\.slk-faq-search input\s*\{([^}]*)\}/);
  assert.ok(base && /url\("data:image\/svg\+xml/.test(base[1]), 'magnifier is drawn as the input background');
  const iconLeft = px((base[1].match(/no-repeat\s+([\d.]+px)/) || [])[1]);
  const iconWidth = 18;

  // The design system forces padding: 12px 14px !important on inputs; the FAQ rule must override it with !important.
  const design = read('css/sl-design-system.css');
  assert.match(design, /:where\(input:not\(\[type="checkbox"\]\)[\s\S]*?padding:\s*12px 14px !important/);
  const override = css.match(/html\[data-sl-design\] body \.slk-faq-search input#slkFaqSearch\s*\{([^}]*)\}/);
  assert.ok(override, 'FAQ search has a design-system-strength padding rule');
  const pad = override[1].match(/padding:\s*([^;!]+)!important/);
  assert.ok(pad, 'FAQ padding override uses !important');
  const parts = pad[1].trim().split(/\s+/);
  const left = px(parts.length === 4 ? parts[3] : parts.length >= 2 ? parts[1] : parts[0]);
  assert.ok(left >= iconLeft + iconWidth + 6, 'placeholder starts clear of the magnifier (left padding ' + left + 'px)');
  dom.window.close();
});

const OWN = [
  ['FAQ search', '<div class="slk-faq-search"><input type="search" id="slkFaqSearch" placeholder="Search questions, e.g. password, lists, block"></div>'],
  ['events search', '<form class="sle-search" role="search"><input type="search" id="slEventQuery" placeholder="Search events, artists, teams or venues"></form>'],
  ['profile member search', '<input id="slspSearchInput" type="search" placeholder="Search by name or @username">'],
  ['plan friend search', '<input type="search" id="slFriendSearch">'],
  ['message person search', '<input id="slMessageSearch" type="search" placeholder="Name or @username">'],
  ['people search', '<input type="search" id="slUSearchInput" placeholder="Search people by username…">'],
  ['share-to-friends search', '<input type="search" class="sl-sk-search" placeholder="Search friends" data-friend-q>'],
  ['list venue picker', '<form id="slSearchListVenues"><input id="slListVenueQuery" type="search" placeholder="Venue, city or neighborhood"></form>'],
  ['plan venue picker', '<form id="slVenueSearchForm"><input id="slPlanVenueSearch" type="search" placeholder="Venue, event, city or neighborhood"></form>'],
  ['social graph venue picker', '<label class="sg-search"><input type="search" data-sg-vq placeholder="Search Boston venues"></label>'],
  ['opt-out attribute', '<input type="search" id="customOwn" data-sl-own-search>'],
];

function harness(source, markup) {
  const dom = new JSDOM('<main>' + markup + '<input id="searchInput" type="search" placeholder="Search venues"></main>', { url: 'https://scenelink.test/contact', runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = async () => ({ ok: true, status: 200, json: async () => ({ venues: [] }), text: async () => '{"venues":[]}' });
  w.eval(source);
  return { dom, w, doc: w.document };
}

for (const [label, source] of [['standalone', legacy], ['deployed bundle segment', bundled]]) {
  for (const [name, markup] of OWN) {
    test(label + ': legacy venue dropdown does not bind to the ' + name, () => {
      const h = harness(source, markup);
      try {
        h.w.SLSearchEnhanced.init();
        const first = h.doc.querySelector('main').firstElementChild;
        const input = first.matches('input') ? first : first.querySelector('input');
        const dropdownsNear = () => input.parentElement.classList.contains('sl-search-wrapper') ? input.parentElement.querySelectorAll('.sl-search-dropdown').length : 0;
        assert.equal(input.parentElement.classList.contains('sl-search-wrapper'), false, name + ' is not wrapped');
        assert.equal(dropdownsNear(), 0, name + ' gets no venue dropdown');
        input.dispatchEvent(new h.w.Event('focus'));
        assert.equal(input.parentElement.classList.contains('sl-search-wrapper') ? input.parentElement.querySelectorAll('.sl-search-dropdown.open').length : 0, 0, name + ' opens no venue dropdown on focus');
        // A legacy dedicated page input on the same page still gets the dropdown.
        const keep = h.doc.getElementById('searchInput');
        assert.equal(keep.__slSearchAttached, true, 'dedicated #searchInput remains legacy-owned');
      } finally { h.dom.window.close(); }
    });
  }
}

test('contact page FAQ search is excluded and contact-page.js still filters questions', () => {
  const html = read('contact.html');
  const dom = new JSDOM(html, { url: 'https://scenelink.test/contact', runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(bundled);
  w.eval(read('js/contact-page.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const input = w.document.getElementById('slkFaqSearch');
  assert.equal(input.parentElement.className, 'slk-faq-search');
  assert.equal(w.document.querySelectorAll('.sl-search-dropdown').length, 0);
  input.value = 'password';
  input.dispatchEvent(new w.Event('input'));
  const visible = [...w.document.querySelectorAll('#slkFaqList .slk-faq-item')].filter(x => !x.hidden);
  assert.ok(visible.length >= 1 && visible.length < w.document.querySelectorAll('#slkFaqList .slk-faq-item').length, 'FAQ filtering still works');
  assert.ok(visible.some(x => /password/i.test(x.textContent)));
  dom.window.close();
});
