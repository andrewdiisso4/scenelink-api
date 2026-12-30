-- Member review edits, one review per member per venue, and verified owner responses.
-- Additive and reversible. Does not insert reviews, ratings, photos, or seed data.
-- Rollback (manual, after application rollback):
--   DROP TABLE IF EXISTS review_owner_responses;
--   DROP INDEX IF EXISTS reviews_one_per_member_venue;
--   ALTER TABLE reviews DROP COLUMN IF EXISTS updated_at;
-- If duplicate (user_id, venue_id) rows already exist, unique-index creation fails
-- closed instead of deleting member reviews. Production had zero reviews when this
-- migration was written.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE reviews ADD COLUMN IF NOT EXISTS updated_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS reviews_one_per_member_venue
  ON reviews (user_id, venue_id);

CREATE TABLE IF NOT EXISTS review_owner_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL UNIQUE REFERENCES reviews(id) ON DELETE CASCADE,
  venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  business_user_id uuid NOT NULL REFERENCES business_users(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 8 AND 1500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS review_owner_responses_venue_idx
  ON review_owner_responses (venue_id, created_at DESC);

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('member-reviews-owner-responses-2026-12-30') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
