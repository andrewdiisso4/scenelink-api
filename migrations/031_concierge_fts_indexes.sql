-- Concierge and /api/venues retrieval indexes.
-- Expressions match src/services/venue-search-sql.js with the table alias removed.
-- concat_ws is STABLE, so these use immutable || and an explicit regconfig.
-- Additive and safe to re-run. Does not rewrite venue rows.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Word search for concierge keywords and /api/venues?q=
CREATE INDEX IF NOT EXISTS idx_venues_concierge_fts
  ON venues USING gin (
    (to_tsvector('simple'::regconfig, COALESCE(name, '') || ' ' || COALESCE(cuisine, '') || ' ' || COALESCE(category, '') || ' ' || COALESCE(type, '') || ' ' || COALESCE(short_desc, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(vibe, '') || ' ' || COALESCE(tags::text, '')))
  );

-- Substring search used by concierge vibe and keyword filters.
CREATE INDEX IF NOT EXISTS idx_venues_concierge_hay_trgm
  ON venues USING gin (
    (lower(COALESCE(name, '') || ' ' || COALESCE(cuisine, '') || ' ' || COALESCE(category, '') || ' ' || COALESCE(type, '') || ' ' || COALESCE(short_desc, '') || ' ' || COALESCE(vibe, '') || ' ' || COALESCE(tags::text, '')))
    gin_trgm_ops
  );

-- Substring search used by /api/venues text filters.
CREATE INDEX IF NOT EXISTS idx_venues_discovery_hay_trgm
  ON venues USING gin (
    (COALESCE(name, '') || ' ' || COALESCE(type, '') || ' ' || COALESCE(category, '') || ' ' || COALESCE(cuisine, '') || ' ' || COALESCE(neighborhood, '') || ' ' || COALESCE(city, '') || ' ' || COALESCE(state, '') || ' ' || COALESCE(address, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(vibe, '') || ' ' || COALESCE(vibe_tags::text, '') || ' ' || COALESCE(tags::text, ''))
    gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS idx_venues_neighborhood_trgm
  ON venues USING gin (lower(neighborhood) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_venues_category_trgm
  ON venues USING gin (lower(category) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_venues_cuisine_trgm
  ON venues USING gin (lower(cuisine) gin_trgm_ops);

-- Equality / IN filters on the legacy neighborhood label.
CREATE INDEX IF NOT EXISTS idx_venues_neighborhood_lower
  ON venues (lower(btrim(neighborhood)));
CREATE INDEX IF NOT EXISTS idx_venues_active_category
  ON venues (category) WHERE is_active IS TRUE;

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('concierge-fts-2026-12-12') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
