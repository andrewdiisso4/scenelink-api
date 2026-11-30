BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
-- Explicit/default-off. No credentials are invented, no provider call occurs.
CREATE TABLE IF NOT EXISTS oauth_provider_identities (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('google','apple')),
 client_id text NOT NULL,
 provider_subject text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider,client_id,provider_subject)
);
CREATE INDEX IF NOT EXISTS oauth_provider_identities_user_idx ON oauth_provider_identities(user_id);
-- An empty client_id preserves a historical binding, but grants no revoke authority.
INSERT INTO oauth_provider_identities(user_id,provider,client_id,provider_subject)
 SELECT id,oauth_provider,'',oauth_id FROM users WHERE oauth_provider IN ('google','apple') AND COALESCE(oauth_id,'')<>''
 ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS apple_oauth_challenges (
 id uuid PRIMARY KEY,
 verifier_hash char(64) NOT NULL,
 nonce_hash char(64) NOT NULL,
 state_hash char(64) NOT NULL,
 client_id text NOT NULL,
 redirect_uri text NOT NULL,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS apple_authorizations (
 id uuid PRIMARY KEY,
 account_binding uuid,
 owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
 client_id text,
 provider_subject text,
 token_envelope jsonb,
 token_verified boolean NOT NULL DEFAULT false,
 token_received_at timestamptz,
 nonce_hash char(64),
 state text NOT NULL CHECK(state IN ('exchanging','captured','attached','cleanup_pending','cleaned')),
 exchange_until timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((state='cleaned' AND account_binding IS NULL AND owner_id IS NULL AND client_id IS NULL AND provider_subject IS NULL AND token_envelope IS NULL AND nonce_hash IS NULL)
    OR (state<>'cleaned' AND account_binding IS NOT NULL AND client_id IS NOT NULL AND provider_subject IS NOT NULL)),
 CHECK(state NOT IN ('captured','attached') OR token_envelope IS NOT NULL),
 CHECK(state<>'attached' OR token_verified),
 CHECK(token_envelope IS NULL OR (token_received_at IS NOT NULL AND nonce_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS apple_authorizations_account_idx ON apple_authorizations(account_binding);
CREATE TABLE IF NOT EXISTS apple_revocation_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 authorization_id uuid NOT NULL UNIQUE REFERENCES apple_authorizations(id) ON DELETE RESTRICT,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','blocked','complete')),
 reason text NOT NULL CHECK(reason IN ('account_deleted','sign_in_failed','abandoned_exchange')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 available_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,
 lease_until timestamptz,
 last_error text CHECK(last_error IN ('configuration_missing','key_unavailable','ciphertext_invalid','binding_mismatch','provider_unavailable','provider_rejected','provider_malformed','exchange_outcome_unknown')),
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 CHECK((state='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS apple_revocation_due_idx ON apple_revocation_jobs(available_at,id) WHERE state IN ('pending','leased');
INSERT INTO launch_schema_versions(version) VALUES('apple-authorization-lifecycle-2026-11-30') ON CONFLICT DO NOTHING;
COMMIT;
