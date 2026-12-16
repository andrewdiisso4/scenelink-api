'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');

function fresh() {
  const p = require.resolve(path.join(__dirname, '../src/services/moderation.js'));
  delete require.cache[p];
  return require(p);
}

test('comment report filter stays off until content_reports is confirmed', async () => {
  const M = fresh();
  assert.equal(M.commentReportSQL('c'), 'TRUE');
  await M.refreshThreshold({ query: async () => { throw Object.assign(new Error('missing'), { code: '42P01' }); } });
  assert.equal(M.commentReportSQL('c'), 'TRUE');
});

test('comment report filter hides at the threshold and for the reporter, never for the author', async () => {
  const M = fresh();
  await M.refreshThreshold({ query: async sql => /to_regclass/.test(sql) ? { rows: [{ ok: true }] } : { rows: [{ value: 2 }] } });
  const sql = M.commentReportSQL('pc', '$2');
  assert.match(sql, /pc\.user_id IS NOT DISTINCT FROM \$2::uuid OR/);
  assert.match(sql, /cr\.reporter_id = \$2::uuid/);
  assert.match(sql, /< 2\)\)$/);
  assert.throws(() => M.commentReportSQL('pc; DROP', '$1'));
  assert.throws(() => M.commentReportSQL('pc', '1'));
});
