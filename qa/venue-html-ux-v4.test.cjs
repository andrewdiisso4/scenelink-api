'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { renderVenuePage } = require('../src/services/venue-html');

describe('venue-html UX pass v4', () => {
  const sampleVenue = {
    id: '11111111-2222-3333-4444-555555555555',
    slug: 'carmelinas-north-end',
    name: "Carmelina's",
    type: 'restaurant',
    cuisine: 'Italian',
    neighborhood: 'North End',
    city: 'Boston',
    state: 'MA',
    address: '307 Hanover St, Boston, MA',
    lat: 42.3642,
    lng: -71.0539,
    image_url: 'https://example.com/carmelinas.jpg',
    field_provenance: {},
  };

  it('does not duplicate city or state when street address already includes them', () => {
    const html = renderVenuePage(sampleVenue);
    assert.ok(html.includes('307 Hanover St, Boston, MA'), 'expected formatted address');
    assert.ok(!html.includes('Boston, MA, Boston'), 'must not duplicate Boston, MA');
  });

  it('appends city and state when street address only has the street', () => {
    const html = renderVenuePage({ ...sampleVenue, address: '307 Hanover St' });
    assert.ok(html.includes('307 Hanover St, Boston, MA'));
  });

  it('renders Plan a night carry link and Directions link in hero actions', () => {
    const html = renderVenuePage(sampleVenue);
    assert.ok(html.includes('/plan-with-friends?venue_id=' + sampleVenue.id), 'expected Plan a night carry href');
    assert.ok(html.includes('data-sl-directions'), 'expected Directions link attribute');
    assert.ok(html.includes('data-lat="42.3642"'), 'expected Directions lat');
    assert.ok(html.includes('data-lng="-71.0539"'), 'expected Directions lng');
  });

  it('marks hero figure with data-sl-venue-hero for graceful broken-image fallback', () => {
    const html = renderVenuePage(sampleVenue);
    assert.ok(html.includes('data-sl-venue-hero'), 'expected hero fallback hook');
  });
});
