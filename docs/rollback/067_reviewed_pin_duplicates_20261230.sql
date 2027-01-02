-- Sticky rollback for migrations/067_reviewed_pin_duplicates_20261230.sql
UPDATE venues
SET duplicate_of = NULL,
    duplicate_review = jsonb_build_object(
      'status', 'rolled_back',
      'rule', 'reviewed_far_pin_twin_20261230',
      'rolled_back_at', NOW()
    ),
    updated_at = NOW()
WHERE duplicate_review->>'rule' = 'reviewed_far_pin_twin_20261230'
  AND duplicate_review->>'status' = 'reviewed_duplicate';
