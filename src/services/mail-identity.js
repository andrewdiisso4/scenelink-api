'use strict';

const DEFAULT_EMAIL = 'info@scenelink.app';

// Identity is independent of transport selection/readiness. Keep the existing
// defaults, including the legacy SMTP_USER fallback, until an operator chooses
// an explicit sender and monitored inbox. Never treat an SMTP login as support.
function resolve(env = process.env) {
  const supportEmail = env.SUPPORT_EMAIL || DEFAULT_EMAIL;
  return {
    fromEmail: env.FROM_EMAIL || env.SMTP_USER || DEFAULT_EMAIL,
    fromName: env.FROM_NAME || 'SceneLink',
    supportEmail,
    contactForwardTo: env.CONTACT_FORWARD_TO || supportEmail,
  };
}

// These header fields accept one plain mailbox, not a recipient list, display
// name, address group or control character. Validation happens at send time so
// a bad mail setting cannot prevent the application from starting. It neither
// changes transport readiness nor claims that the mailbox exists or can send.
function mailbox(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return null;
  const address = value.trim();
  if (!/^[^\s,@<>;:"\\()[\]]+@[^\s,@<>;:"\\()[\]]+\.[^\s,@<>;:"\\()[\]]+$/.test(address)) return null;
  return address;
}

function replyTo(identity, override) {
  return mailbox(override || identity.supportEmail);
}

module.exports = {resolve, mailbox, replyTo};
