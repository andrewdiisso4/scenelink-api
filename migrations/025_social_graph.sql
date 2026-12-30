-- 025: social graph. Additive only: three new tables, indexes and a schema marker.
-- No existing row is read, rewritten or deleted. Safe to re-run on every startup.
--   user_follows      one-way follow graph next to friendships (private accounts approve requests)
--   venue_rankings    Beli-style personal rankings built from head-to-head comparisons
--   tonight_statuses  ephemeral "out tonight" statuses that expire after 24 hours
-- No synthetic follows, rankings or statuses are inserted.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
CREATE TABLE IF NOT EXISTS user_follows (
  follower_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'accepted',
  created_at timestamptz NOT NULL DEFAULT NOW(),
  accepted_at timestamptz,
  PRIMARY KEY (follower_id, followee_id),
  CONSTRAINT user_follows_status_check CHECK (status IN ('accepted','pending')),
  CONSTRAINT user_follows_self_check CHECK (follower_id <> followee_id)
);
CREATE INDEX IF NOT EXISTS user_follows_followee_idx ON user_follows(followee_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS venue_rankings (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  tier text NOT NULL,
  position integer NOT NULL,
  score numeric(3,1) NOT NULL,
  note text,
  audience text NOT NULL DEFAULT 'public',
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, venue_id),
  CONSTRAINT venue_rankings_tier_check CHECK (tier IN ('loved','fine','disliked')),
  CONSTRAINT venue_rankings_position_check CHECK (position >= 0),
  CONSTRAINT venue_rankings_score_check CHECK (score >= 0 AND score <= 10),
  CONSTRAINT venue_rankings_note_check CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT venue_rankings_audience_check CHECK (audience IN ('public','friends','private'))
);
CREATE INDEX IF NOT EXISTS venue_rankings_user_tier_idx ON venue_rankings(user_id, tier, position);
CREATE INDEX IF NOT EXISTS venue_rankings_venue_idx ON venue_rankings(venue_id);
CREATE INDEX IF NOT EXISTS venue_rankings_recent_idx ON venue_rankings(updated_at DESC, user_id);
CREATE TABLE IF NOT EXISTS tonight_statuses (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  venue_id uuid REFERENCES venues(id) ON DELETE SET NULL,
  note text,
  audience text NOT NULL DEFAULT 'friends',
  created_at timestamptz NOT NULL DEFAULT NOW(),
  expires_at timestamptz NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  CONSTRAINT tonight_statuses_note_check CHECK (note IS NULL OR char_length(note) <= 140),
  CONSTRAINT tonight_statuses_audience_check CHECK (audience IN ('public','friends')),
  CONSTRAINT tonight_statuses_content_check CHECK (venue_id IS NOT NULL OR note IS NOT NULL),
  CONSTRAINT tonight_statuses_expiry_check CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '24 hours')
);
CREATE INDEX IF NOT EXISTS tonight_statuses_user_idx ON tonight_statuses(user_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS tonight_statuses_expiry_idx ON tonight_statuses(expires_at);
-- Rankings default to public (owner decision, 2026-12-09). Metadata-only: changes the
-- default for future inserts, never rewrites existing rows. Per-item audience and
-- private accounts still restrict visibility. Tonight statuses keep default 'friends'.
ALTER TABLE venue_rankings ALTER COLUMN audience SET DEFAULT 'public';
INSERT INTO launch_schema_versions(version) VALUES('social-graph-2026-12-09') ON CONFLICT DO NOTHING;
COMMIT;
