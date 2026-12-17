-- 055: delete escort-service listings (approved by the owner 2026-12-16: "anything escorts related must be deleted").
-- Removes only the explicitly listed venue ids below. A read-only audit of production on 2026-12-16
-- found exactly one clear escort-service listing:
--   e0ecf045-c61a-4b7b-b084-4933dc869eaa  "1nitestand Escorts Boston" (North End, Boston; source overture)
-- The id is also matched by name, so a reused id can never delete a different venue.
-- Dependent rows: venue_source_records references venues ON DELETE RESTRICT, so its rows for these
-- venues are removed first. Every other referencing table cascades or sets NULL via its foreign key.
-- Idempotent: the runner re-applies every migration on each boot; once the venue is gone this is a no-op.
-- Never touches users.

DO $$
DECLARE
  escort_ids uuid[] := ARRAY['e0ecf045-c61a-4b7b-b084-4933dc869eaa']::uuid[];
  doomed uuid[];
BEGIN
  SELECT COALESCE(array_agg(id), ARRAY[]::uuid[]) INTO doomed
  FROM venues
  WHERE id = ANY (escort_ids)
    AND (name ~* '\mescorts?\M' OR website ~* 'escort' OR name ~* '1 ?nite ?stand');

  IF cardinality(doomed) = 0 THEN
    RETURN;
  END IF;

  IF to_regclass('public.venue_source_records') IS NOT NULL THEN
    DELETE FROM venue_source_records WHERE venue_id = ANY (doomed);
  END IF;

  DELETE FROM venues WHERE id = ANY (doomed);
END $$;
