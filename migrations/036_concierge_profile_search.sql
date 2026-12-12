-- Optional trigram index for vibe_tags, features, badges, and tags.
-- Additive only. Retrieval queries do not require this index.
-- Skipped when those columns are not on the table yet.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'venues' AND column_name = 'vibe_tags'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'venues' AND column_name = 'features'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'venues' AND column_name = 'badges'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'venues' AND column_name = 'tags'
  ) THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_venues_profile_text_trgm
      ON venues USING gin (
        (lower(regexp_replace(
          COALESCE(vibe_tags::text, '') || ' ' || COALESCE(features::text, '') || ' ' || COALESCE(badges::text, '') || ' ' || COALESCE(tags::text, ''),
          '[^a-zA-Z0-9]+', ' ', 'g'
        ))) gin_trgm_ops
      )
    $idx$;
  END IF;
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('concierge-profile-search-2026-12-12') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
