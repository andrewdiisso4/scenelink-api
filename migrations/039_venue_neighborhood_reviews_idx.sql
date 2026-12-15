-- Neighborhood search orders by review_count and stops at a small limit.
-- The slug prefix keeps that plan an index scan instead of sorting every
-- venue in the neighborhood on each fresh request.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE INDEX IF NOT EXISTS idx_venues_neighborhood_reviews
  ON venues (neighborhood_slug, review_count DESC NULLS LAST, id)
  WHERE is_active IS TRUE;

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('venue-neighborhood-reviews-2026-12-15') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
