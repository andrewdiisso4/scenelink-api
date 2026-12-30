'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../src/services/venue-helpers');

const read = name => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
const FIX = read('050_borderline_websites_photos_20261216.sql');
const HIDE = read('051_hide_closed_borderline_20261216.sql');
const [websiteBlock, photoBlock] = FIX.split(/\n\nUPDATE venues v SET\n  photo_credit/);
const websites = [...websiteBlock.matchAll(/^  \('([0-9a-f-]{36})', (NULL|'(?:[^']|'')*'), '((?:[^']|'')*)'\),?$/gm)];
const photos = [...photoBlock.matchAll(/^  \('([0-9a-f-]{36})', '(.*)'::jsonb\),?$/gm)]
  .map(m => [m[1], JSON.parse(m[2].replace(/''/g, "'"))]);
const hides = [...HIDE.matchAll(/^  \('([0-9a-f-]{36})', '((?:[^']|'')*)', '(.*)'::jsonb\),?$/gm)]
  .map(m => [m[1], m[2], JSON.parse(m[3].replace(/''/g, "'"))]);

test('050 website corrections are guarded, keep the previous value, and point at https pages', () => {
  assert.ok(websites.length > 0);
  assert.ok(websiteBlock.includes('v.website IS NOT DISTINCT FROM d.old_website'), 'only rows still holding the checked value');
  assert.ok(websiteBlock.includes('v.hidden_at IS NULL'));
  assert.match(websiteBlock, /'previous', d\.old_website/);
  assert.match(websiteBlock, /'status', 'manually_verified'/);
  const ids = websites.map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'one correction per venue');
  for (const m of websites) {
    assert.match(m[3], /^https:\/\/[a-z0-9.-]+\//, m[3]);
    assert.doesNotMatch(m[3], /yelp|google|facebook|instagram|doordash|ubereats|grubhub|tripadvisor|zomato|\.top\//i);
    assert.notEqual(m[2], "'" + m[3] + "'", 'a correction changes the value');
  }
});

test('050 photos only fill venues with no photo, never image fields, and carry a website credit', () => {
  for (const guard of ['v.photo_credit IS NULL', 'v.photo_source IS NULL', 'v.has_real_photo IS NOT TRUE',
    'v.image_url IS NULL', 'v.cover_image_url IS NULL', 'v.hidden_at IS NULL']) assert.ok(photoBlock.includes(guard), guard);
  assert.ok(photos.length > 0);
  assert.equal(new Set(photos.map(p => p[1].url)).size, photos.length, 'no image shared by two venues');
  for (const [, c] of photos) {
    assert.equal(c.kind, 'venue_website');
    assert.match(c.url, /^https:\/\//);
    assert.ok(c.title && c.site);
    assert.ok(H.creditedPhotoFor({photo_source: c.kind, photo_credit: c}), c.url);
  }
  const fixed = new Set(websites.map(m => m[1]));
  for (const [id] of photos) assert.ok(fixed.has(id), "photos only come from a corrected site");
});

test('051 hides are reversible, sticky, evidenced and never overlap the corrections', () => {
  assert.ok(HIDE.includes('v.hidden_at IS NULL'));
  assert.ok(HIDE.includes('v.hidden_reason IS NULL'));
  assert.match(HIDE, /'rule', 'permanently_closed_reported'/);
  assert.ok(hides.length > 0);
  for (const [, detail, ev] of hides) {
    assert.ok(detail.length > 20);
    assert.match(ev.source_url, /^https:\/\//);
    assert.doesNotMatch(ev.source_url, /yelp\.|google\./i, 'closure evidence never comes from Yelp or Google');
  }
  const hidden = new Set(hides.map(h => h[0]));
  assert.equal(hidden.size, hides.length);
  for (const m of websites) assert.equal(hidden.has(m[1]), false);
  for (const [id] of photos) assert.equal(hidden.has(id), false);
});

test('050 and 051 never delete, drop, truncate or insert', () => {
  for (const sql of [FIX, HIDE]) {
    assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE|INSERT)\b/i);
    assert.doesNotMatch(sql, /is_active\s*=/);
    assert.doesNotMatch(sql, /SET[\s\S]*\b(image_url|cover_image_url|thumbnail_url)\s*=/);
  }
});
