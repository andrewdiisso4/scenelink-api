-- Discover badges and optional member-review fields.
-- Does not insert reviews, users, ratings, or photos.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS account_badges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge text NOT NULL CHECK (badge IN ('editor', 'critic', 'influencer')),
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  note text
);

CREATE UNIQUE INDEX IF NOT EXISTS account_badges_active_uidx
  ON account_badges(user_id, badge)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS account_badges_user_idx ON account_badges(user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS badge_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  target_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge text NOT NULL CHECK (badge IN ('editor', 'critic', 'influencer')),
  action text NOT NULL CHECK (action IN ('grant', 'revoke')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS badge_audit_log_target_idx
  ON badge_audit_log(target_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS badge_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge text NOT NULL CHECK (badge IN ('editor', 'critic', 'influencer')),
  statement text NOT NULL CHECK (char_length(statement) BETWEEN 20 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS badge_applications_open_uidx
  ON badge_applications(user_id, badge)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS badge_applications_status_idx
  ON badge_applications(status, created_at DESC);

ALTER TABLE reviews ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible';
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS standout_dishes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS vibe_tags jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS visit_date date;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS is_comped boolean NOT NULL DEFAULT false;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS discover_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS photo_urls jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reviews_moderation_status_check') THEN
    ALTER TABLE reviews ADD CONSTRAINT reviews_moderation_status_check
      CHECK (moderation_status IN ('visible', 'hidden', 'removed', 'moderated'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS reviews_discover_idx
  ON reviews(created_at DESC, id DESC)
  WHERE discover_opt_in IS TRUE AND is_hidden IS NOT TRUE AND moderation_status = 'visible';

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('discover-badges-2026-12-12') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
