'use strict';
// Public catalog quality gate for placeholder, test, and add-on listings.
// Title rules are deliberately narrow so a real show whose name merely contains
// "test" (for example "Crash Test Dummies") stays visible. Matching rows stay
// in the database; PUBLIC_EVENT hides them and import refuses to republish them.

const HIDDEN_TITLE_SQL = (e = 'e') => `(
    btrim(COALESCE(${e}.title, '')) ~* '^test[[:space:]]*[-:–—]'
    OR btrim(COALESCE(${e}.title, '')) ~* '^test$'
    OR COALESCE(${e}.title, '') ~* '\\yeventflow\\y'
    OR btrim(COALESCE(${e}.title, '')) ~* '^(placeholder|sample event|untitled( event)?|tbd|tba event)$'
    OR COALESCE(${e}.title, '') ~* '\\yadd-?ons?\\y'
    OR COALESCE(${e}.title, '') ~* '\\ycombo tickets?\\y'
    OR COALESCE(${e}.title, '') ~* '\\y[0-9]+[[:space:]-]*day pass\\y'
    OR COALESCE(${e}.title, '') ~* '\\yparking (pass|only)\\y'
  )`;

function hiddenListingSQL(e = 'e') {
  return `NOT ${HIDDEN_TITLE_SQL(e)}`;
}

function normalizeTitle(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim();
}

function isHiddenListing(input) {
  const title = normalizeTitle(input && (input.title || input.name));
  const eventClass = String((input && (input.event_class || input.eventClass)) || '').toLowerCase();
  if (!title && !eventClass) return false;
  if (/^test\s*[-:–—]/i.test(title) || /^test$/i.test(title)) return true;
  if (/\beventflow\b/i.test(title)) return true;
  if (/^(placeholder|sample event|untitled( event)?|tbd|tba event)$/i.test(title)) return true;
  if (/\badd-?ons?\b/i.test(title)) return true;
  if (/\bcombo tickets?\b/i.test(title)) return true;
  if (/\b\d+[\s-]*day pass\b/i.test(title)) return true;
  if (/\bparking (pass|only)\b/i.test(title)) return true;
  if (/(^|\|)upsell(\||$)/i.test(eventClass)) return true;
  return false;
}

module.exports = { hiddenListingSQL, isHiddenListing, HIDDEN_TITLE_SQL };
