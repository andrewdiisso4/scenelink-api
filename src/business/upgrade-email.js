'use strict';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

function plainHeader(value, fallback, max) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (text || fallback).slice(0, max);
}

function upgradeInterestEmail({ email, venueName, desiredTier, message }) {
  const safeEmail = escapeHtml(email);
  const safeVenue = escapeHtml(venueName || '(not provided)');
  const safeTier = escapeHtml(desiredTier || '(not specified)');
  const safeMessage = message ? escapeHtml(message) : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;padding:24px;background:#0d0d0d;color:#fff;border-radius:12px">
                        <h3 style="color:#D4AF37;margin:0 0 12px">New business upgrade interest</h3>
                        <table style="width:100%;color:#ccc;font-size:14px;border-collapse:collapse">
                          <tr><td style="padding:6px 0;color:#888">Email</td><td><a href="mailto:${safeEmail}" style="color:#D4AF37">${safeEmail}</a></td></tr>
                          <tr><td style="padding:6px 0;color:#888">Venue</td><td>${safeVenue}</td></tr>
                          <tr><td style="padding:6px 0;color:#888">Desired tier</td><td>${safeTier}</td></tr>
                        </table>
                        ${safeMessage ? `<div style="margin-top:16px;padding:14px;background:#111;border:1px solid #1a1a1a;border-radius:8px;color:#fff;line-height:1.6;white-space:pre-wrap">${safeMessage}</div>` : ''}
                      </div>`;
  return {
    to: 'info@scenelink.app',
    subject: `[Business Upgrade] ${plainHeader(venueName || email, 'tier inquiry', 120)} → ${plainHeader(desiredTier, 'tier inquiry', 80)}`,
    html,
  };
}

module.exports = { escapeHtml, upgradeInterestEmail };
