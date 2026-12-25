'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.JWT_SECRET = process.env.JWT_SECRET || require('node:crypto').randomBytes(48).toString('hex');
const admin = require('../src/routes/admin-upgrade.js');

test('data-quality report evaluates the visibility rule once and keeps the photo-source breakdown', () => {
  const schema = { duplicate_of: true, duplicate_review: true, hidden_at: true };
  const sql = admin.qualityReportSQL(schema);
  assert.match(sql, /WITH flagged AS MATERIALIZED/);
  assert.match(sql, /AS sl_visible/);
  assert.equal((sql.match(/AS sl_visible/g) || []).length, 1);
  assert.match(sql, /v\.sl_visible/);
  assert.match(sql, /photo_sources_visible/);
  assert.doesNotMatch(sql, /to_jsonb\(v\)/);
  const legacy = admin.qualityReportSQL(null);
  assert.match(legacy, /to_jsonb\(v\)/);
  assert.equal((legacy.match(/duplicate_metadata AS MATERIALIZED/g) || []).length, 1);
});

test('admin portal restores overview placeholders and does not ship the unstyled concierge launcher', () => {
  const root = path.join(__dirname, '..', 'web', 'frontend');
  const js = fs.readFileSync(path.join(root, 'js', 'sl-admin-portal.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'css', 'sl-admin-upgrade.css'), 'utf8');
  assert.match(js, /restoreOverviewPlaceholders/);
  assert.match(js, /Unavailable\. Use Refresh to retry\./);
  assert.match(js, /overviewRetryBtn/);
  assert.match(js, /SceneLink service timed out\. Please retry\./);
  assert.match(js, /mobile-menu-btn/);
  assert.doesNotMatch(html, /ai-concierge-v5\.js/);
  assert.match(html, /sl-admin-page/);
  assert.match(css, /body\.sl-admin-page \.sl-concierge-fab/);
  assert.match(css, /pointer-events:\s*none/);
});
