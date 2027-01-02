-- Member-owned review lifecycle. Existing rows stay intact; no seed data or fabricated ratings.
-- Renumbered from PR #199 migration 059 because main already applied 059_event_follows_reminders.sql.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS review_revision integer NOT NULL DEFAULT 0;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS author_deleted_at timestamptz;
-- Non-unique: pre-existing repeat-visit rows remain intact. New writes serialize by author and venue.
CREATE INDEX IF NOT EXISTS reviews_author_venue_lifecycle_idx ON reviews(user_id, venue_id, created_at DESC, id DESC);
DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES('member-review-lifecycle-2027-01-01') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
