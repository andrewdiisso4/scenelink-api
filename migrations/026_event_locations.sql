-- Provider-supplied event venue coordinates and attraction identity.
-- Filled only by the Ticketmaster import from the provider's own venue
-- location and attraction id; never geocoded or invented. Idempotent.
ALTER TABLE events ADD COLUMN IF NOT EXISTS lat numeric(9,6);
ALTER TABLE events ADD COLUMN IF NOT EXISTS lng numeric(9,6);
ALTER TABLE events ADD COLUMN IF NOT EXISTS attraction_key text;
-- Provider classification names (segment|genre|subGenre|type|subType, lower case).
-- The only input, besides attraction_key, for deciding that several start times are
-- one timed-entry listing rather than separately ticketed performances.
ALTER TABLE events ADD COLUMN IF NOT EXISTS event_class text;
CREATE INDEX IF NOT EXISTS idx_events_date_active ON events (date) WHERE is_active IS TRUE;
