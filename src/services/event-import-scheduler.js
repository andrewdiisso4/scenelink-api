'use strict';
// Scheduled Ticketmaster import of real upcoming Boston events into the public events table.
// Gated on a Ticketmaster key (TICKETMASTER_API_KEY, or SCENELINK_API_CONSUMER_KEY): without one this module does nothing. Records come only from the
// provider response (never invented), are deduplicated by (source, external_id), and past or
// cancelled listings are never published. Existing non-Ticketmaster events are never touched.
const { stageTicketmaster } = require('./ticketmaster-staging');
const { confirmedTimedEntry } = require('./event-grouping');
const { ticketmasterKey, TICKETMASTER_KEY_NAMES } = require('./ticketmaster-key');
const { assignNeighborhood } = require('./neighborhoods');
const { isHiddenListing } = require('./event-listing-filter');
const { pickTicketmasterImage } = require('./event-image');
const { loadDirectory, matchVenue, relinkUnmatchedEvents } = require('./event-venue-match');
const { notifyFollowersOfNewEvents } = require('./event-retention');

const LOCK_KEY = 728341901; // pg advisory lock: one import at a time across instances
const SEGMENTS = { music: 'music', sports: 'sports', 'arts & theatre': 'arts', film: 'film', miscellaneous: 'other' };

function enabled(env = process.env) {
  return !!ticketmasterKey(env) && env.EVENT_IMPORT_ENABLED !== 'false' && env.NODE_ENV !== 'test';
}
const noKeyMessage = `[events] scheduled import disabled: no Ticketmaster key (checked ${TICKETMASTER_KEY_NAMES.join(', ')})`;
const clip = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
function https(url) { try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; } }
function price(raw) {
  const p = Array.isArray(raw?.priceRanges) ? raw.priceRanges[0] : null;
  if (!p || !Number.isFinite(p.min) || p.currency !== 'USD') return null;
  const f = x => '$' + (Math.round(x * 100) / 100).toString();
  return (Number.isFinite(p.max) && p.max > p.min ? f(p.min) + '–' + f(p.max) : f(p.min)).slice(0, 50);
}
// Provider venue location only (Ticketmaster's own lat/long); never geocoded.
function coordinates(location) {
  const lat = Number(location?.latitude), lng = Number(location?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return { lat: null, lng: null };
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}
// Turn one normalized provider record into an events row, or null when it must not be published.
function toEventRow(rec, today) {
  if (!rec || rec.source !== 'ticketmaster' || typeof rec.external_id !== 'string' || !rec.external_id) return null;
  if (rec.cancelled || ['cancelled', 'canceled', 'postponed'].includes(String(rec.provider_status).toLowerCase())) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.local_date || '') || rec.local_date < today) return null;
  const source_url = https(rec.source_url), title = clip(rec.title, 500);
  if (!source_url || !title) return null;
  const raw = rec.raw || {}, venue = raw._embedded?.venues?.[0] || {};
  if (isHiddenListing({ title, event_class: classification(raw) })) return null;
  const segment = String(raw.classifications?.[0]?.segment?.name || '').toLowerCase();
  return {
    external_id: rec.external_id.slice(0, 200), title, date: rec.local_date,
    start_time: /^\d{2}:\d{2}(:\d{2})?$/.test(rec.local_time || '') ? rec.local_time : null,
    category: SEGMENTS[segment] || clip(segment, 100), venue_name: clip(venue.name, 255),
    venue_city: clip(venue.city?.name, 100), price: price(raw), source_url,
    venue_address: clip(venue.address?.line1, 200),
    ...coordinates(venue.location), attraction_key: clip(raw._embedded?.attractions?.[0]?.id, 120),
    attraction_name: clip(raw._embedded?.attractions?.[0]?.name, 200), event_class: classification(raw),
    image_url: pickTicketmasterImage(raw.images),
  };
}
// Provider classification names, lower case, joined with '|'. Used only as a positive
// signal for timed-entry grouping; never shown to users.
function classification(raw) {
  const names = [];
  const add = c => { for (const k of ['segment', 'genre', 'subGenre', 'type', 'subType']) { const n = c?.[k]?.name; if (typeof n === 'string' && n.trim()) names.push(n.trim().toLowerCase()); } };
  add(raw?.classifications?.[0]);
  add(raw?._embedded?.attractions?.[0]?.classifications?.[0]);
  return clip([...new Set(names)].join('|'), 300);
}
function todayInBoston(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
const tmTime = d => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

async function importOnce(pool, { env = process.env, collect = stageTicketmaster, now = () => new Date(), log = console } = {}) {
  const cred = ticketmasterKey(env);
  if (!enabled(env) || !cred) return { status: 'disabled' };
  const client = await pool.connect();
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (!lock.rows[0].ok) return { status: 'busy' };
    try {
      let batch;
      const start = now(), days = Math.min(90, Math.max(1, parseInt(env.EVENT_IMPORT_WINDOW_DAYS || '30', 10) || 30));
      try {
        batch = await collect({ apiKey: cred.key, city: env.EVENT_CITY || 'Boston',
          startDateTime: tmTime(start), endDateTime: tmTime(new Date(start.getTime() + days * 86400000)) });
      } catch (err) {
        const m = /^Ticketmaster HTTP (\d{3})/.exec(String(err && err.message || ''));
        const status = m ? Number(m[1]) : null;
        if (status === 401 || status === 403) {
          // Key rejected: don't retry early and don't hammer the provider; wait for the next interval.
          log.error(`[events] ticketmaster key rejected status=${status} (key from ${cred.name}); skipping until the next scheduled run`);
          return { status: 'key_rejected', httpStatus: status, keyName: cred.name };
        }
        throw err;
      }
      const today = todayInBoston(start);
      const stats = { status: 'ok', fetched: batch.records.length, inserted: 0, updated: 0, deactivated: 0, skipped: 0, linked: 0 };
      const seen = new Map();
      const directory = await loadDirectory(client);
      const insertedIds = [];
      for (const rec of batch.records) {
        const row = toEventRow(rec, today);
        if (!row) {
          // A listing the provider now reports cancelled/postponed, or that is a
          // test/placeholder/add-on, is withdrawn if we published it. Rows stay.
          if (rec && rec.external_id && (rec.cancelled || /^(cancel|postpon)/i.test(String(rec.provider_status)) || isHiddenListing(rec))) {
            const d = await client.query(`UPDATE events SET is_active=false,updated_at=NOW() WHERE source='ticketmaster' AND external_id=$1 AND is_active IS TRUE`, [rec.external_id]);
            stats.deactivated += d.rowCount;
          }
          stats.skipped++; continue;
        }
        { const k = [row.title, row.venue_name, row.date, row.attraction_key].join('|'); (seen.get(k) || seen.set(k, []).get(k)).push(row); }
        const matched = matchVenue(directory, { venue_name: row.venue_name, lat: row.lat, lng: row.lng, address: row.venue_address });
        const venueId = matched ? matched.id : null;
        if (venueId) stats.linked++;
        const assigned = row.lat != null && row.lng != null ? assignNeighborhood(row.lat, row.lng) : null;
        const values = [row.title, row.category, venueId, row.venue_name, assigned ? assigned.name : row.venue_city, row.date, row.start_time, row.price, row.source_url, row.external_id, row.lat ?? null, row.lng ?? null, row.attraction_key ?? null, row.event_class ?? null, assigned ? assigned.slug : null, row.image_url ?? null, row.attraction_name ?? null];
        const up = await client.query(`UPDATE events SET title=$1,category=$2,venue_id=$3,venue_name=$4,venue_neighborhood=$5,date=$6,start_time=$7,price=$8,
            source_url=$9,event_url=$9,lat=$11,lng=$12,attraction_key=$13,event_class=$14,neighborhood_slug=$15,image_url=$16,attraction_name=$17,is_active=true,updated_at=NOW() WHERE source='ticketmaster' AND external_id=$10`, values);
        if (up.rowCount) { stats.updated++; continue; }
        const inserted = await client.query(`INSERT INTO events(title,category,venue_id,venue_name,venue_neighborhood,date,start_time,price,source_url,event_url,external_id,source,
            is_active,source_review_status,source_reviewed_at,updated_at,lat,lng,attraction_key,event_class,neighborhood_slug,image_url,attraction_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,'ticketmaster',true,'reviewed',NOW(),NOW(),$11,$12,$13,$14,$15,$16,$17) RETURNING id`, values);
        stats.inserted++;
        if (inserted.rows[0]?.id) insertedIds.push(inserted.rows[0].id);
      }
      const relink = await relinkUnmatchedEvents(client, directory);
      stats.linked += relink.linked;
      if (insertedIds.length) await notifyFollowersOfNewEvents(client, insertedIds).catch(err => log.error('[events] follow notices failed:', String(err && err.message || err).slice(0, 160)));
      // Diagnostic for staging: how many same-day start-time series the provider data confirms as timed entry.
      const timedEntryGroups = [...seen.values()].filter(rows => rows.length > 1 && confirmedTimedEntry(rows)).length;
      log.log(`[events] import ${stats.status} fetched=${stats.fetched} inserted=${stats.inserted} updated=${stats.updated} deactivated=${stats.deactivated} skipped=${stats.skipped} linked=${stats.linked} timed_entry_groups=${timedEntryGroups} complete=${batch.complete === true}`);
      return stats;
    } finally { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {}); }
  } finally { client.release(); }
}

let timer = null;
function start(pool, { env = process.env, log = console } = {}) {
  const cred = ticketmasterKey(env);
  if (!enabled(env)) { log.log(cred ? '[events] scheduled import disabled: EVENT_IMPORT_ENABLED=false or NODE_ENV=test' : noKeyMessage); return null; }
  const hours = Math.min(24, Math.max(1, Number(env.EVENT_IMPORT_INTERVAL_HOURS) || 6));
  const run = () => importOnce(pool, { env, log }).catch(err => log.error('[events] import failed:', String(err && err.message || err).replace(/apikey=[^&\s]+/gi, 'apikey=[redacted]').slice(0, 200)));
  const relink = () => loadDirectory(pool).then(directory => relinkUnmatchedEvents(pool, directory)).catch(err => log.error('[events] venue relink failed:', String(err && err.message || err).slice(0, 160)));
  const firstRelink = setTimeout(relink, 15000); firstRelink.unref?.();
  const first = setTimeout(run, 120000); first.unref?.();
  timer = setInterval(run, hours * 3600000); timer.unref?.();
  log.log(`[events] scheduled Ticketmaster import every ${hours}h (first run in 2 min), key from ${cred.name}`);
  return timer;
}
module.exports = { start, importOnce, toEventRow, enabled, todayInBoston, coordinates, classification };
