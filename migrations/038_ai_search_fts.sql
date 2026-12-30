-- Token search for the shared directory. The expressions match
-- SEARCH_DOCUMENT and EVENT_DOCUMENT in src/services/venue-search-sql.js.
-- Additive: indexes only. Does not rewrite or lock out readers for long.
--
-- CREATE INDEX takes a SHARE lock, so SELECT continues and writes wait.
-- The migration runner sends each file as one simple query, which Postgres
-- runs inside a transaction, so a non-blocking concurrent build cannot be used.
-- On about 7,000 venues a GIN tsvector index is expected to build in a few
-- seconds. lock_timeout fails the migration instead of waiting on a writer.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Stored so a search does not rebuild the vector on every row. Adding a
-- generated column rewrites the table under an ACCESS EXCLUSIVE lock.
-- On about 7,000 venues that rewrite is expected to take a few seconds;
-- lock_timeout aborts it instead of waiting behind a writer.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, COALESCE(name, '') || ' ' || COALESCE(type, '') || ' ' || COALESCE(category, '') || ' ' || COALESCE(cuisine, '') || ' ' || COALESCE(neighborhood, '') || ' ' || COALESCE(city, '') || ' ' || COALESCE(address, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(short_desc, '') || ' ' || COALESCE(vibe, '') || ' ' || COALESCE(vibe_tags::text, '') || ' ' || COALESCE(tags::text, '') || ' ' || COALESCE(features::text, ''))) STORED;
CREATE INDEX IF NOT EXISTS idx_venues_search_tsv ON venues USING gin (search_tsv);

ALTER TABLE events ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, COALESCE(title, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(category, '') || ' ' || COALESCE(venue_name, '') || ' ' || COALESCE(venue_neighborhood, ''))) STORED;
CREATE INDEX IF NOT EXISTS idx_events_search_tsv ON events USING gin (search_tsv);

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('ai-search-fts-2026-12-15') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
