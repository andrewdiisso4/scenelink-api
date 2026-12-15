'use strict';

// One keep-alive client for OpenAI. Render's IPv6 path to api.openai.com was
// stalling until the parse abort, so lookups are IPv4 only. Timings never
// include the request body, the key, or the response text.
const dns = require('dns');
const https = require('https');
const http = require('http');

const agents = {
  'https:': new https.Agent({ keepAlive: true, maxSockets: 4, keepAliveMsecs: 60000 }),
  'http:': new http.Agent({ keepAlive: true, maxSockets: 4, keepAliveMsecs: 60000 })
};

function blankTimings() {
  return { dns: null, connect: null, tls: null, ttfb: null, total: null, family: null, reused: false, error: null };
}

function formatTimings(timings) {
  const n = value => value == null ? '-' : String(value);
  const t = timings || blankTimings();
  return 'dns=' + n(t.dns) + ' connect=' + n(t.connect) + ' tls=' + n(t.tls) + ' ttfb=' + n(t.ttfb) + ' total=' + n(t.total) + ' family=' + n(t.family) + ' reused=' + (t.reused ? '1' : '0') + (t.error ? ' class=' + String(t.error).slice(0, 40) : '');
}

function postOpenAI(urlString, { headers, body, signal } = {}) {
  const timings = blankTimings();
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      timings.total = Date.now() - started;
      timings.error = (err && (err.code || err.name)) || 'error';
      if (err) err.timings = timings;
      reject(err);
    };
    const url = new URL(urlString);
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: 'POST',
      headers,
      agent: agents[url.protocol] || agents['https:'],
      family: 4,
      lookup(hostname, _options, callback) {
        const dnsStarted = Date.now();
        dns.lookup(hostname, { family: 4 }, (err, address, family) => {
          timings.dns = Date.now() - dnsStarted;
          timings.family = family || (err ? null : 4);
          callback(err, address, family);
        });
      }
    }, res => {
      timings.ttfb = Date.now() - started;
      const streaming = headers && headers.Accept === 'text/event-stream';
      if (streaming) {
        if (settled) return;
        settled = true;
        timings.total = Date.now() - started;
        resolve({ status: res.statusCode || 0, stream: res, timings, text: '', json() { return {}; } });
        return;
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        timings.total = Date.now() - started;
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode || 0,
          text,
          timings,
          json() { return JSON.parse(text); }
        });
      });
    });
    req.on('socket', socket => {
      timings.reused = req.reusedSocket === true;
      const noteFamily = () => {
        if (socket.remoteFamily === 'IPv6') timings.family = 6;
        else if (socket.remoteFamily === 'IPv4') timings.family = 4;
      };
      noteFamily();
      if (timings.reused) return;
      socket.once('connect', () => { timings.connect = Date.now() - started; noteFamily(); });
      socket.once('secureConnect', () => { timings.tls = Date.now() - started; noteFamily(); });
    });
    const abort = () => {
      const error = Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
      req.destroy();
      fail(error);
    };
    if (signal) {
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
    }
    req.on('error', err => {
      if (signal && signal.aborted) abort();
      else fail(err);
    });
    if (body) req.write(body);
    req.end();
  });
}

function fetchWasReplaced() {
  try {
    return typeof global.fetch === 'function' && !/\[native code\]/.test(Function.prototype.toString.call(global.fetch));
  } catch (_) {
    return false;
  }
}

module.exports = { postOpenAI, formatTimings, fetchWasReplaced };
