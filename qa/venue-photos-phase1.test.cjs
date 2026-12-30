'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../src/services/venue-helpers');
const { renderVenuePage } = require('../src/services/venue-html');

const read = name => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
const rows = sql => [...sql.matchAll(/^  \('([0-9a-f-]{36})', (.*)\)(?:,)?$/gm)];
const credits = sql => rows(sql).map(m => JSON.parse(m[2].match(/^'(.*)'::jsonb$/s)[1].replace(/''/g, "'")));

const flickr = {kind: 'flickr_cc', url: 'https://live.staticflickr.com/65535/1_abc_b.jpg',
  source_url: 'https://www.flickr.com/photos/someone/1', author: 'someone', license: 'CC BY 2.0',
  license_url: 'https://creativecommons.org/licenses/by/2.0/', title: 'Storefront', observed_at: '2026-12-15'};

test('a CC BY / CC BY-SA / CC0 Flickr photo is a credited photo', () => {
  const c = H.creditedPhotoFor({photo_source: 'flickr_cc', photo_credit: flickr});
  assert.equal(c.kind, 'flickr_cc');
  assert.equal(c.author, 'someone');
  assert.equal(c.credit_text, 'Photo via Flickr (Creative Commons)');
  for (const license of ['CC BY-SA 2.0', 'CC0 1.0', 'CC BY 4.0']) assert.ok(H.creditedPhotoFor({photo_credit: {...flickr, license}}), license);
  const v = H.publicVenue({id: 'f', slug: 'f-venue', name: 'F', photo_source: 'flickr_cc', photo_credit: flickr, image_url: null, cover_image_url: null, image_urls: []});
  assert.equal(v.image_url, null);
  assert.equal(v.photo_credit.url, flickr.url);
});

test('NC or ND licenses, a non-Flickr source and a missing author are rejected', () => {
  for (const license of ['CC BY-NC 2.0', 'CC BY-ND 2.0', 'CC BY-NC-SA 2.0', 'All rights reserved', ''])
    assert.equal(H.creditedPhotoFor({photo_credit: {...flickr, license}}), null, license);
  assert.equal(H.creditedPhotoFor({photo_credit: {...flickr, source_url: 'https://example.com/photo/1'}}), null);
  assert.equal(H.creditedPhotoFor({photo_credit: {...flickr, author: ''}}), null);
  assert.equal(H.creditedPhotoFor({photo_source: 'venue_website', photo_credit: flickr}), null);
});

test('venue page credits a Flickr photo to its author, license and Flickr', () => {
  const html = renderVenuePage({id: 'f', slug: 'f-venue', name: 'F Venue', photo_source: 'flickr_cc', photo_credit: flickr});
  assert.match(html, /\(via Flickr\)/);
  assert.match(html, /by someone/);
  assert.match(html, /CC BY 2\.0/);
});

const PHOTO_MIGRATIONS = ['047_website_photos_deep_20261215.sql', '048_cc_venue_photos_20261215.sql'];
for (const name of PHOTO_MIGRATIONS) {
  test(name + ' only fills venues with no photo, never image fields, and nothing destructive', () => {
    const sql = read(name);
    for (const guard of ['v.photo_credit IS NULL', 'v.photo_source IS NULL', 'v.has_real_photo IS NOT TRUE',
      'v.image_url IS NULL', 'v.cover_image_url IS NULL', 'v.hidden_at IS NULL']) assert.ok(sql.includes(guard), guard);
    assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE|INSERT)\b/i);
    assert.doesNotMatch(sql, /SET[\s\S]*\b(image_url|cover_image_url|thumbnail_url)\s*=/);
    assert.doesNotMatch(sql, /fbcdn|scontent|yelpcdn|googleusercontent|doordash|ubereats|grubhub/i);
    const cs = credits(sql);
    assert.ok(cs.length > 0);
    const ids = rows(sql).map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'one row per venue');
    assert.equal(new Set(cs.map(c => c.url)).size, cs.length, 'no image shared by two venues');
    for (const c of cs) {
      assert.match(c.url, /^https:\/\//);
      assert.match(c.source_url, /^https:\/\//);
      assert.equal(c.observed_at, '2026-12-15');
      assert.ok(H.creditedPhotoFor({photo_source: c.kind, photo_credit: c}), c.url);
    }
  });
}

test('047 stores only venue-website credits naming the site', () => {
  for (const c of credits(read('047_website_photos_deep_20261215.sql'))) {
    assert.equal(c.kind, 'venue_website');
    assert.ok(c.title && c.site);
  }
});

test('048 carries only open licenses with author and source page', () => {
  for (const c of credits(read('048_cc_venue_photos_20261215.sql'))) {
    assert.ok(['flickr_cc', 'wikimedia_commons'].includes(c.kind));
    assert.match(c.license, /^(CC BY(-SA)? [1-4]\.0|CC0 1\.0)$/);
    assert.doesNotMatch(c.license + c.license_url, /NC|ND|-nc|-nd/i);
    assert.ok(c.author);
    if (c.kind === 'flickr_cc') assert.match(c.source_url, /^https:\/\/(www\.)?flickr\.com\/photos\//);
    else assert.match(c.source_url, /^https:\/\/commons\.wikimedia\.org\//);
  }
});

test('049 hide is reversible, sticky and never deletes', () => {
  const sql = read('049_hide_closed_listings_20261215.sql');
  assert.ok(sql.includes('v.hidden_at IS NULL'));
  assert.ok(sql.includes('v.hidden_reason IS NULL'));
  assert.ok(sql.includes('v.photo_credit IS NULL'));
  assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE|INSERT)\b/i);
  assert.doesNotMatch(sql, /is_active\s*=/);
  const hidden = [...sql.matchAll(/^  \('([0-9a-f-]{36})', '([a-z_]+)'/gm)];
  assert.ok(hidden.length > 0);
  const rules = new Set(['website_hijacked_spam', 'website_redirects_to_spam', 'website_parked_or_expired',
    'website_redirects_to_other_business', 'website_redirects_to_unrelated_site', 'not_a_venue']);
  for (const m of hidden) assert.ok(rules.has(m[2]), m[2]);
  assert.equal(new Set(hidden.map(m => m[1])).size, hidden.length);
  for (const p of PHOTO_MIGRATIONS) {
    const ids = new Set(rows(read(p)).map(m => m[1]));
    for (const m of hidden) assert.equal(ids.has(m[1]), false, 'a hidden venue gets no new photo');
  }
});
