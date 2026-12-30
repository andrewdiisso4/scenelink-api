-- 056: Complete business venue-owner claim flow & owner event creation
-- Idempotent migration: safe to re-run.

ALTER TABLE business_users ADD COLUMN IF NOT EXISTS owner_name VARCHAR(255);
ALTER TABLE business_users ADD COLUMN IF NOT EXISTS owner_role VARCHAR(100);
ALTER TABLE business_users ADD COLUMN IF NOT EXISTS verification_note TEXT;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'events') THEN
    ALTER TABLE events ADD COLUMN IF NOT EXISTS created_by_business_id UUID;
    ALTER TABLE events ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
    ALTER TABLE events ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_events_created_by_business
  ON events (created_by_business_id)
  WHERE created_by_business_id IS NOT NULL;
