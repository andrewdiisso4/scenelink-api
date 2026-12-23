-- DRAFT ONLY. Not in migrations/, so the server never runs it. Do not run on production
-- without a reviewed dry run and a backup.
--
-- Optional data cleanup for obvious address-less duplicate venues, e.g. "Carmelina's"
-- (source osm, address "North End, Boston, MA") beside "Carmelina's" (source openstreetmap,
-- address "307 Hanover St") at the same coordinates.
--
-- Discovery already hides the thinner row at read time (src/services/venue-discovery-dedupe.js)
-- without changing any row. This draft would additionally record the link using the existing
-- reversible reviewed-duplicate mechanism (duplicate_of + duplicate_review), which is what
-- /api admin duplicate review reads. It deletes nothing.
--
-- Safety:
--   * only pairs an address-less row (no leading street number) with a row that has a street address
--   * same normalized name, both active, both with coordinates, within 200 m
--   * skips rows already hidden or already marked as duplicates
--   * idempotent: re-running finds no new pairs because marked rows are skipped
--
-- Step 1: dry run. Review every pair before Step 2.
WITH keyed AS (
  SELECT v.id, v.name, v.address, v.city, v.lat, v.lng,
         regexp_replace(btrim(regexp_replace(lower(v.name), '[^a-z0-9]+', ' ', 'g')), '^the ', '') AS name_key,
         substring(btrim(COALESCE(v.address, '')) from '^([0-9]+)') AS street_number
  FROM venues v
  WHERE v.is_active IS TRUE AND v.hidden_at IS NULL AND v.duplicate_of IS NULL
    AND v.lat IS NOT NULL AND v.lng IS NOT NULL
)
SELECT thin.id AS alias_id, thin.name AS alias_name, thin.address AS alias_address,
       full_row.id AS canonical_id, full_row.address AS canonical_address
FROM keyed thin
JOIN keyed full_row
  ON full_row.id <> thin.id
 AND full_row.name_key = thin.name_key
 AND thin.street_number IS NULL
 AND full_row.street_number IS NOT NULL
 AND abs(full_row.lat - thin.lat) <= 0.0022
 AND abs(full_row.lng - thin.lng) <= 0.0035
ORDER BY thin.name, thin.id;

-- Step 2 (only after review): mark each reviewed pair, recording the identities that
-- visibleDiscoveryVenueSQL checks before it hides an alias.
-- BEGIN;
-- UPDATE venues alias SET
--   duplicate_of = canon.id,
--   duplicate_review = jsonb_build_object(
--     'status', 'reviewed_duplicate',
--     'canonical_id', canon.id::text,
--     'alias_identity', jsonb_build_object('name', alias.name, 'address', alias.address, 'city', alias.city),
--     'canonical_identity', jsonb_build_object('name', canon.name, 'address', canon.address, 'city', canon.city)),
--   updated_at = now()
-- FROM venues canon
-- WHERE alias.id = '<alias_id from the reviewed dry run>'
--   AND canon.id = '<canonical_id from the reviewed dry run>'
--   AND alias.duplicate_of IS NULL;
-- COMMIT;
--
-- Rollback for one pair: UPDATE venues SET duplicate_of = NULL, duplicate_review = '{}'::jsonb WHERE id = '<alias_id>';
