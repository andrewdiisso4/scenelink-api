-- Reversible hide (2026-12-30) of listings with published evidence that the business
-- is permanently closed or was replaced. Nothing is deleted.
-- REQUIRES a verified backup / PITR restore point BEFORE this migration is applied
-- on production. Do not merge or deploy until that backup is confirmed.
-- Numbered 065 because main already has 059 and PR #209 claims 060-063.
-- Sticky: only hides while hidden_at and hidden_reason are both NULL. To un-hide,
-- set hidden_at = NULL and keep hidden_reason; reboots will not hide it again.
-- Claimed venues are never changed.
-- Rollback: docs/rollback/065_hide_closed_venues_20261230.sql

UPDATE venues v SET
  hidden_at = now(),
  hidden_reason = jsonb_build_object('rule', 'permanently_closed_reported', 'checked_at', '2026-12-30', 'detail', d.detail, 'evidence', d.evidence)
FROM (VALUES
  ('c086e243-8196-4d18-8075-aa5d1c5f433a', 'ArcLight Cinema', '60 Causeway Street', 'Boston',
   'Boston.com, Apr 14 2021: ArcLight Cinemas at Hub on Causeway will not reopen; Boston Globe, Nov 16 2023: AMC Causeway 13 opened in the former ArcLight space',
   '{"source_url": "https://www.boston.com/culture/entertainment/2021/04/14/arclight-cinemas-boston-wont-reopen/", "replacement_url": "https://www.bostonglobe.com/2023/11/16/business/amc-movie-theatre-causeway-boston/", "address": "60 Causeway Street", "city": "Boston"}'::jsonb),
  ('f798afee-6020-40ce-b334-ae40fa582d10', 'Via Lago (Closed)', '1845 Massachusetts Avenue', 'Lexington',
   'Lexington Observer, May 14 2025: Via Lago at 1845 Massachusetts Avenue closing at the end of May 2025 after 37 years',
   '{"source_url": "https://lexobserver.org/2025/05/14/via-lago-in-lexington-to-close/", "address": "1845 Massachusetts Avenue", "city": "Lexington"}'::jsonb)
) AS d(id, name, address, city, detail, evidence)
WHERE v.id::text = d.id
  AND v.name = d.name
  AND v.address = d.address
  AND v.city = d.city
  AND v.hidden_at IS NULL
  AND v.hidden_reason IS NULL
  AND v.is_claimed IS NOT TRUE;
