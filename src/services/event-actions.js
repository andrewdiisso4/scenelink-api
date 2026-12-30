'use strict';
// Calendar, directions, and rideshare links built only from stored event facts.
// No provider inventory, price, or availability is claimed.

const { EVENT_TIME_ZONE } = require('./event-calendar');

function pad(n) { return String(n).padStart(2, '0'); }

function clockParts(time) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  return m ? { h: +m[1], min: +m[2] } : null;
}

function compactStamp(date, time) {
  const day = String(date || '').replace(/-/g, '');
  if (!/^\d{8}$/.test(day)) return null;
  const clock = clockParts(time);
  if (!clock) return day;
  return day + 'T' + pad(clock.h) + pad(clock.min) + '00';
}

function isoLocal(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const clock = clockParts(time);
  if (!clock) return date;
  return date + 'T' + pad(clock.h) + ':' + pad(clock.min) + ':00';
}

function locationLine(event) {
  return [event.venue_name, event.venue_neighborhood, 'Boston, MA'].filter(Boolean).join(', ');
}

function coords(event) {
  if (!event || event.lat == null || event.lng == null || event.lat === '' || event.lng === '') return null;
  const lat = Number(event.lat), lng = Number(event.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng };
}

function googleCalendarUrl(event) {
  const start = compactStamp(event.date, event.start_time);
  if (!start) return null;
  const end = compactStamp(event.date, event.end_time) || start;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title || 'Boston event',
    dates: start + '/' + end,
    ctz: EVENT_TIME_ZONE,
    details: 'Listed on SceneLink: https://scenelink.app/events/' + event.id,
    location: locationLine(event),
  });
  return 'https://calendar.google.com/calendar/render?' + params.toString();
}

function outlookCalendarUrl(event) {
  const start = isoLocal(event.date, event.start_time);
  if (!start) return null;
  const end = isoLocal(event.date, event.end_time) || start;
  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: event.title || 'Boston event',
    startdt: start,
    enddt: end,
    body: 'Listed on SceneLink: https://scenelink.app/events/' + event.id,
    location: locationLine(event),
  });
  return 'https://outlook.live.com/calendar/0/deeplink/compose?' + params.toString();
}

function icsEscape(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

function buildEventIcs(event) {
  const start = compactStamp(event.date, event.start_time);
  if (!event || !event.id || !start) return null;
  const end = compactStamp(event.date, event.end_time);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SceneLink//Events//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:scenelink-event-' + event.id + '@scenelink.app',
    'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'),
    (clockParts(event.start_time) ? 'DTSTART;TZID=' + EVENT_TIME_ZONE + ':' : 'DTSTART;VALUE=DATE:') + start,
  ];
  if (end && clockParts(event.end_time)) lines.push('DTEND;TZID=' + EVENT_TIME_ZONE + ':' + end);
  lines.push('SUMMARY:' + icsEscape(event.title || 'Boston event'));
  lines.push('LOCATION:' + icsEscape(locationLine(event)));
  lines.push('DESCRIPTION:' + icsEscape('Listed on SceneLink. RSVP is not a ticket. https://scenelink.app/events/' + event.id));
  lines.push('URL:https://scenelink.app/events/' + event.id);
  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

function directionsLinks(event) {
  const point = coords(event);
  const label = encodeURIComponent(event.venue_name || event.title || 'Boston');
  if (point) {
    return {
      google: 'https://www.google.com/maps/dir/?api=1&destination=' + point.lat + ',' + point.lng,
      apple: 'https://maps.apple.com/?daddr=' + point.lat + ',' + point.lng + '&q=' + label,
    };
  }
  if (!event.venue_name) return null;
  const q = encodeURIComponent(locationLine(event));
  return {
    google: 'https://www.google.com/maps/dir/?api=1&destination=' + q,
    apple: 'https://maps.apple.com/?daddr=' + q,
  };
}

function rideshareLinks(event) {
  const point = coords(event);
  if (!point) return null;
  const name = encodeURIComponent(event.venue_name || 'Event venue');
  return {
    uber: 'https://m.uber.com/ul/?action=setPickup&dropoff[latitude]=' + point.lat + '&dropoff[longitude]=' + point.lng + '&dropoff[nickname]=' + name,
    lyft: 'https://lyft.com/ride?destination[latitude]=' + point.lat + '&destination[longitude]=' + point.lng,
  };
}

function nearbyBox(event, miles = 0.6) {
  const point = coords(event);
  if (!point) return null;
  const dLat = miles / 69;
  const dLng = miles / (69 * Math.cos(point.lat * Math.PI / 180) || 1);
  return [point.lat - dLat, point.lng - dLng, point.lat + dLat, point.lng + dLng];
}

module.exports = {
  googleCalendarUrl, outlookCalendarUrl, buildEventIcs, directionsLinks, rideshareLinks, nearbyBox, coords, locationLine,
};
