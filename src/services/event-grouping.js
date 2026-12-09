'use strict';
// Display/API grouping of provider time slots. Rows are never merged or deleted:
// one card per attraction per venue per local day when the SAME listing is sold
// at several start times (e.g. an hourly museum tour). Conservative identity:
// same normalized title, same venue, same date, same attraction id when both
// rows carry one, and at least two distinct start times. Different concerts,
// games or separately billed shows (different titles) always stay separate.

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
    if (rows.length < 2 || times.size < 2) {
      // Same title at the same time twice is not a time-slot series: keep each row.
      return rows.map(row => ({ ...row, grouped: false, slot_count: 1, slots: [slotOf(row)] }));
    }
    const sorted = [...rows].sort(timeOrder);
    return [{ ...sorted[0], grouped: true, group_key: key, slot_count: sorted.length, slots: sorted.map(slotOf) }];
  }).flat();
}

module.exports = { groupEventSlots, normalizeTitle, groupKey };
