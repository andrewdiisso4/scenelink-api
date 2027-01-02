-- Venue owner responses are independently reportable; moderation never hides the member review.
-- Renumbered from PR #199 migration 060. This is the single owner-reply table; do not add review_owner_responses.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE IF NOT EXISTS review_owner_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  review_created_at timestamptz NOT NULL,
  business_user_id uuid NOT NULL REFERENCES business_users(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(content) <= 2000),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  moderation_status text NOT NULL DEFAULT 'visible' CHECK (moderation_status IN ('visible','auto_hidden','hidden')),
  UNIQUE(review_id, review_created_at)
);
CREATE INDEX IF NOT EXISTS review_owner_replies_business_idx ON review_owner_replies(business_user_id);
DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES('review-owner-replies-2027-01-01') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
