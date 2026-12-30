-- Fuzzy name/title matching for the shared search engine, plus a cheap
-- lookup for the latest concierge provider result.
-- Additive only: extension and indexes. Does not rewrite venue or event rows.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_venues_name_trgm
  ON venues USING gin (lower(name) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_events_title_trgm
  ON events USING gin (lower(COALESCE(title, '')) gin_trgm_ops);

DO $$ BEGIN
  IF to_regclass('public.analytics_events') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_ae_concierge_chat_created
      ON analytics_events (created_at DESC)
      WHERE event = 'concierge_chat';
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('ai-search-trgm-2026-12-15') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
