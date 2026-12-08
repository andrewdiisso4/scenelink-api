-- Canonical OpenStreetMap source label.
-- Operator-applied only. API startup does not run this file.
-- It does not insert venues, change venue ids, or change is_active.
-- Apply only after a current backup and a read-only count of venues.source.
-- Rows without an already stored OSM id are renamed, not given a guessed id.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.venues') IS NULL
     OR to_regclass('public.venue_import_batches') IS NULL
     OR to_regclass('public.venue_source_records') IS NULL
     OR to_regclass('public.launch_schema_versions') IS NULL THEN
    RAISE EXCEPTION 'venue source ledger is missing; migration 011 must already be applied';
  END IF;
END $$;

WITH renamed AS (
  UPDATE public.venues
  SET source = 'openstreetmap'
  WHERE source = 'osm'
  RETURNING id
),
batch AS (
  INSERT INTO public.venue_import_batches (
    id, source, source_release, input_sha256, provenance_sha256, notices_sha256,
    input_count, source_report, inserted_count, skipped_count, outcomes
  )
  SELECT
    'b7c1e2a0-7e2a-4c1d-9a11-0c0e5a11e001',
    'openstreetmap',
    'label-normalization-2026-12-08',
    'c549f5b99f8e334fee715365f4b6a305dcd61932315bf587e186fc8f3dc65a3c',
    '036e93e65460a36bf08ee90be9b9051da275d4653b55e68dc1d7ce37274d0b46',
    'dfc778663d13dad12fbfc04a8d6b9cb81a8b5a21ba0214e6252b839954d6d263',
    (SELECT COUNT(*)::int FROM renamed),
    jsonb_build_object(
      'action', 'rename_source_label',
      'from', 'osm',
      'to', 'openstreetmap',
      'venues_inserted', 0,
      'note', 'Identity link only. Not a new observation of hours, photos, ratings, or open status.'
    ),
    0,
    0,
    '[]'::jsonb
  WHERE NOT EXISTS (
    SELECT 1 FROM public.venue_import_batches
    WHERE id = 'b7c1e2a0-7e2a-4c1d-9a11-0c0e5a11e001'
  )
  RETURNING id
)
INSERT INTO public.venue_source_records (
  source, external_id, venue_id, import_batch_id, source_release, provenance
)
SELECT
  'openstreetmap',
  CASE
    WHEN v.external_id ~ '^(node|way|relation)/[0-9]+$' THEN v.external_id
    ELSE v.place_id
  END,
  v.id,
  'b7c1e2a0-7e2a-4c1d-9a11-0c0e5a11e001',
  'label-normalization-2026-12-08',
  jsonb_build_object(
    'kind', 'existing_catalog_identity',
    'note', 'Identity link only. Not a new observation of hours, photos, ratings, or open status.'
  )
FROM public.venues v
WHERE v.source = 'openstreetmap'
  AND (
    v.external_id ~ '^(node|way|relation)/[0-9]+$'
    OR (v.external_id IS NULL AND v.place_id ~ '^osm:[0-9]+$')
  )
ON CONFLICT (source, external_id) DO NOTHING;

INSERT INTO public.launch_schema_versions(version)
VALUES ('canonical-openstreetmap-source-2026-12-08')
ON CONFLICT DO NOTHING;

COMMIT;
