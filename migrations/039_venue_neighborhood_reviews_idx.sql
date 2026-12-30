-- Additive. One statement so it is not wrapped in a transaction.
-- CONCURRENTLY keeps a live deploy from locking venue writes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venues_neighborhood_reviews
  ON venues (neighborhood_slug, review_count DESC NULLS LAST, id)
  WHERE is_active IS TRUE;
