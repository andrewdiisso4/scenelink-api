-- Directory and map read indexes.
-- Additive only: creates indexes and does not modify venue rows.
-- lower(name), id matches /api/venues ordering among active venues.
-- buzz_score, name, id matches /api/map/points ordering among plotted active venues.
-- These columns exist on the original venues table, so the migration applies on a
-- legacy schema that has not added duplicate_of. The hot SQL path reads duplicate_of
-- directly when that column is present and does not require it to be in the index.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE INDEX IF NOT EXISTS idx_venues_discovery_name
  ON venues (lower(name), id)
  WHERE is_active IS TRUE;

CREATE INDEX IF NOT EXISTS idx_venues_map_points
  ON venues (buzz_score DESC NULLS LAST, name, id)
  INCLUDE (slug, type, category, cuisine, neighborhood, lat, lng)
  WHERE is_active IS TRUE AND lat IS NOT NULL AND lng IS NOT NULL;

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('map-venue-perf-2026-12-12') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
