-- Sticky rollback for migrations/064_reviewed_osm_duplicates_20261230.sql
-- Clears the alias link and records rolled_back so a reboot does not suppress the pair again.
-- Does not delete venue rows or rewrite favorites, lists, plans, or reviews.
UPDATE venues
SET duplicate_of = NULL,
    duplicate_review = jsonb_build_object(
      'status', 'rolled_back',
      'rule', 'reviewed_osm_openstreetmap_twin_20261230',
      'rolled_back_at', NOW()
    ),
    updated_at = NOW()
WHERE duplicate_review->>'rule' = 'reviewed_osm_openstreetmap_twin_20261230'
  AND duplicate_review->>'status' = 'reviewed_duplicate';
