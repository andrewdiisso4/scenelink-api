'use strict';
/**
 * Escort-service blocklist for venue imports (owner decision 2026-12-16: escort-related
 * listings must not appear on SceneLink). Used by the venue expansion pipeline and the
 * admin CSV / admin venue imports so a deleted escort listing cannot be re-imported from
 * source data (e.g. the Overture snapshot still contains "1nitestand Escorts Boston").
 *
 * Deliberately narrow: only clear escort-service signals. "Ford Escort", "escort" used as a
 * verb, security escorts and ordinary massage/spa businesses are not matched.
 */
const ESCORT_NAME = /\bescort(?:s|\s+(?:service|services|agency|agencies))?\b/i;
const ESCORT_NOT = /\bford\s+escort\b|\bsecurity\s+escort|\bescort\s+(?:vehicle|car|van)\b/i;
const ESCORT_SITE = /escort/i;
const NITESTAND = /1\s*nite\s*stand/i;
const CALL_GIRL = /\bcall[\s-]?girls?\b/i;

function isEscortListing(v = {}) {
  const name = String(v.name || '');
  const website = String(v.website || '');
  const category = [v.category, v.type].filter(Boolean).join(' ');
  if (ESCORT_NOT.test(name)) return false;
  if (NITESTAND.test(name) || NITESTAND.test(website)) return true;
  if (ESCORT_NAME.test(name) || CALL_GIRL.test(name)) return true;
  if (ESCORT_SITE.test(website)) return true;
  if (/\bescort/i.test(category)) return true;
  return false;
}

module.exports = { isEscortListing };
