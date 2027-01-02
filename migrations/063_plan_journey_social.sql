-- Plan discussion, invite links for non-members, reminders, and post-night review prompts.
-- Additive. Does not create bookings, venues, users, or reviews.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

ALTER TABLE launch_rooms ADD COLUMN IF NOT EXISTS invite_token text;
ALTER TABLE launch_rooms ADD COLUMN IF NOT EXISTS invite_token_created_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS launch_rooms_invite_token_uidx
  ON launch_rooms(invite_token) WHERE invite_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS launch_room_join_requests (
  room_id uuid NOT NULL REFERENCES launch_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS launch_room_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES launch_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS launch_room_comments_room_idx
  ON launch_room_comments(room_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS launch_room_comment_reads (
  room_id uuid NOT NULL REFERENCES launch_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS launch_room_typing (
  room_id uuid NOT NULL REFERENCES launch_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS launch_room_reminder_log (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES launch_rooms(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('day_before', 'morning_of', 'review_prompt')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, room_id, kind)
);

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES('plan-journey-social-2027-01-01') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
