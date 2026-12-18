'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');

test('complete business claim flow: venue_id + verification fields, emails, admin review, owner photos/promos, and owner events with map pin', async t => {
  const db = new PGlite();
  t.after(() => db.close());

  const venueId = randomUUID();
  const secondVenueId = randomUUID();
  const adminId = randomUUID();

  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY,
      email text,
      username text,
      role text,
      is_admin boolean DEFAULT false,
      is_active boolean DEFAULT true,
      is_suspended boolean DEFAULT false,
      is_private boolean DEFAULT false,
      allow_messages boolean DEFAULT true,
      email_verified_at timestamptz DEFAULT now(),
      verified_email text DEFAULT 'admin@scenelink.test',
      auth_version integer DEFAULT 1
    );
    CREATE TABLE auth_revocations (
      token_hash text PRIMARY KEY,
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE business_auth_revocations (
      token_hash text PRIMARY KEY,
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE venues (
      id uuid PRIMARY KEY,
      slug text UNIQUE,
      name text NOT NULL,
      type text,
      category text,
      cuisine text,
      genre text,
      address text,
      neighborhood text,
      city text DEFAULT 'Boston',
      state text DEFAULT 'MA',
      zip_code text,
      lat double precision,
      lng double precision,
      description text,
      short_desc text,
      phone text,
      website text,
      email text,
      price_level integer,
      price_label text,
      hours_json jsonb,
      hours_display text,
      is_open_now boolean,
      image_url text,
      image_urls jsonb,
      cover_image_url text,
      rating numeric,
      review_count integer,
      buzz_score numeric,
      going_count integer,
      friends_going integer,
      cover_charge text,
      dress_code text,
      tags jsonb,
      badges jsonb,
      features jsonb,
      vibe text,
      vibe_tags jsonb,
      highlight text,
      why_hot text,
      pair_with text,
      spotlight boolean DEFAULT false,
      trending boolean DEFAULT false,
      featured boolean DEFAULT false,
      time_slot text,
      is_active boolean DEFAULT true,
      is_claimed boolean DEFAULT false,
      reservation_url text,
      opentable_url text,
      resy_url text,
      yelp_url text,
      google_maps_url text,
      place_id text,
      source text,
      field_provenance jsonb,
      google_place_id text,
      google_photo_names jsonb,
      has_real_photo boolean DEFAULT false,
      photo_source text,
      photo_credit jsonb,
      website_live boolean,
      reservation_live boolean,
      reservation_provider text,
      business_status text,
      needs_manual_review boolean DEFAULT false,
      review_reasons jsonb,
      data_quality_score numeric,
      enriched_at timestamptz,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      title text NOT NULL,
      description text,
      category text,
      venue_id uuid REFERENCES venues(id) ON DELETE SET NULL,
      venue_name text,
      venue_slug text,
      venue_neighborhood text,
      image_url text,
      date date,
      start_time text,
      end_time text,
      price text,
      is_featured boolean DEFAULT false,
      is_live boolean DEFAULT false,
      attending_count integer DEFAULT 0,
      rating numeric(2,1),
      event_url text,
      lat double precision,
      lng double precision,
      is_active boolean DEFAULT true,
      source text,
      source_url text,
      source_review_status text,
      source_reviewed_at timestamptz,
      created_by_business_id uuid,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE admin_audit_log (
      id bigserial PRIMARY KEY,
      admin_user_id uuid,
      admin_via text,
      action text NOT NULL,
      target_type text,
      target_id text,
      details jsonb,
      created_at timestamptz DEFAULT now()
    );
  `);

  await db.query(
    `INSERT INTO users (id, email, username, role, is_admin) VALUES ($1, 'admin@scenelink.test', 'admin', 'admin', true)`,
    [adminId]
  );
  await db.query(
    `INSERT INTO venues (id, slug, name, type, neighborhood, address, lat, lng, website, is_active, is_claimed)
     VALUES ($1, 'harbor-tavern', 'Harbor Tavern', 'bar', 'Seaport', '120 Seaport Blvd', 42.3519, -71.0445, 'https://harbortavern.example.com', true, false),
            ($2, 'north-end-bistro', 'North End Bistro', 'restaurant', 'North End', '88 Hanover St', 42.3647, -71.0542, 'https://northendbistro.example.com', true, false)`,
    [venueId, secondVenueId]
  );

  function substitute(modPath, exportsObj) {
    const id = require.resolve(modPath);
    const old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports: exportsObj };
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }

  const dbPool = {
    query: db.query.bind(db),
    connect: async () => ({ query: db.query.bind(db), release() {} }),
  };
  substitute('../src/config/database', dbPool);

  const realMailer = require('../src/services/mailer');
  const sentEmails = [];
  substitute('../src/services/mailer', {
    ...realMailer,
    isReady: () => true,
    sendMail: async msg => { sentEmails.push(msg); return { ok: true, messageId: 'mock-' + sentEmails.length }; },
  });

  const oldSecret = process.env.JWT_SECRET;
  const oldBase = process.env.APP_BASE_URL;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  process.env.APP_BASE_URL = 'https://scenelink.app';
  t.after(() => {
    if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret;
    if (oldBase === undefined) delete process.env.APP_BASE_URL; else process.env.APP_BASE_URL = oldBase;
  });

  // Clear cached route modules so they pick up our substituted pool & mailer
  for (const p of ['../src/routes/business', '../src/routes/admin-upgrade', '../src/routes/venues', '../src/middleware/auth']) {
    delete require.cache[require.resolve(p)];
  }
  const businessRouter = require('../src/routes/business');
  await businessRouter.initialize();
  await db.exec('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS auth_version integer DEFAULT 0');
  const adminUpgradeRouter = require('../src/routes/admin-upgrade');
  const venuesRouter = require('../src/routes/venues');
  const { renderVenuePage } = require('../src/services/venue-html');
  const auth = require('../src/middleware/auth');
  const adminToken = auth.generateToken({ id: adminId, email: 'admin@scenelink.test', username: 'admin', role: 'admin', is_admin: true, auth_version: 1 });

  const app = express();
  app.use(express.json());
  app.use('/api/business', businessRouter);
  app.use('/api/admin', adminUpgradeRouter);
  app.use('/api/venues', venuesRouter);

  const server = app.listen(0);
  t.after(() => server.close());
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function req(method, path, body, token) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(baseUrl + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  // 1. Live venue search finds Harbor Tavern (unclaimed)
  const searchRes = await req('GET', '/api/business/venues/search?q=Harbor');
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.venues.length, 1);
  assert.equal(searchRes.json.venues[0].id, venueId);
  assert.equal(searchRes.json.venues[0].claimed, false);

  // 2. Public venue before claim shows no owner photos/promos and SSR shows "Own this venue? Claim it"
  const pubBefore = await req('GET', `/api/venues/${venueId}`);
  assert.equal(pubBefore.status, 200);
  assert.equal(pubBefore.json.is_claimed, false);
  assert.deepEqual(pubBefore.json.owner_photos, []);
  assert.deepEqual(pubBefore.json.active_promos, []);
  const ssrBefore = renderVenuePage(pubBefore.json);
  assert.match(ssrBefore, /Own this venue\?/);
  assert.match(ssrBefore, new RegExp(`venue_id=${venueId}`));
  assert.doesNotMatch(ssrBefore, /Verified owner/);

  // 3. Submit claim with explicit venue_id + ownership verification fields
  const claimRes = await req('POST', '/api/business/claim', {
    venue_id: venueId,
    venue_name: 'Harbor Tavern',
    email: 'owner@harbortavern.example.com',
    password: 'StrongPassword123!',
    owner_name: 'Alex Rivera',
    owner_role: 'General Manager',
    phone: '617-555-0142',
    website: 'https://harbortavern.example.com',
    verification_note: 'Calling from main venue line; IG @harbortavernbos',
  });
  assert.equal(claimRes.status, 202);
  assert.equal(claimRes.json.ok, true);
  assert.equal(claimRes.json.pending_review, true);
  assert.equal(claimRes.json.user.venue_id, venueId);
  assert.equal(claimRes.json.user.owner_name, 'Alex Rivera');
  assert.equal(claimRes.json.user.owner_role, 'General Manager');

  // Emails sent: applicant confirmation + admin alert
  assert.equal(sentEmails.length, 2);
  const applicantMail = sentEmails.find(m => m.to === 'owner@harbortavern.example.com');
  const adminMail = sentEmails.find(m => m.to === 'info@scenelink.app');
  assert.ok(applicantMail, 'applicant confirmation email sent');
  assert.match(applicantMail.subject, /Harbor Tavern/);
  assert.ok(adminMail, 'admin notification email sent');
  assert.match(adminMail.text, /Alex Rivera/);
  assert.match(adminMail.text, /General Manager/);
  assert.match(adminMail.text, /@harbortavernbos/);

  // 4. Admin sees verification fields in GET /api/admin/claims
  const listClaims = await req('GET', '/api/admin/claims?status=pending', null, adminToken);
  assert.equal(listClaims.status, 200);
  assert.equal(listClaims.json.claims.length, 1);
  const claimRow = listClaims.json.claims[0];
  assert.equal(claimRow.owner_name, 'Alex Rivera');
  assert.equal(claimRow.owner_role, 'General Manager');
  assert.equal(claimRow.verification_note, 'Calling from main venue line; IG @harbortavernbos');
  assert.equal(claimRow.matched_venue_name, 'Harbor Tavern');

  // 5. Admin approves claim -> sends approval email with /business/login link
  sentEmails.length = 0;
  const approveRes = await req('POST', `/api/admin/claims/${claimRow.id}/approve`, { note: 'Verified via phone' }, adminToken);
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.json.status, 'active');
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'owner@harbortavern.example.com');
  assert.match(sentEmails[0].subject, /approved/i);
  assert.match(sentEmails[0].text, /https:\/\/scenelink\.app\/business\/login/);

  // 6. Second claim rejected -> sends polite rejection email with reason
  const secondClaim = await req('POST', '/api/business/claim', {
    venue_id: secondVenueId,
    venue_name: 'North End Bistro',
    email: 'fake@example.com',
    password: 'StrongPassword123!',
    owner_name: 'Unverified Person',
  });
  assert.equal(secondClaim.status, 202);
  sentEmails.length = 0;
  const rejectRes = await req('POST', `/api/admin/claims/${secondClaim.json.user.id}/reject`, { note: 'Could not verify work email' }, adminToken);
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.json.status, 'disabled');
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'fake@example.com');
  assert.match(sentEmails[0].text, /Could not verify work email/);

  // 7. Approved owner signs in, adds photo + active promo + expired promo
  const loginRes = await req('POST', '/api/business/login', {
    email: 'owner@harbortavern.example.com',
    password: 'StrongPassword123!',
  });
  assert.equal(loginRes.status, 200);
  const ownerToken = loginRes.json.token;

  const photoRes = await req('POST', '/api/business/photos', {
    url: 'https://cdn.harbortavern.example.com/patio.jpg',
    caption: 'Waterfront sunset patio',
  }, ownerToken);
  assert.equal(photoRes.status, 200);

  const activePromoRes = await req('POST', '/api/business/promos', {
    title: 'Half-Price Oysters',
    description: 'Daily 4–6 PM at the raw bar',
    is_active: true,
  }, ownerToken);
  assert.equal(activePromoRes.status, 200);

  const expiredPromoRes = await req('POST', '/api/business/promos', {
    title: 'Last Year Special',
    description: 'Expired promo should not appear publicly',
    ends_at: '2020-01-01T00:00:00Z',
    is_active: true,
  }, ownerToken);
  assert.equal(expiredPromoRes.status, 200);

  // 8. Public venue detail + SSR now surface owner photos + only active promos, hide claim CTA, show Verified owner
  const pubAfter = await req('GET', `/api/venues/slug/harbor-tavern`);
  assert.equal(pubAfter.status, 200);
  assert.equal(pubAfter.json.is_claimed, true);
  assert.equal(pubAfter.json.owner_photos.length, 1);
  assert.equal(pubAfter.json.owner_photos[0].caption, 'Waterfront sunset patio');
  assert.equal(pubAfter.json.active_promos.length, 1);
  assert.equal(pubAfter.json.active_promos[0].title, 'Half-Price Oysters');

  const ssrAfter = renderVenuePage(pubAfter.json);
  assert.doesNotMatch(ssrAfter, /Own this venue\?/);
  assert.match(ssrAfter, /Verified owner/);
  assert.match(ssrAfter, /Half-Price Oysters/);
  assert.match(ssrAfter, /Waterfront sunset patio/);

  // 9. Owner Event CRUD: create inherits venue lat/lng for map pin, list returns it, delete removes it
  const createEv = await req('POST', '/api/business/events', {
    title: 'Friday Harbor Jazz Night',
    date: '2026-12-25',
    start_time: '20:00',
    end_time: '23:00',
    category: 'Live Music',
    price: 'Free entry',
    event_url: 'https://harbortavern.example.com/jazz',
    description: 'Live trio on the waterfront terrace.',
  }, ownerToken);
  assert.equal(createEv.status, 201);
  assert.equal(createEv.json.ok, true);
  assert.equal(createEv.json.event.lat, 42.3519);
  assert.equal(createEv.json.event.lng, -71.0445);
  assert.equal(createEv.json.event.source, 'official_venue');
  assert.equal(createEv.json.event.venue_slug, 'harbor-tavern');

  const listEv = await req('GET', '/api/business/events', null, ownerToken);
  assert.equal(listEv.status, 200);
  assert.equal(listEv.json.events.length, 1);
  assert.equal(listEv.json.events[0].title, 'Friday Harbor Jazz Night');

  const delEv = await req('DELETE', `/api/business/events/${createEv.json.event.id}`, null, ownerToken);
  assert.equal(delEv.status, 200);
  assert.equal(delEv.json.ok, true);

  const listAfterDel = await req('GET', '/api/business/events', null, ownerToken);
  assert.equal(listAfterDel.json.events.length, 0);
});
