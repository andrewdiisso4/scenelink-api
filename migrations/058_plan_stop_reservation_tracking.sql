-- Self-reported reservation tracking on private plan stops ("Mark reserved").
-- This records what a plan member says they booked with the venue or an outside
-- provider. It is NOT a live OpenTable/Resy/Tock/SevenRooms booking integration
-- (provider_reservations stays false). Additive and idempotent: existing stops
-- start with no reservation recorded (reservation_status NULL).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_status text;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_code varchar(64);
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_time time;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_party_size smallint;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_provider varchar(40);
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_confirmed_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE launch_room_options ADD COLUMN IF NOT EXISTS reservation_confirmed_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='launch_room_options_reservation_status_chk' AND conrelid='launch_room_options'::regclass) THEN
    ALTER TABLE launch_room_options ADD CONSTRAINT launch_room_options_reservation_status_chk
      CHECK (reservation_status IS NULL OR reservation_status = 'reserved');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='launch_room_options_reservation_party_chk' AND conrelid='launch_room_options'::regclass) THEN
    ALTER TABLE launch_room_options ADD CONSTRAINT launch_room_options_reservation_party_chk
      CHECK (reservation_party_size IS NULL OR reservation_party_size BETWEEN 1 AND 99);
  END IF;
END $$;
INSERT INTO launch_schema_versions(version) VALUES('plan-stop-reservation-tracking-2026-12-22') ON CONFLICT DO NOTHING;
COMMIT;
