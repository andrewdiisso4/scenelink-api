-- Plan-level attendance RSVP (Going / Maybe / Can't go) for private decision rooms.
-- Additive and idempotent: existing plans default their owner to 'going' and accepted
-- members to NULL (pending attendance) until they respond.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE launch_rooms
  ADD COLUMN IF NOT EXISTS owner_rsvp_status text NOT NULL DEFAULT 'going'
  CHECK (owner_rsvp_status IN ('going','maybe','declined'));
ALTER TABLE launch_rooms
  ADD COLUMN IF NOT EXISTS owner_rsvp_updated_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE launch_room_members
  ADD COLUMN IF NOT EXISTS rsvp_status text
  CHECK (rsvp_status IN ('going','maybe','declined'));
ALTER TABLE launch_room_members
  ADD COLUMN IF NOT EXISTS rsvp_updated_at timestamptz;
CREATE INDEX IF NOT EXISTS launch_room_members_rsvp_idx
  ON launch_room_members(room_id, rsvp_status) WHERE status='accepted';
INSERT INTO launch_schema_versions(version) VALUES('plan-attendance-rsvp-2026-12-17') ON CONFLICT DO NOTHING;
COMMIT;
