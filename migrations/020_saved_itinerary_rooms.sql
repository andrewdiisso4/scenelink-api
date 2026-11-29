BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
-- A deleted room leaves a receipt, so a delayed retry cannot recreate it.
-- Deleting the source drops the receipt, not the separately owned room.
CREATE TABLE IF NOT EXISTS saved_itinerary_room_copies (
  plan_id uuid PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  room_id uuid UNIQUE REFERENCES launch_rooms(id) ON DELETE SET NULL
);
INSERT INTO launch_schema_versions(version) VALUES('saved-itinerary-rooms-2026-11-29') ON CONFLICT DO NOTHING;
COMMIT;
