'use strict';
// Friendly hours and phone text. Listings often store OpenStreetMap syntax
// ("Mo-Fr 06:30-14:00; Sa 10:00-02:00"); people read "Mon–Fri 6:30 AM–2 PM".
// Anything that does not parse cleanly is shown exactly as stored.
const SL_DAY_NAMES = {Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun', PH: 'Holidays'};
function slClock(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]); const min = m[2];
  if (h > 48 || Number(min) > 59) return null;
  h = h % 24;
  if (h === 0 && min === '00') return 'Midnight';
  if (h === 12 && min === '00') return 'Noon';
  const suffix = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + (min === '00' ? '' : ':' + min) + ' ' + suffix;
}
function slDays(spec) {
  const parts = spec.split(',');
  const out = [];
  for (const part of parts) {
    const m = /^(Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/.exec(part.trim());
    if (!m) return null;
    out.push(m[1] === 'Mo' && m[2] === 'Su' ? 'Daily' : SL_DAY_NAMES[m[1]] + (m[2] ? '–' + SL_DAY_NAMES[m[2]] : ''));
  }
  return out.join(', ');
}
function friendlyHours(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return text;
  if (/^24\/7$/.test(text)) return 'Open 24 hours';
  // Split into "<days> <times>" rules on ";" or before each new day token.
  const rules = text.split(/;\s*|\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:[-,]|\s))/).map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const rule of rules) {
    const m = /^((?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su|PH))*)\s+(.+)$/.exec(rule);
    if (!m) return text;
    const days = slDays(m[1]);
    if (!days) return text;
    if (/^off$|^closed$/i.test(m[2])) { out.push(days + ' Closed'); continue; }
    const spans = [];
    for (const span of m[2].split(/\s*,\s*/)) {
      const t = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})\+?$/.exec(span);
      if (!t) return text;
      const a = slClock(t[1]), b = slClock(t[2]);
      if (!a || !b) return text;
      spans.push(a + '–' + b);
    }
    out.push(days + ' ' + spans.join(', '));
  }
  return out.join(' · ');
}
function friendlyPhone(raw) {
  const text = String(raw == null ? '' : raw).trim();
  const digits = text.replace(/[^0-9]/g, '');
  const us = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits.length === 10 && !/^\+/.test(text) ? digits : '';
  if (us && /^[2-9]\d{2}[2-9]\d{6}$/.test(us)) return '(' + us.slice(0, 3) + ') ' + us.slice(3, 6) + '-' + us.slice(6);
  return text;
}

module.exports = {friendlyHours, friendlyPhone};
