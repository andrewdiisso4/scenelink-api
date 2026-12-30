'use strict';
// Client address for auth rate limits when Netlify proxies /api/* to Render.
// Render's trusted hop records the TCP peer (often one shared Netlify edge).
// Netlify also sends the visitor in X-Nf-Client-Connection-Ip and the chain in
// X-Forwarded-For. Arbitrary forwarded headers must not mint a fresh bucket.
const jwt = require('jsonwebtoken');
const net = require('node:net');

const CACHE = Symbol.for('scenelink.clientIp');

function normalizeIp(value) {
  if (typeof value !== 'string') return '';
  let ip = value.trim();
  if (ip.length > 80) return '';
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  if (!net.isIP(ip)) return '';
  return ip.includes(':') ? ip.toLowerCase() : ip;
}

function headerValue(req, name) {
  const raw = req && req.headers && req.headers[name];
  if (Array.isArray(raw)) return raw.length === 1 ? String(raw[0]) : '';
  return typeof raw === 'string' ? raw : '';
}

function singleHeader(req, name) {
  const value = headerValue(req, name).trim();
  if (!value || value.includes(',') || value.includes('\n') || value.includes('\r')) return '';
  return value;
}

function forwarded(req) {
  return headerValue(req, 'x-forwarded-for')
    .split(',')
    .map(part => normalizeIp(part))
    .filter(Boolean);
}

function peerIp(req) {
  return normalizeIp(req && req.ip) || 'unknown';
}

function proxyTrustEnabled(req) {
  if (!req || !req.app || typeof req.app.get !== 'function') return false;
  const setting = req.app.get('trust proxy');
  return setting !== false && setting != null && setting !== 0 && setting !== 'false';
}

function signingSecret() {
  const secret = process.env.NETLIFY_PROXY_SIGNING_SECRET;
  return typeof secret === 'string' && secret.length >= 16 ? secret : '';
}

function trustedCidrs() {
  return String(process.env.TRUSTED_PROXY_CIDRS || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

function inCidr(ip, cidr) {
  const slash = cidr.indexOf('/');
  const base = slash === -1 ? cidr : cidr.slice(0, slash);
  const bits = slash === -1 ? 32 : Number(cidr.slice(slash + 1));
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base);
  if (ipInt == null || baseInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function peerIsTrustedProxy(peer) {
  return trustedCidrs().some(cidr => cidr === peer || inCidr(peer, cidr));
}

function signedByNetlify(req) {
  const secret = signingSecret();
  if (!secret) return false;
  const token = singleHeader(req, 'x-nf-sign');
  if (!token || token.length > 4096 || token.split('.').length !== 3) return false;
  try {
    const payload = jwt.verify(token, secret, {algorithms: ['HS256'], issuer: 'netlify', clockTolerance: 5});
    return !!(payload && payload.iss === 'netlify');
  } catch (_) {
    return false;
  }
}

// True when this request's connecting hop is Netlify (or another configured proxy),
// not a browser that invented the forwarding headers.
function proxyAttributed(req, peer) {
  if (signedByNetlify(req) || peerIsTrustedProxy(peer)) return 'authenticated';
  if (!signingSecret() && singleHeader(req, 'x-from') === 'Netlify') return 'marked';
  return '';
}

function clientIp(req) {
  if (req && Object.prototype.hasOwnProperty.call(req, CACHE)) return req[CACHE];
  const peer = peerIp(req);
  let resolved = peer;
  const claimed = normalizeIp(singleHeader(req, 'x-nf-client-connection-ip'));
  const attribution = proxyTrustEnabled(req) && claimed && claimed !== peer ? proxyAttributed(req, peer) : '';
  if (attribution) {
    const chain = forwarded(req);
    const claimAt = chain.indexOf(claimed);
    const peerAt = chain.lastIndexOf(peer);
    const sitsBeforePeer = peerAt !== -1 && claimAt !== -1 && claimAt < peerAt;
    // A signature or an explicit proxy CIDR may carry the visitor only in
    // X-Nf-Client-Connection-Ip. The unsigned X-From marker must also agree
    // with X-Forwarded-For, so a stray header cannot select the bucket.
    if (attribution === 'authenticated' || sitsBeforePeer) resolved = claimed;
  }
  if (req) req[CACHE] = resolved;
  return resolved;
}

function edgeLimit() {
  const configured = Number(process.env.AUTH_PROXY_EDGE_LIMIT);
  if (Number.isInteger(configured) && configured >= 10 && configured <= 100000) return configured;
  return 1000;
}

module.exports = {clientIp, peerIp, normalizeIp, edgeLimit, signingSecret};
