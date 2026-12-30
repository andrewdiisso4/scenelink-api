'use strict';
/** Private decision rooms: invitations -> real venues -> votes -> owner's decision -> attendance RSVP & .ics export.
 * All mutations serialize with a room advisory lock, then canonical pair locks,
 * then a room row lock. These locks are transaction-scoped.
 * No public link grants membership; old itinerary/plan records are left untouched.
 */
const H = require('./shared');
const Messages = require('./messages');
const {availableVenueSQL,bookingLink,safePublicHttps}=require('../services/venue-helpers');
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
function stopBooking(row) {
  if (!row || !row.is_active) return { reservation_url: null, reservation_provider: null, website: null };
  const website = safePublicHttps(row.website);
  const b = bookingLink(row);
  if (b.url) return { reservation_url: b.url, reservation_provider: b.provider, website };
  if (website) return { reservation_url: website, reservation_provider: 'Website', website };
  return { reservation_url: null, reservation_provider: null, website: null };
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
  const bits = ['Reserved (self-reported)'];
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
function calendarTimeError(message) { return new H.HttpError(400,message,'PLAN_TIME_AMBIGUOUS'); }
const calendarBostonFormatter = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function calendarMakeTime(d, h, m, s, absolute = false, epoch = null) {
  if (!d || ![h,m,s].every(Number.isInteger) || h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return null;
  const pad = n => String(n).padStart(2,'0');
  const hhmm = pad(h) + ':' + pad(m), ss = pad(s);
  return {ymd:d, hhmm, ss, absolute, epoch, key:d + 'T' + hhmm + ':' + ss};
}
function calendarBostonTime(epoch) {
  const p = {};
  for (const part of calendarBostonFormatter.formatToParts(new Date(epoch))) p[part.type] = part.value;
  return calendarMakeTime(p.year + '-' + p.month + '-' + p.day, +p.hour % 24, +p.minute, +p.second, true, epoch);
}
// Resolve a local wall clock against offsets on the nearby days (which bracket
// a DST transition). Round-trip validation detects both repeated and skipped hours.
function calendarLocalCandidates(t) {
  const nominal = Date.parse(t.key + 'Z');
  if (!Number.isFinite(nominal)) return [];
  const candidates = new Set();
  for (const day of [-1,0,1]) {
    const sample = nominal + day*86400000;
    const offset = Date.parse(calendarBostonTime(sample).key + 'Z') - sample;
    const candidate = nominal - offset;
    if (calendarBostonTime(candidate).key === t.key) candidates.add(candidate);
  }
  return [...candidates].sort((a,b)=>a-b);
}
function calendarEpoch(t) {
  if (Number.isFinite(t.epoch)) return t.epoch;
  const candidates = calendarLocalCandidates(t);
  if (candidates.length !== 1) {
    const issue = candidates.length === 0 ? 'does not exist because the clocks change' : 'occurs twice because the clocks change';
    throw calendarTimeError(t.ymd + ' ' + t.hhmm + ' in Boston ' + issue + '. Choose an unambiguous itinerary time or use a linked event with an exact offset.');
  }
  return candidates[0];
}
function calendarEventTime(value, day) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  let m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(v);
  if (m) return calendarMakeTime(day, +m[1], +m[2], +(m[3] || 0));
  m = /^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*([AP])\.?M\.?$/i.exec(v);
  if (m) {
    const h = +m[1];
    if (h < 1 || h > 12) return null;
    return calendarMakeTime(day, h % 12 + (m[4].toUpperCase() === 'P' ? 12 : 0), +(m[2] || 0), +(m[3] || 0));
  }
  m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(v);
  if (m && calendarDay(m[1])) {
    const dated = calendarMakeTime(m[1], +m[2], +m[3], +(m[4] || 0), true);
    if (!dated) return null;
    if (!m[5]) return dated;
    const instant = Date.parse(v);
    if (!Number.isFinite(instant)) return null;
    return calendarBostonTime(Math.floor(instant/1000)*1000);
  }
  return null;
}
function calendarLinkedEvent(o, planDay) {
  if (!o || !o.event_id) return null;
  const start = calendarEventTime(o.event_start_time, calendarDay(o.event_date) || planDay);
  if (!start) return null;
  start.epoch = calendarEpoch(start);
  let end = calendarEventTime(o.event_end_time, start.ymd);
  if (end && !end.absolute && end.key <= start.key) {
    const next = addDaysYmd(start.ymd, 1);
    end = {...end, ymd:next, key:next + 'T' + end.hhmm + ':' + end.ss};
  }
  if (end) {
    end.epoch = calendarEpoch(end);
    if (end.epoch <= start.epoch) end = null;
  }
  return {start, end};
}
// Keep ordinary local times readable. A known instant in the repeated fall-back
// hour must use UTC to preserve which of the two identical wall clocks it means.
function calendarIcsProperty(name, t) {
  const epoch = calendarEpoch(t);
  if (calendarLocalCandidates(t).length !== 1) {
    return name + ':' + new Date(epoch).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
  }
  return name + ';TZID=America/New_York:' + t.ymd.replace(/-/g,'') + 'T' + t.hhmm.replace(':','') + t.ss;
}
function calendarDefaultEnd(start, minutes) {
  return calendarBostonTime(calendarEpoch(start) + minutes*60000);
}
function calendarManualSchedule(options, ymd) {
  const timeline = [];
  let day = ymd, prev = null;
  for (const o of options) {
    if (typeof o.start_time !== 'string' || !/^\d{2}:\d{2}/.test(o.start_time)) continue;
    const hhmm = o.start_time.slice(0,5);
    if (prev !== null && hhmm < prev) day = addDaysYmd(day,1);
    prev = hhmm;
    const start = calendarEventTime(hhmm,day);
    if (!start) throw calendarTimeError('Choose a valid itinerary time before exporting to calendar.');
    start.epoch = calendarEpoch(start);
    timeline.push(start);
  }
  if (!timeline.length) return null;
  return {start:timeline[0],end:calendarDefaultEnd(timeline[timeline.length-1],timeline.length<2?180:120)};
}
function calendarLinkedSchedule(options, ymd) {
  const linked = options.map(o => calendarLinkedEvent(o, ymd));
  if (!linked.some(Boolean)) return null;
  const timeline = [];
  let day = ymd, prev = null;
  options.forEach((o,i)=>{
    if (linked[i]) {
      const start = linked[i].start;
      day = start.ymd; prev = start.hhmm;
      timeline.push({start,linked:linked[i]});
    } else if (typeof o.start_time === 'string' && /^\d{2}:\d{2}/.test(o.start_time)) {
      const hhmm = o.start_time.slice(0,5);
      if (prev !== null && hhmm < prev) day = addDaysYmd(day,1);
      prev = hhmm;
      const start = calendarEventTime(hhmm,day);
      if (!start) throw calendarTimeError('Choose a valid itinerary time before exporting to calendar.');
      start.epoch = calendarEpoch(start);
      timeline.push({start,linked:null});
    }
  });
  timeline.sort((a,b)=>a.start.epoch-b.start.epoch);
  const first = timeline[0], last = timeline[timeline.length-1];
  let end = last.linked && last.linked.end ? last.linked.end : calendarDefaultEnd(last.start,timeline.length<2?180:120);
  for (const t of timeline) if (t.linked && t.linked.end && t.linked.end.epoch > end.epoch) end = t.linked.end;
  return {start:first.start,end,linked,count:timeline.length};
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
      calendarIcsProperty('DTSTART',ev.start),
      calendarIcsProperty('DTEND',ev.end || calendarDefaultEnd(ev.start,180)),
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
    dtStartLine = calendarIcsProperty('DTSTART',linkedSchedule.start);
    dtEndLine = calendarIcsProperty('DTEND',linkedSchedule.end);
  } else if (firstTime && /^\d{2}:\d{2}/.test(firstTime)) {
    const schedule = calendarManualSchedule(timedStops.length ? timedStops : [{start_time:firstTime}],ymd);
    dtStartLine = calendarIcsProperty('DTSTART',schedule.start);
    dtEndLine = calendarIcsProperty('DTEND',schedule.end);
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
    v.website,v.reservation_url,v.opentable_url,v.resy_url,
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
    WHERE o.room_id=$2 GROUP BY o.room_id,o.venue_id,o.position,o.event_id,o.start_time,o.note,o.created_at,v.id,v.name,v.slug,v.neighborhood,v.address,v.city,v.type,v.price_label,v.website,v.reservation_url,v.opentable_url,v.resy_url,v.is_active,ev.id,ev.title,ev.date,ev.start_time,ev.end_time,er.status,er.audience,er.revision${trackGroup}
    ORDER BY o.position,o.created_at,lower(v.name),v.id`,[me,rid,head.owner_id]);
  const ownerRsvp = head.owner_rsvp_status || 'going';
  const myMember = roster.rows.find(m => m.id === me);
  const myRsvp = head.is_owner ? ownerRsvp : (myMember ? myMember.rsvp_status || null : null);
  const enrichedOptions = options.rows.map(o => {
    const b = stopBooking(o);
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
      my_event_rsvp: o.my_event_rsvp || null,
      my_event_rsvp_audience: o.my_event_rsvp_audience || null,
      my_event_rsvp_revision: o.my_event_rsvp_revision ?? null,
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
  };
}
function install({router,pool,auth,write}) {
  const secured=[auth.requireAuth,H.noStore];
  router.get('/rooms',...secured,H.wrap(async(req,res)=>{
    const limit=H.integer(req.query.limit,30,1,100),offset=H.integer(req.query.offset,0,0,10000,'offset');
    const r=await pool.query(`SELECT r.id,r.owner_id,r.name,r.event_date,r.state,r.selected_venue_id,r.revision,r.updated_at,
      r.owner_rsvp_status,
      CASE WHEN r.owner_id=$1 THEN r.owner_rsvp_status
        ELSE (SELECT m.rsvp_status FROM launch_room_members m WHERE m.room_id=r.id AND m.user_id=$1 AND m.status='accepted') END AS my_rsvp,
      ((CASE WHEN r.owner_rsvp_status='going' THEN 1 ELSE 0 END) +
        (SELECT count(*)::int FROM launch_room_members m WHERE m.room_id=r.id AND m.status='accepted' AND m.rsvp_status='going')) AS going_count,
      r.owner_id=$1 AS is_owner,NOT ${ROOM_VISIBLE} AS access_restricted FROM launch_rooms r WHERE r.owner_id=$1 OR (${ROOM_MEMBER} AND ${ROOM_VISIBLE})
      ORDER BY r.updated_at DESC,r.id DESC LIMIT $2 OFFSET $3`,[req.user.id,limit+1,offset]);
    res.json({rooms:r.rows.slice(0,limit),has_more:r.rows.length>limit,offset});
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
      if(eventId){const ev=await db.query('SELECT id FROM events WHERE id=$1 AND venue_id=$2 AND is_active IS NOT FALSE',[eventId,vid]);if(!ev.rows.length)throw new H.HttpError(404,'Event unavailable at this venue');}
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
      for(const user of await members(db,rid))await H.notify(db,user,me,'room_confirmed','room',rid,{message:'Your group has selected a venue. This is not a reservation.'});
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
  router.delete('/rooms/:roomId',...secured,write,H.wrap(async(req,res)=>{
    const rid=H.id(req.params.roomId,'plan');await H.transaction(pool,async db=>{
      await serialize(db,rid);
      const head=await room(db,req.user.id,rid,{lock:true,ownerOnly:true,management:true});requireRevision(head,req.body?.revision);
      await db.query('DELETE FROM launch_rooms WHERE id=$1',[rid]);
    });res.json({ok:true});
  }));
}
module.exports={install,room,full,date,revision,requireRevision,writable,normalizeRsvpStatus,rsvpSummary,stopBooking,buildPlanIcs,parseStopReservation,reservationIcsNote,ROOM_MEMBER,ROOM_VISIBLE,MAX_MEMBERS,MAX_OPTIONS};
