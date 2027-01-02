'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, randomBytes} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const {PGlite} = require('@electric-sql/pglite');
const {MATRIX, can} = require('../src/business/permissions');

test('permission matrix keeps owner, manager, and staff distinct', () => {
  assert.equal(can('owner', 'team.manage'), true);
  assert.equal(can('owner', 'billing.manage'), true);
  assert.equal(can('owner', 'claim.transfer'), true);
  assert.equal(can('manager', 'listing.write'), true);
  assert.equal(can('manager', 'photos.write'), true);
  assert.equal(can('manager', 'promotions.write'), true);
  assert.equal(can('manager', 'team.manage'), false);
  assert.equal(can('manager', 'billing.manage'), false);
  assert.equal(can('staff', 'events.write'), true);
  assert.equal(can('staff', 'reviews.write'), true);
  assert.equal(can('staff', 'analytics.read'), true);
  assert.equal(can('staff', 'listing.write'), false);
  assert.equal(can('staff', 'photos.write'), false);
  assert.equal(can('staff', 'promotions.write'), false);
  assert.equal(can('staff', 'team.manage'), false);
  assert.deepEqual(Object.keys(MATRIX).sort(), ['manager', 'owner', 'staff']);
});

test('team invites, roles, and venue isolation are enforced on the server', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const venueA = randomUUID(), venueB = randomUUID(), otherVenue = randomUUID();
  await db.exec(`
    CREATE TABLE venues(id uuid PRIMARY KEY, name text, type text, neighborhood text, city text, image_url text, cover_image_url text, is_active boolean DEFAULT true, is_claimed boolean DEFAULT true, needs_manual_review boolean, rating numeric, review_count integer, hours_display text, slug text, lat double precision, lng double precision, updated_at timestamptz);
    CREATE TABLE users(id uuid PRIMARY KEY, email text, display_name text, role text DEFAULT 'user', is_active boolean DEFAULT true, is_suspended boolean DEFAULT false, is_private boolean DEFAULT false, allow_messages boolean DEFAULT true, email_verified_at timestamptz DEFAULT now(), verified_email text, auth_version int DEFAULT 0);
    CREATE TABLE auth_revocations(token_hash text PRIMARY KEY, expires_at timestamptz);
    CREATE TABLE events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, description text, category text, venue_id uuid, venue_name text, venue_slug text, venue_neighborhood text, date date, start_time text, end_time text, price text, event_url text, source text, is_active boolean DEFAULT true, lat double precision, lng double precision, created_by_business_id uuid, created_at timestamptz DEFAULT now());
  `);
  await db.query("INSERT INTO venues(id,name,slug) VALUES ($1,'Harbor Room','harbor'),($2,'Annex Room','annex'),($3,'Other Room','other')", [venueA, venueB, otherVenue]);

  function substitute(path, exports) {
    const id = require.resolve(path), old = require.cache[id];
    require.cache[id] = {id, filename: id, loaded: true, exports};
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }
  substitute('../src/config/database', {query: db.query.bind(db), connect: async () => ({query: db.query.bind(db), release() {}})});
  substitute('../src/services/mailer', {isReady: () => false, sendMail: async () => ({ok: false})});

  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  t.after(() => { if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret; });

  const business = require('../src/routes/business');
  await business.initialize();
  await db.exec('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS auth_version int NOT NULL DEFAULT 0');
  await db.exec('ALTER TABLE business_users ADD COLUMN IF NOT EXISTS owner_name varchar(255)');
  await db.exec('CREATE TABLE IF NOT EXISTS business_auth_revocations(token_hash text PRIMARY KEY, business_user_id uuid, expires_at timestamptz)');
  await require('../src/routes/business').initialize();

  const ownerId = randomUUID();
  const managerId = randomUUID();
  const staffId = randomUUID();
  const strangerId = randomUUID();
  await db.query("INSERT INTO business_users(id,email,password_hash,venue_name,venue_id,status,auth_version) VALUES ($1,'owner@venue.test','x','Harbor Room',$2,'active',0)", [ownerId, venueA]);
  await db.query('INSERT INTO business_venues(business_user_id,venue_id,is_primary) VALUES ($1,$2,true),($1,$3,false)', [ownerId, venueA, venueB]);
  await db.query("INSERT INTO users(id,email,display_name,verified_email) VALUES ($1,'manager@venue.test','Morgan Manager','manager@venue.test'),($2,'staff@venue.test','Sam Staff','staff@venue.test'),($3,'other@venue.test','Other Person','other@venue.test')", [managerId, staffId, strangerId]);

  const app = express();
  app.use(express.json());
  app.use('/api/business', require('../src/routes/business-team'));
  app.use('/api/business', business);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

  const auth = require('../src/middleware/auth');
  const ownerToken = auth.generateBusinessToken({id: ownerId, auth_version: 0});
  const managerToken = auth.generateToken({id: managerId, role: 'user', auth_version: 0});
  const staffToken = auth.generateToken({id: staffId, role: 'user', auth_version: 0});
  const strangerToken = auth.generateToken({id: strangerId, role: 'user', auth_version: 0});

  async function api(path, {method = 'GET', token, body} = {}) {
    const headers = {'Content-Type': 'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/business' + path, {
      method, headers, body: body && JSON.stringify(body),
    });
    return {status: res.status, data: await res.json()};
  }

  const inviteManager = await api('/team/invites', {method: 'POST', token: ownerToken, body: {email: 'manager@venue.test', role: 'manager', venue_ids: [venueA, venueB]}});
  assert.equal(inviteManager.status, 201);
  assert.equal(inviteManager.data.invite.email, 'manager@venue.test');
  assert.match(inviteManager.data.accept_url, /token=[0-9a-f]{64}/);
  const managerInviteToken = new URL(inviteManager.data.accept_url).searchParams.get('token');

  const preview = await api('/team/invites/preview?token=' + managerInviteToken);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.role, 'manager');
  assert.equal(preview.data.venues.length, 2);
  assert.equal(preview.data.invited_by, 'Harbor Room');

  assert.equal((await api('/team/invites/accept', {method: 'POST', token: strangerToken, body: {token: managerInviteToken}})).status, 403);
  const accepted = await api('/team/invites/accept', {method: 'POST', token: managerToken, body: {token: managerInviteToken}});
  assert.equal(accepted.status, 200);
  assert.equal((await api('/team/invites/accept', {method: 'POST', token: managerToken, body: {token: managerInviteToken}})).status, 400);

  const inviteStaff = await api('/team/invites', {method: 'POST', token: ownerToken, body: {email: 'staff@venue.test', role: 'staff', venue_ids: [venueA]}});
  const staffInviteToken = new URL(inviteStaff.data.accept_url).searchParams.get('token');
  assert.equal((await api('/team/invites/accept', {method: 'POST', token: staffToken, body: {token: staffInviteToken}})).status, 200);

  const managerMe = await api('/me', {token: managerToken});
  assert.equal(managerMe.status, 200);
  assert.equal(managerMe.data.user.team_role, 'manager');
  assert.equal((await api('/venue?venue_id=' + venueA, {method: 'PATCH', token: managerToken, body: {hours_display: 'Tue-Sat 5-11', expected_active_venue_id: venueA}})).status, 200);
  assert.equal((await api('/venue?venue_id=' + otherVenue, {token: managerToken})).status, 403);

  assert.equal((await api('/venue?venue_id=' + venueA, {method: 'PATCH', token: staffToken, body: {hours_display: 'nope', expected_active_venue_id: venueA}})).status, 403);
  assert.equal((await api('/photos?venue_id=' + venueA, {method: 'POST', token: staffToken, body: {url: 'https://example.test/a.jpg'}})).status, 403);
  assert.equal((await api('/promos?venue_id=' + venueA, {method: 'POST', token: staffToken, body: {title: 'Nope'}})).status, 403);
  assert.equal((await api('/events?venue_id=' + venueA, {token: staffToken})).status, 200);
  assert.equal((await api('/team?venue_id=' + venueA, {token: staffToken})).status, 403);
  assert.equal((await api('/team?venue_id=' + venueA, {token: managerToken})).status, 403);
  assert.equal((await api('/team/invites', {method: 'POST', token: managerToken, body: {email: 'x@venue.test', role: 'owner', venue_ids: [venueA]}})).status, 403);

  const team = await api('/team?venue_id=' + venueA, {token: ownerToken});
  assert.equal(team.status, 200);
  const staffMember = team.data.members.find(row => row.email === 'staff@venue.test');
  const ownerMember = team.data.members.find(row => row.role === 'owner');
  assert.ok(staffMember && ownerMember);
  assert.equal((await api('/team/members/' + ownerMember.id, {method: 'PATCH', token: ownerToken, body: {venue_id: venueA, role: 'staff'}})).status, 409);
  assert.equal((await api('/team/members/' + ownerMember.id + '?venue_id=' + venueA, {method: 'DELETE', token: ownerToken})).status, 409);

  assert.equal((await api('/team/members/' + staffMember.id, {method: 'PATCH', token: ownerToken, body: {venue_id: venueA, role: 'manager'}})).status, 200);
  assert.equal((await api('/venue?venue_id=' + venueA, {method: 'PATCH', token: staffToken, body: {hours_display: 'Now a manager', expected_active_venue_id: venueA}})).status, 200);

  assert.equal((await api('/team/members/' + staffMember.id + '?venue_id=' + venueA, {method: 'DELETE', token: ownerToken})).status, 200);
  assert.equal((await api('/venue?venue_id=' + venueA, {token: staffToken})).status, 401);
  assert.equal((await api('/me', {token: staffToken})).status, 401);

  const audit = await api('/team?venue_id=' + venueA, {token: ownerToken});
  assert.ok(audit.data.audit.some(row => row.action === 'invite.created'));
  assert.ok(audit.data.audit.some(row => row.action === 'member.removed'));
});
