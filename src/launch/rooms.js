'use strict';
/** Private decision rooms: invitations -> real venues -> votes -> owner's decision -> attendance RSVP & .ics export.
 * All mutations serialize with a room advisory lock, then canonical pair locks,
 * then a room row lock. These locks are transaction-scoped.
 * No public link grants membership; old itinerary/plan records are left untouched.
 */
const H = require('./shared');
const Messages = require('./messages');
const crypto=require('node:crypto');
const {availableVenueSQL,bookingLink,safePublicHttps,prefillBookingUrl,publicPhoto}=require('../services/venue-helpers');
const {EVENT_TODAY_SQL}=require('../services/event-calendar');
const MAX_MEMBERS = 20, MAX_OPTIONS = 30;
const AVAILABLE_VENUE=availableVenueSQL('');
const ROOM_MEMBER = `(r.owner_id=$1 OR EXISTS(SELECT 1 FROM launch_room_members mine
  WHERE mine.room_id=r.id AND mine.user_id=$1 AND mine.status='accepted'))`;
// A room cannot reveal a blocked user's identity via its roster or votes.
const ROOM_VISIBLE = `(EXISTS(SELECT 1 FROM users owner WHERE owner.id=r.owner_id AND ${H.actorSQL('owner')})
  AND NOT EXISTS(SELECT 1 FROM launch_room_members member JOIN users other ON other.id=member.user_id
    WHERE member.room_id=r.id AND member.status='accepted' AND other.id<>$1
      AND NOT ${H.actorSQL('other')}))`;
function date(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new H.HttpError(400,'Choose a valid date');
  const d = new Date(value+'T12:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==value || Number(value.slice(0,4))<2020 || Number(value.slice(0,4))>2100) throw new H.HttpError(400,'Choose a valid date');
  return value;
}
function clock(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new H.HttpError(400,'Choose a valid start time');
  return value;
}
function normalizeRsvpStatus(value) {
  if (value === 'cant_go') return 'declined';
  if (value === 'going' || value === 'maybe' || value === 'declined') return value;
  throw new H.HttpError(400, "Choose going, maybe, or can't go");
}
function rsvpSummary(head, roster) {
  const counts = { going: 0, maybe: 0, cant_go: 0, pending: 0 };
  const ownerStatus = head.owner_rsvp_status || 'going';
  if (ownerStatus === 'going') counts.going++;
  else if (ownerStatus === 'maybe') counts.maybe++;
  else if (ownerStatus === 'declined') counts.cant_go++;
  else counts.pending++;
  for (const m of roster) {
    if (m.status !== 'accepted') continue;
    if (m.rsvp_status === 'going') counts.going++;
    else if (m.rsvp_status === 'maybe') counts.maybe++;
    else if (m.rsvp_status === 'declined') counts.cant_go++;
    else counts.pending++;
  }
  return { ...counts, total: counts.going + counts.maybe + counts.cant_go + counts.pending };
}
function publicPhone(value) {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/[^\d+]/g, '');
  return digits.length >= 7 && digits.length <= 16 ? digits : null;
}
function stopBooking(row, context = {}) {
  if (!row || !row.is_active) return { reservation_url: null, reservation_provider: null, website: null, reservation_phone: null };
  const website = safePublicHttps(row.website);
  const phone = publicPhone(row.phone);
  const b = bookingLink(row);
  const prefill = { party: context.party, date: context.date, time: context.time };
  if (b.url) return { reservation_url: prefillBookingUrl(b.url, prefill), reservation_provider: b.provider, website, reservation_phone: phone };
  if (website) return { reservation_url: prefillBookingUrl(website, prefill), reservation_provider: 'Website', website, reservation_phone: phone };
  return { reservation_url: null, reservation_provider: null, website: null, reservation_phone: phone };
}
async function emailVerified(db, userId, subject, text) {
  try {
    const mailer = require('../services/mailer');
    if (!mailer.isReady || !mailer.isReady()) return false;
    const user = await db.query(`SELECT email,
      COALESCE((to_jsonb(users)->>'email_verified')::boolean, (to_jsonb(users)->>'email_verified_at') IS NOT NULL, false) AS verified
      FROM users WHERE id=$1 AND is_active IS TRUE`, [userId]);
    if (!user.rows[0] || user.rows[0].verified !== true || !user.rows[0].email) return false;
    const result = await mailer.sendMail({ to: user.rows[0].email, subject, text, privateLog: true });
    return !!(result && result.ok);
  } catch (_) { return false; }
}
async function journeyAvailable(db) {
  const r = await db.query("SELECT to_regclass('launch_room_comments') IS NOT NULL AS available");
  return r.rows[0]?.available === true;
}
// Self-reported reservation tracking on stops (migration 058). This records what
// a member says they booked; it never calls a provider booking API.
const RESERVATION_COLUMNS = ['reservation_status','reservation_code','reservation_time','reservation_party_size','reservation_provider','reservation_confirmed_by','reservation_confirmed_at'];
async function reservationTrackingAvailable(db) {
  const r = await db.query(`SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='launch_room_options' AND column_name = ANY($1::text[])`, [RESERVATION_COLUMNS]);
  return r.rows[0].n === RESERVATION_COLUMNS.length;
}
function optionalText(value, name, max) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new H.HttpError(400, `${name} must be text`);
  const s = value.trim();
  if (!s) return null;
  if (s.length > max || /[\u0000-\u001f\u007f]/.test(s)) throw new H.HttpError(400, `Invalid ${name} (maximum ${max} characters)`);
  return s;
}
function parseStopReservation(body) {
  const b = body || {};
  if (typeof b.reserved !== 'boolean') throw new H.HttpError(400, 'Send reserved: true to mark this stop reserved, or reserved: false to clear it');
  if (!b.reserved) return { reserved: false };
  const code = optionalText(b.confirmation_code, 'confirmation number', 64);
  const provider = optionalText(b.provider, 'provider', 40);
  let time = null;
  if (b.reservation_time != null && b.reservation_time !== '') {
    if (typeof b.reservation_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.reservation_time)) throw new H.HttpError(400, 'Choose a valid reservation time');
    time = b.reservation_time;
  }
  let party = null;
  if (b.party_size != null && b.party_size !== '') {
    const raw = typeof b.party_size === 'number' ? String(b.party_size) : b.party_size;
    if (typeof raw !== 'string' || !/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > 99) throw new H.HttpError(400, 'Party size must be a whole number from 1 to 99');
    party = Number(raw);
  }
  return { reserved: true, code, provider, time, party };
}
// "(Reserved · OpenTable · 19:30 · Party of 4 · Conf #ABC123)" for stops marked reserved.
function reservationIcsNote(o) {
  if (!o || o.reservation_status !== 'reserved') return '';
  const bits = ['Reserved'];
  if (o.reservation_booked_provider) bits.push(String(o.reservation_booked_provider));
  if (o.reservation_time && /^\d{2}:\d{2}/.test(String(o.reservation_time))) bits.push(String(o.reservation_time).slice(0, 5));
  if (o.reservation_party_size) bits.push('Party of ' + Number(o.reservation_party_size));
  if (o.reservation_code) bits.push('Conf #' + String(o.reservation_code));
  return ' (' + bits.join(' · ') + ')';
}
function icsEscape(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}
function icsFold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const out = [];
  let start = 0;
  while (start < line.length) {
    let end = start;
    let size = start === 0 ? 0 : 1; // continuation lines begin with a single space
    while (end < line.length) {
      const ch = line.codePointAt(end);
      const len = ch > 0xffff ? 2 : 1;
      const bLen = Buffer.byteLength(line.slice(end, end + len), 'utf8');
      if (size + bLen > 75 && end > start) break;
      size += bLen;
      end += len;
    }
    out.push((start === 0 ? '' : ' ') + line.slice(start, end));
    start = end;
  }
  return out.join('\r\n');
}
function addDaysYmd(ymd, days) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function formatIcsTime(ymd, hhmm) {
  return ymd.replace(/-/g, '') + 'T' + hhmm.replace(':', '') + '00';
}
function addMinutesClock(ymd, hhmm, minutes) {
  const [h, m] = hhmm.split(':').map(Number);
  const total = h * 60 + m + minutes;
  const dayShift = Math.floor(total / 1440);
  const rem = ((total % 1440) + 1440) % 1440;
  const nh = String(Math.floor(rem / 60)).padStart(2, '0');
  const nm = String(rem % 60).padStart(2, '0');
  return { ymd: dayShift ? addDaysYmd(ymd, dayShift) : ymd, hhmm: nh + ':' + nm };
}
// Walk the timed stops in itinerary order and roll the date forward by one day
// whenever a stop's clock time is earlier than the previous timed stop's clock
// time (i.e. the itinerary crossed midnight). A single timed stop ends 3 hours
// after it starts; multiple timed stops end 2 hours after the last stop.
function planEndAfterStops(ymd, startClock, timedStops) {
  if (timedStops.length < 2) return addMinutesClock(ymd, startClock, 180);
  const minutes = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  let dayOffset = 0;
  let prev = minutes(startClock);
  let lastClock = startClock;
  for (let i = 1; i < timedStops.length; i++) {
    const clock = timedStops[i].start_time.slice(0, 5);
    const cur = minutes(clock);
    if (cur < prev) dayOffset += 1;
    prev = cur;
    lastClock = clock;
  }
  return addMinutesClock(dayOffset ? addDaysYmd(ymd, dayOffset) : ymd, lastClock, 120);
}
// Shared calendar rules, mirrored by the API and browser exporters.
const CALENDAR_DATE_REQUIRED = 'A confirmed plan date is required before exporting to calendar. Choose and save a date for this plan first.';
function calendarDay(value) {
  let day = '';
  if (value && typeof value === 'object' && typeof value.getFullYear === 'function') {
    if (!Number.isFinite(value.getTime())) return null;
    // node-postgres returns SQL DATE values as midnight in the server's local time zone.
    day = String(value.getFullYear()).padStart(4, '0') + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  } else if (typeof value === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)?$/.exec(value);
    if (!m) return null;
    day = m[1];
  } else return null;
  const d = new Date(day + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day ? day : null;
}
function calendarEventTime(value, day) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim(), pad = n => String(n).padStart(2, '0');
  const make = (d, h, m, s, absolute = false) => {
    if (!d || h > 23 || m > 59 || s > 59) return null;
    const hhmm = pad(h) + ':' + pad(m), ss = pad(s);
    return {ymd:d, hhmm, ss, absolute, key:d + 'T' + hhmm + ':' + ss};
  };
  let m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(v);
  if (m) return make(day, +m[1], +m[2], +(m[3] || 0));
  m = /^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*([AP])\.?M\.?$/i.exec(v);
  if (m) {
    const h = +m[1];
    if (h < 1 || h > 12) return null;
    return make(day, h % 12 + (m[4].toUpperCase() === 'P' ? 12 : 0), +(m[2] || 0), +(m[3] || 0));
  }
  m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(v);
  if (m && calendarDay(m[1])) {
    if (!m[5]) return make(m[1], +m[2], +m[3], +(m[4] || 0), true);
    const d = new Date(v);
    if (!Number.isFinite(d.getTime())) return null;
    const p = {};
    for (const part of new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'}).formatToParts(d)) p[part.type] = part.value;
    return make(p.year + '-' + p.month + '-' + p.day, +p.hour % 24, +p.minute, +p.second, true);
  }
  return null;
}
function calendarLinkedEvent(o, planDay) {
  if (!o || !o.event_id) return null;
  const start = calendarEventTime(o.event_start_time, calendarDay(o.event_date) || planDay);
  if (!start) return null;
  let end = calendarEventTime(o.event_end_time, start.ymd);
  if (end && end.key <= start.key) {
    if (!end.absolute) {
      const next = addDaysYmd(start.ymd, 1);
      end = {...end, ymd:next, key:next + 'T' + end.hhmm + ':' + end.ss};
    } else end = null;
  }
  return {start, end};
}
function calendarIcsTime(t) {
  return t.ymd.replace(/-/g, '') + 'T' + t.hhmm.replace(':', '') + t.ss;
}
function calendarDefaultEnd(start, minutes) {
  const e = addMinutesClock(start.ymd, start.hhmm, minutes);
  return {ymd:e.ymd, hhmm:e.hhmm, ss:start.ss, key:e.ymd + 'T' + e.hhmm + ':' + start.ss};
}
function calendarLinkedSchedule(options, ymd) {
  const linked = options.map(o => calendarLinkedEvent(o, ymd));
  if (!linked.some(Boolean)) return null;
  const timeline = [];
  let day = ymd, prev = null;
  options.forEach((o, i) => {
    if (linked[i]) {
      const start = linked[i].start;
      day = start.ymd; prev = start.hhmm;
      timeline.push({start, linked:linked[i]});
    } else if (typeof o.start_time === 'string' && /^\d{2}:\d{2}/.test(o.start_time)) {
      const hhmm = o.start_time.slice(0, 5);
      if (prev !== null && hhmm < prev) day = addDaysYmd(day, 1);
      prev = hhmm;
      timeline.push({start:{ymd:day, hhmm, ss:'00', key:day + 'T' + hhmm + ':00'}, linked:null});
    }
  });
  timeline.sort((a, b) => a.start.key < b.start.key ? -1 : a.start.key > b.start.key ? 1 : 0);
  const first = timeline[0], last = timeline[timeline.length - 1];
  let end = last.linked && last.linked.end ? last.linked.end : calendarDefaultEnd(last.start, timeline.length < 2 ? 180 : 120);
  for (const t of timeline) {
    if (t.linked && t.linked.end && t.linked.end.key > end.key) end = t.linked.end;
  }
  return {start:calendarIcsTime(first.start), end:calendarIcsTime(end), linked, count:timeline.length};
}
// Additional entries keep every linked event's exact showtime, including middle stops.
function calendarLinkedEntries(roomId, options, schedule, stamp, planUrl) {
  if (!schedule) return [];
  if (schedule.count === 1) return [];
  const lines = [];
  schedule.linked.forEach((ev, i) => {
    if (!ev) return;
    const o = options[i];
    const location = [o.name, o.address, o.city || (o.neighborhood ? o.neighborhood + ', Boston, MA' : 'Boston, MA')].filter(Boolean).join(', ');
    const uid = String(roomId) + '-event-' + String(o.event_id) + '-' + (i + 1);
    lines.push('BEGIN:VEVENT', 'UID:scenelink-plan-' + uid.replace(/[\r\n]/g, '') + '@scenelink.app', 'DTSTAMP:' + stamp,
      'DTSTART;TZID=America/New_York:' + calendarIcsTime(ev.start),
      'DTEND;TZID=America/New_York:' + calendarIcsTime(ev.end || calendarDefaultEnd(ev.start, 180)),
      'SUMMARY:' + icsEscape(o.event_title || o.name || 'SceneLink Event'),
      'LOCATION:' + icsEscape(location),
      'DESCRIPTION:' + icsEscape('Linked event in your SceneLink plan.\nPlan link: ' + planUrl),
      'URL:' + planUrl, 'END:VEVENT');
  });
  return lines;
}
function buildPlanIcs(roomData, origin = 'https://scenelink.app') {
  const baseOrigin = String(origin || 'https://scenelink.app').replace(/\/$/, '');
  const planUrl = baseOrigin + '/plan-with-friends?room_id=' + roomData.id;
  const options = Array.isArray(roomData.options) ? roomData.options : [];
  const selected = options.find(o => o.venue_id === roomData.selected_venue_id) || options[0] || null;
  const ymd = calendarDay(roomData.event_date);
  if (!ymd) throw new H.HttpError(400, CALENDAR_DATE_REQUIRED, 'PLAN_DATE_REQUIRED');
  // Options arrive in itinerary order (ORDER BY o.position ...), so the plan
  // starts at the first timed stop, not at whichever venue happens to be selected.
  const timedStops = options.filter(o => typeof o.start_time === 'string' && /^\d{2}:\d{2}/.test(o.start_time));
  const firstTime = timedStops.length ? timedStops[0].start_time : ((selected && selected.start_time) || null);
  const linkedSchedule = calendarLinkedSchedule(options, ymd);
  let dtStartLine, dtEndLine;
  if (linkedSchedule) {
    dtStartLine = 'DTSTART;TZID=America/New_York:' + linkedSchedule.start;
    dtEndLine = 'DTEND;TZID=America/New_York:' + linkedSchedule.end;
  } else if (firstTime && /^\d{2}:\d{2}/.test(firstTime)) {
    const startClock = firstTime.slice(0, 5);
    const end = planEndAfterStops(ymd, startClock, timedStops);
    dtStartLine = 'DTSTART;TZID=America/New_York:' + formatIcsTime(ymd, startClock);
    dtEndLine = 'DTEND;TZID=America/New_York:' + formatIcsTime(end.ymd, end.hhmm);
  } else {
    const nextDay = addDaysYmd(ymd, 1);
    dtStartLine = 'DTSTART;VALUE=DATE:' + ymd.replace(/-/g, '');
    dtEndLine = 'DTEND;VALUE=DATE:' + nextDay.replace(/-/g, '');
  }
  const locationParts = selected
    ? [selected.name, selected.address, selected.city || (selected.neighborhood ? selected.neighborhood + ', Boston, MA' : 'Boston, MA')].filter(Boolean)
    : ['Boston, MA'];
  const descLines = [];
  if (roomData.description) descLines.push(roomData.description);
  if (options.length) {
    if (descLines.length) descLines.push('');
    descLines.push('Itinerary:');
    options.forEach((o, i) => {
      const parts = [(i + 1) + '.'];
      const linkedEvent = linkedSchedule && linkedSchedule.linked[i];
      if (linkedEvent) parts.push(linkedEvent.start.hhmm);
      else if (o.start_time) parts.push(o.start_time.slice(0, 5));
      parts.push(o.name);
      if (o.address) parts.push('(' + o.address + ')');
      else if (o.neighborhood) parts.push('(' + o.neighborhood + ')');
      if (o.event_title) parts.push('- Event: ' + o.event_title + (linkedEvent ? ' (' + linkedEvent.start.ymd + ' ' + linkedEvent.start.hhmm + ' America/New_York)' : ''));
      if (o.note) parts.push('[' + o.note + ']');
      const reservedNote = reservationIcsNote(o);
      if (reservedNote) parts.push(reservedNote.trim());
      descLines.push(parts.join(' '));
    });
  }
  descLines.push('', 'Plan link: ' + planUrl, 'Planned on SceneLink (not a venue reservation).');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SceneLink//Plan Builder//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    'UID:scenelink-plan-' + roomData.id + '@scenelink.app',
    'DTSTAMP:' + stamp,
    dtStartLine,
    dtEndLine,
    'SUMMARY:' + icsEscape(roomData.name || 'SceneLink Plan'),
    'LOCATION:' + icsEscape(locationParts.join(', ')),
    'DESCRIPTION:' + icsEscape(descLines.join('\n')),
    'URL:' + planUrl,
    'END:VEVENT',
    ...calendarLinkedEntries(roomData.id, options, linkedSchedule, stamp, planUrl),
    'END:VCALENDAR',
  ];
  return lines.map(icsFold).join('\r\n') + '\r\n';
}
function revision(value) { return H.integer(value,undefined,1,2147483647,'revision'); }
function requireRevision(room, value) {
  const n=revision(value);
  if(n===undefined)throw new H.HttpError(428,'Refresh the room before making this change','REVISION_REQUIRED');
  if(room.revision!==n)throw new H.HttpError(409,'This plan changed. Refresh before trying again.','STALE_ROOM');
}
function writable(room) { if(room.state!=='planning')throw new H.HttpError(409,'Reopen the plan before changing its options or votes','ROOM_CLOSED'); }
async function room(db, me, rid, {lock=false, ownerOnly=false, management=false}={}) {
  const r=await db.query(`SELECT r.*,r.owner_id=$1 AS is_owner,
    (SELECT display_name FROM users WHERE id=r.owner_id) AS owner_name,
    (SELECT username FROM users WHERE id=r.owner_id) AS owner_username,
    (SELECT avatar_url FROM users WHERE id=r.owner_id) AS owner_avatar_url
    FROM launch_rooms r WHERE r.id=$2
    AND ${ownerOnly?'r.owner_id=$1':ROOM_MEMBER} ${management?'':`AND ${ROOM_VISIBLE}`}${lock?' FOR UPDATE OF r':''}`,[me,rid]);
  if(!r.rows.length)throw new H.HttpError(404,'Plan unavailable');
  return r.rows[0];
}
async function serialize(db,rid) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scenelink:room:'+rid]);
}
async function touch(db,rid) { const r=await db.query('UPDATE launch_rooms SET revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING revision',[rid]);return r.rows[0].revision; }
async function members(db,rid) { return (await db.query('SELECT user_id FROM launch_room_members WHERE room_id=$1 AND status=\'accepted\' ORDER BY user_id',[rid])).rows.map(r=>r.user_id); }
async function lockRoomPairs(db,rid,actor) {
  const r=await db.query(`SELECT owner_id AS user_id FROM launch_rooms WHERE id=$1 UNION SELECT user_id FROM launch_room_members WHERE room_id=$1 AND status='accepted'`,[rid]);
  const ids=[...new Set(r.rows.map(x=>x.user_id).filter(x=>x!==actor))].sort((a,b)=>
    [actor,a].sort().join(':').localeCompare([actor,b].sort().join(':')));
  for(const target of ids)await H.lockPair(db,actor,target);
}
async function full(db,me,rid) {
  const head=await room(db,me,rid);
  const tracking=await reservationTrackingAvailable(db);
  const trackCols=tracking?",to_char(o.reservation_time,'HH24:MI') AS reservation_time,o.reservation_status,o.reservation_code,o.reservation_party_size,o.reservation_provider AS reservation_booked_provider,o.reservation_confirmed_by,o.reservation_confirmed_at,rc.display_name AS rc_name,rc.username AS rc_username,CASE WHEN rc.id IS NULL THEN NULL ELSE "+H.actorSQL('rc')+" END AS rc_visible":"";
  const trackJoin=tracking?" LEFT JOIN users rc ON rc.id=o.reservation_confirmed_by":'';
  const trackGroup=tracking?',o.reservation_status,o.reservation_code,o.reservation_time,o.reservation_party_size,o.reservation_provider,o.reservation_confirmed_by,o.reservation_confirmed_at,rc.id':'';
  const roster=await db.query(`SELECT m.user_id AS id,m.status,m.rsvp_status,m.rsvp_updated_at,u.username,u.display_name,u.avatar_url
    FROM launch_room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=$2
    AND (m.status='accepted' OR $1=$3) AND ${H.actorSQL('u')} ORDER BY m.created_at,m.user_id`,[me,rid,head.owner_id]);
  const options=await db.query(`SELECT o.venue_id,o.position,o.event_id,to_char(o.start_time,'HH24:MI') AS start_time,o.note,v.name,v.slug,v.neighborhood,v.address,v.city,v.type,v.price_label,
    v.website,v.phone,v.reservation_url,v.opentable_url,v.resy_url,
    v.lat::float AS lat,v.lng::float AS lng,(${availableVenueSQL('v')}) AS is_active,
    ev.title AS event_title,to_char(ev.date,'YYYY-MM-DD') AS event_date,ev.start_time AS event_start_time,ev.end_time AS event_end_time,
    er.status AS my_event_rsvp,er.audience AS my_event_rsvp_audience,er.revision AS my_event_rsvp_revision${trackCols},
    count(*) FILTER(WHERE vote.choice='yes')::int AS yes_count,
    count(*) FILTER(WHERE vote.choice='maybe')::int AS maybe_count,
    count(*) FILTER(WHERE vote.choice='no')::int AS no_count,
    max(vote.choice) FILTER(WHERE vote.user_id=$1) AS my_vote
    FROM launch_room_options o JOIN venues v ON v.id=o.venue_id
    LEFT JOIN events ev ON ev.id=o.event_id AND ev.is_active IS NOT FALSE
    LEFT JOIN event_rsvps er ON er.event_id=o.event_id AND er.user_id=$1${trackJoin}
    LEFT JOIN launch_room_votes vote ON vote.room_id=o.room_id AND vote.venue_id=o.venue_id
      AND (vote.user_id=$3 OR EXISTS(SELECT 1 FROM launch_room_members m WHERE m.room_id=o.room_id AND m.user_id=vote.user_id AND m.status='accepted'))
      AND EXISTS(SELECT 1 FROM users actor WHERE actor.id=vote.user_id AND ${H.actorSQL('actor')})
    WHERE o.room_id=$2 GROUP BY o.room_id,o.venue_id,o.position,o.event_id,o.start_time,o.note,o.created_at,v.id,v.name,v.slug,v.neighborhood,v.address,v.city,v.type,v.price_label,v.website,v.phone,v.reservation_url,v.opentable_url,v.resy_url,v.is_active,ev.id,ev.title,ev.date,ev.start_time,ev.end_time,er.status,er.audience,er.revision${trackGroup}
    ORDER BY o.position,o.created_at,lower(v.name),v.id`,[me,rid,head.owner_id]);
  const photoByVenue=new Map();
  if(options.rows.length){
    try{
      const ids=[...new Set(options.rows.map(o=>o.venue_id))];
      const photos=await db.query('SELECT v.id,to_jsonb(v) AS venue FROM venues v WHERE v.id=ANY($1::uuid[])',[ids]);
      for(const row of photos.rows){const photo=publicPhoto(row.venue||{});photoByVenue.set(row.id,photo&&photo.has_real_photo?photo.url:null);}
    }catch(_){}
  }
  const ownerRsvp = head.owner_rsvp_status || 'going';
  const myMember = roster.rows.find(m => m.id === me);
  const myRsvp = head.is_owner ? ownerRsvp : (myMember ? myMember.rsvp_status || null : null);
  const goingCount = rsvpSummary(head, roster.rows).going;
  const planDate = (() => {
    const raw = head.event_date;
    if (!raw) return null;
    if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
    const d = raw instanceof Date ? raw : new Date(raw);
    if (!Number.isFinite(d.getTime())) return null;
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  })();
  const enrichedOptions = options.rows.map(o => {
    const b = stopBooking(o, { party: goingCount || null, date: planDate, time: o.start_time || null });
    const copy = { ...o };
    delete copy.opentable_url;
    delete copy.resy_url;
    const reserved = tracking && o.reservation_status === 'reserved';
    const confirmerVisible = reserved && o.reservation_confirmed_by && o.rc_visible === true;
    delete copy.rc_name; delete copy.rc_username; delete copy.rc_visible;
    return {
      ...copy,
      reservation_tracking_available: tracking,
      reservation_status: reserved ? 'reserved' : null,
      reservation_code: reserved ? (o.reservation_code || null) : null,
      reservation_time: reserved ? (o.reservation_time || null) : null,
      reservation_party_size: reserved && o.reservation_party_size != null ? Number(o.reservation_party_size) : null,
      reservation_booked_provider: reserved ? (o.reservation_booked_provider || null) : null,
      reservation_confirmed_by: reserved ? (o.reservation_confirmed_by || null) : null,
      reservation_confirmed_by_name: confirmerVisible ? (o.rc_name || o.rc_username || null) : null,
      reservation_confirmed_by_handle: confirmerVisible ? (o.rc_username || null) : null,
      reservation_confirmed_at: reserved ? (o.reservation_confirmed_at || null) : null,
      website: b.website,
      reservation_url: b.reservation_url,
      reservation_provider: b.reservation_provider,
      reservation_phone: b.reservation_phone,
      directions_url: o.lat != null && o.lng != null ? 'https://www.openstreetmap.org/directions?to=' + o.lat + '%2C' + o.lng : (o.address ? 'https://www.openstreetmap.org/search?query=' + encodeURIComponent([o.name, o.address, o.city || 'Boston'].filter(Boolean).join(', ')) : null),
      my_event_rsvp: o.my_event_rsvp || null,
      my_event_rsvp_audience: o.my_event_rsvp_audience || null,
      my_event_rsvp_revision: o.my_event_rsvp_revision ?? null,
      photo_url: photoByVenue.get(o.venue_id) || null,
    };
  });
  return {
    ...head,
    owner_rsvp_status: ownerRsvp,
    my_rsvp: myRsvp,
    rsvp_summary: rsvpSummary(head, roster.rows),
    members: roster.rows,
    options: enrichedOptions,
    confirmed_is_reservation: false,
    event_date: planDate,
    going_count: goingCount,
    plan_status: head.state === 'cancelled' ? 'cancelled'
      : head.state === 'confirmed' && enrichedOptions.some(o => o.venue_id === head.selected_venue_id && o.reservation_status === 'reserved') ? 'booked'
      : head.state === 'confirmed' ? 'locked'
      : enrichedOptions.length ? 'voting' : 'planning',
    review_prompt: head.state === 'confirmed' && planDate && planDate < new Date().toISOString().slice(0, 10)
      ? { venue_id: head.selected_venue_id, message: 'How was the night? Leave a review if you went.' }
      : null,
  };
}
function install({router,pool,auth,write}) {
  const secured=[auth.requireAuth,H.noStore];
  router.get('/rooms',...secured,H.wrap(async(req,res)=>{
    const limit=H.integer(req.query.limit,30,1,100),offset=H.integer(req.query.offset,0,0,10000,'offset');
    const r=await pool.query(`SELECT r.id,r.owner_id,r.name,to_char(r.event_date,'YYYY-MM-DD') AS event_date,r.state,r.selected_venue_id,r.revision,r.updated_at,
      r.owner_rsvp_status,
      CASE
        WHEN r.state='cancelled' THEN 'cancelled'
        WHEN r.state='confirmed' AND EXISTS(SELECT 1 FROM launch_room_options o WHERE o.room_id=r.id AND o.venue_id=r.selected_venue_id AND to_jsonb(o)->>'reservation_status'='reserved') THEN 'booked'
        WHEN r.state='confirmed' THEN 'locked'
        WHEN EXISTS(SELECT 1 FROM launch_room_options o WHERE o.room_id=r.id) THEN 'voting'
        ELSE 'planning'
      END AS plan_status,
      CASE WHEN r.owner_id=$1 THEN r.owner_rsvp_status
        ELSE (SELECT m.rsvp_status FROM launch_room_members m WHERE m.room_id=r.id AND m.user_id=$1 AND m.status='accepted') END AS my_rsvp,
      ((CASE WHEN r.owner_rsvp_status='going' THEN 1 ELSE 0 END) +
        (SELECT count(*)::int FROM launch_room_members m WHERE m.room_id=r.id AND m.status='accepted' AND m.rsvp_status='going')) AS going_count,
      r.owner_id=$1 AS is_owner,NOT ${ROOM_VISIBLE} AS access_restricted FROM launch_rooms r WHERE r.owner_id=$1 OR (${ROOM_MEMBER} AND ${ROOM_VISIBLE})
      ORDER BY r.updated_at DESC,r.id DESC LIMIT $2 OFFSET $3`,[req.user.id,limit+1,offset]);
    res.json({rooms:r.rows.slice(0,limit),has_more:r.rows.length>limit,offset});
  }));
  router.get('/rooms/invite/:token',auth.optionalAuth,H.noStore,H.wrap(async(req,res)=>{
    const token=H.text(req.params.token,'invite',80,{required:true});
    if(!await journeyAvailable(pool))throw new H.HttpError(503,'Plan invite links are not available yet');
    const found=await pool.query(`SELECT r.id,r.name,to_char(r.event_date,'YYYY-MM-DD') AS event_date,r.state,r.selected_venue_id,r.owner_rsvp_status,u.display_name AS owner_name,u.avatar_url AS owner_avatar_url
      FROM launch_rooms r JOIN users u ON u.id=r.owner_id
      WHERE r.invite_token=$1 AND r.state<>'cancelled' AND u.is_active IS TRUE`,[token]);
    if(!found.rows.length)throw new H.HttpError(404,'Invite unavailable');
    const roomRow=found.rows[0];
    const me=req.user?.id||null;
    let membership=null,blocked=false;
    if(me){
      const rel=await H.relation(pool,me, (await pool.query('SELECT owner_id FROM launch_rooms WHERE id=$1',[roomRow.id])).rows[0].owner_id).catch(()=>null);
      blocked=!rel;
      membership=(await pool.query('SELECT status FROM launch_room_members WHERE room_id=$1 AND user_id=$2',[roomRow.id,me])).rows[0]||null;
    }
    const stop=(await pool.query(`SELECT o.venue_id,to_char(o.start_time,'HH24:MI') AS start_time,to_char(o.reservation_time,'HH24:MI') AS reservation_time,to_jsonb(v) AS venue
      FROM launch_room_options o JOIN venues v ON v.id=o.venue_id
      WHERE o.room_id=$1
      ORDER BY CASE WHEN o.venue_id=$2 THEN 0 ELSE 1 END,o.position,o.created_at
      LIMIT 1`,[roomRow.id,roomRow.selected_venue_id])).rows[0]||null;
    const venue=stop&&stop.venue||null;
    const going=(await pool.query(`SELECT (
        CASE WHEN COALESCE(r.owner_rsvp_status,'going')='going' THEN 1 ELSE 0 END
        + (SELECT count(*)::int FROM launch_room_members m WHERE m.room_id=r.id AND m.status='accepted' AND m.rsvp_status='going')
      ) AS going_count FROM launch_rooms r WHERE r.id=$1`,[roomRow.id])).rows[0];
    const photo=venue?publicPhoto(venue):null;
    const goingCount=going?Number(going.going_count):NaN;
    res.json({
      invite:{
        room_id:roomRow.id,name:roomRow.name,event_date:roomRow.event_date,state:roomRow.state,
        owner_name:roomRow.owner_name,owner_avatar_url:safePublicHttps(roomRow.owner_avatar_url),
        venue_name:venue&&venue.name||null,venue_neighborhood:venue&&venue.neighborhood||null,
        venue_type:venue&&venue.type||null,venue_slug:venue&&venue.slug||null,
        venue_photo_url:photo&&photo.has_real_photo?photo.url:null,
        start_time:stop&&(stop.reservation_time||stop.start_time)||null,
        going_count:Number.isFinite(goingCount)?goingCount:null,
        membership:membership&&membership.status||null,can_request:!!me&&!blocked&&(!membership||membership.status==='left'||membership.status==='declined'),signed_in:!!me
      },
      joins_automatically:false
    });
  }));
  router.post('/rooms/invite/:token/request',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,token=H.text(req.params.token,'invite',80,{required:true});
    if(!await journeyAvailable(pool))throw new H.HttpError(503,'Plan invite links are not available yet');
    const result=await H.transaction(pool,async db=>{
      const found=await db.query(`SELECT id,owner_id,name,state FROM launch_rooms WHERE invite_token=$1 FOR UPDATE`,[token]);
      if(!found.rows.length||found.rows[0].state==='cancelled')throw new H.HttpError(404,'Invite unavailable');
      const head=found.rows[0];
      if(head.owner_id===me)throw new H.HttpError(400,'You already own this plan');
      await H.relation(db,me,head.owner_id,{lock:true});
      const existing=(await db.query('SELECT status FROM launch_room_members WHERE room_id=$1 AND user_id=$2',[head.id,me])).rows[0];
      if(existing&&['accepted','pending'].includes(existing.status))return {ok:true,status:existing.status,replayed:true};
      await db.query(`INSERT INTO launch_room_join_requests(room_id,user_id,status) VALUES($1,$2,'pending')
        ON CONFLICT(room_id,user_id) DO UPDATE SET status='pending',created_at=clock_timestamp(),responded_at=NULL`,[head.id,me]);
      await H.notify(db,head.owner_id,me,'room_join_request','room',head.id,{message:'Someone asked to join your plan from a share link.'});
      return {ok:true,status:'pending',replayed:false};
    });
    res.status(result.replayed?200:201).json(result);
  }));
  router.get('/rooms/invitations',...secured,H.wrap(async(req,res)=>{
    const r=await pool.query(`SELECT r.id,r.name,r.event_date,r.owner_id,u.username AS owner_username,u.display_name AS owner_name,m.created_at+INTERVAL '7 days' AS expires_at
      FROM launch_room_members m JOIN launch_rooms r ON r.id=m.room_id JOIN users u ON u.id=r.owner_id
      WHERE m.user_id=$1 AND m.status='pending' AND m.created_at>NOW()-INTERVAL '7 days' AND r.state<>'cancelled' AND ${H.actorSQL('u')}
      ORDER BY m.created_at DESC,r.id DESC LIMIT 100`,[req.user.id]);
    res.json({invitations:r.rows});
  }));
  router.post('/rooms',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,b=req.body||{},rid=H.newId(b.client_id),name=H.text(b.name,'plan name',100,{required:true}),description=H.text(b.description,'description',1000),eventDate=date(b.event_date);
    // "Plan a night at [venue]" hand-off: the venue the person started from becomes Stop 1.
    const firstVenue=b.venue_id==null||b.venue_id===''?null:H.id(b.venue_id,'venue');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      if(firstVenue){const venue=await db.query(`SELECT id FROM venues WHERE id=$1 AND ${AVAILABLE_VENUE}`,[firstVenue]);if(!venue.rows.length)throw new H.HttpError(404,'Venue unavailable');}
      const ins=await db.query(`INSERT INTO launch_rooms(id,owner_id,name,description,event_date) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING RETURNING id`,[rid,me,name,description,eventDate]);
      const r=await db.query(`SELECT *,to_char(event_date,'YYYY-MM-DD') AS original_date FROM launch_rooms WHERE id=$1`,[rid]);const x=r.rows[0];
      if(!x||x.owner_id!==me||x.name!==name||x.description!==description||x.original_date!==eventDate)throw new H.HttpError(409,'Conflicting plan submission');
      if(firstVenue){
        // Idempotent: a retried submission (same client_id) never duplicates the stop.
        const exists=await db.query('SELECT venue_id FROM launch_room_options WHERE room_id=$1 AND venue_id=$2',[rid,firstVenue]);
        if(!exists.rows.length){
          const count=await db.query('SELECT count(*)::int AS n,COALESCE(max(position),0)::int AS top FROM launch_room_options WHERE room_id=$1',[rid]);
          if(count.rows[0].n<MAX_OPTIONS)await db.query('INSERT INTO launch_room_options(room_id,venue_id,proposed_by,position,event_id,start_time,note) VALUES($1,$2,$3,$4,NULL,NULL,$5)',[rid,firstVenue,me,count.rows[0].top+1,'']);
        }
      }
      return {room:await full(db,me,rid),replayed:!ins.rows.length};
    });res.status(result.replayed?200:201).json(result);
  }));
  router.put('/rooms/:roomId/details',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),b=req.body||{};
    const name=H.text(b.name,'plan name',100,{required:true}),description=H.text(b.description,'description',1000),eventDate=date(b.event_date);
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true});writable(head);requireRevision(head,b.revision);
      await db.query('UPDATE launch_rooms SET name=$2,description=$3,event_date=$4 WHERE id=$1',[rid,name,description,eventDate]);
      return {ok:true,revision:await touch(db,rid)};
    });res.json(result);
  }));
  router.put('/rooms/:roomId/rsvp',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    const dbStatus=normalizeRsvpStatus(req.body?.status);
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);
      const head=await room(db,me,rid,{lock:true});
      if(head.state==='cancelled')throw new H.HttpError(409,'This plan has been cancelled');
      let changed=false;
      if(head.is_owner){
        if((head.owner_rsvp_status||'going')!==dbStatus){
          await db.query('UPDATE launch_rooms SET owner_rsvp_status=$2,owner_rsvp_updated_at=clock_timestamp() WHERE id=$1',[rid,dbStatus]);
          changed=true;
        }
      } else {
        const cur=(await db.query("SELECT rsvp_status FROM launch_room_members WHERE room_id=$1 AND user_id=$2 AND status='accepted' FOR UPDATE",[rid,me])).rows[0];
        if(!cur)throw new H.HttpError(404,'Plan unavailable');
        if(cur.rsvp_status!==dbStatus){
          await db.query("UPDATE launch_room_members SET rsvp_status=$3,rsvp_updated_at=clock_timestamp() WHERE room_id=$1 AND user_id=$2 AND status='accepted'",[rid,me,dbStatus]);
          changed=true;
        }
      }
      const rev=changed?await touch(db,rid):head.revision;
      if(changed){
        const actorRow=(await db.query('SELECT display_name,username FROM users WHERE id=$1',[me])).rows[0];
        const actorName=actorRow?.display_name||actorRow?.username||'Someone';
        const verb=dbStatus==='going'?'is going to':dbStatus==='maybe'?'marked Maybe for':"can't make it to";
        const msg=`${actorName} ${verb} "${head.name}".`;
        const recipients=new Set();
        if(!head.is_owner)recipients.add(head.owner_id);
        for(const uid of await members(db,rid))if(uid!==me)recipients.add(uid);
        for(const uid of recipients)await H.notify(db,uid,me,'room_rsvp','room',rid,{status:dbStatus,message:msg});
      }
      const fresh=await full(db,me,rid);
      return {
        ok:true,
        status:dbStatus,
        my_rsvp:fresh.my_rsvp,
        owner_rsvp_status:fresh.owner_rsvp_status,
        rsvp_summary:fresh.rsvp_summary,
        members:fresh.members,
        revision:rev,
        replayed:!changed,
      };
    });
    res.json(result);
  }));
  router.get('/rooms/:roomId/calendar.ics',...secured,H.wrap(async(req,res)=>{
    const rid=H.id(req.params.roomId,'plan');
    const data=await full(pool,req.user.id,rid);
    const origin=(req.headers['x-forwarded-proto']||'https')+'://'+(req.headers['x-forwarded-host']||req.headers.host||'scenelink.app');
    const slug=String(data.name||'scenelink-plan').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,50)||'scenelink-plan';
    const ics=buildPlanIcs(data,origin.startsWith('http')?origin:'https://scenelink.app');
    res.set('Content-Type','text/calendar; charset=utf-8');
    res.set('Content-Disposition','attachment; filename="'+slug+'.ics"');
    res.send(ics);
  }));
  router.get('/rooms/:roomId',...secured,H.wrap(async(req,res)=>res.json({room:await full(pool,req.user.id,H.id(req.params.roomId,'plan'))})));
  router.get('/rooms/:roomId/manage-members',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    const head=await room(pool,me,rid,{ownerOnly:true,management:true});
    const r=await pool.query(`SELECT m.user_id AS id,m.status,NOT ${H.actorSQL('u')} AS restricted,
      CASE WHEN ${H.actorSQL('u')} THEN u.display_name ELSE 'Unavailable member' END AS display_name
      FROM launch_room_members m JOIN users u ON u.id=m.user_id
      WHERE m.room_id=$2 AND m.status IN ('pending','accepted') ORDER BY m.created_at,m.user_id`,[me,rid]);
    res.json({members:r.rows,revision:head.revision});
  }));
  router.post('/rooms/:roomId/invitations',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),target=H.id(req.body?.user_id,'friend');
    if(target===me)throw new H.HttpError(400,'You already own this plan');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await H.lockPair(db,me,target);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true});writable(head);
      const rel=await H.relation(db,me,target);if(!rel.is_friend)throw new H.HttpError(403,'Invite an accepted friend');
      const old=(await db.query("SELECT status,(created_at>NOW()-INTERVAL '7 days') AS unexpired FROM launch_room_members WHERE room_id=$1 AND user_id=$2",[rid,target])).rows[0];
      if(old&&(old.status==='accepted'||old.status==='pending'&&old.unexpired))return {ok:true,already_invited:true,revision:head.revision};
      const count=await db.query(`SELECT count(*)::int AS n FROM launch_room_members WHERE room_id=$1 AND (status='accepted' OR status='pending' AND created_at>NOW()-INTERVAL '7 days')`,[rid]);
      if(count.rows[0].n>=MAX_MEMBERS-1)throw new H.HttpError(409,'This plan has reached its 20-person limit');
      await db.query(`INSERT INTO launch_room_members(room_id,user_id,status,invited_by,rsvp_status,rsvp_updated_at) VALUES($1,$2,'pending',$3,NULL,NULL)
        ON CONFLICT(room_id,user_id) DO UPDATE SET status='pending',invited_by=EXCLUDED.invited_by,created_at=clock_timestamp(),responded_at=NULL,rsvp_status=NULL,rsvp_updated_at=NULL`,[rid,target,me]);
      // Reissue must not resurrect an older notification merely because the same
      // membership row is pending again. Replace only this room/recipient notice.
      await db.query("DELETE FROM notifications WHERE user_id=$1 AND actor_id=$2 AND type='room_invitation' AND ref_type='room' AND ref_id=$3",[target,me,rid]);
      const rev=await touch(db,rid);await H.notify(db,target,me,'room_invitation','room',rid,{message:'You have a private plan invitation.'});
      await emailVerified(db,target,'SceneLink plan invitation','You have a private plan invitation: '+head.name+'\nhttps://scenelink.app/plan-with-friends?room_id='+rid+'\nOpening the link does not join the plan.');
      return {ok:true,revision:rev};
    });res.json(result);
  }));
  router.post('/rooms/:roomId/share',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),target=H.id(req.body?.user_id,'friend');
    if(target===me)throw new H.HttpError(400,'You already have this plan');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const rel=await H.relation(db,me,target,{lock:true});
      if(!rel.is_friend)throw new H.HttpError(403,'Share a plan with an accepted friend');
      const head=await room(db,me,rid,{lock:true});
      if(head.state==='cancelled')throw new H.HttpError(404,'Plan unavailable');
      const membership=(await db.query('SELECT status FROM launch_room_members WHERE room_id=$1 AND user_id=$2',[rid,target])).rows[0];
      const open=membership&&(membership.status==='accepted'||membership.status==='pending');
      if(!head.is_owner&&!open)throw new H.HttpError(403,'Only the owner can invite someone new. The link does not grant access.');
      let invited=false;
      if(head.is_owner&&!open){
        const count=await db.query(`SELECT count(*)::int AS n FROM launch_room_members WHERE room_id=$1 AND (status='accepted' OR status='pending' AND created_at>NOW()-INTERVAL '7 days')`,[rid]);
        if(count.rows[0].n>=MAX_MEMBERS-1)throw new H.HttpError(409,'This plan has reached its 20-person limit');
        await db.query(`INSERT INTO launch_room_members(room_id,user_id,status,invited_by,rsvp_status,rsvp_updated_at) VALUES($1,$2,'pending',$3,NULL,NULL)
          ON CONFLICT(room_id,user_id) DO UPDATE SET status='pending',invited_by=EXCLUDED.invited_by,created_at=clock_timestamp(),responded_at=NULL,rsvp_status=NULL,rsvp_updated_at=NULL`,[rid,target,me]);
        await db.query("DELETE FROM notifications WHERE user_id=$1 AND actor_id=$2 AND type='room_invitation' AND ref_type='room' AND ref_id=$3",[target,me,rid]);
        await touch(db,rid);
        await H.notify(db,target,me,'room_invitation','room',rid,{message:'You have a private plan invitation.'});
        invited=true;
      }
      const link='/plan-with-friends?room_id='+rid;
      const sent=await Messages.deliverDirect(db,me,target,(invited?'You are invited to a private plan: ':'A plan shared with you: ')+head.name+'\n'+link+'\nOpening the link does not join the plan.');
      return{ok:true,invited,link,conversation_id:sent.conversation_id,message_id:sent.message.id};
    });
    res.status(result.invited?201:200).json(result);
  }));
  router.put('/rooms/:roomId/invitation',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),answer=req.body?.response;
    if(!['accepted','declined'].includes(answer))throw new H.HttpError(400,'Accept or decline the invitation');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);
      const r=await db.query('SELECT * FROM launch_rooms WHERE id=$1 FOR UPDATE',[rid]);const head=r.rows[0];
      if(!head||head.state==='cancelled')throw new H.HttpError(404,'Invitation unavailable');
      const rel=await H.relation(db,me,head.owner_id);if(!rel.is_friend)throw new H.HttpError(404,'Invitation unavailable');
      if(answer==='accepted')for(const member of await members(db,rid))if(member!==me)await H.relation(db,me,member);
      const old=(await db.query("SELECT status,(created_at>NOW()-INTERVAL '7 days') AS unexpired FROM launch_room_members WHERE room_id=$1 AND user_id=$2",[rid,me])).rows[0];
      if(!old||old.status==='pending'&&!old.unexpired&&answer==='accepted')throw new H.HttpError(404,'Invitation unavailable or expired');
      if(old.status===answer)return {ok:true,replayed:true};
      if(old.status!=='pending')throw new H.HttpError(409,'This invitation has already been answered');
      await db.query('UPDATE launch_room_members SET status=$3,responded_at=clock_timestamp() WHERE room_id=$1 AND user_id=$2',[rid,me,answer]);
      await db.query("UPDATE notifications SET read_at=COALESCE(read_at,NOW()) WHERE user_id=$1 AND type='room_invitation' AND ref_type='room' AND ref_id=$2",[me,rid]);
      await touch(db,rid);await H.notify(db,head.owner_id,me,'room_'+answer,'room',rid);
      return {ok:true};
    });res.json(result);
  }));
  router.put('/rooms/:roomId/options/:venueId',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),vid=H.id(req.params.venueId,'venue'),b=req.body||{};
    const eventId=b.event_id==null||b.event_id===''?null:H.id(b.event_id,'event'),startTime=clock(b.start_time),note=H.text(b.note,'note',280);
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);const head=await room(db,me,rid,{lock:true});writable(head);
      const venue=await db.query(`SELECT id FROM venues WHERE id=$1 AND ${AVAILABLE_VENUE}`,[vid]);if(!venue.rows.length)throw new H.HttpError(404,'Venue unavailable');
      if(eventId){const {PUBLIC_EVENT}=require('./events');const ev=await db.query(`SELECT e.id FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE e.id=$1 AND e.venue_id=$2 AND ${PUBLIC_EVENT()} AND e.date>=${EVENT_TODAY_SQL}`,[eventId,vid]);if(!ev.rows.length)throw new H.HttpError(404,'Event unavailable at this venue');}
      const exists=await db.query('SELECT venue_id,event_id FROM launch_room_options WHERE room_id=$1 AND venue_id=$2',[rid,vid]);
      if(exists.rows.length){
        // Adding an event to a venue that is already a stop attaches the event; it never duplicates the stop.
        if(eventId&&!exists.rows[0].event_id){await db.query('UPDATE launch_room_options SET event_id=$3 WHERE room_id=$1 AND venue_id=$2',[rid,vid,eventId]);return {ok:true,attached_event:true,revision:await touch(db,rid)};}
        return {ok:true,replayed:true,revision:head.revision};
      }
      const count=await db.query('SELECT count(*)::int AS n,COALESCE(max(position),0)::int AS top FROM launch_room_options WHERE room_id=$1',[rid]);if(count.rows[0].n>=MAX_OPTIONS)throw new H.HttpError(409,'Choose from up to 30 venues per plan');
      await db.query('INSERT INTO launch_room_options(room_id,venue_id,proposed_by,position,event_id,start_time,note) VALUES($1,$2,$3,$4,$5,$6,$7)',[rid,vid,me,count.rows[0].top+1,eventId,startTime,note]);return {ok:true,revision:await touch(db,rid)};
    });res.json(result);
  }));
  // Self-reported "Mark reserved" tracking on a stop. Any accepted member (or the
  // owner) can record or clear what the group booked outside SceneLink. This does
  // not contact OpenTable/Resy/Tock or any venue.
  router.put('/rooms/:roomId/options/:venueId/reservation',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),vid=H.id(req.params.venueId,'venue'),b=req.body||{};
    const input=parseStopReservation(b);
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);
      const head=await room(db,me,rid,{lock:true});
      if(head.state==='cancelled')throw new H.HttpError(409,'This plan has been cancelled');
      requireRevision(head,b.revision);
      if(!await reservationTrackingAvailable(db))throw new H.HttpError(503,'Reservation tracking is not available yet','RESERVATION_TRACKING_UNAVAILABLE');
      const stop=(await db.query('SELECT venue_id FROM launch_room_options WHERE room_id=$1 AND venue_id=$2 FOR UPDATE',[rid,vid])).rows[0];
      if(!stop)throw new H.HttpError(404,'Stop unavailable');
      if(input.reserved){
        await db.query(`UPDATE launch_room_options SET reservation_status='reserved',reservation_code=$3,reservation_time=$4,reservation_party_size=$5,reservation_provider=$6,reservation_confirmed_by=$7,reservation_confirmed_at=clock_timestamp() WHERE room_id=$1 AND venue_id=$2`,[rid,vid,input.code,input.time,input.party,input.provider,me]);
      } else {
        await db.query('UPDATE launch_room_options SET reservation_status=NULL,reservation_code=NULL,reservation_time=NULL,reservation_party_size=NULL,reservation_provider=NULL,reservation_confirmed_by=NULL,reservation_confirmed_at=NULL WHERE room_id=$1 AND venue_id=$2',[rid,vid]);
      }
      const rev=await touch(db,rid);
      if(input.reserved){
        const actorRow=(await db.query('SELECT display_name,username FROM users WHERE id=$1',[me])).rows[0];
        const actorName=actorRow?.display_name||actorRow?.username||'Someone';
        const msg=actorName+' marked a stop as booked. SceneLink did not make this reservation.';
        const recipients=new Set([head.owner_id,...await members(db,rid)]);
        recipients.delete(me);
        for(const uid of recipients){
          await H.notify(db,uid,me,'room_booked','room',rid,{message:actorName+' marked the plan booked.'});
          await emailVerified(db,uid,'SceneLink plan update',msg+'\nhttps://scenelink.app/plan-with-friends?room_id='+rid);
        }
      }
      const fresh=await full(db,me,rid);
      return {ok:true,revision:rev,reserved:input.reserved,stop:fresh.options.find(o=>o.venue_id===vid)||null};
    });res.json(result);
  }));
  // Owner-only stop details: time of day and a short note. Empty values clear them.
  router.put('/rooms/:roomId/options/:venueId/stop',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),vid=H.id(req.params.venueId,'venue'),b=req.body||{};
    const startTime=clock(b.start_time),note=H.text(b.note,'note',280);
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true});writable(head);requireRevision(head,b.revision);
      const r=await db.query('UPDATE launch_room_options SET start_time=$3,note=$4 WHERE room_id=$1 AND venue_id=$2 RETURNING venue_id',[rid,vid,startTime,note]);
      if(!r.rows.length)throw new H.HttpError(404,'Stop unavailable');return {ok:true,revision:await touch(db,rid)};
    });res.json(result);
  }));
  // Owner-only reorder. The client sends the complete new order; it must list exactly the current stops.
  router.put('/rooms/:roomId/order',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),b=req.body||{};
    if(!Array.isArray(b.venue_ids)||b.venue_ids.length>MAX_OPTIONS)throw new H.HttpError(400,'Send the full stop order');
    const ids=b.venue_ids.map(x=>H.id(x,'venue'));if(new Set(ids).size!==ids.length)throw new H.HttpError(400,'Each stop can appear only once');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true});writable(head);requireRevision(head,b.revision);
      const cur=(await db.query('SELECT venue_id FROM launch_room_options WHERE room_id=$1',[rid])).rows.map(x=>x.venue_id).sort();
      if(cur.length!==ids.length||[...ids].sort().some((x,i)=>x!==cur[i]))throw new H.HttpError(409,'The stops changed. Refresh before reordering.','STALE_ROOM');
      for(let i=0;i<ids.length;i++)await db.query('UPDATE launch_room_options SET position=$3 WHERE room_id=$1 AND venue_id=$2',[rid,ids[i],i+1]);
      return {ok:true,revision:await touch(db,rid)};
    });res.json(result);
  }));
  router.delete('/rooms/:roomId/options/:venueId',...secured,write,H.wrap(async(req,res)=>{
    const rid=H.id(req.params.roomId,'plan'),vid=H.id(req.params.venueId,'venue');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,req.user.id,rid,{lock:true,ownerOnly:true});writable(head);requireRevision(head,req.body?.revision);
      const r=await db.query('DELETE FROM launch_room_options WHERE room_id=$1 AND venue_id=$2 RETURNING venue_id',[rid,vid]);if(!r.rows.length)throw new H.HttpError(404,'Option unavailable');return {ok:true,revision:await touch(db,rid)};
    });res.json(result);
  }));
  router.put('/rooms/:roomId/options/:venueId/vote',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),vid=H.id(req.params.venueId,'venue'),choice=req.body?.choice;
    if(!['yes','maybe','no',null].includes(choice)||choice===undefined)throw new H.HttpError(400,'Choose yes, maybe, no, or clear your vote');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);const head=await room(db,me,rid,{lock:true});writable(head);
      const option=await db.query(`SELECT v.id FROM launch_room_options o JOIN venues v ON v.id=o.venue_id WHERE o.room_id=$1 AND o.venue_id=$2 AND ${AVAILABLE_VENUE}`,[rid,vid]);if(!option.rows.length)throw new H.HttpError(404,'Option unavailable');
      if(choice===null)await db.query('DELETE FROM launch_room_votes WHERE room_id=$1 AND venue_id=$2 AND user_id=$3',[rid,vid,me]);
      else await db.query(`INSERT INTO launch_room_votes(room_id,venue_id,user_id,choice) VALUES($1,$2,$3,$4)
        ON CONFLICT(room_id,venue_id,user_id) DO UPDATE SET choice=EXCLUDED.choice,updated_at=clock_timestamp()`,[rid,vid,me,choice]);
      return {ok:true,choice,revision:await touch(db,rid)};
    });res.json(result);
  }));
  router.put('/rooms/:roomId/decision',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),vid=H.id(req.body?.venue_id,'venue');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);const head=await room(db,me,rid,{lock:true,ownerOnly:true});writable(head);requireRevision(head,req.body?.revision);
      const v=await db.query(`SELECT v.id FROM launch_room_options o JOIN venues v ON v.id=o.venue_id WHERE o.room_id=$1 AND o.venue_id=$2 AND ${AVAILABLE_VENUE}`,[rid,vid]);if(!v.rows.length)throw new H.HttpError(404,'Choose an active shortlisted venue');
      await db.query("UPDATE launch_rooms SET state='confirmed',selected_venue_id=$2 WHERE id=$1",[rid,vid]);const rev=await touch(db,rid);
      for(const user of await members(db,rid)){
        await H.notify(db,user,me,'room_vote_closed','room',rid,{message:'Voting is closed. The plan is locked.'});
        await H.notify(db,user,me,'room_confirmed','room',rid,{message:'Your group locked the plan.'});
        await emailVerified(db,user,'SceneLink plan locked','Your group locked the plan.\nhttps://scenelink.app/plan-with-friends?room_id='+rid);
      }
      return {ok:true,revision:rev,confirmed_is_reservation:false};
    });res.json(result);
  }));
  router.put('/rooms/:roomId/state',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),state=req.body?.state;if(!['planning','cancelled'].includes(state))throw new H.HttpError(400,'Reopen or cancel the plan');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true,management:true});requireRevision(head,req.body?.revision);
      if(head.state===state)return {ok:true,revision:head.revision};
      await db.query('UPDATE launch_rooms SET state=$2,selected_venue_id=NULL WHERE id=$1',[rid,state]);return {ok:true,revision:await touch(db,rid)};
    });res.json(result);
  }));
  // Removal/leave work even if a newly blocked member makes ordinary room reads inaccessible.
  router.delete('/rooms/:roomId/members/:userId',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),target=H.id(req.params.userId,'member');
    await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const r=await db.query('SELECT * FROM launch_rooms WHERE id=$1 FOR UPDATE',[rid]),head=r.rows[0];
      if(!head||(head.owner_id!==me&&target!==me))throw new H.HttpError(404,'Plan unavailable');
      if(target===head.owner_id)throw new H.HttpError(400,'The owner must cancel or delete the plan instead');
      const changed=await db.query("UPDATE launch_room_members SET status=$3,responded_at=clock_timestamp(),rsvp_status=NULL,rsvp_updated_at=NULL WHERE room_id=$1 AND user_id=$2 AND status IN ('pending','accepted') RETURNING user_id",[rid,target,me===target?'left':'removed']);
      if(!changed.rows.length)throw new H.HttpError(404,'Membership unavailable');
      await db.query('DELETE FROM launch_room_votes WHERE room_id=$1 AND user_id=$2',[rid,target]);await touch(db,rid);
    });res.json({ok:true});
  }));
  router.post('/rooms/:roomId/invite-link',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    if(!await journeyAvailable(pool))throw new H.HttpError(503,'Plan invite links are not available yet');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true});
      if(head.state==='cancelled')throw new H.HttpError(409,'This plan has been cancelled');
      const token=head.invite_token||crypto.randomBytes(24).toString('base64url');
      if(!head.invite_token)await db.query('UPDATE launch_rooms SET invite_token=$2,invite_token_created_at=clock_timestamp() WHERE id=$1',[rid,token]);
      return {ok:true,token,link:'/plan-with-friends?invite='+token,joins_automatically:false};
    });
    res.json(result);
  }));
  router.get('/rooms/:roomId/join-requests',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    await room(pool,me,rid,{ownerOnly:true,management:true});
    if(!await journeyAvailable(pool))return res.json({requests:[]});
    const r=await pool.query(`SELECT q.user_id AS id,q.status,q.created_at,u.username,u.display_name,u.avatar_url
      FROM launch_room_join_requests q JOIN users u ON u.id=q.user_id
      WHERE q.room_id=$1 AND q.status='pending' AND ${H.actorSQL('u')}
      ORDER BY q.created_at,q.user_id`,[rid]);
    res.json({requests:r.rows});
  }));
  router.put('/rooms/:roomId/join-requests/:userId',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),target=H.id(req.params.userId,'user'),answer=req.body?.response;
    if(!['accepted','declined'].includes(answer))throw new H.HttpError(400,'Accept or decline the join request');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);
      const head=await room(db,me,rid,{lock:true,ownerOnly:true});
      if(head.state==='cancelled')throw new H.HttpError(409,'This plan has been cancelled');
      await H.relation(db,me,target,{lock:true});
      const reqRow=(await db.query("SELECT status FROM launch_room_join_requests WHERE room_id=$1 AND user_id=$2 FOR UPDATE",[rid,target])).rows[0];
      if(!reqRow||reqRow.status!=='pending')throw new H.HttpError(404,'Join request unavailable');
      await db.query('UPDATE launch_room_join_requests SET status=$3,responded_at=clock_timestamp() WHERE room_id=$1 AND user_id=$2',[rid,target,answer]);
      if(answer==='accepted'){
        const count=await db.query(`SELECT count(*)::int AS n FROM launch_room_members WHERE room_id=$1 AND (status='accepted' OR status='pending' AND created_at>NOW()-INTERVAL '7 days')`,[rid]);
        if(count.rows[0].n>=MAX_MEMBERS-1)throw new H.HttpError(409,'This plan has reached its 20-person limit');
        await db.query(`INSERT INTO launch_room_members(room_id,user_id,status,invited_by,rsvp_status,rsvp_updated_at) VALUES($1,$2,'pending',$3,NULL,NULL)
          ON CONFLICT(room_id,user_id) DO UPDATE SET status='pending',invited_by=EXCLUDED.invited_by,created_at=clock_timestamp(),responded_at=NULL,rsvp_status=NULL,rsvp_updated_at=NULL`,[rid,target,me]);
        await H.notify(db,target,me,'room_invitation','room',rid,{message:'You have a private plan invitation.'});
      }
      await touch(db,rid);
      return {ok:true,status:answer};
    });
    res.json(result);
  }));
  router.get('/rooms/:roomId/comments',...secured,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    await room(pool,me,rid);
    if(!await journeyAvailable(pool))return res.json({comments:[],typing:[],seen:[]});
    const comments=await pool.query(`SELECT c.id,c.user_id,c.body,c.created_at,u.username,u.display_name,u.avatar_url
      FROM launch_room_comments c JOIN users u ON u.id=c.user_id
      WHERE c.room_id=$1 AND c.deleted_at IS NULL AND ${H.actorSQL('u')}
      ORDER BY c.created_at DESC,c.id DESC LIMIT 80`,[rid]);
    const typing=await pool.query(`SELECT t.user_id AS id,u.display_name,u.username
      FROM launch_room_typing t JOIN users u ON u.id=t.user_id
      WHERE t.room_id=$1 AND t.user_id<>$2 AND t.updated_at>NOW()-INTERVAL '8 seconds' AND ${H.actorSQL('u')}`,[rid,me]);
    const seen=await pool.query(`SELECT r.user_id AS id,r.last_read_at,u.display_name,u.username
      FROM launch_room_comment_reads r JOIN users u ON u.id=r.user_id
      WHERE r.room_id=$1 AND ${H.actorSQL('u')}`,[rid]);
    res.json({comments:comments.rows.reverse(),typing:typing.rows,seen:seen.rows});
  }));
  router.post('/rooms/:roomId/comments',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan'),body=H.text(req.body?.body,'comment',1000,{required:true});
    if(!await journeyAvailable(pool))throw new H.HttpError(503,'Plan discussion is not available yet');
    const result=await H.transaction(pool,async db=>{
      await serialize(db,rid);
      await lockRoomPairs(db,rid,me);
      const head=await room(db,me,rid,{lock:true});
      if(head.state==='cancelled')throw new H.HttpError(409,'This plan has been cancelled');
      const inserted=await db.query(`INSERT INTO launch_room_comments(room_id,user_id,body) VALUES($1,$2,$3)
        RETURNING id,user_id,body,created_at`,[rid,me,body]);
      await db.query(`INSERT INTO launch_room_comment_reads(room_id,user_id,last_read_at) VALUES($1,$2,clock_timestamp())
        ON CONFLICT(room_id,user_id) DO UPDATE SET last_read_at=clock_timestamp()`,[rid,me]);
      await db.query('DELETE FROM launch_room_typing WHERE room_id=$1 AND user_id=$2',[rid,me]);
      const recipients=new Set([head.owner_id,...await members(db,rid)]);
      recipients.delete(me);
      for(const uid of recipients)await H.notify(db,uid,me,'room_comment','room',rid,{message:'New comment on your plan.'});
      return {comment:inserted.rows[0]};
    });
    res.status(201).json(result);
  }));
  router.post('/rooms/:roomId/typing',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    await room(pool,me,rid);
    if(!await journeyAvailable(pool))return res.json({ok:true});
    await pool.query(`INSERT INTO launch_room_typing(room_id,user_id,updated_at) VALUES($1,$2,clock_timestamp())
      ON CONFLICT(room_id,user_id) DO UPDATE SET updated_at=clock_timestamp()`,[rid,me]);
    res.json({ok:true});
  }));
  router.post('/rooms/:roomId/comments/seen',...secured,write,H.wrap(async(req,res)=>{
    const me=req.user.id,rid=H.id(req.params.roomId,'plan');
    await room(pool,me,rid);
    if(!await journeyAvailable(pool))return res.json({ok:true});
    await pool.query(`INSERT INTO launch_room_comment_reads(room_id,user_id,last_read_at) VALUES($1,$2,clock_timestamp())
      ON CONFLICT(room_id,user_id) DO UPDATE SET last_read_at=clock_timestamp()`,[rid,me]);
    res.json({ok:true});
  }));
  router.delete('/rooms/:roomId',...secured,write,H.wrap(async(req,res)=>{
    const rid=H.id(req.params.roomId,'plan');await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,req.user.id,rid,{lock:true,ownerOnly:true,management:true});requireRevision(head,req.body?.revision);
      await db.query('DELETE FROM launch_rooms WHERE id=$1',[rid]);
    });res.json({ok:true});
  }));
}
module.exports={install,room,full,date,revision,requireRevision,writable,normalizeRsvpStatus,rsvpSummary,stopBooking,buildPlanIcs,parseStopReservation,reservationIcsNote,ROOM_MEMBER,ROOM_VISIBLE,MAX_MEMBERS,MAX_OPTIONS};
