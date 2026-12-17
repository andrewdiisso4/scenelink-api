'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 30));

test('inline newsletter bands and compact modules sit on the pages that need them', () => {
  const home = read('index.html');
  const hoodAt = home.indexOf('Browse by neighborhood.');
  const bandAt = home.indexOf('data-sl-newsletter-placement="band"');
  const featureAt = home.indexOf('One app for the whole night out.');
  // Home order: feature showcase, then neighborhoods, then the newsletter band as the last section of <main>.
  assert(featureAt > 0 && featureAt < hoodAt && hoodAt < bandAt && bandAt < home.indexOf('</main>'));
  assert(home.includes('data-sl-newsletter-source="home-band"'));
  assert(home.includes('data-sl-footer-newsletter="slim"'));
  assert(home.includes('SCENELINK NEWSLETTER'));
  assert(home.includes('Boston picks, hidden gems &amp; what’s on.'));
  assert(!/every thursday/i.test(home));

  const index = read('neighborhoods.html');
  assert(index.includes('Get neighborhood picks'));
  assert(index.includes('data-sl-newsletter-source="neighborhood"'));
  assert(index.indexOf('data-sl-newsletter-placement="band"') < index.indexOf('</main>'));

  for (const [file, label] of [['south-end.html', 'South End'], ['back-bay.html', 'Back Bay'], ['north-end.html', 'North End'], ['seaport.html', 'Seaport'], ['cambridge.html', 'Cambridge'], ['fenway.html', 'Fenway'], ['beacon-hill.html', 'Beacon Hill'], ['downtown.html', 'Downtown']]) {
    const html = read('neighborhoods/' + file);
    assert(html.includes('Get ' + label + ' picks'), file);
    assert(html.includes('data-sl-newsletter-source="neighborhood"'), file);
    assert(html.includes('/js/sl-newsletter-form.js?'), file);
    assert(!html.includes('sl-phase8-completion.js'), file);
    assert(html.includes('data-sl-footer-newsletter="slim"'), file);
  }

  assert(read('events.html').includes('data-sl-newsletter-source="events"'));
  assert(read('tonight.html').includes('data-sl-newsletter-source="tonight"'));
  for (const file of ['events.html', 'tonight.html']) {
    const html = read(file);
    assert(html.indexOf('data-sl-newsletter-placement="band"') < html.indexOf('<footer'), file);
  }
  for (const file of ['explore.html', 'nightlife.html']) {
    const html = read(file);
    const listAt = html.indexOf('id="slListView"');
    const compactAt = html.indexOf('data-sl-newsletter-placement="compact"');
    const cardsAt = html.indexOf('id="slListCards"');
    assert(listAt > 0 && cardsAt < compactAt, file);
    assert(html.includes('data-sl-newsletter-source="explore-list"'), file);
    assert(html.includes('data-sl-footer-newsletter="baseline"'), file);
  }
  const about = read('about.html');
  assert(about.includes('data-sl-footer-newsletter="baseline"'));
  assert(!about.includes('data-sl-newsletter-placement='));
  assert(!read('reset-password.html').includes('sl-newsletter-form.js'));
  assert(!fs.existsSync(path.join(root, 'js/sl-newsletter.js')));
  assert(!read('js/sl-bundle-7d-ui.js').includes('js/sl-newsletter.js'));
  assert(!read('js/venue-details.js').includes('subscribeNewsletter'));
  assert(!read('js/sl-phase8-completion.js').includes('function wireNewsletter'));
  assert(!read('css/footer-unified.css').includes('footer-newsletter-bar'));
  const hoodCss = read('css/sl-neighborhood.css');
  assert(/footer\.sl-footer[\s\S]*max-width:\s*none/.test(hoodCss));
  assert(!/header\s*,\s*main\s*,\s*footer\{[^}]*max-width:\s*960px/.test(hoodCss));
  const footerCss = read('css/sl-footer.css');
  assert(/height:\s*38px\s*!important/.test(footerCss));
  assert(/grid-template-columns:\s*1fr 1fr/.test(footerCss));
  assert(/min-height:\s*44px/.test(footerCss));
});

test('a neighborhood newsletter submit calls subscribe with source neighborhood and does not reload', async () => {
  const dom = new JSDOM(read('neighborhoods/south-end.html'), {
    url: 'https://scenelink.test/neighborhoods/south-end.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const calls = [];
  dom.window.fetch = async (url, options) => {
    calls.push({url, body: JSON.parse(options.body)});
    return {ok: true, status: 202, text: async () => JSON.stringify({ok: true, message: 'If confirmation is needed, check your inbox for a link to join.'})};
  };
  try {
    dom.window.eval(read('js/sl-newsletter-form.js'));
    await tick();
    const form = dom.window.document.querySelector('form[data-sl-newsletter-source="neighborhood"]');
    assert(form);
    const input = form.querySelector('input[type="email"]');
    input.value = 'not-an-email';
    form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}));
    await tick();
    assert.equal(calls.length, 0);
    assert.equal(dom.window.document.activeElement, input);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.match(form.querySelector('[data-sl-form-status]').textContent, /valid email/i);
    assert.equal(dom.window.location.search, '');

    let release;
    dom.window.fetch = (url, options) => new Promise(resolve => {
      calls.push({url, body: JSON.parse(options.body)});
      release = resolve;
    });
    input.value = 'southend@example.invalid';
    form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}));
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/newsletter/subscribe');
    assert.equal(calls[0].body.source, 'neighborhood');
    assert.equal(calls[0].body.email, 'southend@example.invalid');
    assert.equal(calls[0].body.company_website, '');
    assert.equal(dom.window.location.search, '');
    assert.equal(dom.window.location.pathname, '/neighborhoods/south-end.html');
    assert.match(form.querySelector('button[type="submit"]').textContent, /Joining/);
    release({ok: true, status: 202, text: async () => JSON.stringify({ok: true, message: 'If confirmation is needed, check your inbox for a link to join.'})});
    await tick();
    const panel = form.querySelector('[data-sl-newsletter-success]');
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /Check your inbox to confirm/);
    assert.match(panel.textContent, /southend@example\.invalid/);
    assert.equal(form.querySelector('[data-sl-newsletter-fields]').hidden, true);
  } finally { dom.window.close(); }
});
