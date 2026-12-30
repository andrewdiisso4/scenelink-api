-- Saving, lists and sharing (2026-12-16): three-way list privacy, an optional list emoji, a manual
-- venue order inside a list, and a receipt table that makes in-app shares replay-safe.
-- Additive and idempotent: the runner applies this file on every boot. Never writes image_url or
-- cover_image_url and never inserts or updates venues, users, reviews, photos, lists or saves.
-- Existing lists keep their current meaning without a backfill: a NULL visibility is read as
-- 'public' when is_public is true and 'private' otherwise.
-- Reverse, in order:
--   DROP TABLE IF EXISTS share_receipts;
--   DROP INDEX IF EXISTS idx_list_venues_list_position;
--   ALTER TABLE list_venues DROP COLUMN IF EXISTS position;
--   ALTER TABLE lists DROP CONSTRAINT IF EXISTS lists_visibility_check, DROP CONSTRAINT IF EXISTS lists_emoji_length_check;
--   ALTER TABLE lists DROP COLUMN IF EXISTS visibility, DROP COLUMN IF EXISTS emoji;
--   DELETE FROM launch_schema_versions WHERE version = 'saving-lists-sharing-2026-12-16';

ALTER TABLE lists ADD COLUMN IF NOT EXISTS visibility text;
ALTER TABLE lists ADD COLUMN IF NOT EXISTS emoji text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lists_visibility_check') THEN
    ALTER TABLE lists ADD CONSTRAINT lists_visibility_check
      CHECK (visibility IS NULL OR visibility IN ('private','friends','public')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lists_emoji_length_check') THEN
    ALTER TABLE lists ADD CONSTRAINT lists_emoji_length_check
      CHECK (emoji IS NULL OR char_length(emoji) BETWEEN 1 AND 16) NOT VALID;
  END IF;
END $$;

ALTER TABLE list_venues ADD COLUMN IF NOT EXISTS position integer;
CREATE INDEX IF NOT EXISTS idx_list_venues_list_position ON list_venues(list_id, position);

-- One row per (sender, client request, recipient). A retried share with the same client id
-- returns the first delivery instead of sending a second message.
CREATE TABLE IF NOT EXISTS share_receipts (
  sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('venue','list')),
  ref_id uuid NOT NULL,
  conversation_id uuid,
  message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sender_id, client_id, recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_share_receipts_recipient ON share_receipts(recipient_id, created_at DESC);

INSERT INTO launch_schema_versions(version) VALUES ('saving-lists-sharing-2026-12-16') ON CONFLICT DO NOTHING;
