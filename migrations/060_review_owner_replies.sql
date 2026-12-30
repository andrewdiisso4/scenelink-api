-- Venue owner responses are independently reportable; moderation never hides the member review.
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
ALTER TABLE content_reports DROP CONSTRAINT IF EXISTS content_reports_target_type_check;
ALTER TABLE content_reports ADD CONSTRAINT content_reports_target_type_check
  CHECK (target_type IN ('post','review','user','comment','message','review_reply'));
CREATE INDEX IF NOT EXISTS review_owner_replies_business_idx ON review_owner_replies(business_user_id);
