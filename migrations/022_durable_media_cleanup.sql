BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
-- Deliberate additive migration. No provider requests or legacy ownership adoption.
CREATE TABLE IF NOT EXISTS media_upload_intents (
 id uuid PRIMARY KEY,
 owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
 kind text NOT NULL CHECK(kind IN ('avatar','post')),
 provider text NOT NULL DEFAULT 'cloudinary' CHECK(provider='cloudinary'),
 cloud text NOT NULL,
 resource_type text NOT NULL DEFAULT 'image' CHECK(resource_type='image'),
 delivery_type text NOT NULL DEFAULT 'upload' CHECK(delivery_type='upload'),
 public_id text,
 ownership_token char(64),
 state text NOT NULL DEFAULT 'uploading' CHECK(state IN ('uploading','attached','cleanup_pending','cleaned')),
 cancel_requested boolean NOT NULL DEFAULT false,
 upload_lease_until timestamptz NOT NULL,
 provider_settled boolean NOT NULL DEFAULT false,
 provider_asset_id text,
 verified_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(cloud,public_id),
 UNIQUE(cloud,provider_asset_id),
 CHECK((state='cleaned' AND owner_id IS NULL AND public_id IS NULL AND ownership_token IS NULL AND provider_asset_id IS NULL)
   OR (state<>'cleaned' AND public_id IS NOT NULL AND ownership_token IS NOT NULL)),
 CHECK(provider_asset_id IS NULL OR verified_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS media_upload_reconcile_idx ON media_upload_intents(upload_lease_until,id) WHERE state='uploading';
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS upload_intent_id uuid REFERENCES media_upload_intents(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS media_assets_upload_intent_idx ON media_assets(upload_intent_id) WHERE upload_intent_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS media_cleanup_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 intent_id uuid NOT NULL UNIQUE REFERENCES media_upload_intents(id) ON DELETE RESTRICT,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','complete','blocked')),
 reason text NOT NULL CHECK(reason IN ('account_deleted','avatar_replaced','avatar_removed','attachment_failed','provider_uncertain','moderation','abandoned_upload','asset_removed')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 available_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,
 lease_until timestamptz,
 last_error text CHECK(last_error IN ('provider_unavailable','provider_rejected','provider_malformed','ownership_mismatch','configuration_missing','upload_outcome_unknown')),
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 CHECK((state='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS media_cleanup_due_idx ON media_cleanup_jobs(available_at,id) WHERE state IN ('pending','leased');
ALTER TABLE user_deletions ADD COLUMN IF NOT EXISTS media_cleanup_pending integer NOT NULL DEFAULT 0;
ALTER TABLE user_deletions ADD COLUMN IF NOT EXISTS media_cleanup_unverified integer NOT NULL DEFAULT 0;
INSERT INTO launch_schema_versions(version) VALUES('durable-media-cleanup-2026-11-29') ON CONFLICT DO NOTHING;
COMMIT;
