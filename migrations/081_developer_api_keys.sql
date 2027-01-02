-- Developer API keys for the public read-only catalog (2027-01-02).
-- Only a SHA-256 hash of each key is stored. Prefix is safe to display.
-- Idempotent. Rollback: docs/rollback/081_developer_api_keys.sql

CREATE TABLE IF NOT EXISTS developer_api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  business_user_id UUID REFERENCES business_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT developer_api_keys_one_owner CHECK (
    (user_id IS NOT NULL AND business_user_id IS NULL)
    OR (user_id IS NULL AND business_user_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS developer_api_keys_user_idx
  ON developer_api_keys (user_id, created_at DESC)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS developer_api_keys_business_idx
  ON developer_api_keys (business_user_id, created_at DESC)
  WHERE business_user_id IS NOT NULL;
