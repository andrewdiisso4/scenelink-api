-- Additive audit storage only: no accounts, assignments or venue facts change.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE IF NOT EXISTS business_ownership_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_user_id UUID NOT NULL REFERENCES business_users(id),
  operation TEXT NOT NULL CHECK (operation IN ('approve', 'status')),
  actor JSONB NOT NULL,
  reason TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '[]',
  before_state JSONB NOT NULL,
  after_state JSONB NOT NULL,
  preview_digest TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS business_ownership_audit_account
  ON business_ownership_audit(business_user_id, created_at DESC, id DESC);
COMMIT;
