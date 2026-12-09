-- Venue expansion ledger (additive only). Does not insert, activate or change any venue.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE venues ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS google_place_id_checked_at timestamptz;
-- 'google_live' = photo resolved at render time from the stored place ID (no Google content cached).
ALTER TABLE venues ADD COLUMN IF NOT EXISTS photo_source text;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS data_attribution jsonb NOT NULL DEFAULT '[]';
CREATE UNIQUE INDEX IF NOT EXISTS venues_source_source_id_uidx ON venues(source, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS venues_active_lat_lng_idx ON venues(lat, lng) WHERE is_active = true AND lat IS NOT NULL AND lng IS NOT NULL;
CREATE TABLE IF NOT EXISTS venue_source_links (
  source text NOT NULL,
  source_id text NOT NULL,
  venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  run_id uuid,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, source_id)
);
CREATE INDEX IF NOT EXISTS venue_source_links_venue_idx ON venue_source_links(venue_id);
CREATE TABLE IF NOT EXISTS venue_expansion_runs (
  id uuid PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('dry_run', 'apply')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'budget_stopped', 'failed')),
  input_sha256 char(64) NOT NULL,
  options jsonb NOT NULL DEFAULT '{}',
  cursor integer NOT NULL DEFAULT 0,
  counters jsonb NOT NULL DEFAULT '{}',
  budget jsonb NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
-- Google place IDs found by grid discovery with no open-data match yet. Place IDs are the
-- only Google field that may be stored indefinitely; no names/addresses are kept here.
CREATE TABLE IF NOT EXISTS venue_google_candidates (
  place_id text PRIMARY KEY,
  run_id uuid,
  query_type text,
  matched_venue_id uuid REFERENCES venues(id) ON DELETE SET NULL,
  discovered_at timestamptz NOT NULL DEFAULT now()
);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_venues_name_lower_trgm ON venues USING gin (lower(name) gin_trgm_ops)';
  END IF;
END $$;
DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('venue-expansion-2026-12-09') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
