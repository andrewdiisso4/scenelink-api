'use strict';
// Admin venue editor. Every change records the previous value in field_provenance (status 'admin_edited')
// and writes an admin_audit_log row. Never writes image_url or cover_image_url.
const H = require('../launch/shared');
const csv = require('./csv-import');
const audit = require('./admin-audit');
const helpers = require('./venue-helpers');

const EDITABLE = ['name', 'type', 'category', 'cuisine', 'neighborhood', 'address', 'city', 'zip_code', 'website', 'phone', 'reservation_url', 'price_level', 'hours_display', 'description', 'vibe_tags'];
const SELECT_COLUMNS = ['id', 'slug', 'name', 'type', 'category', 'cuisine', 'neighborhood', 'address', 'city', 'state', 'zip_code', 'website', 'phone', 'reservation_url', 'price_level', 'hours_display', 'description', 'vibe_tags', 'lat', 'lng', 'is_active', 'featured', 'trending', 'image_url', 'cover_image_url', 'image_urls', 'google_photo_names', 'google_place_id', 'photo_source', 'photo_credit', 'admin_photo', 'hidden_at', 'hidden_reason', 'duplicate_of', 'duplicate_review', 'field_provenance', 'source', 'is_claimed', 'updated_at', 'created_at'];

function validateChange(field, value) {
  if (!EDITABLE.includes(field)) throw new H.HttpError(400, 'Field cannot be edited here: ' + field);
  if (value === null || value === '') {
    if (field === 'name') throw new H.HttpError(400, 'Name is required');
    return null;
  }
  const raw = Array.isArray(value) ? value.join(',') : typeof value === 'number' ? String(value) : value;
  if (typeof raw !== 'string') throw new H.HttpError(400, 'Invalid ' + field);
  const r = csv.cleanValue(field, raw);
  if (r.error) throw new H.HttpError(400, r.error);
  return r.value;
}

function isEmpty(v) { return v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && !v.length); }
function same(a, b) {
  if (isEmpty(a) && isEmpty(b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a || []) === JSON.stringify(b || []);
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a) === String(b);
}

async function load(db, venueId) {
  const r = await db.query('SELECT ' + SELECT_COLUMNS.map(c => 'v.' + c).join(', ') + ' FROM venues v WHERE v.id = $1', [venueId]);
  if (!r.rows.length) throw new H.HttpError(404, 'Venue not found');
  return r.rows[0];
}

function photoCandidates(v, uploaded = []) {
  const seen = new Set(), list = [];
  const add = (url, source, label) => { const u = helpers.displayableImageUrl(url); if (u && !seen.has(u)) { seen.add(u); list.push({ url: u, source, label }); } };
  add(v.image_url, 'stored_image_url', 'Stored image');
  add(v.cover_image_url, 'stored_cover_image_url', 'Stored cover');
  (Array.isArray(v.image_urls) ? v.image_urls : []).forEach((u, i) => add(u, 'image_urls', 'Gallery photo ' + (i + 1)));
  const credited = helpers.creditedPhotoFor(v);
  if (credited) add(credited.url, credited.kind, credited.credit_text);
  const g = Array.isArray(v.google_photo_names) && v.google_photo_names.length ? helpers.publicPhoto({ google_photo_names: v.google_photo_names }).url : null;
  if (g) add(g, 'google_photo', 'Google photo (live)');
  if (v.photo_source === 'google_live') { const live = helpers.publicPhoto({ photo_source: 'google_live', google_place_id: v.google_place_id }).url; if (live) add(live, 'google_live', 'Google photo (live)'); }
  uploaded.forEach(p => add(p.url, 'owner_upload', p.caption ? 'Owner photo: ' + String(p.caption).slice(0, 60) : 'Owner photo'));
  return list;
}

async function editorPayload(db, venueId) {
  const v = await load(db, venueId);
  const uploaded = await db.query("SELECT url, caption FROM venue_photos WHERE venue_id = $1 ORDER BY sort_order, created_at LIMIT 24", [venueId]).then(r => r.rows).catch(() => []);
  const neighborhoods = await db.query("SELECT name FROM neighborhoods WHERE kind IN ('neighborhood','town') ORDER BY name").then(r => r.rows.map(x => x.name)).catch(() => []);
  let canonical = null;
  if (v.duplicate_of) canonical = (await db.query('SELECT id, slug, name, address, neighborhood FROM venues WHERE id = $1', [v.duplicate_of])).rows[0] || null;
  const shown = helpers.publicPhoto(v);
  return {
    venue: v,
    current_photo: { url: shown.url, credited: shown.credited, licensed: Boolean(shown.licensed) },
    photo_candidates: photoCandidates(v, uploaded),
    neighborhoods,
    duplicate_canonical: canonical,
    audit: await audit.list(db, { targetType: 'venue', targetId: venueId, limit: 50 }),
    editable_fields: EDITABLE,
  };
}

function provenanceEntry(previous, value, req, extra = {}) {
  return { status: 'admin_edited', source: 'admin', previous: previous ?? null, value: value ?? null, by: audit.actor(req).id, at: new Date().toISOString(), ...extra };
}

async function saveFields(pool, req, venueId, changes, expectedUpdatedAt) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw new H.HttpError(400, 'No changes to save');
  if (Object.keys(changes).length > EDITABLE.length) throw new H.HttpError(400, 'Too many fields');
  const clean = {};
  for (const [field, value] of Object.entries(changes)) clean[field] = validateChange(field, value);
  return H.transaction(pool, async db => {
    const current = (await db.query('SELECT * FROM venues WHERE id = $1 FOR UPDATE', [venueId])).rows[0];
    if (!current) throw new H.HttpError(404, 'Venue not found');
    if (expectedUpdatedAt && current.updated_at && new Date(expectedUpdatedAt).getTime() !== new Date(current.updated_at).getTime()) {
      throw new H.HttpError(409, 'This venue changed since you opened it. Reload and try again.');
    }
    const sets = [], vals = [venueId], prov = {}, diff = {};
    for (const [field, value] of Object.entries(clean)) {
      if (same(current[field], value)) continue;
      diff[field] = { from: current[field] ?? null, to: value };
      vals.push(field === 'vibe_tags' && value != null ? JSON.stringify(value) : value);
      sets.push(field + ' = $' + vals.length + (field === 'vibe_tags' ? '::jsonb' : ''));
      prov[field] = provenanceEntry(current[field], value, req);
    }
    if (!sets.length) return { changed: {}, venue_id: venueId };
    vals.push(JSON.stringify(prov));
    const updated = await db.query('UPDATE venues SET ' + sets.join(', ') + ", field_provenance = COALESCE(field_provenance, '{}'::jsonb) || $" + vals.length + '::jsonb, updated_at = now() WHERE id = $1 RETURNING updated_at', vals);
    await audit.log(db, req, 'venue.edit', 'venue', venueId, { changes: diff });
    return { changed: diff, venue_id: venueId, updated_at: updated.rows[0].updated_at };
  });
}

async function setVisibility(pool, req, venueId, body = {}) {
  return H.transaction(pool, async db => {
    const current = (await db.query('SELECT id, hidden_at, hidden_reason, featured, trending, field_provenance FROM venues WHERE id = $1 FOR UPDATE', [venueId])).rows[0];
    if (!current) throw new H.HttpError(404, 'Venue not found');
    const out = {}, prov = {};
    if (body.hidden !== undefined) {
      if (typeof body.hidden !== 'boolean') throw new H.HttpError(400, 'hidden must be true or false');
      const reason = H.text(body.reason, 'reason', 500, { required: true });
      if (body.hidden && !current.hidden_at) {
        const hiddenReason = { rule: 'admin_manual', checked_at: new Date().toISOString(), detail: reason, evidence: { admin_user_id: audit.actor(req).id } };
        await db.query('UPDATE venues SET hidden_at = now(), hidden_reason = $2::jsonb, updated_at = now() WHERE id = $1', [venueId, JSON.stringify(hiddenReason)]);
        prov.hidden_at = provenanceEntry(null, 'hidden', req, { reason });
        out.hidden = true;
      } else if (!body.hidden && current.hidden_at) {
        await db.query('UPDATE venues SET hidden_at = NULL, hidden_reason = NULL, updated_at = now() WHERE id = $1', [venueId]);
        prov.hidden_at = provenanceEntry({ hidden_at: current.hidden_at, hidden_reason: current.hidden_reason }, null, req, { reason });
        out.hidden = false;
      }
      if (out.hidden !== undefined) await audit.log(db, req, body.hidden ? 'venue.hide' : 'venue.unhide', 'venue', venueId, { reason, previous_reason: current.hidden_reason || null });
    }
    for (const flag of ['featured', 'trending']) {
      if (body[flag] === undefined) continue;
      if (typeof body[flag] !== 'boolean') throw new H.HttpError(400, flag + ' must be true or false');
      if (Boolean(current[flag]) === body[flag]) continue;
      await db.query('UPDATE venues SET ' + flag + ' = $2, updated_at = now() WHERE id = $1', [venueId, body[flag]]);
      prov[flag] = provenanceEntry(Boolean(current[flag]), body[flag], req);
      out[flag] = body[flag];
      await audit.log(db, req, 'venue.' + flag, 'venue', venueId, { from: Boolean(current[flag]), to: body[flag] });
    }
    if (Object.keys(prov).length) await db.query("UPDATE venues SET field_provenance = COALESCE(field_provenance, '{}'::jsonb) || $2::jsonb WHERE id = $1", [venueId, JSON.stringify(prov)]);
    return { venue_id: venueId, changed: out };
  });
}

function identity(v) { return { name: v.name, address: v.address, city: v.city }; }

async function markDuplicate(pool, req, venueId, body = {}) {
  const canonicalId = H.id(body.canonical_id, 'canonical venue');
  if (canonicalId === venueId) throw new H.HttpError(400, 'A venue cannot be a duplicate of itself');
  const note = H.text(body.note, 'note', 500);
  return H.transaction(pool, async db => {
    const rows = (await db.query('SELECT id, name, address, city, duplicate_of, duplicate_review, field_provenance, is_active FROM venues WHERE id = ANY($1::uuid[]) FOR UPDATE', [[venueId, canonicalId]])).rows;
    const alias = rows.find(r => r.id === venueId), canonical = rows.find(r => r.id === canonicalId);
    if (!alias) throw new H.HttpError(404, 'Venue not found');
    if (!canonical) throw new H.HttpError(404, 'Canonical venue not found');
    if (canonical.duplicate_of) throw new H.HttpError(400, 'Pick the main listing: that venue is itself marked as a duplicate');
    const chained = await db.query('SELECT 1 FROM venues WHERE duplicate_of = $1 LIMIT 1', [venueId]);
    if (chained.rows.length) throw new H.HttpError(400, 'Other venues point at this one as their main listing. Move them first.');
    const review = { status: 'reviewed_duplicate', canonical_id: canonicalId, alias_identity: identity(alias), canonical_identity: identity(canonical), reviewed_by: 'admin', admin_user_id: audit.actor(req).id, reviewed_at: new Date().toISOString(), note: note || null };
    const prov = { duplicate_of: provenanceEntry(alias.duplicate_of, canonicalId, req, { previous_review: alias.duplicate_review || null }) };
    await db.query("UPDATE venues SET duplicate_of = $2, duplicate_review = $3::jsonb, field_provenance = COALESCE(field_provenance, '{}'::jsonb) || $4::jsonb, updated_at = now() WHERE id = $1", [venueId, canonicalId, JSON.stringify(review), JSON.stringify(prov)]);
    await audit.log(db, req, 'venue.mark_duplicate', 'venue', venueId, { canonical_id: canonicalId, previous: alias.duplicate_of || null, note: note || null });
    return { venue_id: venueId, duplicate_of: canonicalId };
  });
}

async function clearDuplicate(pool, req, venueId) {
  return H.transaction(pool, async db => {
    const v = (await db.query('SELECT id, duplicate_of, duplicate_review FROM venues WHERE id = $1 FOR UPDATE', [venueId])).rows[0];
    if (!v) throw new H.HttpError(404, 'Venue not found');
    if (!v.duplicate_of) return { venue_id: venueId, duplicate_of: null, unchanged: true };
    const prov = { duplicate_of: provenanceEntry(v.duplicate_of, null, req, { previous_review: v.duplicate_review || null }) };
    await db.query("UPDATE venues SET duplicate_of = NULL, duplicate_review = '{}'::jsonb, field_provenance = COALESCE(field_provenance, '{}'::jsonb) || $2::jsonb, updated_at = now() WHERE id = $1", [venueId, JSON.stringify(prov)]);
    await audit.log(db, req, 'venue.clear_duplicate', 'venue', venueId, { previous: v.duplicate_of });
    return { venue_id: venueId, duplicate_of: null };
  });
}

async function setPhoto(pool, req, venueId, body = {}) {
  const mode = body.action;
  if (!['cover', 'suppress', 'reset'].includes(mode)) throw new H.HttpError(400, 'Action must be cover, suppress, or reset');
  return H.transaction(pool, async db => {
    const v = (await db.query('SELECT * FROM venues WHERE id = $1 FOR UPDATE', [venueId])).rows[0];
    if (!v) throw new H.HttpError(404, 'Venue not found');
    let next = null;
    if (mode !== 'reset') {
      const uploaded = await db.query('SELECT url, caption FROM venue_photos WHERE venue_id = $1', [venueId]).then(r => r.rows).catch(() => []);
      const url = helpers.displayableImageUrl(body.url);
      const allowed = photoCandidates(v, uploaded).map(p => p.url);
      if (!url || !allowed.includes(url)) throw new H.HttpError(400, "Choose one of this venue's existing photos");
      next = { mode, url, admin_user_id: audit.actor(req).id, at: new Date().toISOString() };
    }
    const prov = { admin_photo: provenanceEntry(v.admin_photo || null, next, req) };
    await db.query("UPDATE venues SET admin_photo = $2::jsonb, field_provenance = COALESCE(field_provenance, '{}'::jsonb) || $3::jsonb, updated_at = now() WHERE id = $1", [venueId, next ? JSON.stringify(next) : null, JSON.stringify(prov)]);
    await audit.log(db, req, 'venue.photo_' + mode, 'venue', venueId, { url: next ? next.url : null, previous: v.admin_photo || null });
    return { venue_id: venueId, admin_photo: next };
  });
}

async function lookup(db, q, excludeId) {
  const term = H.text(q, 'search', 100, { required: true });
  const r = await db.query("SELECT id, slug, name, address, neighborhood, duplicate_of IS NOT NULL AS is_duplicate, hidden_at IS NOT NULL AS is_hidden FROM venues WHERE (name ILIKE $1 OR address ILIKE $1) AND ($2::uuid IS NULL OR id <> $2) ORDER BY (lower(name) = lower($3)) DESC, length(name), name LIMIT 12", ['%' + H.like(term) + '%', excludeId || null, term]);
  return r.rows;
}

module.exports = { EDITABLE, validateChange, load, editorPayload, photoCandidates, saveFields, setVisibility, markDuplicate, clearDuplicate, setPhoto, lookup };
