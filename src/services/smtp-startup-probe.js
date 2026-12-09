'use strict';

const CODES = new Set([
  'EAUTH', 'ECONNECTION', 'ECONNREFUSED', 'ECONNRESET', 'EDNS',
  'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ESOCKET', 'ETIMEDOUT',
  'ETLS', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);
const COMMAND_STAGES = new Map([
  ['CONN','connection'], ['EHLO','greeting'], ['HELO','greeting'],
  ['STARTTLS','tls'], ['AUTH','authentication'], ['AUTH PLAIN','authentication'],
  ['AUTH LOGIN','authentication'], ['AUTH CRAM-MD5','authentication'],
  ['AUTH XOAUTH2','authentication'],
]);

function classify(error) {
  const code = CODES.has(error?.code) ? error.code : 'UNKNOWN';
  const response = Number.isInteger(error?.responseCode) &&
    error.responseCode >= 400 && error.responseCode <= 599 ? error.responseCode : null;
  const stage = code === 'EAUTH' ? 'authentication' :
    ['EDNS','ENOTFOUND'].includes(code) ? 'dns' :
    ['ETLS','CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code) ? 'tls' :
    COMMAND_STAGES.get(error?.command) || 'unknown';
  return {stage,code,response};
}

// Nodemailer verify performs the connection/greeting/TLS/auth handshake without
// issuing MAIL FROM, RCPT TO or DATA. Use a separate non-pooled transport.
function createStartupProbe({createTransport, buildOptions, logger = console, env = process.env}) {
  let started = false;
  return async function check() {
    if (env.SMTP_VERIFY_ON_STARTUP !== 'true' || started) return;
    started = true;
    let probe;
    try {
      const options = buildOptions();
      if (!options?.auth?.user || !options?.auth?.pass || !createTransport) {
        logger.warn('[smtp-startup] skipped: transport not configured');
        return;
      }
      probe = createTransport({
        ...options, pool: false, requireTLS: !options.secure,
        dnsTimeout: 5000, connectionTimeout: 5000,
        greetingTimeout: 5000, socketTimeout: 5000,
        logger: false, debug: false,
      });
      await probe.verify();
      logger.info('[smtp-startup] SMTP auth ok (verify only; no email sent)');
    } catch (error) {
      const {stage,code,response} = classify(error);
      logger.warn(`[smtp-startup] verify failed stage=${stage} code=${code} response=${response ?? 'none'}`);
    } finally {
      try { probe?.close?.(); } catch (_) { /* Do not log provider text. */ }
    }
  };
}

module.exports = {createStartupProbe, classify};
