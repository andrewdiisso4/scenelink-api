-- Profile cover, favorite neighborhoods, and public rank visibility.
-- Ranks themselves are computed from real check-ins. This does not insert people, venues, or points.
-- Reverse, in order:
--   ALTER TABLE users DROP COLUMN IF EXISTS show_ranks;
--   ALTER TABLE users DROP COLUMN IF EXISTS favorite_neighborhoods;
--   ALTER TABLE users DROP COLUMN IF EXISTS cover_url;
--   DELETE FROM launch_schema_versions WHERE version = 'profile-ranks-2026-12-15';

ALTER TABLE users ADD COLUMN IF NOT EXISTS cover_url text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS favorite_neighborhoods jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_ranks boolean NOT NULL DEFAULT true;

INSERT INTO launch_schema_versions(version) VALUES ('profile-ranks-2026-12-15') ON CONFLICT DO NOTHING;
