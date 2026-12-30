'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../src/services/venue-helpers');
const D = require('../src/services/venue-duplicate-discovery');

const website = {kind: 'venue_website', url: 'https://example-venue.com/hero.jpg', source_url: 'https://example-venue.com/', observed_at: '2026-12-15'};
const commons = {kind: 'wikimedia_commons', url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Front.jpg/1280px-Front.jpg',
  source_url: 'https://commons.wikimedia.org/wiki/File:Front.jpg', author: 'Jane Doe', license: 'CC BY-SA 4.0',
  license_url: 'https://creativecommons.org/licenses/by-sa/4.0/', title: 'Front.jpg', observed_at: '2026-12-15'};
const street = {kind: 'mapillary', image_id: '1234567890123', source_url: 'https://www.mapillary.com/app/?pKey=1234567890123',
  author: 'mapper1', license: 'CC BY-SA 4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/'};

test('credited photos carry their credit and report link and never leak into uncredited image fields', () => {
  const row = {id: 'a', slug: 'x-venue', name: 'X', photo_source: 'venue_website', photo_credit: website,
    has_real_photo: true, thumbnail_url: null, image_url: null, cover_image_url: null, image_urls: []};
  const v = H.publicVenue(row);
  assert.equal(v.thumbnail_url, null);
  assert.equal(v.image_url, null);
  assert.equal(v.has_real_photo, true);
  assert.equal(v.photo_credit.url, website.url);
  assert.equal(v.photo_credit.credit_text, 'Photo via venue website');
  assert.equal(v.photo_credit.report_url, '/contact.html?subject=photo&venue=x-venue');
  assert.equal(Object.hasOwn(v, 'hidden_reason'), false);
});

test('commons and street-view credits require author and license; street view resolves through the API', () => {
  assert.equal(H.creditedPhotoFor({photo_credit: commons}).author, 'Jane Doe');
  assert.equal(H.creditedPhotoFor({photo_credit: {...commons, author: ''}}), null);
  assert.equal(H.creditedPhotoFor({photo_credit: street}), null, 'street view stays hidden until the proxy token is configured');
  process.env.MAPILLARY_CLIENT_TOKEN = 'test-token';
  const s = H.creditedPhotoFor({photo_credit: street});
  assert.equal(s.url, '/api/street-photo/1234567890123');
  assert.equal(s.street_view, true);
  assert.equal(s.credit_text, 'Street view © Mapillary contributors, CC BY-SA 4.0');
  assert.equal(H.creditedPhotoFor({photo_credit: {...street, image_id: '../x'}}), null);
  assert.equal(H.publicPhoto({photo_credit: street}).has_real_photo, false);
  delete process.env.MAPILLARY_CLIENT_TOKEN;
  assert.equal(H.creditedPhotoFor({photo_credit: {...website, kind: 'unsplash'}}), null);
  assert.equal(H.creditedPhotoFor({photo_credit: {...website, url: 'https://images.unsplash.com/a.jpg'}}), null);
  assert.equal(H.creditedPhotoFor({photo_source: 'google_live', photo_credit: website}), null);
});

test('photo credit SQL reads the column only when the schema has it', () => {
  assert.equal(H.photoCreditSQL('v', null), 'NULL::jsonb AS photo_credit');
  assert.equal(H.photoCreditSQL('v', {photo_credit: true}), 'v.photo_credit AS photo_credit');
  assert.throws(() => H.photoCreditSQL('v;drop', {photo_credit: true}));
});

test('hidden venues drop out of discovery predicates without to_jsonb once the column exists', () => {
  assert.equal(D.visibleDiscoveryHotSQL('v', {duplicate_of: false, duplicate_review: false, hidden_at: true}), 'v.hidden_at IS NULL');
  const both = D.visibleDiscoveryHotSQL('v', {duplicate_of: true, duplicate_review: true, hidden_at: true});
  assert.ok(both.startsWith('(v.hidden_at IS NULL AND ('));
  assert.equal(both.includes('to_jsonb('), false);
  assert.ok(D.visibleDiscoveryVenueSQL('v').includes("(to_jsonb(v)->>'hidden_at') IS NULL"));
});

test('migration 044 only adds columns and an index', () => {
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '../migrations/044_venue_photo_credit_hide.sql'), 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS photo_credit jsonb/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS hidden_at timestamptz/);
  assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bDROP\b/i);
});

test('photo and hide data migrations are guarded, idempotent and never touch image_url or delete', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const m41 = fs.readFileSync(path.join(__dirname, '..', 'migrations', '045_free_venue_photos_20261215.sql'), 'utf8');
  const m42 = fs.readFileSync(path.join(__dirname, '..', 'migrations', '046_hide_unverifiable_venues_20261215.sql'), 'utf8');
  for (const guard of ['v.photo_credit IS NULL', 'v.photo_source IS NULL', 'v.has_real_photo IS NOT TRUE', 'v.image_url IS NULL']) assert.ok(m41.includes(guard), guard);
  assert.doesNotMatch(m41, /SET[\s\S]*\b(image_url|cover_image_url|image_urls)\s*=/);
  assert.doesNotMatch(m41, /fbcdn|scontent/i, 'no expiring Mapillary CDN links are stored');
  for (const guard of ['v.hidden_at IS NULL', 'v.hidden_reason IS NULL', "<> 'OPERATIONAL'"]) assert.ok(m42.includes(guard), guard);
  for (const sql of [m41, m42]) assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE)\b/i);
});
