'use strict';
const { isEscortListing } = require('./escort-listing-filter');
// Staged admin CSV venue import: parse -> map -> dry-run classify -> approve rows -> apply in one transaction
// (staging rows first, then upsert) -> one-click rollback. Data only ever comes from the uploaded file.
// Never writes image_url or cover_image_url; image columns in a file are ignored and reported.
const crypto = require('node:crypto');

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_ROWS = 5000;
const FIELDS = Object.freeze({
  name: { type: 'text', max: 255, required: true },
  address: { type: 'text', max: 500 },
  city: { type: 'text', max: 100 },
  state: { type: 'text', max: 10 },
  zip_code: { type: 'text', max: 20 },
  neighborhood: { type: 'text', max: 100 },
  type: { type: 'kind', max: 50 },
  category: { type: 'text', max: 50 },
  cuisine: { type: 'text', max: 100 },
  phone: { type: 'phone', max: 30 },
  website: { type: 'url', max: 500 },
  reservation_url: { type: 'url', max: 2000 },
  price_level: { type: 'price' },
  hours_display: { type: 'text', max: 255 },
  description: { type: 'text', max: 4000 },
  lat: { type: 'lat' },
  lng: { type: 'lng' },
  vibe_tags: { type: 'tags' },
});
const FIELD_NAMES = Object.keys(FIELDS);
const BLOCKED_HEADER_NAMES = /^(image|images|image_url|image_urls|cover|cover_image|cover_image_url|cover_url|photo|photos|photo_url|photo_urls|thumbnail|thumbnail_url|picture|picture_url)$/;
// Photos are never imported from a CSV. Header names are compared case- and spacing-insensitively.
const BLOCKED_HEADERS = { test: header => BLOCKED_HEADER_NAMES.test(String(header).trim().toLowerCase().replace(/[\s-]+/g, '_')) };
const ALIASES = {
  name: ['name', 'venue', 'venue_name', 'title', 'business_name'],
  address: ['address', 'street', 'street_address', 'address1'],
  city: ['city', 'town'], state: ['state', 'region'], zip_code: ['zip', 'zip_code', 'zipcode', 'postal_code', 'postcode'],
  neighborhood: ['neighborhood', 'neighbourhood', 'nbhd', 'area'], type: ['type', 'venue_type', 'kind'],
  category: ['category'], cuisine: ['cuisine'], phone: ['phone', 'tel', 'telephone', 'phone_number'],
  website: ['website', 'url', 'site', 'website_url', 'web'], reservation_url: ['reservation_url', 'reservations', 'booking_url'],
  price_level: ['price_level', 'price', 'price_tier'], hours_display: ['hours', 'hours_display', 'opening_hours'],
  description: ['description', 'desc', 'about'], lat: ['lat', 'latitude'], lng: ['lng', 'lon', 'long', 'longitude'],
  vibe_tags: ['vibe_tags', 'vibes', 'tags'],
};
const TEMPLATE_HEADERS = ['name', 'address', 'city', 'state', 'zip_code', 'neighborhood', 'type', 'category', 'cuisine', 'phone', 'website', 'reservation_url', 'price_level', 'hours_display', 'description', 'lat', 'lng', 'vibe_tags'];

function fail(status, message) { const e = new Error(message); e.status = status; return e; }

// RFC 4180 parser: quoted fields, doubled quotes, CRLF/LF, embedded newlines.
function parseCsv(text) {
  if (typeof text !== 'string') throw fail(400, 'CSV text is required');
  if (Buffer.byteLength(text) > MAX_BYTES) throw fail(413, 'CSV is larger than 3 MB');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = []; let row = [], field = '', quoted = false, i = 0;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(field); field = '';
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = []; if (c === '\r' && text[i + 1] === '\n') i++; i++;
      if (rows.length > MAX_ROWS + 1) throw fail(413, 'CSV has more than ' + MAX_ROWS + ' rows');
      continue;
    }
    field += c; i++;
  }
  if (quoted) throw fail(400, 'CSV has an unclosed quoted field');
  row.push(field); if (row.some(v => v.trim() !== '')) rows.push(row);
  if (!rows.length) throw fail(400, 'CSV is empty');
  const headers = rows[0].map(h => h.trim());
  if (headers.some(h => !h)) throw fail(400, 'Every column needs a header');
  if (new Set(headers.map(h => h.toLowerCase())).size !== headers.length) throw fail(400, 'Column headers must be unique');
  const data = rows.slice(1);
  if (data.length > MAX_ROWS) throw fail(413, 'CSV has more than ' + MAX_ROWS + ' rows');
  return { headers, rows: data.map(r => Object.fromEntries(headers.map((h, j) => [h, (r[j] ?? '').trim()]))) };
}

function suggestMapping(headers) {
  const mapping = {};
  for (const field of FIELD_NAMES) {
    const hit = headers.find(h => ALIASES[field].includes(h.toLowerCase().replace(/[\s-]+/g, '_')));
    if (hit) mapping[field] = hit;
  }
  return mapping;
}

function validateMapping(mapping, headers) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw fail(400, 'Column mapping is required');
  const out = {};
  for (const [field, header] of Object.entries(mapping)) {
    if (header == null || header === '') continue;
    if (!FIELD_NAMES.includes(field)) throw fail(400, 'Unknown venue field: ' + field);
    if (!headers.includes(header)) throw fail(400, 'Mapped column not in file: ' + header);
    if (BLOCKED_HEADERS.test(header)) throw fail(400, 'Image columns cannot be imported');
    out[field] = header;
  }
  if (!out.name) throw fail(400, 'Map a column to the venue name');
  return out;
}

function httpUrl(text) {
  try { const u = new URL(text); if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null; return u.href; } catch (_) { return null; }
}

function cleanValue(field, raw) {
  const spec = FIELDS[field];
  const text = String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!text) return { value: null };
  if (spec.max && text.length > spec.max) return { error: field + ' is longer than ' + spec.max + ' characters' };
  switch (spec.type) {
    case 'url': { const u = httpUrl(/^https?:\/\//i.test(text) ? text : 'https://' + text); let host = ''; try { host = u ? new URL(u).hostname : ''; } catch (_) {} return u && host.includes('.') ? { value: u } : { error: field + ' is not a valid web address' }; }
    case 'phone': return /^[+()0-9 .\-ext]{7,30}$/i.test(text) ? { value: text } : { error: 'phone is not a valid phone number' };
    case 'price': { const n = /^\$+$/.test(text) ? text.length : Number(text); return Number.isInteger(n) && n >= 1 && n <= 4 ? { value: n } : { error: 'price_level must be 1-4 or $-$$$$' }; }
    case 'lat': case 'lng': {
      const n = Number(text), lim = spec.type === 'lat' ? 90 : 180;
      return /^[+-]?\d+(\.\d+)?$/.test(text) && Math.abs(n) <= lim ? { value: Number(n.toFixed(6)) } : { error: field + ' is not a valid coordinate' };
    }
    case 'kind': { const k = text.toLowerCase().replace(/\s+/g, '_'); return /^[a-z_]{2,50}$/.test(k) ? { value: k } : { error: 'type must be letters only' }; }
    case 'tags': {
      const tags = [...new Set(text.split(/[;|,]/).map(t => t.trim().toLowerCase()).filter(Boolean))];
      if (tags.length > 12 || tags.some(t => t.length > 40)) return { error: 'vibe_tags allows up to 12 tags of 40 characters' };
      return { value: tags };
    }
    default: return { value: text };
  }
}

function mapRow(raw, mapping) {
  const venue = {}, errors = [];
  for (const [field, header] of Object.entries(mapping)) {
    const r = cleanValue(field, raw[header]);
    if (r.error) errors.push(r.error); else if (r.value !== null) venue[field] = r.value;
  }
  if (!venue.name) errors.push('name is required');
  else if (isEscortListing(venue)) errors.push('escort-service listings are not allowed on SceneLink');
  if ((venue.lat == null) !== (venue.lng == null)) errors.push('lat and lng must both be set');
  return { venue, errors };
}

const STOP = new Set(['the', 'and', 'restaurant', 'bar', 'cafe', 'boston']);
function normName(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w && !STOP.has(w)).join(' ');
}
const ABBR = { street: 'st', avenue: 'ave', road: 'rd', boulevard: 'blvd', place: 'pl', square: 'sq', drive: 'dr', court: 'ct', highway: 'hwy', parkway: 'pkwy', lane: 'ln', terrace: 'ter' };
function normAddress(s) {
  const words = String(s || '').toLowerCase().split(',')[0].replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).map(w => ABBR[w] || w);
  return words.join(' ');
}
function bigrams(s) { const out = new Map(); const t = s.replace(/ /g, ''); for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); } return out; }
function similarity(a, b) {
  if (!a || !b) return 0; if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b); let inter = 0, total = 0;
  for (const [g, n] of A) { inter += Math.min(n, B.get(g) || 0); total += n; }
  for (const n of B.values()) total += n;
  return total ? (2 * inter) / total : 0;
}
function meters(a, b) {
  const R = 6371000, toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function findMatch(venue, index) {
  const name = normName(venue.name), addr = normAddress(venue.address);
  let best = null;
  for (const v of index) {
    const sim = similarity(name, v._name);
    if (sim < 0.85) continue;
    const sameAddress = Boolean(addr && v._addr && addr === v._addr);
    const lat = Number(v.lat), lng = Number(v.lng);
    const near = venue.lat != null && Number.isFinite(lat) && Number.isFinite(lng) && v.lat != null ? meters(venue, { lat, lng }) <= 150 : false;
    if (!sameAddress && !near) continue;
    const score = sim + (sameAddress ? 0.2 : 0) + (near ? 0.1 : 0);
    if (!best || score > best.score) best = { venue: v, score, sameAddress, near, nameSimilarity: Number(sim.toFixed(3)) };
  }
  return best;
}

function isEmpty(v) { return v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0); }
function same(a, b) {
  if (isEmpty(a) && isEmpty(b)) return true;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a || []) === JSON.stringify(b || []);
  return String(a ?? '').trim() === String(b ?? '').trim();
}

async function loadIndex(db) {
  const cols = FIELD_NAMES.filter(f => f !== 'name').map(f => 'v.' + f).join(', ');
  const r = await db.query('SELECT v.id, v.slug, v.name, v.hidden_at, ' + cols + ' FROM venues v');
  return r.rows.map(v => ({ ...v, _name: normName(v.name), _addr: normAddress(v.address) }));
}

function classify(parsed, mapping, index, { overwrite = false } = {}) {
  const seen = new Map();
  const results = parsed.rows.map((raw, i) => {
    const rowNumber = i + 2; // header is line 1
    const { venue, errors } = mapRow(raw, mapping);
    const out = { row: rowNumber, venue, status: 'new', errors, match: null, changes: {} };
    if (!errors.length) {
      const key = normName(venue.name) + '|' + normAddress(venue.address);
      if (seen.has(key)) errors.push('duplicate of row ' + seen.get(key) + ' in this file');
      else seen.set(key, rowNumber);
    }
    if (errors.length) { out.status = 'error'; return out; }
    const m = findMatch(venue, index);
    if (!m) return out;
    out.match = { id: m.venue.id, slug: m.venue.slug, name: m.venue.name, address: m.venue.address || null, hidden: Boolean(m.venue.hidden_at), name_similarity: m.nameSimilarity, same_address: m.sameAddress, nearby: m.near };
    for (const [field, value] of Object.entries(venue)) {
      if (field === 'name') continue;
      const current = m.venue[field];
      if (same(current, value)) continue;
      if (isEmpty(current)) out.changes[field] = { from: null, to: value, fill: true };
      else if (overwrite) out.changes[field] = { from: current, to: value, fill: false };
    }
    out.status = Object.keys(out.changes).length ? 'update' : 'match';
    return out;
  });
  const counts = { new: 0, update: 0, match: 0, error: 0 };
  results.forEach(r => { counts[r.status]++; });
  return { results, counts };
}

function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function slugify(name) {
  const s = String(name).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'venue';
  return s + '-' + crypto.randomBytes(3).toString('hex');
}
function dbValue(field, value) { return FIELDS[field].type === 'tags' ? JSON.stringify(value) : value; }
function cast(field) { return FIELDS[field].type === 'tags' ? '::jsonb' : ''; }

async function preview(db, { csv, mapping, overwrite = false }) {
  const parsed = parseCsv(csv);
  const ignored = parsed.headers.filter(h => BLOCKED_HEADERS.test(h));
  const used = mapping && Object.keys(mapping).length ? validateMapping(mapping, parsed.headers) : validateMapping(suggestMapping(parsed.headers), parsed.headers);
  const index = await loadIndex(db);
  const { results, counts } = classify(parsed, used, index, { overwrite: overwrite === true });
  return { headers: parsed.headers, mapping: used, suggested: suggestMapping(parsed.headers), ignored_image_columns: ignored, total: parsed.rows.length, counts, rows: results, file_sha256: sha256(csv) };
}

async function apply(pool, req, { csv, mapping, overwrite = false, rows, file_name }) {
  const fileName = typeof file_name === 'string' && file_name.trim() ? file_name.trim().slice(0, 200) : null;
  if (!fileName) throw fail(400, 'File name is required');
  if (!Array.isArray(rows) || !rows.length) throw fail(400, 'Select at least one row to import');
  const selected = new Set(rows.map(Number).filter(n => Number.isSafeInteger(n) && n >= 2));
  const parsed = parseCsv(csv);
  const used = validateMapping(mapping, parsed.headers);
  const adminId = (req.admin && req.admin.userId) || null;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '60000ms'");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('scenelink:admin-csv-import', 0))");
    const index = await loadIndex(db);
    const { results } = classify(parsed, used, index, { overwrite: overwrite === true });
    const chosen = results.filter(r => selected.has(r.row));
    if (!chosen.length) throw fail(400, 'None of the selected rows are in this file');
    const label = req.user && (req.user.email || req.user.id) || (req.admin && req.admin.via) || 'admin';
    const imp = (await db.query(
      'INSERT INTO admin_csv_imports(admin_user_id, admin_label, file_name, file_sha256, overwrite, rows_total, rows_selected) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at',
      [adminId, String(label).slice(0, 200), fileName, sha256(csv), overwrite === true, parsed.rows.length, chosen.length]
    )).rows[0];
    const at = new Date().toISOString();
    const counts = { inserted: 0, updated: 0, skipped: 0, errors: 0 };
    // Stage every approved row first, then upsert from the staged payloads.
    const staged = [];
    for (const r of chosen) {
      const action = r.status === 'new' ? 'insert' : r.status === 'update' ? 'update' : 'skip';
      if (r.status === 'error') counts.errors++;
      const s = await db.query('INSERT INTO admin_csv_import_rows(import_id, row_number, action, venue_id, payload, changes) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb) RETURNING id',
        [imp.id, r.row, r.status === 'error' ? 'skip' : action, r.match ? r.match.id : null, JSON.stringify({ venue: r.venue, errors: r.errors, status: r.status }), JSON.stringify(r.changes)]);
      staged.push({ id: s.rows[0].id, r, action: r.status === 'error' ? 'skip' : action });
    }
    for (const { id, r, action } of staged) {
      if (action === 'skip') { counts.skipped++; continue; }
      if (action === 'insert') {
        const fields = Object.keys(r.venue);
        const provenance = Object.fromEntries(fields.map(f => [f, { source: 'admin_csv', import_id: imp.id, status: 'imported', row: r.row, at }]));
        const cols = ['slug', ...fields, 'source', 'is_active', 'field_provenance'];
        const vals = [slugify(r.venue.name), ...fields.map(f => dbValue(f, r.venue[f])), 'admin_csv', true, JSON.stringify(provenance)];
        const placeholders = cols.map((c, i) => '$' + (i + 1) + (c === 'field_provenance' ? '::jsonb' : (FIELDS[c] ? cast(c) : '')));
        const ins = await db.query('INSERT INTO venues(' + cols.join(', ') + ') VALUES (' + placeholders.join(', ') + ') RETURNING id, slug', vals);
        await db.query('UPDATE admin_csv_import_rows SET venue_id = $2 WHERE id = $1', [id, ins.rows[0].id]);
        counts.inserted++;
        continue;
      }
      const current = (await db.query('SELECT * FROM venues WHERE id = $1 FOR UPDATE', [r.match.id])).rows[0];
      if (!current) { counts.skipped++; continue; }
      const sets = [], vals = [r.match.id], previous = {};
      const prov = current.field_provenance && typeof current.field_provenance === 'object' ? current.field_provenance : {};
      const newProv = {};
      for (const [field, change] of Object.entries(r.changes)) {
        if (!FIELDS[field]) continue;
        if (!isEmpty(current[field]) && overwrite !== true) continue;
        previous[field] = { value: current[field] ?? null, provenance: Object.hasOwn(prov, field) ? prov[field] : null };
        vals.push(dbValue(field, change.to));
        sets.push(field + ' = $' + vals.length + cast(field));
        newProv[field] = { source: 'admin_csv', import_id: imp.id, status: 'imported', row: r.row, previous: current[field] ?? null, at };
      }
      if (!sets.length) { counts.skipped++; continue; }
      vals.push(JSON.stringify(newProv));
      await db.query('UPDATE venues SET ' + sets.join(', ') + ", field_provenance = COALESCE(field_provenance, '{}'::jsonb) || $" + vals.length + '::jsonb, updated_at = now() WHERE id = $1', vals);
      await db.query('UPDATE admin_csv_import_rows SET previous = $2::jsonb WHERE id = $1', [id, JSON.stringify(previous)]);
      counts.updated++;
    }
    await db.query('UPDATE admin_csv_imports SET inserted_count = $2, updated_count = $3, skipped_count = $4, error_count = $5 WHERE id = $1', [imp.id, counts.inserted, counts.updated, counts.skipped, counts.errors]);
    await require('./admin-audit').log(db, req, 'csv_import.apply', 'csv_import', imp.id, { file_name: fileName, overwrite: overwrite === true, ...counts });
    await db.query('COMMIT');
    return { import_id: imp.id, created_at: imp.created_at, ...counts };
  } catch (err) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally { db.release(); }
}

const REFERENCE_TABLES = ['favorites', 'checkins', 'reviews', 'posts', 'venue_rankings', 'list_items', 'plan_stops', 'events', 'business_users', 'venue_photos'];
async function referenced(db, venueId) {
  for (const table of REFERENCE_TABLES) {
    const exists = await db.query('SELECT to_regclass($1) IS NOT NULL AS ok', ['public.' + table]);
    if (!exists.rows[0].ok) continue;
    const col = await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'venue_id'", [table]);
    if (!col.rows.length) continue;
    const r = await db.query('SELECT 1 FROM ' + table + ' WHERE venue_id = $1 LIMIT 1', [venueId]);
    if (r.rows.length) return table;
  }
  return null;
}

async function rollback(pool, req, importId) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '60000ms'");
    const imp = (await db.query('SELECT * FROM admin_csv_imports WHERE id = $1 FOR UPDATE', [importId])).rows[0];
    if (!imp) throw fail(404, 'Import not found');
    if (imp.status === 'rolled_back') throw fail(409, 'This import was already rolled back');
    const staged = (await db.query("SELECT * FROM admin_csv_import_rows WHERE import_id = $1 AND action <> 'skip' ORDER BY row_number DESC", [importId])).rows;
    const summary = { deleted: 0, hidden: 0, restored_fields: 0, kept_fields: 0, missing: 0 };
    const at = new Date().toISOString();
    for (const s of staged) {
      if (!s.venue_id) continue;
      const current = (await db.query('SELECT * FROM venues WHERE id = $1 FOR UPDATE', [s.venue_id])).rows[0];
      if (!current) { summary.missing++; continue; }
      if (s.action === 'insert') {
        const ref = await referenced(db, s.venue_id);
        if (ref) {
          // Members already used this venue; hide it instead of cascading their data away.
          await db.query('UPDATE venues SET hidden_at = COALESCE(hidden_at, now()), hidden_reason = COALESCE(hidden_reason, $2::jsonb) WHERE id = $1',
            [s.venue_id, JSON.stringify({ rule: 'csv_rollback', checked_at: at, detail: 'Inserted by CSV import ' + importId + '; kept hidden because ' + ref + ' references it', evidence: { import_id: importId } })]);
          summary.hidden++;
        } else {
          await db.query('DELETE FROM venues WHERE id = $1', [s.venue_id]);
          summary.deleted++;
        }
        continue;
      }
      const prov = current.field_provenance && typeof current.field_provenance === 'object' ? { ...current.field_provenance } : {};
      const sets = [], vals = [s.venue_id];
      for (const [field, prev] of Object.entries(s.previous || {})) {
        if (!FIELDS[field]) continue;
        const change = (s.changes || {})[field];
        // Only restore when nobody changed the field after the import.
        if (!change || !same(current[field], change.to)) { summary.kept_fields++; continue; }
        vals.push(prev.value == null ? null : dbValue(field, prev.value));
        sets.push(field + ' = $' + vals.length + cast(field));
        if (prev.provenance == null) delete prov[field]; else prov[field] = prev.provenance;
        summary.restored_fields++;
      }
      if (sets.length) {
        vals.push(JSON.stringify(prov));
        await db.query('UPDATE venues SET ' + sets.join(', ') + ', field_provenance = $' + vals.length + '::jsonb, updated_at = now() WHERE id = $1', vals);
      }
    }
    await db.query("UPDATE admin_csv_imports SET status = 'rolled_back', rolled_back_at = now(), rolled_back_by = $2, rollback_summary = $3::jsonb WHERE id = $1",
      [importId, (req.admin && req.admin.userId) || null, JSON.stringify(summary)]);
    await require('./admin-audit').log(db, req, 'csv_import.rollback', 'csv_import', importId, summary);
    await db.query('COMMIT');
    return { import_id: importId, ...summary };
  } catch (err) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally { db.release(); }
}

async function history(db, limit = 50) {
  const r = await db.query('SELECT i.id, i.file_name, i.admin_label, i.overwrite, i.rows_total, i.rows_selected, i.inserted_count, i.updated_count, i.skipped_count, i.error_count, i.status, i.rolled_back_at, i.rollback_summary, i.created_at, u.display_name AS admin_name, u.email AS admin_email FROM admin_csv_imports i LEFT JOIN users u ON u.id = i.admin_user_id ORDER BY i.created_at DESC LIMIT $1', [limit]);
  return r.rows;
}

function template() { return TEMPLATE_HEADERS.join(',') + '\n'; }

module.exports = { MAX_ROWS, MAX_BYTES, FIELDS, FIELD_NAMES, parseCsv, suggestMapping, validateMapping, mapRow, cleanValue, normName, normAddress, similarity, findMatch, classify, preview, apply, rollback, history, template };
