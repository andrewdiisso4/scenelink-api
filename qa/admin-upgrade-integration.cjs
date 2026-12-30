'use strict';
// Admin portal upgrade over real localhost HTTP, JWT sessions and the migrated schema (migration 052).
// Fixture rows are fictional and stay inside this isolated test database.
const assert = require('node:assert/strict');

module.exports = async function ({ api, pool, check, crypto, req }) {
  // Always contains a letter: /api/events/track drops search terms with 7+ digits in a row (phone numbers),
  // so an all-digit random hex suffix used to make the stored-search assertions fail at random.
  const suffix = 'q' + crypto.randomBytes(4).toString('hex').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]);
  const password = 'Admin upgrade fixture password ' + suffix;
  const hash = await req('bcryptjs').hash(password, 4);
  const resetLimits = () => { req('./src/middleware/rateLimits').authLimiter.resetKey('127.0.0.1'); const l = req('./src/launch/router').authLimit; if (l) l.resetKey('127.0.0.1'); };
  async function user(label, role = 'user') {
    const email = 'admin-up.' + label + '.' + suffix + '@example.invalid';
    await pool.query("INSERT INTO users(email, username, display_name, password_hash, role, email_verified_at, verified_email) VALUES ($1::text,$2,$3,$4,$5,NOW(),$1::text)", [email, 'adm_up_' + label + '_' + suffix, 'Admin Upgrade ' + label, hash, role]);
    resetLimits();
    const out = await api('POST', '/auth/login', { email, password });
    return { ...out.user, email, token: out.token };
  }
  async function venue(fields) {
    const id = crypto.randomUUID();
    const v = { name: 'Fixture venue ' + crypto.randomBytes(3).toString('hex'), is_active: true, ...fields };
    const cols = Object.keys(v);
    await pool.query('INSERT INTO venues(id, slug, ' + cols.join(', ') + ') VALUES ($1, $2, ' + cols.map((_, i) => '$' + (i + 3)).join(', ') + ')', [id, 'fixture-' + id.slice(0, 8), ...cols.map(c => v[c])]);
    return id;
  }
  const admin = await user('admin', 'admin');
  const member = await user('member');
  const T = admin.token;

  await check('admin upgrade: every new admin API rejects members and anonymous callers', async () => {
    for (const [m, route] of [['GET', '/admin/analytics'], ['GET', '/admin/data-quality'], ['GET', '/admin/users/directory'], ['GET', '/admin/titles'], ['GET', '/admin/notes'], ['GET', '/admin/moderation'], ['GET', '/admin/claims'], ['GET', '/admin/imports'], ['POST', '/admin/imports/csv/preview'], ['GET', '/admin/audit']]) {
      await api(m, route, m === 'POST' ? { csv: 'name\nX' } : undefined, member.token, 403);
      await api(m, route, m === 'POST' ? { csv: 'name\nX' } : undefined, null, 401);
    }
  });

  await check('admin upgrade: /api/events/track validates names, strips PII and needs an anonymous session id', async () => {
    await api('POST', '/events/track', { events: [{ event: 'page_view', path: '/explore' }] }, null, 400);
    const sid = 'anon_' + suffix + 'abcdef';
    const r = await api('POST', '/events/track', { session_id: sid, events: [
      { event: 'page_view', path: '/explore?email=a@b.co', props: { path: '/explore?x=1' } },
      { event: 'search', props: { q: 'Rooftop Tacos ' + suffix, results: 0, surface: 'universal' } },
      { event: 'search', props: { q: 'me@example.invalid', results: 2 } },
      { event: 'made_up_event', props: {} },
    ] }, null, 202);
    assert.equal(r.accepted, 2);
    const rows = (await pool.query("SELECT event, url, properties, user_id FROM analytics_events WHERE session_id = $1 ORDER BY event", [sid])).rows;
    assert.deepEqual(rows.map(x => x.event), ['page_view', 'search']);
    assert.equal(rows[0].properties.path, '/explore');
    assert(!JSON.stringify(rows).includes('@'), 'no email-like text is stored');
    assert.equal(rows[1].properties.q, 'rooftop tacos ' + suffix);
    await api('POST', '/events/track', { events: [{ event: 'venue_view', props: { venue_id: crypto.randomUUID() } }] }, member.token, 202);
    await api('POST', '/events/track', { session_id: sid, events: Array.from({ length: 21 }, () => ({ event: 'page_view', path: '/' })) }, null, 413);
  });

  await check('admin upgrade: analytics reports active users, sign-ups and zero-result searches', async () => {
    const a = await api('GET', '/admin/analytics?days=7', undefined, T);
    assert.equal(a.days, 7); assert.equal(a.daily_active.length, 7); assert.equal(a.daily_signups.length, 7);
    assert(a.active.dau >= 2 && a.active.wau >= 2);
    assert(a.zero_result_searches.some(z => z.query === 'rooftop tacos ' + suffix));
    assert(a.signups_total >= 2);
    assert.equal((await api('GET', '/admin/analytics?days=30', undefined, T)).daily_active.length, 30);
  });

  let photoVenue, plainVenue;
  await check('admin upgrade: data quality separates visible from total and counts real no-photo venues', async () => {
    const before = await api('GET', '/admin/data-quality', undefined, T);
    photoVenue = await venue({ name: 'Fixture Photo Hall ' + suffix, address: '1 Fixture St', city: 'Boston', photo_source: 'wikimedia_commons', image_url: 'https://upload.wikimedia.org/fixture-' + suffix + '.jpg', website: 'https://fixture-photo.example.invalid' });
    plainVenue = await venue({ name: 'Fixture Plain Bar ' + suffix, address: '2 Fixture St', city: 'Boston', image_url: 'https://images.unsplash.com/stock-' + suffix });
    await venue({ name: 'Fixture Hidden ' + suffix, hidden_at: new Date() });
    const after = await api('GET', '/admin/data-quality', undefined, T);
    assert.equal(after.total - before.total, 3);
    assert.equal(after.visible - before.visible, 2);
    assert.equal(after.hidden - before.hidden, 1);
    assert.equal(after.no_photo_visible - before.no_photo_visible, 1, 'stock image is not a photo; wikimedia is');
    assert.equal(after.no_photo_total - before.no_photo_total, 2);
    assert(after.definitions && after.definitions.visible);
  });

  await check('admin upgrade: venue editor saves with provenance, audit and a stale-write guard, never touching image fields', async () => {
    const ed = await api('GET', '/admin/venues/' + plainVenue + '/editor', undefined, T);
    assert.equal(ed.venue.name, 'Fixture Plain Bar ' + suffix);
    assert(Array.isArray(ed.neighborhoods));
    await api('POST', '/admin/venues/' + plainVenue + '/edit', { changes: { website: 'not a url' } }, T, 400);
    await api('POST', '/admin/venues/' + plainVenue + '/edit', { changes: { image_url: 'https://x.example.invalid/a.jpg' } }, T, 400);
    await api('POST', '/admin/venues/' + plainVenue + '/edit', { changes: { website: 'https://plain.example.invalid', price_level: '2' }, expected_updated_at: ed.venue.updated_at }, T);
    await api('POST', '/admin/venues/' + plainVenue + '/edit', { changes: { phone: '6175550100' }, expected_updated_at: '2001-01-01T00:00:00Z' }, T, 409);
    const v = (await pool.query('SELECT website, price_level, image_url, cover_image_url, field_provenance FROM venues WHERE id = $1', [plainVenue])).rows[0];
    assert.match(v.website, /^https:\/\/plain\.example\.invalid\/?$/);
    assert.equal(v.image_url, 'https://images.unsplash.com/stock-' + suffix);
    assert.equal(v.field_provenance.website.status, 'admin_edited');
    assert.equal(v.field_provenance.website.previous, null);
    assert.equal(v.field_provenance.website.by, admin.id);
    const log = (await pool.query("SELECT action, admin_user_id FROM admin_audit_log WHERE target_type = 'venue' AND target_id = $1", [plainVenue])).rows;
    assert(log.some(l => l.action === 'venue.edit' && l.admin_user_id === admin.id));
  });

  await check('admin upgrade: hide needs a reason, records admin_manual and drops the venue from the visible count', async () => {
    const before = await api('GET', '/admin/data-quality', undefined, T);
    await api('POST', '/admin/venues/' + plainVenue + '/visibility', { hidden: true }, T, 400);
    await api('POST', '/admin/venues/' + plainVenue + '/visibility', { hidden: true, reason: 'Closed per owner call', featured: true }, T);
    const v = (await pool.query('SELECT hidden_at, hidden_reason, featured FROM venues WHERE id = $1', [plainVenue])).rows[0];
    assert(v.hidden_at); assert.equal(v.hidden_reason.rule, 'admin_manual'); assert.equal(v.featured, true);
    assert.equal((await api('GET', '/admin/data-quality', undefined, T)).visible, before.visible - 1);
    await api('POST', '/admin/venues/' + plainVenue + '/visibility', { hidden: false, reason: 'Reopened' }, T);
    assert.equal((await pool.query('SELECT hidden_at FROM venues WHERE id = $1', [plainVenue])).rows[0].hidden_at, null);
  });

  await check('admin upgrade: duplicates use the reviewed_duplicate contract and reject self or chains', async () => {
    await api('POST', '/admin/venues/' + plainVenue + '/duplicate', { canonical_id: plainVenue }, T, 400);
    const before = await api('GET', '/admin/data-quality', undefined, T);
    await api('POST', '/admin/venues/' + plainVenue + '/duplicate', { canonical_id: photoVenue, note: 'same place' }, T);
    const v = (await pool.query('SELECT duplicate_of, duplicate_review FROM venues WHERE id = $1', [plainVenue])).rows[0];
    assert.equal(v.duplicate_of, photoVenue); assert.equal(v.duplicate_review.status, 'reviewed_duplicate');
    assert.equal((await api('GET', '/admin/data-quality', undefined, T)).visible, before.visible - 1);
    await api('POST', '/admin/venues/' + photoVenue + '/duplicate', { canonical_id: plainVenue }, T, 400);
    await api('DELETE', '/admin/venues/' + plainVenue + '/duplicate', undefined, T);
    assert.equal((await api('GET', '/admin/data-quality', undefined, T)).visible, before.visible);
  });

  await check('admin upgrade: photo choice only accepts the venue\'s own photos and stores an override', async () => {
    const ed = await api('GET', '/admin/venues/' + photoVenue + '/editor', undefined, T);
    assert(ed.photo_candidates.length >= 1);
    await api('POST', '/admin/venues/' + photoVenue + '/photo', { action: 'cover', url: 'https://stock.example.invalid/x.jpg' }, T, 400);
    await api('POST', '/admin/venues/' + photoVenue + '/photo', { action: 'suppress', url: ed.photo_candidates[0].url }, T);
    const v = (await pool.query('SELECT admin_photo, image_url FROM venues WHERE id = $1', [photoVenue])).rows[0];
    assert.equal(v.admin_photo.mode, 'suppress');
    assert.equal(v.image_url, 'https://upload.wikimedia.org/fixture-' + suffix + '.jpg', 'image_url is never written');
    await api('POST', '/admin/venues/' + photoVenue + '/photo', { action: 'reset' }, T);
    assert.equal((await pool.query('SELECT admin_photo FROM venues WHERE id = $1', [photoVenue])).rows[0].admin_photo, null);
  });

  await check('admin upgrade: staged CSV import previews, applies selected rows, fills only empty fields and rolls back', async () => {
    const csv = 'Venue Name,Street Address,City,Website,Phone,Image URL\n' +
      '"Fixture Photo Hall ' + suffix + '",1 Fixture St,Boston,https://other.example.invalid,617-555-0111,https://x.example.invalid/i.jpg\n' +
      'Fixture New Spot ' + suffix + ',9 Import Way,Boston,https://new.example.invalid,,\n' +
      ',10 Missing Name St,Boston,,,\n' +
      'Fixture Skip Me ' + suffix + ',11 Import Way,Boston,notaurl,,\n';
    const p = await api('POST', '/admin/imports/csv/preview', { csv, mapping: {} }, T);
    assert.deepEqual(p.ignored_image_columns, ['Image URL']);
    assert.equal(p.mapping.name, 'Venue Name');
    const byRow = Object.fromEntries(p.rows.map(r => [r.row, r]));
    assert.equal(byRow[2].status, 'update'); assert.equal(byRow[2].match.id, photoVenue);
    assert.deepEqual(Object.keys(byRow[2].changes), ['phone'], 'non-empty website is not overwritten');
    assert.equal(byRow[3].status, 'new'); assert.equal(byRow[4].status, 'error'); assert.equal(byRow[5].status, 'error');
    await api('POST', '/admin/imports/csv/apply', { csv, mapping: p.mapping, rows: [2, 3], file_name: 'fixture.csv' }, member.token, 403);
    const applied = await api('POST', '/admin/imports/csv/apply', { csv, mapping: p.mapping, rows: [2, 3], file_name: 'fixture.csv' }, T, 201);
    assert.equal(applied.inserted, 1); assert.equal(applied.updated, 1);
    const created = (await pool.query('SELECT id, image_url, cover_image_url, field_provenance, source FROM venues WHERE name = $1', ['Fixture New Spot ' + suffix])).rows[0];
    assert(created); assert.equal(created.image_url, null); assert.equal(created.cover_image_url, null); assert.equal(created.source, 'admin_csv');
    assert.equal(created.field_provenance.name.source, 'admin_csv'); assert.equal(created.field_provenance.name.import_id, applied.import_id);
    const updated = (await pool.query('SELECT phone, website, field_provenance FROM venues WHERE id = $1', [photoVenue])).rows[0];
    assert.equal(updated.website, 'https://fixture-photo.example.invalid'); assert(updated.phone);
    assert.equal(updated.field_provenance.phone.import_id, applied.import_id);
    const hist = await api('GET', '/admin/imports', undefined, T);
    const entry = hist.imports.find(i => i.id === applied.import_id);
    assert.equal(entry.file_name, 'fixture.csv'); assert.equal(entry.inserted_count, 1); assert.equal(entry.status, 'applied');
    assert.equal((await api('GET', '/admin/imports/' + applied.import_id + '/rows', undefined, T)).rows.length, 2);
    const rb = await api('POST', '/admin/imports/' + applied.import_id + '/rollback', {}, T);
    assert.equal(rb.deleted, 1); assert.equal(rb.restored_fields, 1);
    assert.equal((await pool.query('SELECT count(*)::int n FROM venues WHERE id = $1', [created.id])).rows[0].n, 0);
    assert.equal((await pool.query('SELECT phone FROM venues WHERE id = $1', [photoVenue])).rows[0].phone, null);
    await api('POST', '/admin/imports/' + applied.import_id + '/rollback', {}, T, 409);
  });

  await check('admin upgrade: suspend needs a reason, ends sessions and blocks login; force sign-out revokes tokens', async () => {
    const victim = await user('victim');
    await api('POST', '/admin/users/' + victim.id + '/suspend', {}, T, 400);
    await api('POST', '/admin/users/' + admin.id + '/suspend', { reason: 'self' }, T, 403);
    await api('POST', '/admin/users/' + victim.id + '/suspend', { reason: 'Spam posts' }, T);
    await api('GET', '/auth/me', undefined, victim.token, 401);
    resetLimits();
    await api('POST', '/auth/login', { email: victim.email, password }, null, 401);
    const d = await api('GET', '/admin/users/' + victim.id + '/detail', undefined, T);
    assert.equal(d.user.is_suspended, true); assert.equal(d.user.suspended_reason, 'Spam posts');
    assert(d.audit.some(a => a.action === 'user.suspend'));
    assert((await api('GET', '/admin/users?page=1&limit=50&status=suspended', undefined, T)).users.some(u => u.id === victim.id));
    await api('POST', '/admin/users/' + victim.id + '/unsuspend', { reason: 'Appeal accepted' }, T);
    resetLimits();
    const again = await api('POST', '/auth/login', { email: victim.email, password });
    await api('POST', '/admin/users/' + victim.id + '/force-signout', {}, T);
    await api('GET', '/auth/me', undefined, again.token, 401);
  });

  await check('admin upgrade: title ladder is seeded, editable, overridable and shown on the public profile', async () => {
    const t = await api('GET', '/admin/titles', undefined, T);
    for (const name of ['Explorer', 'Regular', 'Insider', 'Local Legend']) assert(t.titles.some(x => x.name === name), name);
    const created = await api('POST', '/admin/titles', { name: 'Night Owl ' + suffix, icon: '🦉', metric: 'checkins', threshold: 500, sort_order: 90 }, T, 201);
    await api('POST', '/admin/titles', { name: 'Bad', metric: 'followers', threshold: 1 }, T, 400);
    const me = await api('GET', '/users/me', undefined, member.token);
    assert.equal(me.title && me.title.name, 'Explorer');
    await api('PUT', '/admin/users/' + member.id + '/title', { title_id: created.title.id }, T);
    assert.equal((await api('GET', '/users/me', undefined, member.token)).title.name, 'Night Owl ' + suffix);
    await api('DELETE', '/admin/titles/' + created.title.id, undefined, T);
    assert.equal((await api('GET', '/users/me', undefined, member.token)).title.name, 'Explorer');
  });

  await check('admin upgrade: shift notes support tags, pins, links, edits, filters and deletes', async () => {
    const n = (await api('POST', '/admin/notes', { body: 'Check the patio hours ' + suffix, tag: 'venue', venue_id: photoVenue, pinned: true, note_date: '2026-12-15' }, T, 201)).note;
    assert.equal(n.venue_id, photoVenue); assert.equal(n.pinned, true); assert.equal(n.author_id, admin.id);
    await api('POST', '/admin/notes', { body: 'x', tag: 'gossip' }, T, 400);
    await api('PATCH', '/admin/notes/' + n.id, { body: 'Patio hours fixed ' + suffix, pinned: false }, T);
    const list = await api('GET', '/admin/notes?tag=venue&from=2026-12-15&to=2026-12-15&q=' + suffix, undefined, T);
    assert.equal(list.notes.length, 1); assert.equal(list.notes[0].body, 'Patio hours fixed ' + suffix);
    assert.equal((await api('GET', '/admin/notes?tag=bug&q=' + suffix, undefined, T)).notes.length, 0);
    await api('DELETE', '/admin/notes/' + n.id, undefined, T);
    assert.equal((await api('GET', '/admin/notes?q=' + suffix, undefined, T)).notes.length, 0);
  });

  await check('admin upgrade: a post auto-hides after 3 distinct reporters and the queue can restore it', async () => {
    const author = await user('author');
    const post = (await api('POST', '/posts', { body: 'Fixture post ' + suffix, client_id: crypto.randomUUID(), audience: 'public' }, author.token, 201)).post;
    const reporters = [await user('rep1'), await user('rep2'), await user('rep3')];
    await api('POST', '/reports', { target_type: 'post', target_id: post.id, reason: 'spam' }, reporters[0].token, 201);
    await api('POST', '/reports', { target_type: 'post', target_id: post.id, reason: 'spam' }, reporters[1].token, 201);
    assert.equal((await pool.query('SELECT hidden_at FROM posts WHERE id = $1', [post.id])).rows[0].hidden_at, null);
    await api('POST', '/reports', { target_type: 'post', target_id: post.id, reason: 'spam' }, reporters[2].token, 201);
    assert((await pool.query('SELECT hidden_at FROM posts WHERE id = $1', [post.id])).rows[0].hidden_at, 'third distinct reporter hides the post');
    await api('GET', '/posts/' + post.id, undefined, member.token, 404);
    const q = await api('GET', '/admin/moderation?status=open', undefined, T);
    const item = q.items.find(i => i.target_id === post.id);
    assert(item && item.is_hidden && item.reporter_count === 3); assert.equal(q.threshold, 3);
    await api('POST', '/admin/moderation/post/' + post.id, { action: 'restore' }, T);
    assert.equal((await pool.query('SELECT hidden_at FROM posts WHERE id = $1', [post.id])).rows[0].hidden_at, null);
    assert.equal((await pool.query("SELECT count(*)::int n FROM content_reports WHERE target_id = $1 AND status = 'dismissed'", [post.id])).rows[0].n, 3);
    await api('PUT', '/admin/moderation/settings', { auto_hide_threshold: 0 }, T, 400);
    await api('PUT', '/admin/moderation/settings', { auto_hide_threshold: 3 }, T);
  });

  await check('admin upgrade: venue claims are approved or rejected with an audit trail', async () => {
    const claimId = crypto.randomUUID(), rejectId = crypto.randomUUID();
    await pool.query("INSERT INTO business_users(id, email, password_hash, venue_name, venue_id, status) VALUES ($1,$2,'x',$3,$4,'pending'), ($5,$6,'x',$3,NULL,'pending')", [claimId, 'claim.' + suffix + '@example.invalid', 'Fixture Photo Hall', photoVenue, rejectId, 'claim2.' + suffix + '@example.invalid']);
    const list = await api('GET', '/admin/claims?status=pending', undefined, T);
    assert(list.claims.some(c => c.id === claimId && c.matched_venue_name));
    await api('POST', '/admin/claims/' + rejectId + '/approve', {}, T, 400);
    await api('POST', '/admin/claims/' + rejectId + '/reject', {}, T, 400);
    await api('POST', '/admin/claims/' + rejectId + '/reject', { note: 'No proof of ownership' }, T);
    await api('POST', '/admin/claims/' + claimId + '/approve', { note: 'Verified by phone' }, T);
    assert.equal((await pool.query('SELECT status FROM business_users WHERE id = $1', [claimId])).rows[0].status, 'active');
    assert.equal((await pool.query('SELECT is_claimed FROM venues WHERE id = $1', [photoVenue])).rows[0].is_claimed, true);
    assert.equal((await pool.query('SELECT status FROM business_users WHERE id = $1', [rejectId])).rows[0].status, 'disabled');
    const audit = await api('GET', '/admin/audit?target_type=business_user', undefined, T);
    assert(audit.entries.filter(e => [claimId, rejectId].includes(e.target_id)).length >= 2);
  });

  // ── Admin roles and the Users panel title column (2026-12-16) ──
  const legend = (await api('GET', '/admin/titles', undefined, T)).titles.find(x => x.name === 'Local Legend');
  await check('admin roles: the Users list returns each member title, and a saved title shows there and on the public profile', async () => {
    const before = await api('GET', '/admin/users?search=' + encodeURIComponent(member.username), undefined, T);
    const row = before.users.find(u => u.id === member.id);
    assert(row && 'title' in row, 'list rows carry title');
    const saved = await api('PUT', '/admin/users/' + member.id + '/title', { title_id: legend.id }, T);
    assert.equal(saved.title.name, 'Local Legend');
    const after = await api('GET', '/admin/users?search=' + encodeURIComponent(member.username), undefined, T);
    const updated = after.users.find(u => u.id === member.id);
    assert.equal(updated.title.name, 'Local Legend'); assert.equal(updated.title.source, 'override');
    const pub = await api('GET', '/users/' + member.id, undefined, null);
    assert.equal(pub.title && pub.title.name, 'Local Legend');
    await api('PUT', '/admin/users/' + member.id + '/title', { title_id: null }, T);
  });

  const mod = await user('mod');
  const target = await user('target');
  const roleOf = async id => (await pool.query('SELECT role FROM users WHERE id = $1', [id])).rows[0].role;
  await check('admin roles: only admins change roles; a reason is required; changes are audited and apply on the next request', async () => {
    await api('PUT', '/admin/users/' + mod.id + '/role', { role: 'moderator', reason: 'Joins moderation' }, member.token, 403);
    await api('PUT', '/admin/users/' + mod.id + '/role', { role: 'moderator', reason: 'Joins moderation' }, null, 401);
    await api('PUT', '/admin/users/' + mod.id + '/role', { role: 'moderator' }, T, 400);
    await api('PUT', '/admin/users/' + mod.id + '/role', { role: 'moderator', reason: '   ' }, T, 400);
    await api('PUT', '/admin/users/' + mod.id + '/role', { role: 'owner', reason: 'bad role' }, T, 400);
    const changed = await api('PUT', '/admin/users/' + mod.id + '/role', { role: 'moderator', reason: 'Joins moderation' }, T);
    assert.equal(changed.role, 'moderator'); assert.equal(changed.previous_role, 'user');
    assert.equal((await api('GET', '/auth/me', undefined, mod.token)).user.role, 'moderator', 'same session sees the new role');
    const log = await api('GET', '/admin/users/' + mod.id + '/detail', undefined, T);
    const entry = log.audit.find(e => e.action === 'user.role_change');
    assert(entry, 'role change is in admin history');
    assert.deepEqual([entry.details.from, entry.details.to, entry.details.reason], ['user', 'moderator', 'Joins moderation']);
    for (const role of ['business', 'user']) {
      await api('PUT', '/admin/users/' + target.id + '/role', { role, reason: 'Role test ' + role }, T);
      assert.equal(await roleOf(target.id), role);
    }
    const biz = await api('GET', '/admin/users?role=business', undefined, T);
    assert(biz.users.some(u => u.id === target.id) === false);
    await api('PUT', '/admin/users/' + target.id + '/role', { role: 'business', reason: 'Venue owner' }, T);
    assert((await api('GET', '/admin/users?role=business', undefined, T)).users.some(u => u.id === target.id));
    assert(!(await api('GET', '/admin/users?role=user', undefined, T)).users.some(u => u.id === target.id));
    assert((await api('GET', '/admin/users?role=moderator', undefined, T)).users.every(u => u.role === 'moderator'));
  });

  await check('admin roles: admins cannot change their own role and the last admin cannot be demoted', async () => {
    const self = await api('PUT', '/admin/users/' + admin.id + '/role', { role: 'user', reason: 'self' }, T, 403);
    assert.match(self.error, /your own role/);
    const others = (await pool.query("SELECT id FROM users WHERE role = 'admin' AND id <> $1", [admin.id])).rows.map(r => r.id);
    const second = await user('second', 'admin');
    const adminCount = async () => (await pool.query("SELECT count(*)::int AS n FROM users WHERE role = 'admin'")).rows[0].n;
    try {
      for (const id of others) await pool.query("UPDATE users SET role = 'user' WHERE id = $1", [id]);
      // Two admins: second may demote admin.
      await api('PUT', '/admin/users/' + admin.id + '/role', { role: 'user', reason: 'rotate admins' }, second.token);
      assert.equal(await adminCount(), 1);
      // second is now the only admin and cannot demote itself.
      const last = await api('PUT', '/admin/users/' + second.id + '/role', { role: 'user', reason: 'remove last' }, second.token, 403);
      assert.match(last.error, /your own role/);
      assert.equal(await roleOf(second.id), 'admin');
      // Suspended or not, the sole remaining admin stays an admin.
      await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.id]);
      await api('PUT', '/admin/users/' + second.id + '/role', { role: 'user', reason: 'cleanup' }, T);
    } finally {
      await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.id]);
      for (const id of others) await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [id]);
      await pool.query("UPDATE users SET role = 'user' WHERE id = $1", [second.id]);
    }
  });

  await check('admin roles: moderators get moderation routes only and cannot suspend admins or moderators', async () => {
    assert.equal(await roleOf(mod.id), 'moderator');
    for (const route of ['/admin/moderation', '/admin/reports', '/admin/users', '/admin/users/' + target.id + '/detail', '/admin/titles']) await api('GET', route, undefined, mod.token, 200);
    for (const [m, route] of [['GET', '/admin/analytics'], ['GET', '/admin/claims'], ['GET', '/admin/audit'], ['GET', '/admin/imports'], ['GET', '/admin/notes'], ['GET', '/admin/venues/summary'], ['GET', '/admin/contacts'], ['PUT', '/admin/moderation/settings'], ['POST', '/admin/titles'], ['PUT', '/admin/users/' + target.id + '/title'], ['POST', '/admin/users/' + target.id + '/force-signout'], ['PUT', '/admin/users/' + target.id + '/role'], ['DELETE', '/admin/users/' + target.id]]) {
      await api(m, route, ['GET', 'DELETE'].includes(m) ? undefined : {}, mod.token, 403);
    }
    await api('POST', '/admin/users/' + target.id + '/suspend', { reason: 'Spam' }, mod.token);
    assert.equal((await pool.query('SELECT is_suspended FROM users WHERE id = $1', [target.id])).rows[0].is_suspended, true);
    await api('POST', '/admin/users/' + target.id + '/unsuspend', { reason: 'Resolved' }, mod.token);
    await api('POST', '/admin/users/' + admin.id + '/suspend', { reason: 'Nope' }, mod.token, 403);
    const mod2 = await user('mod2', 'moderator');
    await api('POST', '/admin/users/' + mod2.id + '/suspend', { reason: 'Nope' }, mod.token, 403);
    await api('GET', '/admin/moderation', undefined, member.token, 403);
  });
};
