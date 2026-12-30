'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');

function call(app, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, headers }, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          server.close(() => {
            try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
            catch (_) { resolve({ status: res.statusCode, body }); }
          });
        });
      });
      req.on('error', err => server.close(() => reject(err)));
      req.end();
    });
  });
}

test('searchPeople enforces account boundaries, strips leading @, and handles null-safe discoverable/is_private', async () => {
  const { searchPeople } = require('../src/launch/people');
  const seen = [];
  const fakePool = {
    async query(text, params) {
      seen.push({ text, params });
      return { rows: [{ id: '20000000-0000-4000-8000-000000000002', username: 'maya_bos', display_name: 'Maya' }] };
    },
  };
  assert.deepEqual(await searchPeople(fakePool, null, 'maya', 10), [], 'unauthenticated caller gets no results');
  assert.deepEqual(await searchPeople(fakePool, '10000000-0000-4000-8000-000000000001', '@m', 10), [], '1 char after @ returns empty');
  const rows = await searchPeople(fakePool, '10000000-0000-4000-8000-000000000001', '@maya', 10, 0);
  assert.equal(rows.length, 1);
  assert.equal(seen.length, 1);
  const { text, params } = seen[0];
  assert.equal(params[2], 'maya', 'leading @ stripped before matching');
  assert(text.includes('u.is_active IS TRUE AND COALESCE(u.is_suspended, false) = false'), 'excludes inactive and suspended users');
  assert(text.includes('u.id<>$1'), 'excludes self');
  assert(text.includes("COALESCE(u.discoverable,true) IS TRUE OR f.status='accepted'"), 'respects discoverable flag with null-safe default');
  assert(text.includes("COALESCE(u.is_private,false) IS FALSE OR lower(u.username)=lower($3) OR f.status='accepted'"), 'respects is_private flag');
  assert(text.includes('user_blocks'), 'excludes blocked pairs');
});

test('legacy /api/users/search requires authentication and never enumerates users to guests', async () => {
  const app = express();
  app.use('/api/users', require('../src/routes/users'));
  const res = await call(app, '/api/users/search?q=maya');
  assert.equal(res.status, 401);
});
