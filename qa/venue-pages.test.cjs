'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {renderVenuePage, renderVenueSitemap} = require('../src/services/venue-html');

test('a venue page is crawlable and does not mark unverified facts as schema facts', () => {
  const html = renderVenuePage({
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'harbor-room',
    name: 'Harbor <Room>',
    type: 'restaurant',
    neighborhood: 'Back Bay',
    city: 'Boston',
    address: '1 Newbury St',
    phone: '617-555-0100',
    hours_display: 'Mo-Fr 11:00-22:00',
    website: 'https://harbor.example',
    price_level: 2,
    open_now_status: 'unknown',
    field_provenance: {phone: {status: 'reviewed', value: '617-555-0100', observed_at: '2026-12-01', source_url: 'https://harbor.example'}},
  });
  assert.match(html, /<title>Harbor &lt;Room&gt; | SceneLink<\/title>/);
  assert.match(html, /property="og:url" content="https:\/\/scenelink\.app\/venues\/harbor-room"/);
  assert.match(html, /<link rel="canonical" href="https:\/\/scenelink\.app\/venues\/harbor-room">/);
  assert.match(html, /Verified 2026-12-01/);
  assert.match(html, /Unverified/);
  assert.match(html, /id="slvBackMap"/);
  assert.match(html, /← Back to map/);
  assert.match(html, /id="slvBackMap"[^>]*hidden/);
  // Facts are server-rendered; the executable scripts are the public env.js config and the deferred, same-origin
  // sitewide discovery layer (search, Concierge, mini map) as progressive enhancement.
  const scripts = html.match(/<script(?! type="application\/ld\+json")[^>]*>/g) || [];
  assert.deepEqual(scripts.map(tag => tag.replace(/\?v=[^"]+/, '')), [
    '<script src="/env.js">',
    '<script src="/js/sl-header-boot.js">',
    '<script src="/js/config.js" defer>',
    '<script src="/js/sl-api.js" defer>',
    '<script src="/js/sl-venue-reviews.js" defer>',
    '<script src="/js/sl-review-modal.js" defer>',
    '<script src="/js/sl-venue-page-reviews.js" defer>',
    '<script src="/js/sl-auth-core.js" defer>',
    '<script src="/js/sl-auth-ui.js" defer>',
    '<script src="/js/sl-connected-api.js" defer>',
    '<script src="/js/sl-connected-actions.js" defer>',
    '<script src="/js/sl-global-discovery.js" defer>',
    '<script src="/js/sl-newsletter-form.js" defer>',
    '<script src="/js/sl-footer.js" defer>',
    '<script src="/js/sl-header.js" defer>',
    '<script src="/js/sl-motion.js" defer>',
  ]);
  assert.match(html, /data-sl-auth-action="login">Sign in</);
  assert.match(html, /data-sl-auth-action="signup">Join</);
  // The shared site header primary navigation.
  const nav = html.match(/<nav class="slh-nav"[^>]*>[\s\S]*?<\/nav>/)[0];
  assert.equal((nav.match(/<a [^>]*href="\/map"[^>]*>Map<\/a>/g) || []).length, 1);
  assert.doesNotMatch(nav, /Explore Map/);
  assert.match(html, /<footer[^>]*>[\s\S]*data-sl-newsletter-source="footer"[\s\S]*<\/footer>/);
  assert.doesNotMatch(html, /data-sl-newsletter-source="venue"|data-sl-newsletter-placement/);
  assert.match(html, /<footer class="sl-footer"/);
  assert.doesNotMatch(html, /<script(?! type="application\/ld\+json")[^>]*>[^<]/);
  const json = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1].replace(/\\\//g, '/'));
  assert.equal(json['@type'], 'Restaurant');
  assert.equal(json.telephone, '617-555-0100');
  assert.equal(json.address, undefined);
  assert.equal(json.openingHours, undefined);
  assert.equal(json.name, 'Harbor <Room>');
  assert.match(html, /Community reviews/);
  assert.match(html, /SceneLink does not invent ratings/);
  assert.doesNotMatch(html, /aggregateRating/);
});

test('the venue sitemap lists only safe slugs', () => {
  const xml = renderVenueSitemap([
    {slug: 'harbor-room', updated_at: '2026-12-08T00:00:00.000Z'},
    {slug: '../admin'},
  ]);
  assert.match(xml, /https:\/\/scenelink\.app\/venues\/harbor-room/);
  assert.doesNotMatch(xml, /admin/);
});
