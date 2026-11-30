BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
-- Deliberate operator migration only. Not added to application startup selection.
-- No venues, users, events, or claims are created or published by this migration.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS field_provenance JSONB NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS venue_publication_operations (
  id UUID PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('publish','withdraw')),
  proposal_sha256 CHAR(64) NOT NULL UNIQUE,
  plan_sha256 CHAR(64) NOT NULL UNIQUE,
  target_fingerprint CHAR(64) NOT NULL,
  operator TEXT NOT NULL,
  publication_receipt_id UUID REFERENCES venue_publication_operations(id) ON DELETE RESTRICT,
  proposal JSONB NOT NULL,
  preview JSONB NOT NULL,
  records JSONB NOT NULL CHECK (jsonb_typeof(records)='array' AND jsonb_array_length(records) BETWEEN 1 AND 20),
  receipt JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action='withdraw') = (publication_receipt_id IS NOT NULL))
);
INSERT INTO launch_schema_versions(version) VALUES('reviewed-venue-publication-2026-11-29') ON CONFLICT DO NOTHING;
COMMIT;
