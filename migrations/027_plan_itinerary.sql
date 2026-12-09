-- Plan builder: ordered stops with optional time, note and a linked event.
-- Additive only: existing rooms/options keep working (position is backfilled
-- from the previous display order; event_id/start_time/note default to empty).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS event_id uuid REFERENCES events(id) ON DELETE SET NULL;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS start_time time;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS note varchar(280) NOT NULL DEFAULT '';
UPDATE launch_room_options o SET position=s.rn FROM (
  SELECT room_id,venue_id,row_number() OVER (PARTITION BY room_id ORDER BY created_at,venue_id) AS rn FROM launch_room_options
) s WHERE s.room_id=o.room_id AND s.venue_id=o.venue_id AND o.position=0;
CREATE INDEX IF NOT EXISTS launch_room_options_order_idx ON launch_room_options(room_id,position,created_at);
INSERT INTO launch_schema_versions(version) VALUES('plan-itinerary-2026-12-09') ON CONFLICT DO NOTHING;
COMMIT;
