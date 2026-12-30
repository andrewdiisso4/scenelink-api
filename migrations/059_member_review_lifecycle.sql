-- Member-owned review lifecycle. Existing rows stay intact; no seed data or fabricated ratings.
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS review_revision integer NOT NULL DEFAULT 0;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS author_deleted_at timestamptz;
-- Non-unique: pre-existing repeat-visit rows remain intact. New writes serialize by author and venue.
CREATE INDEX IF NOT EXISTS reviews_author_venue_lifecycle_idx ON reviews(user_id, venue_id, created_at DESC, id DESC);
