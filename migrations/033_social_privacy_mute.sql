-- 033: account-level saved/visit visibility and one-way mutes.
-- Additive. Does not rewrite existing friendships, posts, or blocks.
-- saved_visibility defaults to private (saves stay hidden until a member opts in).
-- visits_visibility defaults to public so existing per-visit audiences are unchanged
-- until a member tightens the ceiling.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
ALTER TABLE users ADD COLUMN IF NOT EXISTS saved_visibility text NOT NULL DEFAULT 'private';
ALTER TABLE users ADD COLUMN IF NOT EXISTS visits_visibility text NOT NULL DEFAULT 'public';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_saved_visibility_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_saved_visibility_check CHECK (saved_visibility IN ('public','friends','private'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_visits_visibility_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_visits_visibility_check CHECK (visits_visibility IN ('public','friends','private'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS user_mutes (
  muter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (muter_id, muted_id),
  CONSTRAINT user_mutes_self_check CHECK (muter_id <> muted_id)
);
CREATE INDEX IF NOT EXISTS user_mutes_muted_idx ON user_mutes (muted_id);
INSERT INTO launch_schema_versions(version) VALUES ('social-privacy-mute-2026-12-12') ON CONFLICT DO NOTHING;
COMMIT;
