-- Provider-supplied event venue coordinates and attraction identity.
-- Filled only by the Ticketmaster import from the provider's own venue
-- location and attraction id; never geocoded or invented. Idempotent.
ALTER TABLE events ADD COLUMN IF NOT EXISTS lat numeric(9,6);
ALTER TABLE events ADD COLUMN IF NOT EXISTS lng numeric(9,6);
ALTER TABLE events ADD COLUMN IF NOT EXISTS attraction_key text;
CREATE INDEX IF NOT EXISTS idx_events_date_active ON events (date) WHERE is_active IS TRUE;
