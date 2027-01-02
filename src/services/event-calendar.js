'use strict';
// SceneLink's current event directory is Boston-local. Expiry is a read filter,
// not a destructive cleanup: event/source records and RSVP history are retained.
// Use the database clock with an explicit IANA zone, independent of DB/session
// timezone and DST. Future dates stay listed. Same-day listings stay until the
// published end time, or until three hours after start when no end time exists.
const EVENT_TIME_ZONE = 'America/New_York';
const EVENT_TODAY_SQL = `(CURRENT_TIMESTAMP AT TIME ZONE '${EVENT_TIME_ZONE}')::date`;
const EVENT_NOW_TIME_SQL = `(CURRENT_TIMESTAMP AT TIME ZONE '${EVENT_TIME_ZONE}')::time`;
// Friday through Sunday in Boston, or the rest of the current weekend.
const EVENT_WEEKEND_SQL = `(e.date BETWEEN (${EVENT_TODAY_SQL} + GREATEST(5 - EXTRACT(ISODOW FROM ${EVENT_TODAY_SQL})::integer, 0)) AND (${EVENT_TODAY_SQL} + (7 - EXTRACT(ISODOW FROM ${EVENT_TODAY_SQL})::integer)))`;
const EVENT_STILL_LISTED_SQL = `(e.date > ${EVENT_TODAY_SQL} OR (e.date = ${EVENT_TODAY_SQL} AND (
  CASE
    WHEN e.end_time IS NOT NULL THEN (e.end_time::time >= ${EVENT_NOW_TIME_SQL} OR (e.start_time IS NOT NULL AND e.end_time::time < e.start_time::time))
    WHEN e.start_time IS NULL THEN TRUE
    ELSE ((e.start_time::time + INTERVAL '3 hours') >= ${EVENT_NOW_TIME_SQL} OR (e.start_time::time + INTERVAL '3 hours') < e.start_time::time)
  END
)))`;
module.exports = { EVENT_TIME_ZONE, EVENT_TODAY_SQL, EVENT_NOW_TIME_SQL, EVENT_WEEKEND_SQL, EVENT_STILL_LISTED_SQL };
