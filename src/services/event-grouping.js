'use strict';
// Display/API grouping of provider time slots. Rows are never merged or deleted.
//
// Several start times on one day are collapsed into ONE card only for a confirmed
// timed-entry listing (a museum or attraction sold in hourly entry slots, e.g. the
// Sports Museum Tour). A matching title, venue and day is NOT enough: two
// separately ticketed performances of the same show must stay two cards.
//
// A group needs, in this order of evidence:
//   * the same non-empty Ticketmaster attraction id on every row, AND
//   * either an explicit provider classification of timed entry / attraction /
//     admission / museum on every row,
//   * or a non-performance classification (Miscellaneous / Tour) on every row,
//     no performance classification, and a regular slot cadence
//     (3+ distinct times, equal gaps of 10 minutes to 4 hours).
// Anything else (missing classification, unknown attraction, irregular times, two
// slots only on the weak path) stays separate.

const EXPLICIT = /\b(timed[\s-]*entry|attractions?|admission|museums?)\b/;
const NON_PERFORMANCE = /^(miscellaneous|tours?)$/;
const PERFORMANCE = /\b(music|concert|theat(?:re|er)|musical|comedy|opera|ballet|dance|classical|film|rock|pop|hockey|basketball|baseball|football|soccer|game)\b/;

function classTokens(event) {
  return String(event?.event_class || '').toLowerCase().split('|').map(t => t.trim()).filter(Boolean);
}
const minutes = t => { const m = /^(\d{2}):(\d{2})/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

// Evidence that these rows (same title, venue, day and attraction) are one timed-entry listing.
function confirmedTimedEntry(rows) {
  if (rows.some(r => !r.attraction_key) || new Set(rows.map(r => String(r.attraction_key))).size !== 1) return false;
  const tokens = rows.map(classTokens);
  if (tokens.some(t => !t.length)) return false;
  if (tokens.every(t => t.some(x => EXPLICIT.test(x)))) return true;
  if (!tokens.every(t => t.some(x => NON_PERFORMANCE.test(x)) && !t.some(x => PERFORMANCE.test(x)))) return false;
  const times = [...new Set(rows.map(r => minutes(r.start_time)).filter(m => m !== null))].sort((a, b) => a - b);
  if (times.length < 3 || times.length !== new Set(rows.map(r => r.start_time).filter(Boolean)).size) return false;
  const gap = times[1] - times[0];
  return gap >= 10 && gap <= 240 && times.every((t, i) => i === 0 || t - times[i - 1] === gap);
}

function normalizeTitle(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function venueKey(event) {
  if (event.venue_id) return 'id:' + String(event.venue_id);
  const name = normalizeTitle(event.venue_name);
  return name ? 'name:' + name : '';
}

function groupKey(event) {
  if (!event || typeof event !== 'object') return '';
  const title = normalizeTitle(event.title), venue = venueKey(event), date = String(event.date || '').slice(0, 10);
  if (!title || !venue || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  return [title, venue, date, event.attraction_key ? String(event.attraction_key) : ''].join('|');
}

function slotOf(event) {
  return {
    id: event.id, start_time: event.start_time || null, end_time: event.end_time || null,
    price: event.price || null, event_url: event.event_url || null,
    url: event.id ? '/events/' + event.id : null,
    booking: event.booking || null, my_rsvp: event.my_rsvp ?? null,
    my_rsvp_audience: event.my_rsvp_audience ?? null, my_rsvp_revision: event.my_rsvp_revision ?? null,
  };
}

function timeOrder(a, b) {
  const x = a.start_time || '99:99', y = b.start_time || '99:99';
  return x < y ? -1 : x > y ? 1 : String(a.id).localeCompare(String(b.id));
}

// Returns cards in first-appearance order. Each card is the earliest slot's row
// plus slots[] (every row's own id and ticket link), slot_count and grouped.
function groupEventSlots(events) {
  const list = Array.isArray(events) ? events.filter(e => e && typeof e === 'object') : [];
  const buckets = new Map();
  const order = [];
  list.forEach((event, index) => {
    const key = groupKey(event) || ('single:' + index);
    if (!buckets.has(key)) { buckets.set(key, []); order.push(key); }
    buckets.get(key).push(event);
  });
  return order.map(key => {
    const rows = buckets.get(key);
    const times = new Set(rows.map(r => r.start_time).filter(Boolean));
    if (rows.length < 2 || times.size < 2 || !confirmedTimedEntry(rows)) {
      // Not a confirmed timed-entry series (separately ticketed performances, unknown
      // classification, same time twice, irregular times): keep each row as its own card.
      return rows.map(row => ({ ...row, grouped: false, slot_count: 1, slots: [slotOf(row)] }));
    }
    const sorted = [...rows].sort(timeOrder);
    return [{ ...sorted[0], grouped: true, group_key: key, slot_count: sorted.length, slots: sorted.map(slotOf) }];
  }).flat();
}

// The public list keeps the next occurrence of a repeated title at the same
// venue: later DATES of a recurring listing are folded into the first one.
// Every performance on that first date stays its own card, so a matinee and an
// evening show (e.g. Holiday Pops at 3:00 PM and 7:30 PM) are both listed.
// Only an exact repeat (same date and same start time) is dropped as a duplicate
// listing. Rows stay in the database; this is display grouping only.
function collapseRecurring(cards) {
  const firstDate = new Map();
  const seenTimes = new Map();
  const out = [];
  for (const card of Array.isArray(cards) ? cards : []) {
    const title = normalizeTitle(card && card.title);
    const venue = venueKey(card || {});
    if (!title || !venue) { out.push(card); continue; }
    const key = title + '\n' + venue;
    const date = String(card.date || '').slice(0, 10);
    if (!firstDate.has(key)) firstDate.set(key, date);
    else if (firstDate.get(key) !== date) continue;
    const slots = Array.isArray(card.slots) && card.slots.length ? card.slots : [card];
    const times = slots.map(slot => String((slot && slot.start_time) || ''));
    const known = seenTimes.get(key) || new Set();
    // A card with no listed time is kept unless an identical untimed card was kept.
    if (times.every(t => known.has(t))) continue;
    for (const t of times) known.add(t);
    seenTimes.set(key, known);
    out.push(card);
  }
  return out;
}

// Same title at the same venue on the same day, with more than one start time,
// is one card. A later day stays its own card so a week of games is not dropped.
function collapseSameDayShowtimes(events) {
  const cards = groupEventSlots(events);
  const buckets = new Map();
  const order = [];
  for (const card of cards) {
    const key = [normalizeTitle(card && card.title), venueKey(card || {}), String(card && card.date || '').slice(0, 10)].join('|');
    if (!key || key.startsWith('|')) { order.push(card); continue; }
    if (!buckets.has(key)) { buckets.set(key, []); order.push(key); }
    buckets.get(key).push(card);
  }
  return order.map(item => {
    if (typeof item !== 'string') return item;
    const rows = buckets.get(item) || [];
    if (rows.length < 2) return rows[0];
    const slots = rows.flatMap(row => (Array.isArray(row.slots) && row.slots.length) ? row.slots : [slotOf(row)]);
    const times = new Set(slots.map(slot => slot.start_time).filter(Boolean));
    if (times.size < 2) return rows[0];
    return { ...rows[0], grouped: true, slot_count: slots.length, slots };
  });
}

module.exports = { groupEventSlots, collapseRecurring, collapseSameDayShowtimes, normalizeTitle, groupKey, confirmedTimedEntry };
