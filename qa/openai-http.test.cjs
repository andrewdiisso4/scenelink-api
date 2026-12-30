'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { postOpenAI, formatTimings } = require('../src/services/openai-http');

test('the OpenAI client uses IPv4, keep-alive, and structured timings', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = 'http://localhost:' + server.address().port + '/v1/responses';
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    const first = await postOpenAI(url, { headers, body: '{}' });
    const second = await postOpenAI(url, { headers, body: '{}' });
    assert.equal(first.status, 200);
    assert.equal(first.json().ok, true);
    assert.equal(first.timings.family, 4);
    assert.equal(first.timings.reused, false);
    assert.equal(second.timings.reused, true);
    assert.equal(typeof first.timings.dns, 'number');
    assert.equal(typeof first.timings.ttfb, 'number');
    assert.equal(typeof first.timings.total, 'number');
    const line = formatTimings(first.timings);
    assert.match(line, /dns=\d+ connect=\d+ tls=- ttfb=\d+ total=\d+ family=4 reused=0/);
    assert.equal(line.includes('{}'), false);
  } finally {
    server.close();
  }
});

test('an aborted OpenAI call records the error class', async () => {
  const server = http.createServer(() => {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const controller = new AbortController();
  const pending = postOpenAI('http://127.0.0.1:' + server.address().port + '/v1/responses', {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
    signal: controller.signal
  });
  controller.abort();
  await assert.rejects(pending, err => err.code === 'ABORT_ERR' && err.timings.error === 'ABORT_ERR');
  assert.match(formatTimings((await pending.catch(err => err)).timings), /class=ABORT_ERR/);
  server.close();
});
