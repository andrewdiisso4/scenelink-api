-- Empty review tables only. This does not update venues or import listings.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE IF NOT EXISTS venue_enrichment_batches (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  source_note text NOT NULL,
  proposal_count integer NOT NULL CHECK (proposal_count >= 0),
  diff jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS venue_enrichment_fields (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES venue_enrichment_batches(id) ON DELETE CASCADE,
  venue_id uuid,
  venue_slug text,
  field_name text NOT NULL,
  proposed_value jsonb,
  source text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  source_url text,
  closed_signal boolean NOT NULL DEFAULT false,
  duplicate_of uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_enrichment_fields_venue_idx ON venue_enrichment_fields(venue_id);
CREATE TABLE IF NOT EXISTS promotion_payment_events (
  event_id text PRIMARY KEY,
  venue_id uuid,
  received_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO launch_schema_versions(version) VALUES ('venue-enrichment-staging-2026-12-08') ON CONFLICT DO NOTHING;
COMMIT;
