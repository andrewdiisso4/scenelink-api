'use strict';
// Prefix matching for directory search: "ital" finds Italian venues and "nept" finds Neptune Oyster.
const test = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../src/launch/discovery');

test('partial words add a prefix tsquery and a name prefix fallback, all bound as parameters', () => {
  const f = build({ q: 'ital' });
  assert.match(f.where, /@@ to_tsquery\('simple', \$\d+\)/);
  assert.match(f.where, /lower\(v\.name\) LIKE \$\d+/);
  assert.ok(f.values.includes('ital:*'), 'prefix tsquery term is bound');
  assert.ok(f.values.includes('ital%'), 'name prefix is bound');
  assert.ok(!f.where.includes('ital'), 'user text never lands in the SQL text');
});

test('tsquery operators and punctuation are stripped before the prefix term is built', () => {
  for (const q of ["ital' | !x:*", 'nept & (oyster)', 'it:*al', "'; DROP TABLE venues; --", 'ital\\:*']) {
    const f = build({ q });
    // Only the prefix term (bound into the prefix to_tsquery) must be sanitized.
    const m = /@@ to_tsquery\('simple', \$(\d+)\) OR lower\(v\.name\) LIKE/.exec(f.where);
    assert.ok(m, 'prefix clause present for ' + q);
    const term = f.values[Number(m[1]) - 1];
    assert.match(term, /^[a-z0-9]+:\*( & [a-z0-9]+:\*)*$/, q + ' -> ' + term);
    assert.ok(!/drop table/i.test(f.where));
  }
  const f = build({ q: 'nept oyster' });
  assert.ok(f.values.includes('nept:* & oyster:*'));
  assert.ok(f.values.includes('nept oyster%'));
});

test('no query means no prefix clause, and one-character queries add none', () => {
  assert.ok(!build({}).values.some(v => typeof v === 'string' && v.endsWith(':*')));
  assert.ok(!build({ q: '%' }).values.some(v => typeof v === 'string' && v.endsWith(':*')));
});

test('count query parameters are exactly the ones its WHERE clause references', () => {
  const f = build({ q: 'ital' });
  const used = [...f.where.matchAll(/\$(\d+)/g)].map(m => Number(m[1]));
  assert.equal(f.countValues.length, Math.max(...used));
});

test('prefix hits rank names and cuisines that start with the typed text first', () => {
  const f = build({ q: 'nept' });
  assert.match(f.order, /lower\(v\.name\) LIKE \$\d+ THEN 400/);
});
