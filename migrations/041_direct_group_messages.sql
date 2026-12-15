-- Direct-message requests and group membership.
-- Additive. Existing accounts keep their current allow_messages value.
-- Reverse, in order:
--   ALTER TABLE conversation_participants DROP CONSTRAINT IF EXISTS conversation_participants_member_role_check;
--   ALTER TABLE conversation_participants DROP COLUMN IF EXISTS left_at;
--   ALTER TABLE conversation_participants DROP COLUMN IF EXISTS member_role;
--   ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_request_for_fkey;
--   ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_request_status_check;
--   ALTER TABLE conversations DROP COLUMN IF EXISTS request_for;
--   ALTER TABLE conversations DROP COLUMN IF EXISTS request_status;
--   ALTER TABLE users ALTER COLUMN allow_messages SET DEFAULT 'everyone';
--   DELETE FROM launch_schema_versions WHERE version = 'direct-group-messages-2026-12-15';

ALTER TABLE users ALTER COLUMN allow_messages SET DEFAULT 'friends';

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS request_status text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS request_for uuid;
ALTER TABLE conversation_participants ADD COLUMN IF NOT EXISTS member_role text NOT NULL DEFAULT 'member';
ALTER TABLE conversation_participants ADD COLUMN IF NOT EXISTS left_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_request_status_check') THEN
    ALTER TABLE conversations ADD CONSTRAINT conversations_request_status_check
      CHECK (request_status IS NULL OR request_status IN ('pending', 'accepted', 'declined'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_request_for_fkey') THEN
    ALTER TABLE conversations ADD CONSTRAINT conversations_request_for_fkey
      FOREIGN KEY (request_for) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_participants_member_role_check') THEN
    ALTER TABLE conversation_participants ADD CONSTRAINT conversation_participants_member_role_check
      CHECK (member_role IN ('owner', 'member'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_conversations_request_for
  ON conversations(request_for) WHERE request_status = 'pending';

INSERT INTO launch_schema_versions(version) VALUES ('direct-group-messages-2026-12-15') ON CONFLICT DO NOTHING;
