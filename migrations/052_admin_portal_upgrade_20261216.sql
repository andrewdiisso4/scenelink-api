-- Admin portal upgrade (2026-12-16): first-party analytics, user management, title ladder,
-- shift notes, moderation queue settings, venue claim review, admin venue editor and staged CSV import.
-- Additive and idempotent: the runner applies this file on every boot. Never writes image_url or
-- cover_image_url, never inserts venues, users, reviews or photos. The only seeded rows are
-- configuration: the four default title-ladder rungs and the moderation auto-hide threshold.
-- Reverse, in order:
--   DROP TABLE IF EXISTS admin_csv_import_rows, admin_csv_imports, admin_shift_notes, admin_settings, admin_audit_log;
--   ALTER TABLE users DROP COLUMN IF EXISTS title_override_id; DROP TABLE IF EXISTS user_titles;
--   ALTER TABLE posts DROP COLUMN IF EXISTS hidden_at, DROP COLUMN IF EXISTS hidden_reason;
--   ALTER TABLE venues DROP COLUMN IF EXISTS admin_photo;
--   DELETE FROM launch_schema_versions WHERE version = 'admin-portal-upgrade-2026-12-16';

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id bigserial PRIMARY KEY,
  admin_user_id uuid,
  admin_via text NOT NULL DEFAULT 'jwt',
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_log_target_idx ON admin_audit_log(target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log(created_at DESC);

CREATE TABLE IF NOT EXISTS admin_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO admin_settings(key, value) VALUES ('moderation.auto_hide_threshold', '3'::jsonb) ON CONFLICT (key) DO NOTHING;

-- First-party analytics. The table predates this file in production (created by routes/analytics.js).
CREATE TABLE IF NOT EXISTS analytics_events (
  id bigserial PRIMARY KEY,
  event varchar(64) NOT NULL,
  user_id varchar(128),
  anon boolean DEFAULT true,
  session_id varchar(128),
  url text,
  referrer text,
  properties jsonb,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ae_event_created ON analytics_events(event, created_at DESC);

-- Title ladder: configuration only.
CREATE TABLE IF NOT EXISTS user_titles (
  id serial PRIMARY KEY,
  name text NOT NULL,
  icon text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  metric text NOT NULL DEFAULT 'checkins' CHECK (metric IN ('checkins','reviews','points')),
  threshold integer NOT NULL DEFAULT 0 CHECK (threshold >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_titles_name_key ON user_titles(lower(name));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM user_titles) THEN
    INSERT INTO user_titles(name, icon, sort_order, metric, threshold) VALUES
      ('Explorer', '🧭', 10, 'checkins', 0),
      ('Regular', '⭐', 20, 'checkins', 5),
      ('Insider', '🔑', 30, 'checkins', 25),
      ('Local Legend', '👑', 40, 'checkins', 60);
  END IF;
END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS title_override_id integer;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason text;

CREATE TABLE IF NOT EXISTS admin_shift_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid,
  author_label text,
  note_date date NOT NULL DEFAULT current_date,
  tag text NOT NULL DEFAULT 'other' CHECK (tag IN ('ops','bug','venue','user','other')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  pinned boolean NOT NULL DEFAULT false,
  venue_id uuid,
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE INDEX IF NOT EXISTS admin_shift_notes_list_idx ON admin_shift_notes(pinned DESC, note_date DESC, created_at DESC);

-- Reversible moderation hide for posts (auto-hide after distinct-user reports, or admin action).
ALTER TABLE posts ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS hidden_reason jsonb;
DO $$
BEGIN
  IF to_regclass('public.reviews') IS NOT NULL THEN
    ALTER TABLE reviews ADD COLUMN IF NOT EXISTS is_hidden boolean DEFAULT false;
    ALTER TABLE reviews ADD COLUMN IF NOT EXISTS moderation_status text DEFAULT 'visible';
  END IF;
  IF to_regclass('public.content_reports') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS content_reports_target_idx ON content_reports(target_type, target_id, status);
  END IF;
END $$;

-- Venue editor: reviewed duplicate fields (same shape as 017) and an admin cover choice.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS duplicate_of uuid;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS duplicate_review jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS venues_duplicate_of ON venues(duplicate_of) WHERE duplicate_of IS NOT NULL;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS admin_photo jsonb;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS field_provenance jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS hidden_reason jsonb;

-- Venue claim review notes. business_users is created at startup by routes/business.js, after migrations,
-- so this is guarded; routes/business.js adds the same columns.
DO $$
BEGIN
  IF to_regclass('public.business_users') IS NOT NULL THEN
    ALTER TABLE business_users ADD COLUMN IF NOT EXISTS claim_reviewed_at timestamptz;
    ALTER TABLE business_users ADD COLUMN IF NOT EXISTS claim_reviewed_by uuid;
    ALTER TABLE business_users ADD COLUMN IF NOT EXISTS claim_review_note text;
  END IF;
END $$;

-- Staged CSV import: one row per import plus one staged row per approved CSV line.
CREATE TABLE IF NOT EXISTS admin_csv_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid,
  admin_label text,
  file_name text NOT NULL,
  file_sha256 text,
  overwrite boolean NOT NULL DEFAULT false,
  rows_total integer NOT NULL DEFAULT 0,
  rows_selected integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  error_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','rolled_back')),
  rolled_back_at timestamptz,
  rolled_back_by uuid,
  rollback_summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin_csv_import_rows (
  id bigserial PRIMARY KEY,
  import_id uuid NOT NULL REFERENCES admin_csv_imports(id) ON DELETE CASCADE,
  row_number integer NOT NULL,
  action text NOT NULL CHECK (action IN ('insert','update','skip')),
  venue_id uuid,
  payload jsonb NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_csv_import_rows_import_idx ON admin_csv_import_rows(import_id, row_number);

INSERT INTO launch_schema_versions(version) VALUES ('admin-portal-upgrade-2026-12-16') ON CONFLICT DO NOTHING;
