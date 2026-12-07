'use strict';

const MAIL_READINESS_PATH = '/__acceptance/mail-readiness';
const RECIPIENT = 'info@scenelink.app';
const UNAVAILABLE = Object.freeze({error:'Mail readiness check unavailable',code:'ACCEPTANCE_MAIL_READINESS_UNAVAILABLE'});

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('Invalid aggregate');
  return value;
}

function timestamp(value) {
  if (value === null) return null;
  if (!(value instanceof Date) && typeof value !== 'string') throw Error('Invalid aggregate');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw Error('Invalid aggregate');
  return date.toISOString();
}

function row(result) {
  if (result.rows.length !== 1) throw Error('Invalid aggregate');
  return result.rows[0];
}

// This reader never bootstraps a database, seeds fixtures, prepares a ledger or
// loads a mailer. Missing tables remain missing. The validated startup binding
// must still match before any account or attempt aggregate is inspected.
async function readMailReadiness(pool, config) {
  const client = await pool.connect();
  const query = (text, values) => client.query({text,values,query_timeout:4000});
  // An ambiguous BEGIN failure must not return unknown transaction state to
  // the shared pool. A successful BEGIN is the first safe cleanup boundary.
  let transaction = false, discard = true;
  try {
    await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transaction = true;
    discard = false;
    await query("SET LOCAL statement_timeout = '3s'");
    await query("SET LOCAL lock_timeout = '1s'");
    const schema = row(await query(`SELECT current_database()=$1 AS database_matches,
      to_regclass('public.scenelink_acceptance_environment') IS NOT NULL AS marker_present,
      to_regclass('public.scenelink_acceptance_mail_attempt') IS NOT NULL AS ledger_present,
      to_regclass('public.users') IS NOT NULL AS users_present,
      to_regclass('public.email_verification_tokens') IS NOT NULL AS tokens_present`,[config.databaseName]));
    const result = {
      database:{matchesExpected:schema.database_matches===true,markerPresent:schema.marker_present===true,
        markerMatches:null,fixturesSeeded:null},
      ledger:{present:schema.ledger_present===true,priorClaims:null,firstClaimAt:null,latestClaimAt:null},
      recipient:{tablePresent:schema.users_present===true,matchingAccounts:null,activeNonsuspendedAccounts:null,
        verifiedAccounts:null,eligiblePasswordAccounts:null},
      verificationTokens:{tablePresent:schema.tokens_present===true,issuedLastHour:null,issuedLast60Seconds:null,
        unconsumedUnexpired:null,latestIssuedAt:null}
    };
    if (result.database.matchesExpected && result.database.markerPresent) {
      const marker = row(await query(`SELECT count(*)::int AS marker_rows,
        COALESCE(bool_and(singleton IS TRUE AND environment_id=$1 AND target_binding=$2),false) AS marker_matches,
        COALESCE(bool_and(fixtures_seeded IS TRUE),false) AS fixtures_seeded
        FROM public.scenelink_acceptance_environment`,[config.environmentId,config.binding]));
      result.database.markerMatches = count(marker.marker_rows)===1 && marker.marker_matches===true;
      result.database.fixturesSeeded = marker.fixtures_seeded===true;
    }
    if (result.database.markerMatches && result.database.fixturesSeeded) {
      if (result.ledger.present) {
        const ledger = row(await query(`SELECT count(*)::int AS prior_claims,
          min(claimed_at) AS first_claim_at,max(claimed_at) AS latest_claim_at
          FROM public.scenelink_acceptance_mail_attempt`));
        result.ledger.priorClaims = count(ledger.prior_claims);
        result.ledger.firstClaimAt = timestamp(ledger.first_claim_at);
        result.ledger.latestClaimAt = timestamp(ledger.latest_claim_at);
      }
      if (result.recipient.tablePresent) {
        const recipient = row(await query(`WITH target AS (
          SELECT is_active,COALESCE(is_suspended,false) AS suspended,
            (email_verified_at IS NOT NULL AND lower(COALESCE(verified_email,''))=lower(email)) AS verified,
            (password_hash IS NOT NULL AND password_hash<>'') AS has_password
          FROM public.users WHERE lower(email)=$1
        ) SELECT count(*)::int AS matching_accounts,
          count(*) FILTER (WHERE is_active IS TRUE AND NOT suspended)::int AS active_nonsuspended,
          count(*) FILTER (WHERE verified)::int AS verified_accounts,
          count(*) FILTER (WHERE is_active IS TRUE AND NOT suspended AND NOT verified AND has_password)::int AS eligible_password_accounts
          FROM target`,[RECIPIENT]));
        result.recipient.matchingAccounts = count(recipient.matching_accounts);
        result.recipient.activeNonsuspendedAccounts = count(recipient.active_nonsuspended);
        result.recipient.verifiedAccounts = count(recipient.verified_accounts);
        result.recipient.eligiblePasswordAccounts = count(recipient.eligible_password_accounts);
      }
      if (result.recipient.tablePresent && result.verificationTokens.tablePresent) {
        const tokens = row(await query(`SELECT
          count(*) FILTER (WHERE t.created_at>NOW()-INTERVAL '1 hour')::int AS issued_last_hour,
          count(*) FILTER (WHERE t.created_at>NOW()-INTERVAL '60 seconds')::int AS issued_last_60_seconds,
          count(*) FILTER (WHERE t.consumed_at IS NULL AND t.expires_at>NOW())::int AS unconsumed_unexpired,
          max(t.created_at) AS latest_issued_at
          FROM public.email_verification_tokens t JOIN public.users u ON u.id=t.user_id
          WHERE lower(u.email)=$1`,[RECIPIENT]));
        result.verificationTokens.issuedLastHour = count(tokens.issued_last_hour);
        result.verificationTokens.issuedLast60Seconds = count(tokens.issued_last_60_seconds);
        result.verificationTokens.unconsumedUnexpired = count(tokens.unconsumed_unexpired);
        result.verificationTokens.latestIssuedAt = timestamp(tokens.latest_issued_at);
      }
    }
    await query('COMMIT');
    transaction = false;
    return result;
  } finally {
    if (transaction) {
      try { await query('ROLLBACK'); } catch { discard = true; }
    }
    client.release(discard);
  }
}

// Install only after installGate. The existing access cookie, same-origin rules
// and private/no-store headers remain authoritative; no new public exception.
function installMailReadiness(app, config, pool) {
  app.get(MAIL_READINESS_PATH, async (req, res) => {
    if (req.method!=='GET' || req.originalUrl!==MAIL_READINESS_PATH) return res.status(404).json({error:'Page unavailable'});
    try {
      const result = await readMailReadiness(pool,config);
      const validTarget = result.database.matchesExpected && result.database.markerMatches && result.database.fixturesSeeded;
      res.status(validTarget ? 200 : 503).json(result);
    } catch {
      // Driver errors can contain credentials, SQL, record values or hostnames.
      res.status(503).json(UNAVAILABLE);
    }
  });
}

module.exports = {MAIL_READINESS_PATH,readMailReadiness,installMailReadiness};
