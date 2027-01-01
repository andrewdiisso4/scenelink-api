-- Event follows, reminder opt-in, and delivery logs. Additive and idempotent.
-- Reminders and follow notices use the existing in-app notifications table.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE events ADD COLUMN IF NOT EXISTS attraction_name text;
CREATE TABLE IF NOT EXISTS event_follows (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('venue', 'attraction')),
  target_key text NOT NULL,
  label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, target_key)
);
CREATE TABLE IF NOT EXISTS event_reminders (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);
CREATE TABLE IF NOT EXISTS event_reminder_log (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('day_before', 'morning_of')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id, kind)
);
CREATE TABLE IF NOT EXISTS event_follow_notice_log (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS event_follows_target_idx ON event_follows(kind, target_key);
CREATE INDEX IF NOT EXISTS event_reminders_event_idx ON event_reminders(event_id) WHERE enabled IS TRUE;
INSERT INTO launch_schema_versions(version) VALUES('event-follows-reminders-2026-12-31') ON CONFLICT DO NOTHING;
COMMIT;
