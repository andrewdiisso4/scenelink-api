-- Curated neighborhoods. Reference data is loaded by src/services/neighborhoods.js
-- (server boot and the neighborhoods-build seed). This migration does not relabel venues.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS neighborhoods (
  slug text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  parent_slug text,
  kind text NOT NULL CHECK (kind IN ('neighborhood', 'town', 'subarea')),
  blurb text,
  center_lat double precision,
  center_lng double precision,
  bbox_sw_lat double precision,
  bbox_sw_lng double precision,
  bbox_ne_lat double precision,
  bbox_ne_lng double precision,
  geojson jsonb NOT NULL DEFAULT '{"type":"Polygon","coordinates":[]}'::jsonb,
  aliases text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL DEFAULT 0,
  is_featured boolean NOT NULL DEFAULT false,
  source text,
  source_url text,
  license text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'neighborhoods_parent_slug_fkey') THEN
    ALTER TABLE neighborhoods
      ADD CONSTRAINT neighborhoods_parent_slug_fkey
      FOREIGN KEY (parent_slug) REFERENCES neighborhoods(slug);
  END IF;
END $$;

ALTER TABLE venues ADD COLUMN IF NOT EXISTS neighborhood_slug text;
ALTER TABLE events ADD COLUMN IF NOT EXISTS neighborhood_slug text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venues_neighborhood_slug_fkey') THEN
    ALTER TABLE venues
      ADD CONSTRAINT venues_neighborhood_slug_fkey
      FOREIGN KEY (neighborhood_slug) REFERENCES neighborhoods(slug);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'events_neighborhood_slug_fkey') THEN
    ALTER TABLE events
      ADD CONSTRAINT events_neighborhood_slug_fkey
      FOREIGN KEY (neighborhood_slug) REFERENCES neighborhoods(slug);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_venues_neighborhood_slug ON venues(neighborhood_slug);
CREATE INDEX IF NOT EXISTS idx_events_neighborhood_slug ON events(neighborhood_slug);
CREATE INDEX IF NOT EXISTS idx_neighborhoods_parent ON neighborhoods(parent_slug);

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('neighborhoods-2026-12-11') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
