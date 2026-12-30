'use strict';
// Home initial load must not flash an error when a stored session is stale/expired and gets cleared
// while public content is loading, or when a public request fails transiently and a retry succeeds.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '../frontend'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
const venue = id => ({ id, name: 'Fixture ' + id, address: id + ' Fixture St', city: 'Boston', neighborhood: 'Back Bay', has_real_photo: true, thumbnail_url: 'https://fixture.invalid/' + id + '.jpg' });
const event = { id: 'ev-1', title: 'Fixture Show', date: '2099-01-01', start_time: '19:00', venue_name: 'Fixture Hall' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wait = ms => new Promise(r => setTimeout(r, ms));

function setup({ token, handler }) {
  const dom = new JSDOM('<div id="phase8TonightGrid"></div><div id="hv2EventRail"></div>', { url: 'https://scenelink.test/', runScripts: 'outside-only' });
  const w = dom.window;
  w.Response = Response; w.Headers = Headers; w.AbortController = AbortController;
  if (token) w.localStorage.setItem('sl_jwt_token', token);
  const calls = [];
  w.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = init.headers || {};
    const auth = headers.Authorization || headers.authorization || null;
    calls.push({ url, auth });
    return handler(url, auth, calls.length, w);
  };
  w.eval(read('js/sl-connected-api.js'));
  w.eval(read('js/sl-boston.js'));
  w.eval(read('js/sl-phase8-completion.js'));
  return { dom, w, calls };
}
const text = (w, id) => w.document.getElementById(id).textContent;

test('public venue list ignores a stored token and survives the session being cleared mid-flight', async () => {
  const { dom, w } = setup({ token: 'stale.token', handler: async (url, auth, n, win) => {
    await wait(30);
    win.localStorage.removeItem('sl_jwt_token'); // auth check logs out an expired session
    return json({ venues: [venue('a'), venue('b')], total: 2 });
  } });
  try {
    const data = await w.SLVenueData.list({ limit: 24 });
    assert.equal(data.venues.length, 2);
  } finally { dom.window.close(); }
});

test('public venue list does not send Authorization', async () => {
  let seen = 'unset';
  const { dom, w } = setup({ token: 'stale.token', handler: async (url, auth) => { seen = auth; return json({ venues: [], total: 0 }); } });
  try { await w.SLVenueData.list({ limit: 5 }); assert.equal(seen, null); } finally { dom.window.close(); }
});

test('authenticated requests still reject when the session changes mid-flight', async () => {
  const { dom, w } = setup({ token: 'tok-a', handler: async (url, auth, n, win) => { await wait(10); win.localStorage.setItem('sl_jwt_token', 'tok-b'); return json({ ok: true }); } });
  try {
    await assert.rejects(w.SLConnected.request('/favorites'), e => e.code === 'SESSION_CHANGED');
  } finally { dom.window.close(); }
});

test('home rails load with a stale stored session instead of showing load errors', async () => {
  const { dom, w, calls } = setup({ token: 'stale.token', handler: async (url, auth, n, win) => {
    await wait(20);
    if (auth) { win.localStorage.removeItem('sl_jwt_token'); if (url.includes('/events')) return json({ error: 'Invalid or expired session' }, 401); }
    win.localStorage.removeItem('sl_jwt_token');
    if (url.includes('/events')) return json({ events: [event], total: 1 });
    if (url.includes('/venues')) return json({ venues: [venue('a'), venue('b')], total: 2 });
    return json({});
  } });
  try {
    await wait(400);
    assert.doesNotMatch(text(w, 'hv2EventRail'), /could not load/);
    assert.match(text(w, 'hv2EventRail'), /Fixture Show/);
    assert.doesNotMatch(text(w, 'phase8TonightGrid'), /could not load/);
    assert.equal(w.document.querySelectorAll('#phase8TonightGrid article').length, 2);
    assert(calls.filter(c => /\/events\?limit=40|\/venues/.test(c.url)).every(c => c.auth === null), 'home public reads must not send the stored token');
  } finally { dom.window.close(); }
});

test('a transient failure on first load is retried before any error is shown', async () => {
  let venueFails = 2, eventFails = 1;
  const { dom, w } = setup({ handler: async url => {
    if (url.includes('/events')) { if (eventFails-- > 0) return json({ error: 'Internal server error' }, 503); return json({ events: [event], total: 1 }); }
    if (url.includes('/venues?limit=1')) return json({ venues: [], total: 10 });
    if (url.includes('/venues')) { if (venueFails-- > 0) throw new TypeError('Failed to fetch'); return json({ venues: [venue('a')], total: 1 }); }
    return json({});
  } });
  try {
    const seenErrors = [];
    const scan = setInterval(() => { for (const id of ['hv2EventRail', 'phase8TonightGrid']) if (/could not load/.test(text(w, id))) seenErrors.push(id); }, 20);
    await wait(4500);
    clearInterval(scan);
    assert.deepEqual(seenErrors, []);
    assert.match(text(w, 'hv2EventRail'), /Fixture Show/);
    assert.equal(w.document.querySelectorAll('#phase8TonightGrid article').length, 1);
  } finally { dom.window.close(); }
});

test('a persistent failure still shows the error after retries', async () => {
  const { dom, w } = setup({ handler: async url => { if (url.includes('/events')) return json({ error: 'Internal server error' }, 500); if (url.includes('/venues')) throw new TypeError('Failed to fetch'); return json({}); } });
  try {
    await wait(6000);
    assert.match(text(w, 'hv2EventRail'), /Events could not load right now/);
    assert.match(text(w, 'phase8TonightGrid'), /venue directory could not load/);
  } finally { dom.window.close(); }
});

test('a non-transient client error is not retried', async () => {
  const { dom, w, calls } = setup({ handler: async url => { if (url.includes('/events')) return json({ error: 'bad' }, 400); if (url.includes('/venues')) return json({ venues: [venue('a')], total: 1 }); return json({}); } });
  try {
    await wait(1500);
    assert.equal(calls.filter(c => c.url.includes('/events?limit=40')).length, 1);
    assert.match(text(w, 'hv2EventRail'), /Events could not load right now/);
  } finally { dom.window.close(); }
});
