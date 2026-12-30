'use strict';

// Boston wall time. Unknown or unparseable hours return null — never "open".
const DAY = {Su:0, Mo:1, Tu:2, We:3, Th:4, Fr:5, Sa:6};
const ZONE = 'America/New_York';

function pad(n) { return String(n).padStart(2, '0'); }

function zonedParts(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  const day = {Sun:0, Mon:1, Tue:2, Wed:3, Thu:4, Fri:5, Sat:6}[parts.weekday];
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  if (!Number.isInteger(day) || !Number.isInteger(hour)) return null;
  return {day, minutes: hour * 60 + Number(parts.minute)};
}

function bostonWallTime(now, hour, minute) {
  const day = new Intl.DateTimeFormat('en-CA', {timeZone: ZONE, year:'numeric', month:'2-digit', day:'2-digit'}).format(now);
  const guess = new Date(`${day}T${pad(hour)}:${pad(minute)}:00Z`);
  const shown = Number(new Intl.DateTimeFormat('en-US', {timeZone: ZONE, hour:'2-digit', hourCycle:'h23'}).format(guess));
  const hourShown = shown === 24 ? 0 : shown;
  return new Date(guess.getTime() + ((hour - hourShown) * 3600000));
}

function bostonDate(now) {
  return new Intl.DateTimeFormat('en-CA', {timeZone: ZONE, year:'numeric', month:'2-digit', day:'2-digit'}).format(now);
}

function shiftToWeekday(now, weekday) {
  const parts = zonedParts(now);
  if (!parts) return now;
  const delta = (weekday - parts.day + 7) % 7;
  if (delta === 0) return now;
  const [year, month, day] = bostonDate(now).split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + delta));
  return new Date(shifted.toISOString().slice(0, 10) + 'T17:00:00Z');
}

function openCheckTime(times, now = new Date()) {
  const list = Array.isArray(times) ? times : [];
  const clock = list.find(item => typeof item === 'string' && /^after:(?:[01]\d|2[0-3]):[0-5]\d$/.test(item));
  const dow = list.find(item => typeof item === 'string' && /^dow:[0-6]$/.test(item));
  if (!clock && !dow) {
    if (list.includes('latenight')) return bostonWallTime(now, 22, 30);
    if (list.includes('lunch')) return bostonWallTime(now, 12, 30);
    if (list.includes('brunch')) return bostonWallTime(now, 11, 0);
    if (list.includes('tonight')) {
      const parts = zonedParts(now);
      if (parts && parts.minutes >= 17 * 60) return now;
      return bostonWallTime(now, 19, 0);
    }
    return null;
  }
  let hour = null;
  let minute = 0;
  if (clock) {
    const [h, m] = clock.slice(6).split(':');
    hour = Number(h);
    minute = Number(m);
  } else if (list.includes('brunch')) {
    hour = 11;
  } else if (list.includes('latenight')) {
    hour = 22;
    minute = 30;
  } else if (list.includes('lunch')) {
    hour = 12;
    minute = 30;
  } else if (list.includes('tonight')) {
    hour = 19;
  }
  if (hour == null) return null;
  return bostonWallTime(dow ? shiftToWeekday(now, Number(dow.slice(4))) : now, hour, minute);
}

function minutes(hour, minute) {
  const h = Number(hour), m = Number(minute);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 24 || m < 0 || m > 59) return null;
  if (h === 24) return m === 0 ? 24 * 60 : null;
  return h * 60 + m;
}

function covers(openDay, openMin, closeDay, closeMin, day, nowMin) {
  if (openDay === closeDay) {
    if (closeMin === 24 * 60) return day === openDay && nowMin >= openMin;
    if (closeMin <= openMin) {
      return (day === openDay && nowMin >= openMin) || (day === (openDay + 1) % 7 && nowMin < closeMin);
    }
    return day === openDay && nowMin >= openMin && nowMin < closeMin;
  }
  if (day === openDay && nowMin >= openMin) return true;
  if (day === closeDay && nowMin < closeMin) return true;
  return false;
}

function fromPeriods(periods, day, nowMin) {
  let saw = false;
  for (const period of periods) {
    if (!period || typeof period !== 'object' || !period.open) continue;
    const openDay = Number(period.open.day);
    const openMin = minutes(period.open.hour, period.open.minute || 0);
    if (!Number.isInteger(openDay) || openDay < 0 || openDay > 6 || openMin == null) return null;
    saw = true;
    if (!period.close) {
      if (openMin === 0 && day === openDay) return true;
      continue;
    }
    const closeDay = Number(period.close.day);
    const closeMin = minutes(period.close.hour, period.close.minute || 0);
    if (!Number.isInteger(closeDay) || closeDay < 0 || closeDay > 6 || closeMin == null) return null;
    if (covers(openDay, openMin, closeDay, closeMin, day, nowMin)) return true;
  }
  return saw ? false : null;
}

function parseClock(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!m) return null;
  return minutes(m[1], m[2]);
}

function expandDays(token) {
  const names = token.split(',').map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const name of names) {
    const range = /^([A-Za-z]{2})-([A-Za-z]{2})$/.exec(name);
    if (range) {
      const a = DAY[range[1][0].toUpperCase() + range[1][1].toLowerCase()];
      const b = DAY[range[2][0].toUpperCase() + range[2][1].toLowerCase()];
      if (a == null || b == null) return null;
      for (let i = 0; i < 7; i++) {
        const day = (a + i) % 7;
        out.push(day);
        if (day === b) break;
      }
      continue;
    }
    const key = name[0].toUpperCase() + name.slice(1, 2).toLowerCase();
    if (DAY[key] == null || name.length !== 2) return null;
    out.push(DAY[key]);
  }
  return out.length ? out : null;
}

function fromOsm(text, day, nowMin) {
  const cleaned = String(text).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || /24\s*\/\s*7|24\s*hours/i.test(cleaned)) {
    if (/24\s*\/\s*7|24\s*hours/i.test(cleaned)) return true;
  }
  const rules = cleaned.split(';').map(s => s.trim()).filter(Boolean);
  const spans = [];
  for (const rule of rules) {
    if (/^ph\b|off$/i.test(rule) || /\b(off|closed)\b/i.test(rule) && !/\d/.test(rule)) continue;
    const match = /^([A-Za-z]{2}(?:-[A-Za-z]{2})?(?:,[A-Za-z]{2}(?:-[A-Za-z]{2})?)*)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(rule);
    if (!match) return null;
    const days = expandDays(match[1]);
    const openMin = parseClock(match[2]);
    const closeMin = parseClock(match[3]);
    if (!days || openMin == null || closeMin == null || openMin === closeMin) return null;
    for (const openDay of days) spans.push({openDay, openMin, closeMin});
  }
  if (!spans.length) return null;
  for (const span of spans) {
    const closeDay = span.closeMin <= span.openMin && span.closeMin !== 24 * 60 ? (span.openDay + 1) % 7 : span.openDay;
    if (covers(span.openDay, span.openMin, closeDay, span.closeMin, day, nowMin)) return true;
  }
  return false;
}

function isOpenAt(hoursJson, hoursDisplay, at = new Date()) {
  const when = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(when.getTime())) return null;
  const parts = zonedParts(when);
  if (!parts) return null;
  const periods = hoursJson && typeof hoursJson === 'object' && !Array.isArray(hoursJson) ? hoursJson.periods : null;
  if (Array.isArray(periods) && periods.length) return fromPeriods(periods, parts.day, parts.minutes);
  if (typeof hoursJson === 'string' && hoursJson.trim()) return fromOsm(hoursJson, parts.day, parts.minutes);
  if (typeof hoursDisplay === 'string' && hoursDisplay.trim()) return fromOsm(hoursDisplay, parts.day, parts.minutes);
  return null;
}

function openNowStatus(hoursJson, hoursDisplay, at = new Date()) {
  const state = isOpenAt(hoursJson, hoursDisplay, at);
  return state === true ? 'open' : state === false ? 'closed' : 'unknown';
}

function selectByListedHours(rows, times, now = new Date()) {
  const checkAt = openCheckTime(times, now);
  if (!checkAt || !Array.isArray(rows) || !rows.length) return {rows: rows || [], checkAt: null, matchedOpen: false, note: ''};
  const open = rows.filter(row => isOpenAt(row.hours_json, row.hours_display, checkAt) === true);
  if (open.length) {
    return {rows: open, checkAt, matchedOpen: true, note: 'These matches are open according to listed hours. Confirm with the venue.'};
  }
  return {rows, checkAt, matchedOpen: false, note: 'None of these matches have listed hours that show them open then. Confirm hours with each venue.'};
}

// Confirmed-open rows stay first. Unknown hours stay as unverified candidates
// instead of being discarded. Confirmed-closed rows are omitted when anything else remains.
function partitionListedHours(rows, times, now = new Date()) {
  const checkAt = openCheckTime(times, now);
  if (!checkAt || !Array.isArray(rows) || !rows.length) return {rows: rows || [], checkAt: null, matchedOpen: false, note: ''};
  const open = [];
  const unknown = [];
  const closed = [];
  for (const row of rows) {
    const state = isOpenAt(row.hours_json, row.hours_display, checkAt);
    if (state === true) open.push(row);
    else if (state === false) closed.push(row);
    else unknown.push(row);
  }
  const kept = open.length || unknown.length ? [...open, ...unknown] : closed;
  let note = '';
  if (open.length) note = 'These matches are open according to listed hours. Confirm with the venue.' + (unknown.length ? ' Places without listed hours are included after confirmed-open spots.' : '');
  else if (unknown.length) note = 'None of these matches have listed hours that show them open then. Confirm hours with each venue.';
  else note = 'Listed hours show these places closed then. Confirm with each venue.';
  return {rows: kept, checkAt, matchedOpen: open.length > 0, note};
}

module.exports = {isOpenAt, openNowStatus, openCheckTime, selectByListedHours, partitionListedHours, bostonWallTime};
