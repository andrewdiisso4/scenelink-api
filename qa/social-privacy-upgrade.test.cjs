'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { SELF } = require('../src/launch/identity');

test('migration 033 is idempotent on a pre-privacy users table and signup can read the new columns', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, password_hash text, username text UNIQUE, display_name text,
      avatar_url text, bio text, neighborhood text, city text, role text DEFAULT 'user',
      created_at timestamptz DEFAULT NOW(), updated_at timestamptz DEFAULT NOW(),
      is_private boolean NOT NULL DEFAULT false, allow_messages text DEFAULT 'everyone',
      profile_revision int NOT NULL DEFAULT 1, social_links jsonb NOT NULL DEFAULT '[]',
      discoverable boolean NOT NULL DEFAULT true, show_achievements boolean NOT NULL DEFAULT false,
      share_read_receipts boolean NOT NULL DEFAULT false, auth_version int NOT NULL DEFAULT 0,
      is_active boolean DEFAULT true, is_suspended boolean DEFAULT false,
      email_verified_at timestamptz, verified_email text
    );
    CREATE TABLE launch_schema_versions (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
  `);
  const id = randomUUID();
  await db.query("INSERT INTO users(id,email,username,display_name,profile_revision,auth_version) VALUES($1,'legacy@example.invalid','legacy_user','Legacy',4,2)", [id]);
  const before = (await db.query('SELECT id,email,display_name,profile_revision,auth_version FROM users WHERE id=$1', [id])).rows[0];
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/033_social_privacy_mute.sql'), 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  assert.deepEqual((await db.query('SELECT id,email,display_name,profile_revision,auth_version FROM users WHERE id=$1', [id])).rows[0], before);
  const kept = (await db.query('SELECT saved_visibility, visits_visibility FROM users WHERE id=$1', [id])).rows[0];
  assert.equal(kept.saved_visibility, 'private');
  assert.equal(kept.visits_visibility, 'public');
  assert.equal((await db.query('SELECT count(*)::int n FROM user_mutes')).rows[0].n, 0);
  assert.equal((await db.query("SELECT count(*)::int n FROM launch_schema_versions WHERE version='social-privacy-mute-2026-12-12'")).rows[0].n, 1);
  const created = (await db.query(`INSERT INTO users(email,password_hash,username,display_name,avatar_url,bio,neighborhood) VALUES($1,$2,$3,$4,NULL,'','') RETURNING ${SELF},auth_version`, ['new@example.invalid', 'hash', 'new_user', 'New'])).rows[0];
  assert.equal(created.saved_visibility, 'private');
  assert.equal(created.visits_visibility, 'public');
  assert.equal(created.email_verified, false);
});
