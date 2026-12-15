-- Credited non-owner venue photos (venue website, Wikimedia Commons, Mapillary street view)
-- and a reversible discovery hide flag. Nothing is deleted; clearing hidden_at restores a venue.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS photo_credit jsonb;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS hidden_reason jsonb;
CREATE INDEX IF NOT EXISTS idx_venues_mapillary_image ON venues ((photo_credit->>'image_id')) WHERE photo_source = 'mapillary';
